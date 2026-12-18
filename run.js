#!/usr/bin/env node

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { sendTestNotification } from "./src/channels/index.js";
import { createNodeEmailChannel } from "./src/channels/email-node.js";
import { collectSecrets, createLogger, serializeError } from "./src/logger.js";
import { createFileStore } from "./src/local-store.js";
import { runMonitor } from "./src/monitor.js";
import { normalizeState, stateSummary } from "./src/state.js";

const USAGE = `用法：
  node run.js                       抓取公开数据源并推送新事件
  node run.js --dry-run             只抓取并展示将发生什么，不推送、不写状态
  node run.js simulate              通过完整管线注入一条模拟事件并推送
  node run.js simulate --dry-run    模拟但不实际推送
  node run.js test-push             向已配置渠道发送测试消息
  node run.js status                查看本地状态摘要（不含密钥）

环境变量见 .env.example。本地运行需要 Node.js 18+。
`;

function loadDotEnv(filePath = ".env") {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) {
    return;
  }
  const lines = readFileSync(resolved, "utf8").split(/\r?\n/);
  for (const line of lines) {
    let value = line.trim();
    if (!value || value.startsWith("#")) {
      continue;
    }
    if (value.startsWith("export ")) {
      value = value.slice("export ".length).trim();
    }
    const separator = value.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = value.slice(0, separator).trim();
    if (!key || process.env[key] !== undefined) {
      continue;
    }
    let parsed = value.slice(separator + 1).trim();
    if (parsed.startsWith('"') && parsed.endsWith('"')) {
      parsed = parsed.slice(1, -1);
      parsed = parsed.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else if (parsed.startsWith("'") && parsed.endsWith("'")) {
      parsed = parsed.slice(1, -1);
    }
    process.env[key] = parsed;
  }
}

function buildLocalLogger(env) {
  const configured =
    process.env.LOCAL_LOG_FILE === undefined
      ? ".data/run.jsonl"
      : process.env.LOCAL_LOG_FILE;
  const logFile = configured ? path.resolve(configured) : null;
  if (logFile) {
    mkdirSync(path.dirname(logFile), { recursive: true });
  }
  const sink = (record) => {
    const line = JSON.stringify(record);
    if (record.level === "warn" || record.level === "error") {
      console.error(line);
    } else {
      console.log(line);
    }
    if (logFile) {
      appendFileSync(logFile, `${line}\n`, "utf8");
    }
  };
  return createLogger({ redact: collectSecrets(env), sink });
}

function simulationFromEnv(env) {
  return {
    id: env.SIM_EVENT_ID || "demo-001",
    type: env.SIM_TYPE || "automatic",
    status: env.SIM_STATUS || "confirmed",
    audience: env.SIM_AUDIENCE ?? "paid Codex users (simulated)",
    sourceUrl: env.SIM_SOURCE_URL || "https://example.com/mock-reset-event",
    sourceText: env.SIM_SOURCE_TEXT || undefined,
    summary: env.SIM_SUMMARY || undefined,
    eventTime: env.SIM_EVENT_TIME || undefined,
  };
}

function exitCodeForSummary(summary) {
  if (summary.error) {
    return 1;
  }
  if (summary.pushFailures > 0) {
    return 1;
  }
  return 0;
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    process.stdout.write(USAGE);
    return;
  }
  const command =
    args[0] && !args[0].startsWith("-") ? args[0] : "run";
  const flags = new Set(args.filter((arg) => arg.startsWith("-")));
  const knownCommands = new Set(["run", "simulate", "test-push", "status"]);
  if (!knownCommands.has(command)) {
    throw new Error(`未知命令：${command}\n\n${USAGE}`);
  }
  const unknownFlags = [...flags].filter((flag) => flag !== "--dry-run");
  if (unknownFlags.length > 0) {
    throw new Error(`未知参数：${unknownFlags.join(" ")}\n\n${USAGE}`);
  }
  const dryRun = flags.has("--dry-run");
  if (dryRun && !["run", "simulate"].includes(command)) {
    throw new Error("--dry-run 只适用于 run 或 simulate");
  }

  const env = process.env;
  const logger = buildLocalLogger(env);
  const stateFile = env.LOCAL_STATE_FILE || ".data/state.json";
  const store = createFileStore(stateFile);

  if (command === "status") {
    const state = normalizeState(await store.read(), new Date().toISOString());
    process.stdout.write(`${JSON.stringify(stateSummary(state), null, 2)}\n`);
    return;
  }

  if (command === "test-push") {
    const result = await sendTestNotification(env, {
      logger,
      emailFactory: createNodeEmailChannel,
    });
    process.exitCode = result.results.every((item) => item.ok) ? 0 : 1;
    return;
  }

  const options = {
    logger,
    store,
    dryRun,
    emailFactory: createNodeEmailChannel,
  };
  if (command === "simulate") {
    options.simulate = simulationFromEnv(env);
  }
  const summary = await runMonitor(env, options);
  process.exitCode = exitCodeForSummary(summary);
}

main().catch((error) => {
  const record = {
    ts: new Date().toISOString(),
    level: "error",
    event: "cli.fatal",
    error: serializeError(error),
  };
  console.error(JSON.stringify(record));
  process.exitCode = 1;
});
