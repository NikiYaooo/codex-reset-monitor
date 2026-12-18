import { getJson } from "../http.js";
import { makeEvent, mapEventType } from "../event.js";

const STATUS_URL = "https://codex-resets.com/api/v1/status";
const PAGE_URL = "https://codex-resets.com/";

function idOrFallback(reset) {
  if (reset?.id != null && String(reset.id).trim()) {
    return String(reset.id).trim();
  }
  return `${reset?.announced_at || "unknown-time"}:${reset?.reset_type || "unknown"}`;
}

export const codexResetsSource = {
  id: "codex-resets",
  label: "Codex Resets (codex-resets.com)",
  pageUrl: PAGE_URL,
  async fetchEvents({ fetchImpl, timeoutMs }) {
    const payload = await getJson(fetchImpl, STATUS_URL, { timeoutMs });
    if (!payload || typeof payload !== "object" || !payload.data || typeof payload.data !== "object") {
      throw new Error("Codex Resets 响应缺少 data 字段");
    }
    const data = payload.data;
    const events = [];

    if (data.scheduled_reset) {
      const reset = data.scheduled_reset;
      events.push(
        makeEvent({
          sourceId: "codex-resets",
          sourceLabel: "Codex Resets (codex-resets.com)",
          sourceEventId: idOrFallback(reset),
          eventTime: reset.scheduled_for || reset.announced_at || null,
          announcedAt: reset.announced_at || null,
          type: mapEventType(reset.reset_type),
          typeOriginal: reset.reset_type,
          status: "announced",
          statusOriginal: "scheduled_reset",
          summaryOriginal: reset.text || null,
          sourceTextOriginal: reset.text || null,
          sourceUrl: reset.source?.url || null,
          sourcePageUrl: PAGE_URL,
        }),
      );
    }

    if (data.latest_reset) {
      const reset = data.latest_reset;
      events.push(
        makeEvent({
          sourceId: "codex-resets",
          sourceLabel: "Codex Resets (codex-resets.com)",
          sourceEventId: idOrFallback(reset),
          eventTime: reset.announced_at || null,
          announcedAt: null,
          type: mapEventType(reset.reset_type),
          typeOriginal: reset.reset_type,
          status: "confirmed",
          statusOriginal: "latest_reset",
          summaryOriginal: reset.text || null,
          sourceTextOriginal: reset.text || null,
          sourceUrl: reset.source?.url || null,
          sourcePageUrl: PAGE_URL,
        }),
      );
    }

    const map = new Map();
    for (const event of events) {
      map.set(event.key, event);
    }
    return {
      events: [...map.values()],
      meta: {
        scheduled: Boolean(data.scheduled_reset),
        activeWatch: Boolean(data.active_watch),
        generatedAt: payload.meta?.generated_at || null,
      },
    };
  },
};
