import { Cloud } from 'lucide-react'
import type { ToolMeta } from '@/registry/types'

export default {
  id: 'webdav-client',
  name: 'WebDAV 网盘连接',
  description:
    '直接在网页连接坚果云、Alist、群晖 NAS、Nextcloud 等 WebDAV 服务，支持后端安全代理（免 CORS）与浏览器直连双模式，支持浏览、拖拽上传、下载、新建/重命名/删除及图片/文本在线预览与编辑',
  category: 'file',
  icon: Cloud,
  keywords: [
    'webdav',
    'dav',
    'nas',
    'alist',
    'jianguoyun',
    'nextcloud',
    '网盘',
    '坚果云',
    '群晖',
    '云盘连接',
    '远程文件管理',
    '在线webdav',
  ],
  badge: 'new',
  createdAt: '2026-12-03',
} satisfies ToolMeta
