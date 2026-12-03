/** API 与 WebSocket (WS/WSS) 接口测试工具类型定义 */

export type ProtocolTab = 'http' | 'ws'
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'
export type HttpBodyMode = 'none' | 'json' | 'form' | 'raw'
export type AuthMode = 'none' | 'bearer' | 'basic' | 'apikey'
export type SendTransport = 'browser' | 'proxy'

export interface KeyValueRow {
  id: string
  key: string
  value: string
  enabled: boolean
}

export interface HttpAuthConfig {
  mode: AuthMode
  bearerToken: string
  basicUser: string
  basicPass: string
  apiKeyName: string
  apiKeyValue: string
  apiKeyIn: 'header' | 'query'
}

export interface HttpRequestDraft {
  method: HttpMethod
  url: string
  params: KeyValueRow[]
  headers: KeyValueRow[]
  auth: HttpAuthConfig
  bodyMode: HttpBodyMode
  jsonBody: string
  rawBody: string
  formBody: KeyValueRow[]
  transport: SendTransport
  includeCredentials: boolean
  timeoutMs: number
}

export interface HttpResponseResult {
  ok: boolean
  status: number
  statusText: string
  durationMs: number
  sizeBytes: number
  contentType: string
  headers: [string, string][]
  body: string
  isBase64: boolean
  finalUrl?: string
  via: SendTransport
  error?: string
}

export interface WsProbeTlsInfo {
  authorized: boolean
  authorizationError: string
  protocol: string
  subjectCN: string
  issuer: string
  validFrom: string
  validTo: string
  daysRemaining: number | null
}

export interface WsProbeResult {
  ok: boolean
  url: string
  protocol: string
  connected: boolean
  acceptValid?: boolean
  statusCode?: number
  statusText?: string
  connectMs?: number
  durationMs: number
  negotiatedProtocol?: string
  headers?: [string, string][]
  tls?: WsProbeTlsInfo | null
  error?: string
  errorCode?: string
  stage?: string
}

export interface WsLogMessage {
  id: string
  time: string
  direction: 'system' | 'sent' | 'received' | 'error'
  payload: string
  sizeBytes: number
  format: 'text' | 'json' | 'binary'
}

export interface SavedHistoryEntry {
  id: string
  protocol: ProtocolTab
  name: string
  method?: HttpMethod
  url: string
  createdAt: number
  pinned?: boolean
  httpDraft?: HttpRequestDraft
  wsProtocols?: string
}

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

export const METHOD_COLOR_CLS: Record<HttpMethod, string> = {
  GET: 'text-emerald-600 bg-emerald-500/12 dark:text-emerald-400',
  POST: 'text-amber-600 bg-amber-500/12 dark:text-amber-400',
  PUT: 'text-sky-600 bg-sky-500/12 dark:text-sky-400',
  PATCH: 'text-violet-600 bg-violet-500/12 dark:text-violet-400',
  DELETE: 'text-rose-600 bg-rose-500/12 dark:text-rose-400',
  HEAD: 'text-teal-600 bg-teal-500/12 dark:text-teal-400',
  OPTIONS: 'text-slate-600 bg-slate-500/12 dark:text-slate-300',
}
