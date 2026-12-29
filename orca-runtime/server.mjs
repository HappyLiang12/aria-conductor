import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { detectOpenCodeTurnComplete, detectQoderInferenceFailure, detectQoderResponseStarted, detectQoderTrustPrompt, detectQoderTurnComplete, detectTerminalAuthFailure, extractQoderAssistantOutput, sanitizeQoderAssistantMessage } from './native-detection.mjs';
import { discoverQoderModels, parseQoderPatEnvFile, resolveQoderSettingsModelId } from './qoder-models.mjs';

const PORT = Number(process.env.ORCA_RUNTIME_PORT || 19478);
const ORCAD_PORT = Number(process.env.ORCAD_PORT || 19477);
const WORKSPACES_ROOT = path.resolve(process.env.ORCA_WORKSPACES_ROOT || '/orca-workspaces');
const RUNS_ROOT = path.join(WORKSPACES_ROOT, 'runs');
const BRIDGE_TOKEN = process.env.ORCA_BRIDGE_TOKEN || '';
const ALLOW_INSECURE_LOCAL = process.env.ORCA_ALLOW_INSECURE_LOCAL === 'true';
const MAX_SESSIONS = parsePositiveMillis(process.env.ORCA_MAX_SESSIONS, 200);
const MISSING_ENTRY_POLLS = 5;
const OPENCODE_BIN = process.env.OPENCODE_BIN || 'opencode';
const QODERCLI_BIN = process.env.QODERCLI_BIN || 'qodercli';
const ORCA_IDE_BIN = process.env.ORCA_IDE_BIN || 'orca-ide';
const ORCA_PAIRING_ADDRESS = process.env.ORCA_PAIRING_ADDRESS || '';
const CAPABILITIES_TTL_MS = parsePositiveMillis(process.env.ORCA_CAPABILITIES_TTL_MS, 60000);
const NATIVE_POLL_MS = parsePositiveMillis(process.env.ORCA_NATIVE_POLL_MS, 750);
const RUN_ENV_FILE = '.aria-run-env.json';
const RUN_ENV_ALLOWED_KEYS = [
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GIT_ASKPASS',
  'GIT_TERMINAL_PROMPT',
  'ARIA_API_URL',
  'ARIA_WORKFLOW_RUN_ID',
  'ARIA_NODE_RUN_ID',
];
const HOME_DIR = process.env.HOME || os.homedir();
const RUNTIME_CONFIG_PATH = process.env.ORCA_RUNTIME_CONFIG
  || path.join(HOME_DIR, '.config', 'orca', 'orca-runtime.json');
const QODER_PAT_ENV_FILE = process.env.ORCA_QODER_PAT_ENV_FILE
  || path.join(HOME_DIR, '.qoder', '.pat_env');
const QODER_SETTINGS_FILE = process.env.ORCA_QODER_SETTINGS_FILE
  || path.join(HOME_DIR, '.qoder', 'settings.json');
const QODER_LIST_MODELS_TIMEOUT_MS = parsePositiveMillis(process.env.ORCA_QODER_LIST_MODELS_TIMEOUT_MS, 8000);
const ASKPASS_PATH = path.join(os.tmpdir(), 'aria-orca-git-askpass.sh');
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_ATTACHMENT_COUNT = 20;
const TEXT_ATTACHMENT_MIME_TYPES = new Set(['application/json', 'application/x-yaml', 'application/yaml']);
const TEXT_ATTACHMENT_EXTENSIONS = new Set(['.txt', '.md', '.json', '.yaml', '.yml', '.csv', '.log']);
const TURN_TIMEOUT_MS = parsePositiveMillis(process.env.ORCA_TURN_TIMEOUT_MS, 300000);

function parsePositiveMillis(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function deriveApiUrl(mcpUrl, apiUrl) {
  if (typeof apiUrl === 'string' && apiUrl.trim() !== '') {
    return stripTrailingSlashes(apiUrl.trim());
  }
  if (typeof mcpUrl === 'string' && mcpUrl.trim() !== '') {
    try {
      const parsed = new URL(mcpUrl.trim());
      if (parsed.protocol && parsed.host) return parsed.origin;
    } catch {
      // an unparseable mcpUrl yields no API URL; never guess a host
    }
  }
  return null;
}

function stripTrailingSlashes(value) {
  let result = value;
  while (result.endsWith('/')) result = result.slice(0, -1);
  return result;
}

const isMainModule = (() => {
  try {
    return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
const ORCA_DATA_ROOT = process.env.ORCA_USER_DATA_PATH || path.dirname(RUNTIME_CONFIG_PATH);

if (isMainModule) {
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
  fs.mkdirSync(RUNS_ROOT, { recursive: true });
  fs.mkdirSync(path.join(WORKSPACES_ROOT, 'aria-main'), { recursive: true });
  fs.mkdirSync(path.dirname(RUNTIME_CONFIG_PATH), { recursive: true });
}

const OPENCODE_VERSION = isMainModule ? detectOpencodeVersion() : null;
const PLAYWRIGHT_AVAILABLE = isMainModule ? detectPlaywright() : false;
let orcadChild = null;
let orcadReachable = false;
let orcadRestartTimer = null;
let shuttingDown = false;

const sessions = new Map();
let modelsCache = { data: null, at: 0 };

function detectOpencodeVersion() {
  try {
    const out = execFileSync(OPENCODE_BIN, ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function detectPlaywright() {
  try {
    const require = createRequire(import.meta.url);
    require.resolve('playwright');
    return true;
  } catch {
    // fall through to browser directory check
  }
  const candidates = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/ms-playwright'].filter(Boolean);
  for (const dir of candidates) {
    try {
      if (fs.readdirSync(dir).some((name) => name.startsWith('chromium'))) return true;
    } catch {
      // ignore missing directory
    }
  }
  return false;
}

function baseEnv() {
  const env = {
    PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: HOME_DIR,
    LANG: process.env.LANG || 'C.UTF-8',
    TZ: process.env.TZ || 'UTC',
  };
  for (const name of ['PLAYWRIGHT_BROWSERS_PATH', 'NODE_PATH', 'TMPDIR', 'SSL_CERT_FILE', 'ORCA_USER_DATA_PATH', 'QODER_PERSONAL_ACCESS_TOKEN']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function writeQoderPatEnv(token) {
  if (typeof token !== 'string' || token.length === 0) return false;
  try {
    const target = path.resolve(QODER_PAT_ENV_FILE);
    if (target === WORKSPACES_ROOT || target.startsWith(WORKSPACES_ROOT + path.sep)) {
      console.warn('[qoder] refusing to write the PAT env file inside a workspace');
      return false;
    }
    const content = `export QODER_PERSONAL_ACCESS_TOKEN=${shellSingleQuote(token)}\n`;
    try {
      if (fs.readFileSync(target, 'utf8') === content) {
        try { fs.chmodSync(target, 0o600); } catch { /* best-effort permission tightening */ }
        return true;
      }
    } catch {
      // missing or unreadable: fall through to the atomic write
    }
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, `.pat_env.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(temp, content, { mode: 0o600 });
      try { fs.chmodSync(temp, 0o600); } catch { /* best-effort permission tightening */ }
      fs.renameSync(temp, target);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* already gone */ }
      throw error;
    }
    return true;
  } catch (error) {
    console.warn(`[qoder] could not write PAT env file: ${error && error.code ? error.code : 'error'}`);
    return false;
  }
}

function deleteQoderPatEnv() {
  try {
    const target = path.resolve(QODER_PAT_ENV_FILE);
    if (target === WORKSPACES_ROOT || target.startsWith(WORKSPACES_ROOT + path.sep)) {
      console.warn('[qoder] refusing to delete the PAT env file inside a workspace');
      return false;
    }
    fs.rmSync(target, { force: true });
    return true;
  } catch (error) {
    console.warn(`[qoder] could not delete PAT env file: ${error && error.code ? error.code : 'error'}`);
    return false;
  }
}

function readQoderPatToken() {
  try {
    const target = path.resolve(QODER_PAT_ENV_FILE);
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size > 8192) return null;
    return parseQoderPatEnvFile(fs.readFileSync(target, 'utf8'));
  } catch {
    return null;
  }
}

let qoderSettingsLock = Promise.resolve();

function withQoderSettingsLock(fn) {
  const next = qoderSettingsLock.then(fn, fn);
  qoderSettingsLock = next.catch(() => {});
  return next;
}

export function updateQoderSettingsModel(settingsPath, requestedModel) {
  if (typeof requestedModel !== 'string' || requestedModel.trim() === '') {
    return { updated: false, reason: 'empty' };
  }
  if (typeof settingsPath !== 'string' || settingsPath.trim() === '') {
    return { updated: false, reason: 'invalid_path' };
  }
  const target = path.resolve(settingsPath);
  let raw = null;
  try {
    raw = fs.readFileSync(target, 'utf8');
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      return { updated: false, reason: 'invalid_json' };
    }
  }
  let settings = {};
  if (raw !== null) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { updated: false, reason: 'invalid_json' };
    }
    const obj = asObject(parsed);
    if (!obj) return { updated: false, reason: 'invalid_json' };
    settings = obj;
  }
  const resolvedId = resolveQoderSettingsModelId(settings, requestedModel);
  if (!resolvedId) return { updated: false, reason: 'empty' };
  const existingModel = asObject(settings.model) || {};
  settings.model = { ...existingModel, name: resolvedId };
  try {
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, `.settings.json.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      fs.writeFileSync(temp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
      try { fs.chmodSync(temp, 0o600); } catch { /* best-effort permission tightening */ }
      fs.renameSync(temp, target);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* already gone */ }
      throw error;
    }
  } catch (error) {
    console.warn(`[qoder] could not update settings file: ${error && error.code ? error.code : 'error'}`);
    return { updated: false, reason: 'write_failed' };
  }
  return { updated: true, modelId: resolvedId };
}

async function discoverQoderModelsFallback() {
  const env = baseEnv();
  const configured = typeof process.env.QODER_PERSONAL_ACCESS_TOKEN === 'string'
    && process.env.QODER_PERSONAL_ACCESS_TOKEN.trim() !== ''
    ? process.env.QODER_PERSONAL_ACCESS_TOKEN.trim()
    : null;
  const token = configured || readQoderPatToken();
  if (token) env.QODER_PERSONAL_ACCESS_TOKEN = token;
  return discoverQoderModels({
    bin: QODERCLI_BIN,
    env,
    timeoutMs: QODER_LIST_MODELS_TIMEOUT_MS,
    maxBuffer: 256 * 1024,
    token,
    settingsPath: QODER_SETTINGS_FILE,
  });
}

function writeAskpassScript() {
  const script = [
    '#!/bin/sh',
    'case "$1" in',
    '  *Username*) echo "x-access-token" ;;',
    '  *) echo "${GITHUB_TOKEN:-${GH_TOKEN:-}}" ;;',
    'esac',
    '',
  ].join('\n');
  fs.writeFileSync(ASKPASS_PATH, script, { mode: 0o700 });
}
if (isMainModule) {
  writeAskpassScript();
  if (process.env.QODER_PERSONAL_ACCESS_TOKEN) {
    writeQoderPatEnv(process.env.QODER_PERSONAL_ACCESS_TOKEN);
  }
}

function redactSecrets(text, secrets) {
  if (!text) return text;
  let redacted = String(text);
  for (const secret of secrets || []) {
    if (secret && secret.length >= 4) {
      redacted = redacted.split(secret).join('[REDACTED]');
    }
  }
  redacted = redacted.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  redacted = redacted.replace(/\bgh[pousr]_[A-Za-z0-9]{10,}\b/g, '[REDACTED]');
  redacted = redacted.replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[REDACTED]');
  redacted = redacted.replace(
    /("(?:api[_-]?key|token|secret|password|authorization)"\s*:\s*)"[^"]*"/gi,
    '$1"[REDACTED]"',
  );
  redacted = redacted.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@');
  redacted = redacted.replace(
    /\b(secret|token|password|passwd|api[_-]?key|authorization)(\s*[=:]\s*)(\S+)/gi,
    (match, key, separator) => `${key}${separator}[REDACTED]`,
  );
  redacted = redacted.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]');
  redacted = redacted.replace(/\bBasic\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Basic [REDACTED]');
  return redacted;
}

export function defaultIsPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error && error.code === 'ESRCH');
  }
}

function parseOrcadLock(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const hostname = typeof parsed.hostname === 'string' && parsed.hostname.trim()
      ? parsed.hostname.trim()
      : (typeof parsed.host === 'string' && parsed.host.trim() ? parsed.host.trim() : null);
    const pidNumber = Number(parsed.pid);
    const pid = Number.isInteger(pidNumber) && pidNumber > 0 ? pidNumber : null;
    if (!hostname && pid === null) return null;
    return { hostname, pid };
  }
  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    if (Number.isInteger(pid) && pid > 0) return { hostname: null, pid };
    return null;
  }
  const pidMatch = trimmed.match(/\bpid["']?\s*[:=]\s*(\d+)\b/i);
  if (pidMatch) {
    const pid = Number(pidMatch[1]);
    if (Number.isInteger(pid) && pid > 0) {
      const hostMatch = trimmed.match(/\bhost(?:name)?["']?\s*[:=]\s*["']?([^\s"',}]+)/i);
      const hostname = hostMatch && hostMatch[1].trim() ? hostMatch[1].trim() : null;
      return { hostname, pid };
    }
  }
  return null;
}

function removeStaleRuntimeJson(dataRoot, stalePid, isPidAliveFn) {
  const runtimePath = path.join(dataRoot, 'runtime.json');
  if (!fs.existsSync(runtimePath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
    const rtPid = Number(parsed.pid);
    if (Number.isInteger(rtPid) && rtPid > 0 && (rtPid === stalePid || !isPidAliveFn(rtPid))) {
      fs.rmSync(runtimePath, { force: true });
      return true;
    }
  } catch {
    // unreadable or malformed runtime.json is left untouched
  }
  return false;
}

export function reclaimStaleOrcadLock(
  dataRoot,
  currentHostname = os.hostname(),
  isPidAliveFn = defaultIsPidAlive,
) {
  if (!dataRoot) return { reclaimed: false, reason: 'missing' };
  const lockPath = path.join(dataRoot, 'orcad.lock');
  if (!fs.existsSync(lockPath)) return { reclaimed: false, reason: 'missing' };
  let raw;
  try {
    raw = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { reclaimed: false, reason: 'missing' };
    try { fs.rmSync(lockPath, { force: true }); } catch { /* best effort */ }
    return { reclaimed: true, reason: 'malformed', removedLock: true, removedRuntimeJson: false };
  }
  const parsed = parseOrcadLock(raw);
  if (!parsed) {
    try { fs.rmSync(lockPath, { force: true }); } catch { /* best effort */ }
    const removedRuntimeJson = removeStaleRuntimeJson(dataRoot, null, isPidAliveFn);
    return { reclaimed: true, reason: 'malformed', removedLock: true, removedRuntimeJson };
  }
  const foreignHost = Boolean(parsed.hostname) && parsed.hostname !== currentHostname;
  const deadPid = Number.isInteger(parsed.pid) && parsed.pid > 0 && !isPidAliveFn(parsed.pid);
  if (!foreignHost && !deadPid) {
    return { reclaimed: false, reason: 'live', hostname: parsed.hostname, pid: parsed.pid };
  }
  try { fs.rmSync(lockPath, { force: true }); } catch { /* best effort */ }
  const removedRuntimeJson = removeStaleRuntimeJson(dataRoot, parsed.pid, isPidAliveFn);
  return {
    reclaimed: true,
    reason: foreignHost ? 'foreign-hostname' : 'dead-pid',
    hostname: parsed.hostname,
    pid: parsed.pid,
    removedLock: true,
    removedRuntimeJson,
  };
}

function refreshOrcadReachable() {
  try {
    if (!fs.existsSync(RUNTIME_CONFIG_PATH)) {
      orcadReachable = false;
      return;
    }
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_CONFIG_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      orcadReachable = false;
      return;
    }
    const pid = Number(parsed.pid);
    if (Number.isFinite(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
      } catch {
        orcadReachable = false;
        return;
      }
    }
    orcadReachable = parsed.reachable === undefined ? true : Boolean(parsed.reachable);
  } catch {
    orcadReachable = false;
  }
}

function startOrcadSupervisor() {
  if (shuttingDown || orcadChild) return;
  let child;
  try {
    reclaimStaleOrcadLock(ORCA_DATA_ROOT);
    child = spawn(ORCA_IDE_BIN, ['serve', '--port', String(ORCAD_PORT), '--json'], {
      cwd: HOME_DIR,
      env: baseEnv(),
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (error) {
    scheduleOrcadRestart();
    return;
  }
  orcadChild = child;
  let sawLockError = false;
  child.on('error', () => {
    if (orcadChild === child) orcadChild = null;
    scheduleOrcadRestart();
  });
  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      if (text.includes('orcad_instance_lock_holder_unverifiable') || text.includes('OrcadInstanceLockError')) {
        sawLockError = true;
      }
      // stderr may carry diagnostics; never log it verbatim or as a stream.
    });
  }
  child.on('exit', () => {
    if (orcadChild === child) orcadChild = null;
    if (sawLockError) reclaimStaleOrcadLock(ORCA_DATA_ROOT);
    scheduleOrcadRestart();
  });
}

function scheduleOrcadRestart() {
  if (shuttingDown || orcadRestartTimer) return;
  orcadRestartTimer = setTimeout(() => {
    orcadRestartTimer = null;
    startOrcadSupervisor();
  }, 2000);
  orcadRestartTimer.unref?.();
}

if (isMainModule) {
  refreshOrcadReachable();
  startOrcadSupervisor();
  setInterval(refreshOrcadReachable, 2000).unref?.();
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function authorized(req, url) {
  if (url.pathname === '/health') return true;
  if (!BRIDGE_TOKEN) return ALLOW_INSECURE_LOCAL;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  return safeEqual(header.slice('Bearer '.length).trim(), BRIDGE_TOKEN);
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('request body must be a JSON object'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('request body is not valid JSON'), { statusCode: 400 }));
      }
    });
  });
}

function readBodyText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function readQoderCredentialToken(req) {
  const raw = await readBodyText(req);
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('text/plain')) {
    return trimmed;
  }
  if (!contentType.includes('application/json') && !trimmed.startsWith('{')) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed === 'string') return parsed.trim();
    const obj = asObject(parsed);
    if (obj) {
      return typeof obj.token === 'string' ? obj.token.trim() : '';
    }
    return '';
  } catch {
    return '';
  }
}

async function handlePutQoderCredential(req, res) {
  const token = await readQoderCredentialToken(req);
  if (!token) {
    sendJson(res, 400, { error: 'token is required' });
    return;
  }
  if (!writeQoderPatEnv(token)) {
    sendJson(res, 500, { ok: false, synced: false, error: 'could not persist Qoder credential' });
    return;
  }
  modelsCache = { data: null, at: 0 };
  let models = [];
  try {
    models = await discoverQoderModelsFallback();
  } catch {
    models = [];
  }
  const list = Array.isArray(models) ? models : [];
  sendJson(res, 200, { ok: true, synced: true, modelCount: list.length, models: list });
}

function handleDeleteQoderCredential(req, res) {
  deleteQoderPatEnv();
  modelsCache = { data: null, at: 0 };
  sendJson(res, 200, { ok: true, deleted: true });
}

function validateId(value, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw Object.assign(new Error(`${field} is required`), { statusCode: 400 });
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) || value.includes('..')) {
    throw Object.assign(new Error(`${field} contains disallowed characters`), { statusCode: 400 });
  }
  return value;
}

function workspaceFor(runId, persistentFolder) {
  if (typeof persistentFolder === 'string' && persistentFolder.trim() !== '') {
    const folder = validateId(persistentFolder.trim(), 'persistentFolder');
    if (folder === 'runs') {
      throw Object.assign(new Error('persistentFolder must not be the runs directory'), { statusCode: 400 });
    }
    const workspace = path.resolve(WORKSPACES_ROOT, folder);
    if (!workspace.startsWith(WORKSPACES_ROOT + path.sep)) {
      throw Object.assign(new Error('persistentFolder escapes the workspace root'), { statusCode: 400 });
    }
    fs.mkdirSync(workspace, { recursive: true });
    return { workspace, persistent: true };
  }
  const id = validateId(String(runId), 'runId');
  const workspace = path.resolve(RUNS_ROOT, id);
  if (!workspace.startsWith(RUNS_ROOT + path.sep)) {
    throw Object.assign(new Error('runId escapes the runs root'), { statusCode: 400 });
  }
  fs.mkdirSync(workspace, { recursive: true });
  return { workspace, persistent: false };
}

function runExecutable(bin, args, options) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(new Error(error.message || `${bin} failed`), {
          stderr: typeof stderr === 'string' ? stderr : String(stderr || ''),
          code: typeof error.code === 'number' ? error.code : null,
        }));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function validateBaseBranch(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw Object.assign(new Error('baseBranch must be a string'), { statusCode: 400 });
  }
  if (value === '') return null;
  if (value.startsWith('-') || value.includes('..') || /[\x00-\x1f\x7f\s]/.test(value)) {
    throw Object.assign(new Error('baseBranch contains disallowed characters'), { statusCode: 400 });
  }
  return value;
}

function validateOrcaSessionId(value) {
  if (typeof value !== 'string') return null;
  if (value === '' || value.trim() === '') return null;
  if (value.startsWith('-') || /[\x00-\x1f\x7f\s]/.test(value)) return null;
  return value;
}

function isSymlinkPath(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function assertNotSymlink(target, label) {
  if (isSymlinkPath(target)) {
    throw Object.assign(new Error(`refusing to write ${label} through a symlink`), { statusCode: 500 });
  }
}

function entryUpdatedAtMs(obj) {
  if (!obj || typeof obj !== 'object') return -Infinity;
  const value = obj.updatedAt;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  }
  return -Infinity;
}

function validateRepoUrl(repoUrl) {
  if (typeof repoUrl !== 'string' || repoUrl.trim() === '') {
    throw Object.assign(new Error('repoUrl must be a non-empty string'), { statusCode: 400 });
  }
  const trimmed = repoUrl.trim();
  if (trimmed.startsWith('-') || /[\x00-\x1f\x7f]/.test(repoUrl)) {
    throw Object.assign(new Error('repoUrl contains disallowed characters'), { statusCode: 400 });
  }
  if (!/^(?:https?:\/\/|git@)/i.test(trimmed)) {
    throw Object.assign(new Error('repoUrl must use http://, https://, or git@'), { statusCode: 400 });
  }
  return trimmed;
}

async function ensureRepository(workspace, repoUrl, baseBranch, agentEnv, secrets) {
  if (repoUrl === undefined || repoUrl === null) return;
  const validatedUrl = validateRepoUrl(repoUrl);
  if (fs.existsSync(path.join(workspace, '.git'))) return;
  const args = ['clone', '--depth', '1'];
  if (typeof baseBranch === 'string' && baseBranch.trim() !== '') {
    args.push('--branch', baseBranch.trim());
  }
  args.push('--', validatedUrl, workspace);
  try {
    await runExecutable('git', args, {
      cwd: WORKSPACES_ROOT,
      env: agentEnv,
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
    });
  } catch (error) {
    const detail = redactSecrets((error.stderr || error.message || 'git clone failed').trim(), secrets);
    throw Object.assign(new Error(`repository checkout failed: ${detail.slice(0, 800)}`), { statusCode: 502 });
  }
}

function registerFolder(workspace, agentEnv) {
  if (!orcadReachable) return Promise.resolve();
  return new Promise((resolve) => {
    execFile(ORCA_IDE_BIN, ['repo', 'add', '--path', workspace, '--kind', 'folder', '--json'], {
      cwd: workspace,
      env: agentEnv,
      timeout: 10000,
      maxBuffer: 1024 * 1024,
    }, () => {
      // orcad registration is best-effort; a failure must not block the turn.
      resolve();
    });
  });
}

function defaultCliSecrets() {
  const secrets = [];
  const envPat = typeof process.env.QODER_PERSONAL_ACCESS_TOKEN === 'string'
    && process.env.QODER_PERSONAL_ACCESS_TOKEN.trim() !== ''
    ? process.env.QODER_PERSONAL_ACCESS_TOKEN.trim()
    : null;
  if (envPat) secrets.push(envPat);
  const filePat = readQoderPatToken();
  if (typeof filePat === 'string' && filePat.trim() !== '') secrets.push(filePat.trim());
  return secrets;
}

function runOrcaIde(args, options = {}) {
  const secrets = options.secrets || defaultCliSecrets();
  return new Promise((resolve) => {
    execFile(ORCA_IDE_BIN, args, {
      cwd: options.cwd || HOME_DIR,
      env: options.env || baseEnv(),
      timeout: options.timeout || 15000,
      maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      const raw = String(stdout || '').trim();
      const stderrText = String(stderr || '').trim();
      const parsed = parseJsonSafe(raw);
      if (error) {
        const jsonError = extractCliJsonError(parsed);
        resolve({
          ok: false,
          data: null,
          raw,
          error: cliFailureMessage(error, jsonError, stderrText, secrets),
          errorCode: jsonError ? jsonError.code : null,
          stderr: redactSecrets(stderrText, secrets),
        });
        return;
      }
      if (!raw) {
        resolve({ ok: true, data: null, raw: '', error: null, errorCode: null, stderr: '' });
        return;
      }
      if (parsed === null) {
        resolve({
          ok: false,
          data: null,
          raw,
          error: 'orca-ide returned invalid JSON',
          errorCode: null,
          stderr: redactSecrets(stderrText, secrets),
        });
        return;
      }
      const jsonError = extractCliJsonError(parsed);
      if (jsonError && asObject(parsed) && asObject(parsed).ok === false) {
        resolve({
          ok: false,
          data: parsed,
          raw,
          error: cliFailureMessage({ code: 1 }, jsonError, stderrText, secrets),
          errorCode: jsonError.code,
          stderr: redactSecrets(stderrText, secrets),
        });
        return;
      }
      resolve({ ok: true, data: parsed, raw, error: null, errorCode: null, stderr: '' });
    });
  });
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractCliJsonError(parsed) {
  const obj = asObject(parsed);
  if (!obj) return null;
  const rawError = obj.error;
  if (typeof rawError === 'string' && rawError.trim()) {
    return { code: null, message: rawError.trim() };
  }
  const errObj = asObject(rawError);
  if (errObj) {
    const code = firstString([errObj.code, errObj.type]) || null;
    const message = firstString([errObj.message, errObj.detail]) || null;
    if (code || message) return { code, message };
  }
  if (obj.ok === false) {
    const message = firstString([obj.message, obj.detail]);
    if (message) return { code: null, message };
  }
  return null;
}

function cliFailureMessage(error, jsonError, stderrText, secrets) {
  if (!error) return 'orca-ide unavailable';
  if (error.killed) return 'orca-ide timed out';
  if (jsonError) {
    const parts = [];
    if (jsonError.code) parts.push(jsonError.code);
    if (jsonError.message) parts.push(jsonError.message);
    if (parts.length > 0) {
      return redactSecrets(parts.join(': '), secrets).slice(0, 2000);
    }
  }
  const base = typeof error.code === 'number'
    ? `orca-ide exited with code ${error.code}`
    : (typeof error.code === 'string' ? `orca-ide failed (${error.code})` : 'orca-ide unavailable');
  const detail = redactSecrets(stderrText || '', secrets).trim();
  return detail ? `${base}: ${detail}`.slice(0, 2000) : base;
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function objectCandidates(value) {
  const found = [];
  const visit = (node, depth) => {
    const obj = asObject(node);
    if (!obj || depth > 3 || found.includes(obj)) return;
    found.push(obj);
    for (const key of ['data', 'result', 'response', 'session', 'agent', 'status', 'runtime', 'entry', 'outcome', 'terminal']) {
      if (asObject(obj[key])) visit(obj[key], depth + 1);
    }
  };
  visit(value, 0);
  return found;
}

function firstString(values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

function findStringField(value, keys) {
  for (const obj of objectCandidates(value)) {
    for (const key of keys) {
      const field = obj[key];
      if (typeof field === 'string' && field.trim() !== '') return field.trim();
    }
  }
  return null;
}

function findValueField(value, keys) {
  for (const obj of objectCandidates(value)) {
    for (const key of keys) {
      if (obj[key] !== undefined && obj[key] !== null) return obj[key];
    }
  }
  return null;
}

function findNumberField(value, keys) {
  for (const obj of objectCandidates(value)) {
    for (const key of keys) {
      const n = numberOrNull(obj[key]);
      if (n !== null) return n;
    }
  }
  return null;
}

function extractArray(value, keys) {
  if (Array.isArray(value)) return value;
  for (const obj of objectCandidates(value)) {
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key];
    }
  }
  return null;
}

function withAgentModelSelectionCapabilities(entry) {
  const obj = asObject(entry);
  if (!obj) return entry;
  const id = String(obj.id || '').trim().toLowerCase();
  if (id === 'qoder') {
    return { ...obj, supportsLaunchModelSelection: true, modelSelectionMode: 'settings' };
  }
  if (id === 'opencode') {
    return { ...obj, supportsLaunchModelSelection: true, modelSelectionMode: 'cli' };
  }
  return obj;
}

function normalizeInstalledAgents(data) {
  const list = extractArray(data, ['agents', 'installed', 'items', 'list']);
  if (list) {
    return list
      .map((entry) => {
        if (typeof entry === 'string') {
          return withAgentModelSelectionCapabilities({ id: entry, name: entry });
        }
        const obj = asObject(entry);
        if (!obj) return null;
        const id = firstString([obj.id, obj.agentId, obj.name, obj.kind, obj.slug]);
        return withAgentModelSelectionCapabilities(id ? { ...obj, id } : obj);
      })
      .filter(Boolean);
  }
  const obj = asObject(data);
  if (!obj) return [];
  return Object.entries(obj)
    .filter(([, value]) => asObject(value) || Array.isArray(value))
    .map(([key, value]) => {
      const info = asObject(value);
      if (!info) return withAgentModelSelectionCapabilities({ id: key, models: value });
      return withAgentModelSelectionCapabilities({ ...info, id: firstString([info.id, info.agentId]) || key });
    });
}

function agentIdFromEntry(entry) {
  if (typeof entry === 'string') return entry;
  const obj = asObject(entry);
  if (!obj) return null;
  return firstString([obj.id, obj.agentId, obj.name, obj.kind, obj.slug]);
}

function isPlainObjectMap(value) {
  const obj = asObject(value);
  if (!obj) return false;
  const entries = Object.entries(obj);
  if (entries.length === 0) return false;
  const metaKeys = new Set(['models', 'agents', 'modelsByAgent', 'data', 'result', 'ok', 'status']);
  return entries.every(([key, item]) => !metaKeys.has(key) && (Array.isArray(item) || asObject(item)));
}

function envelopeCandidates(data) {
  const found = [];
  const visit = (node, depth) => {
    const obj = asObject(node);
    if (!obj || depth > 3 || found.includes(obj)) return;
    found.push(obj);
    for (const key of ['result', 'data', 'response']) {
      if (asObject(obj[key])) visit(obj[key], depth + 1);
    }
  };
  visit(data, 0);
  return found;
}

function normalizeModelsByAgent(data, fallbackAgentId = null) {
  if (!asObject(data)) {
    if (!Array.isArray(data)) return {};
    const mapped = {};
    for (const item of data) {
      const entry = asObject(item);
      if (!entry) continue;
      const id = firstString([entry.agentId, entry.agent, entry.id, entry.name]);
      if (!id) continue;
      mapped[id] = entry.models ?? entry.available ?? [];
    }
    return mapped;
  }
  for (const obj of envelopeCandidates(data)) {
    const explicit = asObject(obj.modelsByAgent);
    if (explicit) return { ...explicit };
    const agentName = firstString([obj.agentId, obj.agent]);
    if (agentName) {
      const models = obj.models ?? obj.available ?? obj.data;
      return { [agentName]: Array.isArray(models) || asObject(models) ? models : [] };
    }
    const agentsMap = asObject(obj.agents);
    if (agentsMap) return { ...agentsMap };
    if (Array.isArray(obj.models) && fallbackAgentId) {
      return { [fallbackAgentId]: obj.models };
    }
    const modelsField = asObject(obj.models);
    if (modelsField) return { ...modelsField };
    if (isPlainObjectMap(obj)) return { ...obj };
  }
  return {};
}

function agentHasModels(modelsByAgent, agentId) {
  if (!Object.prototype.hasOwnProperty.call(modelsByAgent, agentId)) return false;
  const value = modelsByAgent[agentId];
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

async function collectModelsByAgent(agentIds, options = {}) {
  const refresh = Boolean(options.refresh);
  const now = Date.now();
  if (!refresh && modelsCache.data !== null && now - modelsCache.at < CAPABILITIES_TTL_MS) {
    return modelsCache.data;
  }
  let modelsByAgent = {};
  let anySuccess = false;
  const global = await runOrcaIde(['agent', 'models', '--json'], { timeout: 20000 });
  if (global.ok) {
    anySuccess = true;
    modelsByAgent = normalizeModelsByAgent(global.data);
  }
  const missing = agentIds.filter((id) => id && !agentHasModels(modelsByAgent, id));
  for (const agentId of missing) {
    const perAgent = await runOrcaIde(['agent', 'models', '--agent', agentId, '--json'], { timeout: 20000 });
    if (!perAgent.ok) continue;
    anySuccess = true;
    const normalized = normalizeModelsByAgent(perAgent.data, agentId);
    if (normalized[agentId] !== undefined) {
      modelsByAgent[agentId] = normalized[agentId];
    } else {
      const values = Object.values(normalized);
      if (values.length > 0) modelsByAgent[agentId] = values[0];
    }
  }
  if (agentIds.some((id) => String(id || '').trim().toLowerCase() === 'qoder')
      && !agentHasModels(modelsByAgent, 'qoder')) {
    const fallback = await discoverQoderModelsFallback();
    modelsByAgent.qoder = fallback;
    if (fallback.length > 0) {
      anySuccess = true;
    }
  }
  if (anySuccess) {
    modelsCache = { data: modelsByAgent, at: Date.now() };
  }
  return modelsByAgent;
}

async function handleCapabilities(req, res, url) {
  const refreshParam = url.searchParams.get('refresh');
  const refresh = refreshParam === 'true' || refreshParam === '1';
  const [statusResult, installedResult, worktreeResult, devicesResult] = await Promise.all([
    runOrcaIde(['status', '--json']),
    runOrcaIde(['agent', 'installed', '--json']),
    runOrcaIde(['worktree', 'list', '--json']),
    runOrcaIde(['pair', 'devices', '--json']),
  ]);
  const agents = installedResult.ok ? normalizeInstalledAgents(installedResult.data) : [];
  const agentIds = agents.map(agentIdFromEntry).filter(Boolean);
  const modelsByAgent = await collectModelsByAgent(agentIds, { refresh });

  let pairedDeviceCount = 0;
  if (devicesResult.ok) {
    const devices = extractArray(devicesResult.data, ['devices', 'pairedDevices', 'items']);
    const fromArray = devices ? devices.length : null;
    const fromField = findNumberField(devicesResult.data, ['pairedDeviceCount', 'deviceCount', 'count']);
    pairedDeviceCount = fromArray !== null ? fromArray : (fromField !== null ? fromField : 0);
  }
  const worktrees = worktreeResult.ok
    ? (extractArray(worktreeResult.data, ['worktrees', 'items']) || [])
    : [];
  const orcaVersion = statusResult.ok
    ? findStringField(statusResult.data, ['orcaVersion', 'version', 'cliVersion', 'appVersion'])
    : null;
  const rawRuntimeState = statusResult.ok
    ? findValueField(statusResult.data, ['runtimeState', 'runtime', 'state', 'status', 'orcadState'])
    : null;
  const runtimeObject = asObject(rawRuntimeState);
  const runtimeState = runtimeObject
    ? (firstString([runtimeObject.state, runtimeObject.status, runtimeObject.name]) || runtimeObject)
    : (rawRuntimeState === undefined ? null : rawRuntimeState);
  const cachedAt = modelsCache.at ? new Date(modelsCache.at).toISOString() : new Date().toISOString();
  sendJson(res, 200, {
    ok: Boolean(statusResult.ok),
    orcaVersion,
    runtimeState,
    agents,
    modelsByAgent,
    worktrees,
    pairedDeviceCount,
    cachedAt,
  });
}

const PAIR_ADDRESS_PATTERN = /^(?:(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*|\[[0-9A-Fa-f:]{2,45}\])(?::\d{1,5})?$/;

function validatePairAddress(raw) {
  if (typeof raw !== 'string') {
    throw Object.assign(new Error('address must be a string'), { statusCode: 400 });
  }
  const address = raw.trim();
  if (!address || address.length > 255 || !PAIR_ADDRESS_PATTERN.test(address)) {
    throw Object.assign(new Error('address is not a valid host or host:port'), { statusCode: 400 });
  }
  const portMatch = address.match(/:(\d{1,5})$/);
  if (portMatch && Number(portMatch[1]) > 65535) {
    throw Object.assign(new Error('address port is out of range'), { statusCode: 400 });
  }
  return address;
}

async function handlePair(req, res) {
  const body = await readJson(req);
  if (body.address !== undefined && typeof body.address !== 'string') {
    throw Object.assign(new Error('address must be a string'), { statusCode: 400 });
  }
  if (body.mobile !== undefined && typeof body.mobile !== 'boolean') {
    throw Object.assign(new Error('mobile must be a boolean'), { statusCode: 400 });
  }
  const candidate = typeof body.address === 'string' && body.address.trim() !== ''
    ? body.address
    : ORCA_PAIRING_ADDRESS;
  if (!candidate) {
    throw Object.assign(new Error('address is required'), { statusCode: 400 });
  }
  const address = validatePairAddress(candidate);
  const mobile = body.mobile === true;
  const args = ['pair', '--address', address];
  if (mobile) args.push('--mobile');
  args.push('--json');
  const result = await runOrcaIde(args, { timeout: 30000 });
  if (!result.ok) {
    console.warn('[pair] pairing request failed');
    sendJson(res, 502, { ok: false, error: 'orca pair failed' });
    return;
  }
  const parsed = result.data;
  const endpoint = findStringField(parsed, ['endpoint', 'address', 'host']) || address;
  const scope = findStringField(parsed, ['scope', 'mode', 'kind']) || (mobile ? 'mobile' : 'desktop');
  const url = findStringField(parsed, ['url', 'pairUrl', 'pairingUrl', 'link']);
  const qr = findValueField(parsed, ['qr', 'qrCode', 'qrDataUrl']);
  const payload = { ok: true, endpoint, scope, url: url || null };
  if (typeof qr === 'string' && qr.length > 0) payload.qr = qr;
  else if (qr && typeof qr === 'object') payload.qr = qr;
  console.log(`[pair] pairing payload generated scope=${scope} mobile=${mobile}`);
  sendJson(res, 200, payload);
}

function unwrapOrcaEnvelope(value) {
  let current = value;
  for (let depth = 0; depth < 3; depth += 1) {
    const obj = asObject(current);
    if (!obj) break;
    const inner = asObject(obj.result);
    if (!inner) break;
    current = inner;
  }
  return current;
}

function monitorField(result) {
  if (!result) return { error: 'unavailable' };
  if (!result.ok) return { error: result.error || 'orca-ide failed' };
  if (result.data === null || result.data === undefined) return null;
  const unwrapped = unwrapOrcaEnvelope(result.data);
  const obj = asObject(unwrapped);
  if (obj && obj.ok === false) {
    const detail = findStringField(obj, ['error', 'message']) || 'orca-ide reported failure';
    return { error: detail };
  }
  return unwrapped ?? null;
}

async function handleMonitor(req, res) {
  const [worktrees, agents, workers, memory] = await Promise.all([
    runOrcaIde(['worktree', 'ps', '--json']),
    runOrcaIde(['agent', 'list', '--json']),
    runOrcaIde(['orchestration', 'worker-list', '--json']),
    runOrcaIde(['diagnostics', 'memory', '--json']),
  ]);
  sendJson(res, 200, {
    ok: true,
    worktrees: monitorField(worktrees),
    agents: monitorField(agents),
    workers: monitorField(workers),
    memory: monitorField(memory),
    checkedAt: new Date().toISOString(),
  });
}

function optionalCliToken(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw Object.assign(new Error(`${field} must be a string`), { statusCode: 400 });
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 256 || trimmed.startsWith('-') || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw Object.assign(new Error(`${field} contains disallowed characters`), { statusCode: 400 });
  }
  return trimmed;
}

function writeRunEnvFile(workspace, agentEnv) {
  const payload = {};
  for (const key of RUN_ENV_ALLOWED_KEYS) {
    if (typeof agentEnv[key] === 'string' && agentEnv[key] !== '') {
      payload[key] = agentEnv[key];
    }
  }
  const filePath = path.join(workspace, RUN_ENV_FILE);
  assertNotSymlink(filePath, RUN_ENV_FILE);
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best-effort permission tightening
  }
  return filePath;
}

function removeRunEnvFile(workspace) {
  if (!workspace) return;
  try {
    fs.rmSync(path.join(workspace, RUN_ENV_FILE), { force: true });
  } catch {
    // absent or already removed
  }
}

function removeSessionFiles(workspace, ownerSession = null) {
  if (!workspace) return;
  for (const other of sessions.values()) {
    if (!other || other === ownerSession || other.finished) continue;
    if (other.workspace === workspace) return;
  }
  removeRunEnvFile(workspace);
  for (const name of ['opencode.json', '.aria-system-prompt.md']) {
    try {
      fs.rmSync(path.join(workspace, name), { force: true });
    } catch {
      // absent or already removed
    }
  }
}

function firstRawString(values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return null;
}

function extractOrcaSessionId(data) {
  for (const obj of objectCandidates(data)) {
    const outcome = asObject(obj.outcome);
    if (outcome) {
      const id = firstRawString([outcome.handle, outcome.sessionId, outcome.session_id]);
      if (id) return id;
    }
    const handle = firstRawString([obj.handle]);
    if (handle) return handle;
  }
  for (const obj of objectCandidates(data)) {
    const id = firstRawString([obj.sessionId, obj.orcaSessionId, obj.agentSessionId, obj.runId]);
    if (id) return id;
  }
  for (const obj of objectCandidates(data)) {
    const id = firstRawString([obj.id, obj.uuid]);
    if (id) return id;
  }
  return null;
}

function extractOrcaLaunchOutcome(data) {
  let kind = null;
  for (const obj of objectCandidates(data)) {
    const outcome = asObject(obj.outcome);
    if (outcome && !kind) {
      kind = firstString([outcome.kind, outcome.type, outcome.mode]);
    }
  }
  const sessionId = extractOrcaSessionId(data);
  const terminal = String(kind || '').toLowerCase() === 'terminal'
    || Boolean(sessionId && sessionId.startsWith('term_'));
  return { sessionId, terminal };
}

function nativeEntryMatchesSessionId(obj, sessionId) {
  return [obj.sessionId, obj.orcaSessionId, obj.agentSessionId, obj.id, obj.agentId, obj.terminalId]
    .some((value) => value === sessionId);
}

function matchesNativeWorkspace(obj, options) {
  if (!options || !options.workspace) return false;
  const resolvedWorkspace = path.resolve(options.workspace);
  const workspaceName = path.basename(resolvedWorkspace);
  const optionAgent = String(options.agentId || '').trim().toLowerCase();
  const entryAgent = String(obj.agent || '').trim().toLowerCase();
  if (optionAgent && entryAgent && entryAgent !== optionAgent) return false;
  const worktreeMatches = typeof obj.worktreeId === 'string'
    && (obj.worktreeId === resolvedWorkspace || obj.worktreeId.endsWith('::' + resolvedWorkspace));
  const workspaceMatches = typeof obj.workspace === 'string'
    && (obj.workspace === resolvedWorkspace || obj.workspace === workspaceName);
  if (!worktreeMatches && !workspaceMatches) return false;
  const updatedAt = entryUpdatedAtMs(obj);
  if (typeof options.startedAtMs === 'number' && Number.isFinite(options.startedAtMs)
      && Number.isFinite(updatedAt)) {
    if (updatedAt < options.startedAtMs - 5000) return false;
  }
  return true;
}

function findNativeEntryMatch(data, sessionId, options = {}) {
  const list = extractArray(data, ['agents', 'sessions', 'items', 'list']);
  if (list) {
    for (const item of list) {
      const obj = asObject(item);
      if (!obj) continue;
      if (nativeEntryMatchesSessionId(obj, sessionId)) {
        return { entry: obj, matchedBy: 'id' };
      }
    }
  }
  const obj = asObject(data);
  if (obj && nativeEntryMatchesSessionId(obj, sessionId)) {
    return { entry: obj, matchedBy: 'id' };
  }
  if (options && options.workspace && list) {
    const resolvedWorkspace = path.resolve(options.workspace);
    let activeInWorkspace = 0;
    for (const activeSession of sessions.values()) {
      if (!activeSession || activeSession.finished || !activeSession.workspace) continue;
      if (path.resolve(activeSession.workspace) === resolvedWorkspace) activeInWorkspace += 1;
    }
    if (activeInWorkspace > 1) return { entry: null, matchedBy: null };
    let best = null;
    let bestHasMessage = false;
    let bestUpdatedAt = -Infinity;
    for (const item of list) {
      const candidate = asObject(item);
      if (!candidate || !matchesNativeWorkspace(candidate, options)) continue;
      const hasMessage = typeof candidate.lastAssistantMessage === 'string'
        && candidate.lastAssistantMessage.trim().length > 0;
      const updatedAt = entryUpdatedAtMs(candidate);
      if (!best
          || updatedAt > bestUpdatedAt
          || (updatedAt === bestUpdatedAt && hasMessage && !bestHasMessage)) {
        best = candidate;
        bestHasMessage = hasMessage;
        bestUpdatedAt = updatedAt;
      }
    }
    if (best) return { entry: best, matchedBy: 'workspace' };
  }
  return { entry: null, matchedBy: null };
}

function findNativeEntry(data, sessionId, options = {}) {
  return findNativeEntryMatch(data, sessionId, options).entry;
}

async function fetchNativeEntry(sessionId, workspace, agentEnv, options = {}) {
  const validatedSessionId = validateOrcaSessionId(sessionId);
  if (!validatedSessionId) return { entry: null, matchedBy: null };
  const secrets = options.secrets || [];
  const matchOptions = {
    workspace,
    agentId: options.agentId,
    startedAtMs: options.startedAtMs,
  };
  const list = await runOrcaIde(['agent', 'list', '--json'], {
    cwd: workspace,
    env: agentEnv,
    timeout: 10000,
    secrets,
  });
  if (list.ok) {
    const match = findNativeEntryMatch(list.data, validatedSessionId, matchOptions);
    if (match.entry) return match;
  }
  if (validatedSessionId.startsWith('term_')) {
    return { entry: null, matchedBy: null };
  }
  for (const showArgs of [
    ['agent', 'show', '--id', validatedSessionId, '--json'],
    ['agent', 'show', validatedSessionId, '--json'],
  ]) {
    const shown = await runOrcaIde(showArgs, { cwd: workspace, env: agentEnv, timeout: 10000, secrets });
    if (!shown.ok) continue;
    const match = findNativeEntryMatch(shown.data, validatedSessionId, matchOptions);
    if (match.entry) return match;
    const obj = asObject(shown.data);
    if (obj && (obj.status !== undefined || obj.state !== undefined || obj.exitCode !== undefined)) {
      return { entry: obj, matchedBy: 'id' };
    }
  }
  return { entry: null, matchedBy: null };
}

const TERMINAL_ONLY_AGENTS = new Set(['qoder']);

function isTerminalOnlyAgent(agentId, entry) {
  if (TERMINAL_ONLY_AGENTS.has(String(agentId || '').toLowerCase())) return true;
  const obj = asObject(entry);
  if (!obj) return false;
  if (obj.terminalOnly === true || obj.terminal === true) return true;
  if (obj.supportsChat === false || obj.chat === false) return true;
  const kind = String(obj.kind || obj.mode || '').toLowerCase();
  if (kind === 'terminal') return true;
  const caps = asObject(obj.capabilities);
  if (caps && (caps.chat === false || caps.read === false)) return true;
  return false;
}

async function readNativeOutput(sessionId, workspace, agentEnv, terminalOnly, secrets = []) {
  if (!validateOrcaSessionId(sessionId)) return null;
  const terminalScreen = ['terminal', 'read', '--terminal', sessionId, '--screen', '--json'];
  const terminalPlain = ['terminal', 'read', '--terminal', sessionId, '--json'];
  const agentRead = ['agent', 'read', '--id', sessionId, '--json'];
  const commands = terminalOnly
    ? [terminalScreen, terminalPlain, agentRead]
    : [agentRead, terminalScreen, terminalPlain];
  for (const args of commands) {
    const result = await runOrcaIde(args, { cwd: workspace, env: agentEnv, timeout: 10000, secrets });
    if (result.ok) return result.data;
  }
  return null;
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        const obj = asObject(item);
        if (!obj) return '';
        return typeof obj.text === 'string' ? obj.text : '';
      })
      .filter((text) => text.length > 0)
      .join('\n');
  }
  const obj = asObject(content);
  if (!obj) return '';
  if (typeof obj.text === 'string') return obj.text;
  if (typeof obj.content === 'string') return obj.content;
  return '';
}

function extractNativeReadText(data) {
  if (typeof data === 'string') return data;
  const messages = extractArray(data, ['messages', 'events', 'turns']);
  if (messages) {
    const parts = [];
    for (const item of messages) {
      const obj = asObject(item);
      if (!obj) {
        if (typeof item === 'string' && item.trim()) parts.push(item);
        continue;
      }
      const role = String(obj.role || obj.type || '').toLowerCase();
      if (role === 'user' || role === 'system' || role === 'tool' || role === 'tool_result') continue;
      const text = extractTextFromContent(obj.content) || (typeof obj.text === 'string' ? obj.text : '');
      if (text) parts.push(text);
    }
    if (parts.length > 0) return parts.join('\n');
  }
  for (const obj of objectCandidates(data)) {
    for (const key of ['outputText', 'output', 'assistantText', 'finalText', 'text', 'content', 'message']) {
      const text = extractTextFromContent(obj[key]);
      if (text) return text;
    }
    if (Array.isArray(obj.lines)) {
      const joined = obj.lines.filter((line) => typeof line === 'string').join('\n');
      if (joined) return joined;
    }
    if (Array.isArray(obj.tail)) {
      const parts = [];
      for (const line of obj.tail) {
        if (typeof line === 'string') {
          if (line.length > 0) parts.push(line);
          continue;
        }
        const entry = asObject(line);
        if (!entry) continue;
        const content = entry.text ?? entry.line ?? entry.content ?? entry.output ?? entry.data ?? entry.message;
        const text = extractTextFromContent(content);
        if (text) parts.push(text);
      }
      const joined = parts.join('\n');
      if (joined) return joined;
    }
  }
  return '';
}

function collectNativeToolEntries(data) {
  const candidates = [];
  for (const obj of objectCandidates(data)) {
    for (const key of ['toolCalls', 'tools', 'toolEntries', 'entries', 'steps']) {
      if (Array.isArray(obj[key])) candidates.push(...obj[key]);
    }
  }
  if (candidates.length === 0 && Array.isArray(data)) {
    for (const item of data) {
      const obj = asObject(item);
      if (obj && !obj.role && (obj.tool || obj.toolName || obj.name)) candidates.push(obj);
    }
  }
  const entries = [];
  const seen = new Set();
  for (const item of candidates) {
    const obj = asObject(item);
    if (!obj) continue;
    const toolObj = asObject(obj.tool);
    const toolName = firstString([
      obj.toolName,
      typeof obj.tool === 'string' ? obj.tool : null,
      typeof obj.name === 'string' ? obj.name : null,
      toolObj ? toolObj.name : null,
      asObject(obj.function) ? asObject(obj.function).name : null,
    ]);
    if (!toolName) continue;
    const id = firstString([obj.id, obj.toolCallId, obj.callId, obj.callID, obj.toolUseId])
      || `orca-tool-${entries.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const stateObj = asObject(obj.state);
    const rawState = firstString([
      typeof obj.state === 'string' ? obj.state : null,
      stateObj ? stateObj.status : null,
      stateObj ? stateObj.state : null,
      typeof obj.status === 'string' ? obj.status : null,
      typeof obj.phase === 'string' ? obj.phase : null,
    ]);
    const rawArgs = obj.arguments ?? obj.input ?? obj.args ?? obj.params ?? (toolObj ? toolObj.input : null) ?? null;
    const rawResult = obj.result ?? obj.output ?? obj.summary ?? (toolObj ? toolObj.output : null) ?? null;
    entries.push({
      id,
      toolName,
      arguments: toText(rawArgs),
      result: toText(rawResult),
      status: normalizeStatus(rawState, rawResult !== null && rawResult !== undefined ? String(rawResult) : null),
      createdAt: typeof obj.createdAt === 'string'
        ? obj.createdAt
        : (typeof obj.startedAt === 'string' ? obj.startedAt : new Date().toISOString()),
    });
  }
  return entries;
}

function extractNativeUsage(data) {
  let usageObj = null;
  for (const obj of objectCandidates(data)) {
    for (const key of ['tokenUsage', 'usage', 'tokens']) {
      const candidate = asObject(obj[key]);
      if (candidate) {
        usageObj = candidate;
        break;
      }
    }
    if (usageObj) break;
  }
  if (!usageObj) return null;
  const input = numberOrNull(usageObj.input ?? usageObj.inputTokens ?? usageObj.input_tokens
    ?? usageObj.prompt_tokens ?? usageObj.promptTokens);
  const output = numberOrNull(usageObj.output ?? usageObj.outputTokens ?? usageObj.output_tokens
    ?? usageObj.completion_tokens ?? usageObj.completionTokens);
  const total = numberOrNull(usageObj.total ?? usageObj.totalTokens ?? usageObj.total_tokens);
  const model = firstString([usageObj.model, usageObj.observedModel]);
  if (input === null && output === null && total === null && !model) return null;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: total !== null ? total : ((input || 0) + (output || 0) || null),
    model,
  };
}

function applyNativeRead(session, state, readData) {
  if (!readData) return;
  const text = extractNativeReadText(readData);
  if (text) {
    session.rawOutputText = text;
    if (!session.nativeAssistantMessage) {
      session.outputText = redactSecrets(
        extractAssistantOutputForAgent(session.agentId, text),
        state.secrets || [],
      );
    }
  }
  for (const entry of collectNativeToolEntries(readData)) {
    recordToolCall(state, session, {
      ...entry,
      arguments: redactSecrets(entry.arguments, state.secrets || []),
      result: redactSecrets(entry.result, state.secrets || []),
    });
  }
  const usage = extractNativeUsage(readData);
  if (usage) session.tokenUsage = usage;
}

function isQoderAgent(agentId) {
  return String(agentId || '').trim().toLowerCase() === 'qoder';
}

function isOpencodeAgent(agentId) {
  return String(agentId || '').trim().toLowerCase() === 'opencode';
}

const OPENCODE_ANSI_ESCAPE_RE = /(?:\u001b\][^\u0007]*(?:\u0007|\u001b\\))|(?:\u001b\[[0-?]*[ -/]*[@-~])/g;
const OPENCODE_BOX_DRAWING_RE = /[\u2500-\u257F\u2580-\u259F\u25A3]/u;
const OPENCODE_SHORTCUT_RE = /\b(?:ctrl|alt|shift|cmd|meta)\s*\+\s*[a-z0-9]\b|\btab\s+(?:agents|variants|commands|switch|complete|completion)\b|\besc(?:\s+to)?\s+(?:interrupt|cancel|close|quit|exit)\b|\bclick\s+to\s+expand\b|\?\s*for\s+shortcuts\b|\b(?:↑|↓)\s*\/\s*(?:↑|↓)\b/iu;
const OPENCODE_BUILD_LINE_RE = /^\s*(?:Build|Plan)\s*·/u;
const OPENCODE_THOUGHT_RE = /^\s*\+\s*Thought\b/iu;
const OPENCODE_SPINNER_RE = /^\s*[◐◓◑◒◔◕⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u;
const OPENCODE_PERMISSION_HEADER_RE = /^\s*(?:[△⚠!✦]\s*)?(?:permission|approval)\s+(?:required|requested|needed)\b/iu;
const OPENCODE_PERMISSION_DETAIL_RE = /^\s*(?:opencode|the agent)\s+(?:wants|requests?|is requesting)\s+to\b/iu;
const OPENCODE_PERMISSION_OPTION_RE = /^\s*(?:[❯▸▶●○•*-]\s*)?(?:\[[A-Za-z0-9 xX]\]\s*)?(?:\d+[.)]\s*)?(?:allow(?:\s+(?:once|always|this\s+time|for\s+this\s+session))?|always\s+allow|deny(?:\s+(?:once|always))?|reject|block|yes,?\s+allow|no,?\s+deny)\b(?:\s*\([^)]*\))?\s*[?.!]?\s*$/iu;
const OPENCODE_PERMISSION_OPTIONS_RE = /^\s*(?:[❯▸▶●○•*-]\s*)?(?:\[[A-Za-z0-9 xX]\]\s*)?(?:\d+[.)]\s*)?(?:allow\s+once|allow\s+always|always\s+allow|deny)\b.*\b(?:allow\s+once|allow\s+always|always\s+allow|deny)\b/iu;
const OPENCODE_LS_COMMAND_RE = /^\s*(?:\$\s*)?(?:pwd\s*&&\s*)?ls(?:\s+-[A-Za-z]+)+\b/;
const OPENCODE_LS_ENTRY_RE = /^\s*(?:total\s+\d+|[-dlcbps][rwxstST-]{9}[.+@]?\s+.*)$/;
const OPENCODE_WORKSPACE_FILE_RE = /\.aria-run-env\.json\b|\.aria-system-prompt\.md\b|\bopencode\.json\b/;
const OPENCODE_WORKSPACE_FOOTER_RE = /^\s*\/orca-workspaces\/\S+.*\b\d+(?:\.\d+)?\s*[KMGTP]?i?B?\s*\(\d+%\)/iu;
const OPENCODE_TOOL_CATALOG_LINE_RE = /^\s*[-*•]\s+[A-Za-z_][A-Za-z0-9_.-]*\s+\((?:WORKER_READ|WORKER_WRITE|OPERATOR_ONLY|GATED|READ_ONLY|WRITE|READ)\)\s*$/u;
const OPENCODE_SYSTEM_CONTEXT_HEADER_RE = /^\s*(?:[┃│]\s*)?System Context\s*\(Aria Conductor Policy,\s*Memory & Knowledge\):?\s*$/iu;
const OPENCODE_USER_TASK_HEADER_RE = /^\s*(?:[┃│]\s*)?User Task:\s*.*$/iu;
const OPENCODE_SYSTEM_TRUNCATION_RE = /^\s*\[System context truncated at \d+ characters; full context is in \.aria-system-prompt\.md in the workspace\.\]\s*$/iu;
const OPENCODE_TOOL_HEADER_RE = /^\s*(?:[┃│]\s*)?(?:#{1,6}\s*)?(?:Tools|Tool Catalog|Available Tools)\s*:?\s*$/iu;

function isOpencodeNoiseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (OPENCODE_BOX_DRAWING_RE.test(line)) return true;
  if (OPENCODE_SHORTCUT_RE.test(trimmed)) return true;
  if (OPENCODE_BUILD_LINE_RE.test(trimmed)) return true;
  if (OPENCODE_THOUGHT_RE.test(trimmed)) return true;
  if (OPENCODE_SPINNER_RE.test(line)) return true;
  if (OPENCODE_PERMISSION_HEADER_RE.test(trimmed)) return true;
  if (OPENCODE_PERMISSION_DETAIL_RE.test(trimmed)) return true;
  if (OPENCODE_PERMISSION_OPTION_RE.test(trimmed)) return true;
  if (OPENCODE_PERMISSION_OPTIONS_RE.test(trimmed)) return true;
  if (OPENCODE_LS_COMMAND_RE.test(trimmed)) return true;
  if (OPENCODE_LS_ENTRY_RE.test(line)) return true;
  if (OPENCODE_WORKSPACE_FILE_RE.test(trimmed)) return true;
  if (OPENCODE_WORKSPACE_FOOTER_RE.test(line)) return true;
  if (OPENCODE_TOOL_CATALOG_LINE_RE.test(trimmed)) return true;
  if (OPENCODE_SYSTEM_TRUNCATION_RE.test(trimmed)) return true;
  return false;
}

export function extractOpencodeAssistantOutput(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  const cleaned = text.replace(OPENCODE_ANSI_ESCAPE_RE, '');
  if (cleaned.trim() === '') return '';
  const rawLines = cleaned.split(/\r?\n/);
  const findNextThought = (from) => {
    for (let index = from; index < rawLines.length; index += 1) {
      if (OPENCODE_THOUGHT_RE.test(rawLines[index])) return index;
    }
    return -1;
  };
  const hasCatalogAfter = (from) => {
    for (let index = from + 1; index < rawLines.length; index += 1) {
      const next = rawLines[index].trim();
      if (!next) continue;
      return OPENCODE_TOOL_CATALOG_LINE_RE.test(next);
    }
    return false;
  };
  const kept = [];
  let touched = false;
  let skipPrompt = false;
  for (let index = 0; index < rawLines.length; index += 1) {
    const rawLine = rawLines[index];
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();
    if (skipPrompt) {
      touched = true;
      if (OPENCODE_THOUGHT_RE.test(trimmed)) skipPrompt = false;
      continue;
    }
    if (OPENCODE_SYSTEM_CONTEXT_HEADER_RE.test(line)
      || OPENCODE_USER_TASK_HEADER_RE.test(line)) {
      touched = true;
      if (findNextThought(index + 1) > index) skipPrompt = true;
      continue;
    }
    if (OPENCODE_TOOL_HEADER_RE.test(line) && hasCatalogAfter(index)) {
      touched = true;
      continue;
    }
    if (!trimmed) {
      kept.push('');
      continue;
    }
    if (isOpencodeNoiseLine(line)) {
      touched = true;
      continue;
    }
    kept.push(line);
  }
  if (!touched) return cleaned;
  while (kept.length > 0 && kept[0].trim() === '') kept.shift();
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  if (kept.length === 0) return cleaned.trim();
  const nonEmpty = kept.filter((entry) => entry.trim() !== '');
  const minIndent = Math.min(...nonEmpty.map((entry) => entry.match(/^[ \t]*/)[0].length));
  const output = kept
    .map((entry) => {
      if (entry.trim() === '') return '';
      return entry.slice(minIndent).replace(/[ \t]+$/, '');
    })
    .join('\n')
    .trim();
  return output || cleaned.trim();
}

function extractAssistantOutputForAgent(agentId, text) {
  if (isQoderAgent(agentId)) return extractQoderAssistantOutput(text);
  if (isOpencodeAgent(agentId)) return extractOpencodeAssistantOutput(text);
  return text;
}

function nativeStatusFromObjects(entry, readData) {
  const objects = [...objectCandidates(entry), ...objectCandidates(readData)];
  let raw = null;
  let exitCode = null;
  for (const obj of objects) {
    if (!raw) {
      for (const key of ['status', 'state', 'phase']) {
        const value = obj[key];
        if (typeof value === 'string' && value.trim() !== '') {
          raw = value.trim();
          break;
        }
        const nested = asObject(value);
        if (nested) {
          const inner = firstString([nested.status, nested.state, nested.phase, nested.name]);
          if (inner) {
            raw = inner;
            break;
          }
        }
      }
    }
    if (exitCode === null && typeof obj.exitCode === 'number' && Number.isFinite(obj.exitCode)) {
      exitCode = obj.exitCode;
    }
  }
  return { raw, exitCode };
}

function normalizeNativeStatus(raw, exitCode) {
  const value = String(raw || '').trim().toLowerCase();
  let status = 'RUNNING';
  if (['completed', 'complete', 'success', 'succeeded', 'done', 'finished', 'exited'].includes(value)) {
    status = 'COMPLETED';
  } else if (value === 'stopped') {
    status = 'CANCELLED';
  } else if (['failed', 'failure', 'error', 'errored', 'crashed', 'dead'].includes(value)) {
    status = 'FAILED';
  } else if (['cancelled', 'canceled', 'aborted', 'killed'].includes(value)) {
    status = 'CANCELLED';
  }
  if (status === 'COMPLETED' && typeof exitCode === 'number' && exitCode !== 0) status = 'FAILED';
  return status;
}

function extractNativeError(entry, readData, state) {
  for (const obj of [...objectCandidates(entry), ...objectCandidates(readData)]) {
    for (const key of ['error', 'errorMessage', 'failure', 'lastError']) {
      const value = obj[key];
      if (value === undefined || value === null) continue;
      const detail = extractErrorDetail(value);
      if (detail) return redactSecrets(detail, state.secrets || []).slice(0, 2000);
    }
  }
  return null;
}

function finishNativeSession(session, state, status, errorMessage) {
  removeSessionFiles(session.workspace, session);
  if (session.finished) return;
  session.finished = true;
  session.child = null;
  session.status = status;
  session.errorMessage = errorMessage
    ? redactSecrets(String(errorMessage), state.secrets || []).slice(0, 2000)
    : null;
  session.updatedAt = new Date().toISOString();
  void closeNativeTerminal(session);
  logSessionFinish(session);
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

const WORKTREE_SELECTOR_PREFIXES = ['path:', 'id:', 'identity:', 'folder:', 'name:', 'branch:', 'issue:'];

function normalizeWorktreeSelector(selector) {
  const value = String(selector || '').trim();
  if (!value) return value;
  if (value === 'active' || value === 'current') return value;
  if (WORKTREE_SELECTOR_PREFIXES.some((prefix) => value.startsWith(prefix))) return value;
  if (value.includes('::')) return `id:${value}`;
  return `path:${value}`;
}

function buildLaunchArgs({ orcaAgentId, selector, orcaModelId, orcaEffort, prompt }) {
  const args = ['agent', 'launch', '--agent', orcaAgentId, '--worktree', selector];
  if (orcaModelId) {
    args.push('--model', orcaModelId);
    if (orcaEffort) args.push('--effort', orcaEffort);
  }
  args.push('--prompt', prompt, '--json');
  return args;
}

async function launchNativeAgent(session, state, options) {
  const {
    orcaAgentId, orcaModelId, orcaEffort, worktreeSelector, workspace, agentEnv, prompt,
  } = options;
  const isQoder = isQoderAgent(orcaAgentId);
  const selector = normalizeWorktreeSelector(worktreeSelector || workspace);
  const timeout = Math.max(5000, Math.min(TURN_TIMEOUT_MS, 120000));
  const secrets = state.secrets || [];
  const run = async () => {
    if (isQoder && typeof orcaModelId === 'string' && orcaModelId.trim() !== '') {
      const update = updateQoderSettingsModel(QODER_SETTINGS_FILE, orcaModelId);
      if (!update.updated) {
        console.warn(`[qoder] settings model update skipped runId=${session.runId}`
          + ` reason=${update.reason || 'unknown'}`);
      }
    }
    let attempt = isQoder
      ? { model: null, effort: null }
      : { model: orcaModelId || null, effort: orcaModelId ? (orcaEffort || null) : null };
    let result = null;
    for (let index = 0; index < 3; index += 1) {
      const args = buildLaunchArgs({
        orcaAgentId,
        selector,
        orcaModelId: attempt.model,
        orcaEffort: attempt.effort,
        prompt,
      });
      result = await runOrcaIde(args, { cwd: workspace, env: agentEnv, timeout, secrets });
      const modelFlagUnsupported = result.errorCode === 'capability_unsupported'
        || (result.errorCode === 'invalid_argument'
          && /does not support launch-time model selection|omit --model/i.test(String(result.error || '')));
      if (result.ok || !modelFlagUnsupported) return result;
      const next = attempt.effort
        ? { model: attempt.model, effort: null }
        : (attempt.model ? { model: null, effort: null } : null);
      if (!next) return result;
      const omitted = attempt.effort ? '--effort' : '--model';
      console.warn(`[session] launch ${result.errorCode} fallback runId=${session.runId}`
        + ` agent=${orcaAgentId} omitted=${omitted}`);
      attempt = next;
    }
    return result;
  };
  return isQoder ? withQoderSettingsLock(run) : run();
}

async function closeNativeTerminal(session) {
  if (!session) return;
  if (session.terminalClosePromise) return session.terminalClosePromise;
  const handle = session.terminalHandle
    || (session.mode === 'orca-native' ? session.orcaSessionId : null);
  if (!handle || session.terminalClosed) return;
  if (!validateOrcaSessionId(handle)) return;
  session.terminalClosePromise = (async () => {
    try {
      const result = await runOrcaIde(
        ['terminal', 'close', '--terminal', handle, '--json'],
        {
          cwd: session.workspace,
          env: session.agentEnv || baseEnv(),
          timeout: 10000,
          secrets: session.secrets || [],
        },
      );
      if (result.ok) {
        session.terminalClosed = true;
      } else {
        console.warn(`[session] terminal close failed runId=${session.runId}`);
      }
    } catch {
      console.warn(`[session] terminal close failed runId=${session.runId}`);
    } finally {
      session.terminalClosePromise = null;
    }
  })();
  return session.terminalClosePromise;
}

async function pollNativeSession(session, state, context) {
  const {
    orcaSessionId, agentId, workspace, agentEnv, terminalMode,
  } = context;
  const sessionStartedAtMs = Date.parse(session.startedAt || session.createdAt || '') || Date.now();
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  let seenEntry = false;
  let missingPolls = 0;
  let lastOutputSnapshot = null;
  let stablePolls = 0;
  let trustAccepted = false;
  let sawQoderResponse = false;
  try {
    while (!session.finished && !session.cancelled) {
      if (Date.now() >= deadline) {
        session.timedOut = true;
        finishNativeSession(session, state, 'FAILED', `turn exceeded ${TURN_TIMEOUT_MS}ms without completing`);
        return;
      }
      const { entry, matchedBy } = await fetchNativeEntry(
        orcaSessionId, workspace, agentEnv,
        { agentId, startedAtMs: sessionStartedAtMs, secrets: state.secrets || [] },
      );
      if (entry && typeof entry.lastAssistantMessage === 'string') {
        const entryInferenceError = detectQoderInferenceFailure(entry.lastAssistantMessage, agentId);
        if (entryInferenceError) {
          session.nativeAssistantMessage = null;
          session.outputText = '';
          await closeNativeTerminal(session);
          finishNativeSession(session, state, 'FAILED', entryInferenceError);
          return;
        }
        const sanitized = sanitizeQoderAssistantMessage(entry.lastAssistantMessage).trim();
        if (sanitized.length > 0) {
          session.nativeAssistantMessage = redactSecrets(sanitized, state.secrets || []);
          session.outputText = session.nativeAssistantMessage;
        }
      }
      const terminalOnly = Boolean(terminalMode) || Boolean(session.terminalMode)
        || isTerminalOnlyAgent(agentId, entry);
      const readData = await readNativeOutput(
        orcaSessionId, workspace, agentEnv, terminalOnly, state.secrets || [],
      );
      if (entry || readData) {
        seenEntry = true;
        missingPolls = 0;
      } else {
        missingPolls += 1;
      }
      if (readData) applyNativeRead(session, state, readData);
      session.updatedAt = new Date().toISOString();

      const currentOutput = session.rawOutputText || session.outputText || '';
      const isOpenCode = isOpencodeAgent(agentId);
      if (terminalOnly || isOpenCode) {
        const authError = detectTerminalAuthFailure(currentOutput, agentId);
        if (authError) {
          await closeNativeTerminal(session);
          finishNativeSession(session, state, 'FAILED', authError);
          return;
        }
        const inferenceError = detectQoderInferenceFailure(currentOutput, agentId);
        if (inferenceError) {
          session.nativeAssistantMessage = null;
          session.outputText = '';
          await closeNativeTerminal(session);
          finishNativeSession(session, state, 'FAILED', inferenceError);
          return;
        }
        if (!trustAccepted && detectQoderTrustPrompt(currentOutput, agentId)) {
          try {
            const accepted = await runOrcaIde(
              ['terminal', 'send', '--terminal', orcaSessionId, '--text', '', '--enter', '--json'],
              { cwd: workspace, env: agentEnv, timeout: 10000, secrets: state.secrets || [] },
            );
            if (accepted.ok) {
              trustAccepted = true;
            } else {
              console.warn(`[session] qoder trust auto-accept failed runId=${session.runId}`);
            }
          } catch {
            console.warn(`[session] qoder trust auto-accept failed runId=${session.runId}`);
          }
        }
        if (detectQoderResponseStarted(currentOutput, agentId)) {
          sawQoderResponse = true;
        }
        const turnComplete = detectOpenCodeTurnComplete(currentOutput, agentId)
          || detectQoderTurnComplete(currentOutput, agentId, { previouslySawResponse: sawQoderResponse });
        if (turnComplete) {
          if (currentOutput === lastOutputSnapshot) {
            stablePolls += 1;
          } else {
            stablePolls = 0;
            lastOutputSnapshot = currentOutput;
          }
          if (stablePolls >= 1) {
            if (isQoderAgent(agentId)
                && !session.nativeAssistantMessage
                && !detectQoderResponseStarted(currentOutput, agentId)) {
              const refreshed = await fetchNativeEntry(
                orcaSessionId, workspace, agentEnv,
                { agentId, startedAtMs: sessionStartedAtMs, secrets: state.secrets || [] },
              );
              const refreshedEntryMessage = refreshed.entry
                && typeof refreshed.entry.lastAssistantMessage === 'string'
                ? refreshed.entry.lastAssistantMessage
                : '';
              const refreshedInferenceError = detectQoderInferenceFailure(refreshedEntryMessage, agentId);
              if (refreshedInferenceError) {
                session.nativeAssistantMessage = null;
                session.outputText = '';
                await closeNativeTerminal(session);
                finishNativeSession(session, state, 'FAILED', refreshedInferenceError);
                return;
              }
              const refreshedMessage = refreshedEntryMessage
                ? sanitizeQoderAssistantMessage(refreshedEntryMessage).trim()
                : '';
              if (refreshedMessage.length > 0) {
                session.nativeAssistantMessage = redactSecrets(refreshedMessage, state.secrets || []);
                session.outputText = session.nativeAssistantMessage;
              }
              if (!session.nativeAssistantMessage) {
                const fullRead = await runOrcaIde(
                  ['terminal', 'read', '--terminal', orcaSessionId, '--json'],
                  { cwd: workspace, env: agentEnv, timeout: 10000, secrets: state.secrets || [] },
                );
                if (fullRead.ok) {
                  const rawReadText = extractNativeReadText(fullRead.data);
                  const readInferenceError = detectQoderInferenceFailure(rawReadText, agentId);
                  if (readInferenceError) {
                    session.nativeAssistantMessage = null;
                    session.outputText = '';
                    await closeNativeTerminal(session);
                    finishNativeSession(session, state, 'FAILED', readInferenceError);
                    return;
                  }
                  const cleaned = extractQoderAssistantOutput(rawReadText);
                  if (cleaned && cleaned.trim().length > 0) {
                    session.nativeAssistantMessage = redactSecrets(cleaned.trim(), state.secrets || []);
                    session.outputText = session.nativeAssistantMessage;
                  }
                }
              }
            }
            await closeNativeTerminal(session);
            finishNativeSession(session, state, 'COMPLETED', null);
            return;
          }
        } else {
          stablePolls = 0;
          lastOutputSnapshot = currentOutput;
        }
      }

      const { raw, exitCode } = nativeStatusFromObjects(entry, readData);
      const status = normalizeNativeStatus(raw, exitCode);
      if (status !== 'RUNNING') {
        const entryUpdatedAt = entryUpdatedAtMs(entry);
        const staleWorkspaceFailure = (status === 'FAILED' || status === 'CANCELLED')
          && matchedBy === 'workspace'
          && Number.isFinite(entryUpdatedAt)
          && entryUpdatedAt < sessionStartedAtMs;
        const prematureWorkspaceCompletion = staleWorkspaceFailure
          || (status === 'COMPLETED'
            && matchedBy === 'workspace'
            && (terminalOnly || isOpenCode)
            && !session.nativeAssistantMessage
            && !sawQoderResponse
            && !detectOpenCodeTurnComplete(currentOutput, agentId));
        if (!prematureWorkspaceCompletion) {
          const errorMessage = status === 'FAILED'
            ? (extractNativeError(entry, readData, state) || 'orca agent session failed')
            : null;
          if (status === 'COMPLETED') {
            await closeNativeTerminal(session);
          }
          finishNativeSession(session, state, status, errorMessage);
          return;
        }
      }
      if (!entry && missingPolls >= MISSING_ENTRY_POLLS) {
        if (seenEntry) {
          finishNativeSession(session, state, 'COMPLETED', null);
        } else {
          finishNativeSession(
            session,
            state,
            'FAILED',
            `orca agent session ${orcaSessionId} could not be observed`,
          );
        }
        return;
      }
      if (session.finished || session.cancelled) return;
      await delay(Math.min(NATIVE_POLL_MS, 5000));
    }
  } catch (error) {
    if (!session.finished) {
      const message = error && error.message ? error.message : 'orca agent session failed';
      finishNativeSession(session, state, 'FAILED', redactSecrets(message, state.secrets || []).slice(0, 2000));
    }
  } finally {
    removeSessionFiles(session.workspace, session);
  }
}

function normalizeRemoteMcpServerList(raw) {
  if (!Array.isArray(raw)) return [];
  const servers = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const url = typeof entry.url === 'string' ? entry.url.trim() : '';
    if (!name || name.length > 120 || !url) continue;
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.host) continue;
    } catch {
      continue;
    }
    const headers = {};
    if (entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers)) {
      for (const [key, value] of Object.entries(entry.headers)) {
        const headerName = typeof key === 'string' ? key.trim() : '';
        if (headerName && typeof value === 'string' && value.length > 0) {
          headers[headerName] = value;
        }
      }
    }
    servers.push({ name, url, headers });
  }
  return servers;
}

function nextRemoteMcpKey(baseName, usedKeys) {
  const base = String(baseName || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'remote';
  let candidate = base;
  let index = 2;
  while (candidate.toLowerCase() === 'aria' || usedKeys.has(candidate)) {
    candidate = `${base}-${index}`;
    index += 1;
  }
  usedKeys.add(candidate);
  return candidate;
}

function sanitizeAttachmentFilename(raw, index) {
  const fallback = `attachment-${index + 1}`;
  if (typeof raw !== 'string') return fallback;
  const normalized = raw.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  let base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  base = base.trim().replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  if (base.length > 128) base = base.slice(0, 128);
  return base || fallback;
}

function isTextAttachment(mimeType, filename) {
  const mime = String(mimeType || '').trim().toLowerCase().split(';')[0].trim();
  if (mime.startsWith('text/') || TEXT_ATTACHMENT_MIME_TYPES.has(mime)) return true;
  const name = String(filename || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot);
  return TEXT_ATTACHMENT_EXTENSIONS.has(ext);
}

function decodeAttachmentBase64(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    return null;
  }
  if (trimmed.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) return null;
  try {
    const buffer = Buffer.from(trimmed, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_ATTACHMENT_BYTES) return null;
    return buffer;
  } catch {
    return null;
  }
}

function materializeAttachments(workspace, rawAttachments) {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) return [];
  const root = path.resolve(workspace);
  const directory = path.resolve(root, '.aria-attachments');
  if (!directory.startsWith(root + path.sep)) return [];
  if (isSymlinkPath(directory)) return [];
  const materialized = [];
  let totalBytes = 0;
  const limit = Math.min(rawAttachments.length, MAX_ATTACHMENT_COUNT);
  for (let index = 0; index < limit; index += 1) {
    const entry = rawAttachments[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const mimeType = typeof entry.mimeType === 'string' && entry.mimeType.trim() !== ''
      ? entry.mimeType.trim() : 'application/octet-stream';
    const filename = sanitizeAttachmentFilename(entry.filename, index);
    const buffer = decodeAttachmentBase64(entry.contentBase64);
    if (!buffer) continue;
    if (totalBytes + buffer.length > MAX_ATTACHMENT_TOTAL_BYTES) continue;
    totalBytes += buffer.length;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (isSymlinkPath(directory)) continue;
      const target = path.resolve(directory, filename);
      if (!target.startsWith(directory + path.sep)) continue;
      if (isSymlinkPath(target)) continue;
      fs.writeFileSync(target, buffer, { mode: 0o600 });
      materialized.push({
        filename,
        mimeType,
        sizeBytes: buffer.length,
        relativePath: `.aria-attachments/${filename}`,
        binary: !isTextAttachment(mimeType, typeof entry.filename === 'string' ? entry.filename : filename),
      });
    } catch {
      // a single unwritable attachment never blocks the turn and never logs its content
    }
  }
  return materialized;
}

function attachmentWorkspaceHint(materialized) {
  const binaries = materialized.filter((item) => item.binary);
  if (binaries.length === 0) return '';
  const listed = binaries
    .map((item) => `${item.relativePath} (${item.mimeType}, ${item.sizeBytes} bytes)`)
    .join(', ');
  return `[Workspace attachments: ${listed}]`;
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const containerGatewayCache = { value: undefined };
const injectedGatewayCaches = new WeakMap();

function canResolveHostByDns(host) {
  try {
    execFileSync(process.execPath, [
      '-e',
      'require("node:dns").lookup(process.argv[1], (error) => process.exit(error ? 1 : 0))',
      host,
    ], { timeout: 1500, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function containerGatewayCachesFor(options) {
  const injectedKey = typeof options.resolveHost === 'function'
    ? options.resolveHost
    : (typeof options.canResolve === 'function'
      ? options.canResolve
      : (options.env && typeof options.env === 'object' && options.env !== process.env ? options.env : null));
  const isProduction = !options.env && !options.existsSync && !options.canResolve
    && !options.resolveHost && typeof options.inContainer !== 'boolean';
  return { injectedKey, isProduction };
}

function resolveContainerGateway(env, options) {
  const configured = String(env.ORCA_HOST_GATEWAY || '').trim();
  if (configured) return configured;
  const { injectedKey, isProduction } = containerGatewayCachesFor(options);
  if (isProduction && containerGatewayCache.value !== undefined) {
    return containerGatewayCache.value;
  }
  if (!isProduction && injectedKey && injectedGatewayCaches.has(injectedKey)) {
    return injectedGatewayCaches.get(injectedKey);
  }
  const resolver = typeof options.canResolve === 'function'
    ? options.canResolve
    : (typeof options.resolveHost === 'function' ? options.resolveHost : canResolveHostByDns);
  const check = (host) => {
    try {
      return Boolean(resolver(host));
    } catch {
      return false;
    }
  };
  let gateway = null;
  if (check('host.containers.internal')) gateway = 'host.containers.internal';
  else if (check('host.docker.internal')) gateway = 'host.docker.internal';
  if (isProduction) containerGatewayCache.value = gateway;
  else if (injectedKey) injectedGatewayCaches.set(injectedKey, gateway);
  return gateway;
}

export function rewriteLoopbackForContainer(baseUrl, options = {}) {
  if (typeof baseUrl !== 'string' || baseUrl.trim() === '') return baseUrl;
  const env = options.env || process.env;
  const existsSync = typeof options.existsSync === 'function' ? options.existsSync : fs.existsSync;
  let inContainer;
  if (typeof options.inContainer === 'boolean') {
    inContainer = options.inContainer;
  } else {
    try {
      inContainer = Boolean(existsSync('/.dockerenv') || existsSync('/run/.containerenv')
        || String(env.ORCA_HOST_GATEWAY || '').trim());
    } catch {
      inContainer = Boolean(String(env.ORCA_HOST_GATEWAY || '').trim());
    }
  }
  if (!inContainer) return baseUrl;
  const trimmed = baseUrl.trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return baseUrl;
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) return baseUrl;
  const gateway = resolveContainerGateway(env, options);
  if (!gateway) return baseUrl;
  parsed.hostname = gateway;
  let rewritten = parsed.toString();
  if (!trimmed.endsWith('/') && parsed.pathname === '/' && !parsed.search && !parsed.hash
      && rewritten.endsWith('/')) {
    rewritten = rewritten.slice(0, -1);
  }
  return rewritten;
}

const NATIVE_SYSTEM_CONTEXT_LIMIT = 16000;

export function composeNativePrompt(systemPrompt, prompt) {
  const userTask = typeof prompt === 'string' ? prompt : '';
  const systemContext = typeof systemPrompt === 'string' ? systemPrompt : '';
  if (systemContext.trim() === '') return userTask;
  const inlineContext = systemContext.length > NATIVE_SYSTEM_CONTEXT_LIMIT
    ? `${systemContext.slice(0, NATIVE_SYSTEM_CONTEXT_LIMIT)}`
      + '\n\n[System context truncated at 16000 characters; full context is in .aria-system-prompt.md in the workspace.]'
    : systemContext;
  return `System Context (Aria Conductor Policy, Memory & Knowledge):\n${inlineContext}\n\nUser Task:\n${userTask}`;
}

function writeOpencodeConfig(workspace, llm, mcpUrl, systemPrompt, remoteMcpServers) {
  const configPath = path.join(workspace, 'opencode.json');
  assertNotSymlink(configPath, 'opencode.json');
  const config = { $schema: 'https://opencode.ai/config.json' };
  const modelId = llm && typeof llm.model === 'string' && llm.model.trim()
    ? llm.model.trim() : null;
  if (llm && typeof llm === 'object' && (llm.baseUrl || llm.model)) {
    const providerId = 'aria';
    const effectiveModel = modelId || 'default';
    const options = {};
    if (typeof llm.baseUrl === 'string' && llm.baseUrl.trim()) {
      options.baseURL = rewriteLoopbackForContainer(llm.baseUrl.trim());
    }
    if (typeof llm.apiKey === 'string' && llm.apiKey) options.apiKey = llm.apiKey;
    config.model = `${providerId}/${effectiveModel}`;
    config.provider = {
      [providerId]: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Aria',
        options,
        models: { [effectiveModel]: { name: effectiveModel } },
      },
    };
  }
  if (typeof mcpUrl === 'string' && mcpUrl.trim() !== '') {
    config.mcp = {
      aria: { type: 'remote', url: mcpUrl.trim(), enabled: true },
    };
  }
  const remoteServers = normalizeRemoteMcpServerList(remoteMcpServers);
  if (remoteServers.length > 0) {
    if (!config.mcp || typeof config.mcp !== 'object' || Array.isArray(config.mcp)) {
      config.mcp = {};
    }
    const usedKeys = new Set(Object.keys(config.mcp));
    for (const server of remoteServers) {
      const key = nextRemoteMcpKey(server.name, usedKeys);
      const entry = { type: 'remote', url: server.url, enabled: true };
      if (Object.keys(server.headers).length > 0) entry.headers = server.headers;
      config.mcp[key] = entry;
    }
  }
  if (typeof systemPrompt === 'string' && systemPrompt.trim() !== '') {
    const instructionsFile = '.aria-system-prompt.md';
    const instructionsPath = path.join(workspace, instructionsFile);
    assertNotSymlink(instructionsPath, instructionsFile);
    fs.writeFileSync(instructionsPath, systemPrompt, { mode: 0o600 });
    config.instructions = [instructionsFile];
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  return modelId;
}

function buildAgentEnv(providedEnv, secrets, uploadContext, options = {}) {
  const env = baseEnv();
  const source = providedEnv && typeof providedEnv === 'object' ? providedEnv : {};
  const token = typeof source.GITHUB_TOKEN === 'string' && source.GITHUB_TOKEN.trim()
    ? source.GITHUB_TOKEN.trim()
    : (typeof source.GH_TOKEN === 'string' && source.GH_TOKEN.trim() ? source.GH_TOKEN.trim() : null);
  if (token) {
    env.GITHUB_TOKEN = token;
    env.GH_TOKEN = token;
    env.GIT_ASKPASS = ASKPASS_PATH;
    env.GIT_TERMINAL_PROMPT = '0';
    secrets.push(token);
  }
  if (uploadContext) {
    if (uploadContext.apiUrl) env.ARIA_API_URL = uploadContext.apiUrl;
    if (uploadContext.workflowRunId) env.ARIA_WORKFLOW_RUN_ID = uploadContext.workflowRunId;
    if (uploadContext.nodeRunId) env.ARIA_NODE_RUN_ID = uploadContext.nodeRunId;
  }
  if (options.includeQoderPat) {
    const qoderPat = typeof source.QODER_PERSONAL_ACCESS_TOKEN === 'string'
      && source.QODER_PERSONAL_ACCESS_TOKEN.trim() !== ''
      ? source.QODER_PERSONAL_ACCESS_TOKEN.trim()
      : (typeof process.env.QODER_PERSONAL_ACCESS_TOKEN === 'string'
        && process.env.QODER_PERSONAL_ACCESS_TOKEN.trim() !== ''
        ? process.env.QODER_PERSONAL_ACCESS_TOKEN.trim()
        : null);
    if (qoderPat) env.QODER_PERSONAL_ACCESS_TOKEN = qoderPat;
  } else {
    delete env.QODER_PERSONAL_ACCESS_TOKEN;
  }
  if (env.QODER_PERSONAL_ACCESS_TOKEN
      && !secrets.includes(env.QODER_PERSONAL_ACCESS_TOKEN)) {
    secrets.push(env.QODER_PERSONAL_ACCESS_TOKEN);
  }
  return env;
}

function toText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizeStatus(raw, result) {
  const status = String(raw || '').trim().toLowerCase();
  if (['completed', 'complete', 'success', 'succeeded', 'done', 'ok'].includes(status)) return 'COMPLETED';
  if (['failed', 'failure', 'error'].includes(status)) return 'FAILED';
  if (['denied', 'rejected'].includes(status)) return 'DENIED';
  if (['cancelled', 'canceled', 'aborted'].includes(status)) return 'CANCELLED';
  if (['pending', 'queued'].includes(status)) return 'PENDING';
  if (['running', 'executing', 'in_progress', 'in-progress', 'started'].includes(status)) return 'RUNNING';
  if (result !== null && result !== undefined && String(result).length > 0) return 'COMPLETED';
  return status ? status.toUpperCase() : 'RUNNING';
}

function numberOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    const n = Number(value);
    return n >= 0 ? n : null;
  }
  return null;
}

function createTurnState() {
  return {
    textParts: [],
    rawTextLines: [],
    toolIndex: new Map(),
    usage: null,
    errors: [],
    secrets: [],
  };
}

function recordToolCall(state, session, entry) {
  const secrets = (state && state.secrets) || [];
  const safeEntry = {
    ...entry,
    arguments: redactSecrets(entry.arguments, secrets),
    result: redactSecrets(entry.result, secrets),
  };
  const existingIndex = state.toolIndex.get(entry.id);
  if (existingIndex === undefined) {
    session.toolCalls.push(safeEntry);
    state.toolIndex.set(entry.id, session.toolCalls.length - 1);
    return;
  }
  const existing = session.toolCalls[existingIndex];
  existing.toolName = safeEntry.toolName || existing.toolName;
  existing.arguments = safeEntry.arguments !== null ? safeEntry.arguments : existing.arguments;
  existing.result = safeEntry.result !== null ? safeEntry.result : existing.result;
  existing.status = safeEntry.status || existing.status;
  existing.createdAt = existing.createdAt || safeEntry.createdAt;
}

function handleJsonEvent(event, session, state) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return;
  const container = event.properties && typeof event.properties === 'object' ? event.properties : event;
  const part = (event.part && typeof event.part === 'object')
    ? event.part
    : ((container.part && typeof container.part === 'object') ? container.part : event);
  const type = String(event.type || '').toLowerCase();
  const partType = String(part.type || '').toLowerCase();
  const partState = (part.state && typeof part.state === 'object') ? part.state : {};

  captureJsonError(event, container, part, type, partType, state);

  const textValue = typeof part.text === 'string' ? part.text
    : (typeof event.text === 'string' ? event.text : null);
  if ((type === 'text' || partType === 'text') && textValue !== null && textValue.length > 0) {
    if (state.textParts[state.textParts.length - 1] !== textValue) {
      state.textParts.push(textValue);
    }
  }

  const isTool = ['tool_use', 'tool', 'tool_call', 'tool.call', 'tool-call', 'tool_result', 'tool-result'].includes(type)
    || partType === 'tool'
    || typeof part.tool === 'string'
    || typeof part.toolName === 'string'
    || (typeof partState.status === 'string' && ('input' in partState || 'output' in partState || 'result' in partState));
  if (isTool) {
    const callId = String(
      part.callID || part.callId || part.call_id
      || partState.callID || partState.callId
      || container.callID || container.toolCallId
      || part.id || container.id || event.id
      || `call-${session.toolCalls.length + 1}`,
    );
    const toolName = String(
      part.tool || part.toolName || part.name
      || container.tool || container.toolName
      || (part.function && part.function.name) || 'unknown',
    );
    const rawArguments = partState.input ?? part.input ?? part.args ?? part.arguments
      ?? container.input ?? container.arguments
      ?? (part.function && part.function.arguments) ?? null;
    const rawResult = partState.output ?? partState.result ?? part.output ?? part.result
      ?? container.result ?? container.output ?? null;
    const status = normalizeStatus(
      partState.status || part.status || container.status,
      rawResult,
    );
    const createdAt = container.createdAt || event.createdAt || part.createdAt
      || partState.createdAt || new Date().toISOString();
    recordToolCall(state, session, {
      id: callId,
      toolName,
      arguments: toText(rawArguments),
      result: toText(rawResult),
      status,
      createdAt,
    });
  }

  const seenUsage = new Set();
  const candidates = [
    part.tokens, part.usage,
    container.tokens, container.usage,
    event.tokens, event.usage,
  ].filter((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || seenUsage.has(value)) return false;
    seenUsage.add(value);
    return true;
  });
  for (const usage of candidates) {
    const input = numberOrNull(usage.input ?? usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokens);
    const output = numberOrNull(usage.output ?? usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? usage.completionTokens);
    const reasoning = numberOrNull(usage.reasoning);
    const total = numberOrNull(usage.total ?? usage.totalTokens ?? usage.total_tokens);
    if (input === null && output === null && reasoning === null && total === null) continue;
    if (!state.usage) state.usage = { inputTokens: null, outputTokens: null, totalTokens: null };
    if (input !== null) state.usage.inputTokens = (state.usage.inputTokens || 0) + input;
    if (output !== null) state.usage.outputTokens = (state.usage.outputTokens || 0) + output;
    const stepTotal = total !== null ? total : ((input || 0) + (output || 0) + (reasoning || 0));
    if (stepTotal > 0 || total !== null) {
      state.usage.totalTokens = (state.usage.totalTokens || 0) + stepTotal;
    }
  }
}

function extractErrorDetail(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object') {
    for (const key of ['message', 'error', 'detail', 'reason', 'text']) {
      const child = value[key];
      if (typeof child === 'string' && child.trim()) return child.trim();
      if (child && typeof child === 'object') {
        const nested = extractErrorDetail(child);
        if (nested) return nested;
      }
    }
    try {
      const json = JSON.stringify(value);
      return json && json !== '{}' ? json : '';
    } catch {
      return '';
    }
  }
  return String(value).trim();
}

function captureJsonError(event, container, part, type, partType, state) {
  const isErrorType = type === 'error' || partType === 'error';
  let source = null;
  if (event.error !== undefined && event.error !== null) source = event.error;
  else if (container.error !== undefined && container.error !== null) source = container.error;
  else if (part.error !== undefined && part.error !== null) source = part.error;
  if (!isErrorType && source === null) return;
  if (source === null) {
    source = partType === 'error' ? part : (type === 'error' ? event : container);
  }
  const detail = extractErrorDetail(source)
    || extractErrorDetail(part.message)
    || extractErrorDetail(container.message)
    || extractErrorDetail(event.message)
    || 'agent reported an error event';
  const redacted = redactSecrets(detail, state.secrets || []).slice(0, 2000);
  if (redacted && state.errors[state.errors.length - 1] !== redacted) {
    state.errors.push(redacted);
  }
}

function handleLine(line, session, state) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let event;
  try {
    event = JSON.parse(trimmed);
  } catch {
    state.rawTextLines.push(trimmed);
    return;
  }
  handleJsonEvent(event, session, state);
}

function killSessionChild(session) {
  const child = session.child;
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform !== 'win32' && child.pid) {
      process.kill(-child.pid, 'SIGTERM');
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  if (session.killTimer) {
    clearTimeout(session.killTimer);
    session.killTimer = null;
  }
  const timer = setTimeout(() => {
    session.killTimer = null;
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }, 3000);
  timer.unref?.();
  session.killTimer = timer;
}

function logSessionStart(session) {
  console.log(`[session] start runId=${session.runId}`);
}

function logSessionFinish(session) {
  console.log(`[session] finish runId=${session.runId} status=${session.status}`
    + ` toolCalls=${session.toolCalls.length} outputLen=${(session.outputText || '').length}`);
}

function finalizeSession(session, state, code, signal, stderrText) {
  removeSessionFiles(session.workspace, session);
  if (session.killTimer) {
    clearTimeout(session.killTimer);
    session.killTimer = null;
  }
  if (session.finished) return;
  session.finished = true;
  session.child = null;
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }
  session.updatedAt = new Date().toISOString();
  if (session.cancelled) {
    session.status = 'CANCELLED';
    logSessionFinish(session);
    return;
  }
  const joined = state.textParts.join('\n');
  const rawOutput = joined || state.rawTextLines.join('\n');
  session.outputText = redactSecrets(
    extractAssistantOutputForAgent(session.agentId, rawOutput),
    state.secrets || [],
  );
  if (state.usage) session.tokenUsage = state.usage;
  const errorText = (state.errors || []).map((entry, index, all) =>
    all.length > 1 ? `[error ${index + 1}] ${entry}` : entry).join('; ');
  const stderrDetail = redactSecrets((stderrText || '').trim(), state.secrets || []).trim();
  const combined = [errorText, stderrDetail].filter(Boolean).join('\n');
  if ((state.errors && state.errors.length > 0)
    || session.timedOut
    || (code === 0 && !session.outputText && (stderrText || '').trim().length > 0)) {
    session.status = 'FAILED';
    session.errorMessage = redactSecrets(
      combined || stderrDetail || (session.timedOut
        ? `turn exceeded ${TURN_TIMEOUT_MS}ms without completing`
        : 'opencode failed with no output'),
      state.secrets || [],
    ).slice(0, 2000);
    logSessionFinish(session);
    return;
  }
  if (code === 0) {
    session.status = 'COMPLETED';
    session.errorMessage = null;
    logSessionFinish(session);
    return;
  }
  const fallback = `opencode exited with code ${code === null || code === undefined ? 'unknown' : code}${signal ? ` (${signal})` : ''}`;
  session.status = 'FAILED';
  session.errorMessage = redactSecrets(combined || fallback, state.secrets || []).slice(0, 2000);
  logSessionFinish(session);
}

function sessionView(session) {
  const secrets = session.secrets || [];
  const view = {
    runId: session.runId,
    status: session.status,
    outputText: redactSecrets(session.outputText || '', secrets),
    errorMessage: session.errorMessage
      ? redactSecrets(session.errorMessage, secrets)
      : null,
    toolCalls: session.toolCalls.map((call) => ({
      ...call,
      arguments: redactSecrets(call.arguments, secrets),
      result: redactSecrets(call.result, secrets),
    })),
    tokenUsage: session.tokenUsage || null,
  };
  if (session.orcaSessionId) view.orcaSessionId = session.orcaSessionId;
  return view;
}

function isTerminalSessionStatus(status) {
  return ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT'].includes(String(status || '').toUpperCase());
}

function evictOldTerminalSessions() {
  if (MAX_SESSIONS <= 0 || sessions.size <= MAX_SESSIONS) return;
  const candidates = [];
  for (const session of sessions.values()) {
    if (session.finished || isTerminalSessionStatus(session.status)) {
      candidates.push(session);
    }
  }
  candidates.sort((a, b) => {
    const aTime = Date.parse(a.startedAt || a.updatedAt || '') || 0;
    const bTime = Date.parse(b.startedAt || b.updatedAt || '') || 0;
    return aTime - bTime;
  });
  for (const candidate of candidates) {
    if (sessions.size <= MAX_SESSIONS) break;
    sessions.delete(candidate.runId);
  }
}

function stopSession(session) {
  if (!session) return;
  if (!session.finished && !isTerminalSessionStatus(session.status)) {
    session.status = 'CANCELLED';
    session.updatedAt = new Date().toISOString();
  }
  session.cancelled = true;
  session.finished = true;
  if (session.turnTimer) {
    clearTimeout(session.turnTimer);
    session.turnTimer = null;
  }
  killSessionChild(session);
}

async function handleStartSession(req, res) {
  const body = await readJson(req);
  if (body.runId === undefined || body.runId === null) {
    throw Object.assign(new Error('runId is required'), { statusCode: 400 });
  }
  const runId = validateId(String(body.runId), 'runId');
  let prompt = typeof body.prompt === 'string' ? body.prompt : '';
  const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : '';
  const persistentFolder = typeof body.persistentFolder === 'string' ? body.persistentFolder : null;
  const repoUrl = body.repoUrl === undefined || body.repoUrl === null ? null : body.repoUrl;
  const baseBranch = validateBaseBranch(body.baseBranch);
  const mcpUrl = typeof body.mcpUrl === 'string' ? body.mcpUrl : null;
  const llm = body.llm && typeof body.llm === 'object' && !Array.isArray(body.llm) ? body.llm : null;
  const apiUrl = deriveApiUrl(mcpUrl, typeof body.apiUrl === 'string' ? body.apiUrl : null);
  const workflowRunId = typeof body.workflowRunId === 'string' && body.workflowRunId.trim() !== ''
    ? body.workflowRunId.trim() : null;
  const nodeRunId = typeof body.nodeRunId === 'string' && body.nodeRunId.trim() !== ''
    ? body.nodeRunId.trim() : null;
  const orcaAgentId = optionalCliToken(body.orcaAgentId, 'orcaAgentId');
  const orcaModelId = optionalCliToken(body.orcaModelId, 'orcaModelId');
  const orcaEffort = optionalCliToken(body.orcaEffort, 'orcaEffort');
  const worktreeSelector = optionalCliToken(body.worktreeSelector, 'worktreeSelector');
  const nativeMode = Boolean(orcaAgentId) && body.useManagedLlm !== true;

  const existing = sessions.get(runId);
  if (existing && existing.status === 'RUNNING' && !existing.finished) {
    sendJson(res, 409, { error: 'session is already running', runId });
    return;
  }

  const { workspace, persistent } = workspaceFor(runId, persistentFolder);
  const state = createTurnState();
  if (llm && typeof llm.apiKey === 'string') state.secrets.push(llm.apiKey);
  const bodyQoderPat = body.env && typeof body.env === 'object'
    && typeof body.env.QODER_PERSONAL_ACCESS_TOKEN === 'string'
    ? body.env.QODER_PERSONAL_ACCESS_TOKEN.trim()
    : '';
  if (bodyQoderPat) state.secrets.push(bodyQoderPat);
  const envQoderPat = typeof process.env.QODER_PERSONAL_ACCESS_TOKEN === 'string'
    ? process.env.QODER_PERSONAL_ACCESS_TOKEN.trim()
    : '';
  if (envQoderPat) state.secrets.push(envQoderPat);
  const fileQoderPat = readQoderPatToken();
  if (typeof fileQoderPat === 'string' && fileQoderPat.trim() !== '') {
    state.secrets.push(fileQoderPat.trim());
  }
  const remoteMcpServers = normalizeRemoteMcpServerList(body.remoteMcpServers);
  for (const server of remoteMcpServers) {
    for (const [headerName, value] of Object.entries(server.headers)) {
      if (typeof value !== 'string' || value.length < 8) continue;
      if (!/auth|token|key|secret|cookie/i.test(headerName)) continue;
      state.secrets.push(value);
    }
  }

  const session = {
    runId,
    status: 'RUNNING',
    outputText: '',
    errorMessage: null,
    toolCalls: [],
    tokenUsage: null,
    workspace,
    persistent,
    persistentFolder: persistent ? persistentFolder : null,
    mode: nativeMode ? 'orca-native' : 'opencode',
    agentId: orcaAgentId || null,
    orcaSessionId: null,
    terminalMode: false,
    terminalHandle: null,
    terminalClosed: false,
    agentEnv: null,
    secrets: state.secrets,
    child: null,
    turnTimer: null,
    killTimer: null,
    timedOut: false,
    cancelled: false,
    finished: false,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  sessions.set(runId, session);
  evictOldTerminalSessions();
  logSessionStart(session);

  const agentEnv = buildAgentEnv(
    body.env,
    state.secrets,
    { apiUrl, workflowRunId, nodeRunId },
    { includeQoderPat: nativeMode && isQoderAgent(orcaAgentId) },
  );
  if (agentEnv.QODER_PERSONAL_ACCESS_TOKEN) {
    writeQoderPatEnv(agentEnv.QODER_PERSONAL_ACCESS_TOKEN);
    if (!modelsCache.data || !agentHasModels(modelsCache.data, 'qoder')) {
      modelsCache = { data: null, at: 0 };
    }
  }
  session.agentEnv = agentEnv;
  try {
    await ensureRepository(workspace, repoUrl, baseBranch, agentEnv, state.secrets);
  } catch (error) {
    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : 502;
    session.status = 'FAILED';
    session.finished = true;
    session.errorMessage = redactSecrets(error.message, state.secrets).slice(0, 2000);
    session.updatedAt = new Date().toISOString();
    logSessionFinish(session);
    sendJson(res, statusCode, { error: session.errorMessage, runId });
    return;
  }
  if (session.cancelled || session.finished) {
    removeSessionFiles(workspace, session);
    sendJson(res, 409, { error: 'session was cancelled before launch', runId });
    return;
  }

  if (nativeMode) await registerFolder(workspace, agentEnv);
  else registerFolder(workspace, agentEnv);
  if (agentEnv.GITHUB_TOKEN) {
    try {
      await runExecutable('gh', ['auth', 'setup-git'], {
        env: agentEnv,
        timeout: 10000,
      });
    } catch {
      console.warn(`[session] gh auth setup-git failed runId=${runId}`);
    }
  }
  if (session.cancelled || session.finished) {
    removeSessionFiles(workspace, session);
    sendJson(res, 409, { error: 'session was cancelled before launch', runId });
    return;
  }

  try {
    writeRunEnvFile(workspace, agentEnv);
  } catch (error) {
    removeSessionFiles(workspace, session);
    session.status = 'FAILED';
    session.finished = true;
    session.errorMessage = redactSecrets(error.message, state.secrets).slice(0, 2000);
    session.updatedAt = new Date().toISOString();
    logSessionFinish(session);
    sendJson(res, 500, { error: 'could not write run environment', runId });
    return;
  }

  if (nativeMode) {
    try {
      if (typeof systemPrompt === 'string' && systemPrompt.trim() !== '') {
        const promptPath = path.join(workspace, '.aria-system-prompt.md');
        assertNotSymlink(promptPath, '.aria-system-prompt.md');
        fs.writeFileSync(promptPath, systemPrompt, { mode: 0o600 });
      }
      if (isOpencodeAgent(orcaAgentId)) {
        try {
          writeOpencodeConfig(workspace, llm, mcpUrl, systemPrompt, remoteMcpServers);
        } catch (error) {
          console.warn(`[session] could not write opencode config runId=${runId}`);
        }
      }
      const materializedAttachments = materializeAttachments(workspace, body.attachments);
      const workspaceHint = attachmentWorkspaceHint(materializedAttachments);
      if (workspaceHint) {
        prompt = prompt ? `${prompt}\n\n${workspaceHint}` : workspaceHint;
      }
      const launch = await launchNativeAgent(session, state, {
        orcaAgentId,
        orcaModelId,
        orcaEffort,
        worktreeSelector,
        workspace,
        agentEnv,
        prompt: composeNativePrompt(systemPrompt, prompt),
      });
      if (session.cancelled || session.finished) {
        if (launch && launch.ok && launch.data) {
          const outcome = extractOrcaLaunchOutcome(launch.data);
          const cancelledSessionId = validateOrcaSessionId(outcome.sessionId);
          if (cancelledSessionId) {
            session.orcaSessionId = cancelledSessionId;
            session.terminalMode = outcome.terminal;
            if (outcome.terminal) session.terminalHandle = cancelledSessionId;
            await closeNativeTerminal(session);
          }
        }
        sendJson(res, 409, { error: 'session was cancelled before launch', runId });
        return;
      }
      if (!launch.ok || !launch.data) {
        const detail = launch.error ? `orca-ide agent launch failed: ${launch.error}` : 'orca-ide agent launch returned no session';
        finishNativeSession(session, state, 'FAILED', detail);
        sendJson(res, 502, { error: session.errorMessage, runId });
        return;
      }
      const { sessionId: rawSessionId, terminal } = extractOrcaLaunchOutcome(launch.data);
      const orcaSessionId = validateOrcaSessionId(rawSessionId);
      if (rawSessionId && !orcaSessionId) {
        finishNativeSession(session, state, 'FAILED', 'orca-ide agent launch returned an invalid session id');
        sendJson(res, 502, { error: session.errorMessage, runId });
        return;
      }
      if (!orcaSessionId) {
        finishNativeSession(session, state, 'FAILED', 'orca-ide agent launch returned no session id');
        sendJson(res, 502, { error: session.errorMessage, runId });
        return;
      }
      session.orcaSessionId = orcaSessionId;
      session.terminalMode = terminal;
      if (terminal) session.terminalHandle = orcaSessionId;
      session.updatedAt = new Date().toISOString();
      sendJson(res, 202, sessionView(session));
      pollNativeSession(session, state, {
        orcaSessionId,
        agentId: orcaAgentId,
        workspace,
        agentEnv,
        terminalMode: terminal,
      }).catch(() => {
        // polling failures are finalized inside pollNativeSession
      });
      return;
    } catch (error) {
      const detail = error && error.message ? error.message : 'orca agent launch failed';
      finishNativeSession(session, state, 'FAILED', detail);
      const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 500;
      sendJson(res, statusCode, { error: session.errorMessage, runId });
      return;
    }
  }

  let modelId = null;
  try {
    modelId = writeOpencodeConfig(workspace, llm, mcpUrl, systemPrompt, remoteMcpServers);
  } catch (error) {
    removeSessionFiles(workspace, session);
    session.status = 'FAILED';
    session.finished = true;
    session.errorMessage = redactSecrets(error.message, state.secrets).slice(0, 2000);
    session.updatedAt = new Date().toISOString();
    logSessionFinish(session);
    sendJson(res, 500, { error: 'could not write workspace configuration', runId });
    return;
  }

  let materializedAttachments = [];
  try {
    materializedAttachments = materializeAttachments(workspace, body.attachments);
  } catch {
    session.status = 'FAILED';
    session.finished = true;
    session.errorMessage = 'could not materialize attachments';
    session.updatedAt = new Date().toISOString();
    logSessionFinish(session);
    sendJson(res, 500, { error: 'could not materialize attachments', runId });
    return;
  }
  const workspaceHint = attachmentWorkspaceHint(materializedAttachments);
  if (workspaceHint) {
    prompt = prompt ? `${prompt}\n\n${workspaceHint}` : workspaceHint;
  }

  const args = ['run', '--format', 'json'];
  if (modelId) args.push('--model', `aria/${modelId}`);
  args.push(prompt);

  let child;
  try {
    child = spawn(OPENCODE_BIN, args, {
      cwd: workspace,
      env: agentEnv,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    finalizeSession(session, state, 1, null, error.message);
    sendJson(res, 202, sessionView(session));
    return;
  }
  session.child = child;
  const stderrLines = [];

  if (TURN_TIMEOUT_MS > 0) {
    session.turnTimer = setTimeout(() => {
      if (session.finished || session.cancelled) return;
      session.timedOut = true;
      state.errors.push(`turn exceeded ${TURN_TIMEOUT_MS}ms without completing`);
      console.warn(`[session] timeout runId=${runId} after ${TURN_TIMEOUT_MS}ms`);
      killSessionChild(session);
    }, TURN_TIMEOUT_MS);
    session.turnTimer.unref?.();
  }

  if (child.stdout) {
    const reader = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    reader.on('line', (line) => {
      try {
        handleLine(line, session, state);
      } catch {
        // a malformed line never kills the session
      }
    });
  }
  if (child.stderr) {
    const reader = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    reader.on('line', (line) => {
      if (line && stderrLines.length < 200) stderrLines.push(line);
    });
  }
  child.on('error', (error) => {
    finalizeSession(session, state, 1, null, error.message);
  });
  child.on('close', (code, signal) => {
    finalizeSession(session, state, code, signal, stderrLines.join('\n'));
  });

  sendJson(res, 202, sessionView(session));
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'invalid request URL' });
    return;
  }
  if (!authorized(req, url)) {
    const error = !BRIDGE_TOKEN && !ALLOW_INSECURE_LOCAL
      ? 'ORCA_BRIDGE_TOKEN is required unless ORCA_ALLOW_INSECURE_LOCAL=true'
      : 'unauthorized';
    sendJson(res, 401, { error });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    refreshOrcadReachable();
    sendJson(res, 200, {
      ok: true,
      orcadReachable,
      opencodeVersion: OPENCODE_VERSION,
      playwrightAvailable: PLAYWRIGHT_AVAILABLE,
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/capabilities') {
    await handleCapabilities(req, res, url);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/pair') {
    await handlePair(req, res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/monitor') {
    await handleMonitor(req, res);
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/api/v1/qoder/credential') {
    await handlePutQoderCredential(req, res);
    return;
  }

  if (req.method === 'DELETE' && url.pathname === '/api/v1/qoder/credential') {
    handleDeleteQoderCredential(req, res);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/v1/sessions') {
    await handleStartSession(req, res);
    return;
  }

  const match = url.pathname.match(/^\/api\/v1\/sessions\/([^/]+)(?:\/(stop))?$/);
  if (match) {
    let runId;
    try {
      runId = validateId(decodeURIComponent(match[1]), 'runId');
    } catch {
      sendJson(res, 400, { error: 'invalid runId' });
      return;
    }
    if (match[2] === 'stop' && req.method === 'POST') {
      const session = sessions.get(runId);
      if (session) {
        stopSession(session);
        await closeNativeTerminal(session);
        removeSessionFiles(session.workspace, session);
      }
      sendJson(res, 200, { stopped: true });
      return;
    }
    if (req.method === 'GET' && !match[2]) {
      const session = sessions.get(runId);
      if (!session) {
        sendJson(res, 404, { error: 'session not found', runId });
        return;
      }
      sendJson(res, 200, sessionView(session));
      return;
    }
    if (req.method === 'DELETE' && !match[2]) {
      const session = sessions.get(runId);
      if (session) {
        stopSession(session);
        await closeNativeTerminal(session);
        removeSessionFiles(session.workspace, session);
        sessions.delete(runId);
      }
      if (session && session.persistent) {
        sendJson(res, 200, { deleted: false, persistent: true, runId });
        return;
      }
      const target = path.resolve(RUNS_ROOT, runId);
      if (target.startsWith(RUNS_ROOT + path.sep) && fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
      sendJson(res, 200, { deleted: true, runId });
      return;
    }
  }

  sendJson(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = typeof error?.statusCode === 'number' ? error.statusCode : 500;
    const message = status >= 500 ? 'internal error' : (error?.message || 'bad request');
    if (!res.writableEnded) sendJson(res, status, { error: message });
  });
});

function shutdown() {
  shuttingDown = true;
  if (orcadRestartTimer) clearTimeout(orcadRestartTimer);
  for (const session of sessions.values()) {
    killSessionChild(session);
    void closeNativeTerminal(session);
    removeSessionFiles(session.workspace, session);
  }
  if (orcadChild) {
    try { orcadChild.kill('SIGTERM'); } catch { /* ignore */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}

if (isMainModule) {
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`orca-runtime control server listening on :${PORT}`);
  });
}
