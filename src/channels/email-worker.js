import { withRetry } from "./retry.js";

export function createWorkerEmailChannel(channel, deps) {
  const {
    logger,
    sleep,
    maxAttempts,
    baseMs,
    timeoutMs = 15000,
  } = deps;

  return {
    name: "email",
    async send(message) {
      return withRetry({
        channel: "email",
        attempts: maxAttempts,
        baseMs,
        sleep,
        logger,
        task: async () => {
          const { WorkerMailer, LogLevel } = await import("worker-mailer");
          await WorkerMailer.send(
            {
              host: channel.host,
              port: channel.port,
              secure: channel.secure,
              startTls: channel.startTls,
              credentials: {
                username: channel.username,
                password: channel.password,
              },
              authType: ["plain", "login"],
              logLevel: LogLevel.NONE,
              socketTimeoutMs: timeoutMs,
              responseTimeoutMs: timeoutMs,
              name: "codex-reset-monitor",
            },
            {
              from: { name: channel.senderName, email: channel.from },
              to: channel.to.map((email) => ({ email })),
              subject: message.title,
              text: message.content,
            },
          );
          return { accepted: channel.to.length };
        },
      });
    },
  };
}
