import type {
  SavedWebDavProfile,
  WebDavConnection,
  WebDavEntry,
  WebDavTestResult,
} from './types'

const STORAGE_KEY = 'litebox:webdav-profiles:v1'

const PROPFIND_ALL_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>'

/** UTF-8 安全的 Base64 编码 */
function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/** 构造 Basic Authorization 请求头 */
function buildBasicAuth(username: string, password: string): string | null {
  if (!username && !password) return null
  return `Basic ${encodeUtf8Base64(`${username}:${password}`)}`
}

/** 规范化相对目录路径（以 / 开头，根目录为 /，非根目录去掉尾部 /） */
export function normalizeRemotePath(input: string): string {
  const cleaned = String(input || '/')
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .trim()
  if (!cleaned || cleaned === '/') return '/'
  const withLead = cleaned.startsWith('/') ? cleaned : `/${cleaned}`
  return withLead.length > 1 ? withLead.replace(/\/+$/, '') : '/'
}

/** 拼接父目录与文件名 */
export function joinRemotePath(dir: string, name: string): string {
  const cleanDir = normalizeRemotePath(dir)
  const cleanName = name.replace(/^\/+|\/+$/g, '')
  if (!cleanName) return cleanDir
  return cleanDir === '/' ? `/${cleanName}` : `${cleanDir}/${cleanName}`
}

/** 将 WebDAV 根地址与相对路径拼接为完整 URL（直连模式使用） */
function buildDirectUrl(baseUrl: string, remotePath: string, trailingSlash = false): string {
  const base = new URL(baseUrl.trim())
  const basePath = base.pathname.replace(/\/+$/, '')
  const rel = normalizeRemotePath(remotePath).replace(/^\/+/, '')
  const segments = rel
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
  let joined = `${basePath}/${segments.join('/')}`.replace(/\/{2,}/g, '/')
  if (!joined.startsWith('/')) joined = `/${joined}`
  if (trailingSlash && !joined.endsWith('/')) joined += '/'
  base.pathname = joined
  base.search = ''
  base.hash = ''
  return base.toString()
}

/** 解码路径段（容错非法百分号编码） */
function safeDecodePathname(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => {
      try {
        return decodeURIComponent(seg)
      } catch {
        return seg
      }
    })
    .join('/')
}

/** 查找某个元素下指定 localName 的第一个子/后代元素（兼容任意 XML 命名空间前缀） */
function findFirstByLocalName(root: Element | Document, localName: string): Element | null {
  const lower = localName.toLowerCase()
  const list = root.getElementsByTagNameNS('*', localName)
  if (list.length > 0) return list[0]
  const all = root.getElementsByTagName('*')
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName.toLowerCase() === lower) return all[i]
  }
  return null
}

/** 查找指定 localName 的全部元素（兼容任意 XML 命名空间前缀） */
function findAllByLocalName(root: Element | Document, localName: string): Element[] {
  const list = root.getElementsByTagNameNS('*', localName)
  if (list.length > 0) return Array.from(list)
  const lower = localName.toLowerCase()
  const result: Element[] = []
  const all = root.getElementsByTagName('*')
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName.toLowerCase() === lower) result.push(all[i])
  }
  return result
}

/**
 * 解析标准 RFC 4918 WebDAV Multi-Status XML 响应
 * 自动兼容 D: / d: / 无前缀等不同命名空间实现，过滤当前目录自身条目
 */
export function parseMultiStatusXml(
  xmlText: string,
  baseUrl: string,
  currentDirPath: string,
): WebDavEntry[] {
  const parser = new DOMParser()
  const doc = parser.parseFromString(xmlText, 'application/xml')
  const parseErr = doc.querySelector('parsererror')
  if (parseErr) {
    throw new Error('服务端返回的 WebDAV XML 目录数据格式异常，请确认地址是否为有效 WebDAV 入口')
  }

  const baseParsed = new URL(baseUrl.trim())
  const baseRootPath = safeDecodePathname(baseParsed.pathname).replace(/\/+$/, '')
  const currentNorm = normalizeRemotePath(currentDirPath)

  const responseNodes = findAllByLocalName(doc, 'response')
  const entries: WebDavEntry[] = []

  for (const node of responseNodes) {
    const hrefEl = findFirstByLocalName(node, 'href')
    const rawHref = hrefEl?.textContent?.trim()
    if (!rawHref) continue

    let hrefPathname: string
    try {
      hrefPathname = safeDecodePathname(new URL(rawHref, baseParsed).pathname)
    } catch {
      hrefPathname = safeDecodePathname(rawHref)
    }

    // 剥离 WebDAV 根路径前缀，得到相对根路径
    let relPath = hrefPathname
    if (baseRootPath && relPath.startsWith(baseRootPath)) {
      relPath = relPath.slice(baseRootPath.length)
    }
    const normPath = normalizeRemotePath(relPath)

    // 跳过当前被查询的目录本身
    if (normPath === currentNorm) continue

    // 读取 <propstat> 中状态为 200 的 <prop>（若无则取第一个 prop）
    const propstats = findAllByLocalName(node, 'propstat')
    let propEl: Element | null = null
    for (const ps of propstats) {
      const statusText = findFirstByLocalName(ps, 'status')?.textContent || ''
      if (statusText.includes('200')) {
        propEl = findFirstByLocalName(ps, 'prop')
        break
      }
    }
    if (!propEl) {
      propEl = findFirstByLocalName(node, 'prop')
    }

    const resourceTypeEl = propEl ? findFirstByLocalName(propEl, 'resourcetype') : null
    const hasCollection = Boolean(
      resourceTypeEl && findFirstByLocalName(resourceTypeEl, 'collection'),
    )
    const isDirectory = hasCollection || rawHref.endsWith('/')

    const displayName = propEl ? findFirstByLocalName(propEl, 'displayname')?.textContent?.trim() : ''
    const pathBaseName = normPath.split('/').filter(Boolean).pop() || normPath
    const name = pathBaseName || displayName || normPath

    const sizeRaw = propEl ? findFirstByLocalName(propEl, 'getcontentlength')?.textContent?.trim() : ''
    const size = isDirectory ? 0 : Math.max(0, Number(sizeRaw) || 0)

    const contentType =
      (propEl ? findFirstByLocalName(propEl, 'getcontenttype')?.textContent?.trim() : '') ||
      (isDirectory ? 'inode/directory' : guessMimeFromName(name))

    const lastModRaw =
      (propEl ? findFirstByLocalName(propEl, 'getlastmodified')?.textContent?.trim() : '') || ''
    const parsedTime = lastModRaw ? Date.parse(lastModRaw) : Number.NaN
    const lastModified = Number.isFinite(parsedTime) ? parsedTime : null

    const etag =
      (propEl ? findFirstByLocalName(propEl, 'getetag')?.textContent?.trim() : '')?.replace(
        /^"|"$/g,
        '',
      ) || ''

    entries.push({
      path: normPath,
      name,
      isDirectory,
      size,
      contentType,
      lastModified,
      lastModifiedRaw: lastModRaw,
      etag,
    })
  }

  return entries
}

/** 根据文件扩展名推断常见 MIME 类型 */
export function guessMimeFromName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  const map: Record<string, string> = {
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8',
    markdown: 'text/markdown; charset=utf-8',
    json: 'application/json; charset=utf-8',
    yaml: 'text/yaml; charset=utf-8',
    yml: 'text/yaml; charset=utf-8',
    toml: 'text/plain; charset=utf-8',
    xml: 'application/xml; charset=utf-8',
    csv: 'text/csv; charset=utf-8',
    html: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    ts: 'text/typescript; charset=utf-8',
    tsx: 'text/typescript; charset=utf-8',
    jsx: 'text/javascript; charset=utf-8',
    py: 'text/x-python; charset=utf-8',
    sh: 'text/x-shellscript; charset=utf-8',
    sql: 'text/x-sql; charset=utf-8',
    ini: 'text/plain; charset=utf-8',
    env: 'text/plain; charset=utf-8',
    log: 'text/plain; charset=utf-8',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    pdf: 'application/pdf',
  }
  return map[ext] || 'application/octet-stream'
}

/** 识别文件预览类型 */
export type PreviewKind = 'image' | 'text' | 'audio' | 'video' | 'pdf' | 'none'

const TEXT_EXTS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'yaml',
  'yml',
  'toml',
  'xml',
  'csv',
  'tsv',
  'ini',
  'conf',
  'cfg',
  'env',
  'log',
  'html',
  'htm',
  'css',
  'scss',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'vue',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'h',
  'sh',
  'bash',
  'zsh',
  'sql',
  'dockerfile',
  'gitignore',
])

export function getPreviewKind(entry: WebDavEntry): PreviewKind {
  if (entry.isDirectory) return 'none'
  const mime = entry.contentType.toLowerCase()
  const ext = entry.name.split('.').pop()?.toLowerCase() || ''

  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'].includes(ext)) {
    return 'image'
  }
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v'].includes(ext)) return 'video'
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].includes(ext)) return 'audio'
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('javascript') ||
    TEXT_EXTS.has(ext)
  ) {
    return 'text'
  }
  return 'none'
}

/** 统一调用后端 JSON 代理接口 */
async function proxyJson<T>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.message || `代理请求失败（HTTP ${res.status}）`)
  }
  return data as T
}

/** 统一包装直连网络异常，友好提示 CORS 跨域原因 */
async function directFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error(
        '浏览器直连请求失败（通常是目标 WebDAV 未开启 CORS 跨域或证书不受信任），建议切换为「后端代理模式」',
      )
    }
    throw err
  }
}

/** 1. 测试 WebDAV 连接 */
export async function testWebDavConnection(conn: WebDavConnection): Promise<WebDavTestResult> {
  if (conn.transport === 'proxy') {
    return proxyJson<WebDavTestResult>('/api/webdav/test', {
      baseUrl: conn.baseUrl,
      username: conn.username,
      password: conn.password,
      insecureTls: conn.insecureTls,
    })
  }

  const started = performance.now()
  const auth = buildBasicAuth(conn.username, conn.password)
  const url = buildDirectUrl(conn.baseUrl, '/', true)
  const res = await directFetch(url, {
    method: 'PROPFIND',
    headers: {
      Depth: '0',
      'Content-Type': 'application/xml; charset=utf-8',
      ...(auth ? { Authorization: auth } : {}),
    },
    body: PROPFIND_ALL_BODY,
  })
  const elapsedMs = Math.round(performance.now() - started)
  const ok = res.status === 207 || res.ok
  return {
    ok,
    status: res.status,
    elapsedMs,
    dav: res.headers.get('dav'),
    allow: res.headers.get('allow'),
    message: ok ? '浏览器直连成功' : `WebDAV 返回 HTTP ${res.status} ${res.statusText}`,
  }
}

/** 2. 列出目录内容 */
export async function listWebDavDirectory(
  conn: WebDavConnection,
  remotePath: string,
): Promise<WebDavEntry[]> {
  const normDir = normalizeRemotePath(remotePath)

  if (conn.transport === 'proxy') {
    const data = await proxyJson<{ ok: boolean; xml?: string; message?: string }>(
      '/api/webdav/list',
      {
        baseUrl: conn.baseUrl,
        path: normDir,
        username: conn.username,
        password: conn.password,
        insecureTls: conn.insecureTls,
      },
    )
    if (!data.ok || !data.xml) {
      throw new Error(data.message || '读取目录列表失败')
    }
    return parseMultiStatusXml(data.xml, conn.baseUrl, normDir)
  }

  const auth = buildBasicAuth(conn.username, conn.password)
  const url = buildDirectUrl(conn.baseUrl, normDir, true)
  const res = await directFetch(url, {
    method: 'PROPFIND',
    headers: {
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
      ...(auth ? { Authorization: auth } : {}),
    },
    body: PROPFIND_ALL_BODY,
  })
  if (res.status !== 207 && !res.ok) {
    throw new Error(`读取目录失败（HTTP ${res.status}）`)
  }
  const xml = await res.text()
  return parseMultiStatusXml(xml, conn.baseUrl, normDir)
}

/** 3. 新建文件夹 */
export async function createWebDavDirectory(
  conn: WebDavConnection,
  remotePath: string,
): Promise<void> {
  const norm = normalizeRemotePath(remotePath)
  if (conn.transport === 'proxy') {
    const data = await proxyJson<{ ok: boolean; message?: string }>('/api/webdav/mkdir', {
      baseUrl: conn.baseUrl,
      path: norm,
      username: conn.username,
      password: conn.password,
      insecureTls: conn.insecureTls,
    })
    if (!data.ok) throw new Error(data.message || '新建文件夹失败')
    return
  }

  const auth = buildBasicAuth(conn.username, conn.password)
  const url = buildDirectUrl(conn.baseUrl, norm, true)
  const res = await directFetch(url, {
    method: 'MKCOL',
    headers: auth ? { Authorization: auth } : {},
  })
  if (!res.ok) throw new Error(`新建文件夹失败（HTTP ${res.status}）`)
}

/** 4. 删除文件或文件夹 */
export async function deleteWebDavEntry(
  conn: WebDavConnection,
  remotePath: string,
  isDirectory: boolean,
): Promise<void> {
  const norm = normalizeRemotePath(remotePath)
  if (conn.transport === 'proxy') {
    const data = await proxyJson<{ ok: boolean; message?: string }>('/api/webdav/delete', {
      baseUrl: conn.baseUrl,
      path: norm,
      isDirectory,
      username: conn.username,
      password: conn.password,
      insecureTls: conn.insecureTls,
    })
    if (!data.ok) throw new Error(data.message || '删除失败')
    return
  }

  const auth = buildBasicAuth(conn.username, conn.password)
  const url = buildDirectUrl(conn.baseUrl, norm, isDirectory)
  const res = await directFetch(url, {
    method: 'DELETE',
    headers: auth ? { Authorization: auth } : {},
  })
  if (!res.ok) throw new Error(`删除失败（HTTP ${res.status}）`)
}

/** 5. 重命名或移动条目 */
export async function moveWebDavEntry(
  conn: WebDavConnection,
  fromPath: string,
  toPath: string,
  isDirectory: boolean,
): Promise<void> {
  const normFrom = normalizeRemotePath(fromPath)
  const normTo = normalizeRemotePath(toPath)
  if (conn.transport === 'proxy') {
    const data = await proxyJson<{ ok: boolean; message?: string }>('/api/webdav/move', {
      baseUrl: conn.baseUrl,
      fromPath: normFrom,
      toPath: normTo,
      isDirectory,
      overwrite: false,
      username: conn.username,
      password: conn.password,
      insecureTls: conn.insecureTls,
    })
    if (!data.ok) throw new Error(data.message || '重命名失败')
    return
  }

  const auth = buildBasicAuth(conn.username, conn.password)
  const srcUrl = buildDirectUrl(conn.baseUrl, normFrom, isDirectory)
  const destUrl = buildDirectUrl(conn.baseUrl, normTo, isDirectory)
  const res = await directFetch(srcUrl, {
    method: 'MOVE',
    headers: {
      Destination: destUrl,
      Overwrite: 'F',
      ...(auth ? { Authorization: auth } : {}),
    },
  })
  if (!res.ok) throw new Error(`重命名失败（HTTP ${res.status}）`)
}

/** 6. 下载或预览文件内容（返回 Blob） */
export async function fetchWebDavFileBlob(
  conn: WebDavConnection,
  remotePath: string,
): Promise<{ blob: Blob; contentType: string }> {
  const norm = normalizeRemotePath(remotePath)

  if (conn.transport === 'proxy') {
    const res = await fetch('/api/webdav/download', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: conn.baseUrl,
        path: norm,
        username: conn.username,
        password: conn.password,
        insecureTls: conn.insecureTls,
      }),
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      throw new Error(errData?.message || `获取文件失败（HTTP ${res.status}）`)
    }
    const contentType = res.headers.get('content-type') || 'application/octet-stream'
    const blob = await res.blob()
    return { blob, contentType }
  }

  const auth = buildBasicAuth(conn.username, conn.password)
  const url = buildDirectUrl(conn.baseUrl, norm, false)
  const res = await directFetch(url, {
    method: 'GET',
    headers: auth ? { Authorization: auth } : {},
  })
  if (!res.ok) throw new Error(`获取文件失败（HTTP ${res.status}）`)
  const contentType = res.headers.get('content-type') || 'application/octet-stream'
  const blob = await res.blob()
  return { blob, contentType }
}

/** 7. 上传文件（支持实时进度回调，代理模式走原生二进制流零膨胀） */
export function uploadWebDavFile(
  conn: WebDavConnection,
  remotePath: string,
  content: Blob | File,
  contentType?: string,
  onProgress?: (ratio: number) => void,
): Promise<void> {
  const norm = normalizeRemotePath(remotePath)
  const mime = contentType || content.type || guessMimeFromName(norm)

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()

    if (conn.transport === 'proxy') {
      xhr.open('POST', '/api/webdav/upload', true)
      xhr.withCredentials = true
      const metaHeader = encodeUtf8Base64(
        JSON.stringify({
          baseUrl: conn.baseUrl,
          path: norm,
          username: conn.username,
          password: conn.password,
          insecureTls: conn.insecureTls,
          contentType: mime,
        }),
      )
      xhr.setRequestHeader('X-WebDAV-Meta', metaHeader)
      xhr.setRequestHeader('Content-Type', mime)
    } else {
      const url = buildDirectUrl(conn.baseUrl, norm, false)
      xhr.open('PUT', url, true)
      const auth = buildBasicAuth(conn.username, conn.password)
      if (auth) xhr.setRequestHeader('Authorization', auth)
      xhr.setRequestHeader('Content-Type', mime)
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0 && onProgress) {
        onProgress(Math.min(1, ev.loaded / ev.total))
      }
    }

    xhr.onerror = () => {
      reject(
        new Error(
          conn.transport === 'direct'
            ? '浏览器直连上传被跨域策略拦截或网络中断，建议切换「后端代理模式」'
            : '上传过程中网络连接中断',
        ),
      )
    }

    xhr.onload = () => {
      if (conn.transport === 'proxy') {
        try {
          const data = JSON.parse(xhr.responseText || '{}')
          if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
            onProgress?.(1)
            resolve()
          } else {
            reject(new Error(data?.message || `上传失败（HTTP ${xhr.status}）`))
          }
        } catch {
          reject(new Error(`上传失败（HTTP ${xhr.status}）`))
        }
      } else {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(1)
          resolve()
        } else {
          reject(new Error(`上传失败（HTTP ${xhr.status}）`))
        }
      }
    }

    xhr.send(content)
  })
}

/** 读取本机保存的 WebDAV 连接书签 */
export function loadSavedProfiles(): SavedWebDavProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
  } catch {
    return []
  }
}

/** 保存连接书签到本机（未勾选记住密码时自动剥离密码字段） */
export function saveProfiles(profiles: SavedWebDavProfile[]): void {
  try {
    const sanitized = profiles.map((p) => ({
      ...p,
      password: p.rememberPassword ? p.password : '',
    }))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized))
  } catch {
    // 忽略隐私模式存储限制
  }
}
