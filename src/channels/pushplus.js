import { postJson } from "../http.js";
import { withRetry } from "./retry.js";

export function createPushPlusChannel(channel, deps) {
  const {
    fetchImpl,
    logger,
    sleep,
    maxAttempts,
    baseMs,
    timeoutMs = 15000,
  } = deps;

  return {
    name: "pushplus",
    async send(message) {
      return withRetry({
        channel: "pushplus",
        attempts: maxAttempts,
        baseMs,
        sleep,
        logger,
        task: async () => {
          const payload = {
            token: channel.token,
            title: message.title,
            content: message.content,
            template: "txt",
          };
          if (channel.topic) {
            payload.topic = channel.topic;
          }
          const data = await postJson(fetchImpl, channel.endpoint, payload, { timeoutMs });
          if (!data || Number(data.code) !== 200) {
            const code = data?.code ?? "unknown";
            const messageText = String(data?.msg || data?.message || "PushPlus 返回失败").slice(0, 300);
            throw new Error(`PushPlus 返回 code=${code}：${messageText}`);
          }
          return { code: data.code, msg: data.msg || "ok" };
        },
      });
    },
  };
}
