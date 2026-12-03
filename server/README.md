# 轻匣（LiteBox）独立部署服务

基于 Node.js（≥ 20）原生模块实现的零依赖静态部署服务，独立于前端工程运行，无需额外安装 `node_modules`。

## 快速启动

### 方式一：在本仓库内直接托管前端 `dist/`

```bash
# 1. 先在仓库根目录构建前端产物
pnpm build

# 2. 进入独立服务目录启动（默认自动读取 ../dist）
cd server
node index.mjs
# 或 pnpm start
```

### 方式二：单独拷贝 `server/` 目录到服务器部署

1. 在本地执行 `pnpm build` 生成前端 `dist/`；
2. 仅将本 `server/` 目录上传至服务器，并把 `dist/` 内的所有文件拷贝到 `server/public/`；
3. 在服务器启动服务（自动优先识别 `./public`）：

```bash
cd server
PORT=8080 node index.mjs
```

## 配置文件与环境变量说明

推荐直接通过 **`server/config.json`** 进行配置（已加入 `.gitignore`，不会误提交你的口令到 Git）：

```powershell
cd server
copy config.example.json config.json   # macOS / Linux 请使用 cp
```

配置加载优先级：**环境变量（`process.env`） > `server/config.json`（或 `CONFIG_PATH` 指定路径） > 内置默认值**。

| `config.json` 字段 | 对应环境变量 | 默认值 | 说明 |
|---|---|---|---|
| `port` | `PORT` | `3000` | 服务监听端口 |
| `host` | `HOST` | `0.0.0.0` | 服务绑定地址 |
| `distDir` | `DIST_DIR` | 自动探测（`./public` → `../dist`） | 显式指定前端静态产物目录 |
| `enableCompression` | `ENABLE_COMPRESSION` | `true` | 是否开启 Brotli + Gzip 压缩；若前置 Nginx / Cloudflare 已统一压缩可设为 `false` |
| `trustProxy` | `TRUST_PROXY` | `false` | 是否信任反代头 `X-Forwarded-For`；直接端口转发保持 `false` 防伪造 IP 绕过限次，前置 Nginx/Caddy 时设为 `true` |
| `ssl.enabled` | `SSL_ENABLED` | `false` | 是否直接由轻匣后端原生启用 HTTPS/TLS（无需 Nginx，自动同步支持 `wss://` 局域网信令与 `Secure` Cookie） |
| `ssl.keyPath` | `SSL_KEY_PATH` | 空 | SSL 私钥文件路径（如 `./certs/fiume.cn.key`；推荐下载腾讯云 **Nginx 格式**证书包） |
| `ssl.certPath` | `SSL_CERT_PATH` | 空 | SSL 完整证书链文件路径（如 `./certs/fiume.cn_bundle.crt` 或 `.pem`） |
| `ssl.caPath` | `SSL_CA_PATH` | 空 | 可选，仅当证书文件未包含中间证书链时单独指定 CA 链路径 |
| `ssl.httpRedirectPort` | `SSL_HTTP_REDIRECT_PORT` | `0` | 可选，**额外**监听一个独立 HTTP 端口（如 `80`）自动 301 跳转至 HTTPS；注：启用 `ssl.enabled` 后主端口本身已**内置同端口 HTTP→HTTPS 自动跳转**，通常保持 `0` 即可 |
| `adminToken` | `ADMIN_TOKEN` | 空 | 通用站主主口令（未单独配置 `magnet.token` / `tts.token` / `logging.statsToken` 时自动作为兜底口令） |
| `magnet.enabled` | `ENABLE_MAGNET` | `true` | 是否启用 `/api/magnet/*` 磁力边下边播模块（未安装 `webtorrent` 时自动降级禁用，不影响其他零依赖能力） |
| `magnet.token` | `MAGNET_TOKEN` | 兜底复用 `adminToken` | **严格私有门禁**：无口令直接 `401` 拒绝访问，外网端口转发强烈建议配置 |
| `magnet.cacheDir` | `MAGNET_CACHE_DIR` | 系统临时目录 `litebox-magnet` | 临时缓存目录，Windows 空间紧张时可指向大盘符如 `"D:/LiteBoxMagnetCache"` |
| `magnet.idleMinutes` | `MAGNET_IDLE_MINUTES` | `30` | 单任务无播放/拉流后自动销毁并删除磁盘缓存的超时分钟数 |
| `magnet.maxTasks` | `MAGNET_MAX_TASKS` | `2` | 同时保留的最大磁力任务数（超限时自动清理最久未用任务释放磁盘） |
| `magnet.uploadLimitBytes` | `MAGNET_UPLOAD_LIMIT` | `524288`（512 KB/s） | BT 上传限速字节/秒，防止家用宽带上行被打满（`-1` 为不限速） |
| `magnet.downloadLimitBytes` | `MAGNET_DOWNLOAD_LIMIT` | `-1`（不限速） | BT 下载限速字节/秒 |
| `magnet.ffmpegPath` | `FFMPEG_PATH` | `ffmpeg` | 自定义本机 `ffmpeg` 可执行文件路径（用于 MKV / AC3 / H.265 兼容流式转码） |
| `tts.enabled` | `ENABLE_TTS` | `true` | 是否启用 `/api/tts/*` Edge 神经语音合成模块（未安装 `msedge-tts` 时自动降级禁用）；启用账号系统后默认**登录后即可无限次使用** |
| `tts.token` | `TTS_TOKEN` | 兜底复用 `adminToken` | 兼容参数（仅当关闭账号系统时用于旧版口令解锁） |
| `tts.dailyFreeLimit` | `TTS_DAILY_FREE_LIMIT` | `3` | 仅在关闭账号系统时的回退配额（启用账号系统后统一要求登录后使用） |
| `tts.freeMaxChars` | `TTS_FREE_MAX_CHARS` | `1000` | 未解锁免费体验时的单次合成字数上限 |
| `tts.maxChars` | `TTS_MAX_CHARS` | `15000` | 口令解锁后的单次合成最大字数上限 |
| `stream.enabled` | `ENABLE_STREAM_PROXY` | `true` | 是否启用 `/api/stream/*` 视频与直播流跨域/防盗链代理 |
| `stream.token` | `STREAM_TOKEN` | 兜底复用 `adminToken` | **严格私有门禁**：代理视频/直播流需校验口令，防陌生人白嫖服务器带宽 |
| `stream.allowPrivateIp` | `STREAM_ALLOW_PRIVATE_IP` | `false` | 默认拦截私网/环回 IP 防 SSRF；如需代理局域网摄像头或内网 IPTV 源可设为 `true` |
| `stream.maxConcurrent` | `STREAM_MAX_CONCURRENT` | `16` | 同时活跃的流媒体代理连接上限 |
| `db.path` | `DB_PATH` | `./data/litebox.db` | SQLite 单文件数据库路径（基于 Node.js 原生 `node:sqlite`，需 Node ≥ 22.5，Windows 可指向其他盘符如 `"D:/LiteBoxData/litebox.db"`） |
| `auth.enabled` | `ENABLE_AUTH` | `true` | 是否启用 `/api/auth/*` 邮箱注册与登录系统（未满足 Node 版本或关闭时自动隐藏前端入口，不影响工具使用） |
| `auth.allowRegister` | `AUTH_ALLOW_REGISTER` | `true` | 是否开放新用户自助邮箱注册；仅自己使用时可在注册完首个管理员账号后改为 `false` |
| `auth.sessionDays` | `AUTH_SESSION_DAYS` | `30` | `HttpOnly` Cookie 登录态有效天数 |
| `auth.codeTtlMinutes` | `AUTH_CODE_TTL_MINUTES` | `10` | 6 位邮箱验证码有效分钟数 |
| `auth.adminEmails` | `AUTH_ADMIN_EMAILS` | `[]` | 管理员邮箱白名单（环境变量用逗号分隔） |
| `auth.firstUserIsAdmin` | `AUTH_FIRST_USER_ADMIN` | `true` | 当 `adminEmails` 为空时，首个完成注册的邮箱账号自动成为管理员 |
| `mail.provider` | `MAIL_PROVIDER` | `console` | 邮件发送驱动：`resend`（推荐自有域名）、`smtp`（支持 QQ 域名邮箱 / 腾讯企业邮 / 163）、`console`（本地终端打印验证码，零额度消耗） |
| `mail.fromName` | `MAIL_FROM_NAME` | `轻匣 LiteBox` | 邮件发件人显示名称 |
| `mail.fromEmail` | `MAIL_FROM_EMAIL` | 空 | 发件邮箱地址（如 `noreply@notify.fiume.cn` 或 QQ 域名邮箱 `notice@fiume.cn`） |
| `mail.dailyIpLimit` | `MAIL_DAILY_IP_LIMIT` | `20` | 单 IP 24 小时发送验证码次数上限（防刷爆免费额度） |
| `mail.resend.apiKey` | `RESEND_API_KEY` | 空 | Resend API Key（`provider = "resend"` 时必填） |
| `mail.smtp.host` | `SMTP_HOST` | 空 | SMTP 服务器地址（个人 QQ 邮箱 `smtp.qq.com`，腾讯企业邮 `smtp.exmail.qq.com`） |
| `mail.smtp.port` | `SMTP_PORT` | `465` | SMTP 端口（`465` 隐式 TLS / `587` STARTTLS） |
| `mail.smtp.secure` | `SMTP_SECURE` | `true` | `true` 为 465 隐式 TLS，`false` 为 587 STARTTLS |
| `mail.smtp.user` | `SMTP_USER` | 空 | SMTP 登录账号（一般与发件邮箱一致） |
| `mail.smtp.pass` | `SMTP_PASS` | 空 | SMTP 授权码（非邮箱登录密码） |
| `logging.enabled` | `LOG_ENABLED` | `true` | 是否启用访问日志与按 IP/功能维度聚合统计 |
| `logging.dir` | `LOG_DIR` | `./logs`（`server/logs`） | 日志与统计文件落盘目录（Windows 可指向其他盘符如 `"D:/LiteBoxLogs"`） |
| `logging.retentionDays` | `LOG_RETENTION_DAYS` | `14` | 按天轮转并自动清理超过指定天数的过期日志，严控磁盘空间 |
| `logging.console` | `LOG_CONSOLE` | `true` | 是否在终端同步输出单行中文功能访问日志 |
| `logging.logStaticAssets` | `LOG_STATIC_ASSETS` | `false` | 是否记录 `.js/.css/.png` 等静态碎片（默认关闭，仅记录业务接口、工具页、WS 与 4xx/5xx 异常） |
| `logging.statsToken` | `LOG_STATS_TOKEN` | 自动复用 `magnet.token` / `tts.token` | 保护 `/api/admin/logs/summary` 统计查询接口的口令；全未配置时仅允许本机 `127.0.0.1` 访问 |
| — | `CONFIG_PATH` | `server/config.json` | 可选，显式指定外部 JSON 配置文件路径 |

## 目录架构（核心零依赖 + 可选扩展模块化分层）

```text
server/
├─ index.mjs              # 入口：HTTP 服务启动、SQLite 初始化、路由分发、WS 挂载与优雅退出
├─ config.example.json    # 服务端配置模板（复制为 config.json 生效，已在 .gitignore 中忽略）
├─ data/                  # SQLite 数据目录（默认 litebox.db，已在 .gitignore 中忽略）
├─ lib/
│  ├─ config.mjs          # 统一配置加载器（环境变量 > server/config.json > 默认值）
│  ├─ db.mjs              # 原生 node:sqlite 持久化底座（users / sessions / email_codes / reminders / notification_logs / app_settings / alert_events）
│  ├─ mailer.mjs          # 零依赖统一发信引擎（Resend HTTPS API + 原生 TLS/STARTTLS SMTP + Console 调试）
│  ├─ notify.mjs          # 管理员通知偏好持久化与统一事件派发（新用户注册提醒 / 平台预警 / 倒数日抄送）
│  ├─ alerts.mjs          # 平台安全与宿主机运行预警引擎（5xx 激增 / 单 IP 爆破与高频 / 内存与磁盘巡检 / 启动通知 + 冷却去重）
│  ├─ countdown-scheduler.mjs # 倒数日后台定时邮件调度器（支持多日持续进度提醒、公历/农历循环与幂等去重）
│  ├─ logger.mjs          # 按天轮转访问日志（关联登录用户 + 按用户/IP/功能三维聚合 + 多维分页筛选接口）
│  ├─ quota.mjs           # 零数据库按自然天 + IP 配额持久化模块（quota-YYYY-MM-DD.json）
│  ├─ http.mjs            # 公共安全头、sendJson/sendText 与并发池控制器
│  ├─ cache.mjs           # 通用 TTL + 容量上限内存缓存（带统计与防阻塞退出定时器）
│  └─ static.mjs          # Brotli/Gzip 静态资源托管、64MB 压缩热缓存与 SPA/PWA 回退
├─ routes/
│  ├─ auth.mjs            # /api/auth/* 邮箱验证码注册、登录、重置密码、资料更新与管理员测试发信
│  ├─ admin.mjs           # /api/admin/* 管理员后台（用户列表与管理、通知开关配置、发信审计日志）
│  ├─ countdowns.mjs      # /api/countdowns/* 倒数日与纪念日云端同步、批量导入与测试提醒邮件
│  ├─ apitester.mjs       # /api/dev/proxy & /api/dev/ws-probe HTTP 跨域代理与 WSS/TLS 握手深度探测
│  ├─ speedtest.mjs       # /api/speedtest/* 局域网与自建节点网速测试接口
│  ├─ sporttery.mjs       # /api/sporttery/results（兼容 /api/matches/results）体彩赛果代理与缓存
│  ├─ magnet.mjs          # /api/magnet/* 磁力/种子按需流媒体、ffmpeg 兼容转码与省磁盘缓存管理
│  ├─ tts.mjs             # /api/tts/* Edge 神经语音 MP3 合成、多角色拼接与同步 SRT 字幕（零落盘）
│  └─ stream.mjs          # /api/stream/* 视频/直播流跨域与防盗链代理（自动重写 M3U8、SSRF 防护）
└─ signaling.mjs          # /ws/lan 局域网设备发现、WebRTC 信令与极端网络中转兜底
```

## SSL / HTTPS 配置指南

轻匣提供 **两种** HTTPS 配置方式，按需二选一即可：

### 方式一：直接在轻匣后端原生开启 HTTPS（Win10 零 Nginx，推荐）

1. 在腾讯云 / 阿里云 SSL 控制台下载 **Nginx 格式** 的证书包（包含完整证书链，避免手机端 Safari / Android 报证书不受信任），解压后取出 `.key` 和 `_bundle.crt`（或 `.pem`）两个文件；
2. 放到 `server/certs/` 目录（该目录已加入 `.gitignore`，不会误提交私钥）；
3. 在 `server/config.json` 中启用 `ssl`（Windows 路径请用正斜杠 `/`）：

```json
{
  "port": 3000,
  "host": "0.0.0.0",
  "trustProxy": false,
  "ssl": {
    "enabled": true,
    "keyPath": "./certs/fiume.cn.key",
    "certPath": "./certs/fiume.cn_bundle.crt",
    "caPath": "",
    "httpRedirectPort": 0
  }
}
```

4. 重启 `node index.mjs`，访问 `https://你的域名:3000` 即可：
   - 局域网 WebSocket 信令自动升级为 `wss://你的域名:3000/ws/lan`；
   - 登录会话 Cookie 自动附加 `Secure` 属性；
   - 屏幕录制、摄像头、剪贴板、PWA 安装等仅限 HTTPS 的浏览器能力全部解锁；
   - **内置同端口 HTTP → HTTPS 自动跳转**：无需额外配置 `httpRedirectPort`（保持 `0` 即可），直接访问 `http://你的域名:3000/` 会自动 301 跳转至 `https://你的域名:3000/`；仅当你需要额外监听 `80` 等独立 HTTP 端口时才需填写 `httpRedirectPort`。

### 方式二：前置 Nginx 反向代理（若服务器已安装 Nginx）

保持 `server/config.json` 中 `"ssl": { "enabled": false }`、`"trustProxy": true`、`"enableCompression": false`，在 Nginx 中配置代理并转发 `Upgrade`、`X-Forwarded-For` 与 `X-Forwarded-Proto`：

```nginx
server {
    listen 443 ssl http2;
    server_name tools.fiume.cn;

    ssl_certificate     D:/certs/fiume.cn_bundle.crt;
    ssl_certificate_key D:/certs/fiume.cn.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
    }
}
```

## 账号系统、SQLite 持久化与邮件通知配置

基于 Node.js 原生内置模块 `node:sqlite`（Node ≥ 22.5 / 26+ 开箱即用，零第三方依赖），单文件 `server/data/litebox.db` 保存用户、会话、6 位验证码、发信日志与后续「倒数日 / 平台预警」定时任务表。

### 发信方式对比与推荐配置

1. **方案 A（推荐）：Resend + 自有子域名（如 `notify.fiume.cn`）**
   - 免费额度：每月 **3,000 封**（每天 100 封），自带投递日志与高到达率；
   - **与现有 QQ 域名邮箱零冲突**：根域名继续走 QQ 邮箱收发人工邮件，仅在 Resend 后台添加子域名 `notify.fiume.cn`，并按提示在腾讯云 DNS 解析添加该子域名的 `TXT (DKIM/SPF)` 与 `MX` 记录，发件人设为 `noreply@notify.fiume.cn`；
   - 在 `server/config.json` 中设置：
     ```json
     "mail": {
       "provider": "resend",
       "fromName": "轻匣 LiteBox",
       "fromEmail": "noreply@notify.fiume.cn",
       "resend": { "apiKey": "re_你的APIKey" }
     }
     ```
2. **方案 B（零新增配置）：直接使用已有的 QQ 域名邮箱 SMTP**
   - 已有 QQ 域名邮箱可直接作为系统发信邮箱，收件人看到的发件地址即你的域名邮箱；
   - 在 QQ 邮箱网页版 →「设置 → 账号 → POP3/SMTP 服务」开启服务并获取 **16 位授权码**（非登录密码）；
   - 在 `server/config.json` 中设置：
     ```json
     "mail": {
       "provider": "smtp",
       "fromName": "轻匣 LiteBox",
       "fromEmail": "notice@fiume.cn",
       "smtp": {
         "host": "smtp.qq.com",
         "port": 465,
         "secure": true,
         "user": "你的QQ邮箱或域名邮箱",
         "pass": "16位SMTP授权码"
       }
     }
     ```
   - 腾讯企业邮（`exmail.qq.com`）只需将 `host` 改为 `smtp.exmail.qq.com`。
3. **方案 C（本地联调）：`console` 模式（默认）**
   - 不消耗发信额度，6 位验证码与测试邮件正文直接打印在服务端终端。

> **管理员后台、访问日志与平台预警**：首个注册的账号会自动成为管理员，侧栏用户名后将展示「管理员」标识并解锁 **`/admin` 管理后台**，包含五大模块：
> 1. **用户管理**：查看全部注册用户、注册时间、最近登录与在线设备，支持角色切换、强制下线与删除；
> 2. **访问日志**：自动关联登录账号与游客身份，支持按日期、用户/游客、状态码、IP 与关键词筛选明细，以及按用户 / 功能热度 / 来源 IP 三维聚合分析；
> 3. **平台预警**：实时监测宿主机内存与磁盘空间，联动访问日志自动捕获 5xx 错误激增、单 IP 鉴权爆破（401/403/429）、异常高频请求与服务重启事件，内置冷却期防刷屏并自动推送邮件告警；
> 4. **通知开关**：独立控制新用户注册提醒、平台预警提醒、倒数日抄送与发信异常告警，支持自定义接收邮箱；
> 5. **发信日志**：审计近期所有邮件投递状态并支持一键测试发信。

## 磁力在线播放（Windows 部署与安全指南）

磁力流媒体依赖可选包 `webtorrent`（需要 Node.js ≥ 22，已内置 `pnpm.onlyBuiltDependencies` 自动拉取预编译二进制，无需装 C++ 编译器）。如不需要磁力功能，直接 `node index.mjs` 即可零依赖运行全部其余能力。

```powershell
# 1. 安装可选依赖（仅首次需要）
cd server
pnpm install

# 2. 复制配置文件模板，用记事本/VSCode 修改 magnet.token（强口令）与 magnet.cacheDir（大空间盘符）
copy config.example.json config.json

# 3. 直接启动服务（自动读取 server/config.json）
node index.mjs
```

`server/config.json` 示例（Windows 路径推荐使用正斜杠 `/` 或双反斜杠 `\\`）：

```json
{
  "port": 3000,
  "host": "0.0.0.0",
  "magnet": {
    "enabled": true,
    "token": "替换为你自己的高强度口令",
    "cacheDir": "D:/LiteBoxMagnetCache",
    "idleMinutes": 20,
    "maxTasks": 2,
    "uploadLimitBytes": 524288
  }
}
```

> **外网端口转发安全与省磁盘提示**：
> - **强口令与安全接入**：端口转发暴露公网时**务必设置 `MAGNET_TOKEN`**，否则被扫到端口会导致宽带与磁盘被他人盗用；如仅自己远程访问，更推荐配合 **Tailscale / ZeroTier** 异地组网或前置 HTTPS（如 Caddy / Nginx）加密传输口令。
> - **省磁盘机制**：添加种子后默认取消全部文件下载，仅在播放选中视频时按需拉取进度附近分片；切集自动释放旧文件优先级，停止任务、空闲超时、服务启动与退出时均自动删除临时缓存文件。
> - **格式兼容**：若本机 PATH 已安装 `ffmpeg`（Windows 可通过 `winget install Gyan.FFmpeg` 一键安装），遇到 MKV / H.265 / AC3 音频浏览器无声或黑屏时可在界面切换「轻转封装」或「H.264 兼容」；也可直接点击页面按钮唤起 **PotPlayer / VLC / IINA** 零转码硬解直连播放。

## 内置特性

- **Brotli（优先）+ Gzip 智能压缩 + 64 MB 内存热缓存**：JS / CSS / WASM / SVG 传输体积减少 70%–80%，重复请求零压缩 CPU 开销。
- **PWA 友好缓存**：`assets/*` 带哈希资源 1 年 `immutable` 强缓存；`index.html`、`sw.js`、`registerSW.js`、`manifest.webmanifest` 禁止强缓存以确保发版即更新。
- **SPA 路由回退**：直接刷新 `/tools/:id`、`/category/:id` 自动回退到 `index.html`，缺失的 `.js/.png` 等资源准确返回 `404`；未知 `/api/*` 请求明确返回 JSON `404`。
- **安全与运维**：路径穿越防护、安全响应头、`ETag` 304 协商缓存、`GET /healthz` 健康检查（含内存缓存与信令实时统计）与 `SIGINT`/`SIGTERM` 优雅退出。
- **零依赖原生 WebSocket 局域网信令（`ws://<host>/ws/lan`）**：见 `signaling.mjs`，支持按 `?channel=` 隔离不同局域网工具频道（`transfer` 隔空快传、`screen` 无线投屏、`clipboard` 共享剪贴板、`chat` 临时聊天室、`call` 语音视频对讲），提供同局域网自动发现、唯一随机设备代号、投屏/通话状态广播、离开即焚的纯内存剪贴板与临时群聊（文字/代码块/图片/回应/撤回）、6 位配对码跨网房间、WebRTC 信令交换以及极端网络下的纯内存二进制流中转兜底（绝不落盘）。若前置使用 Nginx 反向代理，请为 `/ws/lan` 配置 `Upgrade` / `Connection "upgrade"` 与 `X-Forwarded-For` 头。
- **内置局域网/自建服务器测速接口（`/api/speedtest/*`）**：提供 `GET /api/speedtest/ping`（延迟探针）、`GET /api/speedtest/down?bytes=...`（不可压缩随机字节流下行，单次上限 64MB）与 `POST /api/speedtest/up`（纯内存接收丢弃上行），供前端「设备信息与网速测试」工具实测局域网千兆或自建服务器双向带宽。若前置 Nginx 反向代理，建议对该路径关闭 `gzip` 与 `proxy_request_buffering off` 以免影响实时测速精度。
- **体彩赛果大宽表代理接口（`GET /api/sporttery/results`，兼容 `/api/matches/results`）**：代理中国体育彩票官方竞彩网完赛开奖数据，支持 `startDate`、`endDate`、`leagueId`、`pageNo`、`pageSize`、`refresh=1` 参数；内置 90 天最大跨度自动保护、单场 SP 并发池限流（并发 6 + 8s 超时）与双层内存缓存（完赛单场赔率 24 小时、列表分页 5 分钟）。
