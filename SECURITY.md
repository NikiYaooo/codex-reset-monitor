# 安全说明

## 不要提交的内容

- 不要把 `.env`、`.dev.vars`、`wrangler.toml` 或任何真实密钥提交到仓库；这些文件已经在 `.gitignore` 中忽略。
- 不要在 Issue、Pull Request 或截图中包含 ChatGPT/OpenAI 凭证、PushPlus token、Telegram bot token、邮箱授权码或 Cloudflare API token。
- 配置页的截图应该使用空白或示例配置，不要使用你自己的真实邮箱和通知凭据。

## 密钥如何保存

- 本地：真实配置只保存在 `.env`（Windows 上也是普通本地文件，请勿随项目压缩包发送）。
- Cloudflare：`scripts/deploy.mjs` 通过 `wrangler secret bulk` 写入加密的 Worker Secret。
- 配置页只监听 `127.0.0.1`，需要随机会话 token；请勿通过公网隧道暴露它。

## 报告问题

如果发现可能泄露密钥或导致未授权访问的问题，请使用 GitHub 仓库的 Security Advisories 私下报告，不要在公开 Issue 中附带任何真实凭据或账号数据。
