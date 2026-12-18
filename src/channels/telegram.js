import { postJson } from "../http.js";
import { withRetry } from "./retry.js";

function splitMessage(text, maxLength = 4000) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLength) {
    let cut = remaining.lastIndexOf("\n", maxLength);
    if (cut < Math.floor(maxLength * 0.5)) {
      cut = maxLength;
    }
    const code = remaining.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      cut -= 1;
    }
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, "");
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

export function createTelegramChannel(channel, deps) {
  const {
    fetchImpl,
    logger,
    sleep,
    maxAttempts,
    baseMs,
    timeoutMs = 15000,
  } = deps;

  return {
    name: "telegram",
    async send(message) {
      const text = `${message.title}\n\n${message.content}`;
      const chunks = splitMessage(text, 4000);
      const attempts = [];
      for (let index = 0; index < chunks.length; index += 1) {
        const result = await withRetry({
          channel: "telegram",
          attempts: maxAttempts,
          baseMs,
          sleep,
          logger,
          task: async () => {
            const data = await postJson(
              fetchImpl,
              `https://api.telegram.org/bot${channel.token}/sendMessage`,
              {
                chat_id: channel.chatId,
                text: chunks[index],
                disable_web_page_preview: true,
              },
              { timeoutMs },
            );
            if (!data || data.ok !== true) {
              const description = String(data?.description || "Telegram 返回失败").slice(0, 300);
              throw new Error(`Telegram 返回失败：${description}`);
            }
            return data.result;
          },
        });
        attempts.push(result);
        if (!result.ok) {
          return {
            ok: false,
            attempts: attempts.reduce((total, item) => total + item.attempts, 0),
            error: result.error,
            chunks: chunks.length,
            failedChunk: index + 1,
          };
        }
      }
      return {
        ok: true,
        attempts: attempts.reduce((total, item) => total + item.attempts, 0),
        chunks: chunks.length,
      };
    },
  };
}
