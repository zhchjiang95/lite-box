import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Copy,
  Download,
  HeartPulse,
  Loader2,
  Lock,
  Plug,
  PlugZap,
  Radar,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { downloadBlob } from '@/lib/file'
import { cn } from '@/lib/utils'
import {
  buildQuickPresets,
  diagnoseWsClose,
  formatBytes,
  hexToUint8Array,
  probeWsEndpoint,
  tryFormatJson,
  uid,
  uint8ArrayToHex,
} from './engine'
import type { WsLogMessage, WsProbeResult } from './types'

type WsConnState = 'idle' | 'connecting' | 'open' | 'error'
type MsgFormat = 'text' | 'hex'
type MsgFilter = 'all' | 'received' | 'sent' | 'system'

interface Props {
  url: string
  protocolsText: string
  onUrlChange: (url: string) => void
  onProtocolsChange: (p: string) => void
  canUseServerProbe: boolean
  onRequestLogin: () => void
  onConnectedRecord: (url: string, protocolsText: string) => void
}

function nowTimeStr(): string {
  const d = new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const p3 = (n: number) => String(n).padStart(3, '0')
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.${p3(d.getMilliseconds())}`
}

/** WS / WSS 连通性测试、TLS 证书诊断与实时收发控制台 */
export function WsPanel({
  url,
  protocolsText,
  onUrlChange,
  onProtocolsChange,
  canUseServerProbe,
  onRequestLogin,
  onConnectedRecord,
}: Props) {
  const presets = useMemo(() => buildQuickPresets().ws, [])

  const wsRef = useRef<WebSocket | null>(null)
  const connectStartRef = useRef<number>(0)
  const openedAtRef = useRef<number>(0)

  const [connState, setConnState] = useState<WsConnState>('idle')
  const [handshakeMs, setHandshakeMs] = useState<number | null>(null)
  const [connectedSec, setConnectedSec] = useState<number>(0)
  const [negotiatedProto, setNegotiatedProto] = useState<string>('')
  const [stats, setStats] = useState({ sent: 0, received: 0, sentBytes: 0, recvBytes: 0 })
  const [messages, setMessages] = useState<WsLogMessage[]>([])

  // 发送器状态
  const [msgFormat, setMsgFormat] = useState<MsgFormat>('text')
  const [draftMsg, setDraftMsg] = useState('{\n  "type": "ping",\n  "message": "hello litebox"\n}')
  const [autoPing, setAutoPing] = useState(false)
  const [pingIntervalSec, setPingIntervalSec] = useState(15)
  const [pingPayload, setPingPayload] = useState('{"type":"ping"}')

  // 消息筛选
  const [msgFilter, setMsgFilter] = useState<MsgFilter>('all')
  const [msgSearch, setMsgSearch] = useState('')

  // 服务端深度探测状态
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<WsProbeResult | null>(null)
  const [ignoreSelfSigned, setIgnoreSelfSigned] = useState(false)

  const appendLog = useCallback(
    (direction: WsLogMessage['direction'], payload: string, sizeBytes = 0, format: WsLogMessage['format'] = 'text') => {
      setMessages((prev) => [
        {
          id: uid(),
          time: nowTimeStr(),
          direction,
          payload,
          sizeBytes,
          format,
        },
        ...prev.slice(0, 299),
      ])
    },
    [],
  )

  const disconnect = useCallback(
    (manual = true) => {
      const ws = wsRef.current
      if (ws) {
        wsRef.current = null
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1000, manual ? 'Client closed' : '')
          }
        } catch {
          // 忽略
        }
      }
      setConnState('idle')
      setConnectedSec(0)
    },
    [],
  )

  // 组件卸载自动断开
  useEffect(() => {
    return () => {
      wsRef.current?.close(1000, 'Unmount')
      wsRef.current = null
    }
  }, [])

  // 在线时长秒表
  useEffect(() => {
    if (connState !== 'open') return
    const t = window.setInterval(() => {
      if (openedAtRef.current > 0) {
        setConnectedSec(Math.floor((Date.now() - openedAtRef.current) / 1000))
      }
    }, 1000)
    return () => window.clearInterval(t)
  }, [connState])

  // 自动心跳定时发送
  useEffect(() => {
    if (!autoPing || connState !== 'open') return
    const ms = Math.max(3, Math.min(300, pingIntervalSec)) * 1000
    const t = window.setInterval(() => {
      const ws = wsRef.current
      if (!ws || ws.readyState !== WebSocket.OPEN) return
      try {
        ws.send(pingPayload)
        const bytes = new TextEncoder().encode(pingPayload).length
        setStats((s) => ({ ...s, sent: s.sent + 1, sentBytes: s.sentBytes + bytes }))
        appendLog('sent', `[心跳] ${pingPayload}`, bytes, 'text')
      } catch {
        // 忽略发送失败
      }
    }, ms)
    return () => window.clearInterval(t)
  }, [autoPing, connState, pingIntervalSec, pingPayload, appendLog])

  const handleConnect = () => {
    const cleanUrl = url.trim()
    if (!/^wss?:\/\/.+/i.test(cleanUrl)) {
      toast.error('请输入以 ws:// 或 wss:// 开头的完整地址')
      return
    }
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && cleanUrl.startsWith('ws://')) {
      toast.warning('当前页面处于 HTTPS 环境，浏览器通常会拦截明文 ws://，建议改用 wss:// 或使用「深度探测」')
    }

    disconnect(false)
    setConnState('connecting')
    setHandshakeMs(null)
    setNegotiatedProto('')
    setStats({ sent: 0, received: 0, sentBytes: 0, recvBytes: 0 })
    connectStartRef.current = performance.now()
    appendLog('system', `正在连接 ${cleanUrl} …`)

    const protocols = protocolsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    let ws: WebSocket
    try {
      ws = protocols.length > 0 ? new WebSocket(cleanUrl, protocols) : new WebSocket(cleanUrl)
      ws.binaryType = 'arraybuffer'
    } catch (err) {
      setConnState('error')
      const msg = err instanceof Error ? err.message : '创建 WebSocket 实例失败'
      appendLog('error', `连接创建失败：${msg}`)
      toast.error(msg)
      return
    }

    wsRef.current = ws

    ws.onopen = () => {
      if (wsRef.current !== ws) return
      const rtt = Math.round(performance.now() - connectStartRef.current)
      openedAtRef.current = Date.now()
      setHandshakeMs(rtt)
      setNegotiatedProto(ws.protocol || '')
      setConnState('open')
      appendLog(
        'system',
        `连接建立成功！握手耗时 ${rtt} ms${ws.protocol ? ` · 协商子协议：${ws.protocol}` : ''}`,
      )
      onConnectedRecord(cleanUrl, protocolsText)
      toast.success(`WebSocket 已连通（${rtt} ms）`)
    }

    ws.onmessage = (evt) => {
      if (wsRef.current !== ws) return
      if (evt.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(evt.data)
        setStats((s) => ({ ...s, received: s.received + 1, recvBytes: s.recvBytes + bytes.length }))
        appendLog('received', uint8ArrayToHex(bytes), bytes.length, 'binary')
      } else {
        const text = String(evt.data ?? '')
        const bytes = new TextEncoder().encode(text).length
        const { isJson } = tryFormatJson(text)
        setStats((s) => ({ ...s, received: s.received + 1, recvBytes: s.recvBytes + bytes }))
        appendLog('received', text, bytes, isJson ? 'json' : 'text')
      }
    }

    ws.onerror = () => {
      if (wsRef.current !== ws) return
      setConnState('error')
      appendLog('error', 'WebSocket 发生连接错误（浏览器安全策略不暴露底层详情，可点「服务端深度探测」查看 TLS 证书与 HTTP 响应头）')
    }

    ws.onclose = (evt) => {
      if (wsRef.current === ws) {
        wsRef.current = null
        setConnState(evt.wasClean ? 'idle' : 'error')
      }
      const diag = diagnoseWsClose(cleanUrl, evt.code, evt.reason)
      appendLog(evt.wasClean ? 'system' : 'error', `连接已关闭（code=${evt.code}）：${diag}`)
    }
  }

  const handleSendMessage = () => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      toast.error('请先建立 WebSocket 连接')
      return
    }
    if (!draftMsg.trim()) {
      toast.error('请输入要发送的消息内容')
      return
    }
    try {
      if (msgFormat === 'hex') {
        const bytes = hexToUint8Array(draftMsg)
        ws.send(bytes)
        setStats((s) => ({ ...s, sent: s.sent + 1, sentBytes: s.sentBytes + bytes.length }))
        appendLog('sent', uint8ArrayToHex(bytes), bytes.length, 'binary')
      } else {
        ws.send(draftMsg)
        const bytes = new TextEncoder().encode(draftMsg).length
        const { isJson } = tryFormatJson(draftMsg)
        setStats((s) => ({ ...s, sent: s.sent + 1, sentBytes: s.sentBytes + bytes }))
        appendLog('sent', draftMsg, bytes, isJson ? 'json' : 'text')
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送失败')
    }
  }

  /** 调用后端原生 TCP/TLS + WS 101 深度探测 */
  const handleServerProbe = async () => {
    const cleanUrl = url.trim()
    if (!/^wss?:\/\/.+/i.test(cleanUrl)) {
      toast.error('请输入合法的 ws:// 或 wss:// 地址')
      return
    }
    if (!canUseServerProbe) {
      toast.info('服务端深度探测（TLS 证书与 101 响应头分析）需先登录账号')
      onRequestLogin()
      return
    }
    setProbing(true)
    try {
      const protocols = protocolsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await probeWsEndpoint({
        url: cleanUrl,
        protocols,
        rejectUnauthorized: !ignoreSelfSigned,
      })
      setProbeResult(res)
      if (res.connected) {
        toast.success(`深度探测连通成功（101 · ${res.durationMs} ms）`)
        onConnectedRecord(cleanUrl, protocolsText)
      } else {
        toast.error(res.error || '深度探测未通过')
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '探测失败')
    } finally {
      setProbing(false)
    }
  }

  const filteredMessages = useMemo(() => {
    const q = msgSearch.trim().toLowerCase()
    return messages.filter((m) => {
      if (msgFilter === 'received' && m.direction !== 'received') return false
      if (msgFilter === 'sent' && m.direction !== 'sent') return false
      if (msgFilter === 'system' && m.direction !== 'system' && m.direction !== 'error') return false
      if (q && !m.payload.toLowerCase().includes(q)) return false
      return true
    })
  }, [messages, msgFilter, msgSearch])

  const isWss = url.trim().toLowerCase().startsWith('wss://')

  return (
    <div className="space-y-4">
      {/* ==================== 连接控制条 ==================== */}
      <section className="glass space-y-3 rounded-2xl border p-4">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <span
              className={cn(
                'pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold',
                isWss
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
              )}
            >
              {isWss ? 'WSS' : 'WS'}
            </span>
            <input
              type="text"
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && connState !== 'open') {
                  e.preventDefault()
                  handleConnect()
                }
              }}
              placeholder="wss://lb.fiume.cn:3000/ws/lan?channel=transfer"
              className="border-border bg-card-solid/80 focus:border-primary/60 h-10 w-full rounded-xl border pr-3 pl-14 font-mono text-sm outline-none"
            />
          </div>

          <input
            type="text"
            value={protocolsText}
            onChange={(e) => onProtocolsChange(e.target.value)}
            placeholder="可选子协议（逗号分隔）"
            className="border-border bg-card-solid/80 focus:border-primary/60 h-10 rounded-xl border px-3 font-mono text-xs outline-none lg:w-44"
          />

          <div className="flex flex-wrap items-center gap-2">
            {connState === 'open' || connState === 'connecting' ? (
              <Button variant="danger" onClick={() => disconnect(true)} className="h-10 px-4">
                <Unplug />
                {connState === 'connecting' ? '取消连接' : '断开连接'}
              </Button>
            ) : (
              <Button variant="primary" onClick={handleConnect} className="h-10 px-4">
                <Plug />
                连接测试
              </Button>
            )}

            <Button
              variant="outline"
              disabled={probing}
              onClick={() => void handleServerProbe()}
              className="h-10 px-3.5 text-xs"
              title="通过后端原生 TCP/TLS 探测 101 升级响应头与 SSL 证书有效期"
            >
              {probing ? <Loader2 className="animate-spin" /> : <Radar />}
              深度探测 (TLS/101)
            </Button>
          </div>
        </div>

        {/* 快捷预设 + 自签名证书选项 */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground flex items-center gap-1">
              <Sparkles className="text-primary size-3.5" />
              快捷地址：
            </span>
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => onUrlChange(p.url)}
                className="border-border/75 bg-foreground/[0.03] hover:border-primary/60 hover:text-primary rounded-lg border px-2 py-0.5 text-[11px] transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>

          <label className="text-muted-foreground flex cursor-pointer items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={ignoreSelfSigned}
              onChange={(e) => setIgnoreSelfSigned(e.target.checked)}
              className="accent-primary size-3.5"
            />
            深度探测时允许自签名证书
          </label>
        </div>

        {/* 实时连接状态指标条 */}
        <div className="bg-foreground/[0.03] flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <span
                className={cn(
                  'size-2.5 rounded-full',
                  connState === 'open'
                    ? 'animate-pulse bg-emerald-500'
                    : connState === 'connecting'
                      ? 'animate-ping bg-amber-500'
                      : connState === 'error'
                        ? 'bg-rose-500'
                        : 'bg-foreground/25',
                )}
              />
              {connState === 'open'
                ? '已连通'
                : connState === 'connecting'
                  ? '握手中…'
                  : connState === 'error'
                    ? '连接失败 / 已中断'
                    : '未连接'}
            </span>
            {handshakeMs !== null && (
              <span className="text-muted-foreground font-mono">
                握手 <strong className="text-foreground">{handshakeMs} ms</strong>
              </span>
            )}
            {connState === 'open' && (
              <span className="text-muted-foreground font-mono">
                在线 <strong className="text-foreground">{connectedSec}s</strong>
              </span>
            )}
            {negotiatedProto && (
              <span className="bg-primary/12 text-primary rounded px-1.5 py-0.5 font-mono text-[11px]">
                协议: {negotiatedProto}
              </span>
            )}
          </div>

          <div className="text-muted-foreground flex items-center gap-3 font-mono text-[11px]">
            <span>
              发 <strong className="text-foreground">{stats.sent}</strong> ({formatBytes(stats.sentBytes)})
            </span>
            <span>
              收 <strong className="text-foreground">{stats.received}</strong> ({formatBytes(stats.recvBytes)})
            </span>
          </div>
        </div>
      </section>

      {/* ==================== 服务端深度探测结果卡片（TLS 证书 + 101 响应头） ==================== */}
      {probeResult && (
        <section
          className={cn(
            'glass space-y-3 rounded-2xl border p-4',
            probeResult.connected ? 'border-emerald-500/40' : 'border-rose-500/40',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {probeResult.connected ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-bold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="size-3.5" />
                  握手连通成功 · HTTP {probeResult.statusCode} {probeResult.statusText}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-2.5 py-1 font-bold text-rose-600 dark:text-rose-400">
                  <XCircle className="size-3.5" />
                  探测失败{probeResult.statusCode ? ` · HTTP ${probeResult.statusCode}` : ''}
                </span>
              )}
              {probeResult.connectMs !== undefined && (
                <span className="text-muted-foreground font-mono">
                  TCP/TLS <strong className="text-foreground">{probeResult.connectMs} ms</strong>
                </span>
              )}
              <span className="text-muted-foreground font-mono">
                总耗时 <strong className="text-foreground">{probeResult.durationMs} ms</strong>
              </span>
              {probeResult.acceptValid && (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <PlugZap className="size-3.5" />
                  Sec-WebSocket-Accept 校验通过
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setProbeResult(null)}
              className="text-muted-foreground hover:text-foreground text-xs"
            >
              收起
            </button>
          </div>

          {probeResult.error && (
            <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
              {probeResult.error}
              {probeResult.errorCode ? ` (${probeResult.errorCode})` : ''}
            </p>
          )}

          {/* WSS 证书体检信息 */}
          {probeResult.tls && (
            <div className="bg-foreground/[0.025] grid grid-cols-1 gap-2 rounded-xl border p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div className="flex items-center gap-2">
                {probeResult.tls.authorized ? (
                  <ShieldCheck className="size-4 shrink-0 text-emerald-500" />
                ) : (
                  <ShieldAlert className="size-4 shrink-0 text-amber-500" />
                )}
                <div className="min-w-0">
                  <div className="text-muted-foreground text-[11px]">证书信任状态</div>
                  <div className="truncate font-semibold">
                    {probeResult.tls.authorized ? '权威 CA 受信任' : probeResult.tls.authorizationError || '未受信任'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Lock className="text-primary size-4 shrink-0" />
                <div className="min-w-0">
                  <div className="text-muted-foreground text-[11px]">TLS 协议 / 域名 CN</div>
                  <div className="truncate font-mono font-semibold">
                    {probeResult.tls.protocol || 'TLS'} · {probeResult.tls.subjectCN || '-'}
                  </div>
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-muted-foreground text-[11px]">证书颁发机构</div>
                <div className="truncate font-medium">{probeResult.tls.issuer || '-'}</div>
              </div>
              <div className="min-w-0">
                <div className="text-muted-foreground text-[11px]">证书剩余有效期</div>
                <div
                  className={cn(
                    'font-mono font-bold',
                    probeResult.tls.daysRemaining !== null && probeResult.tls.daysRemaining <= 15
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400',
                  )}
                >
                  {probeResult.tls.daysRemaining !== null ? `${probeResult.tls.daysRemaining} 天` : '-'}
                </div>
              </div>
            </div>
          )}

          {/* 101 升级响应头 */}
          {probeResult.headers && probeResult.headers.length > 0 && (
            <details className="text-xs">
              <summary className="text-muted-foreground cursor-pointer font-medium hover:text-foreground">
                查看完整升级响应头（{probeResult.headers.length} 项）
              </summary>
              <div className="bg-foreground/[0.03] mt-2 overflow-x-auto rounded-xl border p-2.5 font-mono text-[11px]">
                {probeResult.headers.map(([k, v], i) => (
                  <div key={`${k}-${i}`} className="py-0.5">
                    <span className="text-primary font-semibold">{k}:</span>{' '}
                    <span className="text-muted-foreground break-all">{v}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </section>
      )}

      {/* ==================== 双栏：发送控制台 + 实时消息流 ==================== */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        {/* 左：发送消息 + 心跳保活 */}
        <section className="glass flex flex-col gap-4 rounded-2xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold">发送报文</span>
            <div className="flex items-center gap-2">
              <Segmented
                size="sm"
                value={msgFormat}
                onChange={(v) => setMsgFormat(v as MsgFormat)}
                options={[
                  { value: 'text', label: 'Text / JSON' },
                  { value: 'hex', label: 'Hex 二进制' },
                ]}
              />
              {msgFormat === 'text' && (
                <button
                  type="button"
                  onClick={() => {
                    const { formatted, isJson } = tryFormatJson(draftMsg)
                    if (!isJson) {
                      toast.error('当前内容不是合法 JSON')
                      return
                    }
                    setDraftMsg(formatted)
                  }}
                  className="text-primary text-xs hover:underline"
                >
                  美化 JSON
                </button>
              )}
            </div>
          </div>

          <textarea
            rows={6}
            value={draftMsg}
            onChange={(e) => setDraftMsg(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                handleSendMessage()
              }
            }}
            placeholder={
              msgFormat === 'hex'
                ? '输入十六进制字节，例如：48 65 6C 6C 6F'
                : '输入要发送的文本或 JSON 报文（Ctrl / ⌘ + Enter 快速发送）…'
            }
            className="border-border bg-card-solid/75 focus:border-primary/60 w-full resize-y rounded-xl border p-3 font-mono text-xs leading-relaxed outline-none"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setMsgFormat('text')
                  setDraftMsg('ping')
                }}
                className="border-border/70 rounded-md border px-2 py-0.5 text-muted-foreground hover:text-foreground"
              >
                ping
              </button>
              <button
                type="button"
                onClick={() => {
                  setMsgFormat('text')
                  setDraftMsg('{\n  "type": "ping"\n}')
                }}
                className="border-border/70 rounded-md border px-2 py-0.5 text-muted-foreground hover:text-foreground"
              >
                JSON Ping
              </button>
              <button
                type="button"
                onClick={() => {
                  setMsgFormat('hex')
                  setDraftMsg('48 65 6C 6C 6F')
                }}
                className="border-border/70 rounded-md border px-2 py-0.5 text-muted-foreground hover:text-foreground"
              >
                Hex Hello
              </button>
            </div>

            <Button
              variant="primary"
              size="sm"
              disabled={connState !== 'open'}
              onClick={handleSendMessage}
              className="h-9 px-4"
            >
              <Send className="size-3.5" />
              发送消息
            </Button>
          </div>

          {/* 自动心跳保活设置 */}
          <div className="bg-foreground/[0.025] space-y-2.5 rounded-xl border p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium">
                <HeartPulse className={cn('size-3.5', autoPing ? 'text-rose-500' : 'text-muted-foreground')} />
                自动心跳保活（Auto Ping）
              </span>
              <Switch checked={autoPing} onChange={setAutoPing} label="自动心跳" />
            </div>
            {autoPing && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-muted-foreground">每</span>
                <input
                  type="number"
                  min={3}
                  max={300}
                  value={pingIntervalSec}
                  onChange={(e) => setPingIntervalSec(Math.max(3, Math.min(300, Number(e.target.value) || 15)))}
                  className="border-border bg-card-solid h-8 w-16 rounded-lg border px-2 text-center font-mono text-xs outline-none"
                />
                <span className="text-muted-foreground">秒发</span>
                <input
                  type="text"
                  value={pingPayload}
                  onChange={(e) => setPingPayload(e.target.value)}
                  className="border-border bg-card-solid h-8 flex-1 rounded-lg border px-2.5 font-mono text-xs outline-none"
                />
              </div>
            )}
          </div>
        </section>

        {/* 右：实时双向消息流 */}
        <section className="glass flex flex-col gap-3 rounded-2xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-sm font-semibold">
              <Activity className="text-primary size-4" />
              实时消息与事件流 ({filteredMessages.length})
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                disabled={messages.length === 0}
                onClick={() => {
                  const text = [...messages]
                    .reverse()
                    .map((m) => `[${m.time}] [${m.direction.toUpperCase()}] ${m.payload}`)
                    .join('\n')
                  downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), 'ws-messages.log')
                }}
                className="h-7 px-2 text-xs"
                title="导出消息日志"
              >
                <Download className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={messages.length === 0}
                onClick={() => setMessages([])}
                className="h-7 px-2 text-xs text-rose-500"
                title="清空记录"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              value={msgFilter}
              onChange={(v) => setMsgFilter(v as MsgFilter)}
              options={[
                { value: 'all', label: '全部' },
                { value: 'received', label: '收到' },
                { value: 'sent', label: '发出' },
                { value: 'system', label: '系统' },
              ]}
            />
            <div className="relative flex-1 min-w-[140px]">
              <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <input
                type="text"
                value={msgSearch}
                onChange={(e) => setMsgSearch(e.target.value)}
                placeholder="筛选消息内容…"
                className="border-border bg-card-solid/75 h-8 w-full rounded-lg border pr-2.5 pl-7 text-xs outline-none"
              />
            </div>
          </div>

          <div className="bg-foreground/[0.02] max-h-[420px] min-h-[260px] space-y-2 overflow-y-auto rounded-xl border p-2.5">
            {filteredMessages.length === 0 ? (
              <div className="text-muted-foreground flex h-56 items-center justify-center text-xs">
                点击上方「连接测试」或「深度探测」开始检测 WS / WSS 连通性
              </div>
            ) : (
              filteredMessages.map((m) => {
                const isSent = m.direction === 'sent'
                const isRecv = m.direction === 'received'
                const isErr = m.direction === 'error'
                const pretty = m.format === 'json' ? tryFormatJson(m.payload).formatted : m.payload
                return (
                  <div
                    key={m.id}
                    className={cn(
                      'rounded-xl border p-2.5 text-xs',
                      isSent
                        ? 'border-indigo-500/30 bg-indigo-500/[0.05]'
                        : isRecv
                          ? 'border-emerald-500/30 bg-emerald-500/[0.05]'
                          : isErr
                            ? 'border-rose-500/30 bg-rose-500/[0.06]'
                            : 'bg-card-solid/60',
                    )}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        {isSent && <ArrowUpRight className="size-3.5 text-indigo-500" />}
                        {isRecv && <ArrowDownLeft className="size-3.5 text-emerald-500" />}
                        {isErr && <XCircle className="size-3.5 text-rose-500" />}
                        {isSent ? '发出' : isRecv ? '收到' : isErr ? '异常' : '系统'}
                        {m.format === 'binary' && (
                          <span className="bg-foreground/10 rounded px-1 font-mono text-[10px]">HEX</span>
                        )}
                      </span>
                      <div className="text-muted-foreground flex items-center gap-2 font-mono">
                        {m.sizeBytes > 0 && <span>{formatBytes(m.sizeBytes)}</span>}
                        <span>{m.time}</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(m.payload)
                            toast.success('已复制消息')
                          }}
                          className="hover:text-foreground"
                          title="复制"
                        >
                          <Copy className="size-3" />
                        </button>
                      </div>
                    </div>
                    <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
                      {pretty}
                    </pre>
                  </div>
                )
              })
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
