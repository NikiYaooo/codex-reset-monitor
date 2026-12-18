import { promises as fs } from "node:fs";

export function parseEnvContent(content) {
  const env = {};
  const lines = String(content || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const originalLine of lines) {
    let line = originalLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("export ")) {
      line = line.slice("export ".length).trim();
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    if (!key) {
      continue;
    }
    let value = line.slice(separator + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value
        .slice(1, -1)
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "\r")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\");
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

export async function readEnvFile(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

export async function readEnv(filePath) {
  return parseEnvContent(await readEnvFile(filePath));
}

function validateEnvValue(key, value) {
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) {
    throw new Error(`环境变量 ${key} 的值不能包含换行`);
  }
  return text;
}

export function upsertEnvValues(content, updates) {
  const lines = String(content || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const pending = new Map();
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined) {
      continue;
    }
    pending.set(key, validateEnvValue(key, value));
  }

  const seen = new Set();
  const output = [];
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (!match || !pending.has(match[1])) {
      output.push(line);
      continue;
    }
    const key = match[1];
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(`${key}=${pending.get(key)}`);
  }
  for (const [key, value] of pending) {
    if (!seen.has(key)) {
      output.push(`${key}=${value}`);
    }
  }
  while (output.length > 0 && output[output.length - 1] === "" && seen.size === 0) {
    output.pop();
  }
  let result = output.join("\n");
  if (!result.endsWith("\n")) {
    result += "\n";
  }
  return result;
}

export async function writeEnvValues(filePath, updates) {
  const current = await readEnvFile(filePath);
  const next = upsertEnvValues(current, updates);
  await fs.writeFile(filePath, next, "utf8");
  return next;
}
