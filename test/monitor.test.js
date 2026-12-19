import test from "node:test";
import assert from "node:assert/strict";
import { runMonitor } from "../src/monitor.js";
import { createMemoryStore } from "../src/storage.js";
import { fixture, baseEnv, jsonResponse, textResponse, testLogger } from "../support/helpers.js";

const DAY_1 = new Date("2026-12-19T00:00:00Z");
const DAY_2 = new Date("2026-12-19T00:15:00Z");
const DAY_3 = new Date("2026-12-19T00:30:00Z");

function idleApi() {
  return {
    code: "NOT YET",
    checkedAt: "2026-12-19T10:00:00Z",
    latestConfirmed: null,
    latestSignal: { finding: "no_signal" },
  };
}

test("首次基线不推送；新事件推送一次；同一事件不重复推送", async () => {
  const records = [];
  const store = createMemoryStore();
  let apiPayload = JSON.parse(fixture("codexreset-live-idle.json"));
  let pushCalls = 0;
  const pushed = [];
  const fetchImpl = async (url, init) => {
    if (url === "https://codexreset.live/api/status") {
      return jsonResponse(apiPayload);
    }
    if (url === "https://codexreset.live/codex-reset-history") {
      return textResponse(fixture("codexreset-history.html"));
    }
    if (url === "https://push.test/send") {
      pushCalls += 1;
      pushed.push(JSON.parse(init.body));
      return jsonResponse({ code: 200, msg: "ok" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = baseEnv();
  const options = {
    store,
    fetchImpl,
    sleep: async () => {},
    logger: testLogger(records),
  };

  const first = await runMonitor(env, { ...options, now: DAY_1 });
  assert.equal(first.baseline, true);
  assert.equal(first.bootstrapEvents, 3);
  assert.equal(first.notified, 0);
  assert.equal(pushCalls, 0);
  assert.equal(store.peek().initializedAt, DAY_1.toISOString());

  apiPayload = JSON.parse(fixture("codexreset-live-yes.json"));
  const second = await runMonitor(env, { ...options, now: DAY_2 });
  assert.equal(second.baseline, false);
  assert.equal(second.newEvents, 1);
  assert.equal(second.notified, 1);
  assert.equal(second.pushFailures, 0);
  assert.equal(pushCalls, 1);
  assert.equal(pushed.length, 1);
  assert.ok(pushed[0].content.includes("https://x.com/thsottiaux/status/2999000000000000001"));
  assert.ok(pushed[0].content.includes("请自行判断是否适用于你的订阅（地区+等级）。"));
  assert.equal(store.peek().seen["codexreset-live:current:confirmed:2026-12-19T04:00:02.000Z:global"] !== undefined, true);

  const third = await runMonitor(env, { ...options, now: DAY_3 });
  assert.equal(third.newEvents, 0);
  assert.equal(third.notified, 0);
  assert.equal(pushCalls, 1);
});

test("rolling_out 不触发；后续确认触发；同一模拟事件不重复", async () => {
  const store = createMemoryStore();
  let pushCalls = 0;
  const fetchImpl = async (url) => {
    if (url === "https://push.test/send") {
      pushCalls += 1;
      return jsonResponse({ code: 200, msg: "ok" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = baseEnv();
  const options = { store, fetchImpl, sleep: async () => {}, logger: testLogger() };
  const simulation = {
    id: "upgrade-001",
    type: "automatic",
    audience: "Paid Codex users",
    sourceUrl: "https://example.com/upgrade-001",
  };

  const rolling = await runMonitor(
    env,
    { ...options, simulate: { ...simulation, status: "rolling_out" }, now: DAY_1 },
  );
  assert.equal(rolling.notified, 0);
  assert.equal(rolling.pushFailures, 0);
  assert.equal(pushCalls, 0);
  assert.equal(store.peek().pending.length, 0);

  const confirmed = await runMonitor(
    env,
    { ...options, simulate: { ...simulation, status: "confirmed" }, now: DAY_2 },
  );
  assert.equal(confirmed.notified, 1);
  assert.equal(pushCalls, 1);

  const duplicate = await runMonitor(
    env,
    { ...options, simulate: { ...simulation, status: "confirmed" }, now: DAY_3 },
  );
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.notified, 0);
  assert.equal(pushCalls, 1);
});

test("推送失败进入待重试队列；下一次成功运行补发", async () => {
  const store = createMemoryStore();
  let pushMode = "fail";
  let pushCalls = 0;
  const fetchImpl = async (url) => {
    if (url === "https://push.test/send") {
      pushCalls += 1;
      if (pushMode === "fail") {
        return jsonResponse({ code: 500, msg: "temporary failure" }, 500);
      }
      return jsonResponse({ code: 200, msg: "ok" });
    }
    if (url === "https://codexreset.live/api/status") {
      return jsonResponse({ code: "NOT YET", latestConfirmed: null });
    }
    if (url === "https://codexreset.live/codex-reset-history") {
      return textResponse("<table></table>");
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = baseEnv({ PUSH_MAX_ATTEMPTS: "2" });
  const options = { store, fetchImpl, sleep: async () => {}, logger: testLogger() };

  const failed = await runMonitor(
    env,
    {
      ...options,
      simulate: {
        id: "pending-001",
        status: "confirmed",
        audience: "Plus users",
        sourceUrl: "https://example.com/pending-001",
      },
      now: DAY_1,
    },
  );
  assert.equal(pushCalls, 2);
  assert.equal(failed.notified, 0);
  assert.equal(failed.pushFailures, 1);
  assert.equal(failed.queuedForRetry, 1);
  assert.equal(store.peek().pending.length, 1);

  pushMode = "ok";
  const recovered = await runMonitor(env, { ...options, now: DAY_2 });
  assert.equal(pushCalls, 3);
  assert.equal(recovered.pendingRetried, 1);
  assert.equal(recovered.pendingDelivered, 1);
  assert.equal(recovered.notified, 1);
  assert.equal(recovered.error, null);
  assert.equal(store.peek().pending.length, 0);
  assert.equal(Object.keys(store.peek().notified).length, 1);
});

test("主数据源失败时自动降级到下一个源，并记录连续失败", async () => {
  const store = createMemoryStore();
  const fetchImpl = async (url) => {
    if (url.startsWith("https://codexreset.live/")) {
      return jsonResponse({ error: "unavailable" }, 503);
    }
    if (url === "https://codex-resets.com/api/v1/status") {
      return jsonResponse({
        data: {
          latest_reset: null,
          scheduled_reset: null,
          active_watch: null,
          stats: {},
        },
        meta: {},
      });
    }
    if (url === "https://push.test/send") {
      throw new Error("Push must not be called for an empty baseline");
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const env = baseEnv({ SOURCE_ORDER: "codexreset-live,codex-resets" });
  const summary = await runMonitor(env, {
    store,
    fetchImpl,
    sleep: async () => {},
    logger: testLogger(),
    now: DAY_1,
  });
  assert.equal(summary.sourceUsed, "codex-resets");
  assert.equal(summary.sources[0].ok, false);
  assert.equal(summary.sources[1].ok, true);
  assert.equal(summary.sourcesFailed, 1);
  assert.equal(summary.error, null);
  assert.equal(store.peek().sources["codexreset-live"].consecutiveFailures, 1);
  assert.match(store.peek().sources["codexreset-live"].lastError, /HTTP 503/);
});

test("全部数据源失败时不建立基线并返回明确错误", async () => {
  const store = createMemoryStore();
  const fetchImpl = async () => jsonResponse({ error: "down" }, 503);
  const summary = await runMonitor(baseEnv({ SOURCE_ORDER: "codexreset-live" }), {
    store,
    fetchImpl,
    sleep: async () => {},
    logger: testLogger(),
    now: DAY_1,
  });
  assert.match(summary.error, /全部数据源抓取失败/);
  assert.equal(summary.baseline, false);
  assert.equal(summary.notified, 0);
  assert.equal(store.peek().initializedAt, null);
  assert.equal(store.peek().sources["codexreset-live"].consecutiveFailures, 1);
});

test("切换数据源时不补发基线前的旧事件，只通知新公告", async () => {
  const store = createMemoryStore({
    version: 1,
    initializedAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    seen: {},
    notified: {},
    pending: [],
    sources: {},
    lastRun: null,
  });
  let pushCalls = 0;
  const pushed = [];
  const fetchImpl = async (url, init) => {
    if (url === "https://codex-resets.com/api/v1/status") {
      return jsonResponse(JSON.parse(fixture("codexresets-status.json")));
    }
    if (url === "https://push.test/send") {
      pushCalls += 1;
      pushed.push(JSON.parse(init.body));
      return jsonResponse({ code: 200, msg: "ok" });
    }
    throw new Error(`Unexpected fetch ${url}`);
  };
  const summary = await runMonitor(
    baseEnv({ SOURCE_ORDER: "codex-resets" }),
    {
      store,
      fetchImpl,
      sleep: async () => {},
      logger: testLogger(),
      now: new Date("2026-12-19T18:50:00Z"),
    },
  );
  assert.equal(summary.sourceUsed, "codex-resets");
  assert.equal(summary.baseline, false);
  assert.equal(summary.historicalIgnored, 1);
  assert.equal(summary.newEvents, 1);
  assert.equal(summary.notifiableEvents, 1);
  assert.equal(summary.notified, 1);
  assert.equal(pushCalls, 1);
  assert.ok(pushed[0].content.includes("已宣布"));
  assert.ok(pushed[0].content.includes("A banked reset will be added"));
  const state = store.peek();
  assert.equal(
    state.seen["codex-resets:3000000000000000001"] !== undefined,
    true,
  );
  assert.equal(
    state.notified["codex-resets:3000000000000000002"] !== undefined,
    true,
  );
  assert.equal(
    state.notified["codex-resets:3000000000000000001"] === undefined,
    true,
  );
});
