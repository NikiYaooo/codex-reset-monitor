import test from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../src/config.js";
import { parseEnvContent, upsertEnvValues } from "../scripts/lib/env-file.mjs";
import {
  buildUpdatesFromForm,
  initialConfigFromEnv,
} from "../scripts/lib/setup-config.mjs";
import { buildSecretUpdates } from "../scripts/lib/worker-env.mjs";

const BASE_ENV = [
  "# local configuration",
  "SMTP_USER=old@qq.com",
  "SMTP_PASS=old-auth-code",
  "EMAIL_TO=old@qq.com",
  "EMAIL_FROM=old@qq.com",
  "PUSHPLUS_TOKEN=",
  "TELEGRAM_BOT_TOKEN=",
  "TELEGRAM_CHAT_ID=",
  "MANUAL_RUN_TOKEN=",
  "LOCAL_STATE_FILE=.data/state.json",
  "",
].join("\n");

function baseForm(overrides = {}) {
  return {
    email: {
      enabled: true,
      provider: "auto",
      address: "old@qq.com",
      authCode: "",
      recipient: "old@qq.com",
      senderName: "Codex 重置监控",
      custom: { host: "", port: "", security: "tls" },
    },
    pushplus: { enabled: false, token: "", topic: "" },
    telegram: { enabled: false, botToken: "", chatId: "" },
    sources: ["codexreset-live", "codex-resets", "whenaireset"],
    settings: {
      maxAttempts: "4",
      retryBaseMs: "1000",
      sourceTimeoutMs: "12000",
      notifyExistingOnFirstRun: false,
    },
    ...overrides,
  };
}

test(".env 解析支持注释、export、引号和转义换行", () => {
  const env = parseEnvContent(
    [
      "\uFEFF# comment",
      "export SMTP_USER=me@qq.com",
      'SMTP_PASS="abc\\n123"',
      "EMAIL_TO='me@qq.com'",
      "EMPTY_VALUE=",
    ].join("\n"),
  );
  assert.equal(env.SMTP_USER, "me@qq.com");
  assert.equal(env.SMTP_PASS, "abc\n123");
  assert.equal(env.EMAIL_TO, "me@qq.com");
  assert.equal(env.EMPTY_VALUE, "");
});

test(".env 写入保留其他配置并替换重复键", () => {
  const content = "A=1\nB=2\nB=old\n# keep me\n";
  const next = upsertEnvValues(content, { B: "new", C: "3" });
  assert.match(next, /A=1/);
  assert.match(next, /B=new/);
  assert.doesNotMatch(next, /B=old/);
  assert.match(next, /C=3/);
  assert.match(next, /# keep me/);
  assert.equal(parseEnvContent(next).B, "new");
});

test("初始配置对页面隐藏所有密钥值", () => {
  const config = initialConfigFromEnv(
    parseEnvContent(
      "SMTP_USER=old@qq.com\nSMTP_PASS=secret-code\nPUSHPLUS_TOKEN=push-secret\nTELEGRAM_BOT_TOKEN=bot-secret\nTELEGRAM_CHAT_ID=12345\n",
    ),
  );
  assert.equal(config.email.enabled, true);
  assert.equal(config.email.address, "old@qq.com");
  assert.equal(config.email.hasPassword, true);
  assert.equal(config.pushplus.tokenConfigured, true);
  assert.equal(config.telegram.tokenConfigured, true);
  const serialized = JSON.stringify(config);
  assert.ok(!serialized.includes("secret-code"));
  assert.ok(!serialized.includes("push-secret"));
  assert.ok(!serialized.includes("bot-secret"));
});

test("保存邮件配置时保留未修改的授权码；换邮箱则要求重新填写", () => {
  const preserved = buildUpdatesFromForm(BASE_ENV, baseForm());
  const env = parseEnvContent(preserved.content);
  assert.equal(env.SMTP_USER, "old@qq.com");
  assert.equal(env.SMTP_PASS, "old-auth-code");
  assert.equal(env.SMTP_HOST, "");
  assert.equal(env.SMTP_PORT, "");
  assert.equal(env.SMTP_SECURE, "");
  assert.equal(env.SMTP_STARTTLS, "");
  assert.equal(env.PUSHPLUS_TOKEN, "");
  assert.equal(env.LOCAL_STATE_FILE, ".data/state.json");
  const config = getConfig(env);
  assert.equal(config.channels.length, 1);
  assert.equal(config.channels[0].name, "email");
  assert.equal(config.channels[0].host, "smtp.qq.com");

  const changed = baseForm();
  changed.email.address = "new@qq.com";
  changed.email.recipient = "new@qq.com";
  assert.throws(
    () => buildUpdatesFromForm(BASE_ENV, changed),
    /必须填写邮箱授权码/,
  );
});

test("自定义 SMTP、其他通知渠道、源顺序和设置可以一起保存", () => {
  const form = baseForm();
  form.email.provider = "custom";
  form.email.address = "sender@corp.example";
  form.email.authCode = "new-auth-code";
  form.email.recipient = "first@example.com, second@example.com";
  form.email.custom = { host: "smtp.corp.example", port: "2525", security: "starttls" };
  form.pushplus = { enabled: true, token: "push-token", topic: "team" };
  form.telegram = { enabled: true, botToken: "bot-token", chatId: "987654" };
  form.sources = ["whenaireset", "codexreset-live"];
  form.settings.maxAttempts = "3";
  form.settings.retryBaseMs = "500";
  form.settings.sourceTimeoutMs = "8000";
  form.settings.notifyExistingOnFirstRun = true;

  const result = buildUpdatesFromForm(BASE_ENV, form);
  const env = parseEnvContent(result.content);
  const config = getConfig(env);
  assert.deepEqual(config.channels.map((channel) => channel.name), [
    "pushplus",
    "telegram",
    "email",
  ]);
  const email = config.channels.find((channel) => channel.name === "email");
  assert.equal(email.host, "smtp.corp.example");
  assert.equal(email.port, 2525);
  assert.equal(email.secure, false);
  assert.equal(email.startTls, true);
  assert.deepEqual(email.to, ["first@example.com", "second@example.com"]);
  assert.equal(config.sourceOrder.join(","), "whenaireset,codexreset-live");
  assert.equal(config.pushMaxAttempts, 3);
  assert.equal(config.pushRetryBaseMs, 500);
  assert.equal(config.sourceTimeoutMs, 8000);
  assert.equal(config.notifyExistingOnFirstRun, true);
});

test("禁用渠道会清空对应密钥，且至少保留一种通知方式", () => {
  const form = baseForm();
  form.email.enabled = false;
  form.pushplus.enabled = true;
  form.pushplus.token = "push-token";
  const result = buildUpdatesFromForm(BASE_ENV, form);
  const env = parseEnvContent(result.content);
  assert.equal(env.SMTP_USER, "");
  assert.equal(env.SMTP_PASS, "");
  assert.equal(env.EMAIL_TO, "");
  assert.equal(env.EMAIL_FROM, "");
  assert.equal(env.PUSHPLUS_TOKEN, "push-token");
  assert.equal(getConfig(env).channels[0].name, "pushplus");

  const none = baseForm();
  none.email.enabled = false;
  assert.throws(
    () => buildUpdatesFromForm(BASE_ENV, none),
    /请至少启用一种通知方式/,
  );
});

test("Worker Secret 同步会跳过未出现的空值，只删除已存在的空值", () => {
  const env = {
    SMTP_USER: "me@qq.com",
    SMTP_PASS: "code",
    PUSHPLUS_TOKEN: "",
    TELEGRAM_BOT_TOKEN: "",
    LOCAL_STATE_FILE: ".data/state.json",
  };
  const updates = buildSecretUpdates(env, new Set(["PUSHPLUS_TOKEN", "SMTP_USER"]));
  assert.equal(updates.SMTP_USER, "me@qq.com");
  assert.equal(updates.SMTP_PASS, "code");
  assert.equal(updates.PUSHPLUS_TOKEN, null);
  assert.equal("TELEGRAM_BOT_TOKEN" in updates, false);
  assert.equal("LOCAL_STATE_FILE" in updates, false);
});
