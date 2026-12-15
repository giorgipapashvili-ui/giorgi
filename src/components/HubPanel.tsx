import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {AlertCircle, ChevronDown, Copy, Play} from 'lucide-react';
import type {ActiveSession, HubDiagnosticsResult, HubProviderInfo} from '../types';

interface HubPanelProps {
  session: ActiveSession | null;
  onGoToOAuth: () => void;
  onGoToMcp: () => void;
}

interface HubChatEntry {
  id: string;
  prompt: string;
  reply: string;
  provider: string;
  latencyMs: number;
}

type PlatformSnippetId =
  | 'chatgpt'
  | 'cursor'
  | 'vscode'
  | 'claude'
  | 'cline'
  | 'theia'
  | 'continue'
  | 'codespaces';

const HUB_MCP_TOOLS = [
  {name: 'hub_ai_chat', desc: 'კასკადური AI ჩატი 8 პროვაიდერზე'},
  {name: 'hub_list_providers', desc: 'AI პროვაიდერების სია'},
  {name: 'hub_inspect_domain', desc: 'DNS, TLS და /health შემოწმება'},
  {name: 'hub_probe_bridge', desc: 'GET, CORS OPTIONS და Bearer შემოწმება'},
  {name: 'hub_dns_lookup', desc: 'DNS A, AAAA, MX და TXT ჩანაწერები'},
  {name: 'hub_tls_inspect', desc: 'SSL/TLS სერტიფიკატის ვადა'},
  {name: 'hub_fetch_public_url', desc: 'საჯარო HTTPS ბმულის შემოწმება'},
  {name: 'hub_project_overview', desc: 'პროექტის ფაილებისა და არქიტექტურის ნახვა'},
  {name: 'hub_project_read_file', desc: 'პროექტის კოდის უსაფრთხო წაკითხვა'},
  {name: 'hub_remote_mcp_list', desc: 'დომეინის MCP ხელსაწყოები, რესურსები, პრომპტები'},
  {name: 'hub_remote_mcp_call', desc: 'დომეინის MCP ხელსაწყოს გაშვება'},
  {name: 'hub_remote_mcp_read_resource', desc: 'დომეინის MCP რესურსის წაკითხვა'},
  {name: 'hub_remote_mcp_get_prompt', desc: 'დომეინის MCP პრომპტის მიღება'},
  {name: 'hub_connection_diagnostics', desc: 'ფონური სისტემური დიაგნოსტიკა'},
] as const;

export function HubPanel({session, onGoToOAuth, onGoToMcp}: HubPanelProps) {
  const [appUrl, setAppUrl] = useState('');
  const [providers, setProviders] = useState<HubProviderInfo[]>([]);
  const [diagnostics, setDiagnostics] = useState<HubDiagnosticsResult | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedSnippet, setSelectedSnippet] = useState<PlatformSnippetId>('chatgpt');

  const [chatModel, setChatModel] = useState('cascade/auto');
  const [chatPrompt, setChatPrompt] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatHistory, setChatHistory] = useState<HubChatEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadBackgroundData = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (session) headers['x-mcp-session'] = session.sessionId;
      const [statusRes, diagRes] = await Promise.all([
        fetch('/api/hub/status', {credentials: 'include', headers}),
        fetch('/api/hub/diagnostics', {credentials: 'include', headers}),
      ]);
      if (statusRes.ok) {
        const json = await statusRes.json();
        setAppUrl(json.appUrl || window.location.origin);
        setProviders(json.providers || []);
      }
      if (diagRes.ok) {
        setDiagnostics((await diagRes.json()) as HubDiagnosticsResult);
      }
    } catch {
      // Background sync runs quietly
    }
  }, [session]);

  useEffect(() => {
    loadBackgroundData();
  }, [loadBackgroundData]);

  async function handleToggleProvider(p: HubProviderInfo) {
    setError(null);
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      if (session) headers['x-mcp-session'] = session.sessionId;
      const res = await fetch('/api/hub/providers/update', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({id: p.id, enabled: !p.enabled}),
      });
      const json = await res.json();
      if (res.ok) setProviders(json.providers);
      else setError(json.error || 'განახლება ვერ მოხერხდა.');
    } catch {
      setError('ქსელის შეცდომა.');
    }
  }

  async function handlePriorityChange(p: HubProviderInfo, delta: number) {
    const nextPriority = Math.max(1, p.priority + delta);
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      if (session) headers['x-mcp-session'] = session.sessionId;
      const res = await fetch('/api/hub/providers/update', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({id: p.id, priority: nextPriority}),
      });
      const json = await res.json();
      if (res.ok) setProviders(json.providers);
    } catch {
      // ignore
    }
  }

  async function handleSendChat(e: FormEvent) {
    e.preventDefault();
    if (!chatPrompt.trim()) return;
    setChatBusy(true);
    setError(null);
    const promptText = chatPrompt.trim();
    try {
      const headers: Record<string, string> = {'Content-Type': 'application/json'};
      if (session) headers['x-mcp-session'] = session.sessionId;
      const res = await fetch('/api/hub/chat', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          model: chatModel,
          includeContext: true,
          messages: [{role: 'user', content: promptText}],
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'მოთხოვნა ვერ შესრულდა.');
      } else {
        setChatPrompt('');
        setChatHistory((prev) => [
          {
            id: `${Date.now()}`,
            prompt: promptText,
            reply: json.content,
            provider: json.providerName,
            latencyMs: json.latencyMs,
          },
          ...prev.slice(0, 7),
        ]);
      }
    } catch {
      setError('ქსელის შეცდომა AI ჰაბთან.');
    } finally {
      setChatBusy(false);
    }
  }

  async function copyText(id: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  }

  const origin = appUrl || window.location.origin;
  const baseUrlV1 = `${origin}/v1`;
  const hubMcpUrl = `${origin}/hub/mcp`;
  const manifestUrl = `${origin}/.well-known/mcp.json`;
  const llmsUrl = `${origin}/llms.txt`;
  const openApiUrl = `${origin}/openapi.json`;

  const universalInviteText = `Connect to my production domain and Unified AI & Workspace Hub using Google Authentication only (no custom API keys or passcodes required):

1. Primary Remote MCP Server (OAuth 2.1 + PKCE + Google Sign-In — for ChatGPT, Claude, Cursor, VS Code):
   - MCP URL: https://alprojects.duckdns.org/mcp
   - Protected Resource Metadata: https://alprojects.duckdns.org/.well-known/oauth-protected-resource
   - Authorization Server Metadata: https://alprojects.duckdns.org/.well-known/oauth-authorization-server
   - Required RFC 8707 Resource: https://alprojects.duckdns.org/mcp
   - Scopes: aqts offline_access

2. Unified AI & Project Hub (14 MCP Tools, 4 Resources, 3 Prompts + Cascade Gateway):
   - LLMs Index: ${llmsUrl}
   - Hub Manifest: ${manifestUrl}
   - OpenAPI 3.1 Schema (Custom GPT Actions): ${openApiUrl}
   - Unified MCP URL (Streamable HTTP JSON-RPC 2.0): ${hubMcpUrl}
   - OpenAI-Compatible Base URL: ${baseUrlV1} (model: cascade/auto)
   - Google Auth Header: Authorization: Bearer $(gcloud auth print-access-token)
   - Tools (14): hub_ai_chat, hub_list_providers, hub_inspect_domain, hub_probe_bridge, hub_dns_lookup, hub_tls_inspect, hub_fetch_public_url, hub_project_overview, hub_project_read_file, hub_remote_mcp_list, hub_remote_mcp_call, hub_remote_mcp_read_resource, hub_remote_mcp_get_prompt, hub_connection_diagnostics`;

  const snippets: Record<PlatformSnippetId, {hint: string; code: string}> = {
    chatgpt: {
      hint: 'ChatGPT Connectors / Custom GPT Actions',
      code: `# ChatGPT MCP Connector URL:
https://alprojects.duckdns.org/mcp

# Custom GPT Actions OpenAPI URL:
${openApiUrl}

# AI Discovery Index:
${llmsUrl}`,
    },
    cursor: {
      hint: '~/.cursor/mcp.json ან ~/.codeium/windsurf/mcp_config.json',
      code: JSON.stringify(
        {
          mcpServers: {
            'alprojects-domain': {url: 'https://alprojects.duckdns.org/mcp'},
            'aqts-unified-hub': {
              url: hubMcpUrl,
              headers: {Authorization: 'Bearer $(gcloud auth print-access-token)'},
            },
          },
        },
        null,
        2,
      ),
    },
    vscode: {
      hint: '.vscode/mcp.json',
      code: JSON.stringify(
        {
          servers: {
            'alprojects-domain': {type: 'http', url: 'https://alprojects.duckdns.org/mcp'},
            'aqts-unified-hub': {
              type: 'http',
              url: hubMcpUrl,
              headers: {Authorization: 'Bearer ${env:GOOGLE_OAUTH_ACCESS_TOKEN}'},
            },
          },
        },
        null,
        2,
      ),
    },
    claude: {
      hint: 'Claude Code CLI & Claude Desktop',
      code: `claude mcp add --transport http alprojects-domain "https://alprojects.duckdns.org/mcp"
claude mcp add --transport http aqts-unified-hub "${hubMcpUrl}" \\
  --header "Authorization: Bearer $(gcloud auth print-access-token)"`,
    },
    cline: {
      hint: 'Cline / Roo Code / Kilo Code',
      code: JSON.stringify(
        {
          mcpServers: {
            'aqts-unified-hub': {
              type: 'streamableHttp',
              url: hubMcpUrl,
              headers: {Authorization: 'Bearer $(gcloud auth print-access-token)'},
            },
          },
          openAiCompatibleProvider: {baseUrl: baseUrlV1, modelId: 'cascade/auto', apiKey: '$(gcloud auth print-access-token)'},
        },
        null,
        2,
      ),
    },
    theia: {
      hint: 'Eclipse Theia IDE (settings.json)',
      code: JSON.stringify(
        {
          'ai-features.openAiCustom.customEndpoints': [
            {endpoint: baseUrlV1, model: 'cascade/auto', apiKey: '$(gcloud auth print-access-token)'},
          ],
          'ai-features.mcp.mcpServers': {
            'aqts-unified-hub': {
              type: 'http',
              url: hubMcpUrl,
              headers: {Authorization: 'Bearer $(gcloud auth print-access-token)'},
            },
          },
        },
        null,
        2,
      ),
    },
    continue: {
      hint: '~/.continue/config.json',
      code: JSON.stringify(
        {
          models: [
            {
              title: 'AQTS Cascade (Google Auth)',
              provider: 'openai',
              model: 'cascade/auto',
              apiBase: baseUrlV1,
              apiKey: '$(gcloud auth print-access-token)',
            },
          ],
          mcpServers: [{name: 'aqts-unified-hub', type: 'streamable-http', url: hubMcpUrl}],
        },
        null,
        2,
      ),
    },
    codespaces: {
      hint: 'Codespaces / Bash',
      code: `export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
export OPENAI_BASE_URL="${baseUrlV1}"
export OPENAI_API_KEY="$GOOGLE_OAUTH_ACCESS_TOKEN"
curl -s "${llmsUrl}"`,
    },
  };

  return (
    <div className="space-y-5">
      {/* Clean Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 tracking-tight">AI მართვის ჩატი</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            ფონზე ავტომატურად იყენებს <span className="font-mono">alprojects.duckdns.org</span>-ს და პროექტის კონტექსტს.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => copyText('invite-top', universalInviteText)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5" />
            {copiedId === 'invite-top' ? 'დაკოპირდა' : 'ChatGPT / AI მოწვევის კოპირება'}
          </button>
          <button
            type="button"
            onClick={session ? onGoToMcp : onGoToOAuth}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            {session ? 'MCP მართვა' : 'Google-ით შესვლა'}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Calm Main Chat Card */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <form onSubmit={handleSendChat} className="flex flex-wrap gap-2.5">
          <input
            type="text"
            value={chatPrompt}
            onChange={(e) => setChatPrompt(e.target.value)}
            placeholder="დაწერეთ კითხვა ან დავალება დომეინზე და პროექტზე..."
            className="flex-1 min-w-[240px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
          <select
            value={chatModel}
            onChange={(e) => setChatModel(e.target.value)}
            className="px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
          >
            <option value="cascade/auto">cascade/auto</option>
            {providers
              .filter((p) => p.enabled && p.configured)
              .map((p) => (
                <option key={p.id} value={p.id === 'gemini' ? p.defaultModel : `${p.id}/${p.defaultModel}`}>
                  {p.name}
                </option>
              ))}
          </select>
          <button
            type="submit"
            disabled={chatBusy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            {chatBusy ? 'იგზავნება...' : 'გაგზავნა'}
          </button>
        </form>

        {chatHistory.length > 0 && (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {chatHistory.map((item) => (
              <div key={item.id} className="p-4 space-y-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 font-mono">
                  <span className="text-slate-900 font-semibold">{item.prompt}</span>
                  <span className="tabular-nums">
                    {item.provider} · {item.latencyMs} ms
                  </span>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 leading-relaxed">
                  {item.reply}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Single Collapsed Section for All AI Technical Details & Configs */}
      <details className="bg-white border border-slate-200 rounded-lg overflow-hidden group">
        <summary className="px-5 py-3 cursor-pointer flex items-center justify-between text-xs font-medium text-slate-600 hover:bg-slate-50 select-none">
          <span>ფონური ინტეგრაციები AI-სთვის (ChatGPT, IDE კონფიგები, 14 MCP ხელსაწყო, პროვაიდერები)</span>
          <ChevronDown className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180" />
        </summary>
        <div className="p-5 border-t border-slate-200 space-y-6">
          {/* Discovery Links + Platform Snippets */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-mono text-slate-500 space-x-3">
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
              </div>
              <button
                type="button"
                onClick={() => copyText('snippet', snippets[selectedSnippet].code)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedId === 'snippet' ? 'დაკოპირდა' : 'კონფიგის კოპირება'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(
                [
                  ['chatgpt', 'ChatGPT'],
                  ['cursor', 'Cursor / Windsurf'],
                  ['vscode', 'VS Code'],
                  ['claude', 'Claude Code'],
                  ['cline', 'Cline / Kilo'],
                  ['theia', 'Theia IDE'],
                  ['continue', 'Continue.dev'],
                  ['codespaces', 'Codespaces'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSelectedSnippet(id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    selectedSnippet === id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="text-xs font-mono text-slate-500">{snippets[selectedSnippet].hint}</div>
            <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto">
              {snippets[selectedSnippet].code}
            </pre>
          </div>

          {/* Background Diagnostics & 14 MCP Tools */}
          {diagnostics && (
            <div className="text-xs font-mono text-slate-600 flex flex-wrap gap-3 pt-3 border-t border-slate-100">
              {diagnostics.checks.map((c) => (
                <span key={c.id}>
                  {c.label}: <strong className={c.ok ? 'text-emerald-700' : 'text-amber-700'}>{c.detail}</strong>
                </span>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-px bg-slate-200 border border-slate-200 rounded-md overflow-hidden">
            {HUB_MCP_TOOLS.map((tool) => (
              <div key={tool.name} className="bg-white px-3.5 py-2 space-y-0.5">
                <div className="text-xs font-mono font-semibold text-slate-900">{tool.name}</div>
                <div className="text-xs text-slate-600">{tool.desc}</div>
              </div>
            ))}
          </div>

          {/* Provider Priority Table */}
          <div className="overflow-x-auto border border-slate-200 rounded-md">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                  <th className="py-2 px-3">რიგი</th>
                  <th className="py-2 px-3">პროვაიდერი</th>
                  <th className="py-2 px-3">მოდელი</th>
                  <th className="py-2 px-3 text-right">მართვა</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {providers.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 px-3 font-mono tabular-nums">
                      #{p.priority}{' '}
                      <button
                        type="button"
                        onClick={() => handlePriorityChange(p, -1)}
                        className="px-1 bg-slate-100 rounded hover:bg-slate-200"
                      >
                        ↑
                      </button>{' '}
                      <button
                        type="button"
                        onClick={() => handlePriorityChange(p, 1)}
                        className="px-1 bg-slate-100 rounded hover:bg-slate-200"
                      >
                        ↓
                      </button>
                    </td>
                    <td className="py-2 px-3 font-medium text-slate-900">{p.name}</td>
                    <td className="py-2 px-3 font-mono text-slate-600">{p.defaultModel}</td>
                    <td className="py-2 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleProvider(p)}
                        className={`px-2 py-0.5 font-medium rounded ${
                          p.enabled ? 'bg-slate-900 text-white' : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {p.enabled ? 'ჩართულია' : 'გამორთულია'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  );
}
