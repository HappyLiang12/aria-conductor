import { test, expect, type Page } from '@playwright/test';

/**
 * Live-level UI contract for F5: a policy-settled approval can have
 * kanbanItemId=null when the settle wins the review-card mirror race. The card
 * drawer must still resolve its attribution label through the linked run.
 *
 * This test runs the real dashboard/browser. The API routes are deterministic
 * fixtures so it does not require a model credential; the producer shape is the
 * production Approval/Run/KanbanItem DTO.
 */

const CARD = {
  id: 'task-live',
  title: 'Policy settled before mirror',
  description: 'The RUN is linked but the approval is not.',
  status: 'IN_PROGRESS',
  priority: 'MEDIUM',
  assignee: null,
  labels: null,
  linkedRunId: 'run-live',
  linkedAgentId: null,
  approvalMode: 'FULL',
  createdAt: '2026-12-07T00:00:00Z',
  updatedAt: '2026-12-07T00:00:00Z',
};

const RUN = {
  id: 'run-live',
  agentId: 'agent-live',
  status: 'COMPLETED',
  promptSeed: 'Policy-settled approval live contract',
  maxIterations: 15,
  totalTokensUsed: 0,
  iterationCount: 1,
  errorMessage: null,
  errorSurface: null,
  errorCode: null,
  finalOutput: null,
  approvalMode: 'FULL',
  createdAt: '2026-12-07T00:00:00Z',
  completedAt: '2026-12-07T00:01:00Z',
};

const SETTLED = {
  id: 'approval-settled-live',
  runId: 'run-live',
  toolCallId: null,
  status: 'APPROVED',
  reason: 'auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash',
  requestedAt: '2026-12-07T00:00:10Z',
  decidedAt: '2026-12-07T00:00:11Z',
  expiresAt: null,
  approvalType: 'TOOL_CALL',
  kanbanItemId: null,
  askType: 'APPROVAL',
  source: 'ACP_PERMISSION',
  toolName: 'bash',
  riskTier: 'DESTRUCTIVE',
  toolPolicy: 'OPERATOR_ONLY',
};

async function installFixtures(page: Page) {
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === '/api/v1/kanban/items/task-live') {
      return route.fulfill({ json: CARD });
    }
    if (path === '/api/v1/runs/run-live') {
      return route.fulfill({ json: RUN });
    }
    if (path === '/api/v1/approvals') {
      if (url.searchParams.get('runId') === 'run-live') {
        return route.fulfill({ json: [SETTLED] });
      }
      if (url.searchParams.get('kanbanItemId') === 'task-live') {
        // The mirror never linked this approval: the card-scoped read is empty.
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ json: [] });
    }
    if (path.startsWith('/api/v1/runs/run-live/progress')) {
      return route.fulfill({ json: [] });
    }
    if (path === '/api/v1/agents') {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: [] });
  });
}

test('resolves a policy-settled label by the linked run when kanbanItemId is null', async ({ page }) => {
  await installFixtures(page);
  await page.goto('/');
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('act:open-task-drawer', {
      detail: { itemId: 'task-live' },
    }));
  });

  const settled = page.getByTestId('task-policy-settled');
  await expect(settled).toBeVisible();
  await expect(settled).toContainText('Auto-approved · FULL');
  await expect(settled).toContainText('bash');
  await expect(settled).toContainText('settled by the run’s mode, not by you.');

  const requests = await page.evaluate(() => performance.getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((name) => name.includes('/api/v1/approvals')));
  expect(requests.some((name) => name.includes('runId=run-live'))).toBe(true);
});
