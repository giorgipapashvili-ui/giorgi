import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 5000;

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

interface PendingPickupEntry {
  accessToken: string;
  nonceHash: string;
  expiresAt: number;
}

interface SessionEntry {
  accessToken: string;
  expiresAt: number;
}

const PICKUP_TTL_MS = 2 * 60 * 1000;
const MAX_PENDING_PICKUPS = 1000;

const globalStore = globalThis as typeof globalThis & {
  __oauthPendingStates?: Map<string, PendingStateEntry>;
  __oauthPendingPickups?: Map<string, PendingPickupEntry>;
  __oauthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalStore.__oauthPendingStates ??= new Map());
const pendingPickups = (globalStore.__oauthPendingPickups ??= new Map());
const sessions = (globalStore.__oauthSessions ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const IFRAME_NONCE_COOKIE_NAME = 'oauth_iframe_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';
export const PARTITIONED_SESSION_COOKIE_NAME = 'oauth_session_p';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  return Boolean(originHeader && originHeader === getExpectedOrigin());
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeHashMatch(expectedHash: string, rawNonce: string): boolean {
  const expectedBuf = Buffer.from(expectedHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(rawNonce), 'utf8');
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function createOAuthState(): {state: string; nonce: string} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return {state, nonce};
}

export type ConsumeOAuthStateResult =
  | {ok: true; mode: 'direct'}
  | {ok: true; mode: 'pickup'; nonceHash: string}
  | {ok: false; reason: 'missing_state' | 'expired_state' | 'nonce_mismatch'};

export function consumeOAuthStateWithFallback(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): ConsumeOAuthStateResult {
  if (!incomingState) return {ok: false, reason: 'missing_state'};
  const entry = pendingStates.get(incomingState);
  if (!entry) return {ok: false, reason: 'expired_state'};
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return {ok: false, reason: 'expired_state'};

  if (cookieNonce) {
    if (!constantTimeHashMatch(entry.nonceHash, cookieNonce)) {
      return {ok: false, reason: 'nonce_mismatch'};
    }
    return {ok: true, mode: 'direct'};
  }

  // Unpartitioned cookie was not sent by browser (e.g. 3P cookies blocked in iframe).
  // Require the initiating iframe to claim via its partitioned HttpOnly nonce cookie.
  return {ok: true, mode: 'pickup', nonceHash: entry.nonceHash};
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): boolean {
  const res = consumeOAuthStateWithFallback(incomingState, cookieNonce);
  return res.ok && res.mode === 'direct';
}

export function savePendingPickup(state: string, accessToken: string, nonceHash: string): void {
  const now = Date.now();
  for (const [key, entry] of pendingPickups.entries()) {
    if (entry.expiresAt <= now) pendingPickups.delete(key);
  }
  while (pendingPickups.size >= MAX_PENDING_PICKUPS) {
    const oldestKey = pendingPickups.keys().next().value;
    if (!oldestKey) break;
    pendingPickups.delete(oldestKey);
  }
  pendingPickups.set(state, {
    accessToken,
    nonceHash,
    expiresAt: now + PICKUP_TTL_MS,
  });
}

export function claimPendingPickup(
  state: string | undefined,
  iframeNonce: string | undefined,
): {ok: true; accessToken: string} | {ok: false; reason: string} {
  if (!state) return {ok: false, reason: 'Missing OAuth state'};
  const entry = pendingPickups.get(state);
  if (!entry) return {ok: false, reason: 'OAuth handoff expired or already claimed'};
  pendingPickups.delete(state);
  if (entry.expiresAt <= Date.now()) return {ok: false, reason: 'OAuth handoff expired'};
  if (!iframeNonce) {
    return {ok: false, reason: 'ბრაუზერმა დაბლოკა ქუქი (iframe). სცადეთ ჩვეულებრივი Chrome ფანჯრით.'};
  }
  if (!constantTimeHashMatch(entry.nonceHash, iframeNonce)) {
    return {ok: false, reason: 'OAuth browser nonce mismatch'};
  }
  return {ok: true, accessToken: entry.accessToken};
}

export function saveSessionToken(sessionId: string, accessToken: string): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {accessToken, expiresAt: now + SESSION_TTL_MS});
}

export function getSessionToken(sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry.accessToken;
}

export function deleteSessionToken(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? {type: 'OAUTH_AUTH_SUCCESS'}
    : {type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed'};
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub authentication successful. This window will close automatically.'
    : errorMessage || 'GitHub authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>GitHub OAuth Callback</title></head>
  <body style="font-family:sans-serif;padding:32px;color:#0f172a">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else if (msg.type === 'OAUTH_AUTH_SUCCESS') {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

export function renderOAuthPickupHtml(state: string): string {
  const safeJson = JSON.stringify({type: 'OAUTH_AUTH_PICKUP', state}).replace(/</g, '\\u003c');
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>GitHub OAuth Callback</title></head>
  <body style="font-family:sans-serif;padding:32px;color:#0f172a">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        }
      })();
    </script>
    <p>GitHub ავტორიზაცია დადასტურდა. შეგიძლიათ დახუროთ ეს ფანჯარა და დაბრუნდეთ აპლიკაციაში.</p>
  </body>
</html>`;
}
