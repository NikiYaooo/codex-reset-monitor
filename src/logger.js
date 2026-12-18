const SECRET_ENV_KEYS = [
  "PUSHPLUS_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "MANUAL_RUN_TOKEN",
  "SMTP_PASS",
  "SMTP_USER",
  "EMAIL_FROM",
  "EMAIL_TO",
];

function defaultSink(record) {
  const line = JSON.stringify(record);
  if (record.level === "warn" || record.level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}

export function collectSecrets(env = {}) {
  return SECRET_ENV_KEYS.map((key) => env[key])
    .filter((value) => typeof value === "string" && value.trim().length >= 4)
    .map((value) => value.trim());
}

export function serializeError(error) {
  if (!(error instanceof Error)) {
    return { name: "Error", message: String(error) };
  }
  const result = {
    name: error.name || "Error",
    message: error.message || "",
  };
  for (const key of ["code", "status", "details", "retryAfter"]) {
    if (error[key] !== undefined && error[key] !== null) {
      result[key] = error[key];
    }
  }
  return result;
}

function redactText(text, secrets) {
  let value = text;
  for (const secret of secrets) {
    value = value.split(secret).join("[REDACTED]");
  }
  return value.replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, "bot[REDACTED]");
}

function redactValue(value, secrets) {
  if (typeof value === "string") {
    return redactText(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, secrets));
  }
  if (value && typeof value === "object") {
    if (value instanceof Error) {
      return redactValue(serializeError(value), secrets);
    }
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = redactValue(item, secrets);
    }
    return result;
  }
  return value;
}

export function createLogger({ redact = [], sink = defaultSink } = {}) {
  const secrets = [...new Set(redact.filter((item) => typeof item === "string" && item.length >= 4))]
    .sort((left, right) => right.length - left.length);

  function emit(level, event, fields = {}) {
    const record = {
      ...redactValue(fields, secrets),
      ts: new Date().toISOString(),
      level,
      event,
    };
    sink(record);
  }

  return {
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
  };
}
