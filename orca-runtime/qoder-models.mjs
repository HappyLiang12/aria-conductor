import { execFile } from 'node:child_process';
import fs from 'node:fs';

const MAX_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BUFFER_BYTES = 256 * 1024;
const MAX_MAX_BUFFER_BYTES = 1024 * 1024;
const ANSI_RE = /(?:\u001b\][^\u0007]*(?:\u0007|\u001b\\))|(?:\u001b\[[0-?]*[ -/]*[@-~])/g;
const BOX_OR_BLOCK_RE = /[╭╮╰╯│─█▀▄]/u;
const SEPARATOR_RE = /^[=\-*#_~•·]+$/u;
const HEADER_RE = /^(?:available\s+)?models?(?:\s+list)?\s*:?$/i;
const BANNER_RE = /^(?:qoder(?:\s+cli)?(?:\s+v?\d[\w.-]*)?\s*$|tips\b|usage\b|help\b|commands\b|signed\s+in\b|not\s+login\s+please\s+auth\b|sign\s+in\b|authenticate\b|loading\b|fetching\b)/iu;
const PAT_LINE_RE = /^\s*(?:export\s+)?QODER_PERSONAL_ACCESS_TOKEN=(.*)$/;

export function parseQoderModels(output) {
  if (typeof output !== 'string' || output.length === 0) return [];
  const models = [];
  const seen = new Set();
  for (const rawLine of output.replace(ANSI_RE, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (BOX_OR_BLOCK_RE.test(line) || SEPARATOR_RE.test(line)) continue;
    if (HEADER_RE.test(line) || BANNER_RE.test(line)) continue;
    if (line.includes('[REDACTED]')) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    models.push({ id: line, label: line });
  }
  return models;
}

function firstNonEmptyString(values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

function settingsModelRecords(parsedOrRaw) {
  let parsed = parsedOrRaw;
  if (typeof parsedOrRaw === 'string') {
    if (!parsedOrRaw.trim()) return [];
    try {
      parsed = JSON.parse(parsedOrRaw);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const providers = parsed.providers;
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return [];
  const records = [];
  for (const provider of Object.values(providers)) {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) continue;
    if (Array.isArray(provider.models)) {
      for (const item of provider.models) {
        if (typeof item === 'string') {
          const id = item.trim();
          if (!id || id.includes('[REDACTED]')) continue;
          records.push({ id, label: id });
          continue;
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const id = firstNonEmptyString([item.model, item.id]);
        if (!id || id.includes('[REDACTED]')) continue;
        const label = firstNonEmptyString([item.displayName, item.label]) || id;
        if (label.includes('[REDACTED]')) continue;
        records.push({ id, label });
      }
    }
    if (typeof provider.model === 'string') {
      const id = provider.model.trim();
      if (id && !id.includes('[REDACTED]')) records.push({ id, label: id });
    }
  }
  return records;
}

export function parseQoderSettingsModels(rawOrObject) {
  const models = [];
  const seen = new Set();
  for (const record of settingsModelRecords(rawOrObject)) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    models.push({ id: record.id, label: record.label });
  }
  return models;
}

export function resolveQoderSettingsModelId(parsedOrRaw, requestedModel) {
  const requested = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  if (!requested) return null;
  const records = settingsModelRecords(parsedOrRaw);
  for (const record of records) {
    if (record.id === requested) return record.id;
  }
  for (const record of records) {
    if (record.label === requested) return record.id;
  }
  const lower = requested.toLowerCase();
  for (const record of records) {
    if (record.id.toLowerCase() === lower) return record.id;
  }
  for (const record of records) {
    if (record.label.toLowerCase() === lower) return record.id;
  }
  return requested;
}

function readSettingsModels(settingsPath) {
  if (typeof settingsPath !== 'string' || !settingsPath.trim()) return [];
  try {
    return parseQoderSettingsModels(fs.readFileSync(settingsPath, 'utf8'));
  } catch {
    return [];
  }
}

function mergeQoderModels(cliModels, settingsModels) {
  const merged = [];
  const seen = new Set();
  for (const model of [...cliModels, ...settingsModels]) {
    if (!model || typeof model.id !== 'string' || !model.id) continue;
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    merged.push(model);
  }
  return merged;
}

export function parseQoderPatEnvFile(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    const match = PAT_LINE_RE.exec(rawLine);
    if (!match) continue;
    const raw = match[1].trim();
    if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
      const value = raw.slice(1, -1).split("'\\''").join("'");
      return value || null;
    }
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      const value = raw.slice(1, -1).replace(/\\(["\\])/g, '$1');
      return value || null;
    }
    return /^[A-Za-z0-9._~+/=-]+$/.test(raw) ? raw : null;
  }
  return null;
}

export function discoverQoderModels(options = {}) {
  const {
    exec = execFile,
    bin = 'qodercli',
    env = {},
    timeoutMs = MAX_TIMEOUT_MS,
    maxBuffer = DEFAULT_MAX_BUFFER_BYTES,
    token = null,
    settingsPath = null,
  } = options;
  const settingsModels = readSettingsModels(settingsPath);
  const numericTimeout = Number(timeoutMs);
  const boundedTimeout = Number.isFinite(numericTimeout) && numericTimeout > 0
    ? Math.min(MAX_TIMEOUT_MS, Math.max(100, Math.floor(numericTimeout)))
    : MAX_TIMEOUT_MS;
  const numericMaxBuffer = Number(maxBuffer);
  const boundedMaxBuffer = Number.isFinite(numericMaxBuffer) && numericMaxBuffer > 0
    ? Math.min(MAX_MAX_BUFFER_BYTES, Math.floor(numericMaxBuffer))
    : DEFAULT_MAX_BUFFER_BYTES;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (models) => {
      if (settled) return;
      settled = true;
      resolve(models);
    };
    try {
      exec(bin, ['--list-models'], {
        env,
        timeout: boundedTimeout,
        maxBuffer: boundedMaxBuffer,
        windowsHide: true,
      }, (error, stdout) => {
        if (error) {
          finish(settingsModels);
          return;
        }
        let output = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout || '');
        if (typeof token === 'string' && token.length > 0) {
          output = output.split(token).join('[REDACTED]');
        }
        finish(mergeQoderModels(parseQoderModels(output), settingsModels));
      });
    } catch {
      finish(settingsModels);
    }
  });
}
