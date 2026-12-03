import { PhoneCall } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'lan-call',
  name: '局域网语音 / 视频对讲',
  description:
    '两台设备打开网页即可点对点高清语音或视频通话，不消耗外网流量；支持对讲机按住说话 (PTT)、声波实时电平、通话中切屏共享、前后镜头切换、6 位房间码扫码直呼与链路 RTT 遥测',
  category: 'lan',
  icon: PhoneCall,
  keywords: [
    'lan-call',
    'call',
    'voice',
    'video',
    'intercom',
    'walkie-talkie',
    'webrtc',
    '语音通话',
    '视频通话',
    '语音对讲',
    '视频对讲',
    '局域网通话',
    '内网对讲',
    '对讲机',
    '点对点通话',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
