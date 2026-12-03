import { AnimatePresence, motion } from 'motion/react'
import {
  Activity,
  Camera,
  Copy,
  Edit3,
  KeyRound,
  Laptop,
  Loader2,
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  QrCode,
  Radio,
  RefreshCw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  SwitchCamera,
  Tablet,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { downloadBlob, timestampName } from '@/lib/file'
import { cn } from '@/lib/utils'
import { buildRoomQrDataUrl, randomSixDigitRoom } from '../lan-chat/engine'
import { LanCallClient } from './engine'
import {
  createRingtonePlayer,
  formatCallDuration,
  playPttBeep,
  type CallMediaMode,
  type CallMetrics,
  type CallPeer,
  type CallPhase,
  type ConnectionState,
  type DeviceType,
  type IncomingCallRequest,
  type MediaDeviceOption,
} from './types'

const NAME_STORAGE_KEY = 'litebox-lan-nickname'

function DeviceIcon({ type, className }: { type: DeviceType; className?: string }) {
  if (type === 'phone') return <Smartphone className={className} />
  if (type === 'tablet') return <Tablet className={className} />
  return <Laptop className={className} />
}

/** 实时采样 MediaStream 的音频能量电平（0..100），用于声波可视化 */
function useAudioLevel(stream: MediaStream | null, active: boolean): number {
  const [level, setLevel] = useState(0)

  useEffect(() => {
    if (!stream || !active || stream.getAudioTracks().length === 0) {
      setLevel(0)
      return
    }

    let rafId = 0
    let ctx: AudioContext | null = null
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (!AC) return
      ctx = new AC()
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.75
      source.connect(analyser)
      const data = new Uint8Array(analyser.frequencyBinCount)

      const tick = () => {
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / data.length)
        setLevel(Math.min(100, Math.round(rms * 280)))
        rafId = window.requestAnimationFrame(tick)
      }
      rafId = window.requestAnimationFrame(tick)
    } catch {
      setLevel(0)
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      ctx?.close().catch(() => {})
    }
  }, [stream, active])

  return level
}

/** 局域网语音 / 视频对讲主工作台 */
export default function LanCallTool() {
  const [connState, setConnState] = useState<ConnectionState>('connecting')
  const [self, setSelf] = useState<CallPeer | null>(null)
  const [peers, setPeers] = useState<CallPeer[]>([])
  const [roomLabel, setRoomLabel] = useState('同局域网公共大厅')
  const [pairCode, setPairCode] = useState<string | null>(null)

  // 通话核心状态
  const [phase, setPhase] = useState<CallPhase>('idle')
  const [callMode, setCallMode] = useState<CallMediaMode>('audio')
  const [remotePeer, setRemotePeer] = useState<CallPeer | null>(null)
  const [incoming, setIncoming] = useState<IncomingCallRequest | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null)
  const [remoteMediaState, setRemoteMediaState] = useState({
    audioMuted: false,
    videoOff: false,
    screenSharing: false,
  })
  const [metrics, setMetrics] = useState<CallMetrics | null>(null)
  const [callSeconds, setCallSeconds] = useState(0)

  // 本端控制开关
  const [audioMuted, setAudioMuted] = useState(false)
  const [videoOff, setVideoOff] = useState(false)
  const [speakerMuted, setSpeakerMuted] = useState(false)
  const [screenSharing, setScreenSharing] = useState(false)
  const [pttMode, setPttMode] = useState(false)
  const [pttTalking, setPttTalking] = useState(false)
  const [pipLarge, setPipLarge] = useState(false)

  // 昵称、房间码二维码与音视频设备列表
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [roomModalOpen, setRoomModalOpen] = useState(false)
  const [roomInput, setRoomInput] = useState('')
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [deviceModalOpen, setDeviceModalOpen] = useState(false)
  const [audioDevices, setAudioDevices] = useState<MediaDeviceOption[]>([])
  const [videoDevices, setVideoDevices] = useState<MediaDeviceOption[]>([])
  const [selectedAudioId, setSelectedAudioId] = useState('')
  const [selectedVideoId, setSelectedVideoId] = useState('')

  const clientRef = useRef<LanCallClient | null>(null)
  const ringtoneRef = useRef<ReturnType<typeof createRingtonePlayer> | null>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null)

  const isSecureEnv = useMemo(() => {
    if (typeof window === 'undefined') return true
    return (
      window.isSecureContext ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1'
    )
  }, [])

  // 实时电平检测
  const localLevel = useAudioLevel(localStream, phase === 'in-call' && !audioMuted)
  const remoteLevel = useAudioLevel(remoteStream, phase === 'in-call' && !speakerMuted)

  // 初始化信令与通话引擎
  useEffect(() => {
    ringtoneRef.current = createRingtonePlayer()

    let savedName = ''
    try {
      savedName = localStorage.getItem(NAME_STORAGE_KEY) || ''
    } catch {
      savedName = ''
    }
    const sp = new URLSearchParams(window.location.search)
    const initRoom = (sp.get('room') || '').replace(/\D/g, '').slice(0, 6)

    const client = new LanCallClient(
      {
        onConnectionChange: setConnState,
        onWelcome: ({ self: s, peers: list, roomLabel: label, pairCode: code }) => {
          setSelf(s)
          setPeers(list)
          setRoomLabel(label)
          setPairCode(code)
          const u = new URL(window.location.href)
          if (code) u.searchParams.set('room', code)
          else u.searchParams.delete('room')
          window.history.replaceState({}, '', u.toString())
        },
        onSelfUpdated: setSelf,
        onPeerJoined: (p) => setPeers((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p])),
        onPeerLeft: (id) => setPeers((prev) => prev.filter((x) => x.id !== id)),
        onPeerUpdated: (p) => setPeers((prev) => prev.map((x) => (x.id === p.id ? p : x))),
        onPhaseChange: ({ phase: nextPhase, mode, remotePeer: rp, incoming: inc }) => {
          setPhase(nextPhase)
          setCallMode(mode)
          setRemotePeer(rp)
          setIncoming(inc)
          if (nextPhase === 'idle') {
            setAudioMuted(false)
            setVideoOff(false)
            setScreenSharing(false)
            setPttMode(false)
            setPttTalking(false)
            setCallSeconds(0)
          } else if (nextPhase === 'outgoing' || nextPhase === 'connecting') {
            setVideoOff(mode === 'audio')
          }
        },
        onLocalStreamChange: setLocalStream,
        onRemoteStreamChange: setRemoteStream,
        onRemoteMediaStateChange: setRemoteMediaState,
        onMetricsUpdate: setMetrics,
        onToast: (type, msg) => {
          if (type === 'error') toast.error(msg)
          else if (type === 'success') toast.success(msg)
          else toast.info(msg)
        },
      },
      { customName: savedName, initialRoom: initRoom.length === 6 ? initRoom : null },
    )

    clientRef.current = client
    client.connect()

    return () => {
      client.dispose()
      clientRef.current = null
      ringtoneRef.current?.dispose()
      ringtoneRef.current = null
    }
  }, [])

  // 来电 / 去电铃声控制
  useEffect(() => {
    if (phase === 'incoming') ringtoneRef.current?.startIncoming()
    else if (phase === 'outgoing') ringtoneRef.current?.startOutgoing()
    else ringtoneRef.current?.stop()
  }, [phase])

  // 通话计时器
  useEffect(() => {
    if (phase !== 'in-call') return
    setCallSeconds(0)
    const t = window.setInterval(() => setCallSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(t)
  }, [phase])

  // 绑定本地与远端音视频元素
  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream
    }
  }, [localStream, phase, videoOff])

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream
      remoteAudioRef.current.muted = speakerMuted
      if (remoteStream) {
        void remoteAudioRef.current.play().catch(() => {})
      }
    }
  }, [remoteStream, speakerMuted, phase])

  // 切换对讲机按住说话 (PTT) 模式
  const togglePttMode = useCallback(() => {
    setPttMode((prev) => {
      const next = !prev
      if (next) {
        // 进入对讲机模式：默认闭麦，按住才开麦
        setAudioMuted(true)
        setPttTalking(false)
        clientRef.current?.setAudioMuted(true)
        toast.info('已开启对讲机模式：按住按钮或空格键说话，松开自动闭麦')
      } else {
        setAudioMuted(false)
        setPttTalking(false)
        clientRef.current?.setAudioMuted(false)
        toast.info('已恢复自由通话模式')
      }
      return next
    })
  }, [])

  const startPttTalk = useCallback(() => {
    if (!pttMode || phase !== 'in-call' || pttTalking) return
    setPttTalking(true)
    setAudioMuted(false)
    clientRef.current?.setAudioMuted(false)
    playPttBeep(true)
  }, [pttMode, phase, pttTalking])

  const stopPttTalk = useCallback(() => {
    if (!pttMode || !pttTalking) return
    setPttTalking(false)
    setAudioMuted(true)
    clientRef.current?.setAudioMuted(true)
    playPttBeep(false)
  }, [pttMode, pttTalking])

  // 快捷键：M 静音、空格键按住说话（对讲机模式）
  useEffect(() => {
    if (phase !== 'in-call') return
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.code === 'Space' && pttMode && !e.repeat) {
        e.preventDefault()
        startPttTalk()
      } else if ((e.key === 'm' || e.key === 'M') && !pttMode) {
        e.preventDefault()
        setAudioMuted((prev) => {
          const next = !prev
          clientRef.current?.setAudioMuted(next)
          return next
        })
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && pttMode) {
        e.preventDefault()
        stopPttTalk()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [phase, pttMode, startPttTalk, stopPttTalk])

  // 房间扫码二维码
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

  // 枚举本机麦克风与摄像头设备
  const refreshDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const list = await navigator.mediaDevices.enumerateDevices()
      setAudioDevices(
        list
          .filter((d) => d.kind === 'audioinput')
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `麦克风 #${i + 1}` })),
      )
      setVideoDevices(
        list
          .filter((d) => d.kind === 'videoinput')
          .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `摄像头 #${i + 1}` })),
      )
    } catch {
      // 忽略
    }
  }

  const handleSaveName = () => {
    const clean = nameDraft.trim().slice(0, 18)
    if (clean) {
      try {
        localStorage.setItem(NAME_STORAGE_KEY, clean)
      } catch {
        // 忽略
      }
      clientRef.current?.rename(clean)
    }
    setEditingName(false)
  }

  const handleSwitchRoom = (code: string | null) => {
    const clean = code ? code.replace(/\D/g, '').slice(0, 6) : null
    if (code && (!clean || clean.length !== 6)) {
      toast.error('请输入 6 位数字房间码')
      return
    }
    clientRef.current?.joinRoom(clean)
    setRoomInput('')
    toast.success(clean ? `已切换到私密房间 #${clean}` : '已返回同局域网公共大厅')
  }

  /** 截取当前远端视频画面保存为 PNG */
  const handleSnapshotRemote = () => {
    const video = remoteVideoRef.current
    if (!video || !video.videoWidth) {
      toast.error('当前暂无可截取的视频画面')
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0)
    canvas.toBlob((blob) => {
      if (blob) {
        downloadBlob(blob, timestampName('lan-call-snapshot', 'png'))
        toast.success('已保存当前通话画面截图')
      }
    }, 'image/png')
  }

  const remoteHasVideo = Boolean(
    remoteStream &&
      remoteStream.getVideoTracks().some((t) => t.readyState === 'live') &&
      !remoteMediaState.videoOff,
  )
  const localHasVideo = Boolean(
    localStream && localStream.getVideoTracks().some((t) => t.readyState === 'live') && !videoOff,
  )
  const showVideoStage = phase === 'in-call' && (remoteHasVideo || localHasVideo || screenSharing || callMode === 'video')

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-12">
      {/* 隐藏的远端音频播放节点（确保纯语音通话也有声音输出） */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* 非 HTTPS 安全上下文提示 */}
      {!isSecureEnv && (
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <div className="leading-relaxed">
            当前页面处于非加密 HTTP 地址，浏览器会限制访问麦克风和摄像头。请改用{' '}
            <strong>HTTPS 地址（如 https://lb.fiume.cn:3000）</strong> 或本机 <code>localhost</code> 打开以启用语音/视频对讲。
          </div>
        </div>
      )}

      {/* ==================== 顶部房间与设备控制栏 ==================== */}
      <section className="glass flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'size-2.5 rounded-full',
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
            点对点加密 · 零外网流量
          </span>

          {self &&
            (editingName ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSaveName()
                }}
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
                className="bg-foreground/[0.05] hover:bg-foreground/[0.1] inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs"
                title="点击修改我的设备名称"
              >
                <span className="size-2 rounded-full" style={{ background: self.color }} />
                <span className="font-medium">{self.name}</span>
                <Edit3 className="text-muted-foreground size-3" />
              </button>
            ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void refreshDevices()
              setDeviceModalOpen(true)
            }}
            className="h-8 gap-1.5 text-xs"
          >
            <Settings2 className="size-3.5" />
            麦/镜头设置
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setRoomModalOpen(true)}
            className="h-8 gap-1.5 text-xs"
          >
            {pairCode ? <QrCode className="size-3.5 text-primary" /> : <KeyRound className="size-3.5" />}
            {pairCode ? `房间 #${pairCode}` : '私密房间 / 扫码'}
          </Button>
        </div>
      </section>

      {/* ==================== 状态 A：来电提醒卡片 ==================== */}
      <AnimatePresence>
        {phase === 'incoming' && incoming && (
          <motion.section
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.98 }}
            className="glass border-primary/50 from-primary/10 flex flex-col items-center justify-between gap-4 rounded-3xl border bg-gradient-to-r to-cyan-500/10 p-6 shadow-xl sm:flex-row"
          >
            <div className="flex items-center gap-4">
              <div className="relative">
                <span
                  className="flex size-16 items-center justify-center rounded-2xl text-2xl font-bold text-white shadow-lg"
                  style={{ background: incoming.from.color }}
                >
                  {incoming.from.name.slice(0, 1)}
                </span>
                <span className="bg-emerald-500 absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full text-white shadow">
                  <PhoneIncoming className="size-3.5 animate-bounce" />
                </span>
              </div>
              <div>
                <div className="text-lg font-bold">{incoming.from.name}</div>
                <div className="text-muted-foreground mt-0.5 text-xs">
                  向你发起{incoming.mode === 'video' ? '高清视频通话' : '局域网语音对讲'} · {incoming.from.osLabel}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="danger" onClick={() => clientRef.current?.rejectIncomingCall()}>
                <PhoneOff />
                拒接
              </Button>
              <Button
                variant="secondary"
                onClick={() => void clientRef.current?.acceptIncomingCall('audio')}
              >
                <Phone />
                语音接听
              </Button>
              {incoming.mode === 'video' && (
                <Button
                  variant="primary"
                  onClick={() => void clientRef.current?.acceptIncomingCall('video')}
                >
                  <Video />
                  视频接听
                </Button>
              )}
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* ==================== 状态 B：去电等待 / 握手中 ==================== */}
      {(phase === 'outgoing' || phase === 'connecting') && remotePeer && (
        <section className="glass flex flex-col items-center justify-center gap-5 rounded-3xl border py-14 text-center">
          <div className="relative">
            <span
              className="absolute inset-0 animate-ping rounded-full opacity-25"
              style={{ background: remotePeer.color }}
            />
            <span
              className="relative flex size-24 items-center justify-center rounded-full text-3xl font-bold text-white shadow-xl"
              style={{ background: remotePeer.color }}
            >
              {remotePeer.name.slice(0, 1)}
            </span>
          </div>
          <div className="space-y-1">
            <h2 className="text-xl font-bold">{remotePeer.name}</h2>
            <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-sm">
              <Loader2 className="size-4 animate-spin text-primary" />
              {phase === 'outgoing'
                ? `正在呼叫对方（${callMode === 'video' ? '视频通话' : '语音对讲'}）…`
                : '对方已接听，正在建立局域网加密点对点链路…'}
            </p>
          </div>
          <Button variant="danger" size="lg" onClick={() => clientRef.current?.hangup(true, 'timeout')}>
            <PhoneOff />
            取消呼叫
          </Button>
        </section>
      )}

      {/* ==================== 状态 C：通话中沉浸主舞台 ==================== */}
      {phase === 'in-call' && remotePeer && (
        <section className="space-y-4">
          <div className="relative overflow-hidden rounded-3xl border border-slate-800/80 bg-slate-950 text-white shadow-2xl">
            {/* 顶部悬浮信息与链路遥测 */}
            <div className="absolute inset-x-0 top-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-black/75 to-transparent px-4 py-3 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="size-2.5 animate-pulse rounded-full bg-emerald-400" />
                <span className="font-bold">{remotePeer.name}</span>
                <span className="rounded-full bg-white/15 px-2 py-0.5 font-mono text-[11px] tabular-nums">
                  {formatCallDuration(callSeconds)}
                </span>
                {remoteMediaState.audioMuted && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/30 px-2 py-0.5 text-[11px] text-rose-200">
                    <MicOff className="size-3" />
                    对方已静音
                  </span>
                )}
                {remoteMediaState.screenSharing && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/30 px-2 py-0.5 text-[11px] text-cyan-200">
                    <MonitorUp className="size-3" />
                    对方共享屏幕中
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-white/80">
                {metrics && (
                  <>
                    {metrics.rttMs !== null && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5">
                        <Activity className="size-3 text-emerald-400" />
                        {metrics.rttMs}ms
                      </span>
                    )}
                    {metrics.videoWidth > 0 && (
                      <span className="rounded-full bg-white/10 px-2 py-0.5">
                        {metrics.videoWidth}×{metrics.videoHeight} {metrics.fps}fps
                      </span>
                    )}
                    <span className="rounded-full bg-white/10 px-2 py-0.5">
                      {metrics.videoBitrateKbps > 0
                        ? `${metrics.videoBitrateKbps + metrics.audioBitrateKbps} kbps`
                        : `${metrics.audioBitrateKbps} kbps`}
                    </span>
                  </>
                )}
                {remoteHasVideo && (
                  <button
                    type="button"
                    onClick={handleSnapshotRemote}
                    className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[11px] hover:bg-white/25"
                    title="保存当前远端画面截图"
                  >
                    <Camera className="size-3" />
                    截图
                  </button>
                )}
              </div>
            </div>

            {/* 视频态 vs 语音声波态 */}
            {showVideoStage ? (
              <div className="relative flex aspect-[16/10] min-h-[340px] max-h-[68dvh] w-full items-center justify-center bg-slate-950">
                {remoteHasVideo ? (
                  <video
                    ref={remoteVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-3 text-center">
                    <span
                      className="flex size-24 items-center justify-center rounded-full text-3xl font-bold text-white shadow-xl"
                      style={{ background: remotePeer.color }}
                    >
                      {remotePeer.name.slice(0, 1)}
                    </span>
                    <span className="text-sm text-white/75">对方暂未开启摄像头</span>
                  </div>
                )}

                {/* 本端画中画小窗 */}
                {localHasVideo && (
                  <button
                    type="button"
                    onClick={() => setPipLarge((v) => !v)}
                    title="点击切换画中画大小"
                    className={cn(
                      'absolute right-4 bottom-4 z-20 overflow-hidden rounded-2xl border-2 border-white/30 bg-black shadow-2xl transition-all',
                      pipLarge ? 'w-56 sm:w-72' : 'w-32 sm:w-44',
                    )}
                  >
                    <video
                      ref={localVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="aspect-video w-full -scale-x-100 object-cover"
                    />
                  </button>
                )}
              </div>
            ) : (
              /* 纯语音对讲脉冲声波舞台 */
              <div className="relative flex min-h-[340px] flex-col items-center justify-center gap-6 px-6 py-16">
                <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(99,102,241,0.22),transparent_65%)]" />

                <div className="relative flex items-center justify-center">
                  {/* 动态声波呼吸外环 */}
                  <div
                    className="pointer-events-none absolute size-36 rounded-full transition-transform duration-100"
                    style={{
                      background: remotePeer.color,
                      opacity: Math.max(0.12, remoteLevel / 220),
                      transform: `scale(${1 + remoteLevel / 130})`,
                    }}
                  />
                  <span
                    className="relative flex size-28 items-center justify-center rounded-full text-4xl font-extrabold text-white shadow-2xl"
                    style={{ background: remotePeer.color }}
                  >
                    {remotePeer.name.slice(0, 1)}
                  </span>
                </div>

                {/* 双方实时音频电平条 */}
                <div className="relative z-10 grid w-full max-w-md grid-cols-2 gap-4 text-xs">
                  <div className="space-y-1.5 rounded-xl bg-white/[0.06] p-3">
                    <div className="flex justify-between text-white/80">
                      <span>我方麦克风</span>
                      <span className="font-mono">{audioMuted ? '静音' : `${localLevel}%`}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                      <div
                        className="h-full rounded-full bg-cyan-400 transition-all duration-75"
                        style={{ width: `${audioMuted ? 0 : localLevel}%` }}
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5 rounded-xl bg-white/[0.06] p-3">
                    <div className="flex justify-between text-white/80">
                      <span>对方声音</span>
                      <span className="font-mono">{speakerMuted ? '已静音' : `${remoteLevel}%`}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                      <div
                        className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                        style={{ width: `${speakerMuted ? 0 : remoteLevel}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 对讲机按住说话 (PTT) 专属大按键 */}
          {pttMode && (
            <div className="flex justify-center">
              <button
                type="button"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  startPttTalk()
                }}
                onPointerUp={stopPttTalk}
                onPointerCancel={stopPttTalk}
                className={cn(
                  'flex h-16 w-full max-w-md select-none items-center justify-center gap-3 rounded-2xl border-2 text-base font-bold transition-all',
                  pttTalking
                    ? 'scale-[0.98] border-emerald-400 bg-emerald-500 text-white shadow-[0_0_28px_rgba(16,185,129,0.5)]'
                    : 'glass border-primary/50 text-foreground hover:border-primary',
                )}
              >
                <Radio className={cn('size-5', pttTalking && 'animate-pulse')} />
                {pttTalking ? '正在发射语音…（松开结束发言）' : '按住说话（或长按键盘空格键）'}
              </button>
            </div>
          )}

          {/* 通话底部统一控制条 */}
          <div className="glass flex flex-wrap items-center justify-center gap-2.5 rounded-2xl border p-3.5">
            {!pttMode && (
              <Button
                variant={audioMuted ? 'danger' : 'secondary'}
                onClick={() => {
                  const next = !audioMuted
                  setAudioMuted(next)
                  clientRef.current?.setAudioMuted(next)
                }}
                className="h-11 px-4"
                title="快捷键 M"
              >
                {audioMuted ? <MicOff /> : <Mic />}
                {audioMuted ? '已静音' : '麦克风'}
              </Button>
            )}

            <Button
              variant={pttMode ? 'primary' : 'outline'}
              onClick={togglePttMode}
              className="h-11 px-4"
              title="切换对讲机按住说话模式"
            >
              <Radio />
              {pttMode ? '退出对讲机' : '对讲机模式'}
            </Button>

            <Button
              variant={videoOff ? 'secondary' : 'outline'}
              onClick={async () => {
                const nextEnabled = videoOff
                const ok = await clientRef.current?.setVideoEnabled(nextEnabled)
                if (ok) setVideoOff(!nextEnabled)
              }}
              className="h-11 px-4"
            >
              {videoOff ? <VideoOff /> : <Video />}
              {videoOff ? '开启视频' : '关闭镜头'}
            </Button>

            {!videoOff && (
              <Button
                variant="outline"
                onClick={() => void clientRef.current?.switchCamera()}
                className="h-11 px-3.5"
                title="切换前后摄像头"
              >
                <SwitchCamera />
                翻转
              </Button>
            )}

            <Button
              variant={screenSharing ? 'primary' : 'outline'}
              onClick={async () => {
                const active = await clientRef.current?.toggleScreenShare()
                setScreenSharing(Boolean(active))
              }}
              className="h-11 px-4"
            >
              <MonitorUp />
              {screenSharing ? '停止共享屏幕' : '共享屏幕'}
            </Button>

            <Button
              variant={speakerMuted ? 'danger' : 'ghost'}
              onClick={() => setSpeakerMuted((v) => !v)}
              className="h-11 px-3.5"
              title="扬声器静音"
            >
              {speakerMuted ? <VolumeX /> : <Volume2 />}
            </Button>

            <Button
              variant="danger"
              onClick={() => clientRef.current?.hangup(true)}
              className="h-11 bg-rose-600 px-6 text-white hover:bg-rose-700"
            >
              <PhoneOff />
              挂断
            </Button>
          </div>
        </section>
      )}

      {/* ==================== 状态 D：空闲待机 · 在线设备列表 ==================== */}
      {phase === 'idle' && (
        <section className="space-y-4">
          {connState === 'disconnected' && (
            <div className="glass flex items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-600 dark:text-rose-400">
              <span className="flex items-center gap-2">
                <WifiOff className="size-4" />
                尚未连接到轻匣局域网信令服务，正在自动重连…
              </span>
              <Button variant="outline" size="sm" onClick={() => clientRef.current?.connect()} className="h-7 text-xs">
                <RefreshCw className="size-3.5" />
                重连
              </Button>
            </div>
          )}

          {peers.length === 0 ? (
            <div className="glass flex flex-col items-center justify-center gap-4 rounded-3xl border px-6 py-16 text-center">
              <div className="from-primary/20 flex size-16 items-center justify-center rounded-2xl bg-gradient-to-br to-cyan-500/20 text-primary">
                <PhoneCall className="size-8" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-lg font-bold">等待另一台设备加入「{roomLabel}」</h2>
                <p className="text-muted-foreground max-w-md text-xs leading-relaxed">
                  在同局域网的手机、平板或另一台电脑上打开本页面即可自动发现并一键语音/视频对讲；
                  若设备在不同子网，点下方按钮生成 6 位私密房间二维码扫码直连。
                </p>
              </div>
              <Button variant="primary" onClick={() => setRoomModalOpen(true)}>
                <QrCode />
                打开房间码 / 扫码邀请另一台设备
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {peers.map((peer) => {
                const busy = Boolean(peer.casting)
                return (
                  <div
                    key={peer.id}
                    className="glass flex flex-col justify-between gap-4 rounded-2xl border p-5 transition-all hover:shadow-md"
                  >
                    <div className="flex items-center gap-3.5">
                      <span
                        className="flex size-12 shrink-0 items-center justify-center rounded-2xl text-lg font-bold text-white shadow-sm"
                        style={{ background: peer.color }}
                      >
                        {peer.name.slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-bold">{peer.name}</span>
                          {busy ? (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                              通话中
                            </span>
                          ) : (
                            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                              在线空闲
                            </span>
                          )}
                        </div>
                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                          <DeviceIcon type={peer.deviceType} className="size-3.5 shrink-0" />
                          <span className="truncate">
                            {peer.osLabel} · {peer.browserLabel}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        variant="secondary"
                        disabled={busy || connState !== 'connected'}
                        onClick={() => void clientRef.current?.startCall(peer.id, 'audio')}
                        className="h-10 text-xs"
                      >
                        <Phone className="size-4 text-emerald-600 dark:text-emerald-400" />
                        语音对讲
                      </Button>
                      <Button
                        variant="primary"
                        disabled={busy || connState !== 'connected'}
                        onClick={() => void clientRef.current?.startCall(peer.id, 'video')}
                        className="h-10 text-xs"
                      >
                        <Video className="size-4" />
                        视频通话
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {/* ==================== 6 位私密房间码 & 二维码弹窗 ==================== */}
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
                  <h3 className="text-base font-bold">私密对讲房间与扫码邀请</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setRoomModalOpen(false)}
                  className="text-muted-foreground hover:text-foreground rounded-lg p-1"
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="bg-foreground/[0.03] flex flex-col items-center gap-2.5 rounded-2xl border p-4 text-center">
                {qrDataUrl && (
                  <img src={qrDataUrl} alt="扫码加入通话房间" className="size-44 rounded-xl border bg-white p-1.5" />
                )}
                <div className="text-xs font-semibold">当前房间：{roomLabel}</div>
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      await navigator.clipboard.writeText(inviteUrl)
                      toast.success('已复制邀请链接')
                    }}
                    className="h-8 text-xs"
                  >
                    <Copy className="size-3.5" />
                    复制链接
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => handleSwitchRoom(randomSixDigitRoom())}
                    className="h-8 text-xs"
                  >
                    随机生成 6 位私密房间
                  </Button>
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSwitchRoom(roomInput)
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="输入 6 位房间码"
                  className="border-border bg-card-solid h-10 flex-1 rounded-xl border px-3 text-center font-mono text-base tracking-[0.3em] outline-none focus:border-primary"
                />
                <Button type="submit" variant="secondary" disabled={roomInput.length !== 6}>
                  加入
                </Button>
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
                  返回同局域网公共大厅
                </Button>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ==================== 麦克风 / 摄像头设备选择弹窗 ==================== */}
      <AnimatePresence>
        {deviceModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setDeviceModalOpen(false)}
              className="fixed inset-0 bg-black/50 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 12 }}
              className="glass bg-card-solid/95 relative z-10 w-full max-w-md space-y-4 rounded-2xl border p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b pb-3">
                <span className="flex items-center gap-2 text-base font-bold">
                  <Settings2 className="text-primary size-4" />
                  音视频输入设备
                </span>
                <button
                  type="button"
                  onClick={() => setDeviceModalOpen(false)}
                  className="text-muted-foreground hover:text-foreground rounded-lg p-1"
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="space-y-1.5">
                  <label className="text-muted-foreground font-medium">麦克风</label>
                  <select
                    value={selectedAudioId}
                    onChange={(e) => {
                      setSelectedAudioId(e.target.value)
                      clientRef.current?.setPreferredDevices(e.target.value, selectedVideoId)
                    }}
                    className="border-border bg-card-solid h-10 w-full rounded-xl border px-3 text-xs outline-none"
                  >
                    <option value="">系统默认麦克风</option>
                    {audioDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-muted-foreground font-medium">摄像头</label>
                  <select
                    value={selectedVideoId}
                    onChange={(e) => {
                      setSelectedVideoId(e.target.value)
                      clientRef.current?.setPreferredDevices(selectedAudioId, e.target.value)
                    }}
                    className="border-border bg-card-solid h-10 w-full rounded-xl border px-3 text-xs outline-none"
                  >
                    <option value="">系统默认摄像头</option>
                    {videoDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="text-muted-foreground text-[11px]">
                  若设备列表仅显示默认项，在首次授权麦克风/摄像头权限后浏览器会显示完整硬件名称。
                </p>
              </div>

              <div className="flex justify-end">
                <Button variant="primary" size="sm" onClick={() => setDeviceModalOpen(false)}>
                  确定
                </Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
