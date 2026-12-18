export const STATE_VERSION = 1;

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function createEmptyState(nowIso) {
  return {
    version: STATE_VERSION,
    initializedAt: null,
    updatedAt: nowIso,
    seen: {},
    notified: {},
    pending: [],
    sources: {},
    lastRun: null,
  };
}

export function normalizeState(raw, nowIso) {
  if (!isObject(raw)) {
    return createEmptyState(nowIso);
  }
  const notified = isObject(raw.notified) ? { ...raw.notified } : {};
  return {
    version: STATE_VERSION,
    initializedAt: typeof raw.initializedAt === "string" ? raw.initializedAt : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
    seen: isObject(raw.seen) ? { ...raw.seen } : { ...notified },
    notified,
    pending: Array.isArray(raw.pending)
      ? raw.pending.filter((item) => isObject(item) && isObject(item.event) && item.event.key)
      : [],
    sources: isObject(raw.sources) ? raw.sources : {},
    lastRun: isObject(raw.lastRun) ? raw.lastRun : null,
  };
}

export function stateSummary(state) {
  const sources = {};
  for (const [id, source] of Object.entries(state.sources || {})) {
    sources[id] = {
      label: source.label || id,
      pageUrl: source.pageUrl || null,
      lastAttemptAt: source.lastAttemptAt || null,
      lastSuccessAt: source.lastSuccessAt || null,
      lastFailureAt: source.lastFailureAt || null,
      consecutiveFailures: source.consecutiveFailures || 0,
      lastError: source.lastError || null,
      eventCount: source.eventCount ?? null,
    };
  }
  return {
    version: state.version,
    initializedAt: state.initializedAt,
    updatedAt: state.updatedAt,
    seenCount: Object.keys(state.seen || {}).length,
    notifiedCount: Object.keys(state.notified || {}).length,
    pendingCount: Array.isArray(state.pending) ? state.pending.length : 0,
    pendingKeys: Array.isArray(state.pending)
      ? state.pending.map((item) => item.event?.key).filter(Boolean)
      : [],
    sources,
    lastRun: state.lastRun || null,
  };
}
