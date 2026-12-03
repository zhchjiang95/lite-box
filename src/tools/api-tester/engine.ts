import type {
  HttpAuthConfig,
  HttpRequestDraft,
  HttpResponseResult,
  KeyValueRow,
  SavedHistoryEntry,
  WsProbeResult,
} from './types'

const HISTORY_KEY = 'litebox.apitester.history.v1'
const MAX_HISTORY = 50

export function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function createEmptyRow(key = '', value = '', enabled = true): KeyValueRow {
  return { id: uid(), key, value, enabled }
}

export function createDefaultAuth(): HttpAuthConfig {
  return {
    mode: 'none',
    bearerToken: '',
    basicUser: '',
    basicPass: '',
    apiKeyName: 'X-API-Key',
    apiKeyValue: '',
    apiKeyIn: 'header',
  }
}

export function getOriginDefaults(): { httpOrigin: string; wsOrigin: string } {
  if (typeof window === 'undefined') {
    return { httpOrigin: 'http://localhost:3000', wsOrigin: 'ws://localhost:3000' }
  }
  const { protocol, host } = window.location
  const wsProto = protocol === 'https:' ? 'wss:' : 'ws:'
  return { httpOrigin: `${protocol}//${host}`, wsOrigin: `${wsProto}//${host}` }
}

export function createDefaultHttpDraft(): HttpRequestDraft {
  const { httpOrigin } = getOriginDefaults()
  return {
    method: 'GET',
    url: `${httpOrigin}/healthz`,
    params: [createEmptyRow()],
    headers: [createEmptyRow('Accept', 'application/json', true)],
    auth: createDefaultAuth(),
    bodyMode: 'none',
    jsonBody: '{\n  "hello": "litebox"\n}',
    rawBody: '',
    formBody: [createEmptyRow()],
    transport: 'browser',
    includeCredentials: true,
    timeoutMs: 15000,
  }
}

/** 根据 URL 字符串提取 Query 参数行 */
export function parseQueryFromUrl(rawUrl: string): KeyValueRow[] {
  try {
    const u = new URL(rawUrl)
    const rows: KeyValueRow[] = []
    u.searchParams.forEach((v, k) => {
      rows.push(createEmptyRow(k, v, true))
    })
    return rows.length > 0 ? rows : [createEmptyRow()]
  } catch {
    return [createEmptyRow()]
  }
}

/** 将 Query 参数行合并回 URL（保留未完整输入的原始 URL） */
export function applyQueryToUrl(rawUrl: string, params: KeyValueRow[]): string {
  try {
    const u = new URL(rawUrl)
    u.search = ''
    for (const row of params) {
      if (row.enabled && row.key.trim()) {
        u.searchParams.append(row.key.trim(), row.value)
      }
    }
    return u.toString()
  } catch {
    return rawUrl
  }
}

/** 组装最终发出的 URL、请求头与请求体 */
export function buildFinalHttpRequest(draft: HttpRequestDraft): {
  url: string
  headers: Record<string, string>
  body?: string
} {
  let finalUrl = draft.url.trim()
  const headers: Record<string, string> = {}

  for (const h of draft.headers) {
    if (h.enabled && h.key.trim()) {
      headers[h.key.trim()] = h.value
    }
  }

  // 注入 Auth 鉴权
  if (draft.auth.mode === 'bearer' && draft.auth.bearerToken.trim()) {
    headers['Authorization'] = `Bearer ${draft.auth.bearerToken.trim()}`
  } else if (draft.auth.mode === 'basic' && (draft.auth.basicUser || draft.auth.basicPass)) {
    const token = btoa(unescape(encodeURIComponent(`${draft.auth.basicUser}:${draft.auth.basicPass}`)))
    headers['Authorization'] = `Basic ${token}`
  } else if (draft.auth.mode === 'apikey' && draft.auth.apiKeyName.trim() && draft.auth.apiKeyValue) {
    if (draft.auth.apiKeyIn === 'header') {
      headers[draft.auth.apiKeyName.trim()] = draft.auth.apiKeyValue
    } else {
      try {
        const u = new URL(finalUrl)
        u.searchParams.set(draft.auth.apiKeyName.trim(), draft.auth.apiKeyValue)
        finalUrl = u.toString()
      } catch {
        // 忽略非法 URL
      }
    }
  }

  // 组装请求体
  let body: string | undefined
  if (draft.method !== 'GET' && draft.method !== 'HEAD') {
    if (draft.bodyMode === 'json' && draft.jsonBody.trim()) {
      body = draft.jsonBody
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json; charset=utf-8'
      }
    } else if (draft.bodyMode === 'form') {
      const sp = new URLSearchParams()
      for (const row of draft.formBody) {
        if (row.enabled && row.key.trim()) sp.append(row.key.trim(), row.value)
      }
      body = sp.toString()
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8'
      }
    } else if (draft.bodyMode === 'raw' && draft.rawBody) {
      body = draft.rawBody
    }
  }

  return { url: finalUrl, headers, body }
}

/** 执行 HTTP 请求（支持浏览器直连或后端代理穿透 CORS） */
export async function executeHttpRequest(draft: HttpRequestDraft): Promise<HttpResponseResult> {
  const { url, headers, body } = buildFinalHttpRequest(draft)
  if (!url) throw new Error('请先输入请求 URL')

  if (draft.transport === 'proxy') {
    const res = await fetch('/api/dev/proxy', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: draft.method,
        url,
        headers,
        body,
        timeoutMs: draft.timeoutMs,
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(data?.message || `后端代理调用失败（HTTP ${res.status}）`)
    }
    return {
      ok: data.status >= 200 && data.status < 300,
      status: Number(data.status || 0),
      statusText: String(data.statusText || ''),
      durationMs: Number(data.durationMs || 0),
      sizeBytes: Number(data.sizeBytes || 0),
      contentType: String(data.contentType || ''),
      headers: Array.isArray(data.headers) ? data.headers : [],
      body: String(data.body || ''),
      isBase64: Boolean(data.isBase64),
      finalUrl: data.finalUrl,
      via: 'proxy',
    }
  }

  // 浏览器直连 fetch
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), draft.timeoutMs || 15000)
  const t0 = performance.now()
  try {
    const resp = await fetch(url, {
      method: draft.method,
      headers,
      body,
      credentials: draft.includeCredentials ? 'include' : 'omit',
      signal: controller.signal,
    })
    const buf = await resp.arrayBuffer()
    const durationMs = Math.round(performance.now() - t0)
    const contentType = resp.headers.get('content-type') || ''
    const respHeaders: [string, string][] = []
    resp.headers.forEach((v, k) => respHeaders.push([k, v]))

    const isTextLike =
      /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|xhtml)|.*\+(json|xml))/i.test(
        contentType,
      ) || contentType === ''

    let textBody = ''
    let isBase64 = false
    if (isTextLike) {
      textBody = new TextDecoder('utf-8', { fatal: false }).decode(buf)
    } else {
      isBase64 = true
      const bytes = new Uint8Array(buf)
      let bin = ''
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
      textBody = btoa(bin)
    }

    return {
      ok: resp.ok,
      status: resp.status,
      statusText: resp.statusText,
      durationMs,
      sizeBytes: buf.byteLength,
      contentType,
      headers: respHeaders,
      body: textBody,
      isBase64,
      finalUrl: resp.url,
      via: 'browser',
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`请求超时（>${draft.timeoutMs}ms）`)
    }
    throw new Error(
      '浏览器直连失败：常见原因为目标接口未开启 CORS 跨域、HTTPS 证书不受信任或网络不可达。如已登录，可切换为「后端跨域代理」模式重试！',
    )
  } finally {
    window.clearTimeout(timer)
  }
}

/** 调用后端原生 WS/WSS 握手与 TLS 证书深度探测接口 */
export async function probeWsEndpoint(payload: {
  url: string
  protocols?: string[]
  headers?: Record<string, string>
  timeoutMs?: number
  rejectUnauthorized?: boolean
}): Promise<WsProbeResult> {
  const res = await fetch('/api/dev/ws-probe', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.message || `服务端探测失败（HTTP ${res.status}）`)
  }
  return data as WsProbeResult
}

/** 生成标准 cURL 复现命令 */
export function buildCurlCommand(draft: HttpRequestDraft): string {
  const { url, headers, body } = buildFinalHttpRequest(draft)
  const esc = (s: string) => `'${s.replace(/'/g, "'\\''")}'`
  const parts = [`curl -X ${draft.method} ${esc(url)}`]
  for (const [k, v] of Object.entries(headers)) {
    parts.push(`  -H ${esc(`${k}: ${v}`)}`)
  }
  if (body !== undefined) {
    parts.push(`  -d ${esc(body)}`)
  }
  return parts.join(' \\\n')
}

/** 尝试美化 JSON 文本 */
export function tryFormatJson(text: string): { formatted: string; isJson: boolean } {
  const trimmed = text.trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return { formatted: text, isJson: false }
  }
  try {
    return { formatted: JSON.stringify(JSON.parse(trimmed), null, 2), isJson: true }
  } catch {
    return { formatted: text, isJson: false }
  }
}

/** 格式化字节数 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** Hex 字符串转字节数组（用于 WebSocket 二进制测试） */
export function hexToUint8Array(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '')
  if (clean.length === 0 || clean.length % 2 !== 0) {
    throw new Error('请输入偶数位十六进制字符（如 48 65 6C 6C 6F）')
  }
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

/** 字节数组转可读 Hex 字符串 */
export function uint8ArrayToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(' ')
}

/** WebSocket 关闭码中文释义与智能排障建议 */
export function diagnoseWsClose(url: string, code: number, reason: string): string {
  const codeMap: Record<number, string> = {
    1000: '正常关闭',
    1001: '端点离开（页面跳转或服务重启）',
    1002: '协议错误',
    1003: '不支持的数据类型',
    1006: '连接异常中断（握手失败、SSL 证书问题、端口不通或服务端强制断连）',
    1008: '违反策略（常见于鉴权失败或 Origin 不允许）',
    1009: '单帧消息过大',
    1011: '服务端内部错误',
    1015: 'TLS 握手失败（证书无效、过期或域名不匹配）',
  }
  const base = codeMap[code] || `关闭码 ${code}`
  const hints: string[] = []
  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && url.startsWith('ws://')) {
    hints.push('当前页面为 HTTPS，浏览器会拦截明文 ws://（混合内容限制），请改用 wss://')
  }
  if (code === 1006 && url.startsWith('wss://')) {
    hints.push('可点击「服务端深度探测」排查 SSL 证书链、端口转发与 101 升级响应头')
  }
  return `${base}${reason ? `：${reason}` : ''}${hints.length ? `。排查建议：${hints.join('；')}` : ''}`
}

/** 读取/保存历史与收藏 */
export function loadHistory(): SavedHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveHistory(list: SavedHistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, MAX_HISTORY)))
  } catch {
    // 忽略
  }
}

export function pushHistory(entry: Omit<SavedHistoryEntry, 'id' | 'createdAt'>): SavedHistoryEntry[] {
  const cur = loadHistory()
  const pinned = cur.filter((x) => x.pinned)
  const unpinned = cur.filter((x) => !x.pinned)
  const deduped = unpinned.filter(
    (x) => !(x.protocol === entry.protocol && x.url === entry.url && x.method === entry.method),
  )
  const created: SavedHistoryEntry = { ...entry, id: uid(), createdAt: Date.now() }
  const next = [...pinned, created, ...deduped].slice(0, MAX_HISTORY)
  saveHistory(next)
  return next
}

/** 快捷示例预设 */
export function buildQuickPresets() {
  const { httpOrigin, wsOrigin } = getOriginDefaults()
  return {
    http: [
      { label: '本站健康检查', method: 'GET' as const, url: `${httpOrigin}/healthz` },
      { label: '本站账号状态', method: 'GET' as const, url: `${httpOrigin}/api/auth/status` },
      { label: '公网 GET 测试', method: 'GET' as const, url: 'https://httpbin.org/get?from=litebox' },
      { label: '公网 POST JSON', method: 'POST' as const, url: 'https://httpbin.org/post' },
    ],
    ws: [
      { label: '本站 WSS 无线信令', url: `${wsOrigin}/ws/lan?channel=transfer` },
      { label: 'Postman Echo (WSS)', url: 'wss://ws.postman-echo.com/raw' },
    ],
  }
}
