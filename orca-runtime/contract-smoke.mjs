#!/usr/bin/env node
// Real-binary CLI contract smoke test. Runs inside the built orca-runtime image
// against /opt/orca-server/bin/orca-ide with zero mocks and no paid LLM keys.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ORCA_IDE = process.env.ORCA_IDE_BIN || '/opt/orca-server/bin/orca-ide';
const EXPECTED_VERSION = '1.4.318';
const REQUIRED_FLAGS = ['--agent', '--worktree', '--prompt', '--model', '--effort', '--json', '--terminal', '--screen'];
const HELP_COMMANDS = [
  ['agent', 'launch', '--help'],
  ['terminal', 'read', '--help'],
  ['terminal', 'close', '--help'],
  ['repo', 'add', '--help'],
];

function run(args, options = {}) {
  const result = spawnSync(ORCA_IDE, args, {
    encoding: 'utf8',
    timeout: options.timeout || 30000,
    env: options.env || process.env,
    cwd: options.cwd || process.env.HOME || '/home/orca',
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    error: result.error || null,
  };
}

function describeFailure(label, result) {
  const parts = [`${label} failed (status=${result.status}${result.signal ? ` signal=${result.signal}` : ''})`];
  if (result.error) parts.push(`error=${result.error.message}`);
  if (result.stderr.trim()) parts.push(`stderr=${result.stderr.trim().slice(0, 600)}`);
  if (result.stdout.trim()) parts.push(`stdout=${result.stdout.trim().slice(0, 600)}`);
  return parts.join(' | ');
}

function parseJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // fall back to the last JSON line when the CLI prefixes diagnostic output
  }
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(lines[index]);
    } catch {
      // keep scanning upward
    }
  }
  return null;
}

function requireJson(label, result) {
  if (result.status !== 0) throw new Error(describeFailure(label, result));
  const parsed = parseJson(result.stdout);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`${label} did not return JSON: ${result.stdout.trim().slice(0, 400)}`);
  }
  return parsed;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unwrapEnvelope(value) {
  let current = value;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) break;
    if (current.result && typeof current.result === 'object' && !Array.isArray(current.result)) {
      current = current.result;
    } else if (current.data && typeof current.data === 'object' && !Array.isArray(current.data)) {
      current = current.data;
    } else {
      break;
    }
  }
  return current;
}

function daemonReachable() {
  const result = run(['status', '--json'], { timeout: 8000 });
  if (result.status !== 0) return false;
  const parsed = parseJson(result.stdout);
  if (!parsed || typeof parsed !== 'object') return false;
  if (parsed.ok === false || parsed.orcadReachable === false) return false;
  const payload = unwrapEnvelope(parsed) || parsed;
  if (payload.orcadReachable === false) return false;
  const rawState = payload.runtimeState ?? payload.runtime ?? payload.state ?? payload.status;
  if (rawState && typeof rawState === 'object') {
    const nested = rawState.state ?? rawState.status ?? rawState.name;
    if (nested && !['running', 'ready', 'connected'].includes(String(nested).toLowerCase())) return false;
  } else if (rawState && !['running', 'ready', 'connected'].includes(String(rawState).toLowerCase())) {
    return false;
  }
  return true;
}

async function ensureDaemon() {
  if (daemonReachable()) return null;
  const port = process.env.ORCAD_PORT || '19477';
  const child = spawn(ORCA_IDE, ['serve', '--port', String(port), '--json'], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let exited = false;
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 2000) stderr += String(chunk);
  });
  child.on('exit', () => { exited = true; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (daemonReachable()) return child;
    await delay(250);
  }
  try { child.kill('SIGTERM'); } catch { /* already exited */ }
  throw new Error(`orca-ide daemon did not become reachable within 15s`
    + `${exited ? ' (daemon exited)' : ''}${stderr ? `: ${stderr.trim().slice(0, 400)}` : ''}`);
}

async function main() {
  const versionResult = run(['--version'], { timeout: 10000 });
  if (versionResult.status !== 0) throw new Error(describeFailure('orca-ide --version', versionResult));
  if (!versionResult.stdout.includes(EXPECTED_VERSION)) {
    throw new Error(`orca-ide version mismatch: expected ${EXPECTED_VERSION}`
      + ` in "${versionResult.stdout.trim()}"`);
  }

  const helpParts = [];
  for (const command of HELP_COMMANDS) {
    const result = run(command, { timeout: 10000 });
    if (result.status !== 0) throw new Error(describeFailure(`orca-ide ${command.join(' ')}`, result));
    helpParts.push(result.stdout, result.stderr);
  }
  const helpText = helpParts.join('\n');
  const missingFlags = REQUIRED_FLAGS.filter((flag) => !helpText.includes(flag));
  if (missingFlags.length > 0) {
    throw new Error(`orca-ide help is missing flags used by server.mjs: ${missingFlags.join(', ')}`);
  }
  console.log(`[contract-smoke] version=${versionResult.stdout.trim()} flags=${REQUIRED_FLAGS.join(',')}`);

  let daemon = null;
  let workspace = null;
  let handle = null;
  let closed = false;
  try {
    daemon = await ensureDaemon();
    console.log(`[contract-smoke] daemon ${daemon ? 'started' : 'already reachable'}`);

    workspace = fs.mkdtempSync(path.join('/tmp', 'orca-smoke-'));
    const repoResult = run(['repo', 'add', '--path', workspace, '--kind', 'folder', '--json'], { timeout: 20000 });
    const repoJson = requireJson('orca-ide repo add', repoResult);
    if (repoJson.ok === false) {
      throw new Error(`orca-ide repo add returned ok=false: ${repoResult.stdout.trim().slice(0, 400)}`);
    }

    const launchResult = run([
      'agent', 'launch',
      '--agent', 'opencode',
      '--worktree', `path:${workspace}`,
      '--prompt', 'echo smoke',
      '--json',
    ], { timeout: 60000, cwd: workspace });
    const launchJson = requireJson('orca-ide agent launch', launchResult);
    if (launchJson.ok !== true) {
      throw new Error(`orca-ide agent launch returned ok=${launchJson.ok}:`
        + ` ${launchResult.stdout.trim().slice(0, 400)}`);
    }
    handle = launchJson.result?.outcome?.handle;
    if (typeof handle !== 'string' || !handle.startsWith('term_')) {
      throw new Error('orca-ide agent launch did not return a term_ outcome handle:'
        + ` ${JSON.stringify(launchJson.result?.outcome ?? null)}`);
    }
    console.log(`[contract-smoke] launch handle=${handle}`);

    let terminal = null;
    let lastReadError = '';
    const readDeadline = Date.now() + 5000;
    while (Date.now() < readDeadline) {
      const readResult = run(['terminal', 'read', '--terminal', handle, '--screen', '--json'], {
        timeout: 15000,
        cwd: workspace,
      });
      if (readResult.status === 0) {
        const readJson = parseJson(readResult.stdout);
        const candidate = readJson?.result?.terminal;
        if (candidate && typeof candidate === 'object') {
          terminal = candidate;
          break;
        }
      }
      lastReadError = describeFailure('orca-ide terminal read', readResult);
      await delay(250);
    }
    if (!terminal) throw new Error(`orca-ide terminal read did not return result.terminal: ${lastReadError}`);
    if (terminal.handle !== undefined && terminal.handle !== handle) {
      throw new Error(`terminal read handle mismatch: expected ${handle}, got ${terminal.handle}`);
    }
    if (typeof terminal.status !== 'string'
        || !['running', 'exited', 'unknown'].includes(terminal.status)) {
      throw new Error(`terminal read returned unexpected status: ${JSON.stringify(terminal.status)}`);
    }
    if (!Array.isArray(terminal.tail)) {
      throw new Error(`terminal read returned non-array tail: ${JSON.stringify(terminal.tail)}`);
    }
    console.log(`[contract-smoke] terminal status=${terminal.status} tail=${terminal.tail.length}`);

    const closeResult = run(['terminal', 'close', '--terminal', handle, '--json'], {
      timeout: 15000,
      cwd: workspace,
    });
    const closeJson = requireJson('orca-ide terminal close', closeResult);
    if (closeJson.ok === false) {
      throw new Error(`orca-ide terminal close returned ok=false:`
        + ` ${closeResult.stdout.trim().slice(0, 400)}`);
    }
    closed = true;
    console.log('[contract-smoke] terminal closed');
  } finally {
    if (handle && !closed) {
      try {
        run(['terminal', 'close', '--terminal', handle, '--json'], { timeout: 10000 });
      } catch {
        // best-effort cleanup
      }
    }
    if (workspace) {
      try { fs.rmSync(workspace, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    if (daemon) {
      try { daemon.kill('SIGTERM'); } catch { /* already exited */ }
    }
  }
  console.log('[contract-smoke] PASS');
}

main().catch((error) => {
  console.error(`[contract-smoke] FAIL: ${error && error.message ? error.message : error}`);
  process.exit(1);
});
