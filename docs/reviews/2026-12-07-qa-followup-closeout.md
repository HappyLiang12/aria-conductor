# QA follow-up closeout — F5 / F9 / F4

Date: 2026-12-07
Base: `b54a72390c03fb4a3cd6f85e8b1d2bfd66b7471c`
Branch: `fix/qa-b54a`

## F5 — policy-settled runtime label

**Root cause.** `TaskDrawer` read the card's asks only through
`GET /api/v1/approvals?kanbanItemId=`. A dashboard-policy settle can commit
before `KanbanReviewCardListener` writes the approval's card link, so the
approval keeps `kanbanItemId=null` and the per-card read cannot return it.
The label itself (`ApprovalPolicyLabel`) and its dashboard reason marker are
correct; only the lookup scope was incomplete.

**Decision.** Render it. The approval-mode design explicitly says the run
card labels policy-settled approvals. Add a run-scoped read and have the
drawer union card asks with linked-run asks.

**Commits.**
- `e74077d5` — run-scoped approval lookup and drawer union
- `75a16719` — live browser proof that a run-only approval renders the label

**Files.**
- `ApprovalController`, `ApprovalQueryService`, `approvals.ts`, `TaskDrawer`
- `ApprovalControllerTest`, `DashboardApprovalModeIntegrationTest`,
  `approvals.test.ts`, `TaskDrawer.test.tsx`
- `e2e/approval-policy-run-scope.spec.ts`

**Tests run.**
- `ApprovalControllerTest`: PASS (runId routes to `findByRunId` only)
- `DashboardApprovalModeIntegrationTest`: PASS (real Spring/H2; saved an
  APPROVED policy-marker row with `kanbanItemId=null` and read it by run)
- `approvals.test.ts` + `TaskDrawer.test.tsx`: 52/52 PASS
- Full frontend: 125 files / 1373 tests PASS; `tsc` and `build` PASS
- Live browser: `approval-policy-run-scope.spec.ts` 1/1 PASS against
  `http://127.0.0.1:5175` — the drawer requested `?runId=run-live` and showed
  `Auto-approved · FULL`

**QA live steps.**
1. Create a Kanban card assigned to an agent and dispatch it (FULL or AUTO).
2. Trigger a tool ask whose settle reason is
   `auto-approved by approvalMode=FULL|AUTO (policy=dashboard.approval-mode) tool=...`.
3. Confirm the approval row has `kanbanItemId=null` (settle won the mirror race)
   and its run is the card's `linkedRunId`.
4. Open the card drawer. Expect `Auto-approved · FULL|AUTO`, the tool name, and
   `settled by the run’s mode, not by you.`

## F9 — qwen #166 guard on qoder/HOST

**Root cause / boundary.** The guard is `maybeCorrectExecutionClaim` in
`packages/qwen-live-bridge/src/session.ts`, called from `response.done`. It is
owned by the Qwen live voice bridge only. Qoder/HOST launches
`packages/qoder-acp-bridge`; OpenCode launches its own core. Neither enters the
Qwen bridge, so the original #166 guard cannot be exercised on qoder/HOST — the
branch is unreachable there by architecture, not silently dead.

**Decision.** Keep the guard in its owning bridge and make the boundary explicit
in code and tests. No guard was duplicated into Qoder.

**Commit.** `06db2801`

**Files.** `QoderCoreAdapter` boundary comment, `QoderLaunchProfileTest`
(normalized launch asserts `qoder-acp-bridge` and no `qwen-live-bridge`), and the
`maybeCorrectExecutionClaim` ownership comment.

**Tests run.** `QoderLaunchProfileTest`: PASS. The existing Qwen bridge
guard tests remain the owner-level coverage; the package's own `node_modules`
was not present in this worktree, so its suite was not re-run here.

**QA live steps.** Qoder/HOST cannot reproduce the Qwen #166 defect by design.
To verify the guard, use the Qwen live bridge path and its existing
`session.test.ts` dispatch/completion cases; do not expect a TOWER correction
from a qoder/HOST ACP run.

## F4 — AUTO + destructive and Kanban MCP tools

**Root cause.** `RunApprovalPolicy` is correct: AUTO leaves a destructive or
unknown tool ask PENDING; FULL settles it. The zero-tools result is the
platform-MCP gate: `RunMcpWiring` wires the platform MCP only for the Aria
assistant agent. A Kanban card assigned to a normal worker therefore starts an
ACP session with an empty `mcpServers` list. That is a configuration/agent
selection boundary, not a registration bug in the card worker.

**Decision.** Keep the Aria-only gate (security boundary) and document the
required configuration for a QA reproduction. No code was relaxed.

**Commit.** `9b45ee9f`

**Files.** `RunMcpWiring` Javadoc; `docs/live-operations.md` "Platform MCP from
a Kanban-dispatched card".

**Tests run.** `RunMcpWiringTest`, `RunApprovalPolicyTest`: PASS. No live
qoder/HOST run was performed: the isolated fresh H2 had no Qoder PAT and the
operator explicitly skipped supplying one for this pass. F4 live acceptance is
therefore **NOT VERIFIED**, not PASS.

**QA live steps.**
1. Fresh H2; configure `ARIA_MCP_ENABLED=true`, `ARIA_MCP_AUTH_MODE=actor`,
   `ARIA_MCP_PORT=18081`; build `packages/qoder-acp-bridge`.
2. Store a Qoder PAT only through `PUT /api/v1/cores/qoder/credential`
   (`Content-Type: text/plain`) and never print it.
3. Set the Aria assistant agent (`00000000-0000-0000-0000-000000000001`) to
   qoder/HOST.
4. AUTO + destructive: assign/start a run with AUTO, invoke a destructive tool;
   expect the approval row PENDING and no auto-approved reason.
5. Kanban MCP: assign a card to the Aria assistant, dispatch it, and expect the
   qoder launch to carry the worker-MCP flags and `mcp_list` to return platform
   tools. A card assigned to a non-Aria agent intentionally returns zero tools.

## Environment used

- Fresh H2 at `/tmp/aria-qa-b54a-live/data`; backend `127.0.0.1:18081`
  (`ARIA_MCP_AUTH_MODE=actor`, `ARIA_MCP_PORT=18081`), frontend `127.0.0.1:5175`.
- Existing 18080/5173 were not started or touched.
- No Qoder PAT was supplied, so no real model/core execution was claimed.
