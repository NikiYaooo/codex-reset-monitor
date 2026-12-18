export const STATE_KEY = "codex-reset-monitor:state:v1";

export function createKvStore(kv, key = STATE_KEY) {
  if (!kv || typeof kv.get !== "function" || typeof kv.put !== "function") {
    throw new Error(
      "缺少 Cloudflare KV 绑定 MONITOR_KV。请按 README 创建 KV namespace 并检查 wrangler.toml。",
    );
  }
  return {
    async read() {
      const raw = await kv.get(key);
      if (raw === null || raw === undefined || raw === "") {
        return null;
      }
      try {
        return JSON.parse(raw);
      } catch (error) {
        throw new Error(`KV 中的监控状态不是有效 JSON：${error.message}`);
      }
    },
    async write(state) {
      await kv.put(key, JSON.stringify(state));
    },
  };
}

export function createMemoryStore(initial = null) {
  let value = initial;
  return {
    async read() {
      return value === null || value === undefined ? null : structuredClone(value);
    },
    async write(next) {
      value = structuredClone(next);
    },
    peek() {
      return value;
    },
  };
}
