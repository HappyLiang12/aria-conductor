import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const PORT = Number(process.env.ORCA_RUNTIME_PORT || 19478);
const ORCAD_PORT = Number(process.env.ORCAD_PORT || 19477);
const WORKSPACES_ROOT = path.resolve(process.env.ORCA_WORKSPACES_ROOT || '/orca-workspaces');
const RUNS_ROOT = path.join(WORKSPACES_ROOT, 'runs');
const BRIDGE_TOKEN = process.env.ORCA_BRIDGE_TOKEN || '';
const OPENCODE_BIN = process.env.OPENCODE_BIN || 'opencode';
const ORCA_IDE_BIN = process.env.ORCA_IDE_BIN || 'orca-ide';
const HOME_DIR = process.env.HOME || os.homedir();
const RUNTIME_CONFIG_PATH = process.env.ORCA_RUNTIME_CONFIG
  || path.join(HOME_DIR, '.config', 'orca', 'orca-runtime.json');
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

fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
fs.mkdirSync(RUNS_ROOT, { recursive: true });
fs.mkdirSync(path.join(WORKSPACES_ROOT, 'aria-main'), { recursive: true });
fs.mkdirSync(path.dirname(RUNTIME_CONFIG_PATH), { recursive: true });

const OPENCODE_VERSION = detectOpencodeVersion();
const PLAYWRIGHT_AVAILABLE = detectPlaywright();
let orcadChild = null;
let orcadReachable = false;
let orcadRestartTimer = null;
let shuttingDown = false;

const sessions = new Map();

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
  for (const name of ['PLAYWRIGHT_BROWSERS_PATH', 'NODE_PATH', 'TMPDIR', 'SSL_CERT_FILE']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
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
writeAskpassScript();

function redactSecrets(text, secrets) {
  if (!text) return text;
  let redacted = String(text);
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      redacted = redacted.split(secret).join('[REDACTED]');
    }
  }
  return redacted;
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
  child.on('error', () => {
    if (orcadChild === child) orcadChild = null;
    scheduleOrcadRestart();
  });
  if (child.stderr) {
    child.stderr.on('data', () => {
      // stderr may carry diagnostics; never log it verbatim or as a stream.
    });
  }
  child.on('exit', () => {
    if (orcadChild === child) orcadChild = null;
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

refreshOrcadReachable();
startOrcadSupervisor();
setInterval(refreshOrcadReachable, 2000).unref?.();

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function authorized(req, url) {
  if (!BRIDGE_TOKEN) return true;
  if (!url.pathname.startsWith('/api/')) return true;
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

async function ensureRepository(workspace, repoUrl, baseBranch, agentEnv, secrets) {
  if (typeof repoUrl !== 'string' || repoUrl.trim() === '') return;
  if (fs.existsSync(path.join(workspace, '.git'))) return;
  const args = ['clone', '--depth', '1'];
  if (typeof baseBranch === 'string' && baseBranch.trim() !== '') {
    args.push('--branch', baseBranch.trim());
  }
  args.push(repoUrl.trim(), workspace);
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
  if (!orcadReachable) return;
  execFile(ORCA_IDE_BIN, ['project', 'setup-existing-folder', workspace], {
    cwd: workspace,
    env: agentEnv,
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  }, () => {
    // orcad registration is best-effort; a failure must not block the turn.
  });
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
      const target = path.resolve(directory, filename);
      if (!target.startsWith(directory + path.sep)) continue;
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

function writeOpencodeConfig(workspace, llm, mcpUrl, systemPrompt, remoteMcpServers) {
  const config = { $schema: 'https://opencode.ai/config.json' };
  const modelId = llm && typeof llm.model === 'string' && llm.model.trim()
    ? llm.model.trim() : null;
  if (llm && typeof llm === 'object' && (llm.baseUrl || llm.model)) {
    const providerId = 'aria';
    const effectiveModel = modelId || 'default';
    const options = {};
    if (typeof llm.baseUrl === 'string' && llm.baseUrl.trim()) options.baseURL = llm.baseUrl.trim();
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
    fs.writeFileSync(path.join(workspace, instructionsFile), systemPrompt, { mode: 0o600 });
    config.instructions = [instructionsFile];
  }
  config.permission = {
    ...(config.permission && typeof config.permission === 'object' ? config.permission : {}),
    external_directory: 'allow',
  };
  fs.writeFileSync(path.join(workspace, 'opencode.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
  return modelId;
}

function buildAgentEnv(providedEnv, secrets, uploadContext) {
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
  const existingIndex = state.toolIndex.get(entry.id);
  if (existingIndex === undefined) {
    session.toolCalls.push(entry);
    state.toolIndex.set(entry.id, session.toolCalls.length - 1);
    return;
  }
  const existing = session.toolCalls[existingIndex];
  existing.toolName = entry.toolName || existing.toolName;
  existing.arguments = entry.arguments !== null ? entry.arguments : existing.arguments;
  existing.result = entry.result !== null ? entry.result : existing.result;
  existing.status = entry.status || existing.status;
  existing.createdAt = existing.createdAt || entry.createdAt;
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
  const timer = setTimeout(() => {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }, 3000);
  timer.unref?.();
}

function logSessionStart(session) {
  console.log(`[session] start runId=${session.runId}`);
}

function logSessionFinish(session) {
  console.log(`[session] finish runId=${session.runId} status=${session.status}`
    + ` toolCalls=${session.toolCalls.length} outputLen=${(session.outputText || '').length}`);
}

function finalizeSession(session, state, code, signal, stderrText) {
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
  session.outputText = joined || state.rawTextLines.join('\n');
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
  return {
    runId: session.runId,
    status: session.status,
    outputText: session.outputText || '',
    errorMessage: session.errorMessage || null,
    toolCalls: session.toolCalls,
    tokenUsage: session.tokenUsage || null,
  };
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
  const repoUrl = typeof body.repoUrl === 'string' ? body.repoUrl : null;
  const baseBranch = typeof body.baseBranch === 'string' ? body.baseBranch : null;
  const mcpUrl = typeof body.mcpUrl === 'string' ? body.mcpUrl : null;
  const llm = body.llm && typeof body.llm === 'object' && !Array.isArray(body.llm) ? body.llm : null;
  const apiUrl = deriveApiUrl(mcpUrl, typeof body.apiUrl === 'string' ? body.apiUrl : null);
  const workflowRunId = typeof body.workflowRunId === 'string' && body.workflowRunId.trim() !== ''
    ? body.workflowRunId.trim() : null;
  const nodeRunId = typeof body.nodeRunId === 'string' && body.nodeRunId.trim() !== ''
    ? body.nodeRunId.trim() : null;

  const existing = sessions.get(runId);
  if (existing && existing.status === 'RUNNING' && !existing.finished) {
    sendJson(res, 409, { error: 'session is already running', runId });
    return;
  }

  const { workspace, persistent } = workspaceFor(runId, persistentFolder);
  const state = createTurnState();
  if (llm && typeof llm.apiKey === 'string') state.secrets.push(llm.apiKey);
  const remoteMcpServers = normalizeRemoteMcpServerList(body.remoteMcpServers);
  for (const server of remoteMcpServers) {
    for (const value of Object.values(server.headers)) state.secrets.push(value);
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
    child: null,
    turnTimer: null,
    timedOut: false,
    cancelled: false,
    finished: false,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  sessions.set(runId, session);
  logSessionStart(session);

  const agentEnv = buildAgentEnv(body.env, state.secrets, { apiUrl, workflowRunId, nodeRunId });
  try {
    await ensureRepository(workspace, repoUrl, baseBranch, agentEnv, state.secrets);
  } catch (error) {
    session.status = 'FAILED';
    session.finished = true;
    session.errorMessage = redactSecrets(error.message, state.secrets).slice(0, 2000);
    session.updatedAt = new Date().toISOString();
    logSessionFinish(session);
    sendJson(res, 502, { error: session.errorMessage, runId });
    return;
  }

  registerFolder(workspace, agentEnv);
  if (agentEnv.GITHUB_TOKEN) {
    execFile('gh', ['auth', 'setup-git'], { env: agentEnv, timeout: 10000 }, () => {
      // best-effort helper setup; GIT_ASKPASS still covers git credential prompts.
    });
  }

  let modelId = null;
  try {
    modelId = writeOpencodeConfig(workspace, llm, mcpUrl, systemPrompt, remoteMcpServers);
  } catch (error) {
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
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (!authorized(req, url)) {
    sendJson(res, 401, { error: 'unauthorized' });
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
        session.cancelled = true;
        session.status = 'CANCELLED';
        session.finished = true;
        session.updatedAt = new Date().toISOString();
        if (session.turnTimer) {
          clearTimeout(session.turnTimer);
          session.turnTimer = null;
        }
        killSessionChild(session);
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
        session.cancelled = true;
        session.finished = true;
        if (session.turnTimer) {
          clearTimeout(session.turnTimer);
          session.turnTimer = null;
        }
        killSessionChild(session);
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
  }
  if (orcadChild) {
    try { orcadChild.kill('SIGTERM'); } catch { /* ignore */ }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref?.();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`orca-runtime control server listening on :${PORT}`);
});
