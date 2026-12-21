import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import {fileURLToPath} from 'node:url';
import dotenv from 'dotenv';
import cookieParser from 'cookie-parser';
import express from 'express';
import {
  listProvidersPublic,
  runCascadingChat,
  updateProviderConfig,
  verifyGoogleOrEnvBearer,
  type ChatMessage,
  type ProviderId,
} from './hubGateway.ts';
import {
  IFRAME_NONCE_COOKIE_NAME,
  PARTITIONED_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  claimPendingPickup,
  consumeOAuthStateWithFallback,
  createOAuthState,
  deleteSessionToken,
  getRedirectUri,
  getSessionToken,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  renderOAuthPickupHtml,
  savePendingPickup,
  saveSessionToken,
} from './server/oauthHelpers.ts';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_HOST = 'alprojects.duckdns.org';

interface PendingOAuth {
  state: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  targetOrigin: string;
  mcpUrl: string;
  createdAt: number;
}

interface CompletedOAuth {
  sessionId: string;
  createdAt: number;
}

interface McpSession {
  sessionId: string;
  targetOrigin: string;
  mcpUrl: string;
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  scope?: string;
  expiresAt?: number;
  clientId?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  mcpSessionId?: string;
  authMode: 'oauth' | 'manual';
  remoteTools?: string[];
  lastSyncedAt?: number;
  createdAt: number;
}

const pendingOAuth = new Map<string, PendingOAuth>();
const completedOAuth = new Map<string, CompletedOAuth>();
const mcpSessions = new Map<string, McpSession>();

function pruneStores() {
  const now = Date.now();
  for (const [k, v] of pendingOAuth.entries()) {
    if (now - v.createdAt > 10 * 60_000) pendingOAuth.delete(k);
  }
  for (const [k, v] of completedOAuth.entries()) {
    if (now - v.createdAt > 2 * 60_000) completedOAuth.delete(k);
  }
  for (const [k, v] of mcpSessions.entries()) {
    if (now - v.createdAt > 7 * 24 * 60 * 60_000) mcpSessions.delete(k);
  }
}

function parseCookie(req: express.Request, name: string): string {
  const header = req.header('cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

function setSessionCookie(res: express.Response, sessionId: string) {
  res.cookie('aqts_sid', sessionId, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearSessionCookie(res: express.Response) {
  res.clearCookie('aqts_sid', {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

function getSessionFromReq(req: express.Request): McpSession | null {
  const sidHeader = req.header('x-mcp-session') || '';
  if (sidHeader && mcpSessions.has(sidHeader)) {
    return mcpSessions.get(sidHeader) || null;
  }
  const sidCookie = parseCookie(req, 'aqts_sid');
  if (sidCookie && mcpSessions.has(sidCookie)) {
    return mcpSessions.get(sidCookie) || null;
  }
  return null;
}

async function refreshSessionToken(session: McpSession): Promise<boolean> {
  if (!session.refreshToken || !session.tokenEndpoint || !session.clientId) {
    return false;
  }
  try {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: session.refreshToken,
      client_id: session.clientId,
      resource: session.mcpUrl,
    });
    const r = await fetch(session.tokenEndpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: body.toString(),
    });
    if (!r.ok) return false;
    const json = (await r.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!json.access_token) return false;
    session.accessToken = json.access_token;
    if (json.refresh_token) session.refreshToken = json.refresh_token;
    if (json.scope) session.scope = json.scope;
    if (json.expires_in) session.expiresAt = Date.now() + json.expires_in * 1000;
    return true;
  } catch {
    return false;
  }
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    const lower = clean.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    if (lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function validatePublicHost(rawInput: string): Promise<{
  hostname: string;
  origin: string;
  addresses: {address: string; family: number}[];
  dnsLatencyMs: number;
}> {
  const trimmed = (rawInput || DEFAULT_HOST).trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('Invalid hostname or URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTPS targets are supported.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname.length > 253 ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    !hostname.includes('.') ||
    !/^[a-z0-9.-]+$/.test(hostname)
  ) {
    throw new Error('Target must be a valid public domain name.');
  }
  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    throw new Error('Private or loopback IP addresses are not permitted.');
  }

  const t0 = performance.now();
  const lookedUp = await dns.lookup(hostname, {all: true});
  const dnsLatencyMs = Math.round(performance.now() - t0);

  if (!lookedUp.length) {
    throw new Error(`DNS resolution returned no records for ${hostname}.`);
  }
  for (const entry of lookedUp) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error(`Resolved address ${entry.address} is in a restricted range.`);
    }
  }

  return {
    hostname,
    origin: `https://${hostname}`,
    addresses: lookedUp.map((a) => ({address: a.address, family: a.family})),
    dnsLatencyMs,
  };
}

async function inspectTls(hostname: string): Promise<{
  ok: boolean;
  protocol: string | null;
  cipher: string | null;
  subjectCN: string | null;
  issuer: string | null;
  validFrom: string | null;
  validTo: string | null;
  daysRemaining: number | null;
  error?: string;
}> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: hostname,
        port: 443,
        servername: hostname,
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          const proto = socket.getProtocol() || null;
          const cipherInfo = socket.getCipher();
          const validTo = cert?.valid_to || null;
          const daysRemaining = validTo
            ? Math.floor((new Date(validTo).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
            : null;
          const subjectCN =
            typeof cert?.subject?.CN === 'string'
              ? cert.subject.CN
              : Array.isArray(cert?.subject?.CN)
                ? cert.subject.CN[0]
                : null;
          const issuer =
            typeof cert?.issuer?.O === 'string'
              ? cert.issuer.O
              : typeof cert?.issuer?.CN === 'string'
                ? cert.issuer.CN
                : null;
          socket.end();
          resolve({
            ok: socket.authorized,
            protocol: proto,
            cipher: cipherInfo?.name || null,
            subjectCN,
            issuer,
            validFrom: cert?.valid_from || null,
            validTo,
            daysRemaining,
            error: socket.authorized ? undefined : String(socket.authorizationError || 'Unverified certificate'),
          });
        } catch (err) {
          socket.destroy();
          resolve({
            ok: false,
            protocol: null,
            cipher: null,
            subjectCN: null,
            issuer: null,
            validFrom: null,
            validTo: null,
            daysRemaining: null,
            error: err instanceof Error ? err.message : 'TLS inspection failed',
          });
        }
      },
    );

    socket.setTimeout(6000, () => {
      socket.destroy();
      resolve({
        ok: false,
        protocol: null,
        cipher: null,
        subjectCN: null,
        issuer: null,
        validFrom: null,
        validTo: null,
        daysRemaining: null,
        error: 'TLS handshake timed out',
      });
    });

    socket.on('error', (err) => {
      resolve({
        ok: false,
        protocol: null,
        cipher: null,
        subjectCN: null,
        issuer: null,
        validFrom: null,
        validTo: null,
        daysRemaining: null,
        error: err.message,
      });
    });
  });
}

async function probeEndpoint(url: string) {
  const t0 = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {'User-Agent': 'AQTS-Domain-Console/1.0'},
    });
    const latencyMs = Math.round(performance.now() - t0);
    const contentType = res.headers.get('content-type') || '';
    const server = res.headers.get('server') || null;
    const location = res.headers.get('location') || null;
    const wwwAuth = res.headers.get('www-authenticate') || null;
    let bodyJson: unknown = null;
    let bodyText: string | null = null;
    if (contentType.includes('application/json')) {
      try {
        bodyJson = await res.json();
      } catch {
        bodyText = null;
      }
    } else {
      const txt = await res.text();
      bodyText = txt.slice(0, 400);
    }
    return {
      url,
      status: res.status,
      ok: res.status >= 200 && res.status < 400,
      latencyMs,
      server,
      location,
      wwwAuthenticate: wwwAuth,
      contentType,
      json: bodyJson,
      preview: bodyText,
    };
  } catch (err) {
    return {
      url,
      status: 0,
      ok: false,
      latencyMs: Math.round(performance.now() - t0),
      server: null,
      location: null,
      wwwAuthenticate: null,
      contentType: '',
      json: null,
      preview: null,
      error: err instanceof Error ? err.message : 'Request failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveAppOrigin(req: express.Request): string {
  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL)) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'https';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host');
  return `${proto}://${host}`;
}

const BLOCKED_PROJECT_SEGMENTS = new Set(['node_modules', '.git', 'dist', '.next']);
const ALLOWED_PROJECT_EXTS = new Set(['.ts', '.tsx', '.js', '.json', '.html', '.css', '.md', '.txt']);

async function listSafeProjectFiles(rootDir: string, maxDepth = 3): Promise<string[]> {
  const results: string[] = [];
  async function walk(dir: string, depth: number) {
    if (depth > maxDepth || results.length >= 120) return;
    let entries;
    try {
      entries = await fs.readdir(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= 120) break;
      if (entry.name.startsWith('.') || BLOCKED_PROJECT_SEGMENTS.has(entry.name)) continue;
      if (entry.name.toLowerCase().includes('firebase-applet-config')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ALLOWED_PROJECT_EXTS.has(ext)) {
          results.push(path.relative(rootDir, fullPath).replace(/\\/g, '/'));
        }
      }
    }
  }
  await walk(rootDir, 0);
  return results.sort();
}

async function readSafeProjectFile(rootDir: string, relPath: string): Promise<{path: string; content: string}> {
  const cleaned = relPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.startsWith('.')) {
    throw new Error('Invalid or restricted file path.');
  }
  const parts = cleaned.split(/[\\/]/);
  if (parts.some((p) => !p || p.startsWith('.') || BLOCKED_PROJECT_SEGMENTS.has(p))) {
    throw new Error('Access to hidden or build/dependency directories is restricted.');
  }
  if (cleaned.toLowerCase().includes('firebase-applet-config') || cleaned.toLowerCase().includes('secret')) {
    throw new Error('Access to sensitive configuration files is restricted.');
  }
  const ext = path.extname(cleaned).toLowerCase();
  if (!ALLOWED_PROJECT_EXTS.has(ext)) {
    throw new Error(`Unsupported file extension: ${ext || 'none'}`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleaned);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Path traversal rejected.');
  }
  const raw = await fs.readFile(resolvedTarget, 'utf8');
  return {
    path: cleaned,
    content: raw.slice(0, 32_000),
  };
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function parseMcpResponse(res: Response): Promise<{
  status: number;
  mcpSessionId: string | null;
  messages: unknown[];
  rawText?: string;
}> {
  const mcpSessionId = res.headers.get('mcp-session-id');
  const contentType = res.headers.get('content-type') || '';
  const raw = await res.text();

  if (contentType.includes('text/event-stream')) {
    const messages: unknown[] = [];
    const blocks = raw.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const dataLines = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim());
      if (!dataLines.length) continue;
      const joined = dataLines.join('\n');
      if (joined === '[DONE]') continue;
      try {
        messages.push(JSON.parse(joined));
      } catch {
        messages.push({raw: joined});
      }
    }
    return {status: res.status, mcpSessionId, messages, rawText: messages.length ? undefined : raw.slice(0, 2000)};
  }

  try {
    const parsed = JSON.parse(raw);
    return {
      status: res.status,
      mcpSessionId,
      messages: Array.isArray(parsed) ? parsed : [parsed],
    };
  } catch {
    return {
      status: res.status,
      mcpSessionId,
      messages: [],
      rawText: raw.slice(0, 2000),
    };
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '1mb'}));
  app.use(cookieParser());

  // 0. GitHub 3P OAuth 2.0 + Bidirectional Repo Sync (cookie-authenticated, iframe-safe)
  const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
  const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
  const GITHUB_SCOPE = 'read:user repo';

  const GH_SESSION_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  const GH_PARTITIONED_SESSION_COOKIE_OPTS = {
    ...GH_SESSION_COOKIE_OPTS,
    partitioned: true,
  };

  const GH_STATE_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  const GH_IFRAME_NONCE_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    partitioned: true,
    path: '/api/auth',
  };

  function getGitHubToken(req: express.Request): string | null {
    const directSid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const partSid = req.cookies?.[PARTITIONED_SESSION_COOKIE_NAME] as string | undefined;
    return getSessionToken(directSid) || getSessionToken(partSid);
  }

  async function githubApi(token: string, apiPath: string, init: RequestInit = {}) {
    const res = await fetch(`https://api.github.com${apiPath}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'AQTS-Domain-Console/1.1',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.headers || {}),
      },
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = {message: text};
    }
    return {ok: res.ok, status: res.status, json};
  }

  app.get('/api/auth/url', (_req, res) => {
    const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
    if (!clientId) {
      res.status(500).json({error: 'GITHUB_CLIENT_ID is not configured in Settings > Secrets.'});
      return;
    }
    const {state, nonce} = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...GH_STATE_COOKIE_OPTS,
      maxAge: 10 * 60 * 1000,
    });
    res.cookie(IFRAME_NONCE_COOKIE_NAME, nonce, {
      ...GH_IFRAME_NONCE_COOKIE_OPTS,
      maxAge: 10 * 60 * 1000,
    });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: GITHUB_SCOPE,
      state,
    });
    res.json({url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}`, state});
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, GH_STATE_COOKIE_OPTS);

    if (error || !code) {
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, error || 'Missing authorization code'));
      return;
    }

    const stateCheck = consumeOAuthStateWithFallback(state, stateNonce);
    if (!stateCheck.ok) {
      const msg =
        stateCheck.reason === 'expired_state'
          ? 'OAuth state expired or already used — close this window and click Connect again.'
          : 'Invalid OAuth state';
      res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
      return;
    }

    const clientId = process.env['GITHUB_CLIENT_ID']?.trim() || '';
    const clientSecret = process.env['GITHUB_CLIENT_SECRET']?.trim() || '';
    if (!clientId || !clientSecret) {
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'GitHub OAuth credentials not configured'));
      return;
    }

    try {
      const tokenResp = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
      });
      const tokenData = (await tokenResp.json()) as {access_token?: string; error?: string; error_description?: string};
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
      }

      if (stateCheck.mode === 'pickup' && state) {
        savePendingPickup(state, tokenData.access_token, stateCheck.nonceHash);
        res.type('html').send(renderOAuthPickupHtml(state));
        return;
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSessionToken(sessionId, tokenData.access_token);
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...GH_SESSION_COOKIE_OPTS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('GitHub OAuth callback error:', err);
      res.status(500).type('html').send(renderOAuthCallbackHtml(false, 'Token exchange failed'));
    }
  });

  app.post('/api/auth/complete', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    const state = typeof req.body?.state === 'string' ? req.body.state : undefined;
    const iframeNonce = req.cookies?.[IFRAME_NONCE_COOKIE_NAME] as string | undefined;
    res.clearCookie(IFRAME_NONCE_COOKIE_NAME, GH_IFRAME_NONCE_COOKIE_OPTS);

    const claim = claimPendingPickup(state, iframeNonce);
    if (!claim.ok) {
      res.status(400).json({error: claim.reason});
      return;
    }

    const sessionId = crypto.randomBytes(32).toString('hex');
    saveSessionToken(sessionId, claim.accessToken);
    res.cookie(PARTITIONED_SESSION_COOKIE_NAME, sessionId, {
      ...GH_PARTITIONED_SESSION_COOKIE_OPTS,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.json({ok: true});
  });

  app.get('/api/auth/status', async (req, res) => {
    const configured = Boolean(process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim());
    const token = getGitHubToken(req);
    if (!token) {
      res.json({connected: false, configured});
      return;
    }
    const profileRes = await githubApi(token, '/user').catch(() => null);
    if (!profileRes || !profileRes.ok) {
      res.json({connected: true, configured, user: null});
      return;
    }
    const u = profileRes.json as {login?: string; name?: string; avatar_url?: string; html_url?: string};
    res.json({
      connected: true,
      configured,
      user: {
        login: u.login || '',
        name: u.name || u.login || '',
        avatarUrl: u.avatar_url || '',
        htmlUrl: u.html_url || '',
      },
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    deleteSessionToken(req.cookies?.[SESSION_COOKIE_NAME] as string | undefined);
    deleteSessionToken(req.cookies?.[PARTITIONED_SESSION_COOKIE_NAME] as string | undefined);
    res.clearCookie(SESSION_COOKIE_NAME, GH_SESSION_COOKIE_OPTS);
    res.clearCookie(PARTITIONED_SESSION_COOKIE_NAME, GH_PARTITIONED_SESSION_COOKIE_OPTS);
    res.json({ok: true});
  });

  app.get('/api/hub/status', (_req, res) => {
    res.json({
      appUrl: resolveAppOrigin(_req),
      providers: listProvidersPublic(),
    });
  });

  app.post('/api/hub/providers/update', (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    const id = req.body?.id;
    if (
      typeof id !== 'string' ||
      !['gemini', 'groq', 'openrouter', 'mistral', 'github', 'cerebras', 'sambanova', 'pollinations'].includes(id)
    ) {
      res.status(400).json({error: 'Unknown AI provider.'});
      return;
    }
    try {
      const providers = updateProviderConfig(id as ProviderId, {
        enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
        priority: typeof req.body?.priority === 'number' ? req.body.priority : undefined,
        defaultModel: typeof req.body?.defaultModel === 'string' ? req.body.defaultModel : undefined,
      });
      res.json({providers});
    } catch (error) {
      res.status(400).json({error: error instanceof Error ? error.message : 'Provider update failed.'});
    }
  });

  app.get('/api/hub/diagnostics', async (req, res) => {
    const session = getSessionFromReq(req);
    const providerStatus = listProvidersPublic();
    res.json({
      checkedAt: new Date().toISOString(),
      hubUrl: resolveAppOrigin(req),
      checks: [
        {
          id: 'ai-providers',
          label: 'AI providers',
          ok: providerStatus.some((provider) => provider.enabled && provider.configured),
          detail: `${providerStatus.filter((provider) => provider.enabled && provider.configured).length}/${providerStatus.length} ready`,
        },
        {
          id: 'github-session',
          label: 'GitHub session',
          ok: Boolean(getGitHubToken(req)),
          detail: getGitHubToken(req) ? 'connected' : 'not connected',
        },
        {
          id: 'google-session',
          label: 'Google/MCP session',
          ok: Boolean(session),
          detail: session ? 'connected' : 'not connected',
        },
      ],
    });
  });

  app.post('/api/hub/chat', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    const messages = Array.isArray(req.body?.messages)
      ? (req.body.messages as unknown[])
          .filter(
            (message): message is {role: 'system' | 'user' | 'assistant'; content: string} =>
              typeof message === 'object' &&
              message !== null &&
              typeof (message as {role?: unknown}).role === 'string' &&
              ['system', 'user', 'assistant'].includes((message as {role: string}).role) &&
              typeof (message as {content?: unknown}).content === 'string',
          )
          .map((message) => ({role: message.role, content: message.content.slice(0, 16_000)}))
          .slice(-12)
      : [];
    if (!messages.length) {
      res.status(400).json({error: 'At least one chat message is required.'});
      return;
    }

    const lastMessage = [...messages].reverse().find((message) => message.role === 'user');
    const prompt = lastMessage?.content.trim() || '';
    const t0 = performance.now();

    if (prompt.toLowerCase().startsWith('/github')) {
      const token = getGitHubToken(req);
      if (!token) {
        res.status(401).json({error: 'GitHub sign-in required. Open GitHub and connect your account first.'});
        return;
      }
      const [command, ...args] = prompt.trim().split(/\s+/);
      const subcommand = args[0]?.toLowerCase();
      const rest = args.slice(1).join(' ').trim();

      try {
        if (!subcommand || subcommand === 'help') {
          res.json({
            providerName: 'GitHub Channel',
            model: 'github-command',
            content: [
              'ხელმისაწვდომი GitHub ბრძანებები:',
              '/github repos',
              '/github create <repository-name>',
              '/github status',
            ].join('\n'),
            latencyMs: Math.round(performance.now() - t0),
          });
          return;
        }

        if (subcommand === 'repos') {
          const ghRes = await githubApi(token, '/user/repos?sort=updated&per_page=20');
          if (!ghRes.ok) {
            res.status(ghRes.status).json({error: 'Failed to load GitHub repositories.'});
            return;
          }
          const repos = Array.isArray(ghRes.json)
            ? (ghRes.json as {full_name?: string; private?: boolean}[])
                .slice(0, 20)
                .map((repo) => `- ${repo.full_name}${repo.private ? ' (private)' : ''}`)
            : [];
          res.json({
            providerName: 'GitHub Channel',
            model: 'github-command',
            content: repos.length ? repos.join('\n') : 'რეპოზიტორიები ვერ მოიძებნა.',
            latencyMs: Math.round(performance.now() - t0),
          });
          return;
        }

        if (subcommand === 'create') {
          if (!/^[a-zA-Z0-9._-]{1,100}$/.test(rest)) {
            res.status(400).json({error: 'Usage: /github create <repository-name>'});
            return;
          }
          const ghRes = await githubApi(token, '/user/repos', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              name: rest,
              private: true,
              auto_init: true,
              description: 'Created from AQTS Unified AI Control Channel',
            }),
          });
          if (!ghRes.ok) {
            const msg = (ghRes.json as {message?: string} | null)?.message || 'Failed to create repository.';
            res.status(ghRes.status).json({error: msg});
            return;
          }
          const repo = ghRes.json as {full_name?: string; html_url?: string};
          res.json({
            providerName: 'GitHub Channel',
            model: 'github-command',
            content: `Repository created: ${repo.full_name || rest}\n${repo.html_url || ''}`,
            latencyMs: Math.round(performance.now() - t0),
          });
          return;
        }

        if (subcommand === 'status') {
          const ghRes = await githubApi(token, '/user');
          if (!ghRes.ok) {
            res.status(ghRes.status).json({error: 'Failed to read GitHub status.'});
            return;
          }
          const user = ghRes.json as {login?: string};
          res.json({
            providerName: 'GitHub Channel',
            model: 'github-command',
            content: `GitHub connected as @${user.login || 'unknown'}.`,
            latencyMs: Math.round(performance.now() - t0),
          });
          return;
        }

        res.status(400).json({error: 'Unknown GitHub command. Type /github help.'});
      } catch (error) {
        res.status(500).json({error: error instanceof Error ? error.message : 'GitHub command failed.'});
      }
      return;
    }

    try {
      const requestedModel =
        typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 120) : 'cascade/auto';
      const result = await runCascadingChat({requestedModel, messages: messages as ChatMessage[]});
      res.json({
        providerName: result.providerName,
        model: result.model,
        content: result.content,
        latencyMs: result.latencyMs,
        attempts: result.attempts,
      });
    } catch (error) {
      const err = error as Error & {attempts?: unknown};
      res.status(502).json({
        error: err.message || 'AI request failed.',
        attempts: err.attempts,
      });
    }
  });

  app.get('/api/github/repos', async (req, res) => {
    const token = getGitHubToken(req);
    if (!token) {
      res.status(401).json({error: 'GitHub sign-in required.'});
      return;
    }
    const ghRes = await githubApi(token, '/user/repos?sort=updated&per_page=30');
    if (!ghRes.ok) {
      res.status(ghRes.status).json({error: 'Failed to load GitHub repositories.'});
      return;
    }
    const list = (Array.isArray(ghRes.json) ? ghRes.json : []).map(
      (r: {
        id?: number;
        name?: string;
        full_name?: string;
        private?: boolean;
        default_branch?: string;
        language?: string | null;
        html_url?: string;
        updated_at?: string;
      }) => ({
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        private: Boolean(r.private),
        defaultBranch: r.default_branch || 'main',
        language: r.language || null,
        htmlUrl: r.html_url || '',
        updatedAt: r.updated_at || null,
      }),
    );
    res.json({repos: list});
  });

  app.post('/api/github/repos/create', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    const token = getGitHubToken(req);
    if (!token) {
      res.status(401).json({error: 'GitHub sign-in required.'});
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const isPrivate = req.body?.private !== false;
    if (!name || !/^[a-zA-Z0-9._-]{1,100}$/.test(name)) {
      res.status(400).json({error: 'Enter a valid repository name (letters, numbers, ., _, -).'});
      return;
    }
    const ghRes = await githubApi(token, '/user/repos', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        name,
        private: isPrivate,
        auto_init: true,
        description: 'Synchronized with AQTS Unified AI & Domain Control Console',
      }),
    });
    if (!ghRes.ok) {
      const msg = (ghRes.json as {message?: string} | null)?.message || 'Failed to create repository.';
      res.status(ghRes.status).json({error: msg});
      return;
    }
    const r = ghRes.json as {id?: number; name?: string; full_name?: string; private?: boolean; default_branch?: string; html_url?: string};
    res.json({
      repo: {
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        private: Boolean(r.private),
        defaultBranch: r.default_branch || 'main',
        htmlUrl: r.html_url || '',
      },
    });
  });

  app.get('/api/github/repos/:owner/:repo/contents', async (req, res) => {
    const token = getGitHubToken(req);
    if (!token) {
      res.status(401).json({error: 'GitHub sign-in required.'});
      return;
    }
    const owner = req.params.owner;
    const repo = req.params.repo;
    if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      res.status(400).json({error: 'Invalid owner or repository name.'});
      return;
    }
    const subPath = typeof req.query['path'] === 'string' ? req.query['path'].replace(/^\/+/, '') : '';
    const encodedPath = subPath
      ? `/${subPath.split('/').map((seg) => encodeURIComponent(seg)).join('/')}`
      : '';
    const ghRes = await githubApi(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents${encodedPath}`);
    if (!ghRes.ok) {
      res.status(ghRes.status).json({error: 'Unable to fetch repository contents.'});
      return;
    }
    res.json({contents: ghRes.json});
  });

  app.post('/api/github/sync', async (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({error: 'Forbidden origin'});
      return;
    }
    const token = getGitHubToken(req);
    if (!token) {
      res.status(401).json({error: 'GitHub sign-in required.'});
      return;
    }
    const repoFullName = typeof req.body?.repoFullName === 'string' ? req.body.repoFullName.trim() : '';
    const commitMessage =
      typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim().slice(0, 140)
        : `Sync AQTS Control Console (${new Date().toISOString()})`;
    if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repoFullName)) {
      res.status(400).json({error: 'Select a valid target repository (owner/repo).'});
      return;
    }

    const [owner, repo] = repoFullName.split('/');
    try {
      const repoInfo = await githubApi(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
      if (!repoInfo.ok) {
        res.status(repoInfo.status).json({error: 'Target repository not found or inaccessible.'});
        return;
      }
      const branch = (repoInfo.json as {default_branch?: string; html_url?: string})?.default_branch || 'main';
      const htmlUrl = (repoInfo.json as {html_url?: string})?.html_url || `https://github.com/${repoFullName}`;

      let refRes = await githubApi(
        token,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
      );
      if (!refRes.ok) {
        // Empty repository: bootstrap README.md so Git Data API has a head commit
        await githubApi(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/README.md`, {
          method: 'PUT',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            message: 'Initialize repository for AQTS sync',
            content: Buffer.from('# AQTS Unified Control Console\n').toString('base64'),
            branch,
          }),
        });
        refRes = await githubApi(
          token,
          `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
        );
      }

      const parentSha = (refRes.json as {object?: {sha?: string}} | null)?.object?.sha;
      if (!parentSha) {
        res.status(500).json({error: 'Could not resolve target branch head commit.'});
        return;
      }

      const parentCommit = await githubApi(
        token,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${parentSha}`,
      );
      const baseTreeSha = (parentCommit.json as {tree?: {sha?: string}} | null)?.tree?.sha;

      const safeFiles = await listSafeProjectFiles(__dirname, 3);
      const treeEntries: {path: string; mode: string; type: string; sha: string}[] = [];

      for (const relPath of safeFiles.slice(0, 60)) {
        const fileData = await readSafeProjectFile(__dirname, relPath);
        const blobRes = await githubApi(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({content: fileData.content, encoding: 'utf-8'}),
        });
        const blobSha = (blobRes.json as {sha?: string} | null)?.sha;
        if (blobRes.ok && blobSha) {
          treeEntries.push({path: relPath, mode: '100644', type: 'blob', sha: blobSha});
        }
      }

      if (!treeEntries.length) {
        res.status(400).json({error: 'No workspace files available to synchronize.'});
        return;
      }

      const treeRes = await githubApi(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          ...(baseTreeSha ? {base_tree: baseTreeSha} : {}),
          tree: treeEntries,
        }),
      });
      const newTreeSha = (treeRes.json as {sha?: string} | null)?.sha;
      if (!treeRes.ok || !newTreeSha) {
        res.status(500).json({error: 'Failed to create Git tree on GitHub.'});
        return;
      }

      const commitRes = await githubApi(token,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            message: commitMessage,
            tree: newTreeSha,
            parents: [parentSha],
          }),
        },
      );
      const commitSha = (commitRes.json as {sha?: string} | null)?.sha;
      if (!commitRes.ok || !commitSha) {
        res.status(commitRes.status || 500).json({error: 'Failed to create GitHub commit.'});
        return;
      }

      const updateRef = await githubApi(
        token,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`,
        {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({sha: commitSha, force: false}),
        },
      );
      if (!updateRef.ok) {
        res.status(updateRef.status).json({error: 'Commit was created but the target branch could not be advanced.'});
        return;
      }

      res.json({
        success: true,
        repository: repoFullName,
        branch,
        commitSha,
        commitUrl: `https://github.com/${repoFullName}/commit/${commitSha}`,
        filesSynced: treeEntries.length,
        files: treeEntries.map((entry) => entry.path),
      });
    } catch (error) {
      console.error('GitHub repository sync failed:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'GitHub repository sync failed.',
      });
    }
  });

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`AQTS Control Console server listening on port ${PORT}`);
  });
  server.on('error', (error) => {
    console.error('AQTS Control Console server failed to start:', error);
    process.exitCode = 1;
  });
}

void startServer().catch((error) => {
  console.error('AQTS Control Console startup failed:', error);
  process.exitCode = 1;
});