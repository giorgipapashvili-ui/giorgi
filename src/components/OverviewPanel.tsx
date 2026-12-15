import {useEffect, useState, type FormEvent} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  FolderGit2,
  Globe,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type {ActiveSession, ActiveTab, GitHubStatus, InspectResult} from '../types';

interface OverviewPanelProps {
  host: string;
  data: InspectResult | null;
  loading: boolean;
  error: string | null;
  session: ActiveSession | null;
  githubStatus: GitHubStatus | null;
  onSessionChange: (session: ActiveSession | null) => void;
  onRefresh: () => void;
  onChangeHost: (host: string) => void;
  onOpenTab: (tab: ActiveTab) => void;
}

export function OverviewPanel({
  host,
  data,
  loading,
  error,
  session,
  githubStatus,
  onSessionChange,
  onRefresh,
  onChangeHost,
  onOpenTab,
}: OverviewPanelProps) {
  const [startingAuth, setStartingAuth] = useState(false);
  const [pendingAuth, setPendingAuth] = useState<{state: string; authUrl: string} | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [hostDraft, setHostDraft] = useState(host);

  useEffect(() => {
    setHostDraft(host);
  }, [host]);

  useEffect(() => {
    if (!pendingAuth) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/oauth/poll?state=${encodeURIComponent(pendingAuth.state)}`, {
          credentials: 'include',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled && json.ready && json.sessionId) {
          setPendingAuth(null);
          onSessionChange({
            sessionId: json.sessionId,
            targetOrigin: json.targetOrigin,
            mcpUrl: json.mcpUrl,
            scope: json.scope,
            expiresAt: json.expiresAt,
            hasRefreshToken: json.hasRefreshToken,
            authMode: json.authMode,
            remoteToolsCount: json.remoteToolsCount,
          });
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pendingAuth, onSessionChange]);

  async function handleQuickGoogleAuth() {
    setStartingAuth(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/oauth/start', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({host, scope: 'aqts offline_access'}),
      });
      const json = await res.json();
      if (!res.ok) {
        setAuthError(json.error || 'Google ავტორიზაციის დაწყება ვერ მოხერხდა.');
      } else {
        setPendingAuth({state: json.state, authUrl: json.authUrl});
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'ქსელის შეცდომა.');
    } finally {
      setStartingAuth(false);
    }
  }

  async function handleCopyUniversalInvite() {
    const origin = window.location.origin;
    const inviteText = `Connect to my production domain and Unified AI & Workspace Hub using Google Authentication only (no custom API keys or passcodes required):

1. Primary Remote MCP Server (OAuth 2.1 + PKCE + Google Sign-In — for ChatGPT, Claude, Cursor, VS Code):
   - MCP URL: https://${host}/mcp
   - Protected Resource Metadata: https://${host}/.well-known/oauth-protected-resource
   - Authorization Server Metadata: https://${host}/.well-known/oauth-authorization-server
   - Required RFC 8707 Resource: https://${host}/mcp
   - Scopes: aqts offline_access

2. Unified AI & Project Hub (14 MCP Tools, 4 Resources, 3 Prompts + Cascade Gateway):
   - LLMs Index: ${origin}/llms.txt
   - Hub Manifest: ${origin}/.well-known/mcp.json
   - OpenAPI 3.1 Schema (Custom GPT Actions): ${origin}/openapi.json
   - Unified MCP URL (Streamable HTTP JSON-RPC 2.0): ${origin}/hub/mcp
   - OpenAI-Compatible Base URL: ${origin}/v1 (model: cascade/auto)
   - Google Auth Header: Authorization: Bearer $(gcloud auth print-access-token)`;
    await navigator.clipboard.writeText(inviteText);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 1800);
  }

  function handleHostSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = hostDraft.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (cleaned) onChangeHost(cleaned);
  }

  const healthOk = data?.health?.status === 'ok';
  const primaryIp = data?.dns.addresses[0]?.address || '—';

  return (
    <div className="space-y-6">
      {/* 1. Compact Single-Line Status Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {healthOk ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            )}
            <h1 className="text-lg font-semibold text-slate-900 font-mono">{host}</h1>
          </div>
          <p className="text-xs text-slate-500">
            სერვერი: {healthOk ? 'მუშაობს' : loading ? 'მოწმდება...' : 'შეამოწმეთ'}
            <span aria-hidden="true"> · </span>
            IP: <span className="font-mono tabular-nums">{primaryIp}</span>
            {data?.tls.daysRemaining !== null && data?.tls.daysRemaining !== undefined && (
              <>
                <span aria-hidden="true"> · </span>
                SSL: <span className="font-mono tabular-nums">{data.tls.daysRemaining} დღე</span>
              </>
            )}
            <span aria-hidden="true"> · </span>
            ფონური AI ჰაბი მზადაა
          </p>
        </div>

        <div className="flex items-center gap-2">
          <a
            href={`https://${host}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            საიტის გახსნა
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            განახლება
          </button>
        </div>
      </div>

      {(error || authError) && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 text-sm text-red-700">
          {authError || error}
        </div>
      )}

      {/* 2. Only What Requires Human Action */}
      <div className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          რაც მხოლოდ თქვენ უნდა გააკეთოთ (ხელით სამართავი)
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Step 1: Google Sign-In (AI cannot click consent in user browser) */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                {session ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <h3 className="text-sm font-semibold text-slate-900">1. Google-ით შესვლა</h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {session
                  ? `დაკავშირებულია · MCP სინქრონიზებულია${
                      typeof session.remoteToolsCount === 'number' && session.remoteToolsCount > 0
                        ? ` (${session.remoteToolsCount})`
                        : ''
                    }.`
                  : 'დაადასტურეთ Google შესვლა დომეინზე — სესია თავად განახლდება.'}
              </p>
            </div>

            {session ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenTab('mcp')}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
                >
                  MCP მართვა
                </button>
                <button
                  type="button"
                  onClick={() => onOpenTab('oauth')}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                >
                  სესია
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={handleQuickGoogleAuth}
                  disabled={startingAuth}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {startingAuth ? 'ბმული მზადდება...' : 'Google-ით შესვლა'}
                </button>
                {pendingAuth && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <a
                      href={pendingAuth.authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 whitespace-nowrap"
                    >
                      დადასტურება
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Step 2: GitHub OAuth Sync */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <FolderGit2
                  className={`w-4 h-4 shrink-0 ${githubStatus?.connected ? 'text-emerald-600' : 'text-slate-700'}`}
                />
                <h3 className="text-sm font-semibold text-slate-900">2. GitHub სინქრონიზაცია</h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {githubStatus?.connected
                  ? `დაკავშირებულია${githubStatus.user?.login ? ` (@${githubStatus.user.login})` : ''}. შეგიძლიათ ატვირთოთ პროექტი.`
                  : 'მიაერთეთ GitHub OAuth-ით, რომ პროექტი ატვირთოთ რეპოზიტორიაში.'}
              </p>
            </div>

            <div>
              <button
                type="button"
                onClick={() => onOpenTab('github')}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
              >
                {githubStatus?.connected ? 'სინქრონიზაცია / Push' : 'GitHub-ით შესვლა'}
              </button>
            </div>
          </div>

          {/* Step 3: Copy AI / ChatGPT Invite */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <Copy className="w-4 h-4 text-slate-700 shrink-0" />
                <h3 className="text-sm font-semibold text-slate-900">3. გარე AI (ChatGPT, IDE)</h3>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                დააკოპირეთ მოწვევა და ჩასვით ChatGPT-ში, Cursor-ში ან Claude-ში.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyUniversalInvite}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedInvite ? 'დაკოპირდა!' : 'AI მოწვევა'}
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('hub')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                ჩატი
              </button>
            </div>
          </div>
        </div>

        {/* Step 4: Occasional Manual Server Actions */}
        <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs text-slate-600">
            <span className="font-semibold text-slate-900">სერვერის ხელით ცვლილება (საჭიროებისას):</span>{' '}
            DuckDNS IP ან Ubuntu <span className="font-mono">/bridge/</span> SSH შესწორება.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenTab('duckdns')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5" />
              DuckDNS IP
            </button>
            <button
              type="button"
              onClick={() => onOpenTab('bridge')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 whitespace-nowrap"
            >
              <Terminal className="w-3.5 h-3.5" />
              /bridge/ SSH ფიქსი
            </button>
          </div>
        </div>
      </div>

      {/* Hidden Background Details for Advanced Inspection */}
      <details className="bg-white border border-slate-200 rounded-lg overflow-hidden group">
        <summary className="px-5 py-3 cursor-pointer flex items-center justify-between text-xs font-medium text-slate-600 hover:bg-slate-50 select-none">
          <span>ავტომატური ფონური სერვისები და დომეინის შეცვლა (დამალული)</span>
          <ChevronDown className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180" />
        </summary>
        <div className="p-5 border-t border-slate-200 space-y-4 text-xs">
          <form onSubmit={handleHostSubmit} className="flex flex-wrap items-center gap-2">
            <label className="text-slate-600 font-medium">მიზნობრივი დომეინი:</label>
            <input
              type="text"
              value={hostDraft}
              onChange={(e) => setHostDraft(e.target.value)}
              className="px-3 py-1.5 font-mono bg-white border border-slate-300 rounded-md w-64 focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            <button
              type="submit"
              className="px-3 py-1.5 font-medium text-slate-800 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200"
            >
              შეცვლა
            </button>
          </form>

          <div className="text-slate-600 font-mono flex flex-wrap gap-x-4 gap-y-1">
            <span>AI Discovery:</span>
            <a href="/llms.txt" target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-900">
              /llms.txt
            </a>
            <a href="/openapi.json" target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-900">
              /openapi.json
            </a>
            <a
              href="/.well-known/mcp.json"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-slate-900"
            >
              /.well-known/mcp.json
            </a>
            <span>· /hub/mcp (14 tools, 4 resources, 3 prompts)</span>
          </div>

          {data && (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse font-mono text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="py-2 px-3">Path</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Time</th>
                    <th className="py-2 px-3">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {data.endpoints.map((ep) => (
                    <tr key={ep.path}>
                      <td className="py-2 px-3 text-slate-900">{ep.path}</td>
                      <td className="py-2 px-3">{ep.status || 'ERR'}</td>
                      <td className="py-2 px-3 text-right tabular-nums">{ep.latencyMs} ms</td>
                      <td className="py-2 px-3 text-slate-500 truncate max-w-xs">
                        {ep.error || ep.location || ep.wwwAuthenticate || ep.contentType || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
