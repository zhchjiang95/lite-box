import { AnimatePresence, motion } from 'motion/react'
import {
  Check,
  Code2,
  Copy,
  Download,
  Edit3,
  Flame,
  ImagePlus,
  KeyRound,
  Laptop,
  Loader2,
  QrCode,
  Reply,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  SmilePlus,
  Tablet,
  Undo2,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { downloadBlob, timestampName } from '@/lib/file'
import { IMAGE_ACCEPT, isImageLike } from '@/lib/image'
import { cn, uid } from '@/lib/utils'
import { compressClipboardImage } from '../lan-clipboard/types'
import { detectLocalDevice, playIncomingSound, playPeerArriveSound } from '../lan-transfer/types'
import {
  buildRoomQrDataUrl,
  exportChatAsMarkdown,
  formatChatTime,
  getMessagePreview,
  highlightCodeHtml,
  parseFencedCode,
  randomSixDigitRoom,
} from './engine'
import {
  CODE_LANGUAGES,
  QUICK_REACTIONS,
  type ChatMessage,
  type ChatReplyRef,
  type ConnectionState,
  type DeviceType,
  type PeerInfo,
} from './types'

const NAME_STORAGE_KEY = 'litebox-lan-nickname'
const URL_SPLIT_RE = /(https?:\/\/[^\s<>"'`]+)/gi

function DeviceIcon({ type, className }: { type: DeviceType; className?: string }) {
  if (type === 'phone') return <Smartphone className={className} />
  if (type === 'tablet') return <Tablet className={className} />
  return <Laptop className={className} />
}

/** 渲染带自动识别超链接与 @提及 高亮的文字内容 */
function renderRichText(text: string, isSelf: boolean): ReactNode {
  const parts = text.split(URL_SPLIT_RE)
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            'underline underline-offset-2 break-all',
            isSelf ? 'text-white hover:text-white/80' : 'text-primary hover:opacity-80',
          )}
        >
          {part}
        </a>
      )
    }
    // 高亮 @昵称
    const atParts = part.split(/(@[^\s@]{1,18})/g)
    return atParts.map((seg, subIdx) =>
      seg.startsWith('@') && seg.length > 1 ? (
        <span
          key={`${idx}-${subIdx}`}
          className={cn(
            'rounded px-1 font-semibold',
            isSelf ? 'bg-white/20 text-white' : 'bg-primary/15 text-primary',
          )}
        >
          {seg}
        </span>
      ) : (
        <span key={`${idx}-${subIdx}`}>{seg}</span>
      ),
    )
  })
}

/** 局域网临时聊天室主界面 */
export default function LanChatTool() {
  const [connState, setConnState] = useState<ConnectionState>('connecting')
  const [self, setSelf] = useState<PeerInfo | null>(null)
  const [peers, setPeers] = useState<PeerInfo[]>([])
  const [roomLabel, setRoomLabel] = useState('同局域网公共大厅')
  const [pairCode, setPairCode] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])

  // 输入与发送状态
  const [composerMode, setComposerMode] = useState<'text' | 'code'>('text')
  const [codeLang, setCodeLang] = useState('javascript')
  const [draft, setDraft] = useState('')
  const [replyTo, setReplyTo] = useState<ChatReplyRef | null>(null)
  const [sendingImg, setSendingImg] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  // 实时输入提示 peerId -> name
  const [typingPeers, setTypingPeers] = useState<Record<string, string>>({})

  // UI 辅助状态
  const [soundEnabled, setSoundEnabled] = useState(true)
  const [showSearch, setShowSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [showMembersMobile, setShowMembersMobile] = useState(false)
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [lightboxMsg, setLightboxMsg] = useState<ChatMessage | null>(null)

  // 改名 & 房间码/二维码弹窗
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [roomModalOpen, setRoomModalOpen] = useState(false)
  const [roomInput, setRoomInput] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState('')

  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)
  const reconnectAttemptRef = useRef(0)
  const disposedRef = useRef(false)
  const desiredRoomRef = useRef<string | null>(null)
  const customNameRef = useRef('')
  const soundRef = useRef(true)
  const typingTimerRef = useRef<number | null>(null)
  const isTypingSentRef = useRef(false)

  const listEndRef = useRef<HTMLDivElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    soundRef.current = soundEnabled
  }, [soundEnabled])

  // 初始化读取昵称与 URL ?room= 参数
  useEffect(() => {
    try {
      customNameRef.current = localStorage.getItem(NAME_STORAGE_KEY) || ''
    } catch {
      customNameRef.current = ''
    }
    const sp = new URLSearchParams(window.location.search)
    const initRoom = (sp.get('room') || '').replace(/\D/g, '').slice(0, 6)
    if (initRoom.length === 6) {
      desiredRoomRef.current = initRoom
    }
  }, [])

  const appendSystemNote = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev.slice(-119),
      {
        id: `sys-${uid()}`,
        kind: 'system',
        text,
        fromId: 'system',
        fromName: '系统',
        fromColor: '#64748b',
        deviceType: 'desktop',
        timestamp: Date.now(),
      },
    ])
  }, [])

  const sendWs = useCallback((payload: unknown) => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(payload))
    return true
  }, [])

  // 建立 WebSocket 连接（自动重连）
  const connect = useCallback(() => {
    if (disposedRef.current) return
    setConnState('connecting')

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const qs = new URLSearchParams({ channel: 'chat' })
    if (desiredRoomRef.current && desiredRoomRef.current.length === 6) {
      qs.set('room', desiredRoomRef.current)
    }
    const wsUrl = `${proto}//${window.location.host}/ws/lan?${qs.toString()}`

    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      if (wsRef.current !== ws) return
      reconnectAttemptRef.current = 0
      setConnState('connected')
      const dev = detectLocalDevice()
      ws.send(
        JSON.stringify({
          type: 'hello',
          deviceType: dev.deviceType,
          osLabel: dev.osLabel,
          browserLabel: dev.browserLabel,
          customName: customNameRef.current || undefined,
        }),
      )
    }

    ws.onmessage = (evt) => {
      if (wsRef.current !== ws || typeof evt.data !== 'string') return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(evt.data)
      } catch {
        return
      }

      if (msg.type === 'welcome') {
        const selfInfo = msg.self as PeerInfo
        const peerList = (msg.peers as PeerInfo[]) || []
        const hist = (msg.messages as ChatMessage[]) || []
        const pCode = (msg.pairCode as string | null) || null
        setSelf(selfInfo)
        setPeers(peerList)
        setPairCode(pCode)
        setRoomLabel(String(msg.roomLabel || (pCode ? `私密房间 #${pCode}` : '同局域网公共大厅')))
        setMessages(hist)
        setTypingPeers({})

        // 同步浏览器地址栏 ?room= 参数，方便直接复制链接分享
        const url = new URL(window.location.href)
        if (pCode) url.searchParams.set('room', pCode)
        else url.searchParams.delete('room')
        window.history.replaceState({}, '', url.toString())
        return
      }

      if (msg.type === 'self-updated' && msg.self) {
        setSelf(msg.self as PeerInfo)
        return
      }

      if (msg.type === 'peer-joined' && msg.peer) {
        const p = msg.peer as PeerInfo
        setPeers((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p]))
        appendSystemNote(`${p.name} 加入了房间`)
        if (soundRef.current) playPeerArriveSound()
        return
      }

      if (msg.type === 'peer-updated' && msg.peer) {
        const p = msg.peer as PeerInfo
        setPeers((prev) => prev.map((x) => (x.id === p.id ? p : x)))
        return
      }

      if (msg.type === 'peer-left' && typeof msg.peerId === 'string') {
        const leftId = msg.peerId
        setPeers((prev) => {
          const found = prev.find((x) => x.id === leftId)
          if (found) appendSystemNote(`${found.name} 离开了房间`)
          return prev.filter((x) => x.id !== leftId)
        })
        setTypingPeers((prev) => {
          if (!prev[leftId]) return prev
          const next = { ...prev }
          delete next[leftId]
          return next
        })
        return
      }

      if (msg.type === 'chat-message' && msg.message) {
        const item = msg.message as ChatMessage
        setMessages((prev) => [...prev.slice(-119), item])
        setTypingPeers((prev) => {
          if (!prev[item.fromId]) return prev
          const next = { ...prev }
          delete next[item.fromId]
          return next
        })
        setSelf((curSelf) => {
          if (curSelf && item.fromId !== curSelf.id && soundRef.current) {
            playIncomingSound()
          }
          return curSelf
        })
        return
      }

      if (msg.type === 'chat-typing' && typeof msg.peerId === 'string') {
        const pid = msg.peerId
        const pname = String(msg.peerName || '有人')
        const active = Boolean(msg.typing)
        setTypingPeers((prev) => {
          const next = { ...prev }
          if (active) next[pid] = pname
          else delete next[pid]
          return next
        })
        return
      }

      if (msg.type === 'chat-reacted' && typeof msg.id === 'string') {
        const reactions = (msg.reactions as Record<string, string[]>) || {}
        setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, reactions } : m)))
        return
      }

      if (msg.type === 'chat-recalled' && typeof msg.id === 'string') {
        const byName = String(msg.byName || '成员')
        setMessages((prev) => prev.filter((m) => m.id !== msg.id))
        appendSystemNote(`${byName} 撤回了一条消息`)
        return
      }

      if (msg.type === 'chat-cleared') {
        const byName = String(msg.byName || '成员')
        setMessages([])
        appendSystemNote(`${byName} 焚毁了本房间全部聊天记录`)
        toast.info(`${byName} 已清空本房间全部记录`)
      }
    }

    ws.onclose = () => {
      if (wsRef.current !== ws) return
      wsRef.current = null
      setConnState('disconnected')
      if (disposedRef.current) return
      const delay = Math.min(8000, 1200 * Math.pow(1.5, reconnectAttemptRef.current++))
      reconnectTimerRef.current = window.setTimeout(connect, delay)
    }

    ws.onerror = () => {
      // 交由 onclose 统一重连
    }
  }, [appendSystemNote])

  useEffect(() => {
    disposedRef.current = false
    connect()
    return () => {
      disposedRef.current = true
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current)
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
      wsRef.current?.close(1000)
      wsRef.current = null
    }
  }, [connect])

  // 新消息自动滚动到底部
  useEffect(() => {
    if (!query.trim()) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }
  }, [messages.length, query])

  // 生成房间扫码二维码
  const inviteUrl = useMemo(() => {
    if (typeof window === 'undefined') return ''
    const u = new URL(window.location.href)
    if (pairCode) u.searchParams.set('room', pairCode)
    else u.searchParams.delete('room')
    return u.toString()
  }, [pairCode])

  useEffect(() => {
    if (!roomModalOpen || !inviteUrl) return
    let alive = true
    buildRoomQrDataUrl(inviteUrl)
      .then((url) => {
        if (alive) setQrDataUrl(url)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [roomModalOpen, inviteUrl])

  // 广播正在输入状态（节流 2.5s 自动取消）
  const notifyTyping = () => {
    if (!isTypingSentRef.current) {
      isTypingSentRef.current = true
      sendWs({ type: 'chat-typing', typing: true })
    }
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
    typingTimerRef.current = window.setTimeout(() => {
      isTypingSentRef.current = false
      sendWs({ type: 'chat-typing', typing: false })
    }, 2500)
  }

  const clearTyping = () => {
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
    if (isTypingSentRef.current) {
      isTypingSentRef.current = false
      sendWs({ type: 'chat-typing', typing: false })
    }
  }

  /** 发送文字或代码块消息 */
  const handleSendTextOrCode = () => {
    const raw = draft
    if (!raw.trim()) return
    if (connState !== 'connected') {
      toast.error('当前未连接到局域网聊天服务')
      return
    }

    let kind: 'text' | 'code' = composerMode
    let textPayload = raw
    let language: string | undefined = composerMode === 'code' ? codeLang : undefined

    // 文字模式下输入 ```lang ... ``` 自动升级为语法高亮代码块
    if (kind === 'text') {
      const fenced = parseFencedCode(raw)
      if (fenced) {
        kind = 'code'
        language = fenced.language
        textPayload = fenced.code
      }
    }

    const ok = sendWs({
      type: 'chat-send',
      message: {
        id: uid(),
        kind,
        text: textPayload,
        language,
        replyTo: replyTo || undefined,
      },
    })
    if (ok) {
      setDraft('')
      setReplyTo(null)
      clearTyping()
      textareaRef.current?.focus()
    }
  }

  /** 发送图片（支持选图 / 拖拽 / 剪贴板 Ctrl+V 粘贴截图） */
  const handleSendImageFile = async (file: File) => {
    if (connState !== 'connected') {
      toast.error('请等待聊天室连接就绪')
      return
    }
    setSendingImg(true)
    try {
      const compressed = await compressClipboardImage(file)
      sendWs({
        type: 'chat-send',
        message: {
          id: uid(),
          kind: 'image',
          text: file.name || '截图图片',
          imageDataUrl: compressed.dataUrl,
          imageWidth: compressed.width,
          imageHeight: compressed.height,
          replyTo: replyTo || undefined,
        },
      })
      setReplyTo(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '图片处理失败')
    } finally {
      setSendingImg(false)
    }
  }

  /** 切换房间（传入 6 位数字进入私密房间，null 返回公共大厅） */
  const handleSwitchRoom = (code: string | null) => {
    const clean = code ? code.replace(/\D/g, '').slice(0, 6) : null
    if (code && (!clean || clean.length !== 6)) {
      toast.error('请输入 6 位数字房间码')
      return
    }
    desiredRoomRef.current = clean
    if (!sendWs({ type: 'join-room', room: clean || '' })) {
      connect()
    }
    setRoomInput('')
    toast.success(clean ? `已进入私密房间 #${clean}` : '已回到同局域网公共大厅')
  }

  /** 修改当前昵称 */
  const handleSaveName = () => {
    const clean = nameDraft.trim().slice(0, 18)
    if (!clean) {
      setEditingName(false)
      return
    }
    customNameRef.current = clean
    try {
      localStorage.setItem(NAME_STORAGE_KEY, clean)
    } catch {
      // 忽略
    }
    sendWs({ type: 'rename', name: clean })
    setEditingName(false)
  }

  /** 快捷 @ 某个在线成员 */
  const handleMentionPeer = (peerName: string) => {
    setComposerMode('text')
    setDraft((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${peerName} `)
    textareaRef.current?.focus()
  }

  const copyText = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      toast.success(`已复制${label}`)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400)
    } catch {
      toast.error('复制失败')
    }
  }

  const filteredMessages = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return messages
    return messages.filter(
      (m) =>
        m.kind !== 'system' &&
        `${m.fromName} ${m.text} ${m.language || ''}`.toLowerCase().includes(q),
    )
  }, [messages, query])

  const allOnlineMembers = useMemo(
    () => (self ? [self, ...peers] : peers),
    [self, peers],
  )
  const typingNames = Object.values(typingPeers)

  return (
    <div
      className="mx-auto flex h-[calc(100dvh-9rem)] min-h-[540px] w-full max-w-6xl flex-col gap-3 lg:h-[calc(100dvh-6.5rem)]"
      onDragOver={(e) => {
        e.preventDefault()
        if (!dragOver) setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setDragOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragOver(false)
        const files = Array.from(e.dataTransfer.files || []).filter(isImageLike)
        if (files.length > 0) {
          void handleSendImageFile(files[0])
        } else if (e.dataTransfer.files.length > 0) {
          toast.info('聊天室支持直接拖拽图片，大文件请使用「局域网隔空快传」')
        }
      }}
    >
      {/* ==================== 顶部房间状态与工具栏 ==================== */}
      <section className="glass flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* 连接状态 + 当前房间 */}
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'size-2.5 shrink-0 rounded-full',
                connState === 'connected'
                  ? 'animate-pulse bg-emerald-500'
                  : connState === 'connecting'
                    ? 'animate-ping bg-amber-500'
                    : 'bg-rose-500',
              )}
            />
            <span className="text-sm font-bold">{roomLabel}</span>
          </div>

          <span className="hidden items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 sm:inline-flex dark:text-emerald-400">
            <ShieldCheck className="size-3" />
            纯内存 · 离开即焚
          </span>

          {/* 我的昵称（点击可改名） */}
          {self && (
            editingName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSaveName()
                }}
                className="flex items-center gap-1"
              >
                <input
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={handleSaveName}
                  maxLength={18}
                  className="border-primary h-7 w-28 rounded-lg border bg-card-solid px-2 text-xs outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setNameDraft(self.name)
                  setEditingName(true)
                }}
                className="bg-foreground/[0.05] hover:bg-foreground/[0.1] inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors"
                title="点击修改我的临时昵称"
              >
                <span className="size-2 rounded-full" style={{ background: self.color }} />
                <span className="font-medium">{self.name}</span>
                <Edit3 className="text-muted-foreground size-3" />
              </button>
            )
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setRoomModalOpen(true)}
            className="h-8 gap-1.5 text-xs"
          >
            {pairCode ? <QrCode className="size-3.5 text-primary" /> : <KeyRound className="size-3.5" />}
            {pairCode ? `房间 #${pairCode}` : '私密房间 / 扫码'}
          </Button>

          <Button
            variant={showMembersMobile ? 'secondary' : 'outline'}
            size="sm"
            onClick={() => setShowMembersMobile((v) => !v)}
            className="h-8 gap-1 text-xs lg:hidden"
          >
            <Users className="size-3.5" />
            {allOnlineMembers.length}
          </Button>

          <Button
            variant={showSearch ? 'secondary' : 'ghost'}
            size="icon-sm"
            onClick={() => {
              setShowSearch((v) => !v)
              if (showSearch) setQuery('')
            }}
            title="搜索消息"
          >
            <Search className="size-4" />
          </Button>

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setSoundEnabled((v) => !v)}
            title={soundEnabled ? '关闭提示音' : '开启提示音'}
          >
            {soundEnabled ? <Volume2 className="size-4" /> : <VolumeX className="text-muted-foreground size-4" />}
          </Button>

          <Button
            variant="ghost"
            size="icon-sm"
            disabled={messages.every((m) => m.kind === 'system')}
            onClick={() => {
              const md = exportChatAsMarkdown(roomLabel, messages)
              downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), timestampName('lan-chat', 'md'))
              toast.success('已导出当前临时对话为 Markdown')
            }}
            title="导出对话为 Markdown"
          >
            <Download className="size-4" />
          </Button>

          <Button
            variant="ghost"
            size="icon-sm"
            disabled={messages.length === 0}
            onClick={() => {
              if (!window.confirm('确认立即焚毁本房间所有人的临时聊天记录吗？此操作不可恢复。')) return
              sendWs({ type: 'chat-clear' })
            }}
            title="一键焚毁全员记录"
            className="text-rose-500 hover:bg-rose-500/10"
          >
            <Flame className="size-4" />
          </Button>
        </div>
      </section>

      {/* 搜索条（按需展开） */}
      {showSearch && (
        <div className="glass flex items-center gap-2 rounded-xl border px-3 py-2">
          <Search className="text-muted-foreground size-4 shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索当前房间内的聊天内容、昵称或代码…"
            className="flex-1 bg-transparent text-xs outline-none"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} className="text-muted-foreground hover:text-foreground">
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* ==================== 主体：聊天窗口 + 在线成员侧栏 ==================== */}
      <div className="relative flex min-h-0 flex-1 gap-3 overflow-hidden">
        {/* 拖拽上传遮罩 */}
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary/10 backdrop-blur-xs">
            <div className="glass flex items-center gap-2.5 rounded-2xl border px-5 py-3 text-sm font-semibold text-primary shadow-lg">
              <ImagePlus className="size-5" />
              松开即可直传图片到聊天室
            </div>
          </div>
        )}

        {/* 左侧：聊天气泡流 + 底部输入区 */}
        <section className="glass flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border">
          {/* 断线提醒横幅 */}
          {connState === 'disconnected' && (
            <div className="flex items-center justify-between gap-2 bg-rose-500/12 px-4 py-2 text-xs text-rose-600 dark:text-rose-400">
              <span className="flex items-center gap-1.5">
                <WifiOff className="size-3.5" />
                与局域网聊天服务断开，正在自动重连…
              </span>
              <button type="button" onClick={connect} className="font-semibold underline">
                立即重连
              </button>
            </div>
          )}

          {/* 消息列表 */}
          <div
            className="flex-1 space-y-3 overflow-y-auto px-4 py-4"
            onClick={() => setReactionPickerFor(null)}
          >
            {filteredMessages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <div className="from-primary/20 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br to-cyan-500/20 text-2xl">
                  💬
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold">
                    {query ? '没有找到匹配的聊天记录' : `欢迎来到「${roomLabel}」`}
                  </p>
                  <p className="text-muted-foreground max-w-md text-xs leading-relaxed">
                    {query
                      ? '尝试更换关键词，或清空搜索框查看全部实时消息。'
                      : '免登录即开即聊，支持文字、代码块语法高亮、Ctrl+V 粘贴截图与拖拽图片直传；所有消息仅留存内存，最后一位成员离开后彻底销毁。'}
                  </p>
                </div>
                {!query && peers.length === 0 && (
                  <Button variant="outline" size="sm" onClick={() => setRoomModalOpen(true)} className="mt-1 text-xs">
                    <QrCode className="size-3.5" />
                    打开房间码 / 二维码邀请同伴加入
                  </Button>
                )}
              </div>
            ) : (
              filteredMessages.map((msg) => {
                if (msg.kind === 'system') {
                  return (
                    <div key={msg.id} className="flex justify-center">
                      <span className="bg-foreground/[0.06] text-muted-foreground rounded-full px-3 py-1 text-[11px]">
                        {msg.text} · {formatChatTime(msg.timestamp)}
                      </span>
                    </div>
                  )
                }

                const isSelf = Boolean(self && msg.fromId === self.id)
                const reactions = Object.entries(msg.reactions || {}).filter(([, arr]) => arr.length > 0)

                return (
                  <div
                    key={msg.id}
                    className={cn('group flex gap-2.5', isSelf ? 'flex-row-reverse' : 'flex-row')}
                  >
                    {/* 头像 */}
                    <button
                      type="button"
                      onClick={() => !isSelf && handleMentionPeer(msg.fromName)}
                      title={isSelf ? msg.fromName : `点击 @${msg.fromName}`}
                      className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white shadow-xs"
                      style={{ background: msg.fromColor }}
                    >
                      {msg.fromName.slice(0, 1)}
                    </button>

                    {/* 气泡与操作列 */}
                    <div className={cn('flex max-w-[82%] min-w-0 flex-col gap-1', isSelf ? 'items-end' : 'items-start')}>
                      {/* 发送者名与时间 */}
                      <div
                        className={cn(
                          'text-muted-foreground flex items-center gap-1.5 text-[11px]',
                          isSelf && 'flex-row-reverse',
                        )}
                      >
                        <span className="font-medium text-foreground/85">{msg.fromName}</span>
                        <DeviceIcon type={msg.deviceType} className="size-3 opacity-70" />
                        <span className="font-mono text-[10px]">{formatChatTime(msg.timestamp)}</span>
                      </div>

                      {/* 气泡主体 */}
                      <div className={cn('relative flex items-end gap-1.5', isSelf && 'flex-row-reverse')}>
                        <div
                          className={cn(
                            'min-w-0 rounded-2xl border shadow-xs',
                            msg.kind === 'code'
                              ? 'w-full max-w-[560px] overflow-hidden border-slate-700/60 bg-slate-950 text-slate-100'
                              : msg.kind === 'image'
                                ? 'overflow-hidden bg-card-solid/90 p-1.5'
                                : isSelf
                                  ? 'from-primary border-transparent bg-gradient-to-br to-indigo-600 px-3.5 py-2.5 text-white'
                                  : 'bg-card-solid/90 px-3.5 py-2.5 text-foreground',
                          )}
                        >
                          {/* 引用回复条 */}
                          {msg.replyTo && (
                            <div
                              className={cn(
                                'mb-2 rounded-lg border-l-2 px-2.5 py-1 text-[11px]',
                                msg.kind === 'code'
                                  ? 'mx-3 mt-2.5 border-cyan-400 bg-white/10 text-slate-200'
                                  : isSelf
                                    ? 'border-white/70 bg-black/15 text-white/90'
                                    : 'border-primary bg-foreground/[0.05] text-muted-foreground',
                              )}
                            >
                              <span className="font-semibold">{msg.replyTo.fromName}：</span>
                              <span className="line-clamp-1">{msg.replyTo.preview}</span>
                            </div>
                          )}

                          {/* 文字内容 */}
                          {msg.kind === 'text' && (
                            <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                              {renderRichText(msg.text, isSelf)}
                            </div>
                          )}

                          {/* 代码块内容 */}
                          {msg.kind === 'code' && (
                            <div>
                              <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-300">
                                <span className="flex items-center gap-1.5 font-mono">
                                  <Code2 className="size-3.5 text-cyan-400" />
                                  {msg.language || 'code'} · {msg.text.split('\n').length} 行
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void copyText(msg.id, msg.text, '代码块')}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-white/10"
                                >
                                  {copiedId === msg.id ? (
                                    <>
                                      <Check className="size-3 text-emerald-400" />
                                      已复制
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="size-3" />
                                      复制代码
                                    </>
                                  )}
                                </button>
                              </div>
                              <pre className="max-h-80 overflow-auto p-3 font-mono text-xs leading-relaxed">
                                <code
                                  className="hljs !bg-transparent !p-0"
                                  dangerouslySetInnerHTML={{
                                    __html: highlightCodeHtml(msg.text, msg.language),
                                  }}
                                />
                              </pre>
                            </div>
                          )}

                          {/* 图片直传内容 */}
                          {msg.kind === 'image' && msg.imageDataUrl && (
                            <div className="space-y-1">
                              <img
                                src={msg.imageDataUrl}
                                alt={msg.text || '图片'}
                                onClick={() => setLightboxMsg(msg)}
                                className="max-h-72 max-w-[280px] cursor-zoom-in rounded-xl object-contain sm:max-w-[340px]"
                              />
                              {(msg.imageWidth || msg.text) && (
                                <div className="text-muted-foreground flex items-center justify-between px-1 text-[10px]">
                                  <span className="truncate">{msg.text || '图片'}</span>
                                  {msg.imageWidth && msg.imageHeight && (
                                    <span className="ml-2 shrink-0 font-mono">
                                      {msg.imageWidth}×{msg.imageHeight}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* 快捷动作条（回复 / 表情 / 复制 / 撤回） */}
                        <div
                          className={cn(
                            'relative flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100',
                            reactionPickerFor === msg.id && 'opacity-100',
                          )}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setReplyTo({
                                id: msg.id,
                                fromName: msg.fromName,
                                preview: getMessagePreview(msg),
                              })
                              textareaRef.current?.focus()
                            }}
                            title="引用回复"
                            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] flex size-6 items-center justify-center rounded-md"
                          >
                            <Reply className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setReactionPickerFor((cur) => (cur === msg.id ? null : msg.id))
                            }
                            title="表情回应"
                            className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] flex size-6 items-center justify-center rounded-md"
                          >
                            <SmilePlus className="size-3.5" />
                          </button>
                          {msg.kind !== 'image' && (
                            <button
                              type="button"
                              onClick={() => void copyText(msg.id, msg.text, '消息内容')}
                              title="复制"
                              className="text-muted-foreground hover:text-foreground hover:bg-foreground/[0.08] flex size-6 items-center justify-center rounded-md"
                            >
                              {copiedId === msg.id ? (
                                <Check className="size-3.5 text-emerald-500" />
                              ) : (
                                <Copy className="size-3.5" />
                              )}
                            </button>
                          )}
                          {isSelf && (
                            <button
                              type="button"
                              onClick={() => sendWs({ type: 'chat-recall', id: msg.id })}
                              title="撤回此消息"
                              className="text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 flex size-6 items-center justify-center rounded-md"
                            >
                              <Undo2 className="size-3.5" />
                            </button>
                          )}

                          {/* 弹出表情条 */}
                          {reactionPickerFor === msg.id && (
                            <div
                              className={cn(
                                'glass bg-card-solid absolute bottom-8 z-20 flex items-center gap-1 rounded-full border px-2 py-1 shadow-lg',
                                isSelf ? 'right-0' : 'left-0',
                              )}
                            >
                              {QUICK_REACTIONS.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  onClick={() => {
                                    sendWs({ type: 'chat-react', id: msg.id, emoji })
                                    setReactionPickerFor(null)
                                  }}
                                  className="hover:scale-125 rounded-full p-0.5 text-sm transition-transform"
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 表情回应胶囊栏 */}
                      {reactions.length > 0 && (
                        <div className={cn('flex flex-wrap gap-1 pt-0.5', isSelf && 'justify-end')}>
                          {reactions.map(([emoji, voters]) => {
                            const voted = Boolean(self && voters.includes(self.id))
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => sendWs({ type: 'chat-react', id: msg.id, emoji })}
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                                  voted
                                    ? 'border-primary/50 bg-primary/15 text-primary font-semibold'
                                    : 'border-border/70 bg-foreground/[0.04] text-muted-foreground hover:text-foreground',
                                )}
                              >
                                <span>{emoji}</span>
                                <span className="font-mono text-[10px]">{voters.length}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })
            )}
            <div ref={listEndRef} />
          </div>

          {/* 正在输入提示条 */}
          {typingNames.length > 0 && (
            <div className="text-muted-foreground border-t bg-foreground/[0.02] px-4 py-1 text-[11px]">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 animate-bounce rounded-full bg-primary" />
                {typingNames.slice(0, 3).join('、')}
                {typingNames.length > 3 ? ` 等 ${typingNames.length} 人` : ''} 正在输入…
              </span>
            </div>
          )}

          {/* 底部输入控制区 */}
          <div className="border-t bg-card-solid/60 p-3">
            {/* 引用回复预览条 */}
            {replyTo && (
              <div className="bg-foreground/[0.05] mb-2 flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs">
                <div className="min-w-0 truncate">
                  <span className="text-primary font-semibold">回复 {replyTo.fromName}：</span>
                  <span className="text-muted-foreground">{replyTo.preview}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setReplyTo(null)}
                  className="text-muted-foreground hover:text-foreground shrink-0"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            )}

            {/* 模式切换 + 选图 + 语言选择 */}
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setComposerMode((m) => (m === 'code' ? 'text' : 'code'))}
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                    composerMode === 'code'
                      ? 'border-primary bg-primary/15 text-primary'
                      : 'border-border/75 text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Code2 className="size-3.5" />
                  {composerMode === 'code' ? '代码块模式' : '发送代码'}
                </button>

                {composerMode === 'code' && (
                  <select
                    value={codeLang}
                    onChange={(e) => setCodeLang(e.target.value)}
                    className="border-border bg-card-solid h-7 rounded-lg border px-2 text-xs outline-none"
                  >
                    {CODE_LANGUAGES.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept={IMAGE_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void handleSendImageFile(f)
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  disabled={sendingImg || connState !== 'connected'}
                  onClick={() => fileInputRef.current?.click()}
                  className="border-border/75 text-muted-foreground hover:text-foreground inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {sendingImg ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />}
                  发图片
                </button>
              </div>

              <span className="text-muted-foreground hidden text-[11px] sm:inline">
                {composerMode === 'code'
                  ? 'Ctrl / ⌘ + Enter 发送代码块'
                  : 'Enter 发送 · Shift+Enter 换行 · 支持 Ctrl+V 贴截图'}
              </span>
            </div>

            {/* 输入框与发送按钮 */}
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                rows={composerMode === 'code' ? 4 : 2}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  notifyTyping()
                }}
                onPaste={(e) => {
                  const items = Array.from(e.clipboardData?.items || [])
                  const imgItem = items.find((it) => it.type.startsWith('image/'))
                  if (imgItem) {
                    const file = imgItem.getAsFile()
                    if (file) {
                      e.preventDefault()
                      void handleSendImageFile(file)
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (composerMode === 'code') {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault()
                      handleSendTextOrCode()
                    }
                  } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    handleSendTextOrCode()
                  }
                }}
                placeholder={
                  composerMode === 'code'
                    ? `粘贴或编写 ${codeLang} 代码…`
                    : '输入消息、粘贴截图或 ```代码块``` 实时发送到房间…'
                }
                className={cn(
                  'border-border bg-card-solid/90 focus:border-primary/60 min-h-[44px] flex-1 resize-none rounded-xl border px-3 py-2.5 text-sm outline-none',
                  composerMode === 'code' && 'font-mono text-xs leading-relaxed',
                )}
              />
              <Button
                variant="primary"
                disabled={connState !== 'connected' || !draft.trim()}
                onClick={handleSendTextOrCode}
                className="h-11 px-4"
              >
                <Send className="size-4" />
                <span className="hidden sm:inline">发送</span>
              </Button>
            </div>
          </div>
        </section>

        {/* 右侧：在线成员栏（桌面常驻 / 移动端按需切换） */}
        <aside
          className={cn(
            'glass w-60 shrink-0 flex-col rounded-2xl border p-3.5',
            showMembersMobile ? 'flex absolute inset-y-0 right-0 z-20 shadow-xl lg:static lg:shadow-none' : 'hidden lg:flex',
          )}
        >
          <div className="mb-3 flex items-center justify-between border-b pb-2.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <Users className="text-primary size-4" />
              在线成员 ({allOnlineMembers.length})
            </span>
            <button
              type="button"
              onClick={() => setShowMembersMobile(false)}
              className="text-muted-foreground lg:hidden"
            >
              <X className="size-4" />
            </button>
          </div>

          <div className="flex-1 space-y-1.5 overflow-y-auto">
            {allOnlineMembers.map((member) => {
              const isMe = Boolean(self && member.id === self.id)
              return (
                <button
                  key={member.id}
                  type="button"
                  disabled={isMe}
                  onClick={() => handleMentionPeer(member.name)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors',
                    isMe ? 'bg-foreground/[0.04]' : 'hover:bg-foreground/[0.06]',
                  )}
                  title={isMe ? '当前设备' : `点击 @${member.name}`}
                >
                  <span
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                    style={{ background: member.color }}
                  >
                    {member.name.slice(0, 1)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 text-xs font-medium">
                      <span className="truncate">{member.name}</span>
                      {isMe && (
                        <span className="bg-primary/15 text-primary shrink-0 rounded px-1 text-[10px]">我</span>
                      )}
                    </div>
                    <div className="text-muted-foreground flex items-center gap-1 text-[10px]">
                      <DeviceIcon type={member.deviceType} className="size-3 shrink-0" />
                      <span className="truncate">
                        {member.osLabel} · {member.browserLabel}
                      </span>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="text-muted-foreground mt-3 border-t pt-2.5 text-[11px] leading-relaxed">
            点击同伴昵称可快速 <code>@TA</code>。同局域网设备打开本页即自动发现；跨网段可用 6 位房间码直连。
          </div>
        </aside>
      </div>

      {/* ==================== 6 位私密房间码 & 扫码邀请弹窗 ==================== */}
      <AnimatePresence>
        {roomModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setRoomModalOpen(false)}
              className="fixed inset-0 bg-black/50 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="glass bg-card-solid/95 relative z-10 w-full max-w-md space-y-4 rounded-2xl border p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b pb-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="text-primary size-4" />
                  <h3 className="text-base font-bold">私密房间与扫码邀请</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setRoomModalOpen(false)}
                  className="text-muted-foreground hover:text-foreground rounded-lg p-1"
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* 当前房间二维码 */}
              <div className="bg-foreground/[0.03] flex flex-col items-center gap-2.5 rounded-2xl border p-4 text-center">
                {qrDataUrl && (
                  <img src={qrDataUrl} alt="扫码加入房间" className="size-44 rounded-xl border bg-white p-1.5" />
                )}
                <div className="text-xs font-semibold">
                  当前所在：{roomLabel}
                </div>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void copyText('invite-url', inviteUrl, '房间邀请链接')}
                    className="h-8 text-xs"
                  >
                    <Copy className="size-3.5" />
                    复制邀请链接
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => handleSwitchRoom(randomSixDigitRoom())}
                    className="h-8 text-xs"
                  >
                    随机创建 6 位私密房间
                  </Button>
                </div>
              </div>

              {/* 加入指定 6 位房间码 */}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSwitchRoom(roomInput)
                }}
                className="space-y-2"
              >
                <label className="text-muted-foreground text-xs font-medium">输入 6 位数字房间码加入</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="例如：682914"
                    className="border-border bg-card-solid h-10 flex-1 rounded-xl border px-3 text-center font-mono text-base tracking-[0.3em] outline-none focus:border-primary"
                  />
                  <Button type="submit" variant="secondary" disabled={roomInput.length !== 6}>
                    加入
                  </Button>
                </div>
              </form>

              {pairCode && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    handleSwitchRoom(null)
                    setRoomModalOpen(false)
                  }}
                  className="w-full text-xs text-muted-foreground"
                >
                  退出私密房间，返回「同局域网公共大厅」
                </Button>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ==================== 图片全屏灯箱预览 ==================== */}
      <AnimatePresence>
        {lightboxMsg && lightboxMsg.imageDataUrl && (
          <div
            onClick={() => setLightboxMsg(null)}
            className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-black/80 p-6 backdrop-blur-sm"
          >
            <img
              src={lightboxMsg.imageDataUrl}
              alt={lightboxMsg.text || '图片预览'}
              onClick={(e) => e.stopPropagation()}
              className="max-h-[82dvh] max-w-[92vw] rounded-2xl object-contain shadow-2xl"
            />
            <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
              <Button
                variant="primary"
                size="sm"
                onClick={async () => {
                  const res = await fetch(lightboxMsg.imageDataUrl!)
                  const blob = await res.blob()
                  downloadBlob(blob, lightboxMsg.text || timestampName('chat-image', 'png'))
                }}
              >
                <Download className="size-4" />
                保存原图
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setLightboxMsg(null)}>
                关闭
              </Button>
            </div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
