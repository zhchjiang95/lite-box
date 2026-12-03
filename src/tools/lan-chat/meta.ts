import { MessageSquareText } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'lan-chat',
  name: '局域网临时聊天室',
  description:
    '免注册登录，同局域网自动进厅或 6 位房间码扫码开聊；支持文字、代码高亮块、截图/图片直传、引用回复、表情回应与撤回，关闭即焚绝不存数据库',
  category: 'lan',
  icon: MessageSquareText,
  keywords: [
    'lan-chat',
    'chat',
    'room',
    'lan',
    '局域网聊天',
    '临时聊天室',
    '内网聊天',
    '房间码',
    '阅后即焚',
    '代码分享',
    '图片直传',
    '扫码入群',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
