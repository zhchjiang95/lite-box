import { PlugZap } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'api-tester',
  name: 'API 与 WSS 接口测试',
  description:
    '轻量全能 HTTP/HTTPS 与 WS/WSS 接口调试工具，支持浏览器直连与后端跨域代理、WSS 连通性与 TLS 证书深度诊断、心跳保活、JSON/Hex 实时收发及 cURL 生成',
  category: 'dev',
  icon: PlugZap,
  keywords: [
    'api',
    'api-tester',
    'postman',
    'http',
    'https',
    'rest',
    'websocket',
    'ws',
    'wss',
    'curl',
    '接口测试',
    '接口调试',
    '连通性测试',
    '长连接',
    '证书探测',
    '跨域代理',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
