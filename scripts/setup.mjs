#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readEnvFile } from "./lib/env-file.mjs";
import { parseEnvContent } from "./lib/env-file.mjs";
import { publicProviderDefinitions } from "./lib/providers.mjs";
import {
  buildUpdatesFromForm,
  initialConfigFromEnv,
} from "./lib/setup-config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(root, ".env");
const webDir = path.join(root, "web");
const token = randomBytes(24).toString("hex");
const noOpen = process.argv.includes("--no-open");
const port = Number.parseInt(process.env.SETUP_PORT || "0", 10) || 0;

const state = {
  job: null,
  child: null,
};

function stripAnsi(text) {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\r/g, "");
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, status, text, contentType) {
  response.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(text);
}

function tokenMatches(request) {
  const supplied = request.headers["x-setup-token"];
  if (typeof supplied !== "string" || supplied.length !== token.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(token));
}

async function readBody(request, limit = 128 * 1024) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) {
      throw new Error("请求内容过大");
    }
  }
  return body;
}

function appendLine(job, raw) {
  const cleaned = stripAnsi(raw).trimEnd();
  if (!cleaned) {
    return;
  }
  for (const line of cleaned.split("\n")) {
    const trimmed = line.length > 4000 ? `${line.slice(0, 4000)}…` : line;
    job.lines.push(trimmed);
  }
  if (job.lines.length > 800) {
    job.lines.splice(0, job.lines.length - 800);
  }
}

function consumeStream(job, stream, onBuffer) {
  let pending = "";
  stream.on("data", (chunk) => {
    pending += chunk.toString();
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() || "";
    for (const part of parts) {
      appendLine(job, part);
    }
  });
  stream.on("end", () => {
    if (pending) {
      appendLine(job, pending);
    }
    onBuffer?.();
  });
}

function startJob(kind) {
  if (state.job?.running) {
    return false;
  }
  const args = kind === "deploy" ? ["scripts/deploy.mjs"] : ["run.js", "test-push"];
  const label = kind === "deploy" ? "一键部署" : "发送测试通知";
  const job = {
    kind,
    label,
    running: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    success: null,
    exitCode: null,
    url: null,
    lines: [],
  };
  state.job = job;
  appendLine(job, `${label} 开始…`);

  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: root,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    job.running = false;
    job.success = false;
    job.finishedAt = new Date().toISOString();
    appendLine(job, `启动失败：${error.message}`);
    return true;
  }
  state.child = child;
  consumeStream(job, child.stdout);
  consumeStream(job, child.stderr);
  child.on("error", (error) => {
    job.running = false;
    job.success = false;
    job.finishedAt = new Date().toISOString();
    appendLine(job, `启动失败：${error.message}`);
    state.child = null;
  });
  child.on("close", (code) => {
    job.running = false;
    job.success = code === 0;
    job.exitCode = code ?? 1;
    job.finishedAt = new Date().toISOString();
    const urlLine = job.lines.join("\n").match(/https:\/\/[^\s]+\.workers\.dev/i);
    job.url = urlLine ? urlLine[0] : null;
    appendLine(
      job,
      code === 0 ? `${label} 完成。` : `${label} 失败（退出码 ${code ?? "unknown"}）。`,
    );
    state.child = null;
  });
  return true;
}

function openBrowser(url) {
  let command;
  let args;
  if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", url];
  } else if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else {
    command = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is printed to the terminal anyway.
  }
}

async function buildInitialConfig() {
  return initialConfigFromEnv(parseEnvContent(await readEnvFile(envPath)));
}

async function serveHtml(response) {
  const template = await fs.readFile(path.join(webDir, "setup.html"), "utf8");
  const bootstrap = {
    token,
    config: await buildInitialConfig(),
    providers: publicProviderDefinitions(),
  };
  const json = JSON.stringify(bootstrap)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
  const html = template.replace(
    "<!--__SETUP_BOOTSTRAP__-->",
    `<script id="setup-bootstrap" type="application/json">${json}</script>`,
  );
  sendText(response, 200, html, "text/html; charset=utf-8");
}

async function handleRequest(request, response) {
  const url = new URL(request.url, "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/") {
    await serveHtml(response);
    return;
  }
  if (request.method === "GET" && url.pathname === "/setup.css") {
    sendText(
      response,
      200,
      await fs.readFile(path.join(webDir, "setup.css"), "utf8"),
      "text/css; charset=utf-8",
    );
    return;
  }
  if (request.method === "GET" && url.pathname === "/setup.js") {
    sendText(
      response,
      200,
      await fs.readFile(path.join(webDir, "setup.js"), "utf8"),
      "text/javascript; charset=utf-8",
    );
    return;
  }
  if (url.pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }

  if (url.pathname.startsWith("/api/") && !tokenMatches(request)) {
    sendJson(response, 403, { ok: false, error: "forbidden" });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/job") {
    sendJson(response, 200, { ok: true, job: state.job });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/save") {
    if (state.job?.running) {
      sendJson(response, 409, {
        ok: false,
        error: "后台任务正在运行，请等待任务结束后再修改配置。",
      });
      return;
    }
    try {
      const raw = await readBody(request);
      let form;
      try {
        form = JSON.parse(raw);
      } catch {
        throw new Error("请求内容不是有效的 JSON");
      }
      const currentContent = await readEnvFile(envPath);
      const result = buildUpdatesFromForm(currentContent, form);
      await fs.writeFile(envPath, result.content, "utf8");
      sendJson(response, 200, {
        ok: true,
        message: "配置已保存。",
        config: initialConfigFromEnv(result.env),
      });
    } catch (error) {
      sendJson(response, 400, { ok: false, error: error.message || "保存失败" });
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/test") {
    if (state.job?.running) {
      sendJson(response, 409, {
        ok: false,
        error: "已有后台任务正在运行，请等待任务结束。",
      });
      return;
    }
    if (!existsSync(envPath)) {
      sendJson(response, 400, { ok: false, error: "请先保存配置" });
      return;
    }
    startJob("test");
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/deploy") {
    if (state.job?.running) {
      sendJson(response, 409, {
        ok: false,
        error: "已有后台任务正在运行，请等待任务结束。",
      });
      return;
    }
    if (!existsSync(envPath)) {
      sendJson(response, 400, { ok: false, error: "请先保存配置" });
      return;
    }
    startJob("deploy");
    sendJson(response, 200, { ok: true });
    return;
  }

  sendJson(response, 404, { ok: false, error: "not found" });
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error("setup request failed:", error?.message || error);
    if (!response.headersSent) {
      sendJson(response, 500, { ok: false, error: "本机配置服务出错，请查看终端日志" });
    } else {
      response.end();
    }
  });
});

server.on("error", (error) => {
  console.error(`配置页面启动失败：${error.message}`);
  process.exitCode = 1;
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const pageUrl = `http://127.0.0.1:${actualPort}/`;
  console.log("");
  console.log("Codex Reset Monitor 配置页面已启动：");
  console.log(pageUrl);
  console.log("");
  console.log("这个服务只监听本机，密钥不会离开这台电脑。");
  console.log("在浏览器完成配置后，可以点击“保存并一键部署”。");
  console.log("按 Ctrl+C 退出。");
  console.log("");
  if (!noOpen) {
    openBrowser(pageUrl);
  }
});
