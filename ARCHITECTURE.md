# 架构说明

## 1. 目标与边界

本项目的唯一职责是：**从公开来源发现新的 Codex 额度重置事件，并在事件状态为已确认或已宣布时通知用户**。

边界：

- 输入只有公开的 HTTP JSON/HTML 数据；
- 不登录、不读取账号、不调用需要认证的接口；
- 不判断用户所在地区/套餐/等级；
- 不做个人额度查询，也不尝试查询个人 reset 时间；
- 输出是推送消息和运营状态，不是对用户账号是否到账的保证。

## 2. 组件

```text
                    ┌────────────────────────────┐
                    │ Cloudflare Cron */15       │
                    │ 或 node run.js             │
                    └──────────────┬─────────────┘
                                   │
                                   ▼
   ┌────────────────────────────────────────────────────────┐
   │ src/monitor.js  运行编排                                │
   │  配置 → 取源 → 归一化 → 去重 → 触发判断 → 推送 → 状态  │
   └───────┬───────────────────────┬────────────────────────┘
           │                       │
           ▼                       ▼
 ┌──────────────────┐     ┌──────────────────────────────┐
 │ src/sources/*    │     │ src/channels/*               │
 │ 三个公开源适配器 │     │ 邮件 / PushPlus / Telegram   │
 │ 统一事件结构     │     │ 重试 / 分段 / 结果汇总       │
 └──────────────────┘     └──────────────────────────────┘
           │                       │
           └───────────┬───────────┘
                       ▼
           ┌────────────────────────────┐
           │ storage: KV / JSON 文件    │
           │ seen / notified / pending  │
           │ source snapshots           │
           └────────────────────────────┘
```

文件职责：

| 文件 | 职责 |
|---|---|
| `src/worker.js` | Cloudflare Worker 入口：`scheduled` 定时运行；可选受保护的手动 `/run`、`/test-push`；`/health` |
| `run.js` | 本地入口：`.env` 加载、文件状态、JSONL 日志、命令分发 |
| `src/monitor.js` | 核心编排：源降级、基线、事件处理、待重试队列、状态写入 |
| `src/config.js` | 环境变量解析、默认值、渠道检测、安全校验 |
| `src/event.js` | 事件归一化、类型/状态映射、模拟事件构造、X 链接规范键 |
| `src/format.js` | 通知标题/正文组装，受众原文保留，辅助文本截断 |
| `src/sources/*.js` | 公开数据源适配器和 HTML 表格解析 |
| `src/channels/*.js` | SMTP 邮件、PushPlus、Telegram 发送，指数退避重试，Telegram 消息分段 |
| `src/channels/email-worker.js` | Cloudflare Worker 侧 SMTP：`worker-mailer` + `cloudflare:sockets`，需要 `nodejs_compat` |
| `src/channels/email-node.js` | 本地 Node 侧 SMTP：`nodemailer` |
| `src/logger.js` | JSON 日志、密钥脱敏、错误序列化 |
| `src/storage.js` | KV 存储和测试用内存存储 |
| `src/local-store.js` | Node 文件存储（临时文件 + rename） |
| `src/state.js` | 状态结构、兼容归一化、摘要 |
| `web/setup.html` / `setup.css` / `setup.js` | 本机配置向导页面：渠道、数据源、高级设置、测试通知、实时部署日志 |
| `scripts/setup.mjs` | 本机配置服务：`127.0.0.1`、随机会话 token、`.env` 保存、启动测试/部署子进程 |
| `scripts/deploy.mjs` | 一键部署编排：检查依赖/登录、KV、Wrangler 部署、Secret 同步 |
| `scripts/lib/*` | `.env` 读写、配置校验、SMTP 服务商定义、Worker Secret 键白名单 |
| `wrangler.example.toml` | 公开仓库的配置模板；真实 `wrangler.toml` 被 git 忽略 |
| `setup.cmd` / `deploy.cmd` / `setup.sh` / `deploy.sh` | 双击或命令行的一键入口包装 |

配置与部署路径：

```text
本机浏览器
   │  HTTP + 随机会话 token（仅 127.0.0.1）
   ▼
scripts/setup.mjs ──保存──▶ .env（git 忽略）
   │
   ├── 测试通知 ──▶ node run.js test-push
   │
   └── 一键部署 ──▶ scripts/deploy.mjs
                       │
                       ├── wrangler login（按需打开浏览器）
                       ├── 生成/复用 wrangler.toml + KV namespace
                       ├── wrangler deploy
                       └── wrangler secret list/bulk 同步密钥
                                  │
                                  ▼
                         Cloudflare Worker 运行时
```

## 3. 数据流

### 3.1 抓取

`SOURCE_ORDER` 定义优先级。每一轮按顺序：

1. 调用当前源的适配器，设置独立超时；
2. 成功且能解析：把该源作为本轮使用源，停止尝试后面的源；
3. 失败：记录错误、更新连续失败计数，继续下一个源；
4. 全部失败：记录 `run.sources_failed`，不建立基线，但可以补发待重试事件。

这样既满足“一个源失败不影响其他源”，也避免多个源同时报告同一事件造成重复通知。

### 3.2 归一化

每个源将原始字段映射成统一事件：

```js
{
  key,                 // sourceId + 稳定 sourceEventId
  canonicalKey,        // X/Twitter 状态 ID，跨源去重用
  sourceId, sourceLabel,
  eventTime, announcedAt,
  type,                // automatic | banked | paid | unknown
  typeOriginal,        // 源字段原文
  status,              // confirmed | announced | rolling_out | unknown
  statusOriginal,      // 源状态原文
  audienceOriginal,    // 源给出的受众/资格原文，或 null
  summaryOriginal,     // 源摘要/说明
  sourceTextOriginal,  // 源原始公告/说明文本
  sourceUrl, sourcePageUrl
}
```

原则：

- 源字段和统一字段分开保存，通知里同时展示；
- 没有证据时保留 `unknown`，不把预测、watch、policy 当成重置；
- 受众不推导、不补全、不筛选；
- 无受众字段时在通知中明确说明并展示原始文本。

### 3.3 去重

三种键：

1. `event.key`：同一来源内的稳定事件 ID；
2. `event.canonicalKey`：同一 X 状态链接的跨来源键；
3. 状态中的 `seen` / `notified` / `pending`。

首次成功抓取时（默认）：

- 本轮所有事件写入 `seen`；
- `initializedAt` 写入当前时间；
- 不发送历史消息。

切换数据源时，事件时间早于 `initializedAt` 的已确认/已宣布事件会写入 `seen` 并计数为 `historicalIgnored`，不补发历史通知；之后发生或宣布的事件仍按正常规则通知。`NOTIFY_EXISTING_ON_FIRST_RUN=true` 的首次运行不受此过滤。

之后：

- 已 `seen` 或 `pending` 的事件跳过；
- 状态不是 confirmed/announced 的不标记 `seen`，等待状态升级；
- 至少一个渠道成功后才写入 `notified` 和 `seen`；
- 全部渠道失败的事件进入 `pending`，下一轮补发。

### 3.4 推送

每个渠道独立重试。邮件渠道：

```text
SMTP_USER + SMTP_PASS
  → 常见邮箱按域名推断 SMTP_HOST / 端口 / TLS
  → Worker: worker-mailer（Cloudflare TCP Socket，465/587）
  → 本地: nodemailer
  → 发送纯文本邮件（主题=通知标题，正文=通知正文）
```

PushPlus：

```text
POST https://www.pushplus.plus/send
{
  "token": "<env>",
  "title": "...",
  "content": "...",
  "template": "txt"
}
```

重试次数为 `PUSH_MAX_ATTEMPTS`（默认 4，含首次），指数退避基数为 `PUSH_RETRY_BASE_MS`。

Telegram 使用：

```text
POST https://api.telegram.org/bot<token>/sendMessage
```

Telegram 文本按 4000 字符分段；token 和 SMTP 授权码不出现在日志或错误摘要中。Cloudflare Worker 不能连接 SMTP 25 端口，因此邮件渠道使用 465（隐式 TLS）或 587（STARTTLS）。

### 3.5 状态持久化

Worker 状态 key：`codex-reset-monitor:state:v1`，绑定名称 `MONITOR_KV`。

本地默认文件：`.data/state.json`。

状态结构：

```json
{
  "version": 1,
  "initializedAt": "2026-12-18T18:30:00.000Z",
  "updatedAt": "2026-12-18T18:45:00.000Z",
  "seen": {
    "codexreset-live:current:confirmed:...": "2026-12-18T18:45:00.000Z"
  },
  "notified": {
    "codexreset-live:current:confirmed:...": "2026-12-18T18:45:00.000Z"
  },
  "pending": [
    {
      "event": { "...": "完整归一化事件" },
      "queuedAt": "2026-12-18T18:45:00.000Z",
      "attempts": 1,
      "lastError": "pushplus: ..."
    }
  ],
  "sources": {
    "codexreset-live": {
      "lastAttemptAt": "...",
      "lastSuccessAt": "...",
      "consecutiveFailures": 0,
      "lastError": null,
      "snapshot": [
        {
          "key": "...",
          "eventTime": "...",
          "type": "automatic",
          "status": "confirmed",
          "audienceOriginal": "...",
          "sourceUrl": "..."
        }
      ]
    }
  },
  "lastRun": {
    "sourceUsed": "codexreset-live",
    "newEvents": 1,
    "notified": 1
  }
}
```

快照仅保留每个源最近 30 条事件的必要字段和截断后的摘要；`seen`/`notified` 不包含密钥。

## 4. 失败模型

| 场景 | 行为 |
|---|---|
| 单个源 HTTP 错误/超时/JSON 损坏 | 记录 `source.failed`，降级下一个源 |
| 历史页解析失败但实时 API 成功 | 记录 `source.history_failed`，继续使用 API |
| 全部源失败 | 记录 `run.sources_failed`；不覆盖源成功时间；保留旧快照；下一轮重试 |
| 单个源连续失败 >= 3 | 记录 `source.persistent_failure` |
| 邮件/PushPlus/Telegram 临时失败 | 指数退避，默认 4 次尝试 |
| 全部渠道仍失败 | 事件进 `pending`，不写 `notified`，下一轮补发 |
| 一个渠道成功、一个失败 | 标记事件已通知，失败渠道写入日志；不重复群发 |
| 状态读写失败 | 抛出错误并写 `state.read_failed` / `state.write_failed`；本轮总结缺失 |
| `pending` 过期/超长 | 记录错误并丢弃，避免状态无限增长 |

## 5. 运行模式

### 配置与部署（本机）

- 配置页服务只监听 `127.0.0.1`，不是公网后台；页面请求需要随机生成的 `X-Setup-Token`，跨站请求不能读取。
- 服务端不把密钥写入日志；页面初始数据只包含邮箱/用户名、是否已有密钥等标记，不返回已保存的 token 或授权码。
- 保存配置时会把邮箱、PushPlus、Telegram 三组中未启用的渠道清空，并用 `src/config.js` 的同一套规则验证。
- `scripts/deploy.mjs` 先检查 `.env` 和 Cloudflare 登录，再生成/复用 `wrangler.toml`；首次部署自动创建 KV。
- `wrangler secret list` 返回现有 Secret 名称；部署脚本只更新配置中出现的键，并对已存在但配置中为空的键写 `null` 删除。密钥值通过 stdin 发送，不出现在命令行参数或日志。
- 配置页的“发送测试通知”调用本地 `run.js test-push`；“保存并一键部署”调用 `scripts/deploy.mjs` 并把日志通过轮询返回页面。

### Worker

- `scheduled()` → `runMonitor(env)`；
- 状态来自 `MONITOR_KV`；
- 日志走 Cloudflare 日志；
- `fetch()` 只暴露 `/health`，以及配置了 token 才存在的 `/run`、`/test-push`。

### 本地

- `run.js` 加载 `.env`，使用文件状态和 JSONL 日志；
- `run`：真实抓取；
- `simulate`：不访问公开源，按同一事件管线注入 `simulate` 来源事件；
- `test-push`：只验证渠道；
- `--dry-run`：不写状态、不推送。

## 6. 扩展点

- **新数据源**：实现 `fetchEvents`，在 `src/sources/index.js` 注册，在 `DEFAULT_SOURCE_ORDER` 加 ID。
- **新推送渠道**：实现 `createXxxChannel`，注册到 `src/channels/index.js`；沿用 `withRetry` 和密钥脱敏。
- **更强一致性**：把 `src/storage.js` 的 KV 适配器替换为 D1 或 Durable Object，保留 `read()/write()` 接口和状态结构。

## 7. 关键取舍

1. **优先级降级而非全部源聚合**：避免重复通知，符合题目“按可用性降级”的意图。默认把能识别 `scheduled_reset` 的 `codex-resets` 放在首位，因为实测 `codexreset.live` 会在公告阶段停留在 `NOT YET`；代价是低优先级源独有的其他早期信号仍可能被忽略，可通过 `SOURCE_ORDER` / 配置页调整。
2. **首次基线不补发**：避免部署即刷屏，符合“只有新出现的事件才触发”。代价是部署前刚发生的当前事件不会首次通知。
3. **KV 最终一致**：符合 Worker + KV 的部署约束；极端边界可能重复。文档已明确，严格语义需 D1/Durable Object。
4. **保留原始受众**：不推断、不筛选，宁可显示“源未提供独立字段”并附原文，避免误判漏报。
5. **纯文本通知**：邮件正文为纯文本，PushPlus 用 `txt` 模板，防止 Markdown 渲染改变受众原文和链接的可见性。
