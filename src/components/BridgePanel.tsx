import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {AlertCircle, CheckCircle2, Copy, ExternalLink, RefreshCw} from 'lucide-react';
import type {EndpointProbe, InspectResult} from '../types';

interface BridgePanelProps {
  host: string;
  inspectData: InspectResult | null;
  onGoToOAuth: () => void;
}

const NGINX_BRIDGE_FIX = `# Fix /bridge/ CORS preflight + WebSocket + Google auth bypass for OPTIONS
location /bridge/ {
    if ($request_method = OPTIONS) {
        add_header Access-Control-Allow-Origin "*" always;
        add_header Access-Control-Allow-Methods "GET, POST, OPTIONS" always;
        add_header Access-Control-Allow-Headers "Authorization, Content-Type, Mcp-Session-Id" always;
        add_header Access-Control-Max-Age 86400 always;
        return 204;
    }

    proxy_pass http://127.0.0.1:BRIDGE_PORT/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}`;

const SSH_DEBUG_CMDS = `sudo nginx -T | grep -n -C 15 -E "/bridge|/mcp|/auth"
sudo ss -tulpn | grep -E "nginx|node|python|3000|8080"
sudo journalctl -u aqts-domain -n 50 --no-pager`;

export function BridgePanel({host, inspectData, onGoToOAuth}: BridgePanelProps) {
  const bridgeEndpoint = inspectData?.endpoints.find((e) => e.path === '/bridge/') || null;
  const [customPath, setCustomPath] = useState('/bridge/');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<EndpointProbe | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const runProbe = useCallback(
    async (pathToProbe: string) => {
      setProbing(true);
      setProbeError(null);
      try {
        const res = await fetch(
          `/api/bridge/probe?host=${encodeURIComponent(host)}&path=${encodeURIComponent(pathToProbe)}`,
        );
        const json = await res.json();
        if (!res.ok) {
          setProbeError(json.error || 'შემოწმება ვერ მოხერხდა.');
        } else {
          setProbeResult(json);
        }
      } catch (err) {
        setProbeError(err instanceof Error ? err.message : 'ქსელის შეცდომა.');
      } finally {
        setProbing(false);
      }
    },
    [host],
  );

  useEffect(() => {
    runProbe('/bridge/');
  }, [runProbe]);

  function handleProbeSubmit(e: FormEvent) {
    e.preventDefault();
    runProbe(customPath);
  }

  async function copyText(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  const activeProbe = probeResult || bridgeEndpoint;
  const findings = probeResult?.findings || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">
            Bridge დებაგი — https://{host}/bridge/
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            GET, OPTIONS (CORS preflight) და Bearer ავტორიზაციის რეალური შემოწმება `/bridge/`-სა და `/mcp`-ზე.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => runProbe(customPath)}
            disabled={probing}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            დებაგის გაშვება
          </button>
          <a
            href={`https://${host}/bridge/`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            გახსნა ბრაუზერში
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {/* Findings Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            {findings.length > 0 ? (
              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            )}
            <h2 className="text-sm font-semibold text-slate-900">
              ნაპოვნი მიზეზები (`{activeProbe?.path || '/bridge/'}`)
            </h2>
          </div>
          <button
            type="button"
            onClick={onGoToOAuth}
            className="text-xs font-medium text-slate-900 underline underline-offset-2 hover:text-slate-700 whitespace-nowrap"
          >
            OAuth 2.1 / MCP-ით შესვლა
          </button>
        </div>

        {findings.length > 0 ? (
          <ul className="space-y-2 text-sm text-slate-700 list-disc pl-5">
            {findings.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                {item}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">
            HTTP {activeProbe?.status || '—'} · {activeProbe?.latencyMs ?? 0} ms
          </p>
        )}

        {probeResult && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 text-xs font-mono">
            <div className="bg-slate-50 border border-slate-200 rounded p-3">
              <div className="text-slate-500">GET {probeResult.path}</div>
              <div className="text-slate-900 font-semibold mt-1 tabular-nums">
                HTTP {probeResult.status} ({probeResult.latencyMs} ms)
              </div>
              <div className="text-slate-600 truncate mt-0.5">{probeResult.location || probeResult.contentType}</div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded p-3">
              <div className="text-slate-500">OPTIONS (CORS Preflight)</div>
              <div className="text-slate-900 font-semibold mt-1 tabular-nums">
                HTTP {probeResult.corsPreflight?.status ?? '—'}
              </div>
              <div className="text-slate-600 truncate mt-0.5">
                ACAO: {probeResult.corsPreflight?.allowOrigin || 'არ არის'}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded p-3">
              <div className="text-slate-500">Bearer Token შემოწმება</div>
              <div className="text-slate-900 font-semibold mt-1 tabular-nums">
                HTTP {probeResult.bearerCheck?.status ?? '—'}
              </div>
              <div className="text-slate-600 truncate mt-0.5">
                {probeResult.bearerCheck?.wwwAuthenticate || probeResult.bearerCheck?.location || '—'}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Custom Subpath Probe */}
      <form onSubmit={handleProbeSubmit} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">მარშრუტების შედარებითი დებაგი</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            აირჩიე ბილიკი და ნახე როგორ რეაგირებს სერვერი `GET`, `OPTIONS` და `Bearer` მოთხოვნებზე.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {['/bridge/', '/bridge/sse', '/bridge/ws', '/mcp', '/api/health', '/health'].map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => {
                setCustomPath(preset);
                runProbe(preset);
              }}
              className="px-2.5 py-1 text-xs font-mono text-slate-700 bg-slate-100 rounded hover:bg-slate-200 transition-colors"
            >
              {preset}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={customPath}
            onChange={(e) => setCustomPath(e.target.value)}
            placeholder="/bridge/"
            className="flex-1 min-w-[220px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
          <button
            type="submit"
            disabled={probing}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            {probing ? 'მოწმდება...' : 'შემოწმება'}
          </button>
        </div>

        {probeError && <div className="text-xs text-red-700">{probeError}</div>}

        {probeResult && (
          <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto max-h-72">
            {JSON.stringify(probeResult, null, 2)}
          </pre>
        )}
      </form>

      {/* Server-side fix guide */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">1. Ubuntu სერვერზე დიაგნოსტიკა</h3>
            <button
              type="button"
              onClick={() => copyText('ssh', SSH_DEBUG_CMDS)}
              className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedKey === 'ssh' ? 'დაკოპირდა' : 'კოპირება'}
            </button>
          </div>
          <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto">
            {SSH_DEBUG_CMDS}
          </pre>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">2. Nginx `/bridge/` CORS + Proxy Fix</h3>
            <button
              type="button"
              onClick={() => copyText('nginx', NGINX_BRIDGE_FIX)}
              className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedKey === 'nginx' ? 'დაკოპირდა' : 'კოპირება'}
            </button>
          </div>
          <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto">
            {NGINX_BRIDGE_FIX}
          </pre>
        </div>
      </div>
    </div>
  );
}
