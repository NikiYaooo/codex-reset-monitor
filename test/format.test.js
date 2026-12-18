import test from "node:test";
import assert from "node:assert/strict";
import { buildSimulatedEvent, makeEvent } from "../src/event.js";
import { formatNotification } from "../src/format.js";

const REQUIRED_SENTENCE = "请自行判断是否适用于你的订阅（地区+等级）。";

test("通知正文原样包含受众描述、来源链接和自行判断提示", () => {
  const event = buildSimulatedEvent(
    {
      id: "format-001",
      type: "banked",
      status: "announced",
      audience: "Plus/Pro/Business — paid Codex users & co.",
      sourceUrl: "https://example.com/source/abc?x=1",
      sourceText: "This is the original source text.",
    },
    { now: new Date("2026-12-19T00:00:00Z") },
  );
  const message = formatNotification(event);
  assert.match(message.title, /^【Codex 额度重置】/);
  assert.match(message.title, /已宣布/);
  assert.match(message.title, /储存重置/);
  assert.ok(message.content.includes("Plus/Pro/Business — paid Codex users & co."));
  assert.ok(message.content.includes("https://example.com/source/abc?x=1"));
  assert.ok(message.content.includes(REQUIRED_SENTENCE));
  assert.ok(message.content.includes("事件类型：储存重置"));
  assert.ok(message.content.includes("状态：已宣布"));
  assert.ok(message.content.includes("2026-12-19 08:00:00 北京时间"));
});

test("数据源无独立受众字段时：不编造受众，保留原文并明确说明", () => {
  const event = makeEvent({
    sourceId: "fixture",
    sourceLabel: "Fixture source",
    sourceEventId: "no-audience",
    eventTime: "2026-12-19T00:00:00Z",
    type: "automatic",
    typeOriginal: "regular",
    status: "confirmed",
    statusOriginal: "latest_reset",
    audienceOriginal: null,
    summaryOriginal: "Original announcement text about eligibility.",
    sourceTextOriginal: "Original announcement text about eligibility.",
    sourceUrl: "https://example.com/original",
    sourcePageUrl: "https://example.com/",
  });
  const message = formatNotification(event);
  assert.ok(message.content.includes("数据源未提供独立的受众/资格字段"));
  assert.ok(message.content.includes("Original announcement text about eligibility."));
  assert.ok(message.content.includes("https://example.com/original"));
  assert.ok(message.content.includes(REQUIRED_SENTENCE));
});

test("受众原文不截断；其他辅助文本超长时截断", () => {
  const audience = "A".repeat(5000);
  const sourceText = "B".repeat(4000);
  const event = buildSimulatedEvent({
    id: "long-audience",
    audience,
    sourceText,
  });
  const message = formatNotification(event);
  assert.ok(message.content.includes(audience));
  assert.ok(message.content.includes("原文过长，已截断"));
});
