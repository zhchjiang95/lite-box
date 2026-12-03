import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cpu,
  Download,
  Film,
  Gauge,
  HardDrive,
  Loader2,
  Minimize2,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { ToolShell } from '@/components/tool-kit/ToolShell'
import { FileDropzone } from '@/components/tool-kit/FileDropzone'
import { Button } from '@/components/ui/button'
import { Field, Switch } from '@/components/ui/field'
import { Segmented } from '@/components/ui/segmented'
import { Slider } from '@/components/ui/slider'
import { downloadBlob } from '@/lib/file'
import { cn, formatBytes } from '@/lib/utils'
import {
  calculateBitratePlan,
  compressVideo,
  formatBitrate,
  formatDuration,
  formatElapsed,
  probeVideoFile,
  supportsWebCodecs,
} from './engine'
import {
  DEFAULT_COMPRESS_CONFIG,
  QUALITY_PRESETS,
  TARGET_SIZE_PRESETS,
  type AudioMode,
  type CompressMode,
  type CompressProgress,
  type CompressResult,
  type FpsLimit,
  type OutputContainer,
  type ResolutionLimit,
  type VideoCompressConfig,
  type VideoProbeInfo,
} from './types'

const VIDEO_ACCEPT = 'video/*,.mp4,.webm,.mov,.m4v,.mkv,.ogv'

const RESOLUTION_OPTIONS: { value: ResolutionLimit; label: string }[] = [
  { value: 0, label: '原分辨率' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
  { value: 360, label: '360p' },
]

const FPS_OPTIONS: { value: FpsLimit; label: string }[] = [
  { value: 0, label: '原帧率' },
  { value: 60, label: '60 fps' },
  { value: 30, label: '30 fps' },
  { value: 24, label: '24 fps' },
  { value: 15, label: '15 fps' },
]

const AUDIO_OPTIONS: { value: AudioMode; label: string; hint: string }[] = [
  { value: 'copy', label: '原音轨', hint: '不重编码' },
  { value: '128k', label: '128k', hint: '高清立体声' },
  { value: '96k', label: '96k', hint: '标准均衡' },
  { value: '64k', label: '64k', hint: '单声道省体积' },
  { value: 'mute', label: '静音', hint: '移除音轨' },
]

export default function VideoCompressTool() {
  const [probe, setProbe] = useState<VideoProbeInfo | null>(null)
  const [probing, setProbing] = useState(false)
  const [config, setConfig] = useState<VideoCompressConfig>(DEFAULT_COMPRESS_CONFIG)

  const [compressing, setCompressing] = useState(false)
  const [progress, setProgress] = useState<CompressProgress | null>(null)
  const [results, setResults] = useState<CompressResult[]>([])
  const [activeResultId, setActiveResultId] = useState<string | null>(null)
  const [previewSource, setPreviewSource] = useState<'original' | 'compressed'>('original')

  const videoRef = useRef<HTMLVideoElement>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const probeRef = useRef(probe)
  probeRef.current = probe
  const resultsRef = useRef(results)
  resultsRef.current = results

  const webCodecsReady = useMemo(() => supportsWebCodecs(), [])

  // 组件卸载时释放所有 ObjectURL 并中止进行中的任务
  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      if (probeRef.current) URL.revokeObjectURL(probeRef.current.url)
      resultsRef.current.forEach((r) => URL.revokeObjectURL(r.url))
    }
  }, [])

  const updateConfig = useCallback(
    <K extends keyof VideoCompressConfig>(key: K, value: VideoCompressConfig[K]) => {
      setConfig((prev) => ({ ...prev, [key]: value }))
    },
    [],
  )

  // 加载新视频并初始化推荐参数
  const handleSelectFiles = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    if (compressing) {
      toast.warning('请先等待当前压缩完成或取消任务')
      return
    }

    setProbing(true)
    try {
      const info = await probeVideoFile(file)

      // 释放旧资源
      if (probeRef.current) URL.revokeObjectURL(probeRef.current.url)
      resultsRef.current.forEach((r) => URL.revokeObjectURL(r.url))

      setProbe(info)
      setResults([])
      setActiveResultId(null)
      setPreviewSource('original')
      setProgress(null)

      // 根据原视频体积与码率智能初始化默认目标大小与自定义码率
      const sizeMb = info.size / (1024 * 1024)
      const smartTargetMb =
        sizeMb > 30
          ? Math.min(25, Math.max(5, Math.round(sizeMb * 0.35)))
          : sizeMb > 10
            ? Math.max(2, Math.round(sizeMb * 0.45 * 10) / 10)
            : Math.max(1, Math.round(sizeMb * 0.5 * 10) / 10)

      const estKbps = Math.round(info.estimatedBitrateBps / 1000)
      const smartCustomKbps = Math.max(300, Math.min(4000, Math.round(estKbps * 0.45 / 50) * 50))
      const shortSide = Math.min(info.width, info.height)
      const smartMaxRes: ResolutionLimit = shortSide > 1080 ? 1080 : shortSide > 720 ? 720 : 0

      setConfig((prev) => ({
        ...prev,
        targetSizeMb: smartTargetMb,
        customVideoBitrateKbps: smartCustomKbps,
        maxResolution: smartMaxRes,
        audioMode: info.hasAudio ? '96k' : 'mute',
        trimEnabled: false,
        trimStart: 0,
        trimEnd: Math.round(info.duration * 10) / 10,
      }))

      toast.success(`已载入视频：${file.name}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '读取视频信息失败')
    } finally {
      setProbing(false)
    }
  }, [compressing])

  // 清空当前视频
  const handleClear = useCallback(() => {
    abortRef.current?.abort()
    if (probeRef.current) URL.revokeObjectURL(probeRef.current.url)
    resultsRef.current.forEach((r) => URL.revokeObjectURL(r.url))
    setProbe(null)
    setResults([])
    setActiveResultId(null)
    setPreviewSource('original')
    setProgress(null)
    setCompressing(false)
  }, [])

  // 实时计算码率与体积预估规划
  const plan = useMemo(() => {
    if (!probe) return null
    return calculateBitratePlan(probe, config)
  }, [probe, config])

  const activeResult = useMemo(
    () => results.find((r) => r.id === activeResultId) ?? null,
    [results, activeResultId],
  )

  // 当前预览播放器地址
  const currentVideoSrc =
    previewSource === 'compressed' && activeResult ? activeResult.url : (probe?.url ?? '')

  // 自定义码率滑块动态上限（方便高压也方便高清）
  const customBitrateMaxKbps = useMemo(() => {
    if (!probe) return 8000
    const srcKbps = Math.ceil(probe.estimatedBitrateBps / 1000 / 200) * 200
    return Math.max(4000, Math.min(16000, srcKbps))
  }, [probe])

  // 执行压缩
  const handleStartCompress = useCallback(async () => {
    if (!probe || !plan || compressing) return

    const controller = new AbortController()
    abortRef.current = controller
    setCompressing(true)
    setProgress({
      stage: 'preparing',
      ratio: 0,
      processedSec: 0,
      elapsedMs: 0,
      etaMs: null,
      engine: webCodecsReady ? 'webcodecs' : 'mediarecorder',
    })

    try {
      const result = await compressVideo(probe, config, plan, (p) => setProgress(p), controller.signal)
      setResults((prev) => [result, ...prev])
      setActiveResultId(result.id)
      setPreviewSource('compressed')

      if (result.savingPercent > 0) {
        toast.success(
          `压缩完成！体积从 ${formatBytes(result.originalSize)} 降至 ${formatBytes(result.size)}（节省 ${result.savingPercent.toFixed(1)}%）`,
        )
      } else {
        toast.info(`处理完成，输出体积 ${formatBytes(result.size)}（可调低码率或分辨率以进一步瘦身）`)
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        toast.info('已取消压缩')
      } else {
        toast.error(err instanceof Error ? err.message : '视频压缩失败，请尝试切换输出格式或降低分辨率')
      }
    } finally {
      abortRef.current = null
      setCompressing(false)
    }
  }, [probe, plan, compressing, config, webCodecsReady])

  const handleCancel = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const handleRemoveResult = useCallback(
    (id: string) => {
      setResults((prev) => {
        const target = prev.find((r) => r.id === id)
        if (target) URL.revokeObjectURL(target.url)
        const next = prev.filter((r) => r.id !== id)
        if (activeResultId === id) {
          const fallback = next[0]?.id ?? null
          setActiveResultId(fallback)
          if (!fallback) setPreviewSource('original')
        }
        return next
      })
    },
    [activeResultId],
  )

  const handleApplyTrimPoint = useCallback(
    (bound: 'start' | 'end') => {
      if (!videoRef.current || !probe) return
      const now = Math.round(videoRef.current.currentTime * 10) / 10
      setConfig((prev) => {
        if (bound === 'start') {
          const nextStart = Math.max(0, Math.min(now, prev.trimEnd - 0.5))
          return { ...prev, trimEnabled: true, trimStart: nextStart }
        }
        const nextEnd = Math.min(probe.duration, Math.max(now, prev.trimStart + 0.5))
        return { ...prev, trimEnabled: true, trimEnd: nextEnd }
      })
    },
    [probe],
  )

  // 当前生效的输出封装格式
  const effectiveContainer: OutputContainer =
    config.mode === 'preset'
      ? (QUALITY_PRESETS.find((p) => p.id === config.presetId)?.container ?? config.container)
      : config.container

  return (
    <ToolShell
      actions={
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium',
              webCodecsReady
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400',
            )}
          >
            <Cpu className="size-3.5" />
            {webCodecsReady ? 'WebCodecs 硬件加速' : 'MediaRecorder 兼容模式'}
          </span>
          {probe && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={compressing}
                onClick={() => replaceInputRef.current?.click()}
              >
                <RefreshCw className="size-3.5" />
                换一个视频
              </Button>
              <Button variant="ghost" size="sm" onClick={handleClear}>
                <Trash2 className="size-3.5" />
                清空
              </Button>
              <input
                ref={replaceInputRef}
                type="file"
                hidden
                accept={VIDEO_ACCEPT}
                onChange={(e) => {
                  if (e.target.files?.length) {
                    void handleSelectFiles(Array.from(e.target.files))
                  }
                  e.target.value = ''
                }}
              />
            </>
          )}
        </div>
      }
    >
      {!probe ? (
        <div className="space-y-6">
          <FileDropzone
            accept={VIDEO_ACCEPT}
            multiple={false}
            onFiles={(files) => void handleSelectFiles(files)}
            title={probing ? '正在读取视频信息…' : '拖放视频文件到这里，或点击选择'}
            hint="支持 MP4、MOV、WebM、MKV 等常见格式 · 100% 浏览器本地硬件加速，绝不上传服务器"
          />

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="bg-card rounded-2xl border p-4">
              <div className="text-primary mb-2 flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="size-4" />
                按目标大小精准瘦身
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                输入微信、Discord 或邮件附件的大小上限（如 8 MB / 15 MB / 25 MB），自动按时长反算最优音视频码率。
              </p>
            </div>
            <div className="bg-card rounded-2xl border p-4">
              <div className="text-primary mb-2 flex items-center gap-2 text-sm font-semibold">
                <Cpu className="size-4" />
                WebCodecs 极速硬编
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                直接调用浏览器原生硬件编解码管线，比传统实时录制或软编快数倍至数十倍，无需下载庞大 WASM 内核。
              </p>
            </div>
            <div className="bg-card rounded-2xl border p-4">
              <div className="text-primary mb-2 flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="size-4" />
                全本地隐私安全
              </div>
              <p className="text-muted-foreground text-xs leading-relaxed">
                视频全程在你的设备内存中处理，支持前后画质播放对比、分辨率/帧率调整、静音去音轨与片段裁剪。
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.95fr)]">
          {/* 左栏：视频信息、双源画质对比播放、裁剪与产出列表 */}
          <div className="space-y-4">
            {/* 原视频参数概览 */}
            <div className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                {probe.posterUrl ? (
                  <img
                    src={probe.posterUrl}
                    alt="视频封面"
                    className="h-11 w-16 shrink-0 rounded-lg border object-cover"
                  />
                ) : (
                  <div className="bg-foreground/5 flex h-11 w-16 shrink-0 items-center justify-center rounded-lg border">
                    <Film className="text-muted-foreground size-5" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold" title={probe.file.name}>
                    {probe.file.name}
                  </div>
                  <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums">
                    <span>{formatBytes(probe.size)}</span>
                    <span>·</span>
                    <span>
                      {probe.width}×{probe.height}
                    </span>
                    <span>·</span>
                    <span>{formatDuration(probe.duration)}</span>
                    {probe.fps && (
                      <>
                        <span>·</span>
                        <span>{probe.fps} fps</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{formatBitrate(probe.estimatedBitrateBps)}</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {probe.videoCodec && (
                  <span className="bg-foreground/[0.06] text-foreground/80 rounded-md px-2 py-0.5 font-mono font-medium">
                    {probe.videoCodec}
                  </span>
                )}
                {probe.hasAudio ? (
                  <span className="bg-foreground/[0.06] text-foreground/80 inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono font-medium">
                    <Volume2 className="size-3" />
                    {probe.audioCodec ?? 'AUDIO'}
                  </span>
                ) : (
                  <span className="bg-foreground/[0.06] text-muted-foreground inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium">
                    <VolumeX className="size-3" />
                    无音轨
                  </span>
                )}
              </div>
            </div>

            {/* 压缩结果亮点对比条（有成品时显示） */}
            {activeResult && (
              <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="size-4 shrink-0" />
                      <span>
                        {formatBytes(activeResult.originalSize)}
                        <ArrowRight className="mx-1.5 inline size-3.5" />
                        {formatBytes(activeResult.size)}
                      </span>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-xs font-bold',
                          activeResult.savingPercent > 0
                            ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-500/20 text-amber-700 dark:text-amber-300',
                        )}
                      >
                        {activeResult.savingPercent > 0
                          ? `节省 ${activeResult.savingPercent.toFixed(1)}%`
                          : `变化 ${Math.abs(activeResult.savingPercent).toFixed(1)}%`}
                      </span>
                    </div>
                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <span>{activeResult.summary}</span>
                      <span>·</span>
                      <span>实际码率 {formatBitrate(activeResult.actualBitrateBps)}</span>
                      <span>·</span>
                      <span>耗时 {formatElapsed(activeResult.elapsedMs)}</span>
                      <span>·</span>
                      <span>{activeResult.engine === 'webcodecs' ? 'WebCodecs 硬编' : 'MediaRecorder 兼容'}</span>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => downloadBlob(activeResult.blob, activeResult.fileName)}
                  >
                    <Download className="size-4" />
                    下载压缩视频
                  </Button>
                </div>
              </div>
            )}

            {/* 视频播放器（支持原片 vs 成品快速切换） */}
            <div className="bg-card overflow-hidden rounded-2xl border">
              {activeResult && (
                <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
                  <span className="text-muted-foreground text-xs font-medium">画面试播对比</span>
                  <div className="w-56">
                    <Segmented
                      size="sm"
                      value={previewSource}
                      onChange={setPreviewSource}
                      options={[
                        { value: 'original', label: `原视频 (${formatBytes(probe.size)})` },
                        { value: 'compressed', label: `压缩后 (${formatBytes(activeResult.size)})` },
                      ]}
                    />
                  </div>
                </div>
              )}
              <div className="relative flex aspect-video items-center justify-center bg-black/95">
                <video
                  ref={videoRef}
                  key={currentVideoSrc}
                  src={currentVideoSrc}
                  controls
                  playsInline
                  className="max-h-[420px] w-full object-contain"
                />
              </div>
            </div>

            {/* 可选时间段裁剪面板 */}
            <div className="bg-card rounded-2xl border p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Scissors className="text-primary size-4" />
                  <div>
                    <div className="text-sm font-medium">仅压缩指定时间段（裁剪）</div>
                    <div className="text-muted-foreground text-xs">
                      缩短时长可显著减小体积或提升同等体积下的画面清晰度
                    </div>
                  </div>
                </div>
                <Switch
                  checked={config.trimEnabled}
                  label="开启时间段裁剪"
                  onChange={(checked) => updateConfig('trimEnabled', checked)}
                />
              </div>

              {config.trimEnabled && (
                <div className="mt-4 space-y-3 border-t pt-3.5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">开始时间（秒）</span>
                        <button
                          type="button"
                          onClick={() => handleApplyTrimPoint('start')}
                          className="text-primary hover:underline"
                        >
                          设为当前播放点
                        </button>
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, config.trimEnd - 0.5)}
                        step={0.1}
                        value={config.trimStart}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v)) {
                            updateConfig('trimStart', Math.max(0, Math.min(v, config.trimEnd - 0.5)))
                          }
                        }}
                        className="bg-background focus:border-primary w-full rounded-xl border px-3 py-1.5 font-mono text-sm outline-none"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">结束时间（秒）</span>
                        <button
                          type="button"
                          onClick={() => handleApplyTrimPoint('end')}
                          className="text-primary hover:underline"
                        >
                          设为当前播放点
                        </button>
                      </div>
                      <input
                        type="number"
                        min={Math.min(probe.duration, config.trimStart + 0.5)}
                        max={Math.round(probe.duration * 10) / 10}
                        step={0.1}
                        value={config.trimEnd}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v)) {
                            updateConfig(
                              'trimEnd',
                              Math.min(probe.duration, Math.max(v, config.trimStart + 0.5)),
                            )
                          }
                        }}
                        className="bg-background focus:border-primary w-full rounded-xl border px-3 py-1.5 font-mono text-sm outline-none"
                      />
                    </div>
                  </div>
                  <div className="text-muted-foreground flex items-center justify-between text-xs">
                    <span>
                      裁剪区间：{formatDuration(config.trimStart)} – {formatDuration(config.trimEnd)}
                    </span>
                    <span className="text-foreground font-mono font-medium">
                      输出时长 {formatDuration(Math.max(0, config.trimEnd - config.trimStart))}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* 多次压缩版本对比历史 */}
            {results.length > 0 && (
              <div className="bg-card rounded-2xl border p-4">
                <div className="mb-3 flex items-center justify-between">
                  <div className="text-sm font-semibold">压缩版本记录（{results.length}）</div>
                  <span className="text-muted-foreground text-xs">点击可切换上方播放器对比画质</span>
                </div>
                <div className="space-y-2">
                  {results.map((item) => {
                    const selected = item.id === activeResultId
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          setActiveResultId(item.id)
                          setPreviewSource('compressed')
                        }}
                        className={cn(
                          'flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition-colors',
                          selected
                            ? 'border-primary/50 bg-primary/[0.06]'
                            : 'hover:bg-foreground/[0.03]',
                        )}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 text-sm font-medium">
                            <span className="font-mono">{formatBytes(item.size)}</span>
                            <span
                              className={cn(
                                'rounded-md px-1.5 py-0.5 text-[11px] font-semibold',
                                item.savingPercent > 0
                                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
                              )}
                            >
                              {item.savingPercent > 0
                                ? `-${item.savingPercent.toFixed(1)}%`
                                : `+${Math.abs(item.savingPercent).toFixed(1)}%`}
                            </span>
                            <span className="text-muted-foreground text-xs">
                              {formatElapsed(item.elapsedMs)}
                            </span>
                          </div>
                          <div className="text-muted-foreground truncate text-xs">{item.summary}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation()
                              downloadBlob(item.blob, item.fileName)
                            }}
                          >
                            <Download className="size-3.5" />
                            下载
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleRemoveResult(item.id)
                            }}
                            title="移除此记录"
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 右栏：压缩策略、精细参数与执行面板 */}
          <div className="space-y-4">
            <div className="bg-card space-y-5 rounded-2xl border p-5">
              {/* 压缩模式选择 */}
              <Segmented<CompressMode>
                value={config.mode}
                onChange={(mode) => updateConfig('mode', mode)}
                options={[
                  { value: 'target-size', label: '按目标大小', icon: <HardDrive /> },
                  { value: 'preset', label: '画质预设', icon: <Sparkles /> },
                  { value: 'custom', label: '自定义', icon: <Sliders /> },
                ]}
              />

              {/* 模式一：按目标大小 */}
              {config.mode === 'target-size' && (
                <div className="space-y-4">
                  <Field
                    label="目标文件大小（MB）"
                    value={`原视频 ${(probe.size / (1024 * 1024)).toFixed(1)} MB`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0.5}
                        max={2048}
                        step={0.5}
                        value={config.targetSizeMb}
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v) && v >= 0.5) {
                            updateConfig('targetSizeMb', v)
                          }
                        }}
                        className="bg-background focus:border-primary w-28 rounded-xl border px-3 py-2 font-mono text-base font-semibold outline-none"
                      />
                      <span className="text-muted-foreground text-sm font-medium">MB</span>
                      <div className="ml-auto flex gap-1.5">
                        {[0.5, 0.3].map((ratio) => {
                          const mb = Math.max(
                            0.5,
                            Math.round((probe.size / (1024 * 1024)) * ratio * 10) / 10,
                          )
                          return (
                            <button
                              key={ratio}
                              type="button"
                              onClick={() => updateConfig('targetSizeMb', mb)}
                              className="bg-foreground/[0.06] hover:bg-foreground/10 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
                            >
                              压至 {Math.round(ratio * 100)}%
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="mt-2.5 grid grid-cols-3 gap-2">
                      {TARGET_SIZE_PRESETS.map((preset) => {
                        const active = Math.abs(config.targetSizeMb - preset.mb) < 0.01
                        return (
                          <button
                            key={preset.mb}
                            type="button"
                            onClick={() => updateConfig('targetSizeMb', preset.mb)}
                            className={cn(
                              'rounded-xl border px-2.5 py-2 text-left transition-all',
                              active
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'hover:border-primary/40 hover:bg-foreground/[0.02]',
                            )}
                          >
                            <div className="font-mono text-xs font-semibold">{preset.label}</div>
                            <div className="text-muted-foreground mt-0.5 text-[11px]">{preset.hint}</div>
                          </button>
                        )
                      })}
                    </div>
                  </Field>
                </div>
              )}

              {/* 模式二：画质预设 */}
              {config.mode === 'preset' && (
                <div className="space-y-2">
                  {QUALITY_PRESETS.map((preset) => {
                    const active = config.presetId === preset.id
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => updateConfig('presetId', preset.id)}
                        className={cn(
                          'flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-all',
                          active
                            ? 'border-primary bg-primary/[0.08]'
                            : 'hover:border-primary/40 hover:bg-foreground/[0.02]',
                        )}
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 text-sm font-semibold">
                            <span>{preset.name}</span>
                            <span className="bg-primary/15 text-primary rounded-md px-1.5 py-0.5 text-[11px] font-medium">
                              {preset.badge}
                            </span>
                          </div>
                          <div className="text-muted-foreground text-xs">{preset.description}</div>
                        </div>
                        <span className="text-muted-foreground shrink-0 font-mono text-[11px] uppercase">
                          {preset.container}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}

              {/* 模式三：自定义视频码率 */}
              {config.mode === 'custom' && (
                <Field
                  label="视频目标码率"
                  value={formatBitrate(config.customVideoBitrateKbps * 1000)}
                >
                  <Slider
                    value={Math.min(config.customVideoBitrateKbps, customBitrateMaxKbps)}
                    onChange={(v) => updateConfig('customVideoBitrateKbps', v)}
                    min={200}
                    max={customBitrateMaxKbps}
                    step={50}
                  />
                  <div className="text-muted-foreground flex justify-between text-[11px]">
                    <span>200 kbps（极小）</span>
                    <span>{formatBitrate(customBitrateMaxKbps * 1000)}（高画质）</span>
                  </div>
                </Field>
              )}

              {/* 目标大小与自定义模式共享的分辨率/帧率/格式/音频精细调优 */}
              {config.mode !== 'preset' && (
                <div className="space-y-4 border-t pt-4">
                  <Field
                    label="最大分辨率（短边）"
                    value={plan ? `${plan.outputWidth}×${plan.outputHeight}` : ''}
                  >
                    <div className="grid grid-cols-5 gap-1.5">
                      {RESOLUTION_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateConfig('maxResolution', opt.value)}
                          className={cn(
                            'rounded-lg border py-1.5 text-xs font-medium transition-colors',
                            config.maxResolution === opt.value
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]',
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </Field>

                  <Field label="帧率上限" value={plan?.outputFps ? `${plan.outputFps} fps` : '保持原帧率'}>
                    <div className="grid grid-cols-5 gap-1.5">
                      {FPS_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateConfig('maxFps', opt.value)}
                          className={cn(
                            'rounded-lg border py-1.5 text-xs font-medium transition-colors',
                            config.maxFps === opt.value
                              ? 'border-primary bg-primary/10 text-primary'
                              : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]',
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </Field>

                  <Field label="音频处理">
                    <div className="grid grid-cols-5 gap-1.5">
                      {AUDIO_OPTIONS.map((opt) => {
                        const disabled = !probe.hasAudio && opt.value !== 'mute'
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={disabled}
                            onClick={() => updateConfig('audioMode', opt.value)}
                            title={opt.hint}
                            className={cn(
                              'rounded-lg border py-1.5 text-xs font-medium transition-colors',
                              config.audioMode === opt.value
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04]',
                              disabled && 'cursor-not-allowed opacity-40',
                            )}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>
                  </Field>

                  <Field label="输出格式">
                    <Segmented<OutputContainer>
                      size="sm"
                      value={config.container}
                      onChange={(c) => updateConfig('container', c)}
                      options={[
                        { value: 'mp4', label: 'MP4（H.264 通用兼容）' },
                        { value: 'webm', label: 'WebM（VP9 更高压缩）' },
                      ]}
                    />
                  </Field>
                </div>
              )}

              {/* MP4 FastStart 开关 */}
              {effectiveContainer === 'mp4' && (
                <div className="flex items-center justify-between gap-3 border-t pt-3.5">
                  <div>
                    <div className="text-xs font-medium">MP4 流式秒播优化（FastStart）</div>
                    <div className="text-muted-foreground text-[11px]">
                      将索引写入文件头部，网页与社交软件无需下载完即可秒开播放
                    </div>
                  </div>
                  <Switch
                    checked={config.fastStart}
                    label="MP4 FastStart"
                    onChange={(v) => updateConfig('fastStart', v)}
                  />
                </div>
              )}
            </div>

            {/* 压缩前实时预估面板 */}
            {plan && (
              <div className="bg-card space-y-3 rounded-2xl border p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Gauge className="text-primary size-4" />
                    压缩前实时预估
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-2 py-0.5 font-mono text-xs font-semibold',
                      plan.estimatedSavingPercent > 0
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
                    )}
                  >
                    {plan.estimatedSavingPercent > 0
                      ? `预计节省 ${plan.estimatedSavingPercent.toFixed(1)}%`
                      : `预计增大 ${Math.abs(plan.estimatedSavingPercent).toFixed(1)}%`}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="bg-foreground/[0.03] rounded-xl px-3 py-2">
                    <div className="text-muted-foreground">预估体积</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold">
                      ~{formatBytes(plan.estimatedBytes)}
                    </div>
                  </div>
                  <div className="bg-foreground/[0.03] rounded-xl px-3 py-2">
                    <div className="text-muted-foreground">规划视频码率</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold">
                      {formatBitrate(plan.videoBitrateBps)}
                    </div>
                  </div>
                  <div className="bg-foreground/[0.03] rounded-xl px-3 py-2">
                    <div className="text-muted-foreground">输出尺寸 · 帧率</div>
                    <div className="mt-0.5 font-mono text-xs font-medium">
                      {plan.outputWidth}×{plan.outputHeight} ·{' '}
                      {plan.outputFps ? `${plan.outputFps}fps` : '原帧率'}
                    </div>
                  </div>
                  <div className="bg-foreground/[0.03] rounded-xl px-3 py-2">
                    <div className="text-muted-foreground">音频 · 时长</div>
                    <div className="mt-0.5 font-mono text-xs font-medium">
                      {plan.audioMute
                        ? '静音'
                        : plan.audioCopy
                          ? '原音轨'
                          : `${Math.round(plan.audioBitrateBps / 1000)} kbps`}{' '}
                      · {formatDuration(plan.effectiveDurationSec)}
                    </div>
                  </div>
                </div>

                {plan.warningText && (
                  <div
                    className={cn(
                      'flex items-start gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed',
                      plan.feasibility === 'extreme' || plan.feasibility === 'larger'
                        ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
                    )}
                  >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>{plan.warningText}</span>
                  </div>
                )}

                {/* 进度条与主操作按钮 */}
                {compressing && progress ? (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Loader2 className="text-primary size-3.5 animate-spin" />
                        {progress.stage === 'preparing'
                          ? '正在初始化硬件编码器…'
                          : progress.stage === 'finalizing'
                            ? '正在封装输出文件…'
                            : '正在压缩视频…'}
                      </span>
                      <span className="font-mono font-semibold tabular-nums">
                        {Math.round(progress.ratio * 100)}%
                      </span>
                    </div>
                    <div className="bg-foreground/10 h-2.5 w-full overflow-hidden rounded-full">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[var(--primary)] to-[var(--accent)] transition-all duration-150"
                        style={{ width: `${Math.max(3, Math.round(progress.ratio * 100))}%` }}
                      />
                    </div>
                    <div className="text-muted-foreground flex items-center justify-between text-[11px] tabular-nums">
                      <span>
                        已耗时 {formatElapsed(progress.elapsedMs)}
                        {progress.etaMs !== null && progress.etaMs > 0
                          ? ` · 预计剩余 ${formatElapsed(progress.etaMs)}`
                          : ''}
                      </span>
                      <span>
                        {progress.engine === 'webcodecs' ? 'WebCodecs 硬编' : 'MediaRecorder 兼容'}
                      </span>
                    </div>
                    <Button variant="outline" className="w-full" onClick={handleCancel}>
                      <X className="size-4" />
                      取消压缩
                    </Button>
                  </div>
                ) : (
                  <Button className="w-full" size="lg" onClick={() => void handleStartCompress()}>
                    <Minimize2 className="size-4" />
                    开始压缩视频
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </ToolShell>
  )
}
