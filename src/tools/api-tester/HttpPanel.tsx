import { useMemo, useState } from 'react'
import {
  Check,
  Code2,
  Copy,
  Download,
  Globe,
  Loader2,
  Plus,
  Send,
  Server,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { downloadBlob } from '@/lib/file'
import { cn } from '@/lib/utils'
import {
  applyQueryToUrl,
  buildCurlCommand,
  buildQuickPresets,
  createEmptyRow,
  executeHttpRequest,
  formatBytes,
  parseQueryFromUrl,
  tryFormatJson,
} from './engine'
import {
  HTTP_METHODS,
  METHOD_COLOR_CLS,
  type AuthMode,
  type HttpBodyMode,
  type HttpMethod,
  type HttpRequestDraft,
  type HttpResponseResult,
  type KeyValueRow,
  type SendTransport,
} from './types'

type ReqTab = 'params' | 'headers' | 'auth' | 'body' | 'settings'
type RespTab = 'pretty' | 'raw' | 'headers'

interface Props {
  draft: HttpRequestDraft
  onChange: (next: HttpRequestDraft) => void
  canUseProxy: boolean
  onRequestLogin: () => void
  onRequestSent: (draft: HttpRequestDraft, result: HttpResponseResult) => void
}

function statusCls(status: number): string {
  if (status >= 200 && status < 300) return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  if (status >= 300 && status < 400) return 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
  if (status >= 400 && status < 500) return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
  return 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
}

/** 可复用的键值对编辑表（Query / Headers / Form） */
function KvEditor({
  rows,
  keyPlaceholder,
  valPlaceholder,
  onChange,
}: {
  rows: KeyValueRow[]
  keyPlaceholder: string
  valPlaceholder: string
  onChange: (next: KeyValueRow[]) => void
}) {
  const updateRow = (id: string, patch: Partial<KeyValueRow>) => {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }
  const removeRow = (id: string) => {
    const rest = rows.filter((r) => r.id !== id)
    onChange(rest.length > 0 ? rest : [createEmptyRow()])
  }
  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <div key={row.id} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={row.enabled}
            onChange={(e) => updateRow(row.id, { enabled: e.target.checked })}
            className="accent-primary size-4 shrink-0"
          />
          <input
            type="text"
            value={row.key}
            onChange={(e) => updateRow(row.id, { key: e.target.value })}
            placeholder={keyPlaceholder}
            className="border-border bg-card-solid/75 focus:border-primary/60 h-9 w-2/5 rounded-lg border px-2.5 font-mono text-xs outline-none"
          />
          <input
            type="text"
            value={row.value}
            onChange={(e) => updateRow(row.id, { value: e.target.value })}
            placeholder={valPlaceholder}
            className="border-border bg-card-solid/75 focus:border-primary/60 h-9 flex-1 rounded-lg border px-2.5 font-mono text-xs outline-none"
          />
          <button
            type="button"
            onClick={() => removeRow(row.id)}
            className="text-muted-foreground hover:text-rose-500 flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-rose-500/10"
            aria-label="删除行"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => onChange([...rows, createEmptyRow()])}
        className="h-8 text-xs text-primary"
      >
        <Plus className="size-3.5" />
        添加一行
      </Button>
    </div>
  )
}

/** HTTP / HTTPS 接口调试面板 */
export function HttpPanel({ draft, onChange, canUseProxy, onRequestLogin, onRequestSent }: Props) {
  const [reqTab, setReqTab] = useState<ReqTab>('params')
  const [respTab, setRespTab] = useState<RespTab>('pretty')
  const [sending, setSending] = useState(false)
  const [response, setResponse] = useState<HttpResponseResult | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const presets = useMemo(() => buildQuickPresets().http, [])

  const handleUrlChange = (nextUrl: string) => {
    onChange({
      ...draft,
      url: nextUrl,
      params: parseQueryFromUrl(nextUrl),
    })
  }

  const handleParamsChange = (nextParams: KeyValueRow[]) => {
    onChange({
      ...draft,
      params: nextParams,
      url: applyQueryToUrl(draft.url, nextParams),
    })
  }

  const handleSwitchTransport = (next: SendTransport) => {
    if (next === 'proxy' && !canUseProxy) {
      toast.info('使用后端代理穿透 CORS 需先登录账号')
      onRequestLogin()
      return
    }
    onChange({ ...draft, transport: next })
  }

  const handleSend = async () => {
    if (!draft.url.trim()) {
      toast.error('请输入接口 URL')
      return
    }
    setSending(true)
    setErrorMsg(null)
    try {
      const res = await executeHttpRequest(draft)
      setResponse(res)
      onRequestSent(draft, res)
    } catch (err) {
      setResponse(null)
      setErrorMsg(err instanceof Error ? err.message : '请求失败')
    } finally {
      setSending(false)
    }
  }

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      toast.success(`已复制${label}`)
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1500)
    } catch {
      toast.error('复制失败')
    }
  }

  const formattedResp = useMemo(() => {
    if (!response || response.isBase64) return { formatted: response?.body || '', isJson: false }
    return tryFormatJson(response.body)
  }, [response])

  const isImageResponse = Boolean(
    response?.isBase64 && response.contentType.toLowerCase().startsWith('image/'),
  )

  const activeHeaderCount = draft.headers.filter((h) => h.enabled && h.key.trim()).length
  const activeParamCount = draft.params.filter((p) => p.enabled && p.key.trim()).length

  return (
    <div className="space-y-4">
      {/* ==================== 请求输入主条 ==================== */}
      <section className="glass space-y-3 rounded-2xl border p-4">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <select
            value={draft.method}
            onChange={(e) => onChange({ ...draft, method: e.target.value as HttpMethod })}
            className={cn(
              'h-10 rounded-xl border border-border px-3 font-mono text-xs font-bold outline-none sm:w-28',
              METHOD_COLOR_CLS[draft.method],
            )}
          >
            {HTTP_METHODS.map((m) => (
              <option key={m} value={m} className="bg-card-solid text-foreground">
                {m}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={draft.url}
            onChange={(e) => handleUrlChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
                e.preventDefault()
                void handleSend()
              }
            }}
            placeholder="https://api.example.com/v1/resource"
            className="border-border bg-card-solid/80 focus:border-primary/60 h-10 flex-1 rounded-xl border px-3 font-mono text-sm outline-none"
          />

          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              disabled={sending}
              onClick={() => void handleSend()}
              className="h-10 px-5"
            >
              {sending ? <Loader2 className="animate-spin" /> : <Send />}
              发送
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyText('curl', buildCurlCommand(draft), ' cURL 命令')}
              className="h-10 px-3 text-xs"
              title="复制等价 cURL 命令"
            >
              {copiedKey === 'curl' ? <Check className="text-emerald-500" /> : <Code2 />}
              cURL
            </Button>
          </div>
        </div>

        {/* 快捷示例 + 传输模式切换 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground flex items-center gap-1">
              <Sparkles className="text-primary size-3.5" />
              快捷测试：
            </span>
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() =>
                  onChange({
                    ...draft,
                    method: p.method,
                    url: p.url,
                    params: parseQueryFromUrl(p.url),
                    bodyMode: p.method === 'POST' ? 'json' : 'none',
                  })
                }
                className="border-border/75 bg-foreground/[0.03] hover:border-primary/60 hover:text-primary rounded-lg border px-2 py-0.5 text-[11px] transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-muted-foreground text-[11px]">通道：</span>
            <Segmented
              size="sm"
              value={draft.transport}
              onChange={(v) => handleSwitchTransport(v as SendTransport)}
              options={[
                { value: 'browser', label: '浏览器直连' },
                { value: 'proxy', label: '后端代理 (免CORS)' },
              ]}
            />
          </div>
        </div>
      </section>

      {/* ==================== 请求参数配置区 ==================== */}
      <section className="glass space-y-4 rounded-2xl border p-4">
        <Segmented
          size="sm"
          value={reqTab}
          onChange={(v) => setReqTab(v as ReqTab)}
          options={[
            { value: 'params', label: `Query (${activeParamCount})` },
            { value: 'headers', label: `Headers (${activeHeaderCount})` },
            { value: 'auth', label: `Auth${draft.auth.mode !== 'none' ? ' ●' : ''}` },
            { value: 'body', label: `Body${draft.bodyMode !== 'none' ? ` (${draft.bodyMode})` : ''}` },
            { value: 'settings', label: '选项' },
          ]}
        />

        {reqTab === 'params' && (
          <KvEditor
            rows={draft.params}
            keyPlaceholder="参数名（如 page）"
            valPlaceholder="参数值"
            onChange={handleParamsChange}
          />
        )}

        {reqTab === 'headers' && (
          <KvEditor
            rows={draft.headers}
            keyPlaceholder="Header 名称（如 Content-Type）"
            valPlaceholder="Header 值"
            onChange={(headers) => onChange({ ...draft, headers })}
          />
        )}

        {reqTab === 'auth' && (
          <div className="space-y-3">
            <Segmented
              size="sm"
              value={draft.auth.mode}
              onChange={(v) => onChange({ ...draft, auth: { ...draft.auth, mode: v as AuthMode } })}
              options={[
                { value: 'none', label: '无鉴权' },
                { value: 'bearer', label: 'Bearer Token' },
                { value: 'basic', label: 'Basic Auth' },
                { value: 'apikey', label: 'API Key' },
              ]}
            />
            {draft.auth.mode === 'bearer' && (
              <input
                type="text"
                value={draft.auth.bearerToken}
                onChange={(e) =>
                  onChange({ ...draft, auth: { ...draft.auth, bearerToken: e.target.value } })
                }
                placeholder="输入 Bearer Token（自动注入 Authorization: Bearer ...）"
                className="border-border bg-card-solid/75 h-10 w-full rounded-xl border px-3 font-mono text-xs outline-none focus:border-primary/60"
              />
            )}
            {draft.auth.mode === 'basic' && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={draft.auth.basicUser}
                  onChange={(e) =>
                    onChange({ ...draft, auth: { ...draft.auth, basicUser: e.target.value } })
                  }
                  placeholder="Username"
                  className="border-border bg-card-solid/75 h-10 rounded-xl border px-3 font-mono text-xs outline-none"
                />
                <input
                  type="password"
                  value={draft.auth.basicPass}
                  onChange={(e) =>
                    onChange({ ...draft, auth: { ...draft.auth, basicPass: e.target.value } })
                  }
                  placeholder="Password"
                  className="border-border bg-card-solid/75 h-10 rounded-xl border px-3 font-mono text-xs outline-none"
                />
              </div>
            )}
            {draft.auth.mode === 'apikey' && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  type="text"
                  value={draft.auth.apiKeyName}
                  onChange={(e) =>
                    onChange({ ...draft, auth: { ...draft.auth, apiKeyName: e.target.value } })
                  }
                  placeholder="Key 名称（如 X-API-Key）"
                  className="border-border bg-card-solid/75 h-10 rounded-xl border px-3 font-mono text-xs outline-none"
                />
                <input
                  type="text"
                  value={draft.auth.apiKeyValue}
                  onChange={(e) =>
                    onChange({ ...draft, auth: { ...draft.auth, apiKeyValue: e.target.value } })
                  }
                  placeholder="Key 值"
                  className="border-border bg-card-solid/75 h-10 rounded-xl border px-3 font-mono text-xs outline-none"
                />
                <select
                  value={draft.auth.apiKeyIn}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      auth: { ...draft.auth, apiKeyIn: e.target.value as 'header' | 'query' },
                    })
                  }
                  className="border-border bg-card-solid/75 h-10 rounded-xl border px-3 text-xs outline-none"
                >
                  <option value="header">放入 Header</option>
                  <option value="query">放入 Query 参数</option>
                </select>
              </div>
            )}
          </div>
        )}

        {reqTab === 'body' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Segmented
                size="sm"
                value={draft.bodyMode}
                onChange={(v) => onChange({ ...draft, bodyMode: v as HttpBodyMode })}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'json', label: 'JSON' },
                  { value: 'form', label: 'x-www-form-urlencoded' },
                  { value: 'raw', label: 'Raw 文本' },
                ]}
              />
              {draft.bodyMode === 'json' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-primary"
                  onClick={() => {
                    const { formatted, isJson } = tryFormatJson(draft.jsonBody)
                    if (!isJson) {
                      toast.error('当前 JSON 语法无效，无法格式化')
                      return
                    }
                    onChange({ ...draft, jsonBody: formatted })
                    toast.success('JSON 已美化')
                  }}
                >
                  美化 JSON
                </Button>
              )}
            </div>

            {draft.bodyMode === 'none' && (
              <p className="text-muted-foreground py-3 text-xs">当前请求不携带请求体（GET / HEAD 默认无 Body）。</p>
            )}
            {draft.bodyMode === 'json' && (
              <textarea
                rows={7}
                value={draft.jsonBody}
                onChange={(e) => onChange({ ...draft, jsonBody: e.target.value })}
                placeholder='{"key": "value"}'
                className="border-border bg-card-solid/75 focus:border-primary/60 w-full resize-y rounded-xl border p-3 font-mono text-xs leading-relaxed outline-none"
              />
            )}
            {draft.bodyMode === 'form' && (
              <KvEditor
                rows={draft.formBody}
                keyPlaceholder="表单字段名"
                valPlaceholder="字段值"
                onChange={(formBody) => onChange({ ...draft, formBody })}
              />
            )}
            {draft.bodyMode === 'raw' && (
              <textarea
                rows={7}
                value={draft.rawBody}
                onChange={(e) => onChange({ ...draft, rawBody: e.target.value })}
                placeholder="输入原始文本 / XML / GraphQL 等请求体…"
                className="border-border bg-card-solid/75 focus:border-primary/60 w-full resize-y rounded-xl border p-3 font-mono text-xs leading-relaxed outline-none"
              />
            )}
          </div>
        )}

        {reqTab === 'settings' && (
          <div className="flex flex-wrap items-center gap-6 text-xs">
            <label className="flex items-center gap-2.5">
              <Switch
                checked={draft.includeCredentials}
                onChange={(v) => onChange({ ...draft, includeCredentials: v })}
                label="携带 Cookie"
              />
              <span>浏览器直连时携带当前站点 Cookie（测试本机鉴权接口建议开启）</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted-foreground">超时时间</span>
              <input
                type="number"
                min={1000}
                max={30000}
                step={1000}
                value={draft.timeoutMs}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    timeoutMs: Math.max(1000, Math.min(30000, Number(e.target.value) || 15000)),
                  })
                }
                className="border-border bg-card-solid h-8 w-24 rounded-lg border px-2 text-center font-mono outline-none"
              />
              <span className="text-muted-foreground">ms</span>
            </label>
          </div>
        )}
      </section>

      {/* ==================== 响应结果区 ==================== */}
      {(errorMsg || response) && (
        <section className="glass space-y-3 rounded-2xl border p-4">
          {errorMsg ? (
            <div className="space-y-2.5 rounded-xl bg-rose-500/10 p-4 text-xs text-rose-600 dark:text-rose-400">
              <div className="font-semibold">请求发送失败</div>
              <p className="leading-relaxed">{errorMsg}</p>
              {draft.transport === 'browser' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSwitchTransport('proxy')}
                  className="h-8 text-xs"
                >
                  <Server className="size-3.5" />
                  切换为后端代理重试
                </Button>
              )}
            </div>
          ) : response ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={cn('rounded-lg px-2.5 py-1 font-mono font-bold', statusCls(response.status))}>
                    {response.status} {response.statusText}
                  </span>
                  <span className="text-muted-foreground font-mono">
                    耗时 <strong className="text-foreground">{response.durationMs} ms</strong>
                  </span>
                  <span className="text-muted-foreground font-mono">
                    大小 <strong className="text-foreground">{formatBytes(response.sizeBytes)}</strong>
                  </span>
                  <span className="bg-foreground/[0.06] text-muted-foreground inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px]">
                    {response.via === 'proxy' ? <Server className="size-3" /> : <Globe className="size-3" />}
                    {response.via === 'proxy' ? '后端代理' : '浏览器直连'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <Segmented
                    size="sm"
                    value={respTab}
                    onChange={(v) => setRespTab(v as RespTab)}
                    options={[
                      { value: 'pretty', label: formattedResp.isJson ? 'JSON 美化' : '响应预览' },
                      { value: 'raw', label: '原始文本' },
                      { value: 'headers', label: `响应头 (${response.headers.length})` },
                    ]}
                  />
                  {!response.isBase64 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      onClick={() => void copyText('resp', response.body, '响应内容')}
                    >
                      {copiedKey === 'resp' ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-xs"
                    title="下载响应正文"
                    onClick={() => {
                      const ext = formattedResp.isJson ? 'json' : 'txt'
                      downloadBlob(
                        new Blob([response.body], { type: response.contentType || 'text/plain;charset=utf-8' }),
                        `response-${response.status}.${ext}`,
                      )
                    }}
                  >
                    <Download className="size-3.5" />
                  </Button>
                </div>
              </div>

              {respTab === 'headers' ? (
                <div className="max-h-96 overflow-auto">
                  <table className="w-full text-left font-mono text-xs">
                    <tbody className="divide-y">
                      {response.headers.map(([k, v], i) => (
                        <tr key={`${k}-${i}`}>
                          <td className="text-primary py-2 pr-4 font-semibold whitespace-nowrap">{k}</td>
                          <td className="text-muted-foreground break-all py-2">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : isImageResponse ? (
                <div className="flex justify-center rounded-xl bg-foreground/[0.03] p-4">
                  <img
                    src={`data:${response.contentType};base64,${response.body}`}
                    alt="响应图片预览"
                    className="max-h-96 rounded-lg object-contain"
                  />
                </div>
              ) : (
                <pre className="bg-foreground/[0.03] max-h-[460px] overflow-auto rounded-xl border p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
                  {respTab === 'pretty' ? formattedResp.formatted : response.body || '(空响应体)'}
                </pre>
              )}
            </>
          ) : null}
        </section>
      )}
    </div>
  )
}
