import test from "node:test";
import assert from "node:assert/strict";
import { sendTestNotification } from "../src/channels/index.js";
import { jsonResponse, testLogger } from "../support/helpers.js";

test("PushPlus 失败按指数退避重试，第三次成功", async () => {
  let calls = 0;
  const delays = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://push.test/send");
    calls += 1;
    const payload = JSON.parse(init.body);
    assert.equal(payload.token, "test-pushplus-token");
    assert.equal(payload.template, "txt");
    if (calls < 3) {
      return jsonResponse({ code: 500, msg: "busy" }, 500);
    }
    return jsonResponse({ code: 200, msg: "ok" });
  };
  const result = await sendTestNotification(
    {
      PUSHPLUS_TOKEN: "test-pushplus-token",
      PUSHPLUS_ENDPOINT: "https://push.test/send",
      PUSH_MAX_ATTEMPTS: "3",
      PUSH_RETRY_BASE_MS: "100",
    },
    {
      fetchImpl,
      sleep: async (ms) => {
        delays.push(ms);
      },
      logger: testLogger(),
      now: new Date("2026-12-19T00:00:00Z"),
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.results[0].attempts, 3);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
});

test("未配置推送渠道时给出明确错误", async () => {
  await assert.rejects(
    () => sendTestNotification({}, { logger: testLogger() }),
    /没有配置推送渠道/,
  );
});
