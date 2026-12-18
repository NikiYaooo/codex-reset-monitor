import { readFileSync } from "node:fs";
import { createLogger } from "../src/logger.js";

export function fixture(name) {
  return readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), "utf8");
}

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function textResponse(value, status = 200) {
  return new Response(value, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export function testLogger(records = []) {
  return createLogger({
    sink: (record) => records.push(record),
  });
}

export function baseEnv(overrides = {}) {
  return {
    SOURCE_ORDER: "codexreset-live",
    PUSHPLUS_TOKEN: "test-pushplus-token",
    PUSHPLUS_ENDPOINT: "https://push.test/send",
    PUSH_MAX_ATTEMPTS: "1",
    PUSH_RETRY_BASE_MS: "0",
    ...overrides,
  };
}

export async function sourceFetch(url, apiPayload, historyHtml) {
  if (url === "https://codexreset.live/api/status") {
    return jsonResponse(apiPayload);
  }
  if (url === "https://codexreset.live/codex-reset-history") {
    return textResponse(historyHtml);
  }
  throw new Error(`Unexpected source fetch: ${url}`);
}
