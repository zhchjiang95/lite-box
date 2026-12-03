import { Minimize2 } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'video-compress',
  name: '视频大小压缩',
  description:
    '纯浏览器本地高速压缩视频体积，支持按目标体积（MB）智能反算码率、社交平台/画质预设、分辨率与帧率缩放、MP4/WebM 输出、音轨瘦身/静音与片段裁剪，WebCodecs 硬件加速',
  category: 'media',
  icon: Minimize2,
  keywords: [
    'video compress',
    'compress video',
    'video size',
    'mp4 compress',
    'webm',
    '视频压缩',
    '视频大小压缩',
    '视频瘦身',
    '视频变小',
    '压缩视频体积',
    '目标大小压缩',
    '降低视频码率',
    '微信发视频压缩',
    '视频转码',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
