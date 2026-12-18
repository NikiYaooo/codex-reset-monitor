import { getJson, getText } from "../http.js";
import { canonicalXKey, makeEvent, mapEventType, mapEventStatus } from "../event.js";
import { decodeHtmlEntities, getTableCell, stripHtml } from "./html.js";

const API_URL = "https://codexreset.live/api/status";
const HISTORY_URL = "https://codexreset.live/codex-reset-history";
const PAGE_URL = "https://codexreset.live/";

function sourceEventIdFromUrl(url, fallback) {
  const canonical = canonicalXKey(url);
  if (canonical) {
    return canonical.replace(":", "-");
  }
  return url || fallback;
}

export function parseCodexResetHistory(html) {
  if (typeof html !== "string" || !html.trim()) {
    return [];
  }
  const rows = html.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const events = [];

  for (const row of rows) {
    if (!/<td\b/i.test(row)) {
      continue;
    }
    const dateCell = getTableCell(row, "DATE");
    const eventCell = getTableCell(row, "EVENT");
    const stateCell = getTableCell(row, "STATE");
    const scopeCell = getTableCell(row, "SCOPE");
    const evidenceCell = getTableCell(row, "EVIDENCE");
    if (!dateCell || !eventCell || !stateCell) {
      continue;
    }

    const dateMatch = dateCell.match(/\bdatetime\s*=\s*["']([^"']+)["']/i);
    const eventTime = dateMatch ? dateMatch[1] : stripHtml(dateCell) || null;
    const strongMatch = eventCell.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
    const typeOriginal = strongMatch ? stripHtml(strongMatch[1]) : null;
    const summaryHtml = strongMatch
      ? eventCell.replace(/^[\s\S]*?<\/strong>/i, "")
      : eventCell;
    const summary = stripHtml(summaryHtml) || null;
    const statusOriginal = stripHtml(stateCell) || null;
    const audience = scopeCell == null ? null : stripHtml(scopeCell) || null;
    const hrefMatch = (evidenceCell || "").match(/href\s*=\s*["']([^"']+)["']/i);
    const sourceUrl = hrefMatch ? decodeHtmlEntities(hrefMatch[1]) : null;
    const type = mapEventType(typeOriginal);
    const status = mapEventStatus(statusOriginal);

    if (!dateMatch && !sourceUrl) {
      continue;
    }
    const fallbackId = `${dateMatch?.[1] || "unknown-time"}:${typeOriginal || type}`;
    events.push(
      makeEvent({
        sourceId: "codexreset-live",
        sourceLabel: "codexreset.live",
        sourceEventId: sourceEventIdFromUrl(sourceUrl, fallbackId),
        eventTime,
        announcedAt: status === "announced" ? eventTime : null,
        type,
        typeOriginal,
        status,
        statusOriginal,
        audienceOriginal: audience,
        summaryOriginal: summary,
        sourceTextOriginal: null,
        sourceUrl,
        sourcePageUrl: HISTORY_URL,
      }),
    );
  }
  return events;
}

function firstExplicitAudience(...objects) {
  for (const object of objects) {
    if (!object || typeof object !== "object") {
      continue;
    }
    for (const key of ["scope", "audience", "eligibility", "audienceOriginal"]) {
      if (typeof object[key] === "string" && object[key].trim()) {
        return object[key].trim();
      }
    }
  }
  return null;
}

function mapLiveCode(code) {
  const normalized = String(code || "").trim().toUpperCase().replace(/[_]+/g, " ");
  if (normalized === "YES" || normalized === "CONFIRMED") {
    return "confirmed";
  }
  if (normalized === "ANNOUNCED" || normalized === "SCHEDULED") {
    return "announced";
  }
  if (normalized === "ROLLING OUT" || normalized === "PUSHING") {
    return "rolling_out";
  }
  return "idle";
}

export const codexresetLiveSource = {
  id: "codexreset-live",
  label: "codexreset.live",
  pageUrl: PAGE_URL,
  async fetchEvents({ fetchImpl, timeoutMs, logger }) {
    const [apiResult, historyResult] = await Promise.allSettled([
      getJson(fetchImpl, API_URL, { timeoutMs }),
      getText(fetchImpl, HISTORY_URL, { timeoutMs }),
    ]);

    if (apiResult.status === "rejected") {
      throw apiResult.reason;
    }
    const data = apiResult.value;
    if (!data || typeof data !== "object" || typeof data.code !== "string") {
      throw new Error("codexreset.live 响应缺少 code 字段");
    }

    let historyEvents = [];
    let historyOk = false;
    let historyError = null;
    if (historyResult.status === "fulfilled") {
      historyEvents = parseCodexResetHistory(historyResult.value.text);
      historyOk = true;
    } else {
      historyError = historyResult.reason;
      logger?.warn("source.history_failed", {
        source: "codexreset-live",
        url: HISTORY_URL,
        error: historyError?.message || String(historyError),
        impact: "仍使用实时状态 API；历史表的受众原文暂时无法补充",
      });
    }

    const code = data.code;
    const state = mapLiveCode(code);
    const latestConfirmed = data.latestConfirmed;
    const latestSignal = data.latestSignal;
    const audienceByUrl = new Map();
    for (const event of historyEvents) {
      if (event.sourceUrl && event.audienceOriginal) {
        audienceByUrl.set(event.sourceUrl, event.audienceOriginal);
      }
    }

    const events = [...historyEvents];
    let currentEvent = null;

    if (state === "confirmed") {
      if (!latestConfirmed || !latestConfirmed.confirmedAt) {
        throw new Error("codexreset.live 标记为 YES，但缺少 latestConfirmed.confirmedAt");
      }
      const sourceUrl = latestSignal?.sourceUrl || latestConfirmed.sourceUrl || null;
      const kind = latestSignal?.kind || latestSignal?.finding || null;
      const audience =
        firstExplicitAudience(latestConfirmed, latestSignal) ||
        (sourceUrl ? audienceByUrl.get(sourceUrl) : null);
      currentEvent = makeEvent({
        sourceId: "codexreset-live",
        sourceLabel: "codexreset.live",
        sourceEventId: `current:confirmed:${latestConfirmed.confirmedAt}:${kind || "unknown"}`,
        eventTime: latestConfirmed.confirmedAt,
        type: mapEventType(kind),
        typeOriginal: kind,
        status: "confirmed",
        statusOriginal: code,
        audienceOriginal: audience,
        summaryOriginal: latestConfirmed.summary || latestSignal?.summary || null,
        sourceTextOriginal: latestSignal?.summary || null,
        sourceUrl,
        sourcePageUrl: PAGE_URL,
      });
    } else if (state === "announced" || state === "rolling_out") {
      if (!latestSignal) {
        throw new Error(`codexreset.live 标记为 ${code}，但缺少 latestSignal`);
      }
      const sourceUrl = latestSignal.sourceUrl || null;
      const kind = latestSignal.kind || latestSignal.finding || null;
      const audience =
        firstExplicitAudience(latestSignal) ||
        (sourceUrl ? audienceByUrl.get(sourceUrl) : null);
      currentEvent = makeEvent({
        sourceId: "codexreset-live",
        sourceLabel: "codexreset.live",
        sourceEventId: `current:${kind || "unknown"}:${sourceUrl || latestSignal.observedAt || code}`,
        eventTime: latestSignal.observedAt || null,
        announcedAt: state === "announced" ? latestSignal.observedAt || null : null,
        type: mapEventType(kind),
        typeOriginal: kind,
        status: state,
        statusOriginal: code,
        audienceOriginal: audience,
        summaryOriginal: latestSignal.summary || null,
        sourceTextOriginal: latestSignal.summary || null,
        sourceUrl,
        sourcePageUrl: PAGE_URL,
      });
    }

    if (currentEvent) {
      const duplicate = events.find(
        (event) =>
          (currentEvent.canonicalKey && event.canonicalKey === currentEvent.canonicalKey) ||
          (currentEvent.sourceUrl && event.sourceUrl === currentEvent.sourceUrl),
      );
      if (duplicate) {
        const rank = { confirmed: 2, announced: 1, rolling_out: 0, unknown: -1 };
        if ((rank[currentEvent.status] ?? -1) > (rank[duplicate.status] ?? -1)) {
          duplicate.status = currentEvent.status;
          duplicate.statusOriginal = currentEvent.statusOriginal;
          duplicate.eventTime = currentEvent.eventTime || duplicate.eventTime;
          duplicate.announcedAt = currentEvent.announcedAt || duplicate.announcedAt;
          duplicate.summaryOriginal =
            currentEvent.summaryOriginal || duplicate.summaryOriginal;
          duplicate.typeOriginal = currentEvent.typeOriginal || duplicate.typeOriginal;
          if (duplicate.type === "unknown" && currentEvent.type !== "unknown") {
            duplicate.type = currentEvent.type;
          }
        }
        if (!duplicate.audienceOriginal && currentEvent.audienceOriginal) {
          duplicate.audienceOriginal = currentEvent.audienceOriginal;
        }
        if (!duplicate.sourceTextOriginal && currentEvent.sourceTextOriginal) {
          duplicate.sourceTextOriginal = currentEvent.sourceTextOriginal;
        }
      } else {
        events.push(currentEvent);
      }
    }

    const unique = new Map();
    for (const event of events) {
      unique.set(event.key, event);
    }
    return {
      events: [...unique.values()],
      meta: {
        code,
        state,
        historyOk,
        historyError: historyError ? historyError.message || String(historyError) : null,
        historyEvents: historyEvents.length,
        currentEvent: currentEvent ? currentEvent.key : null,
      },
    };
  },
};
