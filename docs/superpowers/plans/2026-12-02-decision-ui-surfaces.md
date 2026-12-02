# Decision-forward UI Surfaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Show humans only issues and decisions that need them, with no visible technical IDs; collapse test/stale agents; keep REVIEW focused on real open decisions.

**Architecture:** Frontend-only changes on top of the #146 UI shell. Group attention rows by a normalized issue signature, collapse the Agent rail into real crew + test/stale, and route every technical reference through a Copy reference action. No backend changes; consume optional `origin` when PR1 lands, with name-prefix fallback until then.

**Tech stack:** React 19, TanStack Query, Vitest, Playwright.

**Spec:** Conversation-confirmed design (2026-12-02): no IDs visible; copy reference for debug; issues not runs; humans see only decisions/results.

## Global Constraints

- Do not display UUIDs or short ID fragments in primary UI, toasts, titles, modal copy, or fallbacks.
- A `Copy reference` action may copy technical IDs (agent/run/task/approval) to the clipboard.
- Do not change backend contracts; optional `origin` fields must compile with `origin?: string`.
- Preserve all existing E2E hooks (`data-testid`, data attributes, accessible names) unless the spec explicitly renames copy; update tests in the same task.
- This branch is stacked on `feat/ui-qa-polish` `30fdf5f0` because PR #146 is still open; rebase onto main after #146 merges.

## File Ownership

`src/hooks/useAttentionQueue.ts`, `src/components/AttentionQueue.tsx`, `src/components/overview/QueueSection.tsx`, `src/components/AgentTeam.tsx`, `src/components/kanban/*`, `src/components/TaskDrawer.tsx`, `src/components/ReviewPanels.tsx`, `src/components/ReviewWorkspace.tsx`, `src/components/ReviewQueue.tsx`, `src/components/NativePermissionAsk.tsx`, `src/pages/OpsPage.tsx`, `src/pages/ChatPage.tsx`, `src/pages/WorkflowsPage.tsx`, `src/components/ActivityTimeline.tsx`, `src/pages/RunsPage.tsx`, `src/pages/ReportsPage.tsx`, `src/pages/CrewPage.tsx`, `src/components/AgentDrawer.tsx`, new utilities/tests. Do not touch `DecisionQueue.tsx`, `useDecisionQueue.ts`, `ShellTopBar.tsx` (PR2), or `HousekeepingPanel.tsx` (PR1).

### Task 1: Copy reference primitive

**Files:** new `src/components/TechnicalReference.tsx` or `src/utils/reference.ts`, tests.

- [ ] Add `RunRef`, `TaskRef`, `AgentRef`, `DecisionRef` formatters: label + copy payload `{kind,id}`.
- [ ] Add a kebab/context action `Copy reference` using the existing clipboard + toast pattern; clipboard content may include the ID, visible text may not.
- [ ] Vitest: copying writes the technical ID; the rendered label contains no `-` UUID fragment or 8-char slice.
- [ ] Commit: `feat(ui): add copy-reference action for technical ids`.

### Task 2: Remove visible IDs across surfaces

**Files:** inventory from recon: `useAttentionQueue.ts:117`, `AttentionQueue.tsx`, `KanbanCard.tsx:106`, `KanbanBoard.tsx:736`, `TaskDrawer.tsx:282/436/442/471/587`, `ReviewPanels.tsx:393`, `ReviewWorkspace.tsx:183/248/263`, `ReviewQueue.tsx:140/144`, `NativePermissionAsk.tsx:59`, `OpsPage.tsx:237/432/442/533`, `ChatPage.tsx:94/97`, `WorkflowsPage.tsx:147`, `ActivityTimeline.tsx:29/78`, `RunsPage.tsx`, `ReportsPage.tsx`, `CrewPage.tsx:383`, `AgentDrawer.tsx`.

- [ ] Replace with human labels: `agent.name / role / runtime`, task title or `Untitled task`, run = `{agent} · {goal/title} · {relative time}`, decision = content/risk/time.
- [ ] Fallbacks: `Unknown agent`, `Untitled task`, `Untitled run`. Never `Agent <8>`, `Run <8>`, `TASK · <8>`.
- [ ] Sanitize server error text before render: strip UUIDs / `Run <uuid>` prefixes; keep raw error behind Copy reference.
- [ ] Update tests for each changed component/page; add negative assertions (`queryByText(/[0-9a-f]{8}-[0-9a-f-]{27,}/i)` is null).
- [ ] Commit: `feat(ui): remove visible technical ids`.

### Task 3: Group attention into issues

**Files:** new `src/utils/errorSignature.ts`, `useAttentionQueue.ts`, `AttentionQueue.tsx`, `QueueSection.tsx`, tests.

- [ ] Normalize an error into `{category, signature}` (e.g. `provider_unreachable`, `model_not_found`, `skill_unknown`, `zombie`, `other`); strip UUIDs/addresses.
- [ ] Group rows by `kind + category + signature`; expose `count`, `firstSeen`, `lastSeen`, up to 3 sample labels, and the row ids for expansion.
- [ ] Default UI shows one issue row per group: `OpenCode API unreachable — 34 runs · last 11/25`; expand reveals affected runs (still no IDs) and per-run actions.
- [ ] Stale issues (>24h) collapse under `History`; active issue count is the visible count.
- [ ] Tests: 34 same errors → 1 group; 2 categories → 2 groups; expansion lists rows; no IDs.
- [ ] Commit: `feat(ui): group attention by root cause`.

### Task 4: Collapse Agent Team to real crew

**Files:** `AgentTeam.tsx`, `Agent` type (optional origin), tests.

- [ ] Classify test/stale: `origin === 'E2E'` when present, else name starts `e2e-` or `Wf`; retired always excluded.
- [ ] Render real crew rows first; a collapsed `Test / stale (N)` section with bulk `Copy reference`/`Open Crew` (no destructive action here).
- [ ] Header meta uses `registered` not `active`; count reflects visible real crew.
- [ ] Tests: 4 real + 30 test → 4 visible, collapsed count 30; origin classification wins over prefix.
- [ ] Commit: `feat(ui): collapse stale agents in the team rail`.

### Task 5: REVIEW lane only real open decisions

**Files:** `KanbanBoard.tsx`, `BoardColumn.tsx`, `KanbanCard.tsx`, `ReviewPanels` if needed, tests.

- [ ] Separate `REVIEW` cards with `pendingAskCount > 0` (decisions) from cards with no open ask (results).
- [ ] Decision cards stay in REVIEW with decision actions; no-ask cards render in a collapsed `Completed results` section or leave the decision lane per the cheapest safe UI; never show Approve/Deny for no-ask cards.
- [ ] Update counts so the lane header says `N decisions` and the result group says `M results`.
- [ ] Tests: 12 asks + 2 no-ask → 12 decision cards + 2 results, no buttons on results.
- [ ] Commit: `feat(ui): keep review lane focused on open decisions`.

### Task 6: E2E and accessibility verification

**Files:** affected specs and tests.

- [ ] Update `e2e/decision-first-overview.spec.ts`, `crew-telemetry`, `review-decision-zone`, `ui-refresh`, `notification-bell` only where copy changed.
- [ ] Add a Playwright assertion that no UUID text is visible on Overview, Crew, Workflows, Ops, Aria after load.
- [ ] Run: `pnpm exec tsc -b && pnpm test -- --coverage && pnpm build`; targeted Playwright specs.
- [ ] Commit: `test(ui): pin no-id and grouped-attention contracts`.

## Validation

- `cd act-dashboard && pnpm exec tsc -b && pnpm test -- --coverage && pnpm build`
- `npx playwright test e2e/decision-first-overview.spec.ts e2e/crew-telemetry.spec.ts e2e/ui-refresh.spec.ts e2e/mobile-flows.spec.ts`
- Manual screenshot check on a clean stack; no live service restart by the agent.
