import {useEffect, useState} from 'react';
import {AlertCircle, CheckCircle2, ExternalLink, LogOut, RefreshCw, ShieldCheck} from 'lucide-react';
import type {ActiveSession, InspectResult} from '../types';

interface OAuthPanelProps {
  host: string;
  inspectData: InspectResult | null;
  session: ActiveSession | null;
  onSessionChange: (session: ActiveSession | null) => void;
  onGoToMcp: () => void;
}

export function OAuthPanel({
  host,
  inspectData,
  session,
  onSessionChange,
  onGoToMcp,
}: OAuthPanelProps) {
  const [starting, setStarting] = useState(false);
  const [pendingAuth, setPendingAuth] = useState<{
    state: string;
    authUrl: string;
  } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
          setNotice('Google ავტორიზაცია წარმატებით დასრულდა.');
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

  async function handleStartGoogleOAuth() {
    setStarting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/oauth/start', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({host, scope: 'aqts offline_access'}),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'Google ავტორიზაციის დაწყება ვერ მოხერხდა.');
      } else {
        setPendingAuth({state: json.state, authUrl: json.authUrl});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ქსელის შეცდომა.');
    } finally {
      setStarting(false);
    }
  }

  async function handleRefreshToken() {
    if (!session) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/oauth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: {'x-mcp-session': session.sessionId},
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'სესიის განახლება ვერ მოხერხდა.');
      } else {
        onSessionChange({
          ...session,
          expiresAt: json.expiresAt ?? session.expiresAt,
          scope: json.scope ?? session.scope,
        });
        setNotice('Google სესია განახლდა.');
      }
    } catch {
      setError('სესიის განახლება ვერ მოხერხდა.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleDisconnect() {
    if (!session) return;
    setActionBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fetch('/api/oauth/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: {'x-mcp-session': session.sessionId},
      });
    } finally {
      setActionBusy(false);
      onSessionChange(null);
      setNotice('გამოსვლა შესრულდა.');
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 tracking-tight">Google ავტორიზაცია</h1>
        <p className="text-sm text-slate-500 mt-1">
          მარტივი შეერთება <span className="font-mono text-slate-700">https://{host}</span>-თან მხოლოდ Google-ით შესვლით — ზედმეტი გასაღებებისა და ტოკენების გარეშე.
        </p>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3 text-sm text-red-700">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 flex items-start gap-3 text-sm text-emerald-800">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {session ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              <div>
                <div className="text-sm font-semibold text-slate-900">დაკავშირებულია Google-ით</div>
                <div className="text-xs text-slate-500 font-mono">{session.mcpUrl}</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onGoToMcp}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
              >
                MCP კონსოლში გადასვლა
              </button>
              {session.hasRefreshToken && (
                <button
                  type="button"
                  onClick={handleRefreshToken}
                  disabled={actionBusy}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  განახლება
                </button>
              )}
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={actionBusy}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                გამოსვლა
              </button>
            </div>
          </div>
          {session.expiresAt && (
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              სესიის ვადა: {new Date(session.expiresAt).toLocaleString()}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">ერთჯერადი შეერთება Google-ით</h2>
            <p className="text-sm text-slate-600">
              დააჭირე ღილაკს და გაიარე შესვლა Google ანგარიშით — სერვერი და MCP კონსოლი ავტომატურად გაიხსნება.
            </p>
          </div>

          <button
            type="button"
            onClick={handleStartGoogleOAuth}
            disabled={starting}
            className="px-5 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors"
          >
            {starting ? 'მზადდება Google ბმული...' : 'Google-ით შესვლა'}
          </button>

          {pendingAuth && (
            <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center gap-3">
              <a
                href={pendingAuth.authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 transition-colors whitespace-nowrap"
              >
                გახსნა Google-ით შესვლაზე
                <ExternalLink className="w-4 h-4" />
              </a>
              <span className="text-xs text-slate-500">
                დადასტურების შემდეგ ეს გვერდი ავტომატურად გააქტიურდება.
              </span>
            </div>
          )}

          {inspectData?.oauthAuthorizationServer?.issuer && (
            <div className="pt-3 border-t border-slate-100 text-xs text-slate-500 font-mono">
              {inspectData.oauthAuthorizationServer.issuer}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
