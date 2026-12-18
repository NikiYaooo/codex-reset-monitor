import { ValidationError } from "./errors.js";

export const EVENT_TYPE_LABELS = {
  automatic: "自动重置",
  banked: "储存重置",
  paid: "付费重置",
  unknown: "未知类型",
};

export const EVENT_STATUS_LABELS = {
  confirmed: "已确认",
  announced: "已宣布",
  rolling_out: "推送中",
  unknown: "未知状态",
};

export const NOTIFIABLE_STATUSES = new Set(["confirmed", "announced"]);

export function mapEventType(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) {
    return "unknown";
  }
  if (["banked", "stored", "banked reset", "stored reset", "储存", "储存重置"].includes(value)) {
    return "banked";
  }
  if (["paid", "paid reset", "付费", "付费重置"].includes(value)) {
    return "paid";
  }
  if (
    [
      "automatic",
      "auto",
      "global",
      "regular",
      "reset",
      "automatic reset",
      "global reset",
      "自动",
      "自动重置",
    ].includes(value)
  ) {
    return "automatic";
  }
  if (value.includes("banked")) {
    return "banked";
  }
  if (value.includes("paid")) {
    return "paid";
  }
  if (value.includes("automatic") || value.includes("global") || value.includes("regular")) {
    return "automatic";
  }
  return "unknown";
}

export function mapEventStatus(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) {
    return "unknown";
  }
  if (value === "yes" || value.startsWith("confirmed") || value === "executed") {
    return "confirmed";
  }
  if (value === "scheduled" || value.startsWith("announced")) {
    return "announced";
  }
  if (
    value === "rolling out" ||
    value === "rolling_out" ||
    value === "pushing" ||
    value.startsWith("rolling out") ||
    value.includes("rolling out")
  ) {
    return "rolling_out";
  }
  return "unknown";
}

export function isNotifiable(event) {
  return NOTIFIABLE_STATUSES.has(event.status);
}

export function isoOrNull(value) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

export function normalizeHttpUrl(value) {
  if (typeof value !== "string") {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function canonicalXKey(sourceUrl) {
  if (typeof sourceUrl !== "string") {
    return null;
  }
  try {
    const url = new URL(sourceUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"].includes(host)) {
      return null;
    }
    const match = url.pathname.match(/\/status(?:es)?\/(\d+)/i);
    return match ? `x:${match[1]}` : null;
  } catch {
    return null;
  }
}

export function makeEvent(input) {
  if (!input || typeof input !== "object") {
    throw new ValidationError("事件数据必须是对象");
  }
  const sourceId = String(input.sourceId ?? "").trim();
  if (!sourceId) {
    throw new ValidationError("事件缺少 sourceId");
  }
  const eventTime = isoOrNull(input.eventTime);
  const announcedAt = isoOrNull(input.announcedAt);
  const type = mapEventType(input.type);
  const status = mapEventStatus(input.status);
  let sourceEventId = input.sourceEventId ? String(input.sourceEventId).trim() : "";
  if (!sourceEventId) {
    sourceEventId = `${eventTime || "unknown-time"}:${type}`;
  }
  const sourceUrl = normalizeHttpUrl(input.sourceUrl);
  const sourcePageUrl = normalizeHttpUrl(input.sourcePageUrl);
  return {
    key: `${sourceId}:${sourceEventId}`,
    canonicalKey: canonicalXKey(sourceUrl),
    sourceId,
    sourceLabel: String(input.sourceLabel ?? sourceId),
    sourceEventId,
    eventTime,
    announcedAt,
    type,
    typeOriginal: input.typeOriginal == null ? null : String(input.typeOriginal),
    status,
    statusOriginal: input.statusOriginal == null ? null : String(input.statusOriginal),
    audienceOriginal:
      typeof input.audienceOriginal === "string" && input.audienceOriginal.length > 0
        ? input.audienceOriginal
        : null,
    summaryOriginal:
      typeof input.summaryOriginal === "string" && input.summaryOriginal.length > 0
        ? input.summaryOriginal
        : null,
    sourceTextOriginal:
      typeof input.sourceTextOriginal === "string" && input.sourceTextOriginal.length > 0
        ? input.sourceTextOriginal
        : null,
    sourceUrl,
    sourcePageUrl,
  };
}

function cleanText(value, maxLength) {
  if (value == null) {
    return undefined;
  }
  const text = String(value).trim();
  if (!text) {
    return undefined;
  }
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

export function buildSimulatedEvent(input = {}, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const simulated = input && typeof input === "object" ? input : {};
  const type = mapEventType(simulated.type || "automatic");
  const status = mapEventStatus(simulated.status || "confirmed");
  if (type === "unknown") {
    throw new ValidationError("模拟事件的 type 必须是 automatic / banked / paid");
  }
  if (status === "unknown") {
    throw new ValidationError("模拟事件的 status 必须是 confirmed / announced / rolling_out");
  }
  const id = cleanText(simulated.id ?? "demo-001", 128);
  const audience =
    simulated.audience == null || !String(simulated.audience).trim()
      ? "paid Codex users (simulated)"
      : String(simulated.audience).trim();
  const sourceUrl =
    normalizeHttpUrl(simulated.sourceUrl) || "https://example.com/mock-reset-event";
  const eventTime = simulated.eventTime ? isoOrNull(simulated.eventTime) : now.toISOString();
  if (simulated.eventTime && !eventTime) {
    throw new ValidationError("模拟事件的 eventTime 不是有效时间");
  }
  return makeEvent({
    sourceId: "simulate",
    sourceLabel: "本地模拟（非真实数据源）",
    sourceEventId: id,
    eventTime,
    type,
    typeOriginal: simulated.type || "automatic",
    status,
    statusOriginal: simulated.status || "confirmed",
    audienceOriginal: audience,
    summaryOriginal:
      cleanText(simulated.summary, 2000) ||
      "Simulated event generated for notification testing. It is not a real Codex reset announcement.",
    sourceTextOriginal:
      cleanText(simulated.sourceText, 4000) ||
      "This is a simulated event. It exists only to test the monitor pipeline and push channel.",
    sourceUrl,
    sourcePageUrl: normalizeHttpUrl(simulated.sourcePageUrl) || "https://example.com/",
  });
}
