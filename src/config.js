import { ConfigError } from "./errors.js";
import { normalizeHttpUrl } from "./event.js";

export const DEFAULT_SOURCE_ORDER = ["codexreset-live", "codex-resets", "whenaireset"];
export const KNOWN_SOURCES = new Set(DEFAULT_SOURCE_ORDER);

export const SMTP_PRESETS = {
  "qq.com": { host: "smtp.qq.com", port: 465, secure: true, startTls: false },
  "foxmail.com": { host: "smtp.qq.com", port: 465, secure: true, startTls: false },
  "163.com": { host: "smtp.163.com", port: 465, secure: true, startTls: false },
  "126.com": { host: "smtp.126.com", port: 465, secure: true, startTls: false },
  "yeah.net": { host: "smtp.yeah.net", port: 465, secure: true, startTls: false },
  "gmail.com": { host: "smtp.gmail.com", port: 465, secure: true, startTls: false },
  "googlemail.com": { host: "smtp.gmail.com", port: 465, secure: true, startTls: false },
  "outlook.com": { host: "smtp.office365.com", port: 587, secure: false, startTls: true },
  "hotmail.com": { host: "smtp.office365.com", port: 587, secure: false, startTls: true },
  "live.com": { host: "smtp.office365.com", port: 587, secure: false, startTls: true },
  "icloud.com": { host: "smtp.mail.me.com", port: 587, secure: false, startTls: true },
  "me.com": { host: "smtp.mail.me.com", port: 587, secure: false, startTls: true },
  "yahoo.com": { host: "smtp.mail.yahoo.com", port: 465, secure: true, startTls: false },
  "sina.com": { host: "smtp.sina.com", port: 465, secure: true, startTls: false },
  "139.com": { host: "smtp.139.com", port: 465, secure: true, startTls: false },
};

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function parseOptionalBoolean(value, name) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return undefined;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  throw new ConfigError(`${name} 必须是 true 或 false`);
}

function parseInteger(value, fallback, minimum, maximum) {
  const number = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, number));
}

function isEmailAddress(value) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value || "").trim());
}

function validatePushEndpoint(raw) {
  const fallback = "https://www.pushplus.plus/send";
  const value = String(raw || "").trim() || fallback;
  const normalized = normalizeHttpUrl(value);
  if (!normalized) {
    throw new ConfigError("PUSHPLUS_ENDPOINT 不是有效的 HTTP(S) URL");
  }
  const url = new URL(normalized);
  const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHosts.has(url.hostname))) {
    throw new ConfigError("PUSHPLUS_ENDPOINT 必须使用 HTTPS；只有本机地址允许 HTTP");
  }
  return url.toString();
}

export function parseSourceOrder(raw) {
  const value = String(raw || "").trim() || DEFAULT_SOURCE_ORDER.join(",");
  const parsed = value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(parsed)];
  if (unique.length === 0) {
    throw new ConfigError("SOURCE_ORDER 不能为空");
  }
  const unknown = unique.filter((item) => !KNOWN_SOURCES.has(item));
  if (unknown.length > 0) {
    throw new ConfigError(
      `SOURCE_ORDER 包含未知数据源：${unknown.join(", ")}。可选值：${[...KNOWN_SOURCES].join(", ")}`,
    );
  }
  return unique;
}

export function getConfig(env = {}) {
  const sourceOrder = parseSourceOrder(env.SOURCE_ORDER);
  const pushplusToken = String(env.PUSHPLUS_TOKEN || "").trim();
  const pushplusTopic = String(env.PUSHPLUS_TOPIC || "").trim();
  const telegramToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const telegramChatId = String(env.TELEGRAM_CHAT_ID || "").trim();
  const smtpUser = String(env.SMTP_USER || "").trim();
  const smtpPass = String(env.SMTP_PASS || "").trim();

  if (Boolean(telegramToken) !== Boolean(telegramChatId)) {
    throw new ConfigError("TELEGRAM_BOT_TOKEN 与 TELEGRAM_CHAT_ID 必须同时配置");
  }
  if (Boolean(smtpUser) !== Boolean(smtpPass)) {
    throw new ConfigError("SMTP_USER 与 SMTP_PASS 必须同时配置");
  }

  const emailRelatedValues = [
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_SECURE",
    "SMTP_STARTTLS",
    "EMAIL_FROM",
    "EMAIL_TO",
    "SMTP_NAME",
  ].filter((key) => String(env[key] || "").trim() !== "");
  if (!smtpUser && emailRelatedValues.length > 0) {
    throw new ConfigError("配置 SMTP 邮件渠道时还需要 SMTP_USER 与 SMTP_PASS");
  }

  const channels = [];
  if (pushplusToken) {
    channels.push({
      name: "pushplus",
      token: pushplusToken,
      topic: pushplusTopic || null,
      endpoint: validatePushEndpoint(env.PUSHPLUS_ENDPOINT),
    });
  }
  if (telegramToken && telegramChatId) {
    channels.push({
      name: "telegram",
      token: telegramToken,
      chatId: telegramChatId,
    });
  }

  if (smtpUser) {
    if (!isEmailAddress(smtpUser)) {
      throw new ConfigError("SMTP_USER 必须是一个完整的邮箱地址");
    }
    const domain = smtpUser.split("@").pop().toLowerCase();
    const preset = SMTP_PRESETS[domain] || null;
    const host = String(env.SMTP_HOST || "").trim() || preset?.host;
    if (!host) {
      throw new ConfigError(
        `无法根据邮箱域名 ${domain} 推断 SMTP 服务器，请设置 SMTP_HOST（例如 smtp.qq.com）`,
      );
    }
    if (!/^[A-Za-z0-9.-]+$/.test(host)) {
      throw new ConfigError("SMTP_HOST 只填写主机名，例如 smtp.qq.com");
    }
    const providedSecure = parseOptionalBoolean(env.SMTP_SECURE, "SMTP_SECURE");
    const defaultPort = preset?.port ?? (providedSecure === false ? 587 : 465);
    const port = parseInteger(env.SMTP_PORT, defaultPort, 1, 65535);
    if (port === 25) {
      throw new ConfigError("Cloudflare Worker 不支持 SMTP 25 端口，请使用 465 或 587");
    }
    const secure = providedSecure ?? (preset?.secure ?? port === 465);
    const providedStartTls = parseOptionalBoolean(env.SMTP_STARTTLS, "SMTP_STARTTLS");
    const startTls = secure ? false : (providedStartTls ?? (preset?.startTls ?? true));
    const from = String(env.EMAIL_FROM || smtpUser).trim();
    if (!isEmailAddress(from)) {
      throw new ConfigError("EMAIL_FROM 必须是一个完整的邮箱地址");
    }
    const toRaw = String(env.EMAIL_TO || smtpUser).trim();
    const to = [...new Set(toRaw.split(/[,;]/).map((item) => item.trim()).filter(Boolean))];
    if (to.length === 0 || to.some((item) => !isEmailAddress(item))) {
      throw new ConfigError("EMAIL_TO 必须是邮箱地址，多个地址用逗号分隔");
    }
    const senderName = String(env.SMTP_NAME || "Codex 重置监控").trim();
    channels.push({
      name: "email",
      host,
      port,
      secure,
      startTls,
      username: smtpUser,
      password: smtpPass,
      from,
      to,
      senderName,
    });
  }

  return {
    sourceOrder,
    sourceTimeoutMs: parseInteger(env.SOURCE_TIMEOUT_MS, 12000, 1000, 30000),
    notifyExistingOnFirstRun: parseBoolean(env.NOTIFY_EXISTING_ON_FIRST_RUN, false),
    pushMaxAttempts: parseInteger(env.PUSH_MAX_ATTEMPTS, 4, 1, 6),
    pushRetryBaseMs: parseInteger(env.PUSH_RETRY_BASE_MS, 1000, 0, 10000),
    channels,
    manualRunToken: String(env.MANUAL_RUN_TOKEN || "").trim(),
  };
}
