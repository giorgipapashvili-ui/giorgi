import {useState, type FormEvent} from 'react';
import {AlertCircle, CheckCircle2, Globe} from 'lucide-react';

interface DuckDnsPanelProps {
  currentHost: string;
  currentIps: string[];
  onUpdated: () => void;
}

export function DuckDnsPanel({currentHost, currentIps, onUpdated}: DuckDnsPanelProps) {
  const defaultSubdomain = currentHost.replace(/\.duckdns\.org$/i, '');
  const [domain, setDomain] = useState(defaultSubdomain || 'alprojects');
  const [token, setToken] = useState('');
  const [ip, setIp] = useState(currentIps[0] || '');
  const [clear, setClear] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{
    ok: boolean;
    status: string;
    ipv4: string | null;
    ipv6: string | null;
    changeStatus: string | null;
    raw: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/duckdns/update', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          domain,
          token,
          ip: clear ? '' : ip,
          clear,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || `DuckDNS update returned ${json.status || res.status}`);
        if (json.raw) setResult(json);
      } else {
        setResult(json);
        onUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error updating DuckDNS.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900 tracking-tight">DuckDNS დომეინის მართვა</h1>
        <p className="text-sm text-slate-500 mt-1">
          განაახლე <span className="font-mono text-slate-700">{domain || 'alprojects'}.duckdns.org</span>{' '}
          დომეინის IP ჩანაწერი პირდაპირ DuckDNS-ის ოფიციალური API-ით. ტოკენი არ ინახება სერვერზე ან ბრაუზერში.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">DuckDNS ქვედომეინი</label>
            <div className="flex items-center">
              <input
                type="text"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="alprojects"
                required
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-l-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <span className="px-3 py-2 text-sm font-mono text-slate-500 bg-slate-50 border border-l-0 border-slate-300 rounded-r-md whitespace-nowrap">
                .duckdns.org
              </span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              მიზნობრივი IPv4 / IPv6 მისამართი
            </label>
            <input
              type="text"
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              disabled={clear}
              placeholder={currentIps[0] || '92.5.91.121'}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">
            DuckDNS Account Token (duckdns.org-დან)
          </label>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            required
            autoComplete="off"
            className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={clear}
            onChange={(e) => setClear(e.target.checked)}
            className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
          />
          <span>არსებული IP ჩანაწერის გასუფთავება (clear=true)</span>
        </label>

        <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100">
          <span className="text-xs text-slate-500">
            მიმდინარე DNS IP: <span className="font-mono tabular-nums">{currentIps.join(', ') || '—'}</span>
          </span>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Globe className="w-4 h-4" />
            {submitting ? 'განახლება...' : 'DuckDNS განახლება'}
          </button>
        </div>
      </form>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="text-sm text-red-700">{error}</div>
        </div>
      )}

      {result && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            {result.ok ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600" />
            )}
            <span>DuckDNS პასუხი: {result.status}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono bg-slate-50 p-3 rounded border border-slate-200">
            <div>IPv4: {result.ipv4 || '—'}</div>
            <div>IPv6: {result.ipv6 || '—'}</div>
            <div>სტატუსი: {result.changeStatus || '—'}</div>
          </div>
        </div>
      )}
    </div>
  );
}
