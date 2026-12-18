import {
  EVENT_STATUS_LABELS,
  EVENT_TYPE_LABELS,
  NOTIFIABLE_STATUSES,
} from "./event.js";

const MAX_AUX_TEXT = 3000;
const MAX_TITLE_LENGTH = 100;

export function formatUtcTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function formatBeijingTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, 19).replace("T", " ")} 北京时间`;
}

export function truncateText(text, maxLength, marker = "…（原文过长，已截断）") {
  if (typeof text !== "string" || text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength)}${marker}`;
}

function eventTimeLine(event) {
  const utc = formatUtcTime(event.eventTime || event.announcedAt);
  if (!utc) {
    return "事件时间：数据源未提供";
  }
  const beijing = formatBeijingTime(event.eventTime || event.announcedAt);
  return `事件时间：${utc}（${beijing}）`;
}

function titleDate(event) {
  const iso = event.eventTime || event.announcedAt;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "时间未知";
  }
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function formatNotification(event) {
  const statusLabel = EVENT_STATUS_LABELS[event.status] || event.status;
  const typeLabel = EVENT_TYPE_LABELS[event.type] || event.type;
  const lines = [];
  lines.push("检测到新的 Codex 额度重置事件。");
  lines.push("");
  lines.push(eventTimeLine(event));
  if (
    event.announcedAt &&
    event.eventTime &&
    new Date(event.announcedAt).getTime() !== new Date(event.eventTime).getTime()
  ) {
    lines.push(`公告时间：${formatUtcTime(event.announcedAt)}`);
  }
  lines.push(
    `事件类型：${typeLabel}（数据源字段：${event.typeOriginal || "未提供"}）`,
  );
  lines.push(
    `状态：${statusLabel}（数据源状态：${event.statusOriginal || "未提供"}）`,
  );
  lines.push(`数据源：${event.sourceLabel || event.sourceId}`);
  lines.push("");

  if (event.audienceOriginal) {
    lines.push("受众描述（数据源原文）：");
    lines.push(event.audienceOriginal);
  } else {
    lines.push("受众描述（数据源原文）：数据源未提供独立的受众/资格字段。");
    lines.push("以下原始文本原样保留；程序未做套餐、地区、等级筛选或改写：");
    lines.push(
      truncateText(
        event.sourceTextOriginal || event.summaryOriginal || "（数据源未提供原文）",
        MAX_AUX_TEXT,
      ),
    );
  }

  lines.push("");
  lines.push(`来源链接：${event.sourceUrl || event.sourcePageUrl || "（数据源未提供）"}`);
  if (event.sourcePageUrl && event.sourcePageUrl !== event.sourceUrl) {
    lines.push(`数据源页面：${event.sourcePageUrl}`);
  }

  if (event.sourceTextOriginal && event.audienceOriginal) {
    lines.push("");
    lines.push("原始公告/说明：");
    lines.push(truncateText(event.sourceTextOriginal, MAX_AUX_TEXT));
  } else if (
    event.summaryOriginal &&
    event.summaryOriginal !== event.sourceTextOriginal
  ) {
    lines.push("");
    lines.push("数据源说明：");
    lines.push(truncateText(event.summaryOriginal, MAX_AUX_TEXT));
  }

  lines.push("");
  lines.push("请自行判断是否适用于你的订阅（地区+等级）。");

  const title = truncateText(
    `【Codex 额度重置】${statusLabel} · ${typeLabel} · ${titleDate(event)}`,
    MAX_TITLE_LENGTH,
    "…",
  );
  return { title, content: lines.join("\n") };
}

export function buildTestPushMessage(now = new Date()) {
  const utc = formatUtcTime(now.toISOString());
  return {
    title: "【Codex 额度重置】推送配置测试",
    content: [
      "这是一条测试推送，用于确认推送渠道配置可用。",
      "",
      `发送时间：${utc}`,
      "事件类型：自动重置（测试数据）",
      "状态：已确认（测试数据）",
      "受众描述（数据源原文）：paid Codex users (test fixture)",
      "来源链接：https://example.com/mock-reset-event",
      "",
      "请自行判断是否适用于你的订阅（地区+等级）。",
    ].join("\n"),
  };
}

export function isNotifiableStatus(status) {
  return NOTIFIABLE_STATUSES.has(status);
}
