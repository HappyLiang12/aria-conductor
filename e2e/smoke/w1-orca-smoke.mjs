#!/usr/bin/env node
/**
 * Wave 1 (Orca single-core) smoke contract.
 *
 * Validates the W1 runtime contract against a running production backend
 * (the CI e2e-smoke stack) without requiring orcad (wired in wave 2):
 *   - stack health;
 *   - GET /api/v1/adk/providers returns exactly the orca core (default/available);
 *   - GET /api/v1/agents and GET /api/v1/workflows/definitions answer;
 *   - Tailscale CORS preflight is allowed (not 403);
 *   - an unconfigured execution attempt fails cleanly with
 *     ORCA_RUNTIME_PENDING_W2 instead of crashing the process.
 *
 * Env: ARIA_E2E_BASE_URL (default http://127.0.0.1:8080).
 */
import { randomUUID } from 'node:crypto';

const BASE = (process.env.ARIA_E2E_BASE_URL ?? 'http://127.0.0.1:8080').replace(/\/+$/, '');
const TAILSCALE_ORIGIN = 'https://aria-uat.tail812eed.ts.net';

function fail(message) {
  console.error(`W1 ORCA SMOKE FAILED: ${message}`);
  process.exit(1);
}

async function request(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, init);
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // keep raw text for diagnostics
  }
  return { response, status: response.status, text, json };
}

async function checkHealth() {
  const { response, status, json } = await request('/actuator/health');
  if (status !== 200 || json?.status !== 'UP') {
    fail(`GET /actuator/health answered ${status}: ${JSON.stringify(json)}`);
  }
  if (!response.ok) fail('actuator health response was not ok');
}

async function checkProviders() {
  const { status, text, json } = await request('/api/v1/adk/providers');
  if (status !== 200 || !Array.isArray(json)) {
    fail(`GET /api/v1/adk/providers answered ${status}: ${text.slice(0, 500)}`);
  }
  const ids = json.map((entry) => entry?.id);
  if (ids.length !== 1 || ids[0] !== 'orca') {
    fail(`provider catalog must expose exactly orca, got: ${JSON.stringify(ids)}`);
  }
  const orca = json[0];
  if (orca.displayName !== 'Orca' || orca.supportsTaskExecution !== true || orca.isDefault !== true) {
    fail(`orca provider entry is wrong: ${JSON.stringify(orca)}`);
  }
  const health = await request('/api/v1/adk/providers/orca/health');
  if (health.status !== 200 || health.json?.healthy !== true) {
    fail(`GET /api/v1/adk/providers/orca/health answered ${health.status}: ${health.text}`);
  }
}

async function checkAgentsAndWorkflows() {
  const agents = await request('/api/v1/agents');
  if (agents.status !== 200 || !Array.isArray(agents.json)) {
    fail(`GET /api/v1/agents answered ${agents.status}: ${agents.text.slice(0, 500)}`);
  }
  for (const agent of agents.json) {
    if (agent?.adkProvider != null && agent.adkProvider !== 'orca') {
      fail(`agent ${agent.name ?? agent.id} exposes legacy core '${agent.adkProvider}' instead of orca`);
    }
  }
  const workflows = await request('/api/v1/workflows/definitions');
  if (workflows.status !== 200) {
    fail(`GET /api/v1/workflows/definitions answered ${workflows.status}: ${workflows.text.slice(0, 500)}`);
  }
}

async function checkTailscaleCors() {
  const preflight = await request('/api/v1/agents', {
    method: 'OPTIONS',
    headers: {
      Origin: TAILSCALE_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  if (preflight.status !== 200) {
    fail(`Tailscale CORS preflight answered ${preflight.status}: ${preflight.text.slice(0, 500)}`);
  }
  const allowOrigin = preflight.response.headers.get('access-control-allow-origin');
  if (allowOrigin !== TAILSCALE_ORIGIN) {
    fail(`Tailscale CORS preflight allow-origin was '${allowOrigin}', expected '${TAILSCALE_ORIGIN}'`);
  }
}

async function checkCleanOrcaPendingFailure() {
  const agents = await request('/api/v1/agents');
  let agentId = Array.isArray(agents.json) ? agents.json[0]?.id : null;
  if (!agentId) {
    const created = await request('/api/v1/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `w1-smoke-agent-${Date.now()}`,
        agentType: 'ADK',
        description: 'W1 Orca single-core smoke agent',
      }),
    });
    if (created.status !== 201) {
      fail(`could not create a smoke agent: HTTP ${created.status} ${created.text.slice(0, 500)}`);
    }
    agentId = created.json?.id;
  }
  if (!agentId) fail('no agent id available for the execution smoke');

  const created = await request('/api/v1/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentId,
      promptSeed: `w1-smoke-${randomUUID()}`,
      maxIterations: 1,
    }),
  });
  if (created.status !== 201 && created.status !== 200) {
    fail(`POST /api/v1/runs answered ${created.status}: ${created.text.slice(0, 500)}`);
  }
  const runId = created.json?.id;
  if (!runId) fail(`run creation returned no id: ${created.text.slice(0, 500)}`);

  const deadline = Date.now() + 90_000;
  let run = null;
  while (Date.now() < deadline) {
    const polled = await request(`/api/v1/runs/${runId}`);
    if (polled.status !== 200) {
      fail(`GET /api/v1/runs/${runId} answered ${polled.status}: ${polled.text.slice(0, 500)}`);
    }
    run = polled.json;
    if (['COMPLETED', 'FAILED', 'CANCELLED', 'ABORTED'].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (!run || !['COMPLETED', 'FAILED', 'CANCELLED', 'ABORTED'].includes(run.status)) {
    fail(`run ${runId} did not reach a terminal state within 90s (last: ${JSON.stringify(run)})`);
  }
  if (run.status !== 'FAILED') {
    fail(`W1 execution must fail cleanly because orcad is pending, got ${run.status}: ${JSON.stringify(run)}`);
  }
  if (!String(run.errorMessage ?? '').includes('ORCA_RUNTIME_PENDING_W2')) {
    fail(`run failure does not carry ORCA_RUNTIME_PENDING_W2: ${JSON.stringify(run)}`);
  }
  // The process must still be healthy after the pending failure.
  await checkHealth();
}

async function main() {
  await checkHealth();
  await checkProviders();
  await checkAgentsAndWorkflows();
  await checkTailscaleCors();
  await checkCleanOrcaPendingFailure();
  console.log('W1 ORCA SMOKE PASSED: health, orca-only providers, agents/workflows,');
  console.log('Tailscale CORS preflight, and clean ORCA_RUNTIME_PENDING_W2 execution failure.');
}

main().catch((error) => fail(error?.stack ?? String(error)));
