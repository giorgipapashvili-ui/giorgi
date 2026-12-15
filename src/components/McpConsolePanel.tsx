import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AlertCircle, Lock, Play, RefreshCw, Terminal} from 'lucide-react';
import type {ActiveSession, McpPrompt, McpResource, McpTool} from '../types';

interface McpConsolePanelProps {
  session: ActiveSession | null;
  onGoToOAuth: () => void;
}

interface RpcLogEntry {
  id: string;
  method: string;
  httpStatus: number;
  latencyMs: number;
  timestamp: string;
  response: unknown;
}

type McpSubView = 'tools' | 'resources' | 'prompts' | 'raw';

function buildDefaultArgs(tool: McpTool): Record<string, unknown> {
  const props = tool.inputSchema?.properties || {};
  const defaults: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(props)) {
    if (schema.default !== undefined) {
      defaults[key] = schema.default;
    } else if (schema.type === 'number' || schema.type === 'integer') {
      defaults[key] = 0;
    } else if (schema.type === 'boolean') {
      defaults[key] = false;
    } else if (schema.type === 'array') {
      defaults[key] = [];
    } else if (schema.type === 'object') {
      defaults[key] = {};
    } else {
      defaults[key] = '';
    }
  }
  return defaults;
}

export function McpConsolePanel({session, onGoToOAuth}: McpConsolePanelProps) {
  const [subView, setSubView] = useState<McpSubView>('tools');
  const [mcpSessionId, setMcpSessionId] = useState<string | null>(null);
  const [serverInfo, setServerInfo] = useState<{name?: string; version?: string; protocolVersion?: string} | null>(
    null,
  );

  const [tools, setTools] = useState<McpTool[]>([]);
  const [resources, setResources] = useState<McpResource[]>([]);
  const [prompts, setPrompts] = useState<McpPrompt[]>([]);

  const [search, setSearch] = useState('');
  const [selectedTool, setSelectedTool] = useState<McpTool | null>(null);
  const [toolArgsJson, setToolArgsJson] = useState('{}');
  const [toolOutput, setToolOutput] = useState<unknown>(null);

  const [selectedResource, setSelectedResource] = useState<McpResource | null>(null);
  const [resourceOutput, setResourceOutput] = useState<unknown>(null);

  const [selectedPrompt, setSelectedPrompt] = useState<McpPrompt | null>(null);
  const [promptArgsJson, setPromptArgsJson] = useState('{}');
  const [promptOutput, setPromptOutput] = useState<unknown>(null);

  const [rawMethod, setRawMethod] = useState('tools/list');
  const [rawParams, setRawParams] = useState('{}');
  const [rawResult, setRawResult] = useState<unknown>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<RpcLogEntry[]>([]);

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) => t.name.toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q),
    );
  }, [tools, search]);

  const lastAutoSyncedSessionRef = useRef<string | null>(null);

  const callRpc = useCallback(
    async (method: string, params?: unknown) => {
      if (!session) throw new Error('არ არის აქტიური სესია.');
      const res = await fetch('/api/mcp/rpc', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'x-mcp-session': session.sessionId,
        },
        body: JSON.stringify({method, params}),
      });
      const json = await res.json();
      if (json.mcpSessionId) {
        setMcpSessionId(json.mcpSessionId);
      }
      setLogs((prev) => [
        {
          id: `${Date.now()}-${Math.random()}`,
          method,
          httpStatus: json.httpStatus ?? res.status,
          latencyMs: json.latencyMs ?? 0,
          timestamp: new Date().toLocaleTimeString(),
          response: json.messages?.[0] ?? json,
        },
        ...prev.slice(0, 14),
      ]);

      if (!res.ok) {
        throw new Error(json.error || `MCP შეცდომა (HTTP ${res.status})`);
      }
      const first = json.messages?.[0] as {result?: unknown; error?: {message?: string; code?: number}} | undefined;
      if (first?.error) {
        throw new Error(first.error.message || `JSON-RPC error ${first.error.code ?? ''}`);
      }
      return first?.result ?? json;
    },
    [session],
  );

  const handleInitializeAndSync = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const initResult = (await callRpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: {name: 'aqts-domain-console', version: '1.0.0'},
      })) as {
        protocolVersion?: string;
        serverInfo?: {name?: string; version?: string};
      };
      setServerInfo({
        name: initResult?.serverInfo?.name,
        version: initResult?.serverInfo?.version,
        protocolVersion: initResult?.protocolVersion,
      });
      await callRpc('notifications/initialized', {});

      const [tRes, rRes, pRes] = await Promise.allSettled([
        callRpc('tools/list', {}),
        callRpc('resources/list', {}),
        callRpc('prompts/list', {}),
      ]);

      if (tRes.status === 'fulfilled') {
        const list = ((tRes.value as {tools?: McpTool[]})?.tools || []) as McpTool[];
        setTools(list);
        if (list.length > 0) {
          setSelectedTool(list[0]);
          setToolArgsJson(JSON.stringify(buildDefaultArgs(list[0]), null, 2));
        }
      }
      if (rRes.status === 'fulfilled') {
        const list = ((rRes.value as {resources?: McpResource[]})?.resources || []) as McpResource[];
        setResources(list);
        if (list.length > 0) setSelectedResource(list[0]);
      }
      if (pRes.status === 'fulfilled') {
        const list = ((pRes.value as {prompts?: McpPrompt[]})?.prompts || []) as McpPrompt[];
        setPrompts(list);
        if (list.length > 0) setSelectedPrompt(list[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MCP ინიციალიზაცია ვერ მოხერხდა.');
    } finally {
      setBusy(false);
    }
  }, [callRpc]);

  useEffect(() => {
    if (!session) {
      lastAutoSyncedSessionRef.current = null;
      return;
    }
    if (lastAutoSyncedSessionRef.current !== session.sessionId) {
      lastAutoSyncedSessionRef.current = session.sessionId;
      handleInitializeAndSync();
    }
  }, [session, handleInitializeAndSync]);

  async function handleRunTool() {
    if (!selectedTool) return;
    setBusy(true);
    setError(null);
    setToolOutput(null);
    try {
      const args = toolArgsJson.trim() ? JSON.parse(toolArgsJson) : {};
      const result = await callRpc('tools/call', {
        name: selectedTool.name,
        arguments: args,
      });
      setToolOutput(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ხელსაწყოს გაშვება ვერ მოხერხდა.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReadResource() {
    if (!selectedResource) return;
    setBusy(true);
    setError(null);
    setResourceOutput(null);
    try {
      const result = await callRpc('resources/read', {uri: selectedResource.uri});
      setResourceOutput(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'რესურსის წაკითხვა ვერ მოხერხდა.');
    } finally {
      setBusy(false);
    }
  }

  async function handleGetPrompt() {
    if (!selectedPrompt) return;
    setBusy(true);
    setError(null);
    setPromptOutput(null);
    try {
      const args = promptArgsJson.trim() ? JSON.parse(promptArgsJson) : {};
      const result = await callRpc('prompts/get', {
        name: selectedPrompt.name,
        arguments: args,
      });
      setPromptOutput(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'პრომპტის მიღება ვერ მოხერხდა.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRawSend() {
    setBusy(true);
    setError(null);
    setRawResult(null);
    try {
      const parsedParams = rawParams.trim() ? JSON.parse(rawParams) : {};
      const result = await callRpc(rawMethod.trim(), parsedParams);
      setRawResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'JSON-RPC მოთხოვნა ვერ შესრულდა.');
    } finally {
      setBusy(false);
    }
  }

  if (!session) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 max-w-2xl">
        <div className="flex items-start gap-4">
          <div className="p-2.5 bg-slate-100 rounded-lg text-slate-700">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-3">
            <h2 className="text-lg font-semibold text-slate-900">MCP კონსოლი საჭიროებს ავტორიზაციას</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              <span className="font-mono">https://alprojects.duckdns.org/mcp</span> დაცულია OAuth 2.1 + PKCE-ით.
              გაიარეთ ავტორიზაცია ან ჩასვით Bearer ტოკენი, რათა გამოიძახოთ სერვერის MCP ხელსაწყოები (tools),
              რესურსები და პრომპტები.
            </p>
            <button
              type="button"
              onClick={onGoToOAuth}
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
            >
              OAuth ავტორიზაციაზე გადასვლა
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Initialize bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm font-semibold text-slate-900">
            MCP მართვის კონსოლი · <span className="font-mono text-slate-700">{session.mcpUrl}</span>
          </div>
          <div className="text-xs text-slate-500 font-mono mt-0.5">
            {serverInfo
              ? `${serverInfo.name || 'MCP Server'} ${serverInfo.version || ''} · protocol ${serverInfo.protocolVersion || '—'}`
              : 'დააჭირეთ Initialize-ს სერვერის ხელსაწყოებისა და რესურსების ჩასატვირთად'}
            {mcpSessionId ? ` · Mcp-Session-Id: ${mcpSessionId.slice(0, 12)}…` : ''}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleInitializeAndSync}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
            Initialize &amp; Sync
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3.5 flex items-start gap-2.5 text-sm text-red-700">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setSubView('tools')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'tools' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ხელსაწყოები ({tools.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('resources')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'resources' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            რესურსები ({resources.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('prompts')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'prompts' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            პრომპტები ({prompts.length})
          </button>
          <button
            type="button"
            onClick={() => setSubView('raw')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subView === 'raw' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Raw JSON-RPC
          </button>
        </div>

        {subView === 'tools' && (
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ხელსაწყოს ძებნა..."
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 w-60"
          />
        )}
      </div>

      {/* Tools View */}
      {subView === 'tools' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
            {filteredTools.length === 0 ? (
              <div className="p-5 text-sm text-slate-500">
                ხელსაწყოები ჯერ არ ჩატვირთულა. დააჭირეთ <span className="font-medium text-slate-800">Initialize &amp; Sync</span>-ს.
              </div>
            ) : (
              filteredTools.map((tool) => {
                const active = selectedTool?.name === tool.name;
                return (
                  <button
                    key={tool.name}
                    type="button"
                    onClick={() => {
                      setSelectedTool(tool);
                      setToolArgsJson(JSON.stringify(buildDefaultArgs(tool), null, 2));
                      setToolOutput(null);
                    }}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active ? 'bg-slate-900 text-white' : 'hover:bg-slate-50 text-slate-900'
                    }`}
                  >
                    <div className="text-xs font-mono font-semibold truncate">{tool.name}</div>
                    {tool.description && (
                      <div className={`text-xs mt-1 line-clamp-2 ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                        {tool.description}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {!selectedTool ? (
              <div className="text-sm text-slate-500">აირჩიეთ MCP ხელსაწყო მარცხენა სიიდან გასაშვებად.</div>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="text-base font-semibold font-mono text-slate-900">{selectedTool.name}</h3>
                    {selectedTool.description && (
                      <p className="text-sm text-slate-600 mt-1">{selectedTool.description}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleRunTool}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    გაშვება (tools/call)
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">არგუმენტები (JSON)</label>
                  <textarea
                    rows={7}
                    value={toolArgsJson}
                    onChange={(e) => setToolArgsJson(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>

                {toolOutput !== null && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-700">პასუხი</div>
                    <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto max-h-72">
                      {JSON.stringify(toolOutput, null, 2)}
                    </pre>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Resources View */}
      {subView === 'resources' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
            {resources.length === 0 ? (
              <div className="p-5 text-sm text-slate-500">რესურსები არ მოიძებნა.</div>
            ) : (
              resources.map((r) => (
                <button
                  key={r.uri}
                  type="button"
                  onClick={() => {
                    setSelectedResource(r);
                    setResourceOutput(null);
                  }}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    selectedResource?.uri === r.uri ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-mono font-semibold truncate">{r.name || r.uri}</div>
                  <div
                    className={`text-xs font-mono truncate mt-0.5 ${
                      selectedResource?.uri === r.uri ? 'text-slate-300' : 'text-slate-500'
                    }`}
                  >
                    {r.uri}
                  </div>
                </button>
              ))
            )}
          </div>
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {!selectedResource ? (
              <div className="text-sm text-slate-500">აირჩიეთ რესურსი წასაკითხად.</div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-4">
                  <div className="font-mono text-sm font-semibold text-slate-900 truncate">{selectedResource.uri}</div>
                  <button
                    type="button"
                    onClick={handleReadResource}
                    disabled={busy}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    წაკითხვა (resources/read)
                  </button>
                </div>
                {resourceOutput !== null && (
                  <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto max-h-80">
                    {JSON.stringify(resourceOutput, null, 2)}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Prompts View */}
      {subView === 'prompts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
            {prompts.length === 0 ? (
              <div className="p-5 text-sm text-slate-500">პრომპტები არ მოიძებნა.</div>
            ) : (
              prompts.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => {
                    setSelectedPrompt(p);
                    setPromptOutput(null);
                  }}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    selectedPrompt?.name === p.name ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-mono font-semibold truncate">{p.name}</div>
                  {p.description && (
                    <div
                      className={`text-xs mt-0.5 line-clamp-2 ${
                        selectedPrompt?.name === p.name ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {p.description}
                    </div>
                  )}
                </button>
              ))
            )}
          </div>
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            {!selectedPrompt ? (
              <div className="text-sm text-slate-500">აირჩიეთ პრომპტი.</div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-4">
                  <div className="font-mono text-sm font-semibold text-slate-900">{selectedPrompt.name}</div>
                  <button
                    type="button"
                    onClick={handleGetPrompt}
                    disabled={busy}
                    className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    მიღება (prompts/get)
                  </button>
                </div>
                <textarea
                  rows={5}
                  value={promptArgsJson}
                  onChange={(e) => setPromptArgsJson(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md"
                />
                {promptOutput !== null && (
                  <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto max-h-72">
                    {JSON.stringify(promptOutput, null, 2)}
                  </pre>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Raw JSON-RPC View */}
      {subView === 'raw' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Terminal className="w-4 h-4 text-slate-700" />
            <input
              type="text"
              value={rawMethod}
              onChange={(e) => setRawMethod(e.target.value)}
              placeholder="tools/list"
              className="flex-1 min-w-[200px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            <button
              type="button"
              onClick={handleRawSend}
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              გაგზავნა
            </button>
          </div>
          <textarea
            rows={5}
            value={rawParams}
            onChange={(e) => setRawParams(e.target.value)}
            className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-md"
          />
          {rawResult !== null && (
            <pre className="p-3 bg-slate-950 text-slate-100 text-xs font-mono rounded-md overflow-x-auto max-h-80">
              {JSON.stringify(rawResult, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* Compact Recent Calls History (capped at 15) */}
      {logs.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">ბოლო MCP მოთხოვნები</span>
            <button
              type="button"
              onClick={() => setLogs([])}
              className="text-xs text-slate-500 hover:text-slate-900"
            >
              გასუფთავება
            </button>
          </div>
          <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
            {logs.map((entry) => (
              <div key={entry.id} className="px-4 py-2 flex items-center justify-between gap-4 text-xs font-mono">
                <span className="text-slate-900 font-medium truncate">{entry.method}</span>
                <span className="text-slate-500 tabular-nums whitespace-nowrap">
                  HTTP {entry.httpStatus} · {entry.latencyMs} ms · {entry.timestamp}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
