import {useCallback, useEffect, useState} from 'react';
import {BridgePanel} from './components/BridgePanel';
import {DuckDnsPanel} from './components/DuckDnsPanel';
import {GitHubPanel} from './components/GitHubPanel';
import {HubPanel} from './components/HubPanel';
import {McpConsolePanel} from './components/McpConsolePanel';
import {OAuthPanel} from './components/OAuthPanel';
import {OverviewPanel} from './components/OverviewPanel';
import type {ActiveSession, ActiveTab, GitHubStatus, InspectResult} from './types';

const DEFAULT_HOST = 'alprojects.duckdns.org';

export default function App() {
  const [activeHost, setActiveHost] = useState(DEFAULT_HOST);
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [inspectData, setInspectData] = useState<InspectResult | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [githubStatus, setGithubStatus] = useState<GitHubStatus | null>(null);

  const runInspection = useCallback(async (targetHost: string) => {
    setInspectLoading(true);
    setInspectError(null);
    try {
      const res = await fetch(`/api/inspect?host=${encodeURIComponent(targetHost)}`);
      const json = await res.json();
      if (!res.ok) {
        setInspectError(json.error || `Inspection failed (HTTP ${res.status})`);
      } else {
        setInspectData(json);
        setActiveHost(json.hostname);
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'სერვერთან დაკავშირება ვერ მოხერხდა.');
    } finally {
      setInspectLoading(false);
    }
  }, []);

  const restoreSession = useCallback(async () => {
    try {
      const [googleRes, ghRes] = await Promise.all([
        fetch('/api/oauth/session', {credentials: 'include'}),
        fetch('/api/auth/status', {credentials: 'include'}),
      ]);
      if (googleRes.ok) {
        const json = await googleRes.json();
        if (json.active && json.session) setSession(json.session);
      }
      if (ghRes.ok) {
        setGithubStatus(await ghRes.json());
      }
    } catch {
      // Ignore transient restore errors
    }
  }, []);

  useEffect(() => {
    runInspection(DEFAULT_HOST);
    restoreSession();
  }, [runInspection, restoreSession]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* 3-Zone Top Bar (5 single-line nav links + auth status action) */}
      <header className="bg-white border-b border-slate-200 px-6 py-3.5">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-6">
          <a
            href="#overview"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('overview');
            }}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            AQTS Control
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {(
              [
                ['overview', 'მთავარი'],
                ['hub', 'AI ჩატი'],
                ['github', 'GitHub'],
                ['mcp', 'MCP მართვა'],
                ['bridge', 'Bridge'],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === tab
                    ? 'text-slate-900 underline underline-offset-8 decoration-2'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <button
            type="button"
            onClick={() => setActiveTab('oauth')}
            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              session
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100'
                : 'bg-slate-900 text-white hover:bg-slate-800'
            }`}
          >
            {session ? 'Google აქტიურია' : 'Google-ით შესვლა'}
          </button>
        </div>
      </header>

      {/* Mobile navigation */}
      <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
        {(
          [
            ['overview', 'მთავარი'],
            ['hub', 'AI ჩატი'],
            ['github', 'GitHub'],
            ['mcp', 'MCP'],
            ['bridge', 'Bridge'],
            ['duckdns', 'DuckDNS'],
            ['oauth', 'Google'],
          ] as [ActiveTab, string][]
        ).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
              activeTab === tab ? 'bg-slate-900 text-white' : 'text-slate-600 bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Single-Column Calm Workspace */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-8">
        {activeTab === 'overview' && (
          <OverviewPanel
            host={activeHost}
            data={inspectData}
            loading={inspectLoading}
            error={inspectError}
            session={session}
            githubStatus={githubStatus}
            onSessionChange={setSession}
            onRefresh={() => runInspection(activeHost)}
            onChangeHost={(nextHost) => {
              setActiveHost(nextHost);
              runInspection(nextHost);
            }}
            onOpenTab={(tab) => setActiveTab(tab)}
          />
        )}
        {activeTab === 'hub' && (
          <HubPanel
            session={session}
            onGoToOAuth={() => setActiveTab('oauth')}
            onGoToMcp={() => setActiveTab('mcp')}
          />
        )}
        {activeTab === 'github' && <GitHubPanel onStatusChange={setGithubStatus} />}
        {activeTab === 'bridge' && (
          <BridgePanel
            host={activeHost}
            inspectData={inspectData}
            onGoToOAuth={() => setActiveTab('oauth')}
          />
        )}
        {activeTab === 'mcp' && (
          <McpConsolePanel session={session} onGoToOAuth={() => setActiveTab('oauth')} />
        )}
        {activeTab === 'oauth' && (
          <OAuthPanel
            host={activeHost}
            inspectData={inspectData}
            session={session}
            onSessionChange={setSession}
            onGoToMcp={() => setActiveTab('mcp')}
          />
        )}
        {activeTab === 'duckdns' && (
          <DuckDnsPanel
            currentHost={activeHost}
            currentIps={inspectData?.dns.addresses.map((a) => a.address) || []}
            onUpdated={() => runInspection(activeHost)}
          />
        )}
      </main>
    </div>
  );
}
