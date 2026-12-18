import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

test("Worker 健康检查、手动接口鉴权与坏请求", async () => {
  const health = await worker.fetch(new Request("https://worker.test/health"), {});
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);

  const disabled = await worker.fetch(
    new Request("https://worker.test/run", { method: "POST", body: "{}" }),
    {},
  );
  assert.equal(disabled.status, 404);

  const env = { MANUAL_RUN_TOKEN: "manual-secret" };
  const unauthorized = await worker.fetch(
    new Request("https://worker.test/run", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
      body: "{}",
    }),
    env,
  );
  assert.equal(unauthorized.status, 401);

  const badRequest = await worker.fetch(
    new Request("https://worker.test/run", {
      method: "POST",
      headers: { authorization: "Bearer manual-secret" },
      body: "{not-json",
    }),
    env,
  );
  assert.equal(badRequest.status, 400);
  const badBody = await badRequest.json();
  assert.equal(badBody.ok, false);
});
