import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type AudioCodec,
  type ConversionAudioOptions,
  type ConversionVideoOptions,
  type VideoCodec,
} from 'mediabunny'
import {
  QUALITY_PRESETS,
  type BitratePlan,
  type CompressProgress,
  type CompressResult,
  type OutputContainer,
  type ResolutionLimit,
  type VideoCompressConfig,
  type VideoProbeInfo,
} from './types'

/** 确保尺寸为 >=2 的偶数像素（H.264 等硬件编码器强制要求宽高为偶数） */
export function toEven(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2)
}

/** 根据短边上限计算等比缩放后的偶数宽高（绝不放大原视频） */
export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxShortSide: ResolutionLimit,
): { width: number; height: number } {
  const safeW = Math.max(2, Math.round(srcWidth))
  const safeH = Math.max(2, Math.round(srcHeight))
  if (!maxShortSide) {
    return { width: toEven(safeW), height: toEven(safeH) }
  }
  const shortSide = Math.min(safeW, safeH)
  if (shortSide <= maxShortSide) {
    return { width: toEven(safeW), height: toEven(safeH) }
  }
  const scale = maxShortSide / shortSide
  return {
    width: toEven(safeW * scale),
    height: toEven(safeH * scale),
  }
}

/** 格式化码率（bps → kbps / Mbps） */
export function formatBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '--'
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2)} Mbps`
  }
  return `${Math.round(bps / 1000)} kbps`
}

/** 格式化时长（秒 → mm:ss 或 hh:mm:ss） */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00'
  const total = Math.round(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** 格式化耗时（毫秒 → 简洁可读文案） */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}分${String(s).padStart(2, '0')}秒`
}

/** 检测当前浏览器是否支持 WebCodecs 硬件加速压缩 */
export function supportsWebCodecs(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.VideoEncoder === 'function' &&
    typeof window.VideoDecoder === 'function'
  )
}

/** 解析音频档位对应的目标码率（bps） */
function resolveAudioBitrateBps(mode: VideoCompressConfig['audioMode']): number {
  switch (mode) {
    case '128k':
      return 128_000
    case '96k':
      return 96_000
    case '64k':
      return 64_000
    case 'mute':
      return 0
    case 'copy':
    default:
      return 128_000
  }
}

/**
 * 探测上传视频的元数据与封面帧
 * 先用原生 <video> 获取可靠的宽高、时长与首帧封面，再用 mediabunny 补充编解码器/音轨/帧率信息
 */
export async function probeVideoFile(file: File): Promise<VideoProbeInfo> {
  const url = URL.createObjectURL(file)

  try {
    const basic = await new Promise<{
      width: number
      height: number
      duration: number
      posterUrl: string | null
    }>((resolve, reject) => {
      const video = document.createElement('video')
      video.preload = 'metadata'
      video.muted = true
      video.playsInline = true
      video.src = url

      const cleanup = () => {
        video.onloadedmetadata = null
        video.onseeked = null
        video.onerror = null
        video.removeAttribute('src')
        video.load()
      }

      const capturePoster = () => {
        try {
          const w = video.videoWidth || 640
          const h = video.videoHeight || 360
          const maxDim = 480
          const scale = Math.min(1, maxDim / Math.max(w, h))
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(2, Math.round(w * scale))
          canvas.height = Math.max(2, Math.round(h * scale))
          const ctx = canvas.getContext('2d')
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
            return canvas.toDataURL('image/jpeg', 0.8)
          }
        } catch {
          // 某些受保护或特殊视频可能无法抽帧，静默跳过
        }
        return null
      }

      video.onloadedmetadata = () => {
        const width = video.videoWidth
        const height = video.videoHeight
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
        if (!width || !height) {
          cleanup()
          reject(new Error('无法读取该视频的分辨率，可能格式不受当前浏览器支持'))
          return
        }
        // 跳转到 0.1s 处截取封面，避免纯黑首帧
        const targetSeek = duration > 0.3 ? Math.min(0.5, duration * 0.1) : 0
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          const posterUrl = capturePoster()
          cleanup()
          resolve({ width, height, duration, posterUrl })
        }

        const timer = window.setTimeout(finish, 900)
        video.onseeked = () => {
          window.clearTimeout(timer)
          finish()
        }
        try {
          video.currentTime = targetSeek
        } catch {
          window.clearTimeout(timer)
          finish()
        }
      }

      video.onerror = () => {
        cleanup()
        reject(new Error('无法加载该视频文件，请确认文件未损坏且为常见视频格式'))
      }
    })

    let fps: number | null = null
    let hasAudio = true
    let videoCodec: string | null = null
    let audioCodec: string | null = null
    let duration = basic.duration

    // 尝试用 mediabunny 深入解析轨道编解码器、音轨存在性与帧率
    let input: Input | null = null
    try {
      input = new Input({
        formats: ALL_FORMATS,
        source: new BlobSource(file),
      })
      const [vTrack, aTrack, metaDuration] = await Promise.all([
        input.getPrimaryVideoTrack(),
        input.getPrimaryAudioTrack(),
        input.getDurationFromMetadata().catch(() => null),
      ])
      if (!duration && metaDuration && Number.isFinite(metaDuration)) {
        duration = metaDuration
      }
      hasAudio = Boolean(aTrack)
      if (vTrack) {
        videoCodec = vTrack.codec ? vTrack.codec.toUpperCase() : null
        try {
          const stats = await vTrack.computePacketStats(120)
          if (Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 1 && stats.averagePacketRate <= 240) {
            fps = Math.round(stats.averagePacketRate * 10) / 10
          }
        } catch {
          // 忽略帧率采样异常
        }
      }
      if (aTrack) {
        audioCodec = aTrack.codec ? aTrack.codec.toUpperCase() : null
      }
    } catch {
      // 若封装格式不在 mediabunny 解析范围内，沿用基础信息（压缩时将自动降级兼容模式）
    } finally {
      input?.dispose()
    }

    const safeDuration = Math.max(0.1, duration)
    const estimatedBitrateBps = Math.round((file.size * 8) / safeDuration)

    return {
      file,
      url,
      width: basic.width,
      height: basic.height,
      duration: safeDuration,
      size: file.size,
      estimatedBitrateBps,
      fps,
      hasAudio,
      videoCodec,
      audioCodec,
      posterUrl: basic.posterUrl,
    }
  } catch (err) {
    URL.revokeObjectURL(url)
    throw err
  }
}

/**
 * 根据原视频信息与用户配置，实时规划最优分辨率、帧率与音视频码率
 */
export function calculateBitratePlan(meta: VideoProbeInfo, config: VideoCompressConfig): BitratePlan {
  // 有效输出时长
  const trimValid =
    config.trimEnabled &&
    config.trimEnd > config.trimStart &&
    config.trimEnd - config.trimStart >= 0.2
  const effectiveDurationSec = trimValid
    ? Math.min(meta.duration, config.trimEnd) - Math.max(0, config.trimStart)
    : meta.duration

  // 按模式解析实际生效的分辨率、帧率、音频与码率策略
  let maxResolution = config.maxResolution
  let maxFps = config.maxFps
  let audioMode = config.audioMode
  let presetTargetKbps: number | null = null

  if (config.mode === 'preset') {
    const preset = QUALITY_PRESETS.find((p) => p.id === config.presetId) ?? QUALITY_PRESETS[0]
    maxResolution = preset.maxResolution
    maxFps = preset.maxFps
    audioMode = preset.audioMode
    presetTargetKbps = preset.targetVideoBitrateKbps
  }

  const { width: outputWidth, height: outputHeight } = computeScaledDimensions(
    meta.width,
    meta.height,
    maxResolution,
  )

  // 输出帧率：仅在用户设置上限且低于原帧率（或未知原帧率）时生效
  let outputFps: number | undefined
  if (maxFps > 0) {
    if (!meta.fps || meta.fps > maxFps + 0.5) {
      outputFps = maxFps
    }
  }

  const audioMute = audioMode === 'mute' || !meta.hasAudio
  const audioCopy = !audioMute && audioMode === 'copy'
  let audioBitrateBps = audioMute ? 0 : resolveAudioBitrateBps(audioMode)
  let videoBitrateBps: number
  let feasibility: BitratePlan['feasibility'] = 'ok'
  let warningText: string | null = null

  // 容器封装开销系数（MP4/WebM 头部、索引与 VBR 轻微波动余量）
  const CONTAINER_OVERHEAD_RATIO = 1.07

  if (config.mode === 'target-size') {
    const safeTargetMb = Math.max(0.5, config.targetSizeMb)
    const targetBytes = safeTargetMb * 1024 * 1024
    // 预留 7% 余量给封装开销，确保成品尽量不超过目标 MB
    const totalBudgetBps = (targetBytes * 8) / (effectiveDurationSec * CONTAINER_OVERHEAD_RATIO)

    // 当预算紧张且未强制拷贝原音轨时，自动温和下调音频码率把空间留给画面
    if (!audioMute && !audioCopy) {
      if (audioBitrateBps > totalBudgetBps * 0.25) {
        audioBitrateBps = Math.max(48_000, Math.min(audioBitrateBps, Math.round(totalBudgetBps * 0.18)))
      }
    }

    videoBitrateBps = Math.max(80_000, Math.round(totalBudgetBps - audioBitrateBps))

    // 评估压缩合理性
    const pixels = outputWidth * outputHeight
    const kbpsPerMegapixel = (videoBitrateBps / 1000) / Math.max(0.1, pixels / 1_000_000)

    if (!trimValid && targetBytes >= meta.size * 0.96) {
      feasibility = 'larger'
      warningText = '目标体积接近或大于原文件，建议调小目标 MB 或直接使用原视频'
    } else if (videoBitrateBps < 180_000 || kbpsPerMegapixel < 240) {
      feasibility = 'extreme'
      warningText =
        '当前目标体积相对时长非常极限，建议将最大分辨率降至 480p / 360p、降低帧率或静音去音轨以保证画面清晰'
    } else if (kbpsPerMegapixel < 520) {
      feasibility = 'tight'
      warningText = '码率偏紧，若画面运动较剧烈，适当下调分辨率可获得更清晰观感'
    }
  } else if (config.mode === 'preset') {
    const baseKbps = presetTargetKbps ?? 1500
    // 根据输出像素相对 720p (921,600 px) 的比例柔和缩放目标码率
    const pixelFactor = Math.sqrt((outputWidth * outputHeight) / (1280 * 720))
    const desiredVideoBps = Math.round(baseKbps * 1000 * Math.max(0.45, Math.min(1.5, pixelFactor)))
    // 避免在原视频本身码率就很低时“越压越大”
    const sourceVideoEstBps = Math.max(150_000, meta.estimatedBitrateBps - (meta.hasAudio ? 128_000 : 0))
    videoBitrateBps = Math.max(120_000, Math.min(desiredVideoBps, Math.round(sourceVideoEstBps * 0.85)))
  } else {
    videoBitrateBps = Math.max(100_000, Math.round(config.customVideoBitrateKbps * 1000))
  }

  const estimatedBytes = Math.round(
    ((videoBitrateBps + audioBitrateBps) * effectiveDurationSec * CONTAINER_OVERHEAD_RATIO) / 8,
  )

  const estimatedSavingPercent =
    meta.size > 0 ? Math.round(((meta.size - estimatedBytes) / meta.size) * 1000) / 10 : 0

  if (config.mode !== 'target-size' && !trimValid && estimatedBytes >= meta.size * 0.98) {
    feasibility = 'larger'
    warningText = '当前参数预估体积接近或大于原视频，建议调低视频码率或分辨率'
  }

  return {
    outputWidth,
    outputHeight,
    outputFps,
    effectiveDurationSec,
    videoBitrateBps,
    audioBitrateBps,
    audioCopy,
    audioMute,
    estimatedBytes,
    estimatedSavingPercent,
    feasibility,
    warningText,
  }
}

/** 构造导出文件名 */
function buildOutputFileName(originalName: string, container: OutputContainer): string {
  const dotIdx = originalName.lastIndexOf('.')
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName
  return `${base}_compressed.${container}`
}

/** 生成参数摘要文本 */
function buildSummary(plan: BitratePlan, container: OutputContainer): string {
  const parts = [
    container.toUpperCase(),
    `${plan.outputWidth}×${plan.outputHeight}`,
    plan.outputFps ? `${plan.outputFps}fps` : '原帧率',
    `视频 ${formatBitrate(plan.videoBitrateBps)}`,
    plan.audioMute ? '静音' : plan.audioCopy ? '原音轨' : `音频 ${Math.round(plan.audioBitrateBps / 1000)}k`,
  ]
  return parts.join(' · ')
}

/**
 * 引擎一：基于 mediabunny + 浏览器原生 WebCodecs 的高速硬件加速压缩
 */
async function compressWithWebCodecs(
  meta: VideoProbeInfo,
  config: VideoCompressConfig,
  plan: BitratePlan,
  onProgress: (p: CompressProgress) => void,
  signal: AbortSignal,
): Promise<CompressResult> {
  const startedAt = performance.now()
  const container: OutputContainer =
    config.mode === 'preset'
      ? (QUALITY_PRESETS.find((p) => p.id === config.presetId)?.container ?? config.container)
      : config.container

  onProgress({
    stage: 'preparing',
    ratio: 0,
    processedSec: 0,
    elapsedMs: 0,
    etaMs: null,
    engine: 'webcodecs',
  })

  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(meta.file),
  })

  try {
    const target = new BufferTarget()
    const outputFormat =
      container === 'webm'
        ? new WebMOutputFormat()
        : new Mp4OutputFormat({
            fastStart: config.fastStart ? 'in-memory' : false,
          })

    const output = new Output({
      format: outputFormat,
      target,
    })

    // 探测当前浏览器最合适的视频编码器
    const preferredVideoCodecs: VideoCodec[] =
      container === 'webm' ? ['vp9', 'vp8', 'av1'] : ['avc', 'hevc', 'vp9']
    const videoCodec = await getFirstEncodableVideoCodec(preferredVideoCodecs, {
      width: plan.outputWidth,
      height: plan.outputHeight,
      quality: new Quality({ bitrate: plan.videoBitrateBps, bitrateMode: 'variable' }),
      frameRate: plan.outputFps,
    })

    if (!videoCodec) {
      throw new Error('WEBCODECS_UNSUPPORTED_VIDEO_ENCODER')
    }

    const videoOptions: ConversionVideoOptions = {
      width: plan.outputWidth,
      height: plan.outputHeight,
      fit: 'contain',
      codec: videoCodec,
      quality: new Quality({ bitrate: plan.videoBitrateBps, bitrateMode: 'variable' }),
      forceTranscode: true,
      ...(plan.outputFps ? { frameRate: plan.outputFps } : {}),
    }

    let audioOptions: ConversionAudioOptions
    if (plan.audioMute) {
      audioOptions = { discard: true }
    } else if (plan.audioCopy) {
      audioOptions = {}
    } else {
      // 按封装格式探测可用音频编码器，避免在缺少 AAC 编码器的环境中整条转换失败
      const preferredAudioCodecs: AudioCodec[] =
        container === 'webm' ? ['opus'] : ['aac', 'opus']
      const audioCodec = await getFirstEncodableAudioCodec(preferredAudioCodecs, {
        quality: new Quality({ bitrate: plan.audioBitrateBps, bitrateMode: 'variable' }),
      })

      audioOptions = audioCodec
        ? {
            codec: audioCodec,
            quality: new Quality({ bitrate: plan.audioBitrateBps, bitrateMode: 'variable' }),
            numberOfChannels: plan.audioBitrateBps <= 64_000 ? 1 : undefined,
            forceTranscode: true,
          }
        : {}
    }

    const trimValid =
      config.trimEnabled &&
      config.trimEnd > config.trimStart &&
      config.trimEnd - config.trimStart >= 0.2

    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      showWarnings: false,
      video: videoOptions,
      audio: audioOptions,
      ...(trimValid
        ? {
            trim: {
              start: Math.max(0, config.trimStart),
              end: Math.min(meta.duration, config.trimEnd),
            },
          }
        : {}),
    })

    const hasVideoOut = conversion.utilizedTracks.some((t) => t.isVideoTrack())
    if (!conversion.isValid || !hasVideoOut) {
      const reasons = conversion.discardedTracks.map((d) => d.reason).join(', ')
      throw new Error(`WEBCODECS_INVALID_CONVERSION:${reasons}`)
    }

    // 绑定中止信号
    const handleAbort = () => {
      void conversion.cancel()
    }
    if (signal.aborted) {
      await conversion.cancel()
      throw new DOMException('已取消压缩', 'AbortError')
    }
    signal.addEventListener('abort', handleAbort, { once: true })

    conversion.onProgress = (progress, processedTime) => {
      const ratio = Math.max(0, Math.min(0.99, progress))
      const elapsedMs = performance.now() - startedAt
      const etaMs = ratio > 0.03 ? Math.max(0, (elapsedMs / ratio) * (1 - ratio)) : null
      onProgress({
        stage: ratio >= 0.98 ? 'finalizing' : 'encoding',
        ratio,
        processedSec: Number.isFinite(processedTime) ? processedTime : ratio * plan.effectiveDurationSec,
        elapsedMs,
        etaMs,
        engine: 'webcodecs',
      })
    }

    try {
      await conversion.execute()
    } catch (err) {
      if (err instanceof ConversionCanceledError || signal.aborted) {
        throw new DOMException('已取消压缩', 'AbortError')
      }
      throw err
    } finally {
      signal.removeEventListener('abort', handleAbort)
    }

    const buffer = target.buffer
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('压缩结果为空，请尝试调整参数')
    }

    const mimeType = container === 'webm' ? 'video/webm' : 'video/mp4'
    const blob = new Blob([buffer], { type: mimeType })
    const elapsedMs = performance.now() - startedAt
    const savingPercent =
      meta.size > 0 ? Math.round(((meta.size - blob.size) / meta.size) * 1000) / 10 : 0

    onProgress({
      stage: 'finalizing',
      ratio: 1,
      processedSec: plan.effectiveDurationSec,
      elapsedMs,
      etaMs: 0,
      engine: 'webcodecs',
    })

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      blob,
      url: URL.createObjectURL(blob),
      fileName: buildOutputFileName(meta.file.name, container),
      mimeType,
      container,
      size: blob.size,
      originalSize: meta.size,
      savingPercent,
      width: plan.outputWidth,
      height: plan.outputHeight,
      durationSec: plan.effectiveDurationSec,
      actualBitrateBps: Math.round((blob.size * 8) / Math.max(0.1, plan.effectiveDurationSec)),
      elapsedMs,
      engine: 'webcodecs',
      summary: buildSummary(plan, container),
    }
  } finally {
    input.dispose()
  }
}

/** 挑选当前浏览器 MediaRecorder 支持的最佳 MIME 类型 */
function pickMediaRecorderMime(preferredContainer: OutputContainer): {
  mimeType: string
  container: OutputContainer
} {
  const candidates: { mimeType: string; container: OutputContainer }[] =
    preferredContainer === 'mp4'
      ? [
          { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', container: 'mp4' },
          { mimeType: 'video/mp4', container: 'mp4' },
          { mimeType: 'video/webm;codecs=vp9,opus', container: 'webm' },
          { mimeType: 'video/webm;codecs=vp8,opus', container: 'webm' },
          { mimeType: 'video/webm', container: 'webm' },
        ]
      : [
          { mimeType: 'video/webm;codecs=vp9,opus', container: 'webm' },
          { mimeType: 'video/webm;codecs=vp8,opus', container: 'webm' },
          { mimeType: 'video/webm', container: 'webm' },
          { mimeType: 'video/mp4', container: 'mp4' },
        ]

  for (const item of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(item.mimeType)) {
      return item
    }
  }
  return { mimeType: 'video/webm', container: 'webm' }
}

/**
 * 引擎二：原生 MediaRecorder 兼容降级压缩（当浏览器不支持 WebCodecs 或输入封装特殊时启用）
 */
async function compressWithMediaRecorder(
  meta: VideoProbeInfo,
  config: VideoCompressConfig,
  plan: BitratePlan,
  onProgress: (p: CompressProgress) => void,
  signal: AbortSignal,
): Promise<CompressResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('当前浏览器既不支持 WebCodecs 也不支持 MediaRecorder，请升级至新版 Chrome / Edge / Safari')
  }

  const startedAt = performance.now()
  const preferredContainer: OutputContainer =
    config.mode === 'preset'
      ? (QUALITY_PRESETS.find((p) => p.id === config.presetId)?.container ?? config.container)
      : config.container
  const { mimeType, container } = pickMediaRecorderMime(preferredContainer)

  const trimValid =
    config.trimEnabled &&
    config.trimEnd > config.trimStart &&
    config.trimEnd - config.trimStart >= 0.2
  const startSec = trimValid ? Math.max(0, config.trimStart) : 0
  const endSec = trimValid ? Math.min(meta.duration, config.trimEnd) : meta.duration
  const durationSec = Math.max(0.2, endSec - startSec)

  onProgress({
    stage: 'preparing',
    ratio: 0,
    processedSec: 0,
    elapsedMs: 0,
    etaMs: durationSec * 1000,
    engine: 'mediarecorder',
  })

  const video = document.createElement('video')
  video.src = meta.url
  video.playsInline = true
  video.crossOrigin = 'anonymous'
  // 如需采集音频，不能直接设为 muted（否则 Web Audio 输出无声），通过不连接 destination 实现静音录制
  video.muted = plan.audioMute

  const canvas = document.createElement('canvas')
  canvas.width = plan.outputWidth
  canvas.height = plan.outputHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('无法初始化 Canvas 渲染上下文')
  }

  let audioCtx: AudioContext | null = null
  let rafId = 0
  let stream: MediaStream | null = null

  const cleanup = () => {
    if (rafId) cancelAnimationFrame(rafId)
    video.pause()
    video.removeAttribute('src')
    video.load()
    stream?.getTracks().forEach((t) => t.stop())
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {})
    }
  }

  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error('兼容模式加载视频失败'))
    })

    if (startSec > 0) {
      await new Promise<void>((resolve) => {
        video.onseeked = () => resolve()
        video.currentTime = startSec
      })
    }

    const captureFps = plan.outputFps ?? Math.min(30, Math.round(meta.fps ?? 30))
    const canvasStream = canvas.captureStream(captureFps)
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()]

    if (!plan.audioMute && meta.hasAudio) {
      try {
        audioCtx = new AudioContext()
        const source = audioCtx.createMediaElementSource(video)
        const dest = audioCtx.createMediaStreamDestination()
        source.connect(dest)
        tracks.push(...dest.stream.getAudioTracks())
      } catch {
        // 若浏览器限制音轨采集，退化为仅视频录制
      }
    }

    stream = new MediaStream(tracks)
    const chunks: BlobPart[] = []
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: plan.videoBitrateBps,
      ...(plan.audioMute ? {} : { audioBitsPerSecond: plan.audioBitrateBps || 96_000 }),
    })

    const blob = await new Promise<Blob>((resolve, reject) => {
      let stopped = false

      const finishStop = () => {
        if (stopped) return
        stopped = true
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
      }

      const handleAbort = () => {
        finishStop()
        reject(new DOMException('已取消压缩', 'AbortError'))
      }

      if (signal.aborted) {
        handleAbort()
        return
      }
      signal.addEventListener('abort', handleAbort, { once: true })

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunks.push(ev.data)
        }
      }
      recorder.onerror = () => {
        signal.removeEventListener('abort', handleAbort)
        reject(new Error('MediaRecorder 编码过程中发生错误'))
      }
      recorder.onstop = () => {
        signal.removeEventListener('abort', handleAbort)
        if (signal.aborted) return
        resolve(new Blob(chunks, { type: mimeType }))
      }

      const renderFrame = () => {
        if (stopped || signal.aborted) return
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const elapsedMedia = Math.max(0, video.currentTime - startSec)
        const ratio = Math.max(0, Math.min(0.99, elapsedMedia / durationSec))
        const elapsedMs = performance.now() - startedAt
        const etaMs = Math.max(0, (durationSec - elapsedMedia) * 1000)

        onProgress({
          stage: 'encoding',
          ratio,
          processedSec: elapsedMedia,
          elapsedMs,
          etaMs,
          engine: 'mediarecorder',
        })

        if (video.currentTime >= endSec - 0.04 || video.ended) {
          video.pause()
          finishStop()
          return
        }
        rafId = requestAnimationFrame(renderFrame)
      }

      video.onended = () => {
        finishStop()
      }

      recorder.start(250)
      void video
        .play()
        .then(() => {
          rafId = requestAnimationFrame(renderFrame)
        })
        .catch((err) => {
          signal.removeEventListener('abort', handleAbort)
          reject(new Error(`浏览器阻止了离屏播放，无法启动兼容模式压缩：${err instanceof Error ? err.message : String(err)}`))
        })
    })

    const elapsedMs = performance.now() - startedAt
    const savingPercent =
      meta.size > 0 ? Math.round(((meta.size - blob.size) / meta.size) * 1000) / 10 : 0

    onProgress({
      stage: 'finalizing',
      ratio: 1,
      processedSec: durationSec,
      elapsedMs,
      etaMs: 0,
      engine: 'mediarecorder',
    })

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      blob,
      url: URL.createObjectURL(blob),
      fileName: buildOutputFileName(meta.file.name, container),
      mimeType,
      container,
      size: blob.size,
      originalSize: meta.size,
      savingPercent,
      width: plan.outputWidth,
      height: plan.outputHeight,
      durationSec,
      actualBitrateBps: Math.round((blob.size * 8) / Math.max(0.1, durationSec)),
      elapsedMs,
      engine: 'mediarecorder',
      summary: buildSummary(plan, container),
    }
  } finally {
    cleanup()
  }
}

/**
 * 统一压缩入口：优先使用 WebCodecs 硬件加速，遇到不支持的封装/编解码器时自动平滑回退到 MediaRecorder
 */
export async function compressVideo(
  meta: VideoProbeInfo,
  config: VideoCompressConfig,
  plan: BitratePlan,
  onProgress: (p: CompressProgress) => void,
  signal: AbortSignal,
): Promise<CompressResult> {
  if (supportsWebCodecs()) {
    try {
      return await compressWithWebCodecs(meta, config, plan, onProgress, signal)
    } catch (err) {
      // 用户主动取消直接抛出，不触发回退
      if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        throw err
      }
      // 其余编码器/解封装不支持的情况，自动降级到 MediaRecorder 兼容模式
      console.warn('[video-compress] WebCodecs 引擎不可用，自动降级至 MediaRecorder 兼容模式：', err)
    }
  }

  return compressWithMediaRecorder(meta, config, plan, onProgress, signal)
}
