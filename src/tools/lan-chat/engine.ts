import hljs from 'highlight.js/lib/common'
import QRCode from 'qrcode'
import type { ChatMessage } from './types'

/** 生成 6 位安全随机数字房间码 */
export function randomSixDigitRoom(): string {
  const arr = new Uint32Array(1)
  crypto.getRandomValues(arr)
  return String(100000 + (arr[0] % 900000))
}

/** 格式化消息时刻 HH:mm:ss */
export function formatChatTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 生成用于引用回复的简短预览文案 */
export function getMessagePreview(msg: ChatMessage): string {
  if (msg.kind === 'image') return `[图片] ${msg.text || '图片消息'}`
  if (msg.kind === 'code') {
    const firstLine = msg.text.split('\n')[0]?.trim() || ''
    return `[代码 · ${msg.language || 'code'}] ${firstLine.slice(0, 50)}`
  }
  return msg.text.replace(/\s+/g, ' ').trim().slice(0, 60)
}

/** 自动识别 Markdown 三反引号代码围栏 ```lang ... ``` */
export function parseFencedCode(raw: string): { isCode: boolean; language: string; code: string } | null {
  const trimmed = raw.trim()
  const m = /^```([a-z0-9_+-]*)\r?\n([\s\S]+?)\r?\n```$/i.exec(trimmed)
  if (!m) return null
  return {
    isCode: true,
    language: m[1]?.toLowerCase() || 'plaintext',
    code: m[2],
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 使用 highlight.js 对代码块做安全语法高亮 */
export function highlightCodeHtml(code: string, language?: string): string {
  try {
    if (language && language !== 'plaintext' && hljs.getLanguage(language)) {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value
    }
    if (!language) {
      return hljs.highlightAuto(code).value
    }
  } catch {
    // 忽略高亮异常，降级为转义纯文本
  }
  return escapeHtml(code)
}

/** 生成扫码加入房间的高清二维码 DataURL */
export async function buildRoomQrDataUrl(inviteUrl: string): Promise<string> {
  return QRCode.toDataURL(inviteUrl, {
    width: 240,
    margin: 2,
    color: { dark: '#0f172a', light: '#ffffff' },
  })
}

/** 将当前临时对话导出为 Markdown（供用户关闭前主动本地留存） */
export function exportChatAsMarkdown(roomLabel: string, messages: ChatMessage[]): string {
  const lines = [
    `# 轻匣局域网临时聊天记录`,
    '',
    `- **房间**：${roomLabel}`,
    `- **导出时间**：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `- **消息条数**：${messages.filter((m) => m.kind !== 'system').length}`,
    '',
    '---',
    '',
  ]

  for (const m of messages) {
    if (m.kind === 'system') continue
    const t = formatChatTime(m.timestamp)
    lines.push(`### ${m.fromName}  \`${t}\``)
    if (m.replyTo) {
      lines.push(`> 回复 **${m.replyTo.fromName}**：${m.replyTo.preview}`)
      lines.push('')
    }
    if (m.kind === 'code') {
      lines.push(`\`\`\`${m.language || ''}`)
      lines.push(m.text)
      lines.push('```')
    } else if (m.kind === 'image') {
      lines.push(`*[图片消息：${m.text || '未命名图片'} (${m.imageWidth || '?'}×${m.imageHeight || '?'})]*`)
    } else {
      lines.push(m.text)
    }
    lines.push('')
  }

  return lines.join('\n')
}
