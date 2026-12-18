import { getConfig } from "./config.js";
import { ValidationError } from "./errors.js";
import { collectSecrets, createLogger, serializeError } from "./logger.js";
import { runMonitor } from "./monitor.js";
import { sendTestNotification } from "./channels/index.js";
import { createWorkerEmailChannel } from "./channels/email-worker.js";

const MAX_BODY_BYTES = 64 * 1024;

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function workerLogger(env) {
  return createLogger({ redact: collectSecrets(env) });
}

function authorized(request, expected) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return false;
  }
  const supplied = header.slice("Bearer ".length);
  if (supplied.length !== expected.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < supplied.length; index += 1) {
    difference |= supplied.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function readJsonBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new ValidationError("请求体过大");
  }
  if (!text.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new ValidationError("请求体必须是 JSON 对象");
  }
}

async function handleRun(request, env, logger) {
  let body;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonResponse({ ok: false, error: error.message }, 400);
    }
    throw error;
  }
  const options = {};
  options.emailFactory = createWorkerEmailChannel;
  if (body.simulate) {
    options.simulate =
      typeof body.simulate === "object" && !Array.isArray(body.simulate)
        ? body.simulate
        : {};
  }
  try {
    const summary = await runMonitor(env, options);
    return jsonResponse(
      { ok: !summary.error, summary },
      summary.error ? 502 : 200,
    );
  } catch (error) {
    if (error instanceof ValidationError) {
      return jsonResponse({ ok: false, error: error.message }, 400);
    }
    logger.error("manual_run.failed", { error: serializeError(error) });
    return jsonResponse({ ok: false, error: "运行失败，请查看 Worker 日志" }, 500);
  }
}

async function handleTestPush(env, logger) {
  try {
    const result = await sendTestNotification(env, {
      logger,
      emailFactory: createWorkerEmailChannel,
    });
    return jsonResponse(
      { ok: result.ok, results: result.results },
      result.ok ? 200 : 502,
    );
  } catch (error) {
    logger.error("manual_test_push.failed", { error: serializeError(error) });
    return jsonResponse({ ok: false, error: error.message || "测试推送失败" }, 500);
  }
}

export default {
  async scheduled(controller, env, ctx) {
    const logger = workerLogger(env);
    ctx.waitUntil(
      runMonitor(env, { emailFactory: createWorkerEmailChannel }).catch((error) => {
        logger.error("run.fatal", {
          trigger: controller?.cron || null,
          scheduledTime: controller?.scheduledTime || null,
          error: serializeError(error),
        });
      }),
    );
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && (request.method === "GET" || request.method === "HEAD")) {
      return jsonResponse({
        ok: true,
        service: "codex-reset-monitor",
        time: new Date().toISOString(),
      });
    }

    if (url.pathname !== "/run" && url.pathname !== "/test-push") {
      return jsonResponse({ ok: false, error: "not found" }, 404);
    }
    if (request.method !== "POST") {
      return jsonResponse({ ok: false, error: "method not allowed" }, 405, {
        allow: "POST",
      });
    }
    if (!env.MANUAL_RUN_TOKEN) {
      return jsonResponse({ ok: false, error: "not found" }, 404);
    }
    if (!authorized(request, env.MANUAL_RUN_TOKEN)) {
      return jsonResponse({ ok: false, error: "unauthorized" }, 401, {
        "www-authenticate": "Bearer",
      });
    }

    // Validate configuration before accepting the manual action.
    try {
      getConfig(env);
    } catch (error) {
      return jsonResponse({ ok: false, error: error.message }, 500);
    }

    const logger = workerLogger(env);
    if (url.pathname === "/test-push") {
      return handleTestPush(env, logger);
    }
    return handleRun(request, env, logger);
  },
};
