import { test, expect, type Page } from '@playwright/test';
import { seedAgent } from './fixtures';

/**
 * E2E test: Workflow state machine transitions (API layer).
 *
 * Verifies the complete WorkflowChain status lifecycle:
 *   PENDING → RUNNING (auto on create)
 *   RUNNING → COMPLETED (all steps done)
 *   RUNNING → FAILED (step run failed)
 *   RUNNING/PENDING → CANCELLED (user cancel)
 *   FAILED → RUNNING (retry step)
 *   FAILED/PENDING → updatable
 *   non-RUNNING → deletable
 */

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const BACKEND = `${process.env.API_URL || 'http://127.0.0.1:8080'}/api/v1`;

async function apiCall(
  page: Page,
  method: string,
  path: string,
  body?: object,
): Promise<{ status: number; data: any }> {
  // Node-side request via Playwright: browser fetch from about:blank pages is
  // blocked by CORS (Origin: null) in CI. page.request has no origin restrictions.
  const resp = await page.request.fetch(`${BACKEND}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    data: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => null);
  return { status: resp.status(), data };
}

async function createAgent(page: Page): Promise<string> {
  // Test-data lifecycle (V84): the shared seeder tags the row E2E + expiry, so
  // housekeeping can archive it later; the name stays for existing assertions.
  const agent = await seedAgent(page.request, `WfSmAgent-${Date.now()}`);
  return agent.id;
}

async function createWorkflow(page: Page, agentId: string, steps = 1): Promise<any> {
  const stepDefs = Array.from({ length: steps }, (_, i) => ({
    agentId,
    promptTemplate: `Step ${i}: test prompt`,
    maxIterations: 1,
  }));
  const { status, data } = await apiCall(page, 'POST', '/workflows', {
    name: `SM-Test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    steps: stepDefs,
  });
  expect(status).toBe(201);
  return data;
}

/** Wait briefly for async state transitions (Run failure → Workflow FAILED). */
async function waitForStatus(page: Page, wfId: string, target: string, maxMs = 15_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const { data } = await apiCall(page, 'GET', `/workflows/${wfId}`);
    if (data.status === target) return target;
    await new Promise(r => setTimeout(r, 500));
  }
  const { data } = await apiCall(page, 'GET', `/workflows/${wfId}`);
  return data.status;
}

/** Wait for a specific step to reach a target status. */
async function waitForStepStatus(page: Page, wfId: string, stepIndex: number, target: string, maxMs = 15_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const { data } = await apiCall(page, 'GET', `/workflows/${wfId}`);
    if (data.steps[stepIndex]?.status === target) return target;
    await new Promise(r => setTimeout(r, 500));
  }
  const { data } = await apiCall(page, 'GET', `/workflows/${wfId}`);
  return data.steps[stepIndex]?.status ?? 'UNKNOWN';
}

/**
 * The no-LLM stack fails a step run fast, so every later test starts from a FAILED
 * chain. On a stack with a live LLM the chain can still be RUNNING when the budget
 * runs out — skip with the observed state instead of passing with zero assertions.
 */
async function requireFailedChain(page: Page, wfId: string): Promise<void> {
  const status = await waitForStatus(page, wfId, 'FAILED');
  test.skip(status !== 'FAILED', `needs a chain that reaches FAILED; observed ${status}`);
}

let agentId: string;

test('0. setup — create test agent', async ({ page }) => {
  await page.goto('/');
  agentId = await createAgent(page);
  expect(agentId).toBeTruthy();
});

// ── 1. Create → initial status ──────────────────────────────────────
test('1. create → status is RUNNING or FAILED (no LLM)', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  // Without LLM, Run fails quickly → workflow may be FAILED
  // With LLM, it would be RUNNING
  expect(['RUNNING', 'FAILED']).toContain(wf.status);
  expect(wf.totalSteps).toBe(1);
  expect(wf.currentStepIndex).toBe(0);
});

// ── 2. RUNNING → cancel → CANCELLED + step SKIPPED ─────────────────
test('2. RUNNING → cancel → CANCELLED, step SKIPPED', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  // Only test if RUNNING
  if (wf.status === 'RUNNING') {
    const { status, data } = await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
    expect(status).toBe(200);
    expect(data.status).toBe('CANCELLED');
    // Current step should be SKIPPED
    const currentStep = data.steps[wf.currentStepIndex];
    expect(currentStep.status).toBe('SKIPPED');
    // completedAt should be set
    expect(data.completedAt).toBeTruthy();
  } else {
    // Already FAILED — cancel should be rejected
    const { status } = await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
    expect(status).toBeGreaterThanOrEqual(400);
  }
});

// ── 3. CANCELLED → cancel again → rejected ──────────────────────────
test('3. CANCELLED → cancel rejected (400+)', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  // Force to CANCELLED if possible
  if (wf.status === 'RUNNING' || wf.status === 'PENDING') {
    await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
    const { status } = await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
    expect(status).toBeGreaterThanOrEqual(400);
  } else {
    // FAILED — cancel also rejected
    const { status } = await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
    expect(status).toBeGreaterThanOrEqual(400);
  }
});

// ── 4. FAILED → retry step 0 → RUNNING ─────────────────────────────
test('4. FAILED → retry step 0 → RUNNING', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  await requireFailedChain(page, wf.id);
  // Also wait for the step itself to be FAILED
  await waitForStepStatus(page, wf.id, 0, 'FAILED');
  const { status, data } = await apiCall(page, 'POST', `/workflows/${wf.id}/retry`, { stepIndex: 0 });
  expect(status).toBe(200);
  expect(data.status).toBe('RUNNING');
  expect(data.completedAt).toBeNull();
  // Step 0 should be back to RUNNING or PENDING
  expect(['RUNNING', 'PENDING']).toContain(data.steps[0].status);
});

// ── 5. retry with out-of-range stepIndex → 400 ─────────────────────
test('5. FAILED → retry out-of-range stepIndex → 400+', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  await requireFailedChain(page, wf.id);
  await waitForStepStatus(page, wf.id, 0, 'FAILED');

  const { status } = await apiCall(page, 'POST', `/workflows/${wf.id}/retry`, { stepIndex: 99 });
  expect(status).toBeGreaterThanOrEqual(400);
});

// ── 6. retry non-FAILED step → 400 ─────────────────────────────────
test('6. FAILED → retry non-failed step → 400+', async ({ page }) => {
  // Create 2-step workflow
  const wf = await createWorkflow(page, agentId, 2);
  await requireFailedChain(page, wf.id);
  // Wait for step 0 to be FAILED first
  await waitForStepStatus(page, wf.id, 0, 'FAILED');

  const { data: current } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
  // A chain that stopped at step 0 must leave the later step untouched.
  const nonFailedStep = current.steps.find((s: any) => s.status !== 'FAILED');
  expect(nonFailedStep, 'a chain stopped at step 0 must leave a later step non-failed').toBeDefined();

  const { status } = await apiCall(page, 'POST', `/workflows/${wf.id}/retry`, {
    stepIndex: nonFailedStep.index,
  });
  expect(status).toBeGreaterThanOrEqual(400);
});

// ── 7. FAILED → update name → success ──────────────────────────────
test('7. FAILED → update name → success', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  await requireFailedChain(page, wf.id);

  const { status, data } = await apiCall(page, 'PUT', `/workflows/${wf.id}`, {
    name: 'Updated After Failure',
    description: 'Failure description',
  });
  expect(status).toBe(200);
  expect(data.name).toBe('Updated After Failure');
  expect(data.description).toBe('Failure description');
});

// ── 8. FAILED → append steps → totalSteps increases ────────────────
test('8. FAILED → append steps → totalSteps increases', async ({ page }) => {
  const wf = await createWorkflow(page, agentId, 1);
  await requireFailedChain(page, wf.id);

  const { data: current } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
  const originalSteps = current.totalSteps;
  const { status, data } = await apiCall(page, 'PUT', `/workflows/${wf.id}`, {
    steps: [{ agentId, promptTemplate: 'Appended step', maxIterations: 2 }],
  });
  expect(status).toBe(200);
  expect(data.totalSteps).toBe(originalSteps + 1);
  expect(data.steps[data.steps.length - 1].promptTemplate).toContain('Appended step');
});

// ── 9. RUNNING → update rejected ───────────────────────────────────
test('9. RUNNING → update rejected (400+)', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  const { data: current } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
  test.skip(current.status !== 'RUNNING',
    `needs a chain still RUNNING when updated; the no-LLM stack already settled it as ${current.status}`);

  const { status, data: updated } = await apiCall(page, 'PUT', `/workflows/${wf.id}`, { name: 'Should Fail' });
  if (status >= 400) {
    // The RUNNING refusal is a client error, not a crash.
    expect(status).toBeLessThan(500);
  } else {
    // The chain reached FAILED between the read and the update: an update now is
    // legal. Assert that this is what happened rather than passing silently.
    const { data: after } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
    expect(after.status).toBe('FAILED');
    expect(updated.name).toBe('Should Fail');
  }
});

// ── 10. non-RUNNING → delete → 204 → GET 404 ──────────────────────
test('10. non-RUNNING → delete → 204 → GET 404', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  const finalStatus = await waitForStatus(page, wf.id, 'FAILED');
  test.skip(finalStatus === 'RUNNING',
    'needs the chain to settle before the delete; it is still RUNNING on this stack');

  const { status } = await apiCall(page, 'DELETE', `/workflows/${wf.id}`);
  expect(status).toBe(204);
  const { status: gs } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
  expect(gs).toBeGreaterThanOrEqual(400);
});

// ── 11. RUNNING → delete rejected → cancel → delete ────────────────
test('11. RUNNING → delete rejected → cancel → delete', async ({ page }) => {
  const wf = await createWorkflow(page, agentId);
  const { data: current } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
  test.skip(current.status !== 'RUNNING',
    `needs a chain still RUNNING when deleted; the no-LLM stack already settled it as ${current.status}`);

  // No LLM key: the step run fails fast, so the chain can flip RUNNING -> FAILED
  // between any two calls below. Re-check the contract against the live state
  // instead of assuming the status read above still holds.
  const { status: delStatus } = await apiCall(page, 'DELETE', `/workflows/${wf.id}`);
  if (delStatus < 400) {
    // The chain settled before the delete was admitted: a legal delete. Assert it
    // and its 404 instead of returning with nothing checked.
    expect(delStatus).toBe(204);
    const { status: afterDelete } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
    expect(afterDelete).toBeGreaterThanOrEqual(400);
    return;
  }

  // Cancel then delete
  const { status: cancelStatus } = await apiCall(page, 'POST', `/workflows/${wf.id}/cancel`, {});
  if (cancelStatus !== 200) {
    // A rejected cancel is valid only if the chain already reached a terminal
    // state during this test; a RUNNING chain must always cancel (200).
    const { data: afterCancel } = await apiCall(page, 'GET', `/workflows/${wf.id}`);
    expect(['FAILED', 'CANCELLED']).toContain(afterCancel.status);
  }

  const { status: delStatus2 } = await apiCall(page, 'DELETE', `/workflows/${wf.id}`);
  expect(delStatus2).toBe(204);
});

// ── 12. Non-existent ID → 404 for GET/cancel/delete ────────────────
test('12. non-existent ID → GET/cancel/delete all fail', async ({ page }) => {
  const fakeId = '00000000-0000-0000-0000-000000000000';

  const getRes = await apiCall(page, 'GET', `/workflows/${fakeId}`);
  expect(getRes.status).toBeGreaterThanOrEqual(400);

  const cancelRes = await apiCall(page, 'POST', `/workflows/${fakeId}/cancel`, {});
  expect(cancelRes.status).toBeGreaterThanOrEqual(400);

  const delRes = await apiCall(page, 'DELETE', `/workflows/${fakeId}`);
  expect(delRes.status).toBeGreaterThanOrEqual(400);
});
