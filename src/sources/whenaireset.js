import { getJson } from "../http.js";
import { makeEvent, mapEventType } from "../event.js";

const API_URL = "https://whenaireset.com/api/v1/openai.json?limit=30";
const PAGE_URL = "https://whenaireset.com/openai";
const RESET_TYPES = new Set(["regular", "banked", "paid", "global", "reset", "automatic"]);

function explicitAudience(event) {
  for (const key of ["scope", "audience", "eligibility", "audience_original"]) {
    if (typeof event[key] === "string" && event[key].trim()) {
      return event[key].trim();
    }
  }
  return null;
}

export const whenAiResetSource = {
  id: "whenaireset",
  label: "WhenAIReset (whenaireset.com)",
  pageUrl: PAGE_URL,
  async fetchEvents({ fetchImpl, timeoutMs }) {
    const payload = await getJson(fetchImpl, API_URL, { timeoutMs });
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.events)) {
      throw new Error("WhenAIReset 响应缺少 events 数组");
    }
    const events = [];
    let skipped = 0;
    for (const raw of payload.events) {
      if (!raw || typeof raw !== "object") {
        skipped += 1;
        continue;
      }
      const rawType = String(raw.type || "").trim().toLowerCase();
      if (!RESET_TYPES.has(rawType)) {
        skipped += 1;
        continue;
      }
      const sourceUrl = raw.source_url || raw.url || null;
      const sourceEventId = raw.id != null ? String(raw.id) : sourceUrl;
      if (!sourceEventId) {
        skipped += 1;
        continue;
      }
      events.push(
        makeEvent({
          sourceId: "whenaireset",
          sourceLabel: "WhenAIReset (whenaireset.com)",
          sourceEventId,
          eventTime: raw.occurred_at || null,
          announcedAt: null,
          type: mapEventType(rawType),
          typeOriginal: raw.type,
          status: "confirmed",
          statusOriginal: "recorded_event",
          audienceOriginal: explicitAudience(raw),
          summaryOriginal: raw.body || null,
          sourceTextOriginal: raw.body || null,
          sourceUrl,
          sourcePageUrl: raw.url || raw.page || PAGE_URL,
        }),
      );
    }
    return {
      events,
      meta: {
        dataUpdatedAt: payload.data_updated_at || null,
        generatedAt: payload.generated_at || null,
        skipped,
        fetched: payload.events.length,
      },
    };
  },
};
