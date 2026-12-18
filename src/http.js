export class HttpError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "HttpError";
    this.code = options.code || "HTTP";
    this.status = options.status;
    this.details = options.details;
    this.retryAfter = options.retryAfter;
  }
}

function compact(text, max = 300) {
  if (typeof text !== "string") {
    return undefined;
  }
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function parseRetryAfter(response) {
  const raw = response.headers?.get?.("retry-after");
  if (!raw) {
    return undefined;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) {
    return seconds;
  }
  const date = Date.parse(raw);
  if (Number.isFinite(date)) {
    return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }
  return undefined;
}

async function requestText(fetchImpl, url, options = {}) {
  const {
    timeoutMs = 12000,
    method = "GET",
    headers = {},
    body,
    timeoutMessage = "请求超时",
  } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    let text;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body,
        signal: controller.signal,
        redirect: "follow",
      });
      text = await response.text();
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError") {
        throw new HttpError(`${timeoutMessage}（${timeoutMs}ms）`, { code: "TIMEOUT" });
      }
      throw new HttpError(`网络请求失败：${error?.message || String(error)}`, {
        code: "NETWORK",
      });
    }

    if (!response.ok) {
      throw new HttpError(`HTTP ${response.status} ${response.statusText || ""}`.trim(), {
        code: "HTTP_STATUS",
        status: response.status,
        details: compact(text),
        retryAfter: parseRetryAfter(response),
      });
    }
    return { response, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function getText(fetchImpl, url, options = {}) {
  const headers = {
    accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    ...options.headers,
  };
  const { response, text } = await requestText(fetchImpl, url, { ...options, headers });
  return { response, text };
}

export async function getJson(fetchImpl, url, options = {}) {
  const headers = {
    accept: "application/json",
    ...options.headers,
  };
  const { response, text } = await requestText(fetchImpl, url, { ...options, headers });
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError("响应不是有效的 JSON", {
      code: "INVALID_JSON",
      status: response.status,
      details: compact(text, 200),
    });
  }
}

export async function postJson(fetchImpl, url, payload, options = {}) {
  const headers = {
    accept: "application/json",
    "content-type": "application/json",
    ...options.headers,
  };
  const { response, text } = await requestText(fetchImpl, url, {
    ...options,
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    timeoutMessage: "推送请求超时",
  });
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError("推送接口返回了非 JSON 响应", {
      code: "INVALID_JSON",
      status: response.status,
      details: compact(text, 200),
    });
  }
  return data;
}
