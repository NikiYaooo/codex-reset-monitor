import nodemailer from "nodemailer";
import { withRetry } from "./retry.js";

export function createNodeEmailChannel(channel, deps) {
  const {
    logger,
    sleep,
    maxAttempts,
    baseMs,
    timeoutMs = 15000,
  } = deps;

  const transporter = nodemailer.createTransport({
    host: channel.host,
    port: channel.port,
    secure: channel.secure,
    requireTLS: !channel.secure && channel.startTls,
    auth: {
      user: channel.username,
      pass: channel.password,
    },
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });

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
          const info = await transporter.sendMail({
            from: {
              name: channel.senderName,
              address: channel.from,
            },
            to: channel.to,
            subject: message.title,
            text: message.content,
          });
          return {
            accepted: Array.isArray(info.accepted) ? info.accepted.length : 0,
          };
        },
      });
    },
  };
}
