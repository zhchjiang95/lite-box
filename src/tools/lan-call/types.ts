/** 局域网语音 / 视频对讲类型定义与提示音合成器 */

export type DeviceType = 'phone' | 'tablet' | 'desktop'
export type ConnectionState = 'connecting' | 'connected' | 'disconnected'
export type CallMediaMode = 'audio' | 'video'
export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'in-call'

export interface CallPeer {
  id: string
  name: string
  deviceType: DeviceType
  osLabel: string
  browserLabel: string
  color: string
  /** 复用信令层的 casting 字段作为「通话中忙线」状态标记 */
  casting?: boolean
  castTitle?: string
}

export interface IncomingCallRequest {
  callId: string
  from: CallPeer
  mode: CallMediaMode
}

export interface CallMetrics {
  rttMs: number | null
  audioBitrateKbps: number
  videoBitrateKbps: number
  videoWidth: number
  videoHeight: number
  fps: number
  packetLossPct: number
  candidateType: string
}

export interface MediaDeviceOption {
  deviceId: string
  label: string
}

/** 格式化通话计时 mm:ss 或 hh:mm:ss */
export function formatCallDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`
}

/** 生成柔和的电子来电 / 呼叫等待双音提示（零音频文件依赖） */
export function createRingtonePlayer() {
  let ctx: AudioContext | null = null
  let timer: number | null = null

  const playBurst = (freqs: number[], dur = 0.28) => {
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (!AC) return
      if (!ctx) ctx = new AC()
      if (ctx.state === 'suspended') void ctx.resume()
      const now = ctx.currentTime
      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0.001, now)
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur)
      gain.connect(ctx.destination)

      for (const f of freqs) {
        const osc = ctx.createOscillator()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(f, now)
        osc.connect(gain)
        osc.start(now)
        osc.stop(now + dur + 0.02)
      }
    } catch {
      // 浏览器未交互前自动播放受限时静默忽略
    }
  }

  return {
    startIncoming() {
      this.stop()
      const ring = () => {
        playBurst([523.25, 659.25], 0.24)
        window.setTimeout(() => playBurst([659.25, 783.99], 0.3), 260)
      }
      ring()
      timer = window.setInterval(ring, 2400)
    },
    startOutgoing() {
      this.stop()
      const beep = () => playBurst([440, 480], 0.45)
      beep()
      timer = window.setInterval(beep, 2600)
    },
    stop() {
      if (timer) {
        window.clearInterval(timer)
        timer = null
      }
    },
    dispose() {
      this.stop()
      ctx?.close().catch(() => {})
      ctx = null
    },
  }
}

/** 生成对讲机按键「嘀」提示音（按下/松开不同音高） */
export function playPttBeep(pressed: boolean) {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AC) return
    const ctx = new AC()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(pressed ? 880 : 620, ctx.currentTime)
    gain.gain.setValueAtTime(0.05, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.09)
    window.setTimeout(() => void ctx.close(), 150)
  } catch {
    // 忽略
  }
}
