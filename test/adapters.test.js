import test from "node:test";
import assert from "node:assert/strict";
import { codexresetLiveSource, parseCodexResetHistory } from "../src/sources/codexreset-live.js";
import { codexResetsSource } from "../src/sources/codex-resets.js";
import { whenAiResetSource } from "../src/sources/whenaireset.js";
import { fixture, jsonResponse, textResponse, testLogger } from "../support/helpers.js";

test("codexreset.live 历史表解析：保留状态、类型、受众原文和来源链接", () => {
  const events = parseCodexResetHistory(fixture("codexreset-history.html"));
  assert.equal(events.length, 3);

  const confirmed = events[0];
  assert.equal(confirmed.sourceId, "codexreset-live");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.type, "automatic");
  assert.equal(confirmed.typeOriginal, "Automatic reset");
  assert.equal(confirmed.audienceOriginal, "All paid Codex and ChatGPT Work users");
  assert.equal(confirmed.sourceUrl, "https://x.com/thsottiaux/status/2103911959544610829");
  assert.equal(confirmed.eventTime, "2026-09-26T18:17:54.000Z");
  assert.match(confirmed.statusOriginal, /^Confirmed/);

  const banked = events[1];
  assert.equal(banked.type, "banked");
  assert.equal(banked.audienceOriginal, "Eligible accounts");
  const announced = events[2];
  assert.equal(announced.status, "announced");
  assert.equal(announced.announcedAt, "2026-09-22T03:00:00.000Z");
});

test("codexreset.live 适配器：实时 API 的已宣布状态与历史表合并", async () => {
  const api = JSON.parse(fixture("codexreset-live-announced.json"));
  const fetchImpl = async (url) => {
    if (url === "https://codexreset.live/api/status") {
      return jsonResponse(api);
    }
    if (url === "https://codexreset.live/codex-reset-history") {
      return textResponse(fixture("codexreset-history.html"));
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  const result = await codexresetLiveSource.fetchEvents({
    fetchImpl,
    timeoutMs: 1000,
    logger: testLogger(),
  });
  assert.equal(result.events.length, 4);
  const current = result.events.find((event) => event.key.includes("current:global"));
  assert.ok(current);
  assert.equal(current.status, "announced");
  assert.equal(current.type, "automatic");
  assert.equal(current.eventTime, "2026-12-19T05:00:00.000Z");
  assert.equal(current.announcedAt, "2026-12-19T05:00:00.000Z");
  assert.equal(current.sourceUrl, "https://x.com/thsottiaux/status/2999000000000000002");
  assert.equal(result.meta.historyOk, true);
});

test("codexreset.live 适配器：历史页失败仍使用实时 API", async () => {
  const api = JSON.parse(fixture("codexreset-live-yes.json"));
  const records = [];
  const fetchImpl = async (url) => {
    if (url === "https://codexreset.live/api/status") {
      return jsonResponse(api);
    }
    return jsonResponse({ error: "down" }, 503);
  };
  const result = await codexresetLiveSource.fetchEvents({
    fetchImpl,
    timeoutMs: 1000,
    logger: testLogger(records),
  });
  assert.equal(result.meta.historyOk, false);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].status, "confirmed");
  assert.ok(records.some((record) => record.event === "source.history_failed"));
});

test("Codex Resets API：latest_reset 已确认、scheduled_reset 已宣布，忽略 active_watch", async () => {
  const fetchImpl = async () => jsonResponse(JSON.parse(fixture("codexresets-status.json")));
  const result = await codexResetsSource.fetchEvents({ fetchImpl, timeoutMs: 1000 });
  assert.equal(result.events.length, 2);
  const confirmed = result.events.find((event) => event.status === "confirmed");
  const scheduled = result.events.find((event) => event.status === "announced");
  assert.ok(confirmed);
  assert.ok(scheduled);
  assert.equal(confirmed.type, "automatic");
  assert.equal(confirmed.sourceUrl, "https://x.com/thsottiaux/status/3000000000000000001");
  assert.equal(scheduled.type, "banked");
  assert.equal(scheduled.eventTime, "2026-12-19T04:00:00.000Z");
  assert.equal(scheduled.announcedAt, "2026-12-18T12:00:00.000Z");
  assert.equal(result.meta.activeWatch, true);
  assert.ok(!result.events.some((event) => event.sourceUrl.endsWith("3000000000000000003")));
});

test("WhenAIReset API：只映射重置事件，过滤 policy", async () => {
  const fetchImpl = async () =>
    jsonResponse(JSON.parse(fixture("whenaireset-openai.json")));
  const result = await whenAiResetSource.fetchEvents({ fetchImpl, timeoutMs: 1000 });
  assert.equal(result.events.length, 2);
  assert.deepEqual(result.events.map((event) => event.type).sort(), ["automatic", "banked"]);
  assert.ok(result.events.every((event) => event.status === "confirmed"));
  assert.ok(result.events.every((event) => !String(event.sourceUrl).includes("help.openai.com")));
  assert.equal(result.meta.skipped, 1);
});
