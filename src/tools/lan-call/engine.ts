/**
 * 局域网语音 / 视频对讲核心 WebRTC 引擎
 * - 复用独立后端 /ws/lan?channel=call 实现同局域网自动发现与 6 位房间码直连
 * - 支持双向高清语音与视频点对点通话、内置 pendingIce 队列消除 ICE 候选到达竞态
 * - 支持通话中静音、开关摄像头、切换前后镜头/设备、以及一键切换屏幕共享给对方
 * - 内置每 1.5s WebRTC getStats() 链路遥测（RTT、音视频码率、分辨率、帧率、丢包率）
 */

import { uid } from '@/lib/utils'
import { detectLocalDevice } from '../lan-transfer/types'
import type {
  CallMediaMode,
  CallMetrics,
  CallPeer,
  CallPhase,
  ConnectionState,
  IncomingCallRequest,
} from './types'

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.miwifi.com:3478' },
    { urls: 'stun:stun.qq.com:3478' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 2,
}

const CALL_RING_TIMEOUT_MS = 45_000

export interface CallClientCallbacks {
  onConnectionChange: (state: ConnectionState) => void
  onWelcome: (payload: {
    self: CallPeer
    peers: CallPeer[]
    roomLabel: string
    pairCode: string | null
  }) => void
  onSelfUpdated: (self: CallPeer) => void
  onPeerJoined: (peer: CallPeer) => void
  onPeerLeft: (peerId: string) => void
  onPeerUpdated: (peer: CallPeer) => void
  onPhaseChange: (payload: {
    phase: CallPhase
    mode: CallMediaMode
    remotePeer: CallPeer | null
    incoming: IncomingCallRequest | null
  }) => void
  onLocalStreamChange: (stream: MediaStream | null) => void
  onRemoteStreamChange: (stream: MediaStream | null) => void
  onRemoteMediaStateChange: (state: { audioMuted: boolean; videoOff: boolean; screenSharing: boolean }) => void
  onMetricsUpdate: (metrics: CallMetrics | null) => void
  onToast: (type: 'info' | 'success' | 'error', message: string) => void
}

export class LanCallClient {
  private ws: WebSocket | null = null
  private callbacks: CallClientCallbacks
  private disposed = false
  private reconnectTimer: number | null = null
  private reconnectAttempt = 0
  private customName = ''
  private desiredRoom: string | null = null

  private selfInfo: CallPeer | null = null
  private peers = new Map<string, CallPeer>()

  // 当前通话状态
  private phase: CallPhase = 'idle'
  private callId: string | null = null
  private callMode: CallMediaMode = 'audio'
  private remotePeer: CallPeer | null = null
  private incomingReq: IncomingCallRequest | null = null
  private ringTimer: number | null = null

  // 媒体流与 WebRTC 连接
  private pc: RTCPeerConnection | null = null
  private localStream: MediaStream | null = null
  private screenStream: MediaStream | null = null
  private remoteStream: MediaStream | null = null
  private pendingIce: RTCIceCandidateInit[] = []
  private remoteDescReady = false
  private statsTimer: number | null = null
  private prevAudioBytes = 0
  private prevVideoBytes = 0
  private prevStatsTs = 0

  // 本端控制状态
  private audioMuted = false
  private videoOff = false
  private facingMode: 'user' | 'environment' = 'user'
  private preferredAudioId = ''
  private preferredVideoId = ''

  constructor(
    callbacks: CallClientCallbacks,
    options?: { customName?: string; initialRoom?: string | null },
  ) {
    this.callbacks = callbacks
    this.customName = options?.customName ?? ''
    this.desiredRoom = options?.initialRoom ?? null
  }

  public connect() {
    if (this.disposed) return
    this.cleanupWs()
    this.callbacks.onConnectionChange('connecting')

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const params = new URLSearchParams({ channel: 'call' })
    if (this.desiredRoom && this.desiredRoom.length === 6) {
      params.set('room', this.desiredRoom)
    }
    const url = `${proto}//${window.location.host}/ws/lan?${params.toString()}`

    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch {
      this.callbacks.onConnectionChange('disconnected')
      this.scheduleReconnect()
      return
    }

    this.ws = ws

    ws.onopen = () => {
      if (this.ws !== ws) return
      this.reconnectAttempt = 0
      this.callbacks.onConnectionChange('connected')
      const dev = detectLocalDevice()
      this.sendWs({
        type: 'hello',
        ...dev,
        customName: this.customName || undefined,
      })
      if (this.phase !== 'idle') {
        this.sendWs({ type: 'set-status', casting: true, castTitle: '通话中' })
      }
    }

    ws.onmessage = (evt) => {
      if (this.ws !== ws || typeof evt.data !== 'string') return
      try {
        const msg = JSON.parse(evt.data) as Record<string, unknown>
        void this.handleWsMessage(msg)
      } catch {
        // 忽略非法 JSON
      }
    }

    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      this.callbacks.onConnectionChange('disconnected')
      if (!this.disposed) this.scheduleReconnect()
    }

    ws.onerror = () => {
      // 交由 onclose 统一重连
    }
  }

  public rename(name: string) {
    const clean = name.trim().slice(0, 18)
    if (!clean) return
    this.customName = clean
    this.sendWs({ type: 'rename', name: clean })
  }

  public joinRoom(roomCode: string | null) {
    const clean = roomCode ? roomCode.replace(/\D/g, '').slice(0, 6) : null
    if (this.phase !== 'idle') {
      this.hangup(true)
    }
    this.desiredRoom = clean && clean.length === 6 ? clean : null
    if (!this.sendWs({ type: 'join-room', room: this.desiredRoom || '' })) {
      this.connect()
    }
  }

  public setPreferredDevices(audioId: string, videoId: string) {
    this.preferredAudioId = audioId
    this.preferredVideoId = videoId
  }

  /** 主动发起语音或视频呼叫 */
  public async startCall(targetPeerId: string, mode: CallMediaMode) {
    if (this.phase !== 'idle') {
      this.callbacks.onToast('info', '当前正在通话或呼叫中')
      return
    }
    const target = this.peers.get(targetPeerId)
    if (!target) {
      this.callbacks.onToast('error', '目标设备已离线')
      return
    }

    const stream = await this.acquireLocalMedia(mode)
    if (!stream) return

    this.callId = uid()
    this.callMode = mode
    this.remotePeer = target
    this.audioMuted = false
    this.videoOff = mode === 'audio'
    this.setPhase('outgoing')
    this.sendWs({ type: 'set-status', casting: true, castTitle: mode === 'video' ? '视频通话中' : '语音通话中' })

    this.sendSignal(target.id, {
      action: 'call-invite',
      callId: this.callId,
      mode,
    })

    this.startRingTimeout(() => {
      this.callbacks.onToast('info', `${target.name} 暂时无人接听`)
      this.hangup(true, 'timeout')
    })
  }

  /** 接听来电（可选择语音或视频接听） */
  public async acceptIncomingCall(answerMode?: CallMediaMode) {
    if (this.phase !== 'incoming' || !this.incomingReq) return
    const req = this.incomingReq
    const chosenMode = answerMode ?? req.mode

    const stream = await this.acquireLocalMedia(chosenMode)
    if (!stream) return

    this.clearRingTimeout()
    this.callId = req.callId
    this.callMode = chosenMode
    this.remotePeer = req.from
    this.incomingReq = null
    this.audioMuted = false
    this.videoOff = chosenMode === 'audio'
    this.setPhase('connecting')
    this.sendWs({ type: 'set-status', casting: true, castTitle: chosenMode === 'video' ? '视频通话中' : '语音通话中' })

    this.setupPeerConnection(req.from.id, stream)
    this.sendSignal(req.from.id, {
      action: 'call-accept',
      callId: req.callId,
      mode: chosenMode,
    })
  }

  /** 拒接来电 */
  public rejectIncomingCall() {
    if (this.phase !== 'incoming' || !this.incomingReq) return
    const req = this.incomingReq
    this.sendSignal(req.from.id, {
      action: 'call-reject',
      callId: req.callId,
      reason: 'rejected',
    })
    this.resetCallState()
  }

  /** 主动挂断或取消呼叫 */
  public hangup(notifyRemote = true, reason = 'hangup') {
    if (notifyRemote && this.remotePeer && this.callId) {
      this.sendSignal(this.remotePeer.id, {
        action: 'call-hangup',
        callId: this.callId,
        reason,
      })
    }
    this.resetCallState()
  }

  /** 设置麦克风静音/取消静音 */
  public setAudioMuted(muted: boolean) {
    this.audioMuted = muted
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !muted
      }
    }
    this.broadcastMediaState()
  }

  /** 开关摄像头（语音通话中开启会动态采集摄像头并重新协商，视频通话中直接切换轨道开关） */
  public async setVideoEnabled(enabled: boolean): Promise<boolean> {
    if (!this.localStream || !this.pc || !this.remotePeer) return false

    const existingVideo = this.localStream.getVideoTracks()[0]
    if (existingVideo) {
      existingVideo.enabled = enabled
      this.videoOff = !enabled
      this.broadcastMediaState()
      return true
    }

    if (!enabled) {
      this.videoOff = true
      this.broadcastMediaState()
      return true
    }

    // 语音通话中途动态升级为视频通话
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: this.buildVideoConstraints(),
        audio: false,
      })
      const camTrack = camStream.getVideoTracks()[0]
      if (!camTrack) return false
      this.localStream.addTrack(camTrack)
      this.pc.addTrack(camTrack, this.localStream)
      this.callMode = 'video'
      this.videoOff = false
      this.callbacks.onLocalStreamChange(new MediaStream(this.localStream.getTracks()))
      this.callbacks.onPhaseChange({
        phase: this.phase,
        mode: this.callMode,
        remotePeer: this.remotePeer,
        incoming: this.incomingReq,
      })
      this.broadcastMediaState()
      await this.renegotiateOffer()
      return true
    } catch (err) {
      this.callbacks.onToast('error', this.formatMediaError(err))
      return false
    }
  }

  /** 切换前后摄像头（移动端或双摄电脑） */
  public async switchCamera(): Promise<boolean> {
    if (!this.localStream || !this.pc) return false
    const nextFacing = this.facingMode === 'user' ? 'environment' : 'user'
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      const nextTrack = nextStream.getVideoTracks()[0]
      if (!nextTrack) return false

      const oldTrack = this.localStream.getVideoTracks()[0]
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video')
      if (sender) {
        await sender.replaceTrack(nextTrack)
      } else {
        this.pc.addTrack(nextTrack, this.localStream)
        await this.renegotiateOffer()
      }
      if (oldTrack) {
        oldTrack.stop()
        this.localStream.removeTrack(oldTrack)
      }
      this.localStream.addTrack(nextTrack)
      this.facingMode = nextFacing
      this.videoOff = false
      this.callbacks.onLocalStreamChange(new MediaStream(this.localStream.getTracks()))
      this.broadcastMediaState()
      return true
    } catch (err) {
      this.callbacks.onToast('error', `切换摄像头失败：${this.formatMediaError(err)}`)
      return false
    }
  }

  /** 通话中一键开启或停止屏幕共享（自动替换视频轨道，停止后切回摄像头） */
  public async toggleScreenShare(): Promise<boolean> {
    if (!this.pc || !this.remotePeer) return false

    if (this.screenStream) {
      this.stopScreenShare(true)
      return false
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      this.callbacks.onToast('error', '当前浏览器不支持屏幕共享')
      return false
    }

    try {
      const disp = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 } },
        audio: false,
      })
      const screenTrack = disp.getVideoTracks()[0]
      if (!screenTrack) return false

      this.screenStream = disp
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video')
      if (sender) {
        await sender.replaceTrack(screenTrack)
      } else if (this.localStream) {
        this.pc.addTrack(screenTrack, disp)
        this.callMode = 'video'
        await this.renegotiateOffer()
      }

      screenTrack.onended = () => {
        this.stopScreenShare(true)
      }
      this.broadcastMediaState()
      this.callbacks.onToast('success', '已开始共享屏幕画面给对方')
      return true
    } catch {
      return false
    }
  }

  private stopScreenShare(restoreCamera: boolean) {
    if (!this.screenStream) return
    for (const t of this.screenStream.getTracks()) t.stop()
    this.screenStream = null

    if (restoreCamera && this.pc && this.localStream) {
      const camTrack = this.localStream.getVideoTracks()[0] || null
      const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video')
      if (sender) {
        void sender.replaceTrack(camTrack)
      }
    }
    this.broadcastMediaState()
  }

  public dispose() {
    this.disposed = true
    this.hangup(true)
    this.cleanupWs()
  }

  // ============================================================================
  // 内部媒体采集与 WebRTC 信令处理
  // ============================================================================

  private buildVideoConstraints(): MediaTrackConstraints {
    return {
      ...(this.preferredVideoId ? { deviceId: { exact: this.preferredVideoId } } : { facingMode: this.facingMode }),
      width: { ideal: 1280, max: 1920 },
      height: { ideal: 720, max: 1080 },
      frameRate: { ideal: 30, max: 30 },
    }
  }

  private async acquireLocalMedia(mode: CallMediaMode): Promise<MediaStream | null> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onToast(
        'error',
        '当前环境不支持麦克风/摄像头采集（非 localhost 必须通过 HTTPS 加密访问才能使用通话功能）',
      )
      return null
    }

    const audioConstraints: MediaTrackConstraints = {
      ...(this.preferredAudioId ? { deviceId: { exact: this.preferredAudioId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: mode === 'video' ? this.buildVideoConstraints() : false,
      })
      this.localStream = stream
      this.callbacks.onLocalStreamChange(stream)
      return stream
    } catch (err) {
      this.callbacks.onToast('error', this.formatMediaError(err))
      return null
    }
  }

  private formatMediaError(err: unknown): string {
    if (err instanceof DOMException) {
      if (err.name === 'NotAllowedError') return '麦克风或摄像头权限被拒绝，请在浏览器地址栏左侧允许权限'
      if (err.name === 'NotFoundError') return '未检测到可用的麦克风或摄像头设备'
      if (err.name === 'NotReadableError') return '麦克风或摄像头正被其他软件占用'
      if (err.name === 'OverconstrainedError') return '所选设备不支持当前分辨率参数，请切回默认设备'
    }
    return err instanceof Error ? err.message : '无法打开音视频采集设备'
  }

  private setupPeerConnection(remotePeerId: string, stream: MediaStream) {
    this.cleanupPeerConnection()
    const pc = new RTCPeerConnection(RTC_CONFIG)
    this.pc = pc
    this.pendingIce = []
    this.remoteDescReady = false
    this.remoteStream = new MediaStream()

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream)
    }

    pc.onicecandidate = (evt) => {
      if (evt.candidate && this.callId) {
        this.sendSignal(remotePeerId, {
          action: 'ice',
          callId: this.callId,
          candidate: evt.candidate.toJSON(),
        })
      }
    }

    pc.ontrack = (evt) => {
      if (!this.remoteStream) this.remoteStream = new MediaStream()
      if (!this.remoteStream.getTracks().some((t) => t.id === evt.track.id)) {
        this.remoteStream.addTrack(evt.track)
      }
      // 创建新引用确保 React 触发 <video>/<audio> 重新绑定
      this.callbacks.onRemoteStreamChange(new MediaStream(this.remoteStream.getTracks()))
    }

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return
      if (pc.connectionState === 'connected') {
        this.setPhase('in-call')
        this.startStatsPolling()
        this.broadcastMediaState()
      } else if (pc.connectionState === 'failed') {
        this.callbacks.onToast('error', '点对点媒体连接中断，请检查两台设备的局域网防火墙设置')
        this.hangup(true, 'failed')
      } else if (pc.connectionState === 'disconnected') {
        this.callbacks.onToast('info', '网络波动，正在尝试恢复连接…')
      }
    }

    return pc
  }

  private async renegotiateOffer() {
    if (!this.pc || !this.remotePeer || !this.callId) return
    const offer = await this.pc.createOffer()
    await this.pc.setLocalDescription(offer)
    this.sendSignal(this.remotePeer.id, {
      action: 'offer',
      callId: this.callId,
      sdp: offer,
    })
  }

  private async flushPendingIce() {
    if (!this.pc || !this.remoteDescReady) return
    while (this.pendingIce.length > 0) {
      const cand = this.pendingIce.shift()!
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(cand))
      } catch {
        // 忽略个别失效候选
      }
    }
  }

  private broadcastMediaState() {
    if (!this.remotePeer || !this.callId) return
    this.sendSignal(this.remotePeer.id, {
      action: 'media-state',
      callId: this.callId,
      audioMuted: this.audioMuted,
      videoOff: this.videoOff && !this.screenStream,
      screenSharing: Boolean(this.screenStream),
    })
  }

  private async handleWsMessage(msg: Record<string, unknown>) {
    const type = String(msg.type || '')

    if (type === 'welcome') {
      const selfInfo = msg.self as CallPeer
      const list = (msg.peers as CallPeer[]) || []
      this.selfInfo = selfInfo
      this.peers.clear()
      for (const p of list) this.peers.set(p.id, p)
      this.callbacks.onWelcome({
        self: selfInfo,
        peers: list,
        roomLabel: String(msg.roomLabel || '同局域网公共大厅'),
        pairCode: (msg.pairCode as string | null) || null,
      })
      return
    }

    if (type === 'self-updated' && msg.self) {
      this.selfInfo = msg.self as CallPeer
      this.callbacks.onSelfUpdated(this.selfInfo)
      return
    }

    if (type === 'peer-joined' && msg.peer) {
      const p = msg.peer as CallPeer
      this.peers.set(p.id, p)
      this.callbacks.onPeerJoined(p)
      return
    }

    if (type === 'peer-updated' && msg.peer) {
      const p = msg.peer as CallPeer
      this.peers.set(p.id, p)
      if (this.remotePeer?.id === p.id) this.remotePeer = p
      this.callbacks.onPeerUpdated(p)
      return
    }

    if (type === 'peer-left' && typeof msg.peerId === 'string') {
      const leftId = msg.peerId
      const leftPeer = this.peers.get(leftId)
      this.peers.delete(leftId)
      this.callbacks.onPeerLeft(leftId)
      if (this.remotePeer?.id === leftId || this.incomingReq?.from.id === leftId) {
        this.callbacks.onToast('info', `${leftPeer?.name || '对方'} 已离线，通话已结束`)
        this.resetCallState()
      }
      return
    }

    if (type === 'signal' && typeof msg.from === 'string' && msg.data && typeof msg.data === 'object') {
      await this.handleCallSignal(msg.from, msg.data as Record<string, unknown>)
    }
  }

  private async handleCallSignal(fromId: string, data: Record<string, unknown>) {
    const action = String(data.action || '')
    const callId = String(data.callId || '')

    // 1. 收到来电邀请
    if (action === 'call-invite') {
      const caller = this.peers.get(fromId)
      if (!caller) return
      if (this.phase !== 'idle') {
        this.sendSignal(fromId, { action: 'call-busy', callId })
        return
      }
      const mode: CallMediaMode = data.mode === 'video' ? 'video' : 'audio'
      this.callId = callId
      this.callMode = mode
      this.remotePeer = caller
      this.incomingReq = { callId, from: caller, mode }
      this.setPhase('incoming')
      this.startRingTimeout(() => {
        this.callbacks.onToast('info', `未接听 ${caller.name} 的来电`)
        this.resetCallState()
      })
      return
    }

    // 2. 对方占线 / 拒接 / 挂断
    if (action === 'call-busy' && callId === this.callId) {
      this.callbacks.onToast('info', `${this.remotePeer?.name || '对方'} 正在通话中`)
      this.resetCallState()
      return
    }

    if (action === 'call-reject' && callId === this.callId) {
      this.callbacks.onToast('info', `${this.remotePeer?.name || '对方'} 已拒绝通话`)
      this.resetCallState()
      return
    }

    if (action === 'call-hangup' && callId === this.callId) {
      const label = data.reason === 'timeout' ? '对方已取消呼叫' : `${this.remotePeer?.name || '对方'} 已挂断通话`
      this.callbacks.onToast('info', label)
      this.resetCallState()
      return
    }

    // 3. 被叫方接听 -> 主叫方建立 PeerConnection 并发送 SDP Offer
    if (action === 'call-accept' && callId === this.callId && this.phase === 'outgoing' && this.localStream) {
      this.clearRingTimeout()
      if (data.mode === 'audio' || data.mode === 'video') {
        this.callMode = data.mode
      }
      this.setPhase('connecting')
      const pc = this.setupPeerConnection(fromId, this.localStream)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      this.sendSignal(fromId, { action: 'offer', callId, sdp: offer })
      return
    }

    // 4. SDP Offer（含首次协商与通话中动态加视频重协商）
    if (action === 'offer' && callId === this.callId && data.sdp && this.pc) {
      await this.pc.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit))
      this.remoteDescReady = true
      await this.flushPendingIce()
      const answer = await this.pc.createAnswer()
      await this.pc.setLocalDescription(answer)
      this.sendSignal(fromId, { action: 'answer', callId, sdp: answer })
      return
    }

    // 5. SDP Answer
    if (action === 'answer' && callId === this.callId && data.sdp && this.pc) {
      await this.pc.setRemoteDescription(new RTCSessionDescription(data.sdp as RTCSessionDescriptionInit))
      this.remoteDescReady = true
      await this.flushPendingIce()
      return
    }

    // 6. ICE 候选（在 remoteDescription 就绪前入队防丢失）
    if (action === 'ice' && callId === this.callId && data.candidate) {
      const cand = data.candidate as RTCIceCandidateInit
      if (this.pc && this.remoteDescReady) {
        try {
          await this.pc.addIceCandidate(new RTCIceCandidate(cand))
        } catch {
          // 忽略
        }
      } else {
        this.pendingIce.push(cand)
      }
      return
    }

    // 7. 对方音视频开关状态同步
    if (action === 'media-state' && callId === this.callId) {
      this.callbacks.onRemoteMediaStateChange({
        audioMuted: Boolean(data.audioMuted),
        videoOff: Boolean(data.videoOff),
        screenSharing: Boolean(data.screenSharing),
      })
    }
  }

  private startStatsPolling() {
    this.stopStatsPolling()
    this.prevAudioBytes = 0
    this.prevVideoBytes = 0
    this.prevStatsTs = performance.now()

    this.statsTimer = window.setInterval(async () => {
      const pc = this.pc
      if (!pc || pc.connectionState !== 'connected') return
      try {
        const report = await pc.getStats()
        let rttMs: number | null = null
        let candidateType = ''
        let audioBytes = 0
        let videoBytes = 0
        let videoWidth = 0
        let videoHeight = 0
        let fps = 0
        let packetsLost = 0
        let packetsReceived = 0

        report.forEach((stat) => {
          if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) {
            if (typeof stat.currentRoundTripTime === 'number') {
              rttMs = Math.round(stat.currentRoundTripTime * 1000)
            }
          }
          if (stat.type === 'local-candidate' && !candidateType && stat.candidateType) {
            candidateType = `${stat.candidateType}/${stat.protocol || 'udp'}`
          }
          if (stat.type === 'inbound-rtp') {
            if (stat.kind === 'audio') {
              audioBytes += Number(stat.bytesReceived || 0)
              packetsLost += Number(stat.packetsLost || 0)
              packetsReceived += Number(stat.packetsReceived || 0)
            } else if (stat.kind === 'video') {
              videoBytes += Number(stat.bytesReceived || 0)
              videoWidth = Math.max(videoWidth, Number(stat.frameWidth || 0))
              videoHeight = Math.max(videoHeight, Number(stat.frameHeight || 0))
              fps = Math.max(fps, Math.round(Number(stat.framesPerSecond || 0)))
              packetsLost += Number(stat.packetsLost || 0)
              packetsReceived += Number(stat.packetsReceived || 0)
            }
          }
        })

        const nowTs = performance.now()
        const dtSec = Math.max(0.2, (nowTs - this.prevStatsTs) / 1000)
        const audioBitrateKbps = Math.max(0, Math.round(((audioBytes - this.prevAudioBytes) * 8) / dtSec / 1000))
        const videoBitrateKbps = Math.max(0, Math.round(((videoBytes - this.prevVideoBytes) * 8) / dtSec / 1000))
        this.prevAudioBytes = audioBytes
        this.prevVideoBytes = videoBytes
        this.prevStatsTs = nowTs

        const totalPkts = packetsLost + packetsReceived
        const packetLossPct = totalPkts > 0 ? Math.round((packetsLost / totalPkts) * 1000) / 10 : 0

        this.callbacks.onMetricsUpdate({
          rttMs,
          audioBitrateKbps,
          videoBitrateKbps,
          videoWidth,
          videoHeight,
          fps,
          packetLossPct,
          candidateType,
        })
      } catch {
        // 忽略单次统计失败
      }
    }, 1500)
  }

  private stopStatsPolling() {
    if (this.statsTimer) {
      window.clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    this.callbacks.onMetricsUpdate(null)
  }

  private setPhase(next: CallPhase) {
    this.phase = next
    this.callbacks.onPhaseChange({
      phase: this.phase,
      mode: this.callMode,
      remotePeer: this.remotePeer,
      incoming: this.incomingReq,
    })
  }

  private startRingTimeout(onTimeout: () => void) {
    this.clearRingTimeout()
    this.ringTimer = window.setTimeout(onTimeout, CALL_RING_TIMEOUT_MS)
  }

  private clearRingTimeout() {
    if (this.ringTimer) {
      window.clearTimeout(this.ringTimer)
      this.ringTimer = null
    }
  }

  private cleanupPeerConnection() {
    this.stopStatsPolling()
    if (this.pc) {
      this.pc.onicecandidate = null
      this.pc.ontrack = null
      this.pc.onconnectionstatechange = null
      try {
        this.pc.close()
      } catch {
        // 忽略
      }
      this.pc = null
    }
    this.pendingIce = []
    this.remoteDescReady = false
  }

  private resetCallState() {
    this.clearRingTimeout()
    this.stopScreenShare(false)
    this.cleanupPeerConnection()
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) t.stop()
      this.localStream = null
    }
    this.remoteStream = null
    this.callId = null
    this.remotePeer = null
    this.incomingReq = null
    this.audioMuted = false
    this.videoOff = false
    this.callbacks.onLocalStreamChange(null)
    this.callbacks.onRemoteStreamChange(null)
    this.callbacks.onRemoteMediaStateChange({ audioMuted: false, videoOff: false, screenSharing: false })
    this.sendWs({ type: 'set-status', casting: false, castTitle: '' })
    this.setPhase('idle')
  }

  private sendWs(payload: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(payload))
    return true
  }

  private sendSignal(toPeerId: string, data: Record<string, unknown>) {
    this.sendWs({ type: 'signal', to: toPeerId, data })
  }

  private cleanupWs() {
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onclose = null
      this.ws.onerror = null
      try {
        this.ws.close(1000)
      } catch {
        // 忽略
      }
      this.ws = null
    }
  }

  private scheduleReconnect() {
    if (this.disposed) return
    const delay = Math.min(8000, 1200 * Math.pow(1.5, this.reconnectAttempt++))
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay)
  }
}
