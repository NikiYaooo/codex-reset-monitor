# codex重置监控

> ChatGPT / Codex 额度重置监控通知

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

一个轻量的公开信息监控器：每 15 分钟抓取社区公开的 Codex 额度重置追踪数据，发现新的“已确认”或“已宣布”重置事件时，通过 **SMTP 邮件、PushPlus（微信）或 Telegram** 推送通知。

- **不读取你的 ChatGPT/Codex 账号**，不要求密码、Cookie、access_token 或个人凭证。
- **不调用** `/backend-api/wham/usage` 或任何需要登录的接口。
- 可部署到 **Cloudflare Workers + Cron Triggers**，关掉电脑也能运行。
- 通知只根据公开来源的事件状态触发；**不按地区、套餐、会员等级自动过滤**。
- 受众/资格说明一律保留数据源原文。数据源没有单独的受众字段时，不猜测、不推导，而是明确标注并附上原始公告文本。

> **最快部署**：Windows 双击 [setup.cmd](setup.cmd)，或运行 `npm install && npm run setup`。在打开的本地配置页里填好邮箱/PushPlus/Telegram，点“保存并一键部署”。详细说明见第 5 节。

> 这类项目只解决“公开重置信号到了没有”的问题，不能判断你的个人账号是否符合资格。即使公告写着 `paid users`，实际是否到账也取决于账号地区和 OpenAI 的执行范围。请以原始来源和 OpenAI 官方渠道为准。

---

## 1. 核心流程

```text
Cron / 本地手动运行
        │
        ▼
按 SOURCE_ORDER 依次尝试公开数据源（失败才降级到下一个）
        │
        ▼
解析为统一事件：时间、类型、状态、受众原文、来源链接、原始文本
        │
        ▼
去重：来源事件 ID + 来源内稳定 ID；X/Twitter 链接可跨来源合并
        │
        ▼
触发：只通知“已确认 / 已宣布”；“推送中”暂存，等待后续确认
        │
        ▼
SMTP 邮件 / PushPlus / Telegram（失败指数退避重试；仍失败进入持久待重试队列）
        │
        ▼
KV / 本地 JSON：已见 ID、已通知 ID、上一轮快照、失败状态
```

详细设计见 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 2. 硬性约束核对

| 约束 | 实现 |
|---|---|
| 不要账号、密码、Cookie、access_token | 代码中没有任何登录、Cookie、账号或凭证读取逻辑；只访问公开数据源。 |
| 不调用 `/backend-api/wham/usage` 或登录接口 | 代码中没有 `/backend-api`、`wham/usage`、`chatgpt.com/backend-api` 等地址。 |
| 可在 Cloudflare Worker 上按 Cron 运行 | Worker 入口在 `src/worker.js`，`wrangler.toml` 已配置 `*/15 * * * *`。 |
| 所有密钥走环境变量 / Secret | 推送 token、SMTP 授权码、手动接口 token 只从环境变量读取；`wrangler secret put` 注入。代码中没有真实密钥。 |
| 通知原样附带受众描述，不做资格过滤 | 事件的 `audienceOriginal` 不筛选、不改写，不截断；触发逻辑不判断地区/套餐。 |
| 数据源失败要隔离 | 按优先级降级；每个源独立超时、独立异常记录；一个源失败继续尝试下一个。 |
| 去重和状态持久化 | 事件稳定 ID + X 状态链接去重；Worker 用 KV，本地用 JSON 文件。 |
| 推送失败重试 | 默认最多 4 次尝试（1 次发送 + 3 次指数退避重试）；失败事件进入待重试队列。 |
| 结构化日志 | 每次运行输出 JSON 行日志；有 `wrangler tail`、本地 JSONL 和状态文件可查。 |

已实现三种推送渠道：**SMTP 邮件**、**PushPlus**、**Telegram**。PushPlus 目前要求账号完成实名认证才能调用接口；如果不想实名，可以直接使用 SMTP 邮件。

---

## 3. 数据源

公开源核对时间：2026-12-18 UTC。所有接口都是只读、无鉴权、公开的；它们与 OpenAI 无隶属关系。

| ID | 数据源 | 使用的公开接口 | 状态映射 | 受众字段 |
|---|---|---|---|---|
| `codex-resets` | [Codex Resets](https://codex-resets.com/) | `GET https://codex-resets.com/api/v1/status` | `latest_reset` → 已确认；`scheduled_reset` → 已宣布；`active_watch` 是预测信号，**不当作重置事件** | API 无独立受众字段，通知中附原始 `text` |
| `codexreset-live` | [codexreset.live](https://codexreset.live/) | `GET https://codexreset.live/api/status`；另读取 `/codex-reset-history` 表格 | 状态 API 的 `YES` → 已确认；`ANNOUNCED` → 已宣布；`ROLLING OUT` → 推送中；`NOT YET`/`NO` 不产生当前事件。历史表按行内状态文字映射 | 历史表的 `SCOPE` 列原样保存。实时 API 本身没有独立受众字段时，保留 API 说明并在通知中明确说明 |
| `whenaireset` | [WhenAIReset](https://whenaireset.com/) | `GET https://whenaireset.com/api/v1/openai.json?limit=30` | `type` 为 `regular`/`banked`/`paid` 等的重置记录 → 已确认；`policy` 被跳过 | API 无独立受众字段，通知中附原始 `body` |

参考文档：

- [Codex Resets 公共 API 文档](https://codex-resets.com/api/docs)（OpenAPI：`/api/openapi.json`）
- [WhenAIReset API 文档](https://whenaireset.com/api)

### 降级规则

默认顺序：

```text
codex-resets → codexreset-live → whenaireset
```

每轮运行按 `SOURCE_ORDER` 顺序尝试，**使用第一个成功返回并解析的源**。如果前一个源失败，继续尝试下一个；成功源的相关事件处理后不再请求后续源，以避免同一事件被多个源重复推送。所有已尝试源的结果都会写入日志和状态。

> 2026-12-19 实测发现：`codexreset.live` 仍显示 `NOT YET` 时，`codex-resets.com` 已经通过 `scheduled_reset` 识别出 @thsottiaux 的“明天重置”公告。因此默认顺序调整为 `codex-resets` 优先，以便及时捕获“已宣布”事件；`codexreset.live` 作为备用源。配置页可以自行调整优先级。

如果所有源都失败：

- 不建立“已见基线”；
- 返回明确错误，日志包含每个源的错误和连续失败次数；
- 已有待重试事件仍会尝试补发；
- Worker Cron 下一轮会重试。

抓取频率与礼貌限制：

- Worker 默认每 15 分钟一次。
- 每个源每轮最多一次请求（`codexreset.live` 额外读取一次公开历史页，用于补充受众原文）。
- 公共源请求默认超时 12 秒；源请求不做本轮多次重试，交给下一轮 Cron 和降级链。
- 不要通过本地脚本以秒级频率反复调用公共接口。

---

## 4. 触发、去重和状态

### 4.1 触发条件

- 新事件状态为 **已确认 (`confirmed`)** 或 **已宣布 (`announced`)** 时触发。
- **推送中 (`rolling_out`)**、未知状态不触发；事件如果尚未通知、后续变为已确认/已宣布，会再触发。
- 不做地区、套餐、会员等级匹配。
- 同一事件一旦至少一个推送渠道成功，就进入“已通知”集合，之后不重复推送。

### 4.2 事件 ID 和去重

统一事件保存：

```text
来源 + 来源内稳定 ID
```

- `codexreset-live` 历史表使用“X 状态 ID（或来源链接）+ 历史记录”；实时 API 使用“实时状态 + 时间 + 类型”。
- `codex-resets` 使用 API 提供的 `id`。
- `whenaireset` 使用 API 提供的 `id`。
- 来源没有 ID 时，回退为“事件时间 + 类型”。

另外，如果来源链接是 `x.com/<user>/status/<id>` 或 `twitter.com/...`，会提取状态 ID 作为跨来源规范键。这样同一推文被两个源分别收录时不会重复通知。

状态集合：

- `seen`：基线事件 + 已成功通知的事件；
- `notified`：真正成功推送过的事件；
- `pending`：本次推送全部渠道失败、等待后续补发的事件；
- `sources`：每个源的最后成功时间、连续失败次数、最后错误和上一轮快照。

> 首次成功抓取默认只建立基线，**不会把历史事件全部推一遍**。如果希望部署时立刻收到当前已有事件，设置 `NOTIFY_EXISTING_ON_FIRST_RUN=true`，注意这可能一次推送多条历史事件。

> 如果之后更换数据源，事件时间早于监控初始化时间的旧事件会被标记为已见但不补发通知；这样可以避免切换到备用源时突然收到历史事件。初始化之后发生或宣布的事件仍会正常通知。

### 4.3 推送重试和待重试队列

- 所有渠道默认最多 **4 次尝试**（`PUSH_MAX_ATTEMPTS=4`），退避为 1s、2s、4s。
- SMTP 邮件每次尝试都会新建 SMTP 会话；PushPlus 通过 HTTPS JSON 接口发送。
- Telegram 同样重试；消息超过 Telegram 长度限制时按 4000 字符分段。
- 本轮全部渠道都失败：事件不标记为“已通知”，进入 `pending`，下次运行补发。
- `pending` 最多保留 50 条、最多 7 天；超出或过期会记录明确错误。
- 至少一个渠道成功即视为已送达，其他渠道的失败会在日志中保留，但不会再次群发到已成功的渠道。

### 4.4 Cloudflare KV 说明

Worker 使用一个 KV key 保存状态。KV 是最终一致存储：在极端情况下（Cron 跨边缘节点、写入传播延迟、进程在“已发送”和“已写状态”之间中断），可能出现重复通知。正常顺序运行时同一事件不会重复；这是“至少一次送达”的工程取舍。若需要严格的“恰好一次”语义，应改用 D1 事务或 Durable Object；本项目的目标环境和题目要求是 Worker + KV。

---

## 5. 可视化配置与一键部署（推荐）

不需要手动编辑 `wrangler.toml`，也不用逐条执行 `wrangler secret put`。项目自带一个只在本机运行的配置页面：填好通知方式后，点“保存并一键部署”即可。

![配置向导](docs/setup-page.png)

### 5.1 最快的部署方式

**Windows**：双击项目根目录的 [setup.cmd](setup.cmd)。它会检查依赖，启动本机配置页面并打开浏览器。填好后点击页面底部的 **保存并一键部署**。

**macOS / Linux**：

```bash
./setup.sh
# 或者
npm install
npm run setup
```

**已经保存过配置**时，可以直接一键部署：

```bash
npm run deploy:oneclick
# Windows 也可以双击 deploy.cmd，macOS / Linux 可以运行 ./deploy.sh
```

如果还没有登录 Cloudflare，一键部署脚本会打开浏览器授权页面，请登录并点击 **Allow**。部署过程会实时显示在配置页面的日志区域。

### 5.2 页面可以设置什么

- 通知渠道：**SMTP 邮件**、**PushPlus**、**Telegram**，可以同时启用多个。
- 邮件：QQ / 163 / 126 / Gmail / Outlook / Yahoo 等常见服务商会自动推断 SMTP 主机、端口和 TLS 设置；企业邮箱可以手动填写 SMTP 主机、端口和加密方式。
- PushPlus：Token 和可选群组编码；页面会明确提示 PushPlus 需要实名认证。
- Telegram：Bot Token 和 Chat ID。
- 数据源：启用哪些源，以及它们的优先级。
- 运行设置：推送重试次数、重试退避基数、数据源超时、首次运行是否补发历史事件。
- 操作按钮：只保存配置、发送本地测试通知、保存并一键部署。

### 5.3 一键部署脚本做了什么

`npm run deploy:oneclick`（或 `deploy.cmd` / `deploy.sh`）会依次：

1. 校验 `.env` 里的配置，至少存在一个通知渠道；
2. 如果依赖未安装，自动尝试 `npm install` / `pnpm install`；
3. 检查 Cloudflare 登录状态，未登录时启动浏览器 OAuth 登录；
4. 如果没有 `wrangler.toml`，从 `wrangler.example.toml` 生成；
5. 如果是首次部署，自动创建 `MONITOR_KV` 并把 id 写入 `wrangler.toml`；
6. 执行 `wrangler deploy`，部署 Worker 和 Cron Trigger；
7. 把 `.env` 中的 Worker 配置同步为 Cloudflare Secret，包括邮箱授权码、通知 token、源顺序和高级设置；页面中取消的渠道对应的空值会从 Worker 删除（如果该 Secret 存在）；
8. 输出 Worker 地址和健康检查地址。

这些步骤都可以在终端日志里看到，脚本不会打印任何密钥的值。

### 5.4 配置与密钥如何隔离

- `.env`：本机真实配置，已被 `.gitignore` 忽略，不会提交到 GitHub。
- `wrangler.toml`：包含真实 KV namespace id，已被 `.gitignore` 忽略；公开仓库只提交 `wrangler.example.toml` 模板。
- `.dev.vars`、`.data/`、`.wrangler/`、`node_modules/`：均在 `.gitignore` 中。
- 页面由本机 Node 服务提供，只监听 `127.0.0.1`，并使用随机会话 token；它不是部署在公网的管理后台。
- 页面只把密钥发送到本机配置服务，再由部署脚本写入 Cloudflare Secret；不经过第三方服务器。
- 页面上的测试通知使用本机脚本发送，不会把配置发送到项目作者。

> 配置页是“本地配置器”，不是公网可访问的后台。这样设计是为了避免把邮箱授权码和推送 token 放到浏览器外部存储。

---

## 6. 本地运行

### 6.1 准备

需要 **Node.js 22.19+**（当前 Wrangler、nodemailer 的要求；本项目已在 Node.js 24.22 上验证）。

首次使用先安装依赖：

```bash
npm install
```

```bash
cp .env.example .env
```

PowerShell：

```powershell
Copy-Item .env.example .env
```

编辑 `.env`，使用邮件推送时至少填入：

```dotenv
SMTP_USER=你的邮箱地址
SMTP_PASS=邮箱授权码
```

`SMTP_PASS` 填邮箱服务商生成的 **SMTP 授权码/应用专用密码**，不是网页登录密码。常见邮箱（QQ、163、126、Gmail、Outlook 等）会自动推断 SMTP 主机、端口和 TLS 设置；`EMAIL_TO` 不填时默认发给自己。

邮箱授权码在哪里：

- **QQ 邮箱**：登录 mail.qq.com → 设置 → 账号 → POP3/IMAP/SMTP 服务 → 开启服务 → 生成授权码。
- **163 邮箱**：登录 mail.163.com → 设置 → POP3/SMTP/IMAP → 开启服务 → 生成授权码。
- **Gmail**：在 Google 账号中开启两步验证后生成“应用专用密码”。
- 其他邮箱：按服务商文档开启 SMTP，并设置 `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE` 等变量（见下一节）。

不要把 `.env` 提交到 git；`.gitignore` 已忽略它。不要把授权码发到聊天里。

### 6.2 命令

```bash
node run.js --dry-run
node run.js test-push
node run.js simulate
node run.js simulate
node run.js
node run.js status
```

含义：

| 命令 | 作用 |
|---|---|
| `node run.js --dry-run` | 抓取真实公开源、显示将发生什么；不推送、不写状态文件 |
| `node run.js test-push` | 向已配置渠道发测试消息，验证邮件/PushPlus/Telegram 配置 |
| `node run.js simulate` | 通过完整“事件 → 去重 → 通知 → 推送 → 状态”管线注入模拟事件 |
| `node run.js simulate` 再次执行 | 同一模拟事件 ID 已通知，不再推送 |
| `node run.js` | 真实抓取与推送 |
| `node run.js status` | 输出本地状态摘要（ID 数量、源健康、上次运行、待重试），不含 token |

本地默认文件：

- `.data/state.json`：状态、已通知 ID、源快照
- `.data/run.jsonl`：结构化运行日志

可用 `.env` 中的 `LOCAL_STATE_FILE`、`LOCAL_LOG_FILE` 修改。`.data/` 已在 `.gitignore` 中忽略。

### 6.3 模拟事件参数

`simulate` 默认参数来自 `.env` 的 `SIM_*`：

```dotenv
SIM_EVENT_ID=demo-001
SIM_TYPE=automatic
SIM_STATUS=confirmed
SIM_AUDIENCE=paid Codex users (simulated)
SIM_SOURCE_URL=https://example.com/mock-reset-event
```

`SIM_TYPE` 可取 `automatic` / `banked` / `paid`；`SIM_STATUS` 可取 `confirmed` / `announced` / `rolling_out`。改变 `SIM_EVENT_ID` 可以产生另一条“新事件”。模拟事件使用来源 `simulate`，不会与真实来源的事件 ID 冲突。

示例（先配好邮件，再执行；会实际发一封测试邮件）：

```powershell
$env:SIM_EVENT_ID = "acceptance-001"
$env:SIM_AUDIENCE = "Plus/Pro/Business paid Codex users (simulation)"
node run.js simulate
```

第一次运行应看到 `notification.delivered` 和 `notified: 1`；第二次运行同一 ID 应看到 `simulation.duplicate` 且 `notified: 0`。

---

## 7. 环境变量

`.env.example` 列出了全部变量，不含真实值。

### 推送

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `SMTP_USER` | 邮件渠道必填 | 空 | 发件邮箱地址；与 `SMTP_PASS` 同时配置后启用邮件渠道。 |
| `SMTP_PASS` | 邮件渠道必填 | 空 | 邮箱 SMTP 授权码/应用专用密码，不是网页登录密码。 |
| `EMAIL_FROM` | 否 | `SMTP_USER` | 发件地址。 |
| `EMAIL_TO` | 否 | `SMTP_USER` | 收件地址，多个用逗号分隔；默认发给自己。 |
| `SMTP_HOST` | 否 | 按邮箱域名推断 | QQ、163、126、Gmail、Outlook 等常见域名自动推断；自定义域名需填写。 |
| `SMTP_PORT` | 否 | 465 或 587 | SMTP 端口；465 通常为 SSL，587 通常为 STARTTLS。 |
| `SMTP_SECURE` | 否 | 465 为 true | 是否使用隐式 TLS。 |
| `SMTP_STARTTLS` | 否 | 非 SSL 时为 true | 是否在非隐式 TLS 连接上要求 STARTTLS。 |
| `SMTP_NAME` | 否 | `Codex 重置监控` | 邮件发件人显示名。 |
| `PUSHPLUS_TOKEN` | 至少一个渠道之一 | 无 | PushPlus token。只发送到推送接口，不写入状态和日志。 |
| `PUSHPLUS_TOPIC` | 否 | 空 | PushPlus 群组编码；不使用群组推送时留空。 |
| `PUSHPLUS_ENDPOINT` | 否 | `https://www.pushplus.plus/send` | 仅用于本地 mock 或代理测试；非本机地址必须 HTTPS。 |
| `TELEGRAM_BOT_TOKEN` | 否 | 空 | Telegram bot token；必须与 `TELEGRAM_CHAT_ID` 同时配置。 |
| `TELEGRAM_CHAT_ID` | 否 | 空 | Telegram chat id；与 bot token 同时配置。 |
| `PUSH_MAX_ATTEMPTS` | 否 | `4` | 单个事件单渠道的总尝试次数（含首次），1–6。 |
| `PUSH_RETRY_BASE_MS` | 否 | `1000` | 指数退避基数。默认延迟 1s、2s、4s。 |

### 数据源和运行

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `SOURCE_ORDER` | 否 | `codex-resets,codexreset-live,whenaireset` | 降级顺序；只填已实现的源 ID。 |
| `SOURCE_TIMEOUT_MS` | 否 | `12000` | 单次源请求超时，1000–30000。 |
| `NOTIFY_EXISTING_ON_FIRST_RUN` | 否 | `false` | 首次成功抓取时是否立即推送现有事件。 |
| `LOCAL_STATE_FILE` | 本地 | `.data/state.json` | 本地状态文件路径。 |
| `LOCAL_LOG_FILE` | 本地 | `.data/run.jsonl` | 本地 JSONL 日志；在 `.env` 中设为空可关闭。 |
| `MANUAL_RUN_TOKEN` | Worker 可选 | 空 | 设置后才启用 `POST /run`、`POST /test-push`；请求需 `Authorization: Bearer ...`。 |

### 本地模拟

| 变量 | 默认 | 说明 |
|---|---|---|
| `SIM_EVENT_ID` | `demo-001` | 模拟事件 ID，也是去重依据。 |
| `SIM_TYPE` | `automatic` | 模拟事件类型。 |
| `SIM_STATUS` | `confirmed` | 模拟事件状态。 |
| `SIM_AUDIENCE` | `paid Codex users (simulated)` | 受众原文测试值。 |
| `SIM_SOURCE_URL` | `https://example.com/mock-reset-event` | 模拟来源链接。 |
| `SIM_EVENT_TIME` | 当前时间 | 可选 ISO 时间。 |
| `SIM_SOURCE_TEXT` | 内置模拟原文 | 可选；受众缺失时放入通知。 |
| `SIM_SUMMARY` | 内置模拟摘要 | 可选。 |

---

## 8. 手动部署到 Cloudflare Worker（不用一键脚本时）

> 如果只是想把项目跑起来，请直接用第 5 节的配置页和一键部署。本节用于理解每一步部署，或集成到你自己的 CI/手动流程。

### 8.1 前置要求

- Cloudflare 账号；
- Node.js 22.19+ 和 npm；
- 已安装 Wrangler（项目已声明 devDependency）：

```bash
npm install
npx wrangler login
```

也可以用 `CLOUDFLARE_API_TOKEN` 做非交互认证，但不要把 token 写进仓库。

### 8.2 创建 KV namespace

公开仓库不包含填有真实 KV id 的 `wrangler.toml`。先复制模板：

```bash
cp wrangler.example.toml wrangler.toml
```

PowerShell：

```powershell
Copy-Item wrangler.example.toml wrangler.toml
```

```bash
npx wrangler kv namespace create MONITOR_KV
```

把输出中的 `id` 填入 `wrangler.toml` 的：

```toml
[[kv_namespaces]]
binding = "MONITOR_KV"
id = "你的真实KV_NAMESPACE_ID"
```

`binding` 名称必须保持 `MONITOR_KV`；`src/storage.js` 使用这个绑定。

### 8.3 设置 Secrets

```bash
npx wrangler secret put SMTP_USER
npx wrangler secret put SMTP_PASS
# 可选：发到另一个邮箱；不设置则默认发给 SMTP_USER
npx wrangler secret put EMAIL_TO
# 可选：PushPlus（需要账号已完成实名认证）
npx wrangler secret put PUSHPLUS_TOKEN
# 可选：Telegram
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
# 可选：启用手动 HTTP 测试接口
npx wrangler secret put MANUAL_RUN_TOKEN
```

这些值不会进入 `wrangler.toml`。使用邮箱渠道时，Wrangler 配置已开启 `nodejs_compat`，这是 Worker 侧 SMTP 库的要求。`SOURCE_ORDER`、`PUSH_MAX_ATTEMPTS`、`PUSH_RETRY_BASE_MS` 等运行参数也可以按同样的方式设为 Secret，或者由一键部署脚本统一从 `.env` 同步。

### 8.4 部署

```bash
npx wrangler deploy
```

部署后：

1. 在 Cloudflare Dashboard → Workers & Pages → 该 Worker → Settings → Triggers 中确认 Cron 已存在；
2. `wrangler.toml` 已声明：

```toml
[triggers]
crons = ["*/15 * * * *"]
```

3. 查看日志：

```bash
npx wrangler tail
```

4. 健康检查：

```bash
curl https://<你的-worker>.workers.dev/health
```

首次 Cron 成功运行只会建立基线，不会补发历史事件；这是由 `NOTIFY_EXISTING_ON_FIRST_RUN` 控制的默认行为。想立刻验证整条链路，请使用下一节的 `/run` 模拟接口。

> Cloudflare 对 Cron Trigger 的新增或修改最多需要约 15 分钟传播，首次自动运行可能晚于部署后的下一个 15 分钟整点。刚部署完短时间没有定时日志时先等待传播；也可以先用 `/run` 验证监控逻辑。

### 8.5 本地调试 Worker

创建 `.dev.vars`（已在 `.gitignore` 中忽略）：

```dotenv
SMTP_USER=你的测试邮箱
SMTP_PASS=你的邮箱授权码
MANUAL_RUN_TOKEN=你的手动接口token
```

运行：

```bash
npx wrangler dev --test-scheduled
```

Wrangler 的测试定时器 URL：

```bash
curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"
```

也可以直接调用手动接口：

```bash
curl -X POST "http://localhost:8787/test-push" \
  -H "Authorization: Bearer 你的手动接口token"
```

---

## 9. 手动接口（部署后测试）

仅在设置了 `MANUAL_RUN_TOKEN` 时 `/run` 和 `/test-push` 才存在；未设置时返回 404，设置了但请求头不对返回 401。

### 9.1 测试推送

```bash
curl -X POST "https://<你的-worker>.workers.dev/test-push" \
  -H "Authorization: Bearer <MANUAL_RUN_TOKEN>"
```

### 9.2 真实抓取一次

```bash
curl -X POST "https://<你的-worker>.workers.dev/run" \
  -H "Authorization: Bearer <MANUAL_RUN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d "{}"
```

### 9.3 模拟一条新事件

```bash
curl -X POST "https://<你的-worker>.workers.dev/run" \
  -H "Authorization: Bearer <MANUAL_RUN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "simulate": {
      "id": "acceptance-2026-001",
      "type": "automatic",
      "status": "confirmed",
      "audience": "Plus/Pro/Business paid Codex users (simulation)",
      "sourceUrl": "https://example.com/mock-reset-event"
    }
  }'
```

预期：返回体 `summary.notified = 1`，配置的邮箱或 PushPlus 收到消息，正文包含：

- 事件时间和类型；
- 状态；
- 原文受众描述 `Plus/Pro/Business paid Codex users (simulation)`；
- 来源链接；
- `请自行判断是否适用于你的订阅（地区+等级）。`

再次用相同 `id` 调用应返回 `duplicate: true` 且不再推送。模拟事件会进入生产 Worker 的状态，但来源固定为 `simulate`，不会占用真实来源事件 ID。

---

## 10. 通知格式

所有文本渠道都发送纯文本正文；PushPlus 使用 `template: "txt"`，避免 Markdown 转义改变来源原文。通知至少包含：

```text
检测到新的 Codex 额度重置事件。

事件时间：2026-12-19 04:00:02 UTC（2026-12-19 12:00:02 北京时间）
事件类型：自动重置（数据源字段：regular）
状态：已确认（数据源状态：latest_reset）
数据源：...

受众描述（数据源原文）：
<数据源给出的原文，不做套餐/地区过滤>

来源链接：<原始链接>
数据源页面：<追踪站页面>

原始公告/说明：
<来源原文>

请自行判断是否适用于你的订阅（地区+等级）。
```

如果源没有独立受众字段：

```text
受众描述（数据源原文）：数据源未提供独立的受众/资格字段。
以下原始文本原样保留；程序未做套餐、地区、等级筛选或改写：
<来源原文>
```

受众原文不截断。为了控制消息长度，`原始公告/说明` 等辅助文本超过 3000 字符会截断并标记“原文过长，已截断”。

---

## 11. 日志、状态和排障

每次运行至少产生：

- `run.started`：运行 ID、模式、数据源顺序、渠道名；
- `source.attempt` / `source.fetched` / `source.failed`：每个源的尝试、事件数、耗时、错误；
- `source.history_failed`：历史页失败但实时 API 仍可用；
- `source.persistent_failure`：同一源连续失败达到 3 次；
- `run.baseline` / `run.bootstrap_notify_existing`；
- `event.historical_ignored`：切换到新数据源时跳过的基线前历史事件；
- `push.attempt_failed`：每次失败尝试、重试延迟；
- `push.sent` / `push.failed`：渠道最终结果；
- `notification.delivered` / `notification.queued_for_retry`；
- `run.summary`：源、新增事件数、可通知数、已通知数、失败数、待重试数等。

本地查看日志：

```bash
type .data\run.jsonl
```

Worker 查看日志：

```bash
npx wrangler tail
```

也可以直接在 Cloudflare Dashboard 的 Workers Logs 中查看（`wrangler.toml` 已开启 observability）。日志中的 token 会被替换为 `[REDACTED]`。

`node run.js status` 输出示例字段：

```json
{
  "initializedAt": "2026-12-18T18:30:00.000Z",
  "seenCount": 12,
  "notifiedCount": 3,
  "pendingCount": 0,
  "sources": {
    "codexreset-live": {
      "lastSuccessAt": "2026-12-18T18:30:00.000Z",
      "consecutiveFailures": 0,
      "lastError": null
    }
  },
  "lastRun": {
    "sourceUsed": "codexreset-live",
    "newEvents": 1,
    "notified": 1
  }
}
```

常见问题：

| 现象 | 排查 |
|---|---|
| `没有配置推送渠道` | 本地 `.env` 填入 `SMTP_USER` + `SMTP_PASS`（或 `PUSHPLUS_TOKEN`）；Worker 使用 `wrangler secret` 注入对应值。 |
| `PushPlus 返回 code=905` | PushPlus 账号未完成实名认证，不能调用发送接口；改用 SMTP 邮件即可。 |
| 邮件认证失败 / `535` / `EAUTH` | 确认填的是邮箱“授权码/应用专用密码”而不是登录密码；确认 SMTP 服务已开启；必要时设置 `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`。 |
| PushPlus 返回 `code=...` | 检查 token、PushPlus 侧是否扫码关注/激活；日志有 `push.attempt_failed`。 |
| 所有源失败 | 看 `run.summary.sources` 和每个源的 `lastError`；下一轮自动重试。 |
| 首次部署没有消息 | 默认首次只建立基线；这是预期行为。用 `simulate` 或 `/test-push` 验证；或临时设置首次也通知。 |
| 数据源成功但没收到消息 | 可能没有新事件、事件状态仍是“推送中”，或事件已通知过。看 `run.summary` 与 `source.fetched`。 |
| 同一事件重复收到 | 先在状态中查 `seen` / `notified`；检查是否用了不同来源不同 ID，或遇到 KV 最终一致性边界。 |

---

## 12. 添加新数据源

1. 新建 `src/sources/<id>.js`，导出一个对象：

```js
import { getJson } from "../http.js";
import { makeEvent, mapEventType } from "../event.js";

export const mySource = {
  id: "my-source",
  label: "My Source",
  pageUrl: "https://example.com/",
  async fetchEvents({ fetchImpl, timeoutMs }) {
    const data = await getJson(fetchImpl, "https://example.com/api/events", { timeoutMs });
    return {
      events: data.events.map((item) =>
        makeEvent({
          sourceId: "my-source",
          sourceLabel: "My Source",
          sourceEventId: String(item.id),
          eventTime: item.occurred_at,
          type: mapEventType(item.type),       // 不要编造类型
          typeOriginal: item.type,
          status: "confirmed",                 // 必须与源的实际语义一致
          statusOriginal: item.status_original,
          audienceOriginal: item.scope ?? null, // 有就原样传，没有就 null
          summaryOriginal: item.summary ?? null,
          sourceTextOriginal: item.text ?? null,
          sourceUrl: item.url,
          sourcePageUrl: "https://example.com/",
        }),
      ),
      meta: {},
    };
  },
};
```

2. 在 `src/sources/index.js` 的 `SOURCES` 中注册。
3. 在 `src/config.js` 的 `DEFAULT_SOURCE_ORDER` 中加入 ID，否则 `SOURCE_ORDER` 会把它识别为未知源。
4. 为解析逻辑加离线 fixture 和测试。
5. 遵循三个硬规则：
   - 受众原文来自源的显式字段，不能从摘要里猜；
   - 没有源证据时不要把状态写成已确认；
   - 不根据账号、地区、套餐做过滤。

如果源只有 HTML 页面：参考 `src/sources/codexreset-live.js` 的历史表解析，使用正则提取稳定字段，HTML 失败时仍保留 API 可用路径。

---

## 13. 验收标准对照

| 验收项 | 对应实现 / 验证方式 |
|---|---|
| Worker 部署后 Cron 按时触发，无需本地常开 | `wrangler.toml` 的 `[triggers] crons = ["*/15 * * * *"]`；部署后 Dashboard 确认；`wrangler tail` 查看定时运行日志 |
| 模拟新事件能收到配置渠道（邮件/PushPlus）通知，正文含受众原文和来源链接 | 本地 `node run.js simulate`；Worker `POST /run` 的 `simulate` 参数；`formatNotification` 测试 |
| 同一事件不重复通知 | 本地重复 `simulate`；状态 `seen`/`notified`；`test/monitor.test.js` 的幂等测试 |
| 代码无账号凭证读取或硬编码密钥 | 代码只访问公开源和推送接口；Secrets 由环境变量/`wrangler secret` 注入；`.gitignore` 忽略 `.env`、`.dev.vars`、`.data/` |

已执行的离线测试：`node --test`，共 30 项，覆盖适配器映射、受众保留、SMTP 配置推断、邮件渠道创建、配置页的 `.env` 校验和密钥脱敏、首次基线、切换源的历史事件过滤、状态升级、去重、源降级、推送重试、失败队列、Worker 路由鉴权。

---

## 14. 已知限制与安全说明

- 这是社区公开信息监控，不保证源的完整性、及时性或永久可用。源 API 变更时适配器会失败并降级，日志会给出原因。
- `codexreset.live` 的实时 API 和历史表不是同一份数据：实时状态较新，历史表可能滞后；历史表只用于补充状态/受众，当前状态以实时 API 为准。
- 部分源没有独立受众字段；程序不会把摘要伪装成“受众原文”，而是保留全部原始文本并明确说明。
- “已宣布”不等于“已到账”；“储存重置”不等于全局自动重置。通知保留源状态和原始链接，最终以原始来源为准。
- Cloudflare KV 的最终一致性使极端边界下可能重复通知；顺序运行、同一 key 的状态更新下不会重复。需要更强一致性时替换为 D1/Durable Object。
- 待重试队列上限 50 条、7 天；这是为了避免状态无限增长。`pending` 也会在状态文件中保存事件的公开信息。
- 推送正文较长时可能触达渠道长度限制：受众原文不截断，其他辅助文本截断；Telegram 自动分段，PushPlus 使用纯文本模板。若 PushPlus 因长度拒绝，事件会进入重试队列并记录错误。
- SMTP 邮件依赖邮箱服务商允许 SMTP 客户端登录；QQ/163 等通常需要开启服务并使用授权码。Cloudflare Worker 不能连接 25 端口，邮件渠道默认使用 465 或 587。
- PushPlus 当前要求账号实名认证才能发送；如果不想实名，请使用已经实现的 SMTP 邮件渠道。
- 配置页面只在本机运行，不会自动成为公网后台；它的端口绑定 `127.0.0.1`。不要把它通过隧道或反向代理暴露到公网。
- 一键部署脚本会自动创建/复用 KV，并把 `.env` 同步为 Cloudflare Secret。首次部署时，Cloudflare 需要一点时间传播 Cron Trigger，最长约 15 分钟。
- 手动接口只有设置 `MANUAL_RUN_TOKEN` 才存在；不要公开分享该 token，也不要把 Worker 的手动接口当作公开 API。
- 本项目没有读取、保存或请求任何 ChatGPT/OpenAI 个人凭证；上报到推送渠道的只有公开事件文本和你的推送 token / SMTP 授权码（由你配置的推送服务或邮箱服务商接收）。

---

## 15. 许可证

本项目采用 [MIT License](LICENSE)。欢迎提交 Issue 或 Pull Request。
