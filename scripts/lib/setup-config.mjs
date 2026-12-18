import {
  DEFAULT_SOURCE_ORDER,
  KNOWN_SOURCES,
  getConfig,
  parseSourceOrder,
} from "../../src/config.js";
import { ConfigError, ValidationError } from "../../src/errors.js";
import { parseEnvContent, upsertEnvValues } from "./env-file.mjs";
import {
  CUSTOM_PROVIDER,
  detectProviderFromEmail,
  providerById,
  providerFromEnv,
} from "./providers.mjs";
import {
  EMAIL_ENV_KEYS,
  PUSHPLUS_ENV_KEYS,
  TELEGRAM_ENV_KEYS,
} from "./worker-env.mjs";

const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_RETRY_BASE_MS = 1000;
const DEFAULT_SOURCE_TIMEOUT_MS = 12000;
const DEFAULT_SENDER_NAME = "Codex 重置监控";

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boolValue(value, fallback = false) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function integerValue(value, fallback, minimum, maximum) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(maximum, Math.max(minimum, parsed));
}

function requiredInteger(value, minimum, maximum, label) {
  const text = String(value ?? "").trim();
  const parsed = Number.parseInt(text, 10);
  if (!text || !Number.isFinite(parsed) || String(parsed) !== text) {
    throw new ValidationError(`${label} 必须是整数`);
  }
  if (parsed < minimum || parsed > maximum) {
    throw new ValidationError(`${label} 必须在 ${minimum} 到 ${maximum} 之间`);
  }
  return parsed;
}

function isEmail(value) {
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(String(value || "").trim());
}

function normalizeEmailList(value, label) {
  const addresses = [...new Set(
    String(value || "")
      .split(/[,;]/)
      .map((item) => item.trim())
      .filter(Boolean),
  )];
  if (addresses.length === 0 || addresses.some((address) => !isEmail(address))) {
    throw new ValidationError(`${label} 必须是有效的邮箱地址，多个地址用逗号分隔`);
  }
  return addresses;
}

function securityFromEnv(env) {
  const secureText = String(env.SMTP_SECURE || "").trim().toLowerCase();
  const startTlsText = String(env.SMTP_STARTTLS || "").trim().toLowerCase();
  const secure = ["1", "true", "yes", "on"].includes(secureText);
  const startTls = ["1", "true", "yes", "on"].includes(startTlsText);
  if (secure) {
    return "tls";
  }
  if (startTls) {
    return "starttls";
  }
  if (secureText || startTlsText) {
    return "none";
  }
  return Number(env.SMTP_PORT) === 587 ? "starttls" : "tls";
}

export function initialConfigFromEnv(env = {}) {
  const emailConfigured = Boolean(env.SMTP_USER && env.SMTP_PASS);
  const pushplusConfigured = Boolean(env.PUSHPLUS_TOKEN);
  const telegramConfigured = Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
  const anyConfigured = emailConfigured || pushplusConfigured || telegramConfigured;

  let provider = "auto";
  if (env.SMTP_USER) {
    provider = providerFromEnv(env.SMTP_USER, env.SMTP_HOST);
  }
  const providerDef = providerById(provider);
  const customProvider = provider === "custom" || providerDef?.id === "custom";

  let sources = [...DEFAULT_SOURCE_ORDER];
  try {
    sources = parseSourceOrder(env.SOURCE_ORDER);
  } catch {
    // Invalid existing configuration is surfaced when saving, not when opening the form.
  }

  return {
    email: {
      enabled: anyConfigured
        ? emailConfigured
        : true,
      provider,
      address: String(env.SMTP_USER || ""),
      recipient: String(env.EMAIL_TO || env.SMTP_USER || ""),
      senderName: String(env.SMTP_NAME || DEFAULT_SENDER_NAME),
      hasPassword: Boolean(env.SMTP_PASS),
      custom: {
        host: customProvider ? String(env.SMTP_HOST || "") : "",
        port: customProvider
          ? String(env.SMTP_PORT || (Number(env.SMTP_PORT) === 587 ? 587 : 465))
          : "",
        security: customProvider
          ? securityFromEnv(env)
          : "tls",
      },
    },
    pushplus: {
      enabled: pushplusConfigured,
      tokenConfigured: Boolean(env.PUSHPLUS_TOKEN),
      topic: String(env.PUSHPLUS_TOPIC || ""),
    },
    telegram: {
      enabled: telegramConfigured,
      tokenConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
      chatId: String(env.TELEGRAM_CHAT_ID || ""),
    },
    sources,
    settings: {
      maxAttempts: integerValue(
        env.PUSH_MAX_ATTEMPTS,
        DEFAULT_MAX_ATTEMPTS,
        1,
        6,
      ),
      retryBaseMs: integerValue(
        env.PUSH_RETRY_BASE_MS,
        DEFAULT_RETRY_BASE_MS,
        0,
        10000,
      ),
      sourceTimeoutMs: integerValue(
        env.SOURCE_TIMEOUT_MS,
        DEFAULT_SOURCE_TIMEOUT_MS,
        1000,
        30000,
      ),
      notifyExistingOnFirstRun: boolValue(env.NOTIFY_EXISTING_ON_FIRST_RUN, false),
    },
  };
}

function resolveProvider(formProvider, email) {
  const requested = String(formProvider || "auto").trim().toLowerCase();
  const detected = detectProviderFromEmail(email);
  if (requested === "custom") {
    return "custom";
  }
  if (requested === "auto") {
    if (!detected) {
      throw new ValidationError(
        "无法自动识别该邮箱域名，请选择“其他邮箱 / 自定义 SMTP”并填写 SMTP 主机",
      );
    }
    return detected.id;
  }
  if (!providerById(requested)) {
    throw new ValidationError("未知的邮箱服务商");
  }
  if (!detected || detected.id !== requested) {
    throw new ValidationError("所选邮箱类型与邮箱地址的域名不匹配");
  }
  return requested;
}

function parseSettings(formSettings) {
  const settings = isObject(formSettings) ? formSettings : {};
  return {
    maxAttempts: requiredInteger(settings.maxAttempts, 1, 6, "最大重试次数"),
    retryBaseMs: requiredInteger(settings.retryBaseMs, 0, 10000, "重试退避基数"),
    sourceTimeoutMs: requiredInteger(
      settings.sourceTimeoutMs,
      1000,
      30000,
      "数据源超时",
    ),
    notifyExistingOnFirstRun: boolValue(settings.notifyExistingOnFirstRun, false),
  };
}

function parseSources(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("至少启用一个数据源");
  }
  const unique = [...new Set(value.map((item) => String(item).trim().toLowerCase()))];
  for (const source of unique) {
    if (!KNOWN_SOURCES.has(source)) {
      throw new ValidationError(`未知数据源：${source}`);
    }
  }
  return unique;
}

function formatUpdates(values) {
  const updates = {};
  for (const [key, value] of Object.entries(values)) {
    updates[key] = value == null ? "" : String(value);
  }
  return updates;
}

export function buildUpdatesFromForm(currentContent, form) {
  if (!isObject(form)) {
    throw new ValidationError("配置数据格式不正确");
  }
  const currentEnv = parseEnvContent(currentContent);
  const email = isObject(form.email) ? form.email : {};
  const pushplus = isObject(form.pushplus) ? form.pushplus : {};
  const telegram = isObject(form.telegram) ? form.telegram : {};
  const updates = {};

  let emailEnabled = boolValue(email.enabled, false);
  let pushplusEnabled = boolValue(pushplus.enabled, false);
  let telegramEnabled = boolValue(telegram.enabled, false);

  if (emailEnabled) {
    const address = String(email.address || "").trim();
    if (!isEmail(address)) {
      throw new ValidationError("请输入有效的发件邮箱地址");
    }
    const provider = resolveProvider(email.provider, address);
    const existingUser = String(currentEnv.SMTP_USER || "").trim();
    const existingPassword = String(currentEnv.SMTP_PASS || "");
    let authCode = String(email.authCode || "").trim();
    if (!authCode) {
      if (!existingPassword || existingUser.toLowerCase() !== address.toLowerCase()) {
        throw new ValidationError("更换邮箱或首次配置时，必须填写邮箱授权码");
      }
      authCode = existingPassword;
    }
    if (/[\r\n]/.test(authCode)) {
      throw new ValidationError("邮箱授权码格式不正确");
    }
    const recipient = String(email.recipient || "").trim() || address;
    normalizeEmailList(recipient, "收件邮箱");
    const senderName = String(email.senderName || "").trim().slice(0, 100) ||
      DEFAULT_SENDER_NAME;

    Object.assign(
      updates,
      formatUpdates({
        SMTP_USER: address,
        SMTP_PASS: authCode,
        EMAIL_TO: recipient,
        EMAIL_FROM: address,
        SMTP_NAME: senderName,
        SMTP_HOST: "",
        SMTP_PORT: "",
        SMTP_SECURE: "",
        SMTP_STARTTLS: "",
      }),
    );

    if (provider === "custom") {
      const custom = isObject(email.custom) ? email.custom : {};
      const host = String(custom.host || "").trim();
      if (!/^[A-Za-z0-9.-]+$/.test(host)) {
        throw new ValidationError("自定义 SMTP 主机只填写主机名，例如 smtp.example.com");
      }
      const port = requiredInteger(custom.port, 1, 65535, "SMTP 端口");
      const security = String(custom.security || "tls").trim().toLowerCase();
      if (!["tls", "starttls", "none"].includes(security)) {
        throw new ValidationError("SMTP 加密方式不正确");
      }
      Object.assign(
        updates,
        formatUpdates({
          SMTP_HOST: host,
          SMTP_PORT: String(port),
          SMTP_SECURE: security === "tls" ? "true" : "false",
          SMTP_STARTTLS: security === "starttls" ? "true" : "false",
        }),
      );
    }
  } else {
    for (const key of EMAIL_ENV_KEYS) {
      updates[key] = "";
    }
  }

  if (pushplusEnabled) {
    let token = String(pushplus.token || "").trim();
    if (!token) {
      token = String(currentEnv.PUSHPLUS_TOKEN || "").trim();
    }
    if (!token) {
      throw new ValidationError("启用 PushPlus 时必须填写 token");
    }
    updates.PUSHPLUS_TOKEN = token;
    updates.PUSHPLUS_TOPIC = String(pushplus.topic || "").trim();
  } else {
    for (const key of PUSHPLUS_ENV_KEYS) {
      updates[key] = "";
    }
  }

  if (telegramEnabled) {
    let botToken = String(telegram.botToken || "").trim();
    let chatId = String(telegram.chatId || "").trim();
    if (!botToken) {
      botToken = String(currentEnv.TELEGRAM_BOT_TOKEN || "").trim();
    }
    if (!chatId) {
      chatId = String(currentEnv.TELEGRAM_CHAT_ID || "").trim();
    }
    if (!botToken || !chatId) {
      throw new ValidationError("启用 Telegram 时必须同时填写 bot token 和 chat id");
    }
    updates.TELEGRAM_BOT_TOKEN = botToken;
    updates.TELEGRAM_CHAT_ID = chatId;
  } else {
    for (const key of TELEGRAM_ENV_KEYS) {
      updates[key] = "";
    }
  }

  if (!emailEnabled && !pushplusEnabled && !telegramEnabled) {
    throw new ValidationError("请至少启用一种通知方式");
  }

  const sources = parseSources(form.sources);
  const settings = parseSettings(form.settings);
  updates.SOURCE_ORDER = sources.join(",");
  updates.PUSH_MAX_ATTEMPTS = String(settings.maxAttempts);
  updates.PUSH_RETRY_BASE_MS = String(settings.retryBaseMs);
  updates.SOURCE_TIMEOUT_MS = String(settings.sourceTimeoutMs);
  updates.NOTIFY_EXISTING_ON_FIRST_RUN = settings.notifyExistingOnFirstRun
    ? "true"
    : "false";

  const nextContent = upsertEnvValues(currentContent, updates);
  const nextEnv = parseEnvContent(nextContent);
  try {
    const config = getConfig(nextEnv);
    if (config.channels.length === 0) {
      throw new ConfigError("请至少配置一个通知渠道");
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ValidationError(error.message);
    }
    throw error;
  }
  return { content: nextContent, env: nextEnv };
}
