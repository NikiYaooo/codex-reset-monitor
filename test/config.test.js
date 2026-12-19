import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SOURCE_ORDER, getConfig } from "../src/config.js";
import { createChannels } from "../src/channels/index.js";

function emailEnv(overrides = {}) {
  return {
    SMTP_USER: "123456@qq.com",
    SMTP_PASS: "authorization-code",
    ...overrides,
  };
}

test("默认优先使用带 scheduled_reset 公告能力的 Codex Resets", () => {
  assert.deepEqual(DEFAULT_SOURCE_ORDER, [
    "codex-resets",
    "codexreset-live",
    "whenaireset",
  ]);
});

test("SMTP 邮件：QQ 邮箱自动推断主机、端口和 TLS", () => {
  const config = getConfig(emailEnv());
  assert.equal(config.channels.length, 1);
  const channel = config.channels[0];
  assert.equal(channel.name, "email");
  assert.equal(channel.host, "smtp.qq.com");
  assert.equal(channel.port, 465);
  assert.equal(channel.secure, true);
  assert.equal(channel.startTls, false);
  assert.equal(channel.from, "123456@qq.com");
  assert.deepEqual(channel.to, ["123456@qq.com"]);
  assert.equal(channel.password, "authorization-code");
});

test("SMTP 邮件：163 邮箱推断，多收件人解析", () => {
  const config = getConfig(
    emailEnv({
      SMTP_USER: "someone@163.com",
      EMAIL_TO: "first@example.com, second@example.com; third@example.com",
    }),
  );
  const channel = config.channels[0];
  assert.equal(channel.host, "smtp.163.com");
  assert.equal(channel.port, 465);
  assert.deepEqual(channel.to, [
    "first@example.com",
    "second@example.com",
    "third@example.com",
  ]);
});

test("SMTP 邮件：自定义主机和 STARTTLS 端口 587", () => {
  const config = getConfig(
    emailEnv({
      SMTP_USER: "sender@example.org",
      SMTP_HOST: "smtp.example.org",
      SMTP_PORT: "587",
    }),
  );
  const channel = config.channels[0];
  assert.equal(channel.host, "smtp.example.org");
  assert.equal(channel.port, 587);
  assert.equal(channel.secure, false);
  assert.equal(channel.startTls, true);
});

test("SMTP 邮件：缺少用户名/授权码或无法推断服务器时给出明确错误", () => {
  assert.throws(
    () => getConfig({ SMTP_USER: "123456@qq.com" }),
    /SMTP_USER 与 SMTP_PASS 必须同时配置/,
  );
  assert.throws(
    () => getConfig(emailEnv({ SMTP_USER: "sender@unknown-domain.example" })),
    /无法根据邮箱域名.*推断 SMTP 服务器/,
  );
  assert.throws(
    () => getConfig(emailEnv({ SMTP_PORT: "25" })),
    /不支持 SMTP 25 端口/,
  );
});

test("邮件渠道通过当前运行环境的邮件工厂创建", async () => {
  const config = getConfig(emailEnv());
  let received = null;
  const channels = createChannels(config, {
    emailFactory: (channel, deps) => {
      received = { channel, deps };
      return { name: "email", send: async () => ({ ok: true, attempts: 1 }) };
    },
    maxAttempts: 4,
    baseMs: 1000,
    sleep: async () => {},
  });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, "email");
  assert.equal(received.channel.name, "email");
  assert.equal(received.deps.maxAttempts, 4);

  assert.throws(
    () => createChannels(config, { maxAttempts: 4, baseMs: 1000, sleep: async () => {} }),
    /没有加载 SMTP 邮件渠道实现/,
  );
});
