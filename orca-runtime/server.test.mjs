import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  reclaimStaleOrcadLock,
  updateQoderSettingsModel,
  rewriteLoopbackForContainer,
  composeNativePrompt,
  extractOpencodeAssistantOutput,
} from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, 'server.mjs');
const WRAPPER_PATH = path.join(__dirname, 'aria-cli-wrap');
const execFileAsync = promisify(execFile);

const FAKE_ORCA_IDE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const FLAGS = __FAKE_FLAGS__;
const args = process.argv.slice(2);
const logFile = __FAKE_LOG__;
if (logFile) fs.appendFileSync(logFile, JSON.stringify(args) + '\\n');

function print(value) {
  process.stdout.write(JSON.stringify(value) + '\\n');
  process.exit(0);
}
function fail(message, code) {
  if (message) process.stderr.write(String(message) + '\\n');
  process.exit(code || 1);
}
function failJson(code, message) {
  process.stdout.write(JSON.stringify({ ok: false, error: { code, message } }) + '\\n');
  process.exit(1);
}
const WORKTREE_PREFIXES = ['path:', 'id:', 'identity:', 'folder:', 'name:', 'branch:', 'issue:'];
function validWorktreeSelector(value) {
  if (!value) return false;
  if (value === 'active' || value === 'current') return true;
  return WORKTREE_PREFIXES.some((prefix) => value.startsWith(prefix));
}
function nextCount(name) {
  const file = path.join(__FAKE_STATE__, name);
  let n = 0;
  try { n = Number(fs.readFileSync(file, 'utf8')) || 0; } catch {}
  n += 1;
  fs.writeFileSync(file, String(n));
  return n;
}
function valueAfter(flag) {
  const index = args.indexOf(flag);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : null;
}

function main() {
  if (args[0] === 'serve') {
    setInterval(() => {}, 1000);
    return;
  }
  if (args[0] === '--version') {
    process.stdout.write('1.4.318\\n');
    return;
  }
  if (args[0] === 'status' && args[1] === '--json') {
    if (FLAGS.FAKE_STATUS === 'fail') fail('status boom');
    print({ version: '1.4.318', runtimeState: 'running' });
  }
  if (args[0] === 'agent' && args[1] === 'installed') {
    if (FLAGS.FAKE_INSTALLED === 'fail') fail('installed boom');
    print({ agents: [{ id: 'opencode', name: 'OpenCode' }, { id: 'qoder', name: 'Qoder' }] });
  }
  if (args[0] === 'agent' && args[1] === 'models') {
    const agent = valueAfter('--agent');
    if (!agent) {
      if (FLAGS.FAKE_GLOBAL_MODELS === 'present') {
        print({ ok: true, result: { modelsByAgent: { opencode: [{ id: 'oc-model-1' }], qoder: [] } } });
      }
      print({ ok: true, result: { modelsByAgent: { opencode: [], qoder: [] } } });
    }
    if (agent === 'qoder') {
      if (FLAGS.FAKE_QODER_MODELS === 'fail') fail('models boom');
      if (FLAGS.FAKE_QODER_MODELS === 'empty') {
        print({ ok: true, result: { agent: 'qoder', origin: 'probe', models: [] } });
      }
      print({ ok: true, result: { agent: 'qoder', origin: 'probe', models: [{ id: 'qoder-efficient' }] } });
    }
    print({ ok: true, result: { agent, origin: 'probe', models: [{ id: 'oc-model-1' }] } });
  }
  if (args[0] === 'worktree' && args[1] === 'list') {
    if (FLAGS.FAKE_WORKTREE_LIST === 'fail') fail('worktree list boom');
    print({ worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }] });
  }
  if (args[0] === 'pair' && args[1] === 'devices') {
    if (FLAGS.FAKE_DEVICES === 'fail') fail('devices boom');
    print({ devices: [
      { id: 'dev-1', token: 'DEVICE_TOKEN_SECRET' },
      { id: 'dev-2', key: 'DEVICE_KEY_SECRET' },
    ] });
  }
  if (args[0] === 'pair' && args[1] === '--address') {
    const address = valueAfter('--address');
    if (address && address.startsWith('failpair')) {
      process.stderr.write('pairing failed url=orca://pair/STDERR_SECRET_CODE qr=STDERR_QR_SECRET\\n');
      process.exit(1);
    }
    print({
      endpoint: address,
      scope: args.includes('--mobile') ? 'mobile' : 'desktop',
      url: 'orca://pair/PAIR_CODE_SECRET',
      qr: 'QR_DATA_SECRET',
    });
  }
  if (args[0] === 'repo' && args[1] === 'add') {
    print({ ok: true });
  }
  if (args[0] === 'worktree' && args[1] === 'ps') {
    print({ ok: true, result: { worktrees: [{ id: 'proc-1' }] } });
  }
  if (args[0] === 'agent' && args[1] === 'list') {
    if (FLAGS.FAKE_MONITOR === 'partial') {
      process.stderr.write('agent list secret=MONITOR_STDERR_SECRET\\n');
      process.exit(1);
    }
    if (FLAGS.FAKE_NATIVE === '1') {
      if (FLAGS.FAKE_TERMINAL_ENTRY === '1') {
        const count = nextCount('agent-list-count');
        const messageAfter = Number(FLAGS.FAKE_TERMINAL_MESSAGE_AFTER || '1');
        const lastAssistantMessage = count >= messageAfter && FLAGS.FAKE_TERMINAL_LAST_MESSAGE !== undefined
          ? FLAGS.FAKE_TERMINAL_LAST_MESSAGE
          : null;
        let launchWorkspace = null;
        try {
          launchWorkspace = fs.readFileSync(path.join(__FAKE_STATE__, 'launch-workspace'), 'utf8');
        } catch {}
        if (FLAGS.FAKE_TERMINAL_SIBLINGS === '1') {
          const now = Date.now();
          const worktreeId = launchWorkspace ? 'host::' + launchWorkspace : undefined;
          const workspace = launchWorkspace ? path.basename(launchWorkspace) : undefined;
          print({
            ok: true,
            result: {
              agents: [
                {
                  orcaSessionId: 'uuid-older',
                  kind: 'terminal',
                  agent: FLAGS.FAKE_TERMINAL_AGENT || 'qoder',
                  state: 'done',
                  worktreeId,
                  workspace,
                  lastAssistantMessage: 'STALE-OLDER-MSG',
                  updatedAt: new Date(now - 1000).toISOString(),
                },
                {
                  orcaSessionId: 'uuid-newer',
                  kind: 'terminal',
                  agent: FLAGS.FAKE_TERMINAL_AGENT || 'qoder',
                  state: 'running',
                  worktreeId,
                  workspace,
                  updatedAt: new Date(now).toISOString(),
                },
              ],
            },
          });
        }
        print({
          ok: true,
          result: {
            agents: [{
              orcaSessionId: FLAGS.FAKE_TERMINAL_SESSION_ID || 'uuid-999',
              kind: 'terminal',
              agent: FLAGS.FAKE_TERMINAL_AGENT || 'qoder',
              state: FLAGS.FAKE_TERMINAL_STATE || 'done',
              worktreeId: FLAGS.FAKE_TERMINAL_WORKTREE_ID || (launchWorkspace ? 'host::' + launchWorkspace : undefined),
              workspace: FLAGS.FAKE_TERMINAL_WORKSPACE || (launchWorkspace ? path.basename(launchWorkspace) : undefined),
              lastAssistantMessage,
              updatedAt: Number(FLAGS.FAKE_TERMINAL_UPDATED_AT || Date.now()),
            }],
          },
        });
      }
      const sessionId = FLAGS.FAKE_SESSION_ID || 'orca-sess-1';
      const completeAfter = Number(FLAGS.FAKE_NATIVE_COMPLETE_AFTER || '2');
      const count = nextCount('agent-list-count');
      const blipAt = Number(FLAGS.FAKE_NATIVE_BLIP_AT || '0');
      const blipLength = Number(FLAGS.FAKE_NATIVE_BLIP_LENGTH || '0');
      if (blipAt > 0 && count >= blipAt && count < blipAt + blipLength) {
        print({ ok: true, result: { agents: [] } });
      }
      const status = count >= completeAfter ? 'completed' : 'running';
      print({ ok: true, result: { agents: [{ id: sessionId, agentId: FLAGS.FAKE_AGENT_ID || 'opencode', status }] } });
    }
    print({ ok: true, result: { agents: [] } });
  }
  if (args[0] === 'agent' && args[1] === 'show') {
    fail('not found');
  }
  if (args[0] === 'agent' && args[1] === 'launch') {
    if (process.env.QODER_PERSONAL_ACCESS_TOKEN) {
      try { fs.writeFileSync(path.join(__FAKE_STATE__, 'qoder-pat-env'), '1'); } catch {}
    }
    const worktree = valueAfter('--worktree');
    if (!validWorktreeSelector(worktree)) {
      failJson('invalid_argument', 'worktree requires a selector prefix');
    }
    if (worktree && worktree.startsWith('path:')) {
      fs.writeFileSync(path.join(__FAKE_STATE__, 'launch-workspace'), worktree.slice('path:'.length));
    }
    if (args.includes('--effort') && !args.includes('--model')) {
      failJson('invalid_argument', '--effort requires --model');
    }
    if (FLAGS.FAKE_MODEL_FLAG_INVALID_ARGUMENT === '1' && (args.includes('--model') || args.includes('--effort'))) {
      failJson('invalid_argument', 'this agent does not support launch-time model selection; omit --model');
    }
    if (FLAGS.FAKE_LAUNCH === 'fail') {
      process.stderr.write('launch failed secret=LAUNCH_STDERR_SECRET\\n');
      process.exit(1);
    }
    if (FLAGS.FAKE_LAUNCH_JSON_ERROR === '1') {
      failJson('auth_failed', 'bad credentials secret=JSON_SECRET_TOKEN');
    }
    if (FLAGS.FAKE_CAPABILITY_UNSUPPORTED === '1' && (args.includes('--model') || args.includes('--effort'))) {
      failJson('capability_unsupported', 'OpenCode cannot safely start with a chosen model on this version. Update OpenCode to a supported release, or omit the model choice.');
    }
    const handle = FLAGS.FAKE_SESSION_ID || 'orca-sess-1';
    print({
      id: 'rpc-launch-uuid',
      ok: true,
      result: {
        outcome: {
          kind: FLAGS.FAKE_LAUNCH_NON_TERMINAL === '1' ? 'chat' : 'terminal',
          handle,
          paneKey: 'pane-1',
        },
        worktreeId: 'repo-1::' + worktree,
        receipt: { mode: 'terminal' },
        prompt: { delivery: 'submit', outcome: 'handed-to-terminal' },
        operationId: 'op-1',
      },
    });
  }
  if (args[0] === 'agent' && args[1] === 'read') {
    if (FLAGS.FAKE_AGENT_ID === 'qoder') fail('agent read should not be used for qoder');
    if (FLAGS.FAKE_NATIVE !== '1') fail('not found');
    print({
      output: 'native assistant text',
      tools: [{ id: 'tool-1', name: 'bash', state: 'completed', input: 'ls', output: 'ok' }],
      usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
    });
  }
  if (args[0] === 'terminal' && args[1] === 'read') {
    const handle = valueAfter('--terminal');
    if (!handle) failJson('invalid_argument', 'terminal read requires --terminal <handle>');
    if (args.includes('--id')) failJson('invalid_argument', 'terminal read does not accept --id');
    if (FLAGS.FAKE_NATIVE !== '1') fail('not found');
    const screen = args.includes('--screen');
    if (screen && FLAGS.FAKE_SCREEN === 'unsupported') {
      failJson('unsupported_flag', 'terminal read --screen is not supported by this orca-ide');
    }
    const completeAfter = Number(FLAGS.FAKE_NATIVE_COMPLETE_AFTER || '2');
    const count = nextCount('terminal-read-count');
    const status = count >= completeAfter ? 'exited' : 'running';
    let tail;
    const script = !screen && FLAGS.FAKE_TERMINAL_SCROLLBACK
      ? FLAGS.FAKE_TERMINAL_SCROLLBACK
      : FLAGS.FAKE_TERMINAL_SCRIPT;
    if (script) {
      const frames = JSON.parse(script);
      const frame = frames.length ? frames[Math.min(count - 1, frames.length - 1)] : '';
      tail = String(frame).split('\\n');
    } else {
      const text = FLAGS.FAKE_AGENT_ID === 'qoder' ? 'qoder terminal text' : 'native assistant text';
      tail = [text];
    }
    print({
      ok: true,
      result: {
        terminal: {
          handle,
          status,
          source: screen ? 'screen' : 'stream',
          tail,
          nextCursor: 'cursor-' + count,
        },
      },
    });
  }
  if (args[0] === 'terminal' && args[1] === 'send') {
    const positional = args[2] && !args[2].startsWith('--') ? args[2] : null;
    const handle = valueAfter('--terminal');
    if (positional || !handle) {
      failJson('invalid_argument', 'terminal send requires --terminal <handle>');
    }
    if (FLAGS.FAKE_TRUST_SEND_FAIL === '1') {
      failJson('send_failed', 'failed to send');
    }
    print({ ok: true, result: { sent: true, handle } });
  }
  if (args[0] === 'terminal' && args[1] === 'close') {
    const positional = args[2] && !args[2].startsWith('--') ? args[2] : null;
    const handle = valueAfter('--terminal');
    if (positional || !handle) {
      failJson('invalid_argument', 'terminal close requires --terminal <handle>');
    }
    const failTimes = Number(FLAGS.FAKE_CLOSE_FAIL_TIMES || '0');
    if (failTimes > 0) {
      const closeCount = nextCount('terminal-close-fail-count');
      if (closeCount <= failTimes) {
        failJson('close_failed', 'terminal close failed');
      }
    }
    print({ ok: true, result: { closed: true, handle } });
  }
  if (args[0] === 'orchestration' && args[1] === 'worker-list') {
    if (FLAGS.FAKE_MONITOR === 'partial') {
      process.stdout.write('not-json\\n');
      process.exit(0);
    }
    print({ ok: true, result: { workers: [] } });
  }
  if (args[0] === 'diagnostics' && args[1] === 'memory') {
    print({
      ok: true,
      result: {
        app: {
          main: { cpu: 0, memory: 0 },
          renderer: { cpu: 0, memory: 0 },
          other: { cpu: 0, memory: 83206144 },
          cpu: 0,
          memory: 83206144,
          history: [],
        },
      },
    });
  }
  fail('unhandled fake orca-ide command: ' + args.join(' '));
}
main();
`;

const FAKE_OPENCODE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('99.0.0\\n');
  process.exit(0);
}
const report = { args, hasQoderPat: Boolean(process.env.QODER_PERSONAL_ACCESS_TOKEN) };
try {
  const file = path.resolve(process.cwd(), '.aria-run-env.json');
  const raw = fs.readFileSync(file, 'utf8');
  const stat = fs.statSync(file);
  report.envFile = { mode: stat.mode & 0o777, data: JSON.parse(raw) };
} catch (error) {
  report.envFile = { error: String((error && error.code) || error) };
}
if (args.includes('stay-alive')) {
  setInterval(() => {}, 1000);
  return;
}
function promptWithSecret(prefix) {
  const arg = args.find((value) => typeof value === 'string' && value.startsWith(prefix));
  if (!arg) return null;
  const marker = 'secret=';
  const index = arg.indexOf(marker);
  return index >= 0 ? arg.slice(index + marker.length) : null;
}
if (args.some((arg) => typeof arg === 'string' && arg.startsWith('emit-qoder-pat'))) {
  const pat = process.env.QODER_PERSONAL_ACCESS_TOKEN || promptWithSecret('emit-qoder-pat') || 'missing-pat';
  process.stdout.write(JSON.stringify({ type: 'text', text: 'leaked ' + pat }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'tool',
    toolName: 'bash',
    arguments: { command: 'echo ' + pat },
    result: 'result ' + pat,
    status: 'completed',
  }) + '\\n');
  process.exit(0);
}
if (args.some((arg) => typeof arg === 'string' && arg.startsWith('fail-qoder-pat'))) {
  const pat = process.env.QODER_PERSONAL_ACCESS_TOKEN || promptWithSecret('fail-qoder-pat') || 'missing-pat';
  process.stderr.write('failure ' + pat + '\\n');
  process.exit(1);
}
if (args.some((arg) => typeof arg === 'string' && arg.startsWith('emit-secret-events'))) {
  process.stdout.write(JSON.stringify({
    type: 'text',
    text: 'leaked SECRET_REDACT_TOKEN_ABC123 and header Basic dXNlcjpwYXNz',
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'tool',
    toolName: 'bash',
    arguments: { command: 'curl -H "Basic dXNlcjpwYXNz" -d SECRET_REDACT_TOKEN_ABC123' },
    result: 'SECRET_REDACT_TOKEN_ABC123 output Basic dXNlcjpwYXNz',
    status: 'completed',
  }) + '\\n');
  process.exit(0);
}
if (args.some((arg) => typeof arg === 'string' && arg.startsWith('emit-json-secrets'))) {
  process.stdout.write(JSON.stringify({
    type: 'text',
    text: '{"apiKey": "JSON_QUOTED_SECRET_42", "token": "TOKEN_QUOTED_SECRET_42", "url": "https://alice:URL_PASSWORD_SECRET_42@example.com/repo", "env": "prod"}',
  }) + '\\n');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ type: 'text', text: JSON.stringify(report) }) + '\\n');
process.exit(0);
`;

const FAKE_QODERCLI = `#!/usr/bin/env node
const fs = require('fs');

const FLAGS = __FAKE_FLAGS__;
const args = process.argv.slice(2);
const logFile = __FAKE_QODERCLI_LOG__;
if (logFile) {
  fs.appendFileSync(logFile, JSON.stringify({
    args,
    hasPat: Boolean(process.env.QODER_PERSONAL_ACCESS_TOKEN),
  }) + '\\n');
}
if (FLAGS.FAKE_QODERCLI_HANG === '1') {
  setTimeout(() => {}, 60000);
  return;
}
if (FLAGS.FAKE_QODERCLI_FAIL === '1') {
  process.stderr.write('qodercli list models failed\\n');
  process.exit(1);
}
if (args[0] === '--list-models') {
  const out = FLAGS.FAKE_QODERCLI_OUTPUT !== undefined
    ? FLAGS.FAKE_QODERCLI_OUTPUT
    : 'qoder-efficient\\nqoder-performance\\n';
  process.stdout.write(out);
  process.exit(0);
}
process.exit(0);
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(30);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

async function startRuntime(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orca-test-'));
  const workspacesRoot = path.join(root, 'workspaces');
  const home = path.join(root, 'home');
  const fakeBin = path.join(root, 'fake-bin');
  const stateDir = path.join(root, 'state');
  const logPath = path.join(root, 'fake-orca.log');
  const runtimeConfig = path.join(home, '.config', 'orca', 'orca-runtime.json');
  fs.mkdirSync(workspacesRoot, { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.dirname(runtimeConfig), { recursive: true });
  fs.writeFileSync(runtimeConfig, JSON.stringify({ reachable: true }));
  const fakeFlags = {};
  for (const [key, value] of Object.entries(options.env || {})) {
    if (key.startsWith('FAKE_')) fakeFlags[key] = value;
  }
  const fakeOrcaIde = FAKE_ORCA_IDE
    .replaceAll('__FAKE_FLAGS__', () => JSON.stringify(fakeFlags))
    .replaceAll('__FAKE_LOG__', () => JSON.stringify(logPath))
    .replaceAll('__FAKE_STATE__', () => JSON.stringify(stateDir));
  fs.writeFileSync(path.join(fakeBin, 'orca-ide'), fakeOrcaIde, { mode: 0o755 });
  fs.writeFileSync(path.join(fakeBin, 'opencode'), FAKE_OPENCODE, { mode: 0o755 });
  const qoderCliLogPath = path.join(root, 'fake-qodercli.log');
  const fakeQoderCli = FAKE_QODERCLI
    .replaceAll('__FAKE_FLAGS__', () => JSON.stringify(fakeFlags))
    .replaceAll('__FAKE_QODERCLI_LOG__', () => JSON.stringify(qoderCliLogPath));
  fs.writeFileSync(path.join(fakeBin, 'qodercli'), fakeQoderCli, { mode: 0o755 });

  const port = await freePort();
  const token = options.token === undefined ? 'bridge-secret' : options.token;
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
    ORCA_RUNTIME_PORT: String(port),
    ORCA_WORKSPACES_ROOT: workspacesRoot,
    ORCA_RUNTIME_CONFIG: runtimeConfig,
    ORCA_IDE_BIN: path.join(fakeBin, 'orca-ide'),
    OPENCODE_BIN: path.join(fakeBin, 'opencode'),
    QODERCLI_BIN: path.join(fakeBin, 'qodercli'),
    ORCA_BRIDGE_TOKEN: token,
    ORCA_NATIVE_POLL_MS: '25',
    FAKE_ORCA_LOG: logPath,
    FAKE_ORCA_STATE_DIR: stateDir,
    ...(options.env || {}),
  };
  if (options.pairingAddress === undefined) env.ORCA_PAIRING_ADDRESS = '100.122.154.65';
  else if (options.pairingAddress !== null) env.ORCA_PAIRING_ADDRESS = options.pairingAddress;

  const child = spawn(process.execPath, [SERVER_PATH], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let exited = false;
  child.stdout.on('data', (chunk) => { stdout += String(chunk); });
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  child.on('exit', () => { exited = true; });

  t.after(async () => {
    if (!exited) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* gone */ }
          resolve();
        }, 1500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitFor(async () => {
    if (exited) throw new Error(`server exited early: ${stderr || stdout}`);
    const response = await fetch(`${baseUrl}/health`);
    return response.ok;
  }, 8000, 'server health');

  const request = async (method, urlPath, body, options2 = {}) => {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token && options2.auth !== false) headers.Authorization = `Bearer ${token}`;
    if (options2.headers) Object.assign(headers, options2.headers);
    const response = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non JSON */ }
    return { status: response.status, text, json };
  };

  const readLog = () => {
    if (!fs.existsSync(logPath)) return [];
    return fs.readFileSync(logPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  };

  const readQoderCliLog = () => {
    if (!fs.existsSync(qoderCliLogPath)) return [];
    return fs.readFileSync(qoderCliLogPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  };

  const workspaceFor = (runId, persistentFolder) => persistentFolder
    ? path.join(workspacesRoot, persistentFolder)
    : path.join(workspacesRoot, 'runs', runId);

  return {
    port,
    token,
    root,
    workspacesRoot,
    home,
    stateDir,
    logPath,
    qoderCliLogPath,
    request,
    readLog,
    readQoderCliLog,
    workspaceFor,
    child,
    logs: () => ({ stdout, stderr }),
    baseUrl,
  };
}

test('aria-cli-wrap exports strictly allowlisted per-run env keys from cwd file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-cli-wrap-test-'));
  try {
    fs.writeFileSync(path.join(dir, '.aria-run-env.json'), JSON.stringify({
      GITHUB_TOKEN: "tok'quote",
      GH_TOKEN: 'gh-token',
      QODER_PERSONAL_ACCESS_TOKEN: 'qoder-pat-token',
      GIT_ASKPASS: '/tmp/askpass.sh',
      GIT_TERMINAL_PROMPT: '0',
      PATH: '/evil/bin',
      LD_PRELOAD: '/tmp/evil.so',
      NODE_OPTIONS: '--require /tmp/evil.js',
      BASH_ENV: '/tmp/evil.sh',
      ENV: '/tmp/evil.env',
      ARIA_API_URL: 'http://aria-backend:8080',
      ARIA_WORKFLOW_RUN_ID: 'wf-1',
      ARIA_NODE_RUN_ID: 'node-1',
      UNRELATED: 'must-not-export',
    }), { mode: 0o600 });
    const script = `
      const out = {};
      for (const key of [
        'GITHUB_TOKEN','GH_TOKEN','QODER_PERSONAL_ACCESS_TOKEN','GIT_ASKPASS',
        'GIT_TERMINAL_PROMPT','PATH','LD_PRELOAD','NODE_OPTIONS','BASH_ENV','ENV',
        'ARIA_API_URL','ARIA_WORKFLOW_RUN_ID','ARIA_NODE_RUN_ID','UNRELATED'
      ]) {
        out[key] = process.env[key] === undefined ? null : process.env[key];
      }
      process.stdout.write(JSON.stringify(out));
    `;
    const { stdout, stderr } = await execFileAsync(
      WRAPPER_PATH,
      [process.execPath, '-e', script],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || os.tmpdir() } },
    );
    assert.equal(stderr, '');
    const exported = JSON.parse(stdout);
    assert.equal(exported.GITHUB_TOKEN, "tok'quote");
    assert.equal(exported.GH_TOKEN, 'gh-token');
    assert.equal(exported.QODER_PERSONAL_ACCESS_TOKEN, 'qoder-pat-token');
    assert.equal(exported.ARIA_API_URL, 'http://aria-backend:8080');
    assert.equal(exported.ARIA_WORKFLOW_RUN_ID, 'wf-1');
    assert.equal(exported.ARIA_NODE_RUN_ID, 'node-1');
    assert.equal(exported.GIT_ASKPASS, null);
    assert.equal(exported.GIT_TERMINAL_PROMPT, null);
    assert.notEqual(exported.PATH, '/evil/bin');
    assert.equal(exported.LD_PRELOAD, null);
    assert.equal(exported.NODE_OPTIONS, null);
    assert.equal(exported.BASH_ENV, null);
    assert.equal(exported.ENV, null);
    assert.equal(exported.UNRELATED, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('aria-cli-wrap refuses to read a symlinked .aria-run-env.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-cli-wrap-symlink-'));
  const victim = path.join(os.tmpdir(), `aria-cli-wrap-victim-${process.pid}-${Date.now()}.json`);
  try {
    fs.writeFileSync(victim, JSON.stringify({ GITHUB_TOKEN: 'symlink-secret' }));
    fs.symlinkSync(victim, path.join(dir, '.aria-run-env.json'));
    const script = 'process.stdout.write(JSON.stringify({ v: process.env.GITHUB_TOKEN === undefined ? null : process.env.GITHUB_TOKEN }))';
    const { stdout } = await execFileAsync(
      WRAPPER_PATH,
      [process.execPath, '-e', script],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || os.tmpdir() } },
    );
    assert.equal(JSON.parse(stdout).v, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(victim, { force: true });
  }
});

test('GET /capabilities returns discovery data, redacts device secrets and caches models', async (t) => {
  const runtime = await startRuntime(t);
  const unauth = await runtime.request('GET', '/capabilities', undefined, { auth: false });
  assert.equal(unauth.status, 401);

  const first = await runtime.request('GET', '/capabilities');
  assert.equal(first.status, 200);
  assert.equal(first.json.ok, true);
  assert.equal(first.json.orcaVersion, '1.4.318');
  assert.equal(first.json.runtimeState, 'running');
  assert.deepEqual(first.json.agents.map((agent) => agent.id), ['opencode', 'qoder']);
  assert.deepEqual(first.json.modelsByAgent.opencode, [{ id: 'oc-model-1' }]);
  assert.deepEqual(first.json.modelsByAgent.qoder, [{ id: 'qoder-efficient' }]);
  assert.deepEqual(first.json.worktrees, [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }]);
  assert.equal(first.json.pairedDeviceCount, 2);
  assert.equal(typeof first.json.cachedAt, 'string');
  assert.equal(Number.isNaN(Date.parse(first.json.cachedAt)), false);
  for (const secret of ['DEVICE_TOKEN_SECRET', 'DEVICE_KEY_SECRET', 'dev-1', 'dev-2']) {
    assert.equal(first.text.includes(secret), false, `response leaked ${secret}`);
  }

  const modelsCalls = () => runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'models');
  assert.equal(modelsCalls().length, 3);
  assert.deepEqual(modelsCalls()[0], ['agent', 'models', '--json']);
  assert.deepEqual(modelsCalls()[1], ['agent', 'models', '--agent', 'opencode', '--json']);
  assert.deepEqual(modelsCalls()[2], ['agent', 'models', '--agent', 'qoder', '--json']);

  const second = await runtime.request('GET', '/capabilities');
  assert.equal(second.status, 200);
  assert.equal(second.json.cachedAt, first.json.cachedAt);
  assert.equal(modelsCalls().length, 3);

  await delay(20);
  const refreshed = await runtime.request('GET', '/capabilities?refresh=true');
  assert.equal(refreshed.status, 200);
  assert.equal(modelsCalls().length, 6);
  assert.ok(Date.parse(refreshed.json.cachedAt) >= Date.parse(first.json.cachedAt));
});

test('GET /capabilities keeps combined models and only queries missing agents', async (t) => {
  const runtime = await startRuntime(t, { env: { FAKE_GLOBAL_MODELS: 'present' } });
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.modelsByAgent.opencode, [{ id: 'oc-model-1' }]);
  assert.deepEqual(response.json.modelsByAgent.qoder, [{ id: 'qoder-efficient' }]);
  const modelsCalls = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'models');
  assert.equal(modelsCalls.length, 2);
  assert.deepEqual(modelsCalls[1], ['agent', 'models', '--agent', 'qoder', '--json']);
});

test('GET /capabilities degrades when status fails', async (t) => {
  const runtime = await startRuntime(t, { env: { FAKE_STATUS: 'fail' } });
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, false);
  assert.equal(response.json.orcaVersion, null);
  assert.equal(response.json.modelsByAgent.opencode.length, 1);
});

test('POST /pair validates address, invokes CLI safely and never logs secrets', async (t) => {
  const runtime = await startRuntime(t, { pairingAddress: '100.122.154.65' });
  const unauth = await runtime.request('POST', '/pair', { address: '100.122.154.65' }, { auth: false });
  assert.equal(unauth.status, 401);

  const paired = await runtime.request('POST', '/pair', { address: '100.122.154.65', mobile: true });
  assert.equal(paired.status, 200);
  assert.deepEqual(paired.json, {
    ok: true,
    endpoint: '100.122.154.65',
    scope: 'mobile',
    url: 'orca://pair/PAIR_CODE_SECRET',
    qr: 'QR_DATA_SECRET',
  });

  const defaulted = await runtime.request('POST', '/pair', {});
  assert.equal(defaulted.status, 200);
  assert.equal(defaulted.json.scope, 'desktop');

  const pairCalls = () => runtime.readLog().filter((args) => args[0] === 'pair' && args[1] === '--address');
  assert.deepEqual(pairCalls()[0], ['pair', '--address', '100.122.154.65', '--mobile', '--json']);
  assert.deepEqual(pairCalls()[1], ['pair', '--address', '100.122.154.65', '--json']);
  const beforeInvalid = pairCalls().length;

  for (const address of [
    '127.0.0.1; rm -rf /',
    '$(whoami)',
    '-bad.example',
    'a b',
    'host..example',
    '100.122.154.65:99999',
    '`id`',
  ]) {
    const bad = await runtime.request('POST', '/pair', { address });
    assert.equal(bad.status, 400, `address should be rejected: ${address}`);
  }
  const nonString = await runtime.request('POST', '/pair', { address: 123 });
  assert.equal(nonString.status, 400);
  const badMobile = await runtime.request('POST', '/pair', { address: '100.122.154.65', mobile: 'yes' });
  assert.equal(badMobile.status, 400);
  assert.equal(pairCalls().length, beforeInvalid);

  const failed = await runtime.request('POST', '/pair', { address: 'failpair.example' });
  assert.equal(failed.status, 502);
  assert.equal(failed.json.ok, false);
  assert.equal(failed.text.includes('STDERR_SECRET_CODE'), false);
  assert.equal(failed.text.includes('STDERR_QR_SECRET'), false);

  const logs = runtime.logs();
  const combinedLogs = `${logs.stdout}\n${logs.stderr}`;
  for (const secret of [
    'PAIR_CODE_SECRET', 'QR_DATA_SECRET', 'STDERR_SECRET_CODE', 'STDERR_QR_SECRET',
  ]) {
    assert.equal(combinedLogs.includes(secret), false, `logs leaked ${secret}`);
    assert.equal(failed.text.includes(secret), false, `response leaked ${secret}`);
  }
});

test('POST /pair requires an address when no pairing default is configured', async (t) => {
  const runtime = await startRuntime(t, { pairingAddress: null });
  const response = await runtime.request('POST', '/pair', {});
  assert.equal(response.status, 400);
});

test('GET /monitor aggregates subcommands with graceful degradation', async (t) => {
  const runtime = await startRuntime(t);
  const unauth = await runtime.request('GET', '/monitor', undefined, { auth: false });
  assert.equal(unauth.status, 401);

  const healthy = await runtime.request('GET', '/monitor');
  assert.equal(healthy.status, 200);
  assert.equal(healthy.json.ok, true);
  assert.deepEqual(healthy.json.worktrees, { worktrees: [{ id: 'proc-1' }] });
  assert.deepEqual(healthy.json.agents, { agents: [] });
  assert.deepEqual(healthy.json.workers, { workers: [] });
  assert.deepEqual(healthy.json.memory, {
    app: {
      main: { cpu: 0, memory: 0 },
      renderer: { cpu: 0, memory: 0 },
      other: { cpu: 0, memory: 83206144 },
      cpu: 0,
      memory: 83206144,
      history: [],
    },
  });
  assert.equal(typeof healthy.json.checkedAt, 'string');

  const partialRuntime = await startRuntime(t, { env: { FAKE_MONITOR: 'partial' } });
  const partial = await partialRuntime.request('GET', '/monitor');
  assert.equal(partial.status, 200);
  assert.equal(partial.json.ok, true);
  assert.deepEqual(partial.json.worktrees, { worktrees: [{ id: 'proc-1' }] });
  assert.deepEqual(partial.json.agents, { error: 'orca-ide exited with code 1: agent list secret=[REDACTED]' });
  assert.deepEqual(partial.json.workers, { error: 'orca-ide returned invalid JSON' });
  assert.equal(partial.json.memory.app.memory, 83206144);
  const logs = partialRuntime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes('MONITOR_STDERR_SECRET'), false);
  assert.equal(partial.text.includes('MONITOR_STDERR_SECRET'), false);
});

test('registerFolder uses repo add and the opencode path writes and removes a 0600 run env file', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-open-1';
  const token = 'ghp_test_token_1234567890';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'hello opencode',
    env: { GITHUB_TOKEN: token, UNRELATED: 'must_not_appear' },
    apiUrl: 'http://aria-backend:8080',
    workflowRunId: 'wf-1',
    nodeRunId: 'node-1',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.status, 'RUNNING');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'opencode session completion');

  const report = JSON.parse(finished.outputText);
  assert.deepEqual(report.args, ['run', '--format', 'json', 'hello opencode']);
  assert.equal(report.envFile.mode, 0o600);
  assert.equal(report.envFile.data.GITHUB_TOKEN, '[REDACTED]');
  assert.equal(report.envFile.data.GH_TOKEN, '[REDACTED]');
  assert.equal(report.envFile.data.GIT_TERMINAL_PROMPT, '0');
  assert.equal(typeof report.envFile.data.GIT_ASKPASS, 'string');
  assert.equal(report.envFile.data.ARIA_API_URL, 'http://aria-backend:8080');
  assert.equal(report.envFile.data.ARIA_WORKFLOW_RUN_ID, 'wf-1');
  assert.equal(report.envFile.data.ARIA_NODE_RUN_ID, 'node-1');
  assert.equal('UNRELATED' in report.envFile.data, false);

  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => runtime.readLog().some((args) => args[0] === 'repo' && args[1] === 'add'), 4000, 'repo add call');
  const repoCalls = runtime.readLog().filter((args) => args[0] === 'repo' && args[1] === 'add');
  assert.deepEqual(repoCalls[0], ['repo', 'add', '--path', workspace, '--kind', 'folder', '--json']);
  assert.equal(runtime.readLog().some((args) => args[0] === 'project'), false);
  assert.equal(fs.existsSync(path.join(workspace, '.aria-run-env.json')), false);

  const logs = runtime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes(token), false);
});

test('POST /sessions native orcaAgentId launches the agent, reads terminal output and honors managed override', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-1',
      FAKE_NATIVE_COMPLETE_AFTER: '2',
      FAKE_AGENT_ID: 'opencode',
    },
  });
  const runId = 'run-native-1';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'do native work',
    orcaAgentId: 'opencode',
    orcaModelId: 'oc-model-1',
    orcaEffort: 'high',
    worktreeSelector: 'wt-1',
    llm: { baseUrl: 'https://llm.example/v1', apiKey: 'sk-native-secret-123456', model: 'gpt-4o' },
    env: { GITHUB_TOKEN: 'ghp_native_token_123456' },
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.status, 'RUNNING');
  assert.equal(started.json.orcaSessionId, 'orca-sess-1');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'native session completion');
  assert.equal(finished.orcaSessionId, 'orca-sess-1');
  assert.equal(finished.outputText, 'native assistant text');
  assert.equal(finished.toolCalls.length, 0);
  assert.equal(finished.tokenUsage, null);

  const log = runtime.readLog();
  const launchCalls = log.filter((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.equal(launchCalls.length, 1);
  assert.deepEqual(launchCalls[0], [
    'agent', 'launch',
    '--agent', 'opencode',
    '--worktree', 'path:wt-1',
    '--model', 'oc-model-1',
    '--effort', 'high',
    '--prompt', 'do native work',
    '--json',
  ]);
  const terminalReads = log.filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.ok(terminalReads.length > 0);
  assert.deepEqual(terminalReads[0], [
    'terminal', 'read', '--terminal', 'orca-sess-1', '--screen', '--json',
  ]);
  assert.equal(log.some((args) => args[0] === 'agent' && args[1] === 'read'), false);
  const repoIndex = log.findIndex((args) => args[0] === 'repo' && args[1] === 'add');
  const launchIndex = log.findIndex((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.ok(repoIndex >= 0 && repoIndex < launchIndex);
  const workspace = runtime.workspaceFor(runId);
  assert.equal(fs.existsSync(path.join(workspace, 'opencode.json')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.aria-run-env.json')), false);
  const logs = runtime.logs();
  const combinedLogs = `${logs.stdout}\n${logs.stderr}`;
  assert.equal(combinedLogs.includes('sk-native-secret-123456'), false);
  assert.equal(combinedLogs.includes('ghp_native_token_123456'), false);

  const managedRunId = 'run-managed-1';
  const managed = await runtime.request('POST', '/api/v1/sessions', {
    runId: managedRunId,
    prompt: 'managed path',
    orcaAgentId: 'opencode',
    useManagedLlm: true,
    llm: { baseUrl: 'https://llm.example/v1', apiKey: 'sk-managed-secret-123456', model: 'deepseek-v4-flash' },
  });
  assert.equal(managed.status, 202);
  assert.equal(managed.json.orcaSessionId, undefined);
  const managedDone = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${managedRunId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'managed session completion');
  const managedReport = JSON.parse(managedDone.outputText);
  assert.deepEqual(managedReport.args, ['run', '--format', 'json', '--model', 'aria/deepseek-v4-flash', 'managed path']);
  assert.equal(runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'launch').length, 1);
});

test('POST /sessions native qoder agent uses terminal read and parses terminal tail', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder',
      FAKE_NATIVE_COMPLETE_AFTER: '2',
      FAKE_AGENT_ID: 'qoder',
    },
  });
  const runId = 'run-qoder-1';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-qoder');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'qoder session completion');
  assert.equal(finished.outputText, 'qoder terminal text');
  assert.equal(finished.toolCalls.length, 0);

  const log = runtime.readLog();
  const launch = log.find((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.deepEqual(launch, [
    'agent', 'launch',
    '--agent', 'qoder',
    '--worktree', `path:${runtime.workspaceFor(runId)}`,
    '--prompt', 'qoder task',
    '--json',
  ]);
  const terminalRead = log.find((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.deepEqual(terminalRead, [
    'terminal', 'read', '--terminal', 'orca-sess-qoder', '--screen', '--json',
  ]);
  assert.equal(log.some((args) => args[0] === 'agent' && args[1] === 'read'), false);
  assert.equal(fs.existsSync(path.join(runtime.workspaceFor(runId), '.aria-run-env.json')), false);
});

test('POST /sessions stop cleans the run env file for a running native session', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-stop',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
    },
  });
  const runId = 'run-stop-1';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'long running',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-stop');
  const envFile = path.join(runtime.workspaceFor(runId), '.aria-run-env.json');
  assert.equal(fs.existsSync(envFile), true);

  const stopped = await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
  assert.equal(stopped.status, 200);
  assert.equal(stopped.json.stopped, true);
  assert.equal(fs.existsSync(envFile), false);
  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'orca-sess-stop', '--json']);
  const view = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(view.json.status, 'CANCELLED');
  await delay(150);
  assert.equal(fs.existsSync(envFile), false);
});

test('POST /sessions native launch failure returns 502 without leaking stderr secrets', async (t) => {
  const runtime = await startRuntime(t, { env: { FAKE_LAUNCH: 'fail' } });
  const runId = 'run-launch-fail-1';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'will fail',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 502);
  assert.equal(started.text.includes('LAUNCH_STDERR_SECRET'), false);
  assert.match(started.json.error, /orca-ide exited with code 1/);
  assert.match(started.json.error, /launch failed/);
  assert.match(started.json.error, /\[REDACTED\]/);
  assert.equal(fs.existsSync(path.join(runtime.workspaceFor(runId), '.aria-run-env.json')), false);
  const view = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(view.json.status, 'FAILED');
});

test('POST /sessions native launch surfaces parsed JSON errors with redaction', async (t) => {
  const runtime = await startRuntime(t, { env: { FAKE_LAUNCH_JSON_ERROR: '1' } });
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId: 'run-json-error-1',
    prompt: 'json fail',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 502);
  assert.match(started.json.error, /auth_failed: bad credentials/);
  assert.match(started.json.error, /\[REDACTED\]/);
  assert.equal(started.text.includes('JSON_SECRET_TOKEN'), false);
  const logs = runtime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes('JSON_SECRET_TOKEN'), false);
});

test('native launch normalizes bare worktree selectors to path: or id:', async (t) => {
  const runtime = await startRuntime(t, {
    env: { FAKE_NATIVE: '1', FAKE_NATIVE_COMPLETE_AFTER: '1', FAKE_AGENT_ID: 'opencode' },
  });
  const cases = [
    {
      runId: 'run-norm-path',
      selector: '/orca-workspaces/runs/run-norm-path',
      expected: 'path:/orca-workspaces/runs/run-norm-path',
    },
    {
      runId: 'run-norm-id',
      selector: 'repo-1::/orca-workspaces/aria-main',
      expected: 'id:repo-1::/orca-workspaces/aria-main',
    },
    { runId: 'run-norm-prefixed', selector: 'name:aria-main', expected: 'name:aria-main' },
    { runId: 'run-norm-active', selector: 'active', expected: 'active' },
  ];
  for (const item of cases) {
    const started = await runtime.request('POST', '/api/v1/sessions', {
      runId: item.runId,
      prompt: 'normalize selector',
      orcaAgentId: 'opencode',
      worktreeSelector: item.selector,
    });
    assert.equal(started.status, 202, `start ${item.runId}`);
  }
  const launches = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.equal(launches.length, cases.length);
  cases.forEach((item, index) => {
    const worktreeIndex = launches[index].indexOf('--worktree');
    assert.ok(worktreeIndex >= 0);
    assert.equal(launches[index][worktreeIndex + 1], item.expected, item.runId);
  });
});

test('native launch omits --effort when no --model is provided', async (t) => {
  const runtime = await startRuntime(t, {
    env: { FAKE_NATIVE: '1', FAKE_NATIVE_COMPLETE_AFTER: '1' },
  });
  const runId = 'run-effort-no-model';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'effort only',
    orcaAgentId: 'opencode',
    orcaEffort: 'high',
  });
  assert.equal(started.status, 202);
  const launch = runtime.readLog().find((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.deepEqual(launch, [
    'agent', 'launch',
    '--agent', 'opencode',
    '--worktree', `path:${runtime.workspaceFor(runId)}`,
    '--prompt', 'effort only',
    '--json',
  ]);
});

test('native launch retries without --effort and --model on capability_unsupported', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_CAPABILITY_UNSUPPORTED: '1',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_AGENT_ID: 'opencode',
    },
  });
  const runId = 'run-capability-fallback';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'fallback launch',
    orcaAgentId: 'opencode',
    orcaModelId: 'oc-model-1',
    orcaEffort: 'high',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-1');
  const launches = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.equal(launches.length, 3);
  assert.equal(launches[0].includes('--model'), true);
  assert.equal(launches[0].includes('--effort'), true);
  assert.equal(launches[1].includes('--model'), true);
  assert.equal(launches[1].includes('--effort'), false);
  assert.equal(launches[2].includes('--model'), false);
  assert.equal(launches[2].includes('--effort'), false);
  const logs = `${runtime.logs().stdout}\n${runtime.logs().stderr}`;
  assert.match(logs, /capability_unsupported/);
  assert.match(logs, /fallback/i);
});

const OPENCODE_TUI_TRANSCRIPT = [
  '  ┃',
  '  ┃  Output exactly this token and nothing else: ARIA32R-RUN-OK-8841',
  '  ┃',
  '     + Thought: 205ms',
  '     ARIA32R-RUN-OK-8841',
  '     ▣  Build · Big Pickle · 8.1s',
  '  ┃',
  '  ┃',
  '  ┃',
  '  ┃  Build · Big Pickle OpenCode',
  '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
  '   /orca-workspaces/runs/062e3a9e-be91-4bba-bb52-24c9d75de65a                               8.0K (4%)  ctrl+p commands',
].join('\n');

const QODER_UNAUTH_TRANSCRIPT = [
  '   ██████                            ╭─ Tips for getting started ───────────────────────────────────╮',
  ' ██      ██                          │ 1. Use AGENTS.md files to customize interactions             │',
  ' ██  ██  ██  Qoder CLI v1.2.2        │ 2. /help for more information                                │',
  ' ██    ██                            │ 3. Ask coding questions, edit code or run commands           │',
  '   ████  ██  Not Login Please Auth   │ 4. Be specific for the best results                          │',
  '                                     ╰──────────────────────────────────────────────────────────────╯',
  '    2. Exit the application',
  ' ↑/↓ navigate · Enter select · Esc back',
].join('\n');

const QODER_TRUST_PROMPT_TRANSCRIPT = [
  'Do you trust the files in this folder?',
  '────────────────────────────────────────────────────────────────────────────────',
  'Please confirm this is your own project or from a trusted source. Once',
  'trusted, Qoder CLI can read, modify, and execute files here...',
  '❯ 1. Trust folder',
  '  2. Don\'t trust and exit',
  '↑/↓ navigate · Enter select · Esc back',
].join('\n');

const QODER_AUTHENTICATED_TRANSCRIPT = [
  ...QODER_TRUST_PROMPT_TRANSCRIPT.split('\n'),
  '▪ LOCAL-QODER-OK-7712',
  '⎿ Stop hook error: Security: Blocked execution of hook (system) in untrusted folder',
].join('\n');

const QODER_SCREEN_TRANSCRIPT = [
  '   ██████                                      ╭─ Tips for getting started ───────────────────────────────────╮',
  ' ██      ██                                    │ 1. Use AGENTS.md files to customize interactions             │',
  ' ██  ██  ██  Qoder CLI v1.2.2                  │ 2. /help for more information                                │',
  ' ██    ██                                      │ 3. Ask coding questions, edit code or run commands           │',
  '   ████  ██  Signed in Personal Access Token   │ 4. Be specific for the best results                          │',
  '                                              ╰──────────────────────────────────────────────────────────────╯',
  '> Output exactly PROBE-SCREEN-OK-1234 and nothing else. Do not run any tools.',
  'Thinking',
  '│ The user wants me to output exactly "PROBE-SCREEN-OK-1234" and nothing else, without running any tools.',
  '▪ PROBE-SCREEN-OK-1234',
  '                                                                                                       ? for shortcuts',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  'YOLO Shift+Tab to Auto Mode                                                                                  23 skills',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  '*   Type your message or @path/to/file',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  'DeepSeek-Flash (DeepSeek) Model · Max · 1M context · ctx ░░░░░░░░░░ 2% · /orca-workspaces/runs/probe-qoder-YjtPy0',
].join('\n');

const QODER_SCROLLBACK_FRAGMENTS = '─ ─ - ✗ Automatic update failed: network unreachable';

const QODER_MULTI_STEP_ACTIVE_TRANSCRIPT = [
  '> Create hello_aria.txt',
  '▪ I will create hello_aria.txt',
  '  ⠋ Running command…',
  '  esc to interrupt',
].join('\n');

const QODER_MULTI_STEP_DONE_TRANSCRIPT = [
  '> Create hello_aria.txt',
  '▪ I will create hello_aria.txt',
  'Thinking',
  '▪ DONE-QODER-4021',
  '                                                                                                       ? for shortcuts',
  '*   Type your message or @path/to/file',
].join('\n');

const QODER_SCROLLED_RESPONSE_TRANSCRIPT = [
  '> Write a long report with several sections.',
  ...Array.from({ length: 28 }, (_, index) => `  Section ${index + 1}: detailed narrative line for the long answer.`),
  '                                                                                                       ? for shortcuts',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  'YOLO Shift+Tab to Auto Mode                                                                                  23 skills',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  '*   Type your message or @path/to/file',
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
  'DeepSeek-Flash (DeepSeek) Model · Max · 1M context · ctx ░░░░░░░░░░ 2% · /orca-workspaces/runs/qoder-long',
].join('\n');

const QODER_THINKING_TRANSCRIPT = [
  '> Write a long report with several sections.',
  'Thinking...',
  '  ⠋ Working…',
  '  esc to interrupt',
].join('\n');

const QODER_INFERENCE_403_TRANSCRIPT = [
  '> Fix the failing test',
  'ModelInferenceError: inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}',
  '    at async streamRemoteChat (file:///opt/qodercli/dist/index.js:1234:5)',
].join('\n');

function makeLongQoderReply() {
  const paragraphs = [];
  let index = 1;
  while (paragraphs.join('\n\n').length < 3000) {
    paragraphs.push(`Section ${index}. ${'Long Qoder response content. '.repeat(4).trim()}`);
    index += 1;
  }
  return paragraphs.join('\n\n').slice(0, 3000);
}

function opencodeInterimFrame(thoughtMs) {
  return [
    '  ┃',
    '  ┃  Output exactly this token and nothing else: ARIA32R-RUN-OK-8841',
    '  ┃',
    `     + Thought: ${thoughtMs}ms`,
    '     ARIA32R-RUN-OK-8841',
    '  ┃  Build · Big Pickle OpenCode',
  ].join('\n');
}

test('native opencode TUI completion detects the turn summary, completes and closes the terminal', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-tui',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'opencode',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([OPENCODE_TUI_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '3000',
    },
  });
  const runId = 'run-tui-complete';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Output exactly this token and nothing else: ARIA32R-RUN-OK-8841',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'tui session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.equal(finished.outputText, 'ARIA32R-RUN-OK-8841');

  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'orca-sess-tui', '--json']);
});

test('native opencode TUI does not complete while output is still changing and completes after two stable polls', async (t) => {
  const frames = [
    opencodeInterimFrame(100),
    opencodeInterimFrame(150),
    opencodeInterimFrame(205),
    opencodeInterimFrame(260),
    OPENCODE_TUI_TRANSCRIPT,
  ];
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-quiet',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'opencode',
      FAKE_TERMINAL_SCRIPT: JSON.stringify(frames),
      ORCA_TURN_TIMEOUT_MS: '8000',
    },
  });
  const runId = 'run-tui-quiesce';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Output exactly this token and nothing else: ARIA32R-RUN-OK-8841',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);

  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'read').length >= 3,
    4000,
    'three terminal reads',
  );
  const midway = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(midway.json.status, 'RUNNING', 'session must not complete while output is still changing');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'quiescent session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.equal(finished.outputText, 'ARIA32R-RUN-OK-8841');

  const terminalReads = runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.ok(
    terminalReads.length >= frames.length + 1,
    `expected at least ${frames.length + 1} terminal reads, got ${terminalReads.length}`,
  );
  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
});

test('native qoder unauthenticated TUI fails fast with an actionable auth error and closes the terminal', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-auth',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_UNAUTH_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '3000',
    },
  });
  const runId = 'run-qoder-auth';
  const startedAt = Date.now();
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder auth failure');
  assert.equal(finished.status, 'FAILED');
  assert.ok(Date.now() - startedAt < 3000, 'auth failure should not wait for the turn timeout');
  assert.match(finished.errorMessage, /qodercli/i);
  assert.match(finished.errorMessage, /Not Login Please Auth/);

  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'orca-sess-qoder-auth', '--json']);
});

test('native qoder 403 model inference failure fails fast with the quota error and clears output', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-inference-403',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_INFERENCE_403_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-inference-403';
  const startedAt = Date.now();
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-qoder-inference-403');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder inference failure');
  assert.equal(finished.status, 'FAILED');
  assert.ok(Date.now() - startedAt < 3000, 'inference failure should fail fast');
  assert.equal(finished.outputText, '');
  assert.equal(
    finished.errorMessage,
    'Qoder CLI model inference failed (403 quota or plan limit). Switch model or check your Qoder subscription.',
  );

  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(
    closeCall,
    ['terminal', 'close', '--terminal', 'orca-sess-qoder-inference-403', '--json'],
  );
});

test('native qoder authenticated TUI auto-accepts the folder trust prompt and completes after two identical polls', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-trust',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_AUTHENTICATED_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-trust';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-qoder-trust');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder trusted session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.match(finished.outputText, /LOCAL-QODER-OK-7712/);

  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const log = runtime.readLog();
  const sendCalls = log.filter((args) => args[0] === 'terminal' && args[1] === 'send');
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0], [
    'terminal', 'send', '--terminal', 'orca-sess-qoder-trust', '--text', '', '--enter', '--json',
  ]);
  const closeCall = log.find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'orca-sess-qoder-trust', '--json']);
  const terminalReads = log.filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.ok(terminalReads.length >= 2, `expected at least 2 polls, got ${terminalReads.length}`);
});

test('native qoder auth failure takes precedence over the trust prompt and completion detection', async (t) => {
  const combined = `${QODER_AUTHENTICATED_TRANSCRIPT}\nNot Login Please Auth`;
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-auth-precedence',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([combined]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-auth-precedence';
  const startedAt = Date.now();
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder auth precedence failure');
  assert.equal(finished.status, 'FAILED');
  assert.ok(Date.now() - startedAt < 3000, 'auth failure should fail fast');
  assert.match(finished.errorMessage, /Not Login Please Auth/);
  const log = runtime.readLog();
  assert.equal(log.some((args) => args[0] === 'terminal' && args[1] === 'send'), false);
  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  assert.equal(
    runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'send'),
    false,
  );
});

test('native qoder TUI reads the rendered screen with --screen and completes on the live v1.2.2 transcript', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-screen',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_SCREEN_TRANSCRIPT]),
      FAKE_TERMINAL_SCROLLBACK: QODER_SCROLLBACK_FRAGMENTS,
      ORCA_TURN_TIMEOUT_MS: '2500',
    },
  });
  const runId = 'run-qoder-screen';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Output exactly PROBE-SCREEN-OK-1234 and nothing else. Do not run any tools.',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'orca-sess-qoder-screen');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder screen session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.match(finished.outputText, /PROBE-SCREEN-OK-1234/);

  const log = runtime.readLog();
  const terminalReads = log.filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.ok(terminalReads.length >= 2, `expected at least 2 polls, got ${terminalReads.length}`);
  assert.deepEqual(terminalReads[0], [
    'terminal', 'read', '--terminal', 'orca-sess-qoder-screen', '--screen', '--json',
  ]);
  assert.equal(
    terminalReads.some((args) => !args.includes('--screen')),
    false,
    'plain terminal read must not be used when --screen succeeds',
  );
  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'orca-sess-qoder-screen', '--json']);
});

test('native qoder TUI falls back to plain terminal read only after --screen is rejected', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-screen-fallback',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_SCREEN: 'unsupported',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_SCREEN_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-screen-fallback';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Output exactly PROBE-SCREEN-OK-1234 and nothing else.',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder fallback session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.match(finished.outputText, /PROBE-SCREEN-OK-1234/);

  const terminalReads = runtime.readLog()
    .filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.deepEqual(terminalReads[0], [
    'terminal', 'read', '--terminal', 'orca-sess-qoder-screen-fallback', '--screen', '--json',
  ]);
  assert.deepEqual(terminalReads[1], [
    'terminal', 'read', '--terminal', 'orca-sess-qoder-screen-fallback', '--json',
  ]);
});

test('native qoder TUI does not complete on an active tool step and completes once the screen is idle', async (t) => {
  const frames = [
    QODER_MULTI_STEP_ACTIVE_TRANSCRIPT,
    QODER_MULTI_STEP_ACTIVE_TRANSCRIPT,
    QODER_MULTI_STEP_DONE_TRANSCRIPT,
  ];
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-multistep',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify(frames),
      FAKE_TERMINAL_SCROLLBACK: QODER_SCROLLBACK_FRAGMENTS,
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-multistep';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Create hello_aria.txt',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder multistep finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.match(finished.outputText, /DONE-QODER-4021/);
  const terminalReads = runtime.readLog()
    .filter((args) => args[0] === 'terminal' && args[1] === 'read');
  assert.ok(terminalReads.length >= 4, `expected polling past active frames, got ${terminalReads.length}`);
});

test('native qoder terminal session matches agent list by workspace, returns full lastAssistantMessage and closes terminal', async (t) => {
  const longReply = makeLongQoderReply();
  assert.equal(longReply.length, 3000);
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'term_qoder_long_1',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_SCROLLED_RESPONSE_TRANSCRIPT]),
      FAKE_TERMINAL_ENTRY: '1',
      FAKE_TERMINAL_SESSION_ID: 'uuid-999',
      FAKE_TERMINAL_LAST_MESSAGE: longReply,
      ORCA_TURN_TIMEOUT_MS: '3000',
    },
  });
  const runId = 'run-qoder-terminal-long';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'write a long report',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'term_qoder_long_1');

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'long qoder terminal finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.equal(finished.outputText, longReply);
  assert.equal(finished.outputText.length, 3000);

  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  const closeCall = runtime.readLog().find((args) => args[0] === 'terminal' && args[1] === 'close');
  assert.deepEqual(closeCall, ['terminal', 'close', '--terminal', 'term_qoder_long_1', '--json']);
});

test('workspace-matched done entry without lastAssistantMessage waits while qoder is still thinking', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'term_qoder_guard_1',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_THINKING_TRANSCRIPT]),
      FAKE_TERMINAL_ENTRY: '1',
      FAKE_TERMINAL_SESSION_ID: 'uuid-guard',
      FAKE_TERMINAL_LAST_MESSAGE: 'Delayed qoder answer',
      FAKE_TERMINAL_MESSAGE_AFTER: '8',
      ORCA_NATIVE_POLL_MS: '60',
      ORCA_TURN_TIMEOUT_MS: '4000',
    },
  });
  const runId = 'run-qoder-premature-guard';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'write a long report',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);

  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'read').length >= 3,
    4000,
    'several qoder polls without message',
  );
  const midway = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(
    midway.json.status,
    'RUNNING',
    'workspace-matched done entry must not complete while qoder is still thinking',
  );

  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'delayed qoder message finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.equal(finished.outputText, 'Delayed qoder answer');
  const listCalls = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'list');
  assert.ok(listCalls.length >= 8, `expected polling until lastAssistantMessage arrived, got ${listCalls.length}`);
});

test('detectQoderTrustPrompt recognizes the qoder folder trust prompt and ignores other agents', async () => {
  const { detectQoderTrustPrompt } = await import('./native-detection.mjs');
  assert.equal(typeof detectQoderTrustPrompt, 'function');
  assert.equal(detectQoderTrustPrompt(QODER_TRUST_PROMPT_TRANSCRIPT, 'qoder'), true);
  assert.equal(detectQoderTrustPrompt(QODER_TRUST_PROMPT_TRANSCRIPT, 'Qoder'), true);
  assert.equal(detectQoderTrustPrompt(QODER_TRUST_PROMPT_TRANSCRIPT, undefined), true);
  assert.equal(detectQoderTrustPrompt('Trust folder', 'qoder'), true);
  assert.equal(detectQoderTrustPrompt('unrelated output', 'qoder'), false);
  assert.equal(detectQoderTrustPrompt(QODER_TRUST_PROMPT_TRANSCRIPT, 'opencode'), false);
  assert.equal(detectQoderTrustPrompt(OPENCODE_TUI_TRANSCRIPT, 'opencode'), false);
  assert.equal(detectQoderTrustPrompt('', 'qoder'), false);
});

test('detectQoderTurnComplete recognizes a settled response line and ignores active or auth output', async () => {
  const { detectQoderTurnComplete } = await import('./native-detection.mjs');
  assert.equal(typeof detectQoderTurnComplete, 'function');
  assert.equal(detectQoderTurnComplete(QODER_AUTHENTICATED_TRANSCRIPT, 'qoder'), true);
  assert.equal(detectQoderTurnComplete(QODER_AUTHENTICATED_TRANSCRIPT, 'Qoder'), true);
  assert.equal(detectQoderTurnComplete(QODER_AUTHENTICATED_TRANSCRIPT, undefined), true);
  assert.equal(detectQoderTurnComplete('▪ LOCAL-QODER-OK-7712', 'qoder'), true);

  assert.equal(detectQoderTurnComplete(`${QODER_AUTHENTICATED_TRANSCRIPT}\n  ⠋ Thinking…`, 'qoder'), false);
  assert.equal(detectQoderTurnComplete('▪ partial answer\n  esc to interrupt', 'qoder'), false);
  assert.equal(detectQoderTurnComplete('▪ partial answer\n  Working on it', 'qoder'), false);
  assert.equal(detectQoderTurnComplete(QODER_UNAUTH_TRANSCRIPT, 'qoder'), false);
  assert.equal(detectQoderTurnComplete(`${QODER_AUTHENTICATED_TRANSCRIPT}\nNot Login Please Auth`, 'qoder'), false);
  assert.equal(detectQoderTurnComplete('unrelated output', 'qoder'), false);
  assert.equal(detectQoderTurnComplete('', 'qoder'), false);
  assert.equal(detectQoderTurnComplete(QODER_AUTHENTICATED_TRANSCRIPT, 'opencode'), false);
});

test('detectQoderTurnComplete matches the live --screen transcript with Thinking above the response', async () => {
  const { detectQoderTurnComplete } = await import('./native-detection.mjs');
  assert.equal(detectQoderTurnComplete(QODER_SCREEN_TRANSCRIPT, 'qoder'), true);
  assert.equal(detectQoderTurnComplete(QODER_MULTI_STEP_DONE_TRANSCRIPT, 'qoder'), true);
  assert.equal(detectQoderTurnComplete(QODER_MULTI_STEP_ACTIVE_TRANSCRIPT, 'qoder'), false);
  assert.equal(detectQoderTurnComplete(`${QODER_SCREEN_TRANSCRIPT}\n⠋ Generating…`, 'qoder'), false);
  assert.equal(detectQoderTurnComplete(`${QODER_SCREEN_TRANSCRIPT}\nesc to interrupt`, 'qoder'), false);
});

test('detectQoderTurnComplete uses previous response evidence when the response marker scrolled off-screen', async () => {
  const { detectQoderResponseStarted, detectQoderTurnComplete } = await import('./native-detection.mjs');
  assert.equal(typeof detectQoderResponseStarted, 'function');
  assert.equal(detectQoderResponseStarted(QODER_SCREEN_TRANSCRIPT, 'qoder'), true);
  assert.equal(detectQoderResponseStarted(QODER_SCROLLED_RESPONSE_TRANSCRIPT, 'qoder'), false);
  assert.equal(detectQoderResponseStarted(QODER_SCREEN_TRANSCRIPT, 'opencode'), false);
  assert.equal(detectQoderResponseStarted(`${QODER_SCREEN_TRANSCRIPT}\nNot Login Please Auth`, 'qoder'), false);

  assert.equal(detectQoderTurnComplete(QODER_SCROLLED_RESPONSE_TRANSCRIPT, 'qoder'), false);
  assert.equal(
    detectQoderTurnComplete(QODER_SCROLLED_RESPONSE_TRANSCRIPT, 'qoder', { previouslySawResponse: true }),
    true,
  );
  assert.equal(
    detectQoderTurnComplete(
      `${QODER_SCROLLED_RESPONSE_TRANSCRIPT}\n  esc to interrupt`,
      'qoder',
      { previouslySawResponse: true },
    ),
    false,
  );
  assert.equal(
    detectQoderTurnComplete(
      `${QODER_SCROLLED_RESPONSE_TRANSCRIPT}\n  ⠋ Working…`,
      'qoder',
      { previouslySawResponse: true },
    ),
    false,
  );
  assert.equal(
    detectQoderTurnComplete('idle text without composer or status', 'qoder', { previouslySawResponse: true }),
    false,
  );
  assert.equal(
    detectQoderTurnComplete(QODER_SCROLLED_RESPONSE_TRANSCRIPT, 'opencode', { previouslySawResponse: true }),
    false,
  );
});

test('detectTerminalAuthFailure recognizes the qoder banner case-insensitively and ignores healthy output', async () => {
  const { detectTerminalAuthFailure } = await import('./native-detection.mjs');
  const detected = detectTerminalAuthFailure(QODER_UNAUTH_TRANSCRIPT, 'qoder');
  assert.ok(detected);
  assert.match(detected, /qodercli/i);
  assert.match(detected, /Not Login Please Auth/);
  assert.match(detected, /authenticat/i);

  const lowercase = detectTerminalAuthFailure('qodercli: not login please auth', 'qoder');
  assert.ok(lowercase);
  assert.match(lowercase, /Not Login Please Auth/i);

  assert.ok(detectTerminalAuthFailure('Not Login Please Auth', undefined));
  assert.equal(detectTerminalAuthFailure(OPENCODE_TUI_TRANSCRIPT, 'opencode'), null);
  assert.equal(detectTerminalAuthFailure('', 'qoder'), null);
  assert.equal(detectTerminalAuthFailure('all good here', 'qoder'), null);
});

test('detectQoderInferenceFailure flags 403/401 errors and ignores normal prose', async () => {
  const {
    detectQoderInferenceFailure,
    detectQoderResponseStarted,
    detectQoderTurnComplete,
  } = await import('./native-detection.mjs');
  assert.equal(typeof detectQoderInferenceFailure, 'function');

  const quota = 'ModelInferenceError: inference.remoteChat.stream failed (403): {"pricingUrl":"https://qoder.com/pricing?client=qoder"}';
  const quotaMessage = 'Qoder CLI model inference failed (403 quota or plan limit). Switch model or check your Qoder subscription.';
  assert.equal(detectQoderInferenceFailure(quota, 'qoder'), quotaMessage);
  assert.equal(detectQoderResponseStarted(quota, 'qoder'), false);
  assert.equal(detectQoderTurnComplete(quota, 'qoder'), false);
  const quotaAfterResponse = `▪ partial answer\n${quota}`;
  assert.equal(detectQoderResponseStarted(quotaAfterResponse, 'qoder'), false);
  assert.equal(detectQoderTurnComplete(quotaAfterResponse, 'qoder'), false);

  const auth = 'ModelInferenceError: inference.remoteChat.stream failed (401): Invalid API key';
  assert.equal(
    detectQoderInferenceFailure(auth, 'qoder'),
    'Qoder CLI model inference failed (401 authentication rejected). Check your Qoder credential or custom model API key.',
  );

  assert.equal(
    detectQoderInferenceFailure('ModelInferenceError: upstream timeout', 'qoder'),
    'Qoder CLI model inference failed: upstream timeout',
  );

  const prose = '▪ We fixed ModelInferenceError handling in the runtime.';
  assert.equal(detectQoderInferenceFailure(prose, 'qoder'), null);
  assert.equal(detectQoderTurnComplete(prose, 'qoder'), true);

  assert.equal(detectQoderInferenceFailure(quota, 'opencode'), null);

  const ansi = `\u001b[31m▪ ${quota}\u001b[0m`;
  assert.equal(detectQoderInferenceFailure(ansi, 'qoder'), quotaMessage);
});

test('detectOpenCodeTurnComplete recognizes settled summaries for ms, s and m s durations', async () => {
  const { detectOpenCodeTurnComplete } = await import('./native-detection.mjs');
  assert.equal(detectOpenCodeTurnComplete(OPENCODE_TUI_TRANSCRIPT, 'opencode'), true);
  assert.equal(detectOpenCodeTurnComplete(OPENCODE_TUI_TRANSCRIPT, 'OpenCode'), true);
  assert.equal(detectOpenCodeTurnComplete(OPENCODE_TUI_TRANSCRIPT, undefined), true);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 450ms\n  ┃', 'opencode'), true);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 8.1s\n  ┃', 'opencode'), true);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 1m 2s\n  ┃', 'opencode'), true);

  assert.equal(detectOpenCodeTurnComplete(opencodeInterimFrame(205), 'opencode'), false);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle\n  ┃', 'opencode'), false);
  assert.equal(detectOpenCodeTurnComplete('some unrelated text', 'opencode'), false);
  assert.equal(detectOpenCodeTurnComplete('', 'opencode'), false);
  assert.equal(detectOpenCodeTurnComplete(OPENCODE_TUI_TRANSCRIPT, 'qoder'), false);

  const active = `${OPENCODE_TUI_TRANSCRIPT}\n  ⠋ Working…`;
  assert.equal(detectOpenCodeTurnComplete(active, 'opencode'), false);
});

test('native launch prefers result.outcome.handle over the RPC envelope id', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_SESSION_ID: 'term_handle_42',
    },
  });
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId: 'run-handle-1',
    prompt: 'handle extraction',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'term_handle_42');
  assert.notEqual(started.json.orcaSessionId, 'rpc-launch-uuid');
});

function createFakeGit(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-fake-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, 'git.log');
  const script = `#!/usr/bin/env node
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(logPath)}, JSON.stringify(process.argv.slice(2)));
process.exit(0);
`;
  fs.writeFileSync(path.join(dir, 'git'), script, { mode: 0o755 });
  return { dir, logPath, path: `${dir}${path.delimiter}${process.env.PATH}` };
}

test('auth fails closed when ORCA_BRIDGE_TOKEN is missing and ORCA_ALLOW_INSECURE_LOCAL is not true', async (t) => {
  const runtime = await startRuntime(t, { token: '' });
  const health = await runtime.request('GET', '/health', undefined, { auth: false });
  assert.equal(health.status, 200);

  const capabilities = await runtime.request('GET', '/capabilities', undefined, { auth: false });
  assert.equal(capabilities.status, 401);
  assert.match(
    capabilities.json.error,
    /ORCA_BRIDGE_TOKEN is required unless ORCA_ALLOW_INSECURE_LOCAL=true/,
  );

  const session = await runtime.request('POST', '/api/v1/sessions', { runId: 'run-noauth', prompt: 'hi' });
  assert.equal(session.status, 401);
});

test('ORCA_ALLOW_INSECURE_LOCAL=true allows unauthenticated local access when no token is set', async (t) => {
  const runtime = await startRuntime(t, {
    token: '',
    env: { ORCA_ALLOW_INSECURE_LOCAL: 'true' },
  });
  const capabilities = await runtime.request('GET', '/capabilities', undefined, { auth: false });
  assert.equal(capabilities.status, 200);
});

test('POST /sessions rejects unsafe repoUrl values and never invokes git clone', async (t) => {
  const fakeGit = createFakeGit(t);
  const runtime = await startRuntime(t, { env: { PATH: fakeGit.path } });
  const invalidUrls = [
    '--upload-pack=evil',
    'ext::sh -c id',
    'file:///etc/passwd',
    'ssh://git@example.com/repo.git',
    'https://example.com/repo\u0000evil',
    'https://example.com/repo\n--upload-pack=evil',
    '',
  ];
  for (let index = 0; index < invalidUrls.length; index += 1) {
    const runId = `run-bad-repo-${index}`;
    const response = await runtime.request('POST', '/api/v1/sessions', {
      runId,
      prompt: 'clone',
      repoUrl: invalidUrls[index],
    });
    assert.equal(response.status, 400, `repoUrl should be rejected: ${JSON.stringify(invalidUrls[index])}`);
    assert.match(response.json.error, /repoUrl/);
  }
  const nonString = await runtime.request('POST', '/api/v1/sessions', {
    runId: 'run-bad-repo-type',
    prompt: 'clone',
    repoUrl: 123,
  });
  assert.equal(nonString.status, 400);
  assert.equal(fs.existsSync(fakeGit.logPath), false, 'git clone must not run for rejected repoUrl values');
});

test('POST /sessions clones an allowlisted repoUrl with a -- separator', async (t) => {
  const fakeGit = createFakeGit(t);
  const runtime = await startRuntime(t, { env: { PATH: fakeGit.path } });
  const runId = 'run-valid-repo';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'clone',
    repoUrl: 'https://example.com/demo/repo.git',
  });
  assert.equal(started.status, 202);
  await waitFor(() => fs.existsSync(fakeGit.logPath), 4000, 'git clone invocation');
  const args = JSON.parse(fs.readFileSync(fakeGit.logPath, 'utf8'));
  assert.deepEqual(args, [
    'clone',
    '--depth',
    '1',
    '--',
    'https://example.com/demo/repo.git',
    runtime.workspaceFor(runId),
  ]);
  await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'session completion');
});

test('session output and tool calls redact secrets and Basic auth, and finalize cleans workspace config', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-redact-1';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'emit-secret-events',
    systemPrompt: 'secret system prompt',
    llm: {
      baseUrl: 'https://llm.example/v1',
      apiKey: 'SECRET_REDACT_TOKEN_ABC123',
      model: 'demo',
    },
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'redaction session completion');
  assert.equal(finished.outputText.includes('SECRET_REDACT_TOKEN_ABC123'), false);
  assert.equal(finished.outputText.includes('dXNlcjpwYXNz'), false);
  assert.match(finished.outputText, /\[REDACTED\]/);
  assert.match(finished.outputText, /Basic \[REDACTED\]/);
  assert.equal(finished.toolCalls.length, 1);
  const call = finished.toolCalls[0];
  assert.equal(String(call.arguments).includes('SECRET_REDACT_TOKEN_ABC123'), false);
  assert.equal(String(call.arguments).includes('dXNlcjpwYXNz'), false);
  assert.match(String(call.arguments), /\[REDACTED\]/);
  assert.equal(String(call.result).includes('SECRET_REDACT_TOKEN_ABC123'), false);
  assert.equal(String(call.result).includes('dXNlcjpwYXNz'), false);
  assert.match(String(call.result), /\[REDACTED\]/);
  const workspace = runtime.workspaceFor(runId);
  assert.equal(fs.existsSync(path.join(workspace, 'opencode.json')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.aria-system-prompt.md')), false);
});

test('opencode stop cleans workspace config files and closes cleanly under concurrent stop calls', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-opencode-stop-clean';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'stay-alive',
    systemPrompt: 'secret prompt',
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => fs.existsSync(path.join(workspace, 'opencode.json')), 4000, 'opencode config');
  assert.equal(fs.existsSync(path.join(workspace, '.aria-system-prompt.md')), true);

  const [first, second] = await Promise.all([
    runtime.request('POST', `/api/v1/sessions/${runId}/stop`),
    runtime.request('POST', `/api/v1/sessions/${runId}/stop`),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const view = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(view.json.status, 'CANCELLED');
  for (const name of ['opencode.json', '.aria-system-prompt.md', '.aria-run-env.json']) {
    assert.equal(fs.existsSync(path.join(workspace, name)), false, `${name} must be removed on stop`);
  }
});

test('opencode DELETE cleans workspace config files', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-opencode-delete-clean';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'stay-alive',
    systemPrompt: 'secret prompt',
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => fs.existsSync(path.join(workspace, 'opencode.json')), 4000, 'opencode config');
  const deleted = await runtime.request('DELETE', `/api/v1/sessions/${runId}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json.deleted, true);
  assert.equal(fs.existsSync(workspace), false);
});

test('graceful shutdown cleans workspace config files', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-opencode-shutdown-clean';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'stay-alive',
    systemPrompt: 'secret prompt',
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => fs.existsSync(path.join(workspace, 'opencode.json')), 4000, 'opencode config');
  assert.equal(fs.existsSync(path.join(workspace, '.aria-system-prompt.md')), true);
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not exit on SIGTERM')), 5000);
    runtime.child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  runtime.child.kill('SIGTERM');
  await exited;
  assert.equal(fs.existsSync(path.join(workspace, 'opencode.json')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.aria-system-prompt.md')), false);
});

test('native stop cleans workspace config files and closes the terminal once', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-stop-once',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
    },
  });
  const runId = 'run-stop-once';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'long running',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  fs.writeFileSync(path.join(workspace, 'opencode.json'), '{}');
  fs.writeFileSync(path.join(workspace, '.aria-system-prompt.md'), 'prompt');
  const [first, second] = await Promise.all([
    runtime.request('POST', `/api/v1/sessions/${runId}/stop`),
    runtime.request('POST', `/api/v1/sessions/${runId}/stop`),
  ]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  await waitFor(
    () => runtime.readLog().some((args) => args[0] === 'terminal' && args[1] === 'close'),
    4000,
    'terminal close call',
  );
  assert.equal(
    runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'close').length,
    1,
    'concurrent stop calls must close the terminal once',
  );
  const view = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(view.json.status, 'CANCELLED');
  for (const name of ['opencode.json', '.aria-system-prompt.md', '.aria-run-env.json']) {
    assert.equal(fs.existsSync(path.join(workspace, name)), false, `${name} must be removed on stop`);
  }
});

test('terminal close latch resets after a failed close so a later stop retries', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-close-retry',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_CLOSE_FAIL_TIMES: '1',
    },
  });
  const runId = 'run-close-retry';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'long running',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  const first = await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
  assert.equal(first.status, 200);
  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'close').length === 1,
    4000,
    'first close attempt',
  );
  const second = await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
  assert.equal(second.status, 200);
  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'close').length === 2,
    4000,
    'retried close attempt',
  );
});

test('stop and DELETE stop non-terminal native sessions and mark them terminal', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_LAUNCH_NON_TERMINAL: '1',
      FAKE_SESSION_ID: 'chat-sess-1',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
    },
  });
  const runId = 'run-nonterminal-stop';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'chat work',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  assert.equal(started.json.orcaSessionId, 'chat-sess-1');
  const workspace = runtime.workspaceFor(runId);
  fs.writeFileSync(path.join(workspace, 'opencode.json'), '{}');
  fs.writeFileSync(path.join(workspace, '.aria-system-prompt.md'), 'prompt');
  const stopped = await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
  assert.equal(stopped.status, 200);
  const view = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(view.json.status, 'CANCELLED');
  assert.equal(fs.existsSync(path.join(workspace, 'opencode.json')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.aria-system-prompt.md')), false);
  await waitFor(
    () => runtime.readLog().some(
      (args) => args[0] === 'terminal' && args[1] === 'close' && args.includes('chat-sess-1'),
    ),
    4000,
    'non-terminal native close call',
  );

  const deleteRunId = 'run-nonterminal-delete';
  const secondStart = await runtime.request('POST', '/api/v1/sessions', {
    runId: deleteRunId,
    prompt: 'chat work',
    orcaAgentId: 'opencode',
  });
  assert.equal(secondStart.status, 202);
  const secondWorkspace = runtime.workspaceFor(deleteRunId);
  fs.writeFileSync(path.join(secondWorkspace, 'opencode.json'), '{}');
  fs.writeFileSync(path.join(secondWorkspace, '.aria-system-prompt.md'), 'prompt');
  const deleted = await runtime.request('DELETE', `/api/v1/sessions/${deleteRunId}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.json.deleted, true);
  assert.equal(fs.existsSync(secondWorkspace), false);
});

test('qoder trust auto-accept does not latch on a failed send and retries', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-trust-fail',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_TRUST_PROMPT_TRANSCRIPT]),
      FAKE_TRUST_SEND_FAIL: '1',
      ORCA_TURN_TIMEOUT_MS: '8000',
    },
  });
  const runId = 'run-qoder-trust-fail';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'send').length >= 2,
    4000,
    'trust send retry',
  );
  const sends = runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'send');
  assert.ok(sends.length >= 2, `expected retries after failed send, got ${sends.length}`);
  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
});

test('native polling tolerates transient missing entries beyond two blips', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-blip',
      FAKE_NATIVE_COMPLETE_AFTER: '9',
      FAKE_NATIVE_BLIP_AT: '3',
      FAKE_NATIVE_BLIP_LENGTH: '2',
      FAKE_AGENT_ID: 'opencode',
      ORCA_TURN_TIMEOUT_MS: '6000',
    },
  });
  const runId = 'run-native-blip';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'blip test',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'blip session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  const listCalls = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'list');
  assert.ok(listCalls.length >= 9, `polling should continue past transient blips, got ${listCalls.length} calls`);
});

test('native polling fails fast when the launched session can never be observed', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_SESSION_ID: 'orca-sess-never-seen',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      ORCA_TURN_TIMEOUT_MS: '1500',
    },
  });
  const runId = 'run-native-never-seen';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'never seen',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 5000, 'never-seen session finish');
  assert.equal(finished.status, 'FAILED');
  assert.match(finished.errorMessage, /could not be observed/);
});

test('native opencode TUI completes when response text quotes the auth banner and active words', async (t) => {
  const transcript = `${OPENCODE_TUI_TRANSCRIPT}\nThe note explains "Not Login Please Auth" while still working on retries`;
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-quoted',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'opencode',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([transcript]),
      ORCA_TURN_TIMEOUT_MS: '2000',
    },
  });
  const runId = 'run-tui-quoted';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'quoted output',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'quoted transcript finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
});

test('session start awaits gh auth setup-git before spawning the agent', async (t) => {
  const ghDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-fake-gh-'));
  t.after(() => fs.rmSync(ghDir, { recursive: true, force: true }));
  const marker = path.join(ghDir, 'gh-done');
  const script = `#!/usr/bin/env node
setTimeout(() => {
  require('fs').writeFileSync(${JSON.stringify(marker)}, 'done');
}, 300);
`;
  fs.writeFileSync(path.join(ghDir, 'gh'), script, { mode: 0o755 });
  const runtime = await startRuntime(t, {
    env: { PATH: `${ghDir}${path.delimiter}${process.env.PATH}` },
  });
  const runId = 'run-gh-await';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'hello',
    env: { GITHUB_TOKEN: 'ghp_ghawait_token_1234567890' },
  });
  assert.equal(started.status, 202);
  assert.equal(fs.existsSync(marker), true, 'gh auth setup-git must be awaited before the session starts');
  await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'gh await session completion');
});

test('sessions Map evicts the oldest terminal sessions beyond ORCA_MAX_SESSIONS', async (t) => {
  const runtime = await startRuntime(t, { env: { ORCA_MAX_SESSIONS: '2' } });
  const runIds = ['run-cap-1', 'run-cap-2', 'run-cap-3'];
  for (const runId of runIds) {
    const started = await runtime.request('POST', '/api/v1/sessions', { runId, prompt: 'hello' });
    assert.equal(started.status, 202);
    await waitFor(async () => {
      const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
      return response.json && response.json.status === 'COMPLETED' ? response.json : null;
    }, 8000, `${runId} completion`);
  }
  const first = await runtime.request('GET', '/api/v1/sessions/run-cap-1');
  assert.equal(first.status, 404, 'oldest terminal session should be evicted');
  const second = await runtime.request('GET', '/api/v1/sessions/run-cap-2');
  assert.equal(second.status, 200);
  const third = await runtime.request('GET', '/api/v1/sessions/run-cap-3');
  assert.equal(third.status, 200);
});

test('detectTerminalAuthFailure ignores quoted prose and active words in response text', async () => {
  const { detectTerminalAuthFailure, detectQoderTurnComplete } = await import('./native-detection.mjs');
  assert.equal(detectTerminalAuthFailure('The CLI printed "Not Login Please Auth" earlier.', 'qoder'), null);
  assert.equal(detectTerminalAuthFailure('> Not Login Please Auth', 'qoder'), null);
  assert.equal(detectTerminalAuthFailure('Run `Not Login Please Auth` to see the banner', 'qoder'), null);
  assert.ok(detectTerminalAuthFailure('qodercli: not login please auth', 'qoder'));
  assert.ok(detectTerminalAuthFailure('Not Login Please Auth', undefined));
  const quotedTranscript = `${QODER_SCREEN_TRANSCRIPT}\nThe docs mention "Not Login Please Auth" in a note.`;
  assert.equal(detectTerminalAuthFailure(quotedTranscript, 'qoder'), null);
  assert.equal(detectQoderTurnComplete(quotedTranscript, 'qoder'), true);
});

test('turn completion ignores active words in ordinary response text after a settled response', async () => {
  const { detectOpenCodeTurnComplete, detectQoderTurnComplete } = await import('./native-detection.mjs');
  assert.equal(
    detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 8.1s\n  ┃ The report is still working on details', 'opencode'),
    true,
  );
  assert.equal(
    detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 8.1s\n  It said "thinking" in the notes', 'opencode'),
    true,
  );
  assert.equal(detectQoderTurnComplete('▪ answer\nIt is generating the summary with running totals', 'qoder'), true);
  assert.equal(detectQoderTurnComplete('▪ answer\nQuote: "working on it"', 'qoder'), true);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 8.1s\n  Thinking', 'opencode'), false);
  assert.equal(detectOpenCodeTurnComplete('  ▣  Build · Big Pickle · 8.1s\n  working…', 'opencode'), false);
  assert.equal(detectQoderTurnComplete('▪ answer\n  Running on it', 'qoder'), false);
});

test('detectQoderTrustPrompt ignores quoted or prose mentions of trust folder', async () => {
  const { detectQoderTrustPrompt } = await import('./native-detection.mjs');
  assert.equal(detectQoderTrustPrompt('The UI shows "Trust folder" in the docs', 'qoder'), false);
  assert.equal(detectQoderTrustPrompt('Trust folder', 'qoder'), true);
  assert.equal(detectQoderTrustPrompt('Do you trust the files in this folder?', 'qoder'), true);
});

test('extractQoderAssistantOutput returns clean replies and strips TUI chrome, ANSI, logo, tips, footer and composer', async () => {
  const { extractQoderAssistantOutput } = await import('./native-detection.mjs');
  assert.equal(typeof extractQoderAssistantOutput, 'function');
  assert.equal(extractQoderAssistantOutput(QODER_SCREEN_TRANSCRIPT), 'PROBE-SCREEN-OK-1234');

  const ESC = String.fromCharCode(27);
  const multiline = [
    `${ESC}[1m   ██████   Qoder CLI v1.2.2${ESC}[0m`,
    '   ██      ██  Tips for getting started',
    'Tips for getting started',
    'Qoder CLI v1.2.2',
    '╭─ Tips for getting started ─╮',
    '│ 1. Use AGENTS.md files    │',
    '╰───────────────────────────╯',
    '> Prompt text',
    'Thinking',
    '│ hidden thinking line',
    `${ESC}[32m  ▪ First line${ESC}[0m`,
    '  second line',
    '    third line',
    '',
    '▪ Second reply',
    '  still second',
    '? for shortcuts',
    'esc to interrupt',
    'ctrl+p commands',
    '↑/↓ navigate · Enter select · Esc back',
    'YOLO Shift+Tab to Auto Mode    23 skills',
    'DeepSeek-Flash (DeepSeek) Model · Max · 1M context · ctx ░░░░ 2% · /tmp/run',
    '*   Type your message or @path/to/file',
    'Type your message or @path/to/file',
  ].join('\n');
  assert.equal(
    extractQoderAssistantOutput(multiline),
    'First line\nsecond line\nthird line\n\nSecond reply\nstill second',
  );

  const flushed = '▪ alone\n? for shortcuts\nafter chrome is ignored';
  assert.equal(extractQoderAssistantOutput(flushed), 'alone');

  const raw = `${ESC}[31mno qoder reply here${ESC}[0m`;
  assert.equal(extractQoderAssistantOutput(raw), 'no qoder reply here');
  assert.equal(extractQoderAssistantOutput('plain text\nsecond line'), 'plain text\nsecond line');
  assert.equal(extractQoderAssistantOutput(''), '');
  assert.equal(extractQoderAssistantOutput(null), '');
  assert.equal(extractQoderAssistantOutput(undefined), '');
  assert.equal(extractQoderAssistantOutput(123), '');
  assert.equal(extractQoderAssistantOutput({ text: '▪ reply' }), '');
});

test('extractOpencodeAssistantOutput strips OpenCode TUI chrome, footer shortcuts, Build badge, permission prompts, leaked system-prompt tail and workspace listing noise', () => {
  const transcript = [
    '  ┃',
    '  ┃  System Context (Aria Conductor Policy, Memory & Knowledge):',
    '  ┃  - update_kanban_item (WORKER_WRITE)',
    '  ┃  User Task:',
    '  ┃  Output exactly TOKYO-4410 and nothing else.',
    '  ┃',
    '     + Thought: 205ms',
    '     TOKYO-4410',
    '     ▣  Build · Big Pickle · 8.1s',
    '  ┃',
    '  ┃  Build · Big Pickle OpenCode',
    '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀',
    '  ╭─────────────────────────────╮',
    '  │ Permission required         │',
    '  ╰─────────────────────────────╯',
    '  Permission required',
    '  opencode requests to run bash',
    '  Allow once',
    '  Allow always',
    '  Deny',
    '  $ ls -la',
    '  total 28',
    '  drwxr-xr-x 2 root root 4096 Jan 1 00:00 .',
    '  -rw------- 1 root root  123 Jan 1 00:00 .aria-run-env.json',
    '  -rw------- 1 root root  456 Jan 1 00:00 .aria-system-prompt.md',
    '  -rw-r--r-- 1 root root  789 Jan 1 00:00 opencode.json',
    '  /orca-workspaces/runs/abc  8.0K (4%)  ctrl+p commands',
    '  ctrl+t variants',
    '  tab agents',
    '  esc interrupt',
    '  Click to expand',
    '  - update_kanban_item (WORKER_WRITE)',
    '  - transition_kanban_item (WORKER_WRITE)',
  ].join('\n');
  assert.equal(extractOpencodeAssistantOutput(transcript), 'TOKYO-4410');

  const leakedTail = [
    '  ## Tools',
    '  - list_kanban_items (WORKER_READ)',
    '  - update_kanban_item (WORKER_WRITE)',
    '     R2DEV_KB_OK_8812',
    '  ───',
  ].join('\n');
  assert.equal(extractOpencodeAssistantOutput(leakedTail), 'R2DEV_KB_OK_8812');
});

test('extractOpencodeAssistantOutput preserves plain non-TUI OpenCode replies unchanged', () => {
  const plain = 'Plain OpenCode reply\nsecond line';
  assert.equal(extractOpencodeAssistantOutput(plain), plain);
  const markdown = '# Result\n\n- item one\n- item two\n  continuation\n\n| col | val |\n| --- | --- |\n| a | 1 |';
  assert.equal(extractOpencodeAssistantOutput(markdown), markdown);
});

test('extractOpencodeAssistantOutput returns empty string for empty or whitespace input', () => {
  assert.equal(extractOpencodeAssistantOutput(''), '');
  assert.equal(extractOpencodeAssistantOutput('   \n\t\r\n  '), '');
  assert.equal(extractOpencodeAssistantOutput(null), '');
  assert.equal(extractOpencodeAssistantOutput(undefined), '');
  assert.equal(extractOpencodeAssistantOutput(123), '');
});

test('extractOpencodeAssistantOutput preserves tokens and multi-line markdown replies exactly', () => {
  const transcript = [
    '  ┃  reply with both tokens',
    '     + Thought: 140ms',
    '     TOKYO-4410',
    '     R2DEV_KB_OK_8812',
    '     ## Summary',
    '     - First point',
    '     - Second point',
    '       nested detail',
    '     ```js',
    '     const answer = 42;',
    '     ```',
    '     ▣  Build · Big Pickle · 2.4s',
    '  ┃  Build · Big Pickle OpenCode',
  ].join('\n');
  assert.equal(
    extractOpencodeAssistantOutput(transcript),
    'TOKYO-4410\nR2DEV_KB_OK_8812\n## Summary\n- First point\n- Second point\n  nested detail\n```js\nconst answer = 42;\n```',
  );
});

test('extractOpencodeAssistantOutput falls back to stripped trimmed original text when filtering empties output', () => {
  assert.equal(extractOpencodeAssistantOutput('Deny'), 'Deny');
  assert.equal(extractOpencodeAssistantOutput('  ▣ short reply  '), '▣ short reply');
});

test('GET /capabilities falls back to qodercli --list-models when orca-ide reports no qoder models', async (t) => {
  const ESC = String.fromCharCode(27);
  const runtime = await startRuntime(t, {
    env: {
      FAKE_QODER_MODELS: 'empty',
      FAKE_QODERCLI_OUTPUT: `${ESC}[32mQoder CLI v1.2.5${ESC}[0m\nAvailable models:\n╭─ Tips ─╮\nqoder-efficient\nqoder-efficient\nqoder-performance\n`,
    },
  });
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.modelsByAgent.qoder, [
    { id: 'qoder-efficient', label: 'qoder-efficient' },
    { id: 'qoder-performance', label: 'qoder-performance' },
  ]);
  assert.equal(response.text.includes('Tips'), false);
  const calls = runtime.readQoderCliLog();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--list-models']);
});

test('GET /capabilities does not invoke the qodercli fallback when orca-ide returns qoder models', async (t) => {
  const runtime = await startRuntime(t);
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.modelsByAgent.qoder, [{ id: 'qoder-efficient' }]);
  assert.equal(runtime.readQoderCliLog().length, 0);
});

test('GET /capabilities returns empty qoder models when the qodercli fallback fails or times out', async (t) => {
  const failing = await startRuntime(t, {
    env: { FAKE_QODER_MODELS: 'empty', FAKE_QODERCLI_FAIL: '1' },
  });
  const failed = await failing.request('GET', '/capabilities');
  assert.equal(failed.status, 200);
  assert.deepEqual(failed.json.modelsByAgent.qoder, []);
  assert.equal(failing.readQoderCliLog().length, 1);

  const hanging = await startRuntime(t, {
    env: {
      FAKE_QODER_MODELS: 'empty',
      FAKE_QODERCLI_HANG: '1',
      ORCA_QODER_LIST_MODELS_TIMEOUT_MS: '250',
    },
  });
  const startedAt = Date.now();
  const timedOut = await hanging.request('GET', '/capabilities');
  assert.equal(timedOut.status, 200);
  assert.deepEqual(timedOut.json.modelsByAgent.qoder, []);
  assert.ok(Date.now() - startedAt < 4000, 'fallback must be bounded by its timeout');
});

test('qoder model fallback uses the .pat_env token and keeps the exec function injectable', async (t) => {
  const q = String.fromCharCode(39);
  const bs = String.fromCharCode(92);
  const quotePat = (value) => q + String(value).split(q).join(q + bs + q + q) + q;
  const token = "qoder'pat-file-1234";
  const runtime = await startRuntime(t, { env: { FAKE_QODER_MODELS: 'empty' } });
  const qoderDir = path.join(runtime.home, '.qoder');
  fs.mkdirSync(qoderDir, { recursive: true });
  fs.writeFileSync(
    path.join(qoderDir, '.pat_env'),
    `export QODER_PERSONAL_ACCESS_TOKEN=${quotePat(token)}\n`,
    { mode: 0o600 },
  );
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  assert.equal(response.text.includes(token), false);
  const calls = runtime.readQoderCliLog();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].hasPat, true);

  const { discoverQoderModels } = await import('./qoder-models.mjs');
  const execCalls = [];
  const execOk = (bin, args, options, callback) => {
    execCalls.push({ bin, args, options });
    callback(null, '\u001b[36mQoder CLI\u001b[0m\nAvailable models:\nmodel-a\nmodel-a\nmodel-b\n', '');
  };
  const models = await discoverQoderModels({
    bin: 'qodercli', env: { PATH: '/usr/bin' }, timeoutMs: 8000, maxBuffer: 4096, token: null, exec: execOk,
  });
  assert.deepEqual(models, [
    { id: 'model-a', label: 'model-a' },
    { id: 'model-b', label: 'model-b' },
  ]);
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].bin, 'qodercli');
  assert.deepEqual(execCalls[0].args, ['--list-models']);
  assert.equal(execCalls[0].options.timeout <= 8000, true);

  const failedModels = await discoverQoderModels({
    bin: 'qodercli', env: {}, timeoutMs: 8000, maxBuffer: 4096, token: null,
    exec: (bin, args, options, callback) => callback(new Error('boom'), '', ''),
  });
  assert.deepEqual(failedModels, []);
  const thrownModels = await discoverQoderModels({
    bin: 'qodercli', env: {}, timeoutMs: 8000, maxBuffer: 4096, token: null,
    exec: () => { throw new Error('sync boom'); },
  });
  assert.deepEqual(thrownModels, []);
  const secretModels = await discoverQoderModels({
    bin: 'qodercli', env: {}, timeoutMs: 8000, maxBuffer: 4096, token: 'secret-token-1234',
    exec: (bin, args, options, callback) => callback(null, 'secret-token-1234\nmodel-c\n', ''),
  });
  assert.deepEqual(secretModels, [{ id: 'model-c', label: 'model-c' }]);
});

test('Qoder PAT is forwarded to a qoder native launch, written to a 0600 .pat_env file and redacted from responses', async (t) => {
  const q = String.fromCharCode(39);
  const bs = String.fromCharCode(92);
  const quotePat = (value) => q + String(value).split(q).join(q + bs + q + q) + q;
  const pat = "pat'secret-value-1234";
  const transcript = [
    '> output the pat',
    `▪ ${pat}`,
    '? for shortcuts',
  ].join('\n');
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-pat-forward',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([transcript]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-pat-env';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'hello',
    orcaAgentId: 'qoder',
    env: { QODER_PERSONAL_ACCESS_TOKEN: pat },
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'pat env session completion');
  assert.equal(finished.outputText, '[REDACTED]');
  assert.equal(finished.outputText.includes(pat), false);
  assert.equal(fs.existsSync(path.join(runtime.stateDir, 'qoder-pat-env')), true);

  const patFile = path.join(runtime.home, '.qoder', '.pat_env');
  assert.equal(fs.existsSync(patFile), true);
  assert.equal(
    fs.readFileSync(patFile, 'utf8'),
    `export QODER_PERSONAL_ACCESS_TOKEN=${quotePat(pat)}\n`,
  );
  assert.equal(fs.statSync(patFile).mode & 0o777, 0o600);

  const logs = runtime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes(pat), false);
});

test('Qoder PAT is redacted from session outputText, toolCalls, errors and server logs', async (t) => {
  const pat = 'qoder-pat-redact-1234';
  const runtime = await startRuntime(t);
  const leakRun = 'run-qoder-pat-leak';
  await runtime.request('POST', '/api/v1/sessions', {
    runId: leakRun,
    prompt: `emit-qoder-pat secret=${pat}`,
    env: { QODER_PERSONAL_ACCESS_TOKEN: pat },
  });
  const leaked = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${leakRun}`);
    return response.json && response.json.status === 'COMPLETED' ? response : null;
  }, 8000, 'pat leak session completion');
  assert.equal(leaked.text.includes(pat), false);
  assert.match(leaked.json.outputText, /\[REDACTED\]/);
  assert.equal(leaked.json.toolCalls.length, 1);
  assert.match(String(leaked.json.toolCalls[0].arguments), /\[REDACTED\]/);
  assert.match(String(leaked.json.toolCalls[0].result), /\[REDACTED\]/);

  const failRun = 'run-qoder-pat-fail';
  await runtime.request('POST', '/api/v1/sessions', {
    runId: failRun,
    prompt: `fail-qoder-pat secret=${pat}`,
    env: { QODER_PERSONAL_ACCESS_TOKEN: pat },
  });
  const failed = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${failRun}`);
    return response.json && response.json.status === 'FAILED' ? response : null;
  }, 8000, 'pat fail session');
  assert.equal(failed.text.includes(pat), false);
  assert.match(failed.json.errorMessage, /\[REDACTED\]/);

  const logs = runtime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes(pat), false);
});

test('native qoder launch receives QODER_PERSONAL_ACCESS_TOKEN in the agent env', async (t) => {
  const pat = 'qoder-native-pat-1234';
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-pat',
      FAKE_NATIVE_COMPLETE_AFTER: '2',
      FAKE_AGENT_ID: 'qoder',
    },
  });
  const runId = 'run-qoder-native-pat';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId, prompt: 'qoder task', orcaAgentId: 'qoder', env: { QODER_PERSONAL_ACCESS_TOKEN: pat },
  });
  assert.equal(started.status, 202);
  await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder pat native completion');
  assert.equal(fs.existsSync(path.join(runtime.stateDir, 'qoder-pat-env')), true);
  const patFile = path.join(runtime.home, '.qoder', '.pat_env');
  assert.equal(fs.statSync(patFile).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(patFile, 'utf8').includes(pat), true);
});

test('PUT /api/v1/qoder/credential persists the PAT env file, clears the model cache and runs discovery', async (t) => {
  const pat = 'qoder-pat-sync-1234';
  const rawPat = 'qoder-pat-raw-5678';
  const runtime = await startRuntime(t);
  const patFile = path.join(runtime.home, '.qoder', '.pat_env');
  const modelsCalls = () => runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'models');

  const unauth = await runtime.request('PUT', '/api/v1/qoder/credential', { token: pat }, { auth: false });
  assert.equal(unauth.status, 401);

  const blank = await runtime.request('PUT', '/api/v1/qoder/credential', { token: '   ' });
  assert.equal(blank.status, 400);
  assert.equal(blank.json.error, 'token is required');
  assert.equal(fs.existsSync(patFile), false);

  const invalidJson = await fetch(`${runtime.baseUrl}/api/v1/qoder/credential`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      'Content-Type': 'application/json',
    },
    body: '{"token":"LEAK_SECRET_BODY_VALUE',
  });
  const invalidText = await invalidJson.text();
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidText.includes('LEAK_SECRET_BODY_VALUE'), false);

  const first = await runtime.request('GET', '/capabilities');
  assert.equal(first.status, 200);
  assert.equal(modelsCalls().length, 3);

  const synced = await runtime.request('PUT', '/api/v1/qoder/credential', { token: pat });
  assert.equal(synced.status, 200);
  assert.equal(synced.json.ok, true);
  assert.equal(synced.json.synced, true);
  assert.equal(synced.json.modelCount, 2);
  assert.equal(synced.json.models.length, 2);
  assert.equal(synced.text.includes(pat), false);
  assert.equal(fs.existsSync(patFile), true);
  assert.equal(
    fs.readFileSync(patFile, 'utf8'),
    `export QODER_PERSONAL_ACCESS_TOKEN='${pat}'\n`,
  );
  assert.equal(fs.statSync(patFile).mode & 0o777, 0o600);

  const qoderCliCalls = runtime.readQoderCliLog();
  assert.ok(qoderCliCalls.length >= 1);
  assert.deepEqual(qoderCliCalls[qoderCliCalls.length - 1].args, ['--list-models']);
  assert.equal(qoderCliCalls[qoderCliCalls.length - 1].hasPat, true);

  const second = await runtime.request('GET', '/capabilities');
  assert.equal(second.status, 200);
  assert.equal(modelsCalls().length, 6);

  const rawResponse = await fetch(`${runtime.baseUrl}/api/v1/qoder/credential`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      'Content-Type': 'text/plain',
    },
    body: `  ${rawPat}  `,
  });
  const rawJson = await rawResponse.json();
  assert.equal(rawResponse.status, 200);
  assert.equal(rawJson.synced, true);
  assert.equal(fs.readFileSync(patFile, 'utf8').includes(rawPat), true);
  assert.equal(JSON.stringify(rawJson).includes(rawPat), false);

  const logs = runtime.logs();
  const combinedLogs = `${logs.stdout}\n${logs.stderr}`;
  assert.equal(combinedLogs.includes(pat), false);
  assert.equal(combinedLogs.includes(rawPat), false);
});

test('DELETE /api/v1/qoder/credential removes the PAT env file and clears the model cache', async (t) => {
  const pat = 'qoder-pat-delete-1234';
  const runtime = await startRuntime(t);
  const patFile = path.join(runtime.home, '.qoder', '.pat_env');
  const modelsCalls = () => runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'models');

  const synced = await runtime.request('PUT', '/api/v1/qoder/credential', { token: pat });
  assert.equal(synced.status, 200);
  assert.equal(fs.existsSync(patFile), true);

  const first = await runtime.request('GET', '/capabilities');
  assert.equal(first.status, 200);
  assert.equal(modelsCalls().length, 3);

  const unauth = await runtime.request('DELETE', '/api/v1/qoder/credential', undefined, { auth: false });
  assert.equal(unauth.status, 401);

  const deleted = await runtime.request('DELETE', '/api/v1/qoder/credential');
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json, { ok: true, deleted: true });
  assert.equal(fs.existsSync(patFile), false);

  const second = await runtime.request('GET', '/capabilities');
  assert.equal(second.status, 200);
  assert.equal(modelsCalls().length, 6);
});

test('container QODER_PERSONAL_ACCESS_TOKEN is redacted and only forwarded to qoder agents', async (t) => {
  const pat = 'qoder-container-pat-1234';
  const runtime = await startRuntime(t, { env: { QODER_PERSONAL_ACCESS_TOKEN: pat } });
  const opencodeRunId = 'run-qoder-container-pat';
  await runtime.request('POST', '/api/v1/sessions', { runId: opencodeRunId, prompt: 'hello' });
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${opencodeRunId}`);
    return response.json && response.json.status === 'COMPLETED' ? response : null;
  }, 8000, 'container pat completion');
  assert.equal(finished.text.includes(pat), false);
  assert.equal(JSON.parse(finished.json.outputText).hasQoderPat, false);
  const logs = runtime.logs();
  assert.equal(`${logs.stdout}\n${logs.stderr}`.includes(pat), false);

  const qoderRuntime = await startRuntime(t, {
    env: {
      QODER_PERSONAL_ACCESS_TOKEN: pat,
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-container-pat',
      FAKE_NATIVE_COMPLETE_AFTER: '2',
      FAKE_AGENT_ID: 'qoder',
    },
  });
  await qoderRuntime.request('POST', '/api/v1/sessions', {
    runId: 'run-qoder-container-native-pat',
    prompt: 'qoder task',
    orcaAgentId: 'qoder',
  });
  await waitFor(async () => {
    const response = await qoderRuntime.request('GET', '/api/v1/sessions/run-qoder-container-native-pat');
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response : null;
  }, 8000, 'container qoder pat native completion');
  assert.equal(fs.existsSync(path.join(qoderRuntime.stateDir, 'qoder-pat-env')), true);
});

test('native qoder TUI exposes only the clean assistant reply in the session output', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-clean',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_SCREEN_TRANSCRIPT]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-clean';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'Output exactly PROBE-SCREEN-OK-1234 and nothing else.',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder clean output finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.equal(finished.outputText, 'PROBE-SCREEN-OK-1234');
});

test('native qoder clean output still redacts the PAT after extraction', async (t) => {
  const pat = 'qoder-clean-pat-1234';
  const transcript = [
    '> output the token',
    `▪ echo ${pat}`,
    '? for shortcuts',
  ].join('\n');
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-clean-pat',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([transcript]),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-qoder-clean-pat';
  await runtime.request('POST', '/api/v1/sessions', {
    runId, prompt: 'qoder task', orcaAgentId: 'qoder', env: { QODER_PERSONAL_ACCESS_TOKEN: pat },
  });
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response : null;
  }, 8000, 'qoder clean pat finish');
  assert.equal(finished.json.outputText, 'echo [REDACTED]');
  assert.equal(finished.text.includes(pat), false);
});

test('reclaimStaleOrcadLock reclaims a foreign-hostname lock and removes stale runtime.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orcad-lock-foreign-'));
  try {
    const lockPath = path.join(dir, 'orcad.lock');
    const runtimePath = path.join(dir, 'runtime.json');
    fs.writeFileSync(lockPath, JSON.stringify({ hostname: 'other-host', pid: 1234 }));
    fs.writeFileSync(runtimePath, JSON.stringify({ pid: 1234 }));
    const result = reclaimStaleOrcadLock(dir, 'this-host', () => true);
    assert.deepEqual(result, {
      reclaimed: true,
      reason: 'foreign-hostname',
      hostname: 'other-host',
      pid: 1234,
      removedLock: true,
      removedRuntimeJson: true,
    });
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.existsSync(runtimePath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reclaimStaleOrcadLock reclaims a dead-PID same-hostname lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orcad-lock-dead-'));
  try {
    const lockPath = path.join(dir, 'orcad.lock');
    const runtimePath = path.join(dir, 'runtime.json');
    fs.writeFileSync(lockPath, JSON.stringify({ hostname: 'this-host', pid: 9999 }));
    fs.writeFileSync(runtimePath, JSON.stringify({ pid: 9999 }));
    const result = reclaimStaleOrcadLock(dir, 'this-host', (pid) => pid !== 9999);
    assert.deepEqual(result, {
      reclaimed: true,
      reason: 'dead-pid',
      hostname: 'this-host',
      pid: 9999,
      removedLock: true,
      removedRuntimeJson: true,
    });
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.existsSync(runtimePath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reclaimStaleOrcadLock preserves a live same-hostname lock untouched', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orcad-lock-live-'));
  try {
    const lockPath = path.join(dir, 'orcad.lock');
    const runtimePath = path.join(dir, 'runtime.json');
    const lockContent = JSON.stringify({ hostname: 'this-host', pid: 4321 });
    const runtimeContent = JSON.stringify({ pid: 4321 });
    fs.writeFileSync(lockPath, lockContent);
    fs.writeFileSync(runtimePath, runtimeContent);
    const result = reclaimStaleOrcadLock(dir, 'this-host', () => true);
    assert.deepEqual(result, {
      reclaimed: false,
      reason: 'live',
      hostname: 'this-host',
      pid: 4321,
    });
    assert.equal(fs.readFileSync(lockPath, 'utf8'), lockContent);
    assert.equal(fs.readFileSync(runtimePath, 'utf8'), runtimeContent);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reclaimStaleOrcadLock is a safe no-op when the lock is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orcad-lock-missing-'));
  try {
    const result = reclaimStaleOrcadLock(dir, 'this-host', () => true);
    assert.deepEqual(result, { reclaimed: false, reason: 'missing' });
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reclaimStaleOrcadLock reclaims a malformed lock and removes a dead runtime.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-orcad-lock-malformed-'));
  try {
    const lockPath = path.join(dir, 'orcad.lock');
    const runtimePath = path.join(dir, 'runtime.json');
    fs.writeFileSync(lockPath, 'not a valid orcad lock');
    fs.writeFileSync(runtimePath, JSON.stringify({ pid: 5555 }));
    const result = reclaimStaleOrcadLock(dir, 'this-host', () => false);
    assert.deepEqual(result, {
      reclaimed: true,
      reason: 'malformed',
      removedLock: true,
      removedRuntimeJson: true,
    });
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.existsSync(runtimePath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('native polling stays alive when agent list omits the entry but terminal read succeeds', async (t) => {
  const omittedFrames = Array.from({ length: 6 }, () => QODER_MULTI_STEP_ACTIVE_TRANSCRIPT)
    .concat([QODER_MULTI_STEP_DONE_TRANSCRIPT]);
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-omitted-entry',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_NATIVE_BLIP_AT: '1',
      FAKE_NATIVE_BLIP_LENGTH: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify(omittedFrames),
      ORCA_TURN_TIMEOUT_MS: '5000',
    },
  });
  const runId = 'run-native-omitted-entry';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'omitted entry',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'omitted entry session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  assert.match(finished.outputText, /DONE-QODER-4021/);
  const listCalls = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'list');
  assert.ok(listCalls.length >= 6, `polling should continue past missing entry threshold, got ${listCalls.length}`);
});

test('qoder settings models parse providers without exposing secrets and resolve ids and labels', async () => {
  const { parseQoderSettingsModels, resolveQoderSettingsModelId } = await import('./qoder-models.mjs');
  const raw = JSON.stringify({
    theme: 'dark',
    providers: {
      p1: {
        apiKey: 'SECRET_QODER_SETTINGS_KEY',
        baseUrl: 'https://secret-provider.example/v1',
        authType: 'pat',
        headers: { Authorization: 'Bearer SECRET_HEADER' },
        model: 'custom-default',
        models: [
          'plain-model',
          { model: 'obj-model', displayName: 'Object Model' },
          { id: 'id-model', label: 'ID Model' },
          { model: 'obj-model', displayName: 'Duplicate Model' },
          { model: '[REDACTED]', displayName: 'Skipped Redacted' },
          { model: 'empty-label', displayName: '' },
        ],
      },
      p2: { model: 'custom-default', models: ['plain-model'] },
      p3: 'not-an-object',
    },
  });
  const models = parseQoderSettingsModels(raw);
  assert.deepEqual(models, [
    { id: 'plain-model', label: 'plain-model' },
    { id: 'obj-model', label: 'Object Model' },
    { id: 'id-model', label: 'ID Model' },
    { id: 'empty-label', label: 'empty-label' },
    { id: 'custom-default', label: 'custom-default' },
  ]);
  for (const model of models) {
    assert.deepEqual(Object.keys(model).sort(), ['id', 'label']);
  }
  const serialized = JSON.stringify(models);
  for (const secret of [
    'SECRET_QODER_SETTINGS_KEY', 'secret-provider.example', 'SECRET_HEADER', 'authType', 'apiKey', 'baseUrl',
  ]) {
    assert.equal(serialized.includes(secret), false, `settings models leaked ${secret}`);
  }
  assert.deepEqual(parseQoderSettingsModels(''), []);
  assert.deepEqual(parseQoderSettingsModels('{broken'), []);
  assert.deepEqual(parseQoderSettingsModels(null), []);
  assert.deepEqual(parseQoderSettingsModels({ providers: {} }), []);
  assert.deepEqual(parseQoderSettingsModels('[]'), []);

  assert.equal(resolveQoderSettingsModelId(raw, 'Object Model'), 'obj-model');
  assert.equal(resolveQoderSettingsModelId(raw, 'obj-model'), 'obj-model');
  assert.equal(resolveQoderSettingsModelId(raw, 'id model'), 'id-model');
  assert.equal(resolveQoderSettingsModelId(raw, 'PLAIN-MODEL'), 'plain-model');
  assert.equal(resolveQoderSettingsModelId(raw, '  Object Model  '), 'obj-model');
  assert.equal(resolveQoderSettingsModelId(raw, '  unknown-model  '), 'unknown-model');
  assert.equal(resolveQoderSettingsModelId(raw, '   '), null);
  assert.equal(resolveQoderSettingsModelId(raw, ''), null);
  assert.equal(resolveQoderSettingsModelId('{broken', ' raw-model '), 'raw-model');
});

test('discoverQoderModels merges CLI models with settings file models and keeps settings models on CLI failure', async (t) => {
  const { discoverQoderModels } = await import('./qoder-models.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-qoder-settings-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    providers: {
      custom: {
        apiKey: 'SECRET_QODER_DISCOVERY_KEY',
        models: [
          { model: 'cli-dup', displayName: 'Custom Duplicate' },
          { model: 'settings-only', displayName: 'Settings Only' },
          'settings-plain',
        ],
      },
    },
  }));
  const execOk = (bin, args, options, callback) => {
    callback(null, 'cli-first\ncli-dup\n', '');
  };
  const merged = await discoverQoderModels({ settingsPath, exec: execOk });
  assert.deepEqual(merged, [
    { id: 'cli-first', label: 'cli-first' },
    { id: 'cli-dup', label: 'cli-dup' },
    { id: 'settings-only', label: 'Settings Only' },
    { id: 'settings-plain', label: 'settings-plain' },
  ]);
  assert.equal(JSON.stringify(merged).includes('SECRET_QODER_DISCOVERY_KEY'), false);

  const failed = await discoverQoderModels({
    settingsPath,
    exec: (bin, args, options, callback) => callback(new Error('cli failed'), '', ''),
  });
  assert.deepEqual(failed, [
    { id: 'cli-dup', label: 'Custom Duplicate' },
    { id: 'settings-only', label: 'Settings Only' },
    { id: 'settings-plain', label: 'settings-plain' },
  ]);

  const thrown = await discoverQoderModels({
    settingsPath,
    exec: () => { throw new Error('sync failure'); },
  });
  assert.deepEqual(thrown, failed);

  const skipped = await discoverQoderModels({
    settingsPath: null,
    exec: (bin, args, options, callback) => callback(null, 'only-cli\n', ''),
  });
  assert.deepEqual(skipped, [{ id: 'only-cli', label: 'only-cli' }]);
});

test('updateQoderSettingsModel atomically preserves settings, resolves labels and protects invalid files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-qoder-settings-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, '.qoder', 'settings.json');
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const original = {
    theme: 'dark',
    model: { preferences: { temperature: 1 }, name: 'old-model' },
    providers: {
      custom: {
        apiKey: 'SECRET_QODER_UPDATE_KEY',
        baseUrl: 'https://internal.example/v1',
        models: [{ model: 'custom-alpha', displayName: 'Alpha Model' }],
      },
    },
  };
  fs.writeFileSync(settingsPath, JSON.stringify(original, null, 2), { mode: 0o644 });

  const updated = updateQoderSettingsModel(settingsPath, 'Alpha Model');
  assert.deepEqual(updated, { updated: true, modelId: 'custom-alpha' });
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(saved.theme, 'dark');
  assert.deepEqual(saved.providers, original.providers);
  assert.deepEqual(saved.model, { preferences: { temperature: 1 }, name: 'custom-alpha' });
  assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(settingsPath)), ['settings.json']);

  fs.chmodSync(settingsPath, 0o600);
  const second = updateQoderSettingsModel(settingsPath, 'plain-model');
  assert.deepEqual(second, { updated: true, modelId: 'plain-model' });
  assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);

  const badPath = path.join(dir, 'bad.json');
  fs.writeFileSync(badPath, '{broken', { mode: 0o600 });
  assert.deepEqual(updateQoderSettingsModel(badPath, 'alpha'), { updated: false, reason: 'invalid_json' });
  assert.equal(fs.readFileSync(badPath, 'utf8'), '{broken');

  const arrayPath = path.join(dir, 'array.json');
  fs.writeFileSync(arrayPath, '[]', { mode: 0o600 });
  assert.deepEqual(updateQoderSettingsModel(arrayPath, 'alpha'), { updated: false, reason: 'invalid_json' });
  assert.equal(fs.readFileSync(arrayPath, 'utf8'), '[]');

  assert.deepEqual(updateQoderSettingsModel(settingsPath, '   '), { updated: false, reason: 'empty' });

  const missingPath = path.join(dir, 'nested', 'missing', 'settings.json');
  assert.deepEqual(updateQoderSettingsModel(missingPath, 'new-model'), { updated: true, modelId: 'new-model' });
  assert.deepEqual(JSON.parse(fs.readFileSync(missingPath, 'utf8')), { model: { name: 'new-model' } });
  assert.equal(fs.statSync(missingPath).mode & 0o777, 0o600);
});

test('native qoder launch updates settings.json, omits --model and --effort, and handles missing settings', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-qoder-launch-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    keep: true,
    model: { preferences: { reasoning: 'high' } },
    providers: {
      custom: {
        apiKey: 'SECRET_QODER_LAUNCH_KEY',
        models: [{ model: 'qoder-custom', displayName: 'Qoder-Custom' }],
      },
    },
  }), { mode: 0o600 });
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-settings',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_AGENT_ID: 'qoder',
      ORCA_QODER_SETTINGS_FILE: settingsPath,
    },
  });
  const runId = 'run-qoder-settings';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder settings task',
    orcaAgentId: 'qoder',
    orcaModelId: 'Qoder-Custom',
    orcaEffort: 'high',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder settings session finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);

  const launch = runtime.readLog().find((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.equal(launch.includes('--model'), false);
  assert.equal(launch.includes('--effort'), false);
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(saved.keep, true);
  assert.equal(saved.model.name, 'qoder-custom');
  assert.deepEqual(saved.model.preferences, { reasoning: 'high' });
  assert.equal(saved.providers.custom.apiKey, 'SECRET_QODER_LAUNCH_KEY');
  assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
  const logs = `${runtime.logs().stdout}\n${runtime.logs().stderr}`;
  assert.equal(logs.includes('SECRET_QODER_LAUNCH_KEY'), false);

  const missingPath = path.join(dir, 'fresh', 'settings.json');
  const freshRuntime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-settings-missing',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_AGENT_ID: 'qoder',
      ORCA_QODER_SETTINGS_FILE: missingPath,
    },
  });
  const freshStarted = await freshRuntime.request('POST', '/api/v1/sessions', {
    runId: 'run-qoder-settings-missing',
    prompt: 'missing settings',
    orcaAgentId: 'qoder',
    orcaModelId: 'brand-new-model',
  });
  assert.equal(freshStarted.status, 202);
  const freshFinished = await waitFor(async () => {
    const response = await freshRuntime.request('GET', '/api/v1/sessions/run-qoder-settings-missing');
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'qoder missing settings session finish');
  assert.equal(freshFinished.status, 'COMPLETED', `unexpected failure: ${freshFinished.errorMessage}`);
  assert.deepEqual(JSON.parse(fs.readFileSync(missingPath, 'utf8')), { model: { name: 'brand-new-model' } });
  assert.equal(fs.statSync(missingPath).mode & 0o777, 0o600);
});

test('concurrent qoder launches serialize settings.json updates without corrupting the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-qoder-concurrent-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settingsPath = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({ keep: true, model: { preferences: { x: 1 } }, providers: {} }), {
    mode: 0o600,
  });
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-concurrent',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_AGENT_ID: 'qoder',
      ORCA_QODER_SETTINGS_FILE: settingsPath,
    },
  });
  const [first, second] = await Promise.all([
    runtime.request('POST', '/api/v1/sessions', {
      runId: 'run-qoder-concurrent-1',
      prompt: 'first',
      orcaAgentId: 'qoder',
      orcaModelId: 'model-one',
    }),
    runtime.request('POST', '/api/v1/sessions', {
      runId: 'run-qoder-concurrent-2',
      prompt: 'second',
      orcaAgentId: 'qoder',
      orcaModelId: 'model-two',
    }),
  ]);
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(saved.keep, true);
  assert.deepEqual(saved.model.preferences, { x: 1 });
  assert.ok(['model-one', 'model-two'].includes(saved.model.name));
  assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});

test('native non-qoder launch retries without model flags on invalid_argument model selection errors', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_NATIVE_COMPLETE_AFTER: '1',
      FAKE_AGENT_ID: 'opencode',
      FAKE_MODEL_FLAG_INVALID_ARGUMENT: '1',
    },
  });
  const runId = 'run-invalid-argument-fallback';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'invalid argument fallback',
    orcaAgentId: 'opencode',
    orcaModelId: 'oc-model-1',
    orcaEffort: 'high',
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && ['COMPLETED', 'FAILED'].includes(response.json.status) ? response.json : null;
  }, 8000, 'invalid argument fallback finish');
  assert.equal(finished.status, 'COMPLETED', `unexpected failure: ${finished.errorMessage}`);
  const launches = runtime.readLog().filter((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.equal(launches.length, 3);
  assert.equal(launches[0].includes('--model'), true);
  assert.equal(launches[0].includes('--effort'), true);
  assert.equal(launches[1].includes('--model'), true);
  assert.equal(launches[1].includes('--effort'), false);
  assert.equal(launches[2].includes('--model'), false);
  assert.equal(launches[2].includes('--effort'), false);
  const logs = `${runtime.logs().stdout}\n${runtime.logs().stderr}`;
  assert.match(logs, /invalid_argument/);
  assert.match(logs, /fallback/i);
});

test('GET /capabilities advertises launch model selection modes for qoder and opencode', async (t) => {
  const runtime = await startRuntime(t);
  const response = await runtime.request('GET', '/capabilities');
  assert.equal(response.status, 200);
  const qoder = response.json.agents.find((agent) => agent.id === 'qoder');
  const opencode = response.json.agents.find((agent) => agent.id === 'opencode');
  assert.equal(qoder.supportsLaunchModelSelection, true);
  assert.equal(qoder.modelSelectionMode, 'settings');
  assert.equal(qoder.name, 'Qoder');
  assert.equal(opencode.supportsLaunchModelSelection, true);
  assert.equal(opencode.modelSelectionMode, 'cli');
  assert.equal(opencode.name, 'OpenCode');
});

test('rewriteLoopbackForContainer leaves loopback and external URLs untouched outside a container', () => {
  const options = { inContainer: false, env: {} };
  for (const url of [
    'http://127.0.0.1:8080/v1',
    'http://localhost:8080/v1',
    'http://[::1]:8080/v1',
    'https://api.example.com/v1',
  ]) {
    assert.equal(rewriteLoopbackForContainer(url, options), url);
  }
  assert.equal(rewriteLoopbackForContainer(null, options), null);
  assert.equal(rewriteLoopbackForContainer('', options), '');
});

test('rewriteLoopbackForContainer rewrites loopback hosts with ORCA_HOST_GATEWAY and preserves URL parts', () => {
  const options = { inContainer: true, env: { ORCA_HOST_GATEWAY: 'host.lan' } };
  assert.equal(rewriteLoopbackForContainer('http://127.0.0.1:8080/v1', options), 'http://host.lan:8080/v1');
  assert.equal(rewriteLoopbackForContainer('http://localhost:8080/v1', options), 'http://host.lan:8080/v1');
  assert.equal(rewriteLoopbackForContainer('http://[::1]:8080/v1', options), 'http://host.lan:8080/v1');
  assert.equal(rewriteLoopbackForContainer('http://localhost:8080', options), 'http://host.lan:8080');
  assert.equal(
    rewriteLoopbackForContainer('https://127.0.0.1:9090/a/b?x=1#frag', options),
    'https://host.lan:9090/a/b?x=1#frag',
  );
  assert.equal(rewriteLoopbackForContainer('https://api.example.com/v1', options), 'https://api.example.com/v1');
  assert.equal(rewriteLoopbackForContainer('not a url', options), 'not a url');

  const detected = rewriteLoopbackForContainer('http://127.0.0.1:8080/v1', {
    env: { ORCA_HOST_GATEWAY: 'gateway.local' },
    existsSync: () => false,
  });
  assert.equal(detected, 'http://gateway.local:8080/v1');
});

test('rewriteLoopbackForContainer resolves container gateways in order and caches resolution', () => {
  const containerCalls = [];
  const optsContainers = {
    inContainer: true,
    env: {},
    canResolve: (host) => {
      containerCalls.push(host);
      return host === 'host.containers.internal';
    },
  };
  assert.equal(
    rewriteLoopbackForContainer('http://127.0.0.1:8080/v1', optsContainers),
    'http://host.containers.internal:8080/v1',
  );
  assert.deepEqual(containerCalls, ['host.containers.internal']);

  const dockerCalls = [];
  const optsDocker = {
    inContainer: true,
    env: {},
    canResolve: (host) => {
      dockerCalls.push(host);
      return host === 'host.docker.internal';
    },
  };
  assert.equal(
    rewriteLoopbackForContainer('http://localhost:8080/v1', optsDocker),
    'http://host.docker.internal:8080/v1',
  );
  assert.deepEqual(dockerCalls, ['host.containers.internal', 'host.docker.internal']);

  const noneCalls = [];
  const optsNone = {
    inContainer: true,
    env: {},
    canResolve: (host) => {
      noneCalls.push(host);
      return false;
    },
  };
  assert.equal(rewriteLoopbackForContainer('http://127.0.0.1:8080/v1', optsNone), 'http://127.0.0.1:8080/v1');
  assert.deepEqual(noneCalls, ['host.containers.internal', 'host.docker.internal']);

  const cachedCalls = [];
  const resolver = (host) => {
    cachedCalls.push(host);
    return host === 'host.containers.internal';
  };
  const cachedOptions = { inContainer: true, env: {}, canResolve: resolver };
  assert.equal(
    rewriteLoopbackForContainer('http://localhost:8080', cachedOptions),
    'http://host.containers.internal:8080',
  );
  assert.equal(
    rewriteLoopbackForContainer('http://127.0.0.1:9090/v1', cachedOptions),
    'http://host.containers.internal:9090/v1',
  );
  assert.deepEqual(cachedCalls, ['host.containers.internal']);
});

test('composeNativePrompt returns the prompt unchanged when systemPrompt is blank', () => {
  assert.equal(composeNativePrompt('', 'do the task'), 'do the task');
  assert.equal(composeNativePrompt('   \n\t ', 'do the task'), 'do the task');
  assert.equal(composeNativePrompt(null, 'do the task'), 'do the task');
});

test('composeNativePrompt prepends system context and user task when systemPrompt is present', () => {
  const composed = composeNativePrompt('Governed Memory and Approved Knowledge', 'do the task');
  assert.equal(
    composed,
    'System Context (Aria Conductor Policy, Memory & Knowledge):\n'
      + 'Governed Memory and Approved Knowledge\n\n'
      + 'User Task:\ndo the task',
  );
});

test('composeNativePrompt truncates oversized system context and points to the workspace file', () => {
  const systemPrompt = 'x'.repeat(16000) + 'OVERFLOW';
  const composed = composeNativePrompt(systemPrompt, 'do the task');
  assert.ok(composed.startsWith(
    'System Context (Aria Conductor Policy, Memory & Knowledge):\n' + 'x'.repeat(16000),
  ));
  assert.equal(composed.includes('OVERFLOW'), false);
  assert.ok(composed.includes('.aria-system-prompt.md'));
  assert.ok(composed.includes('truncated'));
  assert.ok(composed.endsWith('\n\nUser Task:\ndo the task'));

  const exact = composeNativePrompt('y'.repeat(16000), 'do the task');
  assert.equal(exact.includes('truncated'), false);
  assert.ok(exact.startsWith(
    'System Context (Aria Conductor Policy, Memory & Knowledge):\n' + 'y'.repeat(16000),
  ));
});

test('native qoder launch forwards composed systemPrompt in the launch argument', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-qoder-prompt',
      FAKE_NATIVE_COMPLETE_AFTER: '2',
      FAKE_AGENT_ID: 'qoder',
    },
  });
  const runId = 'run-qoder-system-prompt';
  const systemPrompt = 'Governed Memory and Approved Knowledge for qoder';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'qoder task',
    systemPrompt,
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'qoder session completion');

  const launch = runtime.readLog().find((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.ok(launch);
  const promptIndex = launch.indexOf('--prompt');
  assert.ok(promptIndex >= 0);
  assert.equal(launch[promptIndex + 1], composeNativePrompt(systemPrompt, 'qoder task'));
});

test('native opencode launch writes opencode.json permission and system prompt file even without llm', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'orca-sess-opencode-prompt',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'opencode',
    },
  });
  const runId = 'run-opencode-system-prompt';
  const systemPrompt = 'Governed Memory and Approved Knowledge for opencode';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'opencode task',
    systemPrompt,
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);

  const workspace = runtime.workspaceFor(runId);
  const configPath = path.join(workspace, 'opencode.json');
  const promptPath = path.join(workspace, '.aria-system-prompt.md');
  assert.equal(fs.existsSync(configPath), true);
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.notEqual(config.permission && config.permission.external_directory, 'allow');
  assert.deepEqual(config.instructions, ['.aria-system-prompt.md']);
  assert.equal(fs.existsSync(promptPath), true);
  assert.equal(fs.readFileSync(promptPath, 'utf8'), systemPrompt);
  assert.equal(fs.statSync(promptPath).mode & 0o777, 0o600);

  const launch = runtime.readLog().find((args) => args[0] === 'agent' && args[1] === 'launch');
  assert.ok(launch);
  const promptIndex = launch.indexOf('--prompt');
  assert.ok(promptIndex >= 0);
  assert.equal(launch[promptIndex + 1], composeNativePrompt(systemPrompt, 'opencode task'));

  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
});

test('writeOpencodeConfig rewrites loopback LLM baseURL for containers when ORCA_HOST_GATEWAY is set', async (t) => {
  const runtime = await startRuntime(t, { env: { ORCA_HOST_GATEWAY: 'container-gateway.local' } });
  const runId = 'run-container-loopback-llm';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'stay-alive',
    llm: {
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: 'sk-container-loopback-key-123456',
      model: 'demo',
    },
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => fs.existsSync(path.join(workspace, 'opencode.json')), 4000, 'opencode config');
  const config = JSON.parse(fs.readFileSync(path.join(workspace, 'opencode.json'), 'utf8'));
  assert.equal(config.provider.aria.options.baseURL, 'http://container-gateway.local:8080/v1');
  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
});

test('RT-01 strips Qoder tool-call traces from extracted output and assistant messages', async () => {
  const { extractQoderAssistantOutput, sanitizeQoderAssistantMessage } = await import('./native-detection.mjs');
  const ESC = String.fromCharCode(27);
  const transcript = [
    '> inspect the log',
    '▪ Bash(head -c 1200 /tmp/log.txt)',
    '└ line one of tool output',
    '├ line two of tool output',
    `▪ Read(${ESC}[32msrc/app.js${ESC}[0m)`,
    '│ console.log("trace")',
    '▪ The final answer is 42.',
    'It also has a second line.',
    '? for shortcuts',
  ].join('\n');
  assert.equal(
    extractQoderAssistantOutput(transcript),
    'The final answer is 42.\nIt also has a second line.',
  );

  const traceOnly = [
    '▪ Bash(head -c 1200 /tmp/log.txt)',
    '└ tool output line',
    '▪ Read(src/app.js)',
    '│ file line',
  ].join('\n');
  assert.equal(sanitizeQoderAssistantMessage(traceOnly), '');
  assert.equal(
    sanitizeQoderAssistantMessage(`${traceOnly}\n\nFinal prose only`),
    'Final prose only',
  );
  assert.equal(
    sanitizeQoderAssistantMessage('▪ Bash(head -c 1200 /tmp/log.txt)\n└ output\n▪ Clean reply'),
    'Clean reply',
  );
  const markdown = '# Heading\n\n- first\n- second';
  assert.equal(sanitizeQoderAssistantMessage(markdown), markdown);
  assert.equal(sanitizeQoderAssistantMessage(`${ESC}[31m${markdown}${ESC}[0m`), markdown);
  assert.equal(sanitizeQoderAssistantMessage(null), '');
});

test('RT-02 unknown non-health paths fail closed without a bearer token', async (t) => {
  const runtime = await startRuntime(t);
  const unauth = await runtime.request('GET', '/not-api/anything', undefined, { auth: false });
  assert.equal(unauth.status, 401);
  const authed = await runtime.request('GET', '/not-api/anything');
  assert.equal(authed.status, 404);
  const health = await runtime.request('GET', '/health', undefined, { auth: false });
  assert.equal(health.status, 200);
});

test('RT-03 workspace matching parses ISO updatedAt and prefers the newest sibling entry', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'term_sibling_newest',
      FAKE_NATIVE_COMPLETE_AFTER: '100000',
      FAKE_AGENT_ID: 'qoder',
      FAKE_TERMINAL_SCRIPT: JSON.stringify([QODER_THINKING_TRANSCRIPT]),
      FAKE_TERMINAL_ENTRY: '1',
      FAKE_TERMINAL_SIBLINGS: '1',
      ORCA_NATIVE_POLL_MS: '50',
      ORCA_TURN_TIMEOUT_MS: '4000',
    },
  });
  const runId = 'run-iso-newest';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'write a long report',
    orcaAgentId: 'qoder',
  });
  assert.equal(started.status, 202);
  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'read').length >= 3,
    4000,
    'sibling polls',
  );
  const midway = await runtime.request('GET', `/api/v1/sessions/${runId}`);
  assert.equal(midway.json.status, 'RUNNING');
  assert.equal(String(midway.json.outputText || '').includes('STALE-OLDER-MSG'), false);
  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
});

test('RT-05 redacts JSON-quoted secrets and URL userinfo but keeps non-secret MCP headers', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-json-redaction';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'emit-json-secrets',
    remoteMcpServers: [{
      name: 'env-server',
      url: 'https://mcp.example.com/sse',
      headers: {
        'X-Env': 'prod',
        Authorization: 'Bearer mcp-super-secret-token-1234',
      },
    }],
  });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const response = await runtime.request('GET', `/api/v1/sessions/${runId}`);
    return response.json && response.json.status === 'COMPLETED' ? response.json : null;
  }, 8000, 'json redaction completion');
  assert.equal(finished.outputText.includes('JSON_QUOTED_SECRET_42'), false);
  assert.equal(finished.outputText.includes('TOKEN_QUOTED_SECRET_42'), false);
  assert.equal(finished.outputText.includes('URL_PASSWORD_SECRET_42'), false);
  assert.match(finished.outputText, /\[REDACTED\]/);
  assert.equal(finished.outputText.includes('https://[REDACTED]@example.com/repo'), true);
  assert.equal(finished.outputText.includes('prod'), true);
});

test('RT-06 rejects unsafe baseBranch values and never invokes git clone', async (t) => {
  const fakeGit = createFakeGit(t);
  const runtime = await startRuntime(t, { env: { PATH: fakeGit.path } });
  const invalidBranches = ['--upload-pack=evil', 'main branch', 'release..main', 'main\n--evil'];
  for (let index = 0; index < invalidBranches.length; index += 1) {
    const response = await runtime.request('POST', '/api/v1/sessions', {
      runId: `run-bad-branch-${index}`,
      prompt: 'clone',
      repoUrl: 'https://example.com/demo/repo.git',
      baseBranch: invalidBranches[index],
    });
    assert.equal(response.status, 400, `baseBranch should be rejected: ${JSON.stringify(invalidBranches[index])}`);
    assert.match(response.json.error, /baseBranch/);
  }
  assert.equal(fs.existsSync(fakeGit.logPath), false);
});

test('RT-07 refuses to write run env and opencode config through symlinks', async (t) => {
  const runtime = await startRuntime(t);
  const victimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aria-symlink-victim-'));
  t.after(() => fs.rmSync(victimDir, { recursive: true, force: true }));

  const envFolder = 'symlink-env-workspace';
  const envWorkspace = path.join(runtime.workspacesRoot, envFolder);
  fs.mkdirSync(envWorkspace, { recursive: true });
  const envVictim = path.join(victimDir, 'env-victim.txt');
  fs.writeFileSync(envVictim, 'ORIGINAL_ENV');
  fs.symlinkSync(envVictim, path.join(envWorkspace, '.aria-run-env.json'));
  const envResponse = await runtime.request('POST', '/api/v1/sessions', {
    runId: 'run-symlink-env',
    prompt: 'hello',
    persistentFolder: envFolder,
  });
  assert.equal(envResponse.status, 500);
  assert.equal(fs.readFileSync(envVictim, 'utf8'), 'ORIGINAL_ENV');
  const envView = await runtime.request('GET', '/api/v1/sessions/run-symlink-env');
  assert.equal(envView.json.status, 'FAILED');

  const configFolder = 'symlink-opencode-workspace';
  const configWorkspace = path.join(runtime.workspacesRoot, configFolder);
  fs.mkdirSync(configWorkspace, { recursive: true });
  const configVictim = path.join(victimDir, 'config-victim.txt');
  fs.writeFileSync(configVictim, 'ORIGINAL_CONFIG');
  fs.symlinkSync(configVictim, path.join(configWorkspace, 'opencode.json'));
  const configResponse = await runtime.request('POST', '/api/v1/sessions', {
    runId: 'run-symlink-opencode',
    prompt: 'hello',
    persistentFolder: configFolder,
  });
  assert.equal(configResponse.status, 500);
  assert.equal(fs.readFileSync(configVictim, 'utf8'), 'ORIGINAL_CONFIG');
});

test('RT-08 generated opencode.json does not grant external_directory access', async (t) => {
  const runtime = await startRuntime(t);
  const runId = 'run-no-external-dir';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'stay-alive',
    systemPrompt: 'policy',
  });
  assert.equal(started.status, 202);
  const workspace = runtime.workspaceFor(runId);
  await waitFor(() => fs.existsSync(path.join(workspace, 'opencode.json')), 4000, 'opencode config');
  const config = JSON.parse(fs.readFileSync(path.join(workspace, 'opencode.json'), 'utf8'));
  assert.equal(config.permission && config.permission.external_directory, undefined);
  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
});

test('RT-14 terminal session ids skip orca-ide agent show during polling', async (t) => {
  const runtime = await startRuntime(t, {
    env: {
      FAKE_NATIVE: '1',
      FAKE_SESSION_ID: 'term_skip_show_1',
      FAKE_NATIVE_BLIP_AT: '1',
      FAKE_NATIVE_BLIP_LENGTH: '100000',
      FAKE_AGENT_ID: 'opencode',
      ORCA_TURN_TIMEOUT_MS: '4000',
    },
  });
  const runId = 'run-term-skip-show';
  const started = await runtime.request('POST', '/api/v1/sessions', {
    runId,
    prompt: 'skip show',
    orcaAgentId: 'opencode',
  });
  assert.equal(started.status, 202);
  await waitFor(
    () => runtime.readLog().filter((args) => args[0] === 'terminal' && args[1] === 'read').length >= 2,
    4000,
    'terminal polls',
  );
  await runtime.request('POST', `/api/v1/sessions/${runId}/stop`);
  assert.equal(runtime.readLog().some((args) => args[0] === 'agent' && args[1] === 'show'), false);
});

test('RT-19 malformed Host headers never cause a 500 response', async (t) => {
  const runtime = await startRuntime(t);
  const response = await new Promise((resolve, reject) => {
    const socket = net.connect(runtime.port, '127.0.0.1', () => {
      socket.write('GET /health HTTP/1.1\r\nHost: [::1\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
  assert.match(response, /^HTTP\/1\.1 200 /);
});
