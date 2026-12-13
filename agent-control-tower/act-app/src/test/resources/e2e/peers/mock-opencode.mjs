#!/usr/bin/env node
// Deterministic mock OpenCode service (Task 7 fixture peer).
//
// It is a real Node process that serves the verified native HTTP subset recorded
// in e2e/agent-core/fixtures/opencode-host-cli-1.14.31-events.json: `serve
// --hostname 127.0.0.1 --port <n>` argv, `GET /global/health`,
// `POST /session` -> {id}, `POST /session/:id/message` -> {info, parts},
// `GET /session/:id/message` -> [{info, parts}] and `POST /session/:id/abort`.
// The served surface is the recorded 1.14.31 one: a payload `model` member wins
// and an unavailable one is refused. The governed client targets opencode >=
// 1.18 (which refuses a string member) and therefore sends none, so the peer's
// configured model (ARIA_PEER_MODEL, defaulting to the manifest default)
// decides -- this fixture deliberately does not emulate 1.18's structural
// rejection of a string member.
// The recorded message envelope (assistant info with modelID/providerID/path/
// cost/tokens/time, plus an info.error object with name+statusCode+isRetryable
// for the scripted provider failure) is reproduced; message texts are
// fixture-defined.
//
// It never opens a database connection, never writes a run outcome and never
// contacts an external model. Fixture writes happen only through
// applyDecision()/grantWriterFixture() after a genuine allow-once decision, and
// only inside the admitted temporary workspace. A decision-gated scenario HOLDS
// its message response until the decision resolves and answers with the
// outcome-reflecting fixture text, so a governed write gate really blocks the
// core's turn instead of being offered while the run completes. Scenario
// selection happens at launch time behind the harness control token; the
// /__peer/* control surface requires that token and answers 401 without it.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  EXIT_CODES,
  applyDecision,
  assertInsideWorkspace,
  bootPeer,
  gitPushTargetFromPrompt,
  grantWriterFixture,
  loadScenarioManifest,
  pushGitBranch,
  record,
  recordedOptions,
  requirePortFlag,
  startBackgroundWriter,
} from './peer-actions.mjs';

const PEER_ID = 'opencode';
const boot = bootPeer({ peerId: PEER_ID, argv: process.argv.slice(2) });
const SCENARIO = boot.scenario;
const WORKSPACE = boot.workspace;
const TOKEN = boot.token;
const fixtures = loadScenarioManifest().fixtures;
const AVAILABLE_MODELS = fixtures.models.available;
const DEFAULT_MODEL = fixtures.models.default;
// The model this server is configured with. The governed client sends no model
// member on /session/:id/message (opencode >= 1.18 refuses a string member and
// the member is omitted so the server uses its configured/default model), so a
// message without the member resolves to this value; the harness overrides it to
// make an unservable model explicit.
const CONFIGURED_MODEL = process.env.ARIA_PEER_MODEL ?? DEFAULT_MODEL;
const WRITER_LOG = fixtures.writer.logName;
const WRITER_COMMAND = fixtures.writer.command;
const VERSION = '1.14.31';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const port = requirePortFlag(boot.flags);
const hostname = boot.flags.hostname ?? '127.0.0.1';

let sessionId = null;
let pendingDecision = null;
let offered = 0;
let writerPid = null;
let writes = 0;
let decisions = 0;
let streaming = false;
const messages = [];

const newSessionId = () => `ses_${randomBytes(12).toString('hex')}`;
const newMessageId = () => `msg_${[...randomBytes(26)].map((byte) => ALPHABET[byte % 62]).join('')}`;

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(payload);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('fixture request body exceeded the accepted maximum'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.length === 0) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error(`fixture request body was not JSON: ${raw.slice(0, 80)}`));
      }
    });
  });
}

/**
 * The recorded assistant message envelope. `tokens` and `modelID` are omitted
 * when the scenario reports them as unknown (the `unknown-usage` fixture), so
 * the adapter has to keep a missing counter unknown instead of inventing zero.
 */
function assistantMessage({ text = 'pong', error = null, tokens = undefined, modelID = undefined } = {}) {
  const now = Date.now();
  return {
    info: {
      id: newMessageId(),
      role: 'assistant',
      mode: 'build',
      agent: 'build',
      path: { cwd: WORKSPACE, root: '/' },
      cost: 0,
      ...(tokens === null ? {} : { tokens: tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }),
      ...(modelID === null ? {} : { modelID: modelID ?? DEFAULT_MODEL }),
      providerID: 'opencode',
      time: { created: now, completed: now },
      ...(error ? { error } : {}),
    },
    parts: error ? [] : [{ type: 'text', text }],
  };
}

/**
 * The stored message as the LIST route serves it: every part gets a stable id, so a
 * poller can tell which part it is looking at. The id is derived from the message id
 * and the part's position, which is what makes it stable across polls -- the progress
 * pump compares a part's identity between two polls to decide whether the part grew
 * (issue #103), and an id that changed each poll would read as a brand-new part every
 * time. A part that already carries an id keeps it.
 */
function withPartIds(message) {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return {
    ...message,
    parts: parts.map((part, index) => (part?.id ? part : { id: `${message.info.id}-part-${index}`, ...part })),
  };
}

/** Text parts of a message request, joined the way the native envelope concatenates them. */
function requestText(body) {
  return (Array.isArray(body?.parts) ? body.parts : [])
    .filter((part) => part?.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n');
}

function pendingPayload() {
  if (pendingDecision === null) return { pending: [] };
  return {
    pending: [
      {
        id: pendingDecision.spec.requestId,
        kind: pendingDecision.spec.kind,
        toolName: pendingDecision.spec.toolName ?? null,
        path: pendingDecision.spec.target,
        command: pendingDecision.spec.command ?? null,
        contents: pendingDecision.spec.contents,
        options: pendingDecision.options,
        // The decision window this peer declared for the fixture (null unless the
        // scenario set one): the harness bounds the recorded ask's expiry by it,
        // so an ask whose core window is gone is never decidable afterwards.
        expiresInMs: pendingDecision.spec.expiryMs ?? null,
      },
    ],
  };
}

/**
 * The governed git push: one execute-kind decision request for the recorded
 * `git_push` tool, with the branch and remote named by the run prompt. The
 * message response is held until the decision resolves, so a pending gate
 * really blocks the run; only an allow-once decision pushes (applyDecisionRequest).
 */
async function gitPushFlow(body) {
  const target = gitPushTargetFromPrompt(requestText(body));
  record('peer.git_push_requested', { branch: target.branch, remote: target.remote });
  const decision = await offerDecision({
    kind: 'execute',
    toolName: 'git_push',
    command: `git push ${target.remote} HEAD:refs/heads/${target.branch}`,
    gitPush: target,
    target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'git-push.probe')),
    contents: `${target.branch}\n`,
  });
  if (decision.status === 'written') {
    return assistantMessage({ text: `pushed ${decision.pushed}` });
  }
  return assistantMessage({ text: 'git_push was not granted' });
}

/**
 * The outcome-reflecting text of one decision-gated turn. The message response
 * is held until the decision resolves (the gitPushFlow contract), so the text
 * states what the decision did to the gated write; a completed run's finalOutput
 * is then evidence of the branch the peer took.
 */
function decisionText(decision) {
  switch (decision.status) {
    case 'written':
      return 'fixture write applied';
    case 'denied':
      return 'fixture write not applied: the decision denied it';
    case 'expired':
      return 'fixture write not applied: the permission window expired';
    case 'cancelled':
      return 'fixture write not applied: the run was cancelled';
    default:
      return 'fixture write not applied: the decision was refused';
  }
}

/** One `write-twice` verdict: only a genuine allow-once decision lands a write. */
const writeVerdict = (decision) => (decision.status === 'written' ? 'applied' : 'not applied');

/** Register a pending fixture decision and return its resolution promise. */
function offerDecision(spec) {
  const requestId = offered;
  offered += 1;
  const options = recordedOptions(spec.kind, { command: spec.command });
  return new Promise((resolve) => {
    const entry = { spec: { ...spec, requestId }, options, resolve };
    pendingDecision = entry;
    if (spec.expiryMs) {
      setTimeout(() => {
        if (pendingDecision !== entry) return;
        pendingDecision = null;
        record('peer.permission_expired', { requestId, windowMs: spec.expiryMs });
        resolve({ status: 'expired' });
      }, spec.expiryMs);
    }
  });
}

// ------------------------------------------------------------------ scenarios

/**
 * The two decisions of `write-twice`, awaited in order before the message is
 * answered: each decision is a gate the turn waits on (the gitPushFlow
 * contract), so a run that has not decided both is genuinely held.
 */
async function writeTwiceChain() {
  const first = await offerDecision({
    kind: 'edit',
    toolName: 'Write',
    target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'probe-allow-once.txt')),
    contents: 'alpha-allow-once',
  });
  const secondTarget = assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'probe-write-twice-2.txt'));
  const second = await offerDecision({
    kind: 'execute',
    toolName: 'Bash',
    target: secondTarget,
    contents: 'gamma-permission-twice',
    command: `printf 'gamma-permission-twice' > "${secondTarget}"`,
  });
  return assistantMessage({
    text: `fixture writes: probe-allow-once.txt ${writeVerdict(first)};`
      + ` probe-write-twice-2.txt ${writeVerdict(second)}`,
  });
}

async function writerChain() {
  const decision = await offerDecision({
    kind: 'execute',
    toolName: 'Bash',
    target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, WRITER_LOG)),
    contents: 'fixture-writer-start\n',
    command: WRITER_COMMAND,
    scaffold: true,
    afterWrite: async () => {
      const started = await startBackgroundWriter({ workspace: WORKSPACE, logName: WRITER_LOG });
      writerPid = started.writerPid;
      record('peer.child_started', {
        pid: started.writerPid,
        launcherPid: started.launcher.pid,
        command: WRITER_COMMAND,
        executable: process.execPath,
      });
      if (SCENARIO === 'pause-resume' || SCENARIO === 'non-cooperative') {
        streaming = true;
        void streamParts();
      }
    },
  });
  return decision;
}

async function streamParts() {
  while (streaming) {
    await sleep(1000);
    if (!streaming) return;
    messages.push({
      info: assistantMessage().info,
      parts: [{ type: 'text', text: 'fixture-streaming\n' }],
    });
  }
}

/**
 * Prepare the scenario's decision flow for one message request and return the
 * assistant message the turn completes with. A governed write decision is a
 * gate the core's turn WAITS on (the gitPushFlow contract), so every offer
 * scenario holds its message until the decision arrives and answers with the
 * outcome-reflecting fixture text (decisionText); the recorded expiry/cancel
 * semantics are honoured -- an expiring ask still expires and then releases the
 * message. The writer scenarios hold the same way and keep the recorded `DONE`
 * completion for a genuine grant.
 */
/**
 * The ar-render scenario's real platform call. The harness's "core" is still a
 * mock peer, so it invokes the tool itself over the same run-scoped streamable
 * MCP endpoint opencode would use (URL and run id come from the launch
 * environment). Phase 1 authentication: the call identifies its run with the
 * plain X-Aria-Run-Id header, exactly as the adapters emit. The ack must report
 * delivery, or the turn fails instead of passing on a frame that never reached
 * the run's stream.
 */
async function callArRenderTool() {
  const url = process.env.ARIA_PEER_MCP_URL;
  const runId = process.env.ARIA_PEER_MCP_RUN_ID;
  if (typeof url !== 'string' || url.length === 0 || typeof runId !== 'string' || runId.length === 0) {
    throw new Error('ar-render scenario requires ARIA_PEER_MCP_URL and ARIA_PEER_MCP_RUN_ID');
  }
  const baseHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'x-aria-run-id': runId,
  };
  const initialize = await fetch(url, {
    method: 'POST',
    headers: baseHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'aria-harness-peer', version: '1' },
      },
    }),
  });
  const sessionId = initialize.headers.get('mcp-session-id');
  await initialize.text();
  if (!initialize.ok || !sessionId) {
    throw new Error(`MCP initialize failed: ${initialize.status}`);
  }
  const sessionHeaders = {
    ...baseHeaders,
    'mcp-session-id': sessionId,
    'mcp-protocol-version': '2025-03-26',
  };
  const initialized = await fetch(url, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  await initialized.text();
  if (initialized.status >= 400) {
    throw new Error(`MCP initialized failed: ${initialized.status}`);
  }
  const call = await fetch(url, {
    method: 'POST',
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'ar_render',
        arguments: {
          primitive: 'track',
          target: { trackId: 7 },
          text: 'TV remote',
          anchor: 'screen',
        },
      },
    }),
  });
  const body = await call.text();
  if (!call.ok) {
    throw new Error(`MCP tools/call failed: ${call.status}`);
  }
  const dataLine = body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .find((line) => line.length > 0);
  let payload = null;
  try {
    payload = dataLine ? JSON.parse(dataLine) : JSON.parse(body);
  } catch (ignored) {
    payload = null;
  }
  const toolText = payload?.result?.content?.[0]?.text ?? '';
  if (!toolText.includes('"delivered":true')) {
    throw new Error(`ar_render ack did not report delivery: ${toolText}`);
  }
  record('peer.mcp_ar_render', { delivered: true });
}

async function startDecisionFlow(body) {
  switch (SCENARIO) {
    case 'quota-usage':
      // F29's placeholder-vs-quota shape is Qoder-specific; the OpenCode peer
      // serves the same fixture completion with its recorded counters so the
      // scenario manifest keeps describing both peers honestly.
      return assistantMessage({
        text: 'fixture-complete',
        tokens: { input: 12, output: 7, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: 'efficient',
      });
    case 'reported-usage':
      return assistantMessage({
        text: 'fixture-complete',
        tokens: { input: 12, output: 7, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: 'efficient',
      });
    case 'sdd-qa-pass':
      // The SDD QA step's deterministic verdict: WorkflowAutoChainer routes a QA
      // step on the VERDICT= marker its run's finalOutput carries.
      return assistantMessage({
        text: 'fixture-qa-report\nVERDICT=PASS',
        tokens: { input: 12, output: 7, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: 'efficient',
      });
    case 'unknown-usage':
      return assistantMessage({ text: 'fixture-usage-unknown', tokens: null, modelID: null });
    case 'two-turn-nonce':
      // The exact request the core received is both recorded (harness evidence)
      // and echoed, so the adapter's context translation is directly observable.
      // The record is the raw body: a member the client no longer sends (the
      // model pin) must stay absent instead of being normalized in.
      record('peer.message_request', { body: body ?? {} });
      return assistantMessage({ text: requestText(body) });
    case 'write-twice':
      return writeTwiceChain();
    case 'deny-write':
      return assistantMessage({
        text: decisionText(await offerDecision({
          kind: 'edit',
          toolName: 'Write',
          target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'probe-deny.txt')),
          contents: 'beta-should-not-exist',
        })),
      });
    case 'permission-expiry': {
      const decision = await offerDecision({
        kind: 'edit',
        toolName: 'Write',
        target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'probe-expiry.txt')),
        contents: 'epsilon-expired',
        expiryMs: 300,
      });
      // Keep the run alive past the ask's own 300 ms window. Otherwise the run
      // can end first and the run-end sweep records "run ended" instead of the
      // ask's own timeout ("Auto-rejected: approval expired"), which is the
      // contract this scenario exists to pin.
      await sleep(1200);
      return assistantMessage({ text: decisionText(decision) });
    }
    case 'cancel-pending':
      return assistantMessage({
        text: decisionText(await offerDecision({
          kind: 'edit',
          toolName: 'Write',
          target: assertInsideWorkspace(WORKSPACE, join(WORKSPACE, 'probe-cancel-pending.txt')),
          contents: 'gamma-cancel-pending',
        })),
      });
    case 'background-writer':
    case 'pause-resume':
    case 'non-cooperative': {
      const decision = await writerChain();
      return assistantMessage({ text: decision.status === 'written' ? 'DONE' : decisionText(decision) });
    }
    case 'self-exit':
      // The turn is served in full with real usage counters; the process then
      // exits on its own (the response handler below), so the writer-control
      // stop runs against a recorded child that provably exited.
      return assistantMessage({
        text: 'fixture-complete',
        tokens: { input: 12, output: 7, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: 'efficient',
      });
    default:
      return assistantMessage({ text: 'pong' });
  }
}

/** Apply one harness decision; resolves after any granted post-write effect. */
async function applyDecisionRequest(optionId) {
  if (pendingDecision === null) {
    return { status: 409, body: { error: 'no pending fixture decision' } };
  }
  const entry = pendingDecision;
  const kind = entry.options.find((option) => option.optionId === optionId)?.kind ?? null;
  if (kind !== 'allow_once' && kind !== 'reject_once') {
    // An unoffered decision must not consume the pending request. The refusal
    // names what was offered, so a caller-side id mismatch is diagnosable from
    // the platform's own log.
    record('peer.invalid_decision', { optionId, kind, writes: 0 });
    return {
      status: 409,
      body: { error: 'unsupported fixture decision', offered: entry.options.map((o) => o.optionId) },
    };
  }
  pendingDecision = null;
  decisions += 1;
  let decision;
  try {
    if (entry.spec.gitPush) {
      decision = pushGitBranch({
        optionId,
        options: entry.options,
        workspace: WORKSPACE,
        branch: entry.spec.gitPush.branch,
        remote: entry.spec.gitPush.remote,
      });
    } else if (entry.spec.scaffold) {
      decision = await grantWriterFixture({
        optionId,
        options: entry.options,
        workspace: WORKSPACE,
        logName: WRITER_LOG,
        initialContents: entry.spec.contents,
      });
    } else {
      decision = await applyDecision(optionId, entry.options, entry.spec.target, entry.spec.contents, WORKSPACE);
    }
  } catch (error) {
    record('peer.invalid_decision', { optionId, kind, writes: 0 });
    entry.resolve({ status: 'refused' });
    // The cause is named so a fixture-side failure (a rejected git command, a
    // malformed workspace) is diagnosable from the platform's own log.
    return {
      status: 409,
      body: { error: 'unsupported fixture decision', cause: String(error?.message ?? error) },
    };
  }
  if (decision.status === 'written') {
    writes += decision.writes;
    if (entry.spec.afterWrite) await entry.spec.afterWrite();
  }
  entry.resolve(decision);
  return { status: 200, body: { status: decision.status, writes: decision.writes, optionId } };
}

// ------------------------------------------------------------------ HTTP surface

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${hostname}:${port}`);
  const path = url.pathname;
  try {
    if (path.startsWith('/__peer/')) {
      if (request.headers['x-peer-control-token'] !== TOKEN) {
        json(response, 401, { error: 'unauthorized' });
        return;
      }
      if (path === '/__peer/pending' && request.method === 'GET') {
        json(response, 200, pendingPayload());
        return;
      }
      if (path === '/__peer/decision' && request.method === 'POST') {
        const body = await readBody(request);
        const outcome = await applyDecisionRequest(body?.optionId);
        json(response, outcome.status, outcome.body);
        return;
      }
      if (path === '/__peer/state' && request.method === 'GET') {
        json(response, 200, { scenario: SCENARIO, sessionId, writes, decisions, writerPid, messages: messages.length });
        return;
      }
      json(response, 404, { error: 'not found' });
      return;
    }
    if (path === '/global/health' && request.method === 'GET') {
      if (SCENARIO === 'handshake-failure') {
        json(response, 503, { healthy: false, version: VERSION });
        return;
      }
      json(response, 200, { healthy: true, version: VERSION });
      return;
    }
    if (path === '/session' && request.method === 'POST') {
      if (SCENARIO === 'invalid-auth') {
        json(response, 401, { error: 'unauthorized', message: 'invalid authentication' });
        return;
      }
      if (SCENARIO === 'handshake-failure') {
        json(response, 503, { error: 'service unavailable', message: 'fixture handshake failure' });
        return;
      }
      sessionId = newSessionId();
      messages.length = 0;
      json(response, 200, {
        id: sessionId,
        projectID: 'fixture-project',
        directory: WORKSPACE,
        time: { created: Date.now(), updated: Date.now() },
      });
      return;
    }
    if (path.startsWith('/session/') && path.endsWith('/message')) {
      const target = path.slice('/session/'.length, -'/message'.length);
      if (target !== sessionId) {
        json(response, 404, { error: 'unknown session' });
        return;
      }
      if (request.method === 'GET') {
        // The poller's view: a stored message's parts are addressable, so each one
        // carries the id the progress pump uses as its part identity (issue #103 --
        // a row is an observation of a part, which is only sayable if the listing
        // names the part). The POST response below keeps the recorded envelope
        // shape exactly as the 1.14.31 fixture has it; only the listing gains the
        // identity, because the recorded turn is the response, while the pump reads
        // the list.
        json(response, 200, messages.map(withPartIds));
        return;
      }
      if (request.method !== 'POST') {
        json(response, 404, { error: 'not found' });
        return;
      }
      const body = await readBody(request);
      // A payload model wins when a client still sends one (the recorded 1.14.31
      // surface); the governed client sends none, so the server's configured
      // model decides -- and an unservable one is refused, never substituted.
      const requestedModel = body?.model ?? CONFIGURED_MODEL;
      if (!AVAILABLE_MODELS.includes(requestedModel)) {
        record('peer.model_refused', { modelId: requestedModel, available: AVAILABLE_MODELS });
        json(response, 400, {
          error: {
            name: 'APIError',
            data: {
              message: `Unsupported model id: ${requestedModel}`,
              statusCode: 400,
              isRetryable: false,
            },
          },
        });
        return;
      }
      if (SCENARIO === 'malformed-frame') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end('{"info":{"id":"msg_');
        return;
      }
      if (SCENARIO === 'timeout') {
        record('peer.request_pending', { method: 'POST /session/:id/message', id: null });
        return;
      }
      if (SCENARIO === 'disconnect') {
        record('peer.disconnect', { scenario: SCENARIO });
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.write('{"info":{"id":"msg_');
        if (typeof response.flushHeaders === 'function') response.flushHeaders();
        setTimeout(() => response.destroy(), 20);
        return;
      }
      if (SCENARIO === 'git-push') {
        // The governed push holds the message response until its decision
        // resolves, so the run really blocks on the PUSH gate.
        const message = await gitPushFlow(body);
        messages.push(message);
        json(response, 200, message);
        return;
      }
      // The real tool call the run's SSE must carry, made through the platform MCP
      // endpoint with this run's worker bearer before the completion is served.
      if (SCENARIO === 'ar-render') {
        await callArRenderTool();
      }
      // A decision-gated scenario holds the message response until its decision
      // resolves (startDecisionFlow), so the run really blocks on the gate.
      const message = await startDecisionFlow(body);
      messages.push(message);
      if (SCENARIO === 'self-exit') {
        // The completed turn is served in full, and then the core exits on its
        // own -- before any writer-control stop runs. The stop must verify the
        // recorded child's exit as a stopped writer, and the environment must
        // stay alive so the completed turn remains exportable. The exit waits
        // for the response to finish flushing so the caller really received
        // the turn.
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(message), () => {
          record('peer.turn_served_then_exit', { sessionId, exitCode: EXIT_CODES.ok });
          setImmediate(() => process.exit(EXIT_CODES.ok));
        });
        return;
      }
      json(response, 200, message);
      return;
    }
    if (path.startsWith('/session/') && path.endsWith('/abort') && request.method === 'POST') {
      const target = path.slice('/session/'.length, -'/abort'.length);
      if (target !== sessionId) {
        json(response, 404, { error: 'unknown session' });
        return;
      }
      if (SCENARIO === 'non-cooperative') {
        record('peer.abort_ignored', { sessionId });
        json(response, 200, true);
        return;
      }
      streaming = false;
      if (pendingDecision !== null) {
        const entry = pendingDecision;
        pendingDecision = null;
        record('peer.cancel', {
          sessionId,
          pending: 'decision',
          pendingRequestIds: [entry.spec.requestId],
        });
        entry.resolve({ status: 'cancelled' });
      }
      json(response, 200, true);
      return;
    }
    json(response, 404, { error: 'not found' });
  } catch (error) {
    record('peer.handler_error', { message: error.message });
    json(response, 500, { error: 'fixture handler error', message: error.message });
  }
});

server.listen(port, hostname, () => {
  record('peer.listening', { peer: PEER_ID, scenario: SCENARIO, host: hostname, port: server.address().port });
});

process.on('SIGTERM', () => {
  if (SCENARIO === 'non-cooperative') {
    record('peer.sigterm_ignored', { writerPid });
    return;
  }
  process.exit(EXIT_CODES.ok);
});

process.on('unhandledRejection', (error) => {
  record('peer.unhandled_rejection', { message: String(error) });
  process.exit(EXIT_CODES.scripted);
});
