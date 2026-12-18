export const WORKER_ENV_KEYS = [
  "PUSHPLUS_TOKEN",
  "PUSHPLUS_TOPIC",
  "PUSHPLUS_ENDPOINT",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_STARTTLS",
  "SMTP_NAME",
  "EMAIL_FROM",
  "EMAIL_TO",
  "PUSH_MAX_ATTEMPTS",
  "PUSH_RETRY_BASE_MS",
  "SOURCE_ORDER",
  "SOURCE_TIMEOUT_MS",
  "NOTIFY_EXISTING_ON_FIRST_RUN",
  "MANUAL_RUN_TOKEN",
];

export const EMAIL_ENV_KEYS = [
  "SMTP_USER",
  "SMTP_PASS",
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_STARTTLS",
  "SMTP_NAME",
  "EMAIL_FROM",
  "EMAIL_TO",
];

export const PUSHPLUS_ENV_KEYS = ["PUSHPLUS_TOKEN", "PUSHPLUS_TOPIC"];
export const TELEGRAM_ENV_KEYS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"];

export function buildSecretUpdates(env, existingSecretNames = new Set()) {
  const updates = {};
  for (const key of WORKER_ENV_KEYS) {
    if (!(key in env)) {
      continue;
    }
    const value = String(env[key] ?? "");
    if (value === "") {
      if (existingSecretNames.has(key)) {
        updates[key] = null;
      }
      continue;
    }
    updates[key] = value;
  }
  return updates;
}
