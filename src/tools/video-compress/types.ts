/** 压缩策略模式 */
export type CompressMode = 'target-size' | 'preset' | 'custom'

/** 输出封装格式 */
export type OutputContainer = 'mp4' | 'webm'

/** 最大分辨率上限（短边像素，0 表示保持原始分辨率） */
export type ResolutionLimit = 0 | 1080 | 720 | 480 | 360

/** 帧率上限（0 表示保持原始帧率） */
export type FpsLimit = 0 | 60 | 30 | 24 | 15

/** 音频处理策略 */
export type AudioMode = 'copy' | '128k' | '96k' | '64k' | 'mute'

/** 使用的压缩引擎类型 */
export type CompressEngineType = 'webcodecs' | 'mediarecorder'

/** 原视频探测信息 */
export interface VideoProbeInfo {
  file: File
  url: string
  width: number
  height: number
  duration: number
  size: number
  /** 估算原始总码率（bps） */
  estimatedBitrateBps: number
  /** 原始帧率（若可探测） */
  fps: number | null
  /** 是否含音轨（若可探测，默认 true） */
  hasAudio: boolean
  /** 视频编码器标识（如 avc / hevc / vp9） */
  videoCodec: string | null
  /** 音频编码器标识（如 aac / opus） */
  audioCodec: string | null
  /** 封面缩略图 DataURL */
  posterUrl: string | null
}

/** 压缩配置参数 */
export interface VideoCompressConfig {
  mode: CompressMode
  /** 目标大小（MB），仅在 target-size 模式下生效 */
  targetSizeMb: number
  /** 当前选中的场景预设 ID（preset 模式下使用） */
  presetId: string
  /** 输出封装格式 */
  container: OutputContainer
  /** 最大短边分辨率限制（0 = 原分辨率） */
  maxResolution: ResolutionLimit
  /** 帧率上限（0 = 原帧率） */
  maxFps: FpsLimit
  /** 自定义模式视频目标码率（kbps） */
  customVideoBitrateKbps: number
  /** 音频处理方式 */
  audioMode: AudioMode
  /** 是否开启时间段裁剪 */
  trimEnabled: boolean
  /** 裁剪起点（秒） */
  trimStart: number
  /** 裁剪终点（秒） */
  trimEnd: number
  /** MP4 FastStart（moov 前置利于网页秒播） */
  fastStart: boolean
}

/** 码率与尺寸规划结果（压缩前实时预估 + 驱动编码器） */
export interface BitratePlan {
  /** 输出宽度（强制偶数对齐） */
  outputWidth: number
  /** 输出高度（强制偶数对齐） */
  outputHeight: number
  /** 输出帧率（undefined 表示保持原帧率） */
  outputFps: number | undefined
  /** 有效输出时长（秒） */
  effectiveDurationSec: number
  /** 视频目标码率（bps） */
  videoBitrateBps: number
  /** 音频目标码率（bps，0 表示无音轨或静音） */
  audioBitrateBps: number
  /** 是否直接拷贝原音轨（不重编码） */
  audioCopy: boolean
  /** 是否静音去除音轨 */
  audioMute: boolean
  /** 预估输出体积（字节） */
  estimatedBytes: number
  /** 预估压缩节省百分比（可为负，表示可能变大） */
  estimatedSavingPercent: number
  /** 合理性提示等级 */
  feasibility: 'ok' | 'tight' | 'extreme' | 'larger'
  /** 提示文案（如有） */
  warningText: string | null
}

/** 压缩实时进度 */
export interface CompressProgress {
  /** 当前阶段 */
  stage: 'preparing' | 'encoding' | 'finalizing'
  /** 进度 0~1 */
  ratio: number
  /** 已处理媒体时长（秒） */
  processedSec: number
  /** 已耗时（毫秒） */
  elapsedMs: number
  /** 预计剩余时间（毫秒，未知时为 null） */
  etaMs: number | null
  /** 当前使用的引擎 */
  engine: CompressEngineType
}

/** 单次压缩产出结果 */
export interface CompressResult {
  id: string
  blob: Blob
  url: string
  fileName: string
  mimeType: string
  container: OutputContainer
  size: number
  originalSize: number
  /** 节省体积百分比（正数表示变小） */
  savingPercent: number
  width: number
  height: number
  durationSec: number
  /** 实际平均总码率（bps） */
  actualBitrateBps: number
  /** 压缩总耗时（毫秒） */
  elapsedMs: number
  /** 所用引擎 */
  engine: CompressEngineType
  /** 参数摘要 */
  summary: string
}

/** 画质/场景预设定义 */
export interface QualityPreset {
  id: string
  name: string
  badge: string
  description: string
  container: OutputContainer
  maxResolution: ResolutionLimit
  maxFps: FpsLimit
  /** 相对原视频码率的比例上限（或基准码率 kbps，取较优者） */
  targetVideoBitrateKbps: number
  audioMode: AudioMode
}

/** 常用目标体积快捷档位（MB） */
export const TARGET_SIZE_PRESETS: { mb: number; label: string; hint: string }[] = [
  { mb: 5, label: '5 MB', hint: '极小附件' },
  { mb: 8, label: '8 MB', hint: 'Discord 免费' },
  { mb: 15, label: '15 MB', hint: '社交分享' },
  { mb: 25, label: '25 MB', hint: '邮件/微信' },
  { mb: 50, label: '50 MB', hint: '高清传输' },
  { mb: 100, label: '100 MB', hint: '长视频大档' },
]

/** 画质与场景预设列表 */
export const QUALITY_PRESETS: QualityPreset[] = [
  {
    id: 'hq-balanced',
    name: '高清均衡',
    badge: '推荐',
    description: '1080p 上限 · 清晰度与体积最佳平衡',
    container: 'mp4',
    maxResolution: 1080,
    maxFps: 30,
    targetVideoBitrateKbps: 2200,
    audioMode: '128k',
  },
  {
    id: 'social-720p',
    name: '社交省流',
    badge: '720p',
    description: '适合微信/钉钉/手机观看，体积锐减 60%+',
    container: 'mp4',
    maxResolution: 720,
    maxFps: 30,
    targetVideoBitrateKbps: 1100,
    audioMode: '96k',
  },
  {
    id: 'ultra-slim',
    name: '极致瘦身',
    badge: '小体积',
    description: '480p · 24fps，最大化压缩占用空间',
    container: 'mp4',
    maxResolution: 480,
    maxFps: 24,
    targetVideoBitrateKbps: 550,
    audioMode: '64k',
  },
  {
    id: 'webm-efficient',
    name: 'WebM 高压缩',
    badge: 'VP9',
    description: 'VP9 + Opus 编码，同等画质体积更小',
    container: 'webm',
    maxResolution: 720,
    maxFps: 30,
    targetVideoBitrateKbps: 850,
    audioMode: '96k',
  },
  {
    id: 'mute-light',
    name: '无声轻量画面',
    badge: '去音轨',
    description: '移除音轨并压缩画面，适合演示录屏与背景视频',
    container: 'mp4',
    maxResolution: 720,
    maxFps: 24,
    targetVideoBitrateKbps: 750,
    audioMode: 'mute',
  },
]

/** 默认压缩配置 */
export const DEFAULT_COMPRESS_CONFIG: VideoCompressConfig = {
  mode: 'target-size',
  targetSizeMb: 15,
  presetId: 'hq-balanced',
  container: 'mp4',
  maxResolution: 720,
  maxFps: 30,
  customVideoBitrateKbps: 1500,
  audioMode: '96k',
  trimEnabled: false,
  trimStart: 0,
  trimEnd: 0,
  fastStart: true,
}
