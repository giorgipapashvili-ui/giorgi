export type ActiveTab = 'overview' | 'hub' | 'github' | 'bridge' | 'mcp' | 'oauth' | 'duckdns';

export interface GitHubUser {
  login: string;
  name: string;
  avatarUrl: string;
  htmlUrl: string;
}

export interface GitHubStatus {
  connected: boolean;
  configured: boolean;
  user?: GitHubUser | null;
}

export interface GitHubRepo {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  language: string | null;
  htmlUrl: string;
  updatedAt: string | null;
}

export interface HubProviderInfo {
  id: 'gemini' | 'groq' | 'openrouter' | 'mistral' | 'github' | 'cerebras' | 'sambanova' | 'pollinations';
  name: string;
  endpoint: string;
  defaultModel: string;
  requiresKey: boolean;
  enabled: boolean;
  priority: number;
  configured: boolean;
  keySource: 'env' | 'runtime' | 'keyless' | 'missing';
}

export interface EndpointProbe {
  path: string;
  url: string;
  status: number;
  ok: boolean;
  latencyMs: number;
  server: string | null;
  location: string | null;
  wwwAuthenticate: string | null;
  contentType: string;
  json: unknown;
  preview: string | null;
  error?: string;
  corsPreflight?: {
    status: number;
    allowOrigin: string | null;
    allowMethods: string | null;
    allowHeaders: string | null;
    location: string | null;
    error?: string;
  };
  bearerCheck?: {
    status: number;
    location: string | null;
    wwwAuthenticate: string | null;
    contentType: string | null;
    error?: string;
  };
  findings?: string[];
}

export interface InspectResult {
  checkedAt: string;
  hostname: string;
  origin: string;
  dns: {
    addresses: {address: string; family: number}[];
    latencyMs: number;
  };
  tls: {
    ok: boolean;
    protocol: string | null;
    cipher: string | null;
    subjectCN: string | null;
    issuer: string | null;
    validFrom: string | null;
    validTo: string | null;
    daysRemaining: number | null;
    error?: string;
  };
  serverHeader: string | null;
  health: {
    status?: string;
    service?: string;
    canonicalMediator?: string;
    [key: string]: unknown;
  } | null;
  oauthProtectedResource: {
    resource?: string;
    authorization_servers?: string[];
    scopes_supported?: string[];
    claims_supported?: string[];
  } | null;
  oauthAuthorizationServer: {
    issuer?: string;
    authorization_endpoint?: string;
    token_endpoint?: string;
    registration_endpoint?: string;
    revocation_endpoint?: string;
    grant_types_supported?: string[];
    code_challenge_methods_supported?: string[];
    scopes_supported?: string[];
  } | null;
  endpoints: EndpointProbe[];
}

export interface ActiveSession {
  sessionId: string;
  targetOrigin: string;
  mcpUrl: string;
  scope: string | null;
  expiresAt: number | null;
  hasRefreshToken: boolean;
  authMode: 'oauth' | 'manual';
  remoteToolsCount?: number;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, {type?: string; description?: string; default?: unknown; enum?: string[]}>;
    required?: string[];
  };
}

export interface McpResource {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: {name: string; description?: string; required?: boolean}[];
}

export interface HubDiagnosticCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface HubDiagnosticsResult {
  checkedAt: string;
  hubUrl: string;
  checks: HubDiagnosticCheck[];
}
