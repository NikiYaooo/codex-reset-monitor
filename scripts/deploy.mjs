#!/usr/bin/env node

import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { getConfig } from "../src/config.js";
import { readEnv } from "./lib/env-file.mjs";
import { runProcess } from "./lib/process.mjs";
import { buildSecretUpdates } from "./lib/worker-env.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env");
const configPath = path.join(root, "wrangler.toml");
const exampleConfigPath = path.join(root, "wrangler.example.toml");
const wranglerBin = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");

function say(message) {
  process.stdout.write(`${message}\n`);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function wranglerEnv() {
  return {
    ...process.env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    WRANGLER_SEND_METRICS: "false",
  };
}

async function runWrangler(args, options = {}) {
  return runProcess(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    env: wranglerEnv(),
    ...options,
  });
}

async function installDependencies() {
  if (existsSync(wranglerBin)) {
    return;
  }
  say("未找到 Wrangler，正在安装项目依赖…");
  const candidates =
    process.platform === "win32"
      ? [
          ["npm.cmd", ["install", "--no-audit", "--no-fund"]],
          ["pnpm.cmd", ["install"]],
        ]
      : [
          ["npm", ["install", "--no-audit", "--no-fund"]],
          ["pnpm", ["install"]],
        ];
  for (const [command, args] of candidates) {
    const result = await runProcess(command, args, {
      cwd: root,
      env: wranglerEnv(),
      silent: false,
    });
    if (result.code === 0 && existsSync(wranglerBin)) {
      return;
    }
  }
  throw new Error(
    "依赖安装失败。请先安装 Node.js 22.19+ 与 npm，然后运行 npm install，再重试。",
  );
}

async function ensureAuthenticated() {
  say("检查 Cloudflare 登录状态…");
  const check = await runWrangler(["whoami"], { silent: true });
  if (check.code === 0) {
    say("Cloudflare 已登录。");
    return;
  }
  say("");
  say("需要登录 Cloudflare。浏览器即将打开授权页面；请点击 Allow。");
  say("如果浏览器没有自动打开，请查看下面的输出中的登录链接。");
  say("");
  const login = await runWrangler(["login"], { silent: false });
  if (login.code !== 0) {
    throw new Error("Cloudflare 登录失败或超时，请重试。");
  }
  const verify = await runWrangler(["whoami"], { silent: true });
  if (verify.code !== 0) {
    throw new Error("Cloudflare 登录校验失败，请重试。");
  }
  say("Cloudflare 登录成功。");
}

async function ensureConfig() {
  if (!existsSync(configPath)) {
    if (!existsSync(exampleConfigPath)) {
      throw new Error("缺少 wrangler.example.toml");
    }
    await fs.copyFile(exampleConfigPath, configPath);
    say("已根据模板生成 wrangler.toml。");
  }

  let config = await fs.readFile(configPath, "utf8");
  if (!config.includes("REPLACE_WITH_YOUR_KV_NAMESPACE_ID")) {
    say("使用 wrangler.toml 中已有的 KV 绑定。");
    return;
  }

  say("首次部署：创建 Cloudflare KV namespace MONITOR_KV…");
  const result = await runWrangler(["kv", "namespace", "create", "MONITOR_KV"], {
    silent: true,
  });
  if (result.code !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error("创建 KV namespace 失败。");
  }
  const match =
    result.stdout.match(/id\s*=\s*"([a-f0-9]{32})"/i) ||
    result.stderr.match(/id\s*=\s*"([a-f0-9]{32})"/i);
  if (!match) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error("无法从 Wrangler 输出中解析 KV namespace id。");
  }
  config = config.replace("REPLACE_WITH_YOUR_KV_NAMESPACE_ID", match[1]);
  await fs.writeFile(configPath, config, "utf8");
  say("KV namespace 已创建并写入 wrangler.toml。");
}

async function deployWorker() {
  say("");
  say("开始部署 Worker…");
  const result = await runWrangler(["deploy"], { silent: false });
  if (result.code !== 0) {
    throw new Error("Worker 部署失败。");
  }
  const urlMatch = result.stdout.match(/https:\/\/[^\s]+\.workers\.dev/i);
  return urlMatch ? urlMatch[0] : null;
}

async function syncSecrets() {
  say("");
  say("同步 Worker 环境变量和密钥…");
  const env = await readEnv(envPath);
  const listResult = await runWrangler(["secret", "list"], { silent: true });
  let existing = [];
  if (listResult.code === 0) {
    try {
      existing = JSON.parse(listResult.stdout);
      if (!Array.isArray(existing)) {
        existing = [];
      }
    } catch {
      existing = [];
    }
  }
  const existingNames = new Set(
    existing.map((item) => (typeof item === "string" ? item : item?.name)).filter(Boolean),
  );
  const updates = buildSecretUpdates(env, existingNames);
  const count = Object.keys(updates).length;
  if (count === 0) {
    say("没有需要同步的密钥（将使用 Worker 的默认值）。");
    return;
  }

  const result = await runWrangler(["secret", "bulk"], {
    silent: true,
    input: JSON.stringify(updates),
  });
  if (result.code !== 0) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    throw new Error("同步 Worker 密钥失败。");
  }
  say(`已同步 ${count} 项 Worker 配置（密钥值不会显示）。`);
}

async function main() {
  say("Codex Reset Monitor · 一键部署");
  say("");
  if (!existsSync(envPath)) {
    fail("未找到 .env。请先运行 npm run setup，在页面里保存配置。");
    return;
  }
  const env = await readEnv(envPath);
  const config = getConfig(env);
  if (config.channels.length === 0) {
    fail("没有配置任何通知渠道。请先运行 npm run setup 配置邮箱/PushPlus/Telegram。");
    return;
  }
  say(`通知渠道：${config.channels.map((channel) => channel.name).join("、")}`);

  await installDependencies();
  await ensureAuthenticated();
  await ensureConfig();
  const url = await deployWorker();
  await syncSecrets();

  say("");
  say("部署完成。");
  if (url) {
    say(`Worker 地址：${url}`);
    say(`健康检查：${url}/health`);
  }
  say("首次成功抓取只建立基线，不会补发历史事件；之后按 Cron 每 15 分钟检查。");
}

main().catch((error) => {
  fail(`部署失败：${error?.message || error}`);
});
