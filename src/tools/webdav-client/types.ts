/** 连接传输模式 */
export type WebDavTransport = 'proxy' | 'direct'

/** 单个 WebDAV 连接配置 */
export interface WebDavConnection {
  /** 连接名称（用于书签展示） */
  name: string
  /** WebDAV 服务完整根地址（含 http:// 或 https://） */
  baseUrl: string
  /** 用户名（公开匿名服务可留空） */
  username: string
  /** 密码或应用专用密码 */
  password: string
  /** 传输模式：proxy（经由轻匣后端免 CORS）或 direct（浏览器直连） */
  transport: WebDavTransport
  /** 仅管理员代理模式有效：是否忽略自签名 HTTPS 证书 */
  insecureTls?: boolean
}

/** 持久化到本地的连接书签 */
export interface SavedWebDavProfile extends WebDavConnection {
  id: string
  rememberPassword: boolean
  updatedAt: number
}

/** 标准化 WebDAV 目录条目 */
export interface WebDavEntry {
  /** 相对于当前 WebDAV 根地址的规范路径（如 /docs/readme.md） */
  path: string
  /** 文件或文件夹显示名称 */
  name: string
  /** 是否为文件夹 */
  isDirectory: boolean
  /** 文件字节大小（目录为 0） */
  size: number
  /** MIME 类型 */
  contentType: string
  /** 最后修改时间（时间戳 ms，无法解析时为 null） */
  lastModified: number | null
  /** 原始修改时间字符串 */
  lastModifiedRaw: string
  /** ETag */
  etag: string
}

/** 连接测试结果 */
export interface WebDavTestResult {
  ok: boolean
  status: number
  elapsedMs: number
  dav?: string | null
  allow?: string | null
  message: string
}

/** 排序字段 */
export type SortField = 'name' | 'size' | 'lastModified'
export type SortOrder = 'asc' | 'desc'

/** 常见 WebDAV 服务商快捷填表模板 */
export interface WebDavPresetTemplate {
  id: string
  label: string
  baseUrl: string
  hint: string
}

export const WEBDAV_PRESETS: WebDavPresetTemplate[] = [
  {
    id: 'jianguoyun',
    label: '坚果云',
    baseUrl: 'https://dav.jianguoyun.com/dav/',
    hint: '需在坚果云网页端「安全选项 → 第三方应用管理」生成应用密码',
  },
  {
    id: 'alist',
    label: 'Alist / OpenList',
    baseUrl: 'http://192.168.1.100:5244/dav/',
    hint: '默认端口 5244，路径通常为 /dav/，内网地址需管理员账号使用代理模式',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud',
    baseUrl: 'https://your-domain.com/remote.php/dav/files/用户名/',
    hint: '推荐使用「安全 → 设备与会话」中生成的专用应用密码',
  },
  {
    id: 'synology',
    label: '群晖 / 飞牛 NAS',
    baseUrl: 'https://192.168.1.100:5006/',
    hint: '群晖默认 HTTP 5005 / HTTPS 5006；自签名证书可在管理员代理下开启忽略证书校验',
  },
]
