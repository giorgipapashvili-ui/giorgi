import {useCallback, useEffect, useRef, useState, type FormEvent} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderGit2,
  LogOut,
  Plus,
  RefreshCw,
  UploadCloud,
} from 'lucide-react';
import {isTrustedOAuthOrigin} from '../lib/oauthOrigin';
import type {GitHubRepo, GitHubStatus} from '../types';

interface GitHubPanelProps {
  onStatusChange?: (status: GitHubStatus) => void;
}

export function GitHubPanel({onStatusChange}: GitHubPanelProps) {
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [repos, setRepos] = useState<GitHubRepo[]>([]);
  const [selectedRepo, setSelectedRepo] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);

  const [connecting, setConnecting] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [creatingRepo, setCreatingRepo] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [syncResult, setSyncResult] = useState<{
    repo: string;
    branch: string;
    commitSha: string;
    filesCount: number;
    htmlUrl: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fallbackAuthUrl, setFallbackAuthUrl] = useState<string | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const pendingStateRef = useRef<string | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    try {
      const res = await fetch('/api/github/repos', {credentials: 'include'});
      const json = await res.json();
      if (res.ok && Array.isArray(json.repos)) {
        setRepos(json.repos);
        if (json.repos.length > 0) {
          setSelectedRepo((prev) => prev || json.repos[0].fullName);
        }
      }
    } catch {
      // Ignore transient errors
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status', {credentials: 'include'});
      if (!res.ok) return;
      const data = (await res.json()) as GitHubStatus;
      setStatus(data);
      onStatusChange?.(data);
      if (data.connected) {
        loadRepos();
      } else {
        setRepos([]);
      }
    } catch {
      // Ignore transient errors
    }
  }, [loadRepos, onStatusChange]);

  const completePickup = useCallback(
    async (state: string, surfaceError: boolean) => {
      try {
        const res = await fetch('/api/auth/complete', {
          method: 'POST',
          credentials: 'include',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({state}),
        });
        const json = (await res.json().catch(() => ({}))) as {ok?: boolean; error?: string};
        if (res.ok && json.ok) {
          setError(null);
          await loadStatus();
          return true;
        }
        if (surfaceError && json.error) {
          setError(json.error);
        }
      } catch {
        if (surfaceError) setError('GitHub ავტორიზაციის დასრულება ვერ მოხერხდა.');
      }
      return false;
    },
    [loadStatus],
  );

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        pendingStateRef.current = null;
        setConnecting(false);
        setFallbackAuthUrl(null);
        setError(null);
        await loadStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_PICKUP' && typeof event.data?.state === 'string') {
        stopPolling();
        popupRef.current = null;
        pendingStateRef.current = null;
        setConnecting(false);
        setFallbackAuthUrl(null);
        await completePickup(event.data.state, true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        pendingStateRef.current = null;
        setConnecting(false);
        setError(event.data.error || 'GitHub ავტორიზაცია ვერ დასრულდა.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [completePickup, loadStatus, stopPolling]);

  async function handleConnect() {
    setError(null);
    setFallbackAuthUrl(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/auth/url', {credentials: 'include'});
      const json = (await res.json()) as {url?: string; state?: string; error?: string};
      if (!res.ok || !json.url) {
        setConnecting(false);
        setError(json.error || 'GitHub OAuth ბმულის მიღება ვერ მოხერხდა.');
        return;
      }

      pendingStateRef.current = json.state || null;
      const popup = window.open(json.url, 'oauth_popup', 'width=620,height=720');
      if (!popup) {
        setConnecting(false);
        setFallbackAuthUrl(json.url);
        setError('ბრაუზერმა დაბლოკა ამომხტარი ფანჯარა — დააჭირეთ ქვემოთ მოცემულ ბმულს.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        const st = pendingStateRef.current;
        pendingStateRef.current = null;
        setConnecting(false);
        if (st) {
          const pickedUp = await completePickup(st, false);
          if (pickedUp) return;
        }
        await loadStatus();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'GitHub-თან დაკავშირება ვერ მოხერხდა.');
    }
  }

  async function handleLogout() {
    setError(null);
    setSyncResult(null);
    await fetch('/api/auth/logout', {method: 'POST', credentials: 'include'});
    await loadStatus();
  }

  async function handleCreateRepo(e: FormEvent) {
    e.preventDefault();
    if (!newRepoName.trim()) return;
    setCreatingRepo(true);
    setError(null);
    try {
      const res = await fetch('/api/github/repos/create', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: newRepoName.trim(), private: newRepoPrivate}),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'რეპოზიტორიის შექმნა ვერ მოხერხდა.');
      } else {
        setNewRepoName('');
        if (json.repo?.fullName) setSelectedRepo(json.repo.fullName);
        await loadRepos();
      }
    } catch {
      setError('ქსელის შეცდომა.');
    } finally {
      setCreatingRepo(false);
    }
  }

  async function handleSyncPush(e: FormEvent) {
    e.preventDefault();
    if (!selectedRepo) return;
    setSyncing(true);
    setError(null);
    setSyncResult(null);
    try {
      const res = await fetch('/api/github/sync', {
        method: 'POST',
        credentials: 'include',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({repoFullName: selectedRepo, message: commitMessage.trim()}),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'GitHub სინქრონიზაცია ვერ შესრულდა.');
      } else {
        setCommitMessage('');
        setSyncResult(json);
      }
    } catch {
      setError('სინქრონიზაციის ქსელური შეცდომა.');
    } finally {
      setSyncing(false);
    }
  }

  async function copyCallbackUrl() {
    await navigator.clipboard.writeText(`${window.location.origin}/auth/callback`);
    setCopiedCallback(true);
    setTimeout(() => setCopiedCallback(false), 1600);
  }

  const callbackUrl = `${window.location.origin}/auth/callback`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">GitHub სინქრონიზაცია</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            დაუკავშირდით GitHub-ს OAuth-ით და ერთ კლიკით ატვირთეთ პროექტი რეპოზიტორიაში.
          </p>
        </div>
        {status?.connected && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadRepos}
              disabled={loadingRepos}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRepos ? 'animate-spin' : ''}`} />
              განახლება
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              გამოსვლა
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div className="space-y-2">
            <div>{error}</div>
            {fallbackAuthUrl && (
              <a
                href={fallbackAuthUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md"
              >
                გახსნა GitHub-ში
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      )}

      {!status?.connected ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <FolderGit2 className="w-5 h-5 text-slate-800" />
            <h2 className="text-base font-semibold text-slate-900">GitHub-ით შესვლა (OAuth 2.0)</h2>
          </div>

          {status && !status.configured && (
            <div className="bg-amber-50 border border-amber-200 rounded-md p-4 text-xs text-amber-900 space-y-2">
              <div className="font-semibold">პირველადი OAuth პარამეტრები (AI Studio → Settings → Secrets):</div>
              <div>
                შექმენით GitHub OAuth App (<span className="font-mono">github.com/settings/developers</span>) და ჩასვით{' '}
                <span className="font-mono font-semibold">GITHUB_CLIENT_ID</span> და{' '}
                <span className="font-mono font-semibold">GITHUB_CLIENT_SECRET</span>.
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="font-mono bg-white px-2 py-1 border border-amber-200 rounded">{callbackUrl}</span>
                <button
                  type="button"
                  onClick={copyCallbackUrl}
                  className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-amber-300 rounded hover:bg-amber-100"
                >
                  <Copy className="w-3 h-3" />
                  {copiedCallback ? 'დაკოპირდა' : 'Callback კოპირება'}
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleConnect}
            disabled={connecting}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            {connecting ? 'იხსნება GitHub...' : 'GitHub-ით შესვლა'}
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Account & One-Click Project Sync */}
          <form onSubmit={handleSyncPush} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    დაკავშირებულია{status.user?.login ? ` · @${status.user.login}` : ''}
                  </div>
                  <div className="text-xs text-slate-500">
                    აირჩიეთ რეპოზიტორია ამ პროექტის სრულად ასატვირთად (Push)
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <select
                value={selectedRepo}
                onChange={(e) => setSelectedRepo(e.target.value)}
                className="px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
              >
                {repos.length === 0 ? (
                  <option value="">რეპოზიტორიები ვერ მოიძებნა</option>
                ) : (
                  repos.map((r) => (
                    <option key={r.id} value={r.fullName}>
                      {r.fullName} ({r.private ? 'private' : 'public'})
                    </option>
                  ))
                )}
              </select>

              <input
                type="text"
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="კომიტის შეტყობინება (არასავალდებულო)..."
                className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-slate-500">საიდუმლო გასაღებები (.env) ავტომატურად იბლოკება</span>
              <button
                type="submit"
                disabled={syncing || !selectedRepo}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                {syncing ? 'იტვირთება...' : 'პროექტის ატვირთვა GitHub-ზე'}
              </button>
            </div>

            {syncResult && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                <span>
                  ატვირთულია {syncResult.filesCount} ფაილი · <span className="font-mono">{syncResult.repo}</span> (
                  {syncResult.branch})
                </span>
                <a
                  href={syncResult.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium underline"
                >
                  კომიტის ნახვა
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </form>

          {/* Quick Create Repository */}
          <form onSubmit={handleCreateRepo} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <div className="text-sm font-semibold text-slate-900">ახალი რეპოზიტორიის შექმნა</div>
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={newRepoName}
                onChange={(e) => setNewRepoName(e.target.value)}
                placeholder="მაგ: aqts-domain-hub"
                required
                className="flex-1 min-w-[200px] px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newRepoPrivate}
                  onChange={(e) => setNewRepoPrivate(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900"
                />
                Private
              </label>
              <button
                type="submit"
                disabled={creatingRepo}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {creatingRepo ? 'იქმნება...' : 'შექმნა'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
