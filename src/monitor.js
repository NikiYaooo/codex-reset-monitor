import { getConfig } from "./config.js";
import { buildSimulatedEvent, isNotifiable } from "./event.js";
import { formatNotification } from "./format.js";
import { createChannels, deliverNotification } from "./channels/index.js";
import { collectSecrets, createLogger, serializeError } from "./logger.js";
import { getSource } from "./sources/index.js";
import { createKvStore } from "./storage.js";
import { normalizeState } from "./state.js";

const PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING = 50;
const MAX_SNAPSHOT_EVENTS = 30;
const SNAPSHOT_TEXT_LIMIT = 1200;
const SOURCE_FAILURE_ALERT_THRESHOLD = 3;

const DEFAULT_SUMMARY = {
  runId: null,
  mode: "poll",
  dryRun: false,
  startedAt: null,
  finishedAt: null,
  channels: [],
  sourceUsed: null,
  sources: [],
  baseline: false,
  bootstrapEvents: 0,
  newEvents: 0,
  historicalIgnored: 0,
  notifiableEvents: 0,
  notified: 0,
  pendingRetried: 0,
  pendingDelivered: 0,
  pendingExpired: 0,
  pendingDropped: 0,
  pushFailures: 0,
  queuedForRetry: 0,
  wouldNotify: 0,
  duplicate: false,
  sourcesFailed: 0,
  error: null,
};

function newRunId() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function errorMessage(error, maxLength = 1000) {
  const serialized = serializeError(error);
  let message = serialized.message || String(error);
  if (serialized.code) {
    message = `${serialized.code}: ${message}`;
  }
  if (serialized.status) {
    message = `${message} (HTTP ${serialized.status})`;
  }
  if (serialized.details) {
    message = `${message} — ${serialized.details}`;
  }
  return message.length > maxLength ? `${message.slice(0, maxLength)}...` : message;
}

function truncate(text, maxLength) {
  if (typeof text !== "string" || text.length <= maxLength) {
    return text ?? null;
  }
  return `${text.slice(0, maxLength)}...`;
}

function compactEventForSnapshot(event) {
  return {
    key: event.key,
    canonicalKey: event.canonicalKey || null,
    sourceEventId: event.sourceEventId,
    eventTime: event.eventTime,
    announcedAt: event.announcedAt,
    type: event.type,
    status: event.status,
    statusOriginal: event.statusOriginal,
    audienceOriginal: truncate(event.audienceOriginal, 2000),
    sourceUrl: event.sourceUrl,
    summaryOriginal: truncate(event.summaryOriginal, SNAPSHOT_TEXT_LIMIT),
  };
}

function dedupeEvents(events) {
  const rank = { confirmed: 2, announced: 1, rolling_out: 0, unknown: -1 };
  const resultByKey = new Map();
  const canonicalToKey = new Map();
  for (const candidate of events) {
    if (!candidate || typeof candidate.key !== "string" || !candidate.key) {
      continue;
    }
    const event = {
      ...candidate,
      canonicalKey: candidate.canonicalKey || null,
    };
    const existingKey = event.canonicalKey ? canonicalToKey.get(event.canonicalKey) : null;
    if (!existingKey) {
      resultByKey.set(event.key, event);
      if (event.canonicalKey) {
        canonicalToKey.set(event.canonicalKey, event.key);
      }
      continue;
    }
    const existing = resultByKey.get(existingKey);
    if (!existing) {
      resultByKey.set(event.key, event);
      canonicalToKey.set(event.canonicalKey, event.key);
      continue;
    }
    const candidateRank = rank[event.status] ?? -1;
    const existingRank = rank[existing.status] ?? -1;
    if (candidateRank > existingRank) {
      resultByKey.delete(existingKey);
      resultByKey.set(event.key, event);
      canonicalToKey.set(event.canonicalKey, event.key);
    }
  }
  return [...resultByKey.values()];
}

export async function runMonitor(env = {}, options = {}) {
  const config = getConfig(env);
  const logger =
    options.logger || createLogger({ redact: collectSecrets(env) });
  const runStarted = options.now instanceof Date ? new Date(options.now) : new Date();
  const nowIso = runStarted.toISOString();
  const dryRun = Boolean(options.dryRun);
  const simulate = Boolean(options.simulate);
  const runId = options.runId || newRunId();
  const summary = {
    ...DEFAULT_SUMMARY,
    runId,
    mode: simulate ? "simulate" : "poll",
    dryRun,
    startedAt: nowIso,
    channels: config.channels.map((channel) => channel.name),
    sources: [],
  };
  const loggerForSummary = () => {
    if (summary.error) {
      logger.error("run.summary", summary);
    } else {
      logger.info("run.summary", summary);
    }
  };

  logger.info("run.started", {
    runId,
    mode: summary.mode,
    dryRun,
    sourceOrder: config.sourceOrder,
    channels: summary.channels,
  });

  if (!dryRun && config.channels.length === 0) {
    summary.error =
      "没有配置推送渠道：请设置 PUSHPLUS_TOKEN，或同时设置 TELEGRAM_BOT_TOKEN 与 TELEGRAM_CHAT_ID";
    summary.finishedAt = new Date().toISOString();
    logger.error("config.no_channel", { error: summary.error });
    loggerForSummary();
    return summary;
  }

  const fetchImpl = options.fetchImpl || ((url, init) => fetch(url, init));
  const sleep =
    options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const store = options.store || createKvStore(env.MONITOR_KV);
  const channels = createChannels(config, {
    fetchImpl,
    logger,
    sleep,
    maxAttempts: config.pushMaxAttempts,
    baseMs: config.pushRetryBaseMs,
    emailFactory: options.emailFactory,
  });

  let state;
  try {
    state = normalizeState(await store.read(), nowIso);
  } catch (error) {
    logger.error("state.read_failed", { runId, error: serializeError(error) });
    throw error;
  }

  const isSeen = (event) => {
    if (state.seen[event.key]) {
      return true;
    }
    return Boolean(event.canonicalKey && state.seen[event.canonicalKey]);
  };

  const markSeen = (event) => {
    state.seen[event.key] = nowIso;
    if (event.canonicalKey) {
      state.seen[event.canonicalKey] = nowIso;
    }
  };

  const isPending = (event) =>
    state.pending.some(
      (item) =>
        item.event?.key === event.key ||
        (event.canonicalKey && item.event?.canonicalKey === event.canonicalKey),
    );

  const describeDeliveryFailure = (result) => {
    const details = (result.results || [])
      .filter((item) => !item.ok)
      .map((item) => `${item.channel}: ${item.error || "failed"}`)
      .join("; ");
    return details || "所有推送渠道均失败";
  };

  const deliverOne = async (event) => {
    let message;
    try {
      message = formatNotification(event);
    } catch (error) {
      logger.error("notification.format_failed", {
        eventKey: event.key,
        error: serializeError(error),
      });
      return { ok: false, results: [], error: errorMessage(error) };
    }
    try {
      return await deliverNotification(channels, message, logger);
    } catch (error) {
      logger.error("notification.delivery_error", {
        eventKey: event.key,
        error: serializeError(error),
      });
      return { ok: false, results: [], error: errorMessage(error) };
    }
  };

  const queuePending = (event, result) => {
    if (isPending(event)) {
      return;
    }
    state.pending.push({
      event,
      queuedAt: nowIso,
      attempts: 1,
      lastAttemptAt: nowIso,
      lastError: describeDeliveryFailure(result),
    });
    while (state.pending.length > MAX_PENDING) {
      const dropped = state.pending.shift();
      summary.pendingDropped += 1;
      logger.error("pending.dropped", {
        eventKey: dropped?.event?.key || null,
        reason: `待重试队列超过 ${MAX_PENDING} 条，丢弃最旧事件`,
      });
    }
  };

  const retryPending = async () => {
    if (state.pending.length === 0) {
      return;
    }
    const retained = [];
    for (const item of state.pending) {
      const event = item.event;
      if (!event || !event.key || isSeen(event)) {
        continue;
      }
      const queuedAt = Date.parse(item.queuedAt || nowIso);
      if (!Number.isFinite(queuedAt) || runStarted.getTime() - queuedAt > PENDING_MAX_AGE_MS) {
        summary.pendingExpired += 1;
        logger.error("pending.expired", {
          eventKey: event.key,
          queuedAt: item.queuedAt || null,
          reason: "超过 7 天仍未送达，已从待重试队列移除",
        });
        continue;
      }
      if (!isNotifiable(event)) {
        logger.warn("pending.not_notifiable", {
          eventKey: event.key,
          status: event.status,
          reason: "事件状态不再属于已确认/已宣布，已从待重试队列移除",
        });
        continue;
      }
      summary.pendingRetried += 1;
      if (dryRun) {
        summary.wouldNotify += 1;
        retained.push(item);
        logger.info("notification.would_send", {
          eventKey: event.key,
          source: event.sourceId,
          status: event.status,
          fromPending: true,
        });
        continue;
      }
      logger.info("pending.retry_started", {
        eventKey: event.key,
        attemptsBefore: item.attempts || 0,
      });
      const result = await deliverOne(event);
      if (result.ok) {
        markSeen(event);
        state.notified[event.key] = nowIso;
        summary.notified += 1;
        summary.pendingDelivered += 1;
        logger.info("notification.delivered", {
          eventKey: event.key,
          source: event.sourceId,
          fromPending: true,
          channels: result.results,
        });
      } else {
        item.attempts = (Number(item.attempts) || 0) + 1;
        item.lastAttemptAt = nowIso;
        item.lastError = describeDeliveryFailure(result);
        retained.push(item);
        summary.pushFailures += 1;
        logger.error("notification.pending_retry_failed", {
          eventKey: event.key,
          error: item.lastError,
        });
      }
    }
    state.pending = retained;
  };

  const processNewEvents = async (events, options = {}) => {
    const cutoffMs = options.historicalCutoff
      ? Date.parse(options.historicalCutoff)
      : Number.NaN;
    for (const event of events) {
      if (!event || !event.key || isSeen(event) || isPending(event)) {
        continue;
      }
      if (isNotifiable(event) && Number.isFinite(cutoffMs)) {
        const reference = Date.parse(event.announcedAt || event.eventTime || "");
        if (Number.isFinite(reference) && reference < cutoffMs) {
          markSeen(event);
          summary.historicalIgnored += 1;
          logger.info("event.historical_ignored", {
            eventKey: event.key,
            source: event.sourceId,
            status: event.status,
            announcedAt: event.announcedAt,
            eventTime: event.eventTime,
            reason: "事件发生在监控基线建立之前；切换数据源或补查旧源时不补发历史通知",
          });
          continue;
        }
      }
      summary.newEvents += 1;
      if (!isNotifiable(event)) {
        logger.info("event.not_notifiable", {
          eventKey: event.key,
          source: event.sourceId,
          status: event.status,
          reason: "仅已确认/已宣布状态触发通知；该事件保留给后续状态升级",
        });
        continue;
      }
      summary.notifiableEvents += 1;
      if (dryRun) {
        summary.wouldNotify += 1;
        logger.info("notification.would_send", {
          eventKey: event.key,
          source: event.sourceId,
          status: event.status,
          type: event.type,
          sourceUrl: event.sourceUrl,
        });
        continue;
      }
      const result = await deliverOne(event);
      if (result.ok) {
        markSeen(event);
        state.notified[event.key] = nowIso;
        summary.notified += 1;
        logger.info("notification.delivered", {
          eventKey: event.key,
          source: event.sourceId,
          status: event.status,
          type: event.type,
          channels: result.results,
        });
      } else {
        queuePending(event, result);
        summary.pushFailures += 1;
        summary.queuedForRetry += 1;
        logger.error("notification.queued_for_retry", {
          eventKey: event.key,
          source: event.sourceId,
          error: describeDeliveryFailure(result),
        });
      }
    }
  };

  const finalize = async () => {
    summary.finishedAt = new Date().toISOString();
    state.updatedAt = nowIso;
    state.lastRun = {
      runId,
      mode: summary.mode,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
      sourceUsed: summary.sourceUsed,
      dryRun,
      baseline: summary.baseline,
      bootstrapEvents: summary.bootstrapEvents,
      newEvents: summary.newEvents,
      historicalIgnored: summary.historicalIgnored,
      notifiableEvents: summary.notifiableEvents,
      notified: summary.notified,
      pendingRetried: summary.pendingRetried,
      pendingDelivered: summary.pendingDelivered,
      pendingExpired: summary.pendingExpired,
      pendingDropped: summary.pendingDropped,
      pushFailures: summary.pushFailures,
      queuedForRetry: summary.queuedForRetry,
      wouldNotify: summary.wouldNotify,
      sourcesFailed: summary.sourcesFailed,
      error: summary.error,
    };
    if (!dryRun) {
      try {
        await store.write(state);
      } catch (error) {
        logger.error("state.write_failed", { runId, error: serializeError(error) });
        throw error;
      }
    }
    loggerForSummary();
    return summary;
  };

  if (simulate) {
    const event = buildSimulatedEvent(options.simulate || {}, { now: runStarted });
    summary.sourceUsed = "simulate";
    summary.sources.push({
      id: "simulate",
      label: "本地模拟（非真实数据源）",
      ok: true,
      eventCount: 1,
    });
    logger.info("simulation.event", {
      eventKey: event.key,
      status: event.status,
      type: event.type,
      audienceProvided: Boolean(event.audienceOriginal),
      sourceUrl: event.sourceUrl,
      dryRun,
    });
    if (isSeen(event) || isPending(event)) {
      summary.duplicate = true;
      logger.info("simulation.duplicate", {
        eventKey: event.key,
        reason: "该模拟事件已经通知过，未重复推送",
      });
      return finalize();
    }
    summary.newEvents = 1;
    if (!isNotifiable(event)) {
      logger.info("event.not_notifiable", {
        eventKey: event.key,
        status: event.status,
        reason: "模拟事件状态不是已确认/已宣布，不触发通知",
      });
      return finalize();
    }
    summary.notifiableEvents = 1;
    if (dryRun) {
      summary.wouldNotify = 1;
      logger.info("notification.would_send", {
        eventKey: event.key,
        source: event.sourceId,
        status: event.status,
        type: event.type,
      });
      return finalize();
    }
    const result = await deliverOne(event);
    if (result.ok) {
      markSeen(event);
      state.notified[event.key] = nowIso;
      summary.notified = 1;
      logger.info("notification.delivered", {
        eventKey: event.key,
        source: event.sourceId,
        simulated: true,
        channels: result.results,
      });
    } else {
      queuePending(event, result);
      summary.pushFailures = 1;
      summary.queuedForRetry = 1;
      logger.error("notification.queued_for_retry", {
        eventKey: event.key,
        source: event.sourceId,
        simulated: true,
        error: describeDeliveryFailure(result),
      });
    }
    return finalize();
  }

  let active = null;
  for (const sourceId of config.sourceOrder) {
    const source = getSource(sourceId);
    if (!source) {
      continue;
    }
    const attemptStarted = Date.now();
    logger.info("source.attempt", { source: source.id, label: source.label });
    try {
      const result = await source.fetchEvents({
        fetchImpl,
        timeoutMs: config.sourceTimeoutMs,
        logger,
      });
      if (!result || !Array.isArray(result.events)) {
        throw new Error("适配器返回值缺少 events 数组");
      }
      const events = dedupeEvents(result.events);
      const previous = state.sources[source.id] || {};
      state.sources[source.id] = {
        ...previous,
        label: source.label,
        pageUrl: source.pageUrl,
        lastAttemptAt: nowIso,
        lastSuccessAt: nowIso,
        consecutiveFailures: 0,
        lastError: null,
        eventCount: events.length,
        lastMeta: result.meta || null,
        snapshot: events.slice(0, MAX_SNAPSHOT_EVENTS).map(compactEventForSnapshot),
      };
      active = { source, events };
      summary.sourceUsed = source.id;
      summary.sources.push({
        id: source.id,
        label: source.label,
        ok: true,
        eventCount: events.length,
      });
      logger.info("source.fetched", {
        source: source.id,
        eventCount: events.length,
        durationMs: Date.now() - attemptStarted,
        meta: result.meta || null,
      });
      break;
    } catch (error) {
      const message = errorMessage(error);
      const previous = state.sources[sourceId] || {};
      const consecutiveFailures = (Number(previous.consecutiveFailures) || 0) + 1;
      state.sources[sourceId] = {
        ...previous,
        label: source.label,
        pageUrl: source.pageUrl,
        lastAttemptAt: nowIso,
        lastFailureAt: nowIso,
        consecutiveFailures,
        lastError: message,
      };
      summary.sourcesFailed += 1;
      summary.sources.push({
        id: sourceId,
        label: source.label,
        ok: false,
        error: message,
      });
      logger.warn("source.failed", {
        source: sourceId,
        error: serializeError(error),
        consecutiveFailures,
        durationMs: Date.now() - attemptStarted,
      });
      if (consecutiveFailures >= SOURCE_FAILURE_ALERT_THRESHOLD) {
        logger.error("source.persistent_failure", {
          source: sourceId,
          consecutiveFailures,
          error: message,
        });
      }
    }
  }

  const wasUninitialized = !state.initializedAt;
  let baseline = false;

  if (active) {
    if (wasUninitialized && !config.notifyExistingOnFirstRun) {
      baseline = true;
      for (const event of active.events) {
        markSeen(event);
      }
      state.initializedAt = nowIso;
      summary.baseline = true;
      summary.bootstrapEvents = active.events.length;
      logger.info("run.baseline", {
        source: active.source.id,
        eventsMarkedSeen: active.events.length,
        reason:
          "首次成功抓取只建立基线，不推送历史事件；设置 NOTIFY_EXISTING_ON_FIRST_RUN=true 可改为立即通知现有事件",
      });
    } else {
      if (wasUninitialized) {
        state.initializedAt = nowIso;
        logger.info("run.bootstrap_notify_existing", {
          source: active.source.id,
          reason: "NOTIFY_EXISTING_ON_FIRST_RUN=true",
        });
      }
    }
  } else {
    summary.error = `全部数据源抓取失败（尝试 ${config.sourceOrder.join(", ")}）`;
    logger.error("run.sources_failed", {
      sources: summary.sources,
    });
  }

  await retryPending();

  if (active && !baseline) {
    await processNewEvents(active.events, {
      historicalCutoff: wasUninitialized ? null : state.initializedAt,
    });
  }

  return finalize();
}
