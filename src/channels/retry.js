import { serializeError } from "../logger.js";

export async function withRetry({
  channel,
  attempts,
  baseMs,
  sleep,
  logger,
  task,
}) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const value = await task(attempt);
      return { ok: true, attempts: attempt, value };
    } catch (error) {
      lastError = error;
      const willRetry = attempt < attempts;
      const delayMs = willRetry ? baseMs * 2 ** (attempt - 1) : 0;
      logger?.warn("push.attempt_failed", {
        channel,
        attempt,
        maxAttempts: attempts,
        willRetry,
        delayMs,
        error: serializeError(error),
      });
      if (!willRetry) {
        break;
      }
      await sleep(delayMs);
    }
  }
  return {
    ok: false,
    attempts,
    error: lastError || new Error("推送失败"),
  };
}
