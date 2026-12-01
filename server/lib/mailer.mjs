/**
 * 轻匣（LiteBox）统一邮件发送引擎（零第三方依赖）
 *
 * 支持 3 种发信驱动（通过 server/config.json -> mail.provider 一键切换）：
 * 1. resend  —— 调用 Resend HTTPS API（推荐自有域名如 notify.fiume.cn，免费 3,000 封/月，无需额外依赖）
 * 2. smtp    —— 自研原生 TLS/STARTTLS SMTP 客户端（直接支持 QQ 域名邮箱 smtp.qq.com:465、腾讯企业邮、163 邮箱、Brevo 等）
 * 3. console —— 本地调试模式（不消耗发信额度，直接在服务端终端打印完整邮件与 6 位验证码）
 *
 * 每次发信结果会自动记录到 SQLite notification_logs 表，便于后续排查退信与通知审计。
 */

import net from 'node:net'
import tls from 'node:tls'
import { serverConfig } from './config.mjs'
import { getDb } from './db.mjs'

/** RFC 2047 UTF-8 Base64 编码邮件头（防止中文主题与发件人名乱码） */
function encodeMimeWord(str) {
  if (/^[\x20-\x7e]*$/.test(str)) return str
  return `=?UTF-8?B?${Buffer.from(str, 'utf8').toString('base64')}?=`
}

/** 构造规范发件人头：Display Name <email@domain> */
function formatFromHeader(fromName, fromEmail) {
  const cleanEmail = String(fromEmail || '').trim()
  const cleanName = String(fromName || '').trim()
  if (!cleanName) return cleanEmail
  return `${encodeMimeWord(cleanName)} <${cleanEmail}>`
}

/** 提取纯邮箱地址（兼容 "Name <a@b.com>" 或 "a@b.com"） */
function extractBareEmail(addr) {
  const m = /<([^>]+)>/.exec(String(addr || ''))
  return (m ? m[1] : String(addr || '')).trim()
}

/** 将 Base64 按 RFC 2045 每 76 字符折行 */
function wrapBase64(str) {
  const b64 = Buffer.from(str, 'utf8').toString('base64')
  return b64.replace(/.{1,76}/g, '$&\r\n').trimEnd()
}

/** HTML 实体转义 */
function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// ============================================================================
// 驱动 1：Resend HTTPS REST API（零依赖 fetch）
// ============================================================================

async function sendViaResend({ to, subject, html, text, fromHeader }) {
  const apiKey = serverConfig.mail.resend.apiKey
  if (!apiKey) {
    throw new Error('未配置 mail.resend.apiKey，请在 server/config.json 中填写 Resend API Key')
  }

  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromHeader,
      to: Array.isArray(to) ? to : [to],
      subject,
      html,
      text,
    }),
    signal: AbortSignal.timeout(15000),
  })

  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    const detail = data?.message || data?.error?.message || `HTTP ${resp.status}`
    throw new Error(`Resend 发信失败：${detail}`)
  }

  return { provider: 'resend', messageId: String(data?.id || '') }
}

// ============================================================================
// 驱动 2：原生零依赖 SMTP 客户端（支持 465 SMTPS 隐式 TLS 与 587 STARTTLS）
// ============================================================================

function createSmtpLineReader(socket) {
  let buffer = ''
  const waiters = []
  let multiLines = []

  const flushError = (err) => {
    while (waiters.length > 0) {
      waiters.shift().reject(err)
    }
  }

  const onData = (chunk) => {
    buffer += chunk.toString('utf8')
    let idx
    while ((idx = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      multiLines.push(line)
      // SMTP 多行响应格式为 "250-..."，结束行为 "250 ..."
      if (/^\d{3}( |$)/.test(line)) {
        const code = Number(line.slice(0, 3))
        const full = multiLines.join('\n')
        multiLines = []
        if (waiters.length > 0) {
          waiters.shift().resolve({ code, text: full })
        }
      }
    }
  }

  socket.on('data', onData)
  socket.on('error', flushError)
  socket.on('close', () => flushError(new Error('SMTP 连接提前关闭')))

  return {
    nextResponse: (timeoutMs = 15000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SMTP 响应超时')), timeoutMs)
        waiters.push({
          resolve: (val) => {
            clearTimeout(timer)
            resolve(val)
          },
          reject: (err) => {
            clearTimeout(timer)
            reject(err)
          },
        })
      }),
    detach: () => {
      socket.off('data', onData)
    },
  }
}

async function sendViaSmtp({ to, subject, html, text, fromHeader, fromEmail }) {
  const cfg = serverConfig.mail.smtp
  if (!cfg.host || !cfg.user || !cfg.pass) {
    throw new Error('SMTP 配置不完整，请在 server/config.json 填写 mail.smtp.host / user / pass（授权码）')
  }

  const recipient = extractBareEmail(Array.isArray(to) ? to[0] : to)
  const sender = extractBareEmail(fromEmail || cfg.user)
  const useImplicitTls = cfg.secure !== false

  let socket = await new Promise((resolve, reject) => {
    const s = useImplicitTls
      ? tls.connect({ host: cfg.host, port: cfg.port || 465, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port || 587 })
    s.setTimeout(15000, () => s.destroy(new Error('连接 SMTP 服务器超时')))
    s.once(useImplicitTls ? 'secureConnect' : 'connect', () => resolve(s))
    s.once('error', reject)
  })

  let reader = createSmtpLineReader(socket)

  const sendCmd = async (cmd, expectedCodes) => {
    socket.write(`${cmd}\r\n`)
    const res = await reader.nextResponse()
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP 异常 (${res.code})：${res.text.split('\n').pop()}`)
    }
    return res
  }

  try {
    // 1. 服务端欢迎语 (220)
    const greeting = await reader.nextResponse()
    if (greeting.code !== 220) {
      throw new Error(`SMTP 握手失败 (${greeting.code})：${greeting.text}`)
    }

    const ehloHost = 'litebox.local'
    await sendCmd(`EHLO ${ehloHost}`, [250])

    // 2. 若使用 587 STARTTLS，升级到加密 TLS 通道
    if (!useImplicitTls) {
      await sendCmd('STARTTLS', [220])
      reader.detach()
      socket = await new Promise((resolve, reject) => {
        const tlsSock = tls.connect({ socket, servername: cfg.host })
        tlsSock.once('secureConnect', () => resolve(tlsSock))
        tlsSock.once('error', reject)
      })
      reader = createSmtpLineReader(socket)
      await sendCmd(`EHLO ${ehloHost}`, [250])
    }

    // 3. AUTH LOGIN（QQ / 163 / 腾讯企业邮 / Outlook 通用）
    await sendCmd('AUTH LOGIN', [334])
    await sendCmd(Buffer.from(cfg.user, 'utf8').toString('base64'), [334])
    await sendCmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), [235])

    // 4. 信封与 MIME 正文
    await sendCmd(`MAIL FROM:<${sender}>`, [250])
    await sendCmd(`RCPT TO:<${recipient}>`, [250, 251])
    await sendCmd('DATA', [354])

    const boundary = `----LiteBox_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${cfg.host}>`
    const mimeLines = [
      `From: ${fromHeader}`,
      `To: <${recipient}>`,
      `Subject: ${encodeMimeWord(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(text || ''),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(html || ''),
      '',
      `--${boundary}--`,
      '.',
    ]

    socket.write(`${mimeLines.join('\r\n')}\r\n`)
    const dataRes = await reader.nextResponse(20000)
    if (dataRes.code !== 250) {
      throw new Error(`SMTP 投递被拒 (${dataRes.code})：${dataRes.text}`)
    }

    socket.write('QUIT\r\n')
    socket.end()
    return { provider: 'smtp', messageId }
  } catch (err) {
    socket.destroy()
    throw err
  }
}

// ============================================================================
// 驱动 3：开发控制台模式（零额度消耗）
// ============================================================================

async function sendViaConsole({ to, subject, text, fromHeader }) {
  const id = `console-${Date.now()}`
  console.log(`\n========== [LiteBox Mail · Console 模式] ==========`)
  console.log(`From:    ${fromHeader}`)
  console.log(`To:      ${to}`)
  console.log(`Subject: ${subject}`)
  console.log(`---------------------------------------------------`)
  console.log(text)
  console.log(`===================================================\n`)
  return { provider: 'console', messageId: id }
}

// ============================================================================
// 统一发信入口与精美 HTML 邮件模板
// ============================================================================

/** 判断邮件驱动是否已配置就绪 */
export function getMailStatus() {
  const cfg = serverConfig.mail
  const provider = cfg.provider
  let configured = false
  if (provider === 'console') {
    configured = true
  } else if (provider === 'resend') {
    configured = Boolean(cfg.resend.apiKey && cfg.fromEmail)
  } else if (provider === 'smtp') {
    configured = Boolean(cfg.smtp.host && cfg.smtp.user && cfg.smtp.pass)
  }
  return {
    provider,
    configured,
    fromEmail: cfg.fromEmail || cfg.smtp.user || '',
    fromName: cfg.fromName || '轻匣 LiteBox',
  }
}

/** 写入发送日志到 SQLite（失败不影响主流程） */
function recordNotificationLog({ userId = null, recipient, kind, subject, provider, status, messageId = '', errorMessage = '' }) {
  const db = getDb()
  if (!db) return
  try {
    db.prepare(
      `INSERT INTO notification_logs
        (user_id, recipient, kind, subject, provider, status, provider_msg_id, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      userId,
      String(recipient),
      String(kind),
      String(subject),
      String(provider),
      String(status),
      String(messageId),
      String(errorMessage).slice(0, 500),
      Date.now(),
    )
  } catch {
    // 忽略日志写入异常
  }
}

/**
 * 统一邮件发送接口（供认证验证码、后续倒数日提醒、平台预警复用）
 */
export async function sendMail({ to, subject, html, text, kind = 'general', userId = null }) {
  const cfg = serverConfig.mail
  const provider = cfg.provider
  const fromEmail = cfg.fromEmail || cfg.smtp.user || 'noreply@localhost'
  const fromHeader = formatFromHeader(cfg.fromName || '轻匣 LiteBox', fromEmail)

  try {
    let result
    if (provider === 'resend') {
      result = await sendViaResend({ to, subject, html, text, fromHeader })
    } else if (provider === 'smtp') {
      result = await sendViaSmtp({ to, subject, html, text, fromHeader, fromEmail })
    } else {
      result = await sendViaConsole({ to, subject, text, fromHeader })
    }

    recordNotificationLog({
      userId,
      recipient: to,
      kind,
      subject,
      provider: result.provider,
      status: 'sent',
      messageId: result.messageId,
    })
    return { ok: true, ...result }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    recordNotificationLog({
      userId,
      recipient: to,
      kind,
      subject,
      provider,
      status: 'failed',
      errorMessage: msg,
    })
    throw err
  }
}

/** 构造通用精简卡片式 HTML 邮件外壳 */
function renderCardLayout({ badge, title, bodyHtml, footerNote }) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#18181b;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #e4e4e7;overflow:hidden;box-shadow:0 8px 24px rgba(0,0,0,0.04);">
    <div style="padding:22px 28px;background:linear-gradient(135deg,#4f46e5,#06b6d4);color:#ffffff;">
      <div style="font-size:12px;opacity:0.88;letter-spacing:1px;">轻匣 · LITEBOX ${badge ? `· ${escHtml(badge)}` : ''}</div>
      <h1 style="margin:8px 0 0;font-size:20px;font-weight:700;line-height:1.35;">${escHtml(title)}</h1>
    </div>
    <div style="padding:26px 28px;font-size:14px;line-height:1.75;color:#27272a;">
      ${bodyHtml}
    </div>
    <div style="padding:14px 28px;background:#fafafa;border-top:1px solid #f4f4f5;font-size:12px;color:#71717a;">
      ${escHtml(footerNote || '此邮件由轻匣自托管服务自动发出，请勿直接回复。')}
    </div>
  </div>
</body>
</html>`
}

/** 发送 6 位邮箱验证码（注册 / 登录 / 重置密码） */
export async function sendVerificationCodeEmail({ to, code, purpose, ttlMinutes = 10 }) {
  const metaMap = {
    register: { label: '邮箱注册验证', subject: `【轻匣】注册验证码：${code}`, desc: '你正在注册轻匣账号，请使用下方 6 位验证码完成验证：' },
    login: { label: '快捷登录验证', subject: `【轻匣】登录验证码：${code}`, desc: '你正在使用邮箱验证码登录轻匣账号，请使用下方验证码：' },
    reset: { label: '重置密码验证', subject: `【轻匣】密码重置验证码：${code}`, desc: '你正在重置轻匣账号密码，请使用下方验证码确认本人操作：' },
  }
  const meta = metaMap[purpose] || metaMap.register

  const html = renderCardLayout({
    badge: meta.label,
    title: meta.label,
    bodyHtml: `
      <p style="margin:0 0 16px;">${escHtml(meta.desc)}</p>
      <div style="margin:20px 0;padding:18px;text-align:center;background:#f4f4f5;border-radius:12px;border:1px dashed #d4d4d8;">
        <span style="font-family:'SFMono-Regular',Consolas,monospace;font-size:32px;font-weight:800;letter-spacing:8px;color:#4f46e5;">${escHtml(code)}</span>
      </div>
      <p style="margin:0;font-size:13px;color:#52525b;">验证码 <strong>${ttlMinutes} 分钟</strong> 内有效，请勿泄露给他人。如非本人操作，忽略此邮件即可。</p>
    `,
  })

  const text = `${meta.desc}\n\n验证码：${code}\n有效期：${ttlMinutes} 分钟。如非本人操作，请忽略此邮件。`
  return sendMail({ to, subject: meta.subject, html, text, kind: `code:${purpose}` })
}

/**
 * 通用业务通知邮件接口（供后续「倒数日提醒」「平台预警消息」与管理员测试邮件直接调用）
 */
export async function sendNotificationEmail({
  to,
  title,
  summary,
  lines = [],
  badge = '消息提醒',
  actionUrl = '',
  actionText = '前往查看',
  kind = 'notification',
  userId = null,
}) {
  const rowsHtml = lines
    .filter(Boolean)
    .map((line) => `<li style="margin:4px 0;">${escHtml(line)}</li>`)
    .join('')

  const buttonHtml = actionUrl
    ? `<div style="margin-top:20px;"><a href="${escHtml(actionUrl)}" style="display:inline-block;padding:10px 20px;border-radius:10px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:13px;">${escHtml(actionText)}</a></div>`
    : ''

  const html = renderCardLayout({
    badge,
    title,
    bodyHtml: `
      <p style="margin:0 0 14px;">${escHtml(summary)}</p>
      ${rowsHtml ? `<ul style="margin:0;padding-left:18px;color:#3f3f46;">${rowsHtml}</ul>` : ''}
      ${buttonHtml}
    `,
  })

  const text = [title, summary, ...lines, actionUrl ? `${actionText}: ${actionUrl}` : '']
    .filter(Boolean)
    .join('\n')

  return sendMail({
    to,
    subject: `【轻匣 · ${badge}】${title}`,
    html,
    text,
    kind,
    userId,
  })
}
