import { ConfigError } from "../errors.js";
import { getConfig } from "../config.js";
import { createLogger, collectSecrets, serializeError } from "../logger.js";
import { buildTestPushMessage } from "../format.js";
import { createPushPlusChannel } from "./pushplus.js";
import { createTelegramChannel } from "./telegram.js";

export function createChannels(config, deps) {
  const channels = [];
  for (const channel of config.channels) {
    if (channel.name === "pushplus") {
      channels.push(createPushPlusChannel(channel, deps));
    } else if (channel.name === "telegram") {
      channels.push(createTelegramChannel(channel, deps));
    } else if (channel.name === "email") {
      if (typeof deps.emailFactory !== "function") {
        throw new ConfigError("当前运行环境没有加载 SMTP 邮件渠道实现");
      }
      channels.push(deps.emailFactory(channel, deps));
    }
  }
  return channels;
}

export async function deliverNotification(channels, message, logger) {
  const results = [];
  for (const channel of channels) {
    const result = await channel.send(message);
    if (result.ok) {
      logger?.info("push.sent", {
        channel: channel.name,
        attempts: result.attempts,
      });
    } else {
      logger?.error("push.failed", {
        channel: channel.name,
        attempts: result.attempts,
        error: serializeError(result.error),
      });
    }
    results.push({
      channel: channel.name,
      ok: result.ok,
      attempts: result.attempts,
      error: result.ok ? null : serializeError(result.error).message,
    });
  }
  return {
    ok: results.some((item) => item.ok),
    results,
  };
}

export async function sendTestNotification(env = {}, options = {}) {
  const config = getConfig(env);
  const logger = options.logger || createLogger({ redact: collectSecrets(env) });
  const channels = createChannels(config, {
    fetchImpl: options.fetchImpl || ((url, init) => fetch(url, init)),
    logger,
    sleep: options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    maxAttempts: config.pushMaxAttempts,
    baseMs: config.pushRetryBaseMs,
    emailFactory: options.emailFactory,
  });
  if (channels.length === 0) {
    throw new ConfigError("没有配置推送渠道，请设置 PUSHPLUS_TOKEN 或 Telegram 两项配置");
  }
  const message = buildTestPushMessage(options.now instanceof Date ? options.now : new Date());
  logger.info("test_push.started", { channels: channels.map((channel) => channel.name) });
  const result = await deliverNotification(channels, message, logger);
  logger.info("test_push.summary", {
    ok: result.ok,
    results: result.results,
  });
  return result;
}
