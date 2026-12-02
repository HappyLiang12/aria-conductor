# Single Human Decision Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make every human-blocking item one `Decision`, remove default post-run sign-off, and make counts match the REVIEW lane.

**Architecture:** Keep the `Approval` aggregate as the decision record. Add an opt-in chain-level `finalReview`; stop creating `REVIEW_REQUEST` for ordinary card completion; expire existing pending review requests; expose one `pendingDecisions` count; auto-allow read-only tool calls; enforce at most one open decision per run/chain.

**Tech stack:** Java 21 / Spring Boot, JPA, Flyway, React/TanStack Query.

**Spec:** Conversation-confirmed design (2026-12-02): only destructive/write actions need pre-action permission; no default post-run sign-off; opt-in high-impact chains get exactly one final review; tool errors auto-retry only when pre-side-effect and transient.

## Global Constraints

- A run/chain has at most one open decision.
- `REVIEW_REQUEST` is legacy: no new rows after this PR.
- Existing PENDING `REVIEW_REQUEST` rows become `EXPIRED` with an auditable reason; never silently approved.
- Read-only tool calls never surface a permission decision.
- Counts come from one repository query, not per-surface derivations.
- Migration versions start at V85 (PR1 owns V84).

## File Structure

- `act-common/.../model/Approval.java`, `ApprovalAskType/AskType`, `ApprovalStatus.java`
- `act-agent/.../model/WorkflowChain.java`, `WorkflowStep.java`, `dto/CreateWorkflowRequest.java`
- `act-execution/.../kanban/KanbanReviewAskCreator.java`
- `act-execution/.../listener/WorkflowAutoChainer.java`
- `act-execution/.../approval/PermissionCoordinator.java`, `ApprovalGate.java`, `ApprovalRepository.java`
- `act-dashboard-api/.../dashboard/controller/DashboardController.java`, `dto/DashboardSummary.java`, `repository/ApprovalRepository`
- Frontend: `src/hooks/useDecisionQueue.ts`, `src/components/DecisionQueue.tsx`, `src/components/layout/ShellTopBar.tsx`
- Migrations: `V85__workflow_final_review.sql`, `V86__expire_legacy_review_requests.sql`
- Tests listed per task.

### Task 1: Chain-level opt-in final review

**Files:** WorkflowChain/Step, CreateWorkflowRequest, WorkflowYamlController/parser, V85, tests.

- [ ] Add `workflow_chains.final_review BOOLEAN NOT NULL DEFAULT FALSE`, mapped as `finalReview`.
- [ ] `CreateWorkflowRequest` gains `finalReview` (root level); YAML accepts `final_review: true`; default false.
- [ ] Tests: REST create round-trips true/false; YAML true/false; existing workflows default false.
- [ ] Run: `mvn test -pl act-agent -Dtest='*Workflow*Test'`.
- [ ] Commit: `feat(workflow): add opt-in chain final review`.

### Task 2: Stop default post-run review requests

**Files:** `KanbanReviewAskCreator.java`, tests.

- [ ] Remove creation of `REVIEW_REQUEST` on `IN_PROGRESS -> REVIEW`; keep superseding/cleanup of any legacy ask.
- [ ] The card still moves to REVIEW; it is a result state, not a human decision.
- [ ] Update `KanbanReviewAskCreatorTest`: no approval is created; existing open ask is superseded; no review row for chain steps.
- [ ] Commit: `feat(decisions): stop creating post-run sign-off asks`.

### Task 3: Create one FINAL_REVIEW per opted-in chain

**Files:** `Approval`/AskType, `WorkflowAutoChainer`, `ApprovalRepository`, V85 (chain scope column + partial unique index), tests.

- [ ] Add `AskType.FINAL_REVIEW` and nullable `workflow_chain_id` on approvals (indexed).
- [ ] Add a partial unique index on `(workflow_chain_id)` where `status='PENDING' AND ask_type='FINAL_REVIEW'`.
- [ ] In `WorkflowAutoChainer`, when the chain reaches terminal status and `finalReview=true`, insert one FINAL_REVIEW row (idempotent: insert-if-absent). Never create it for failed-step retries or non-terminal chains.
- [ ] Test: one row for a completed opted-in chain; zero for default chain; duplicate publish attempt does not create a second row.
- [ ] Commit: `feat(decisions): emit one chain-level final review`.

### Task 4: Expire legacy pending review requests

**Files:** `V86__expire_legacy_review_requests.sql`, migration IT.

- [ ] Set `status='EXPIRED'`, `decided_at=now`, and an auditable decision note/reason for all PENDING `ask_type='REVIEW_REQUEST'` rows.
- [ ] Do not touch PENDING `APPROVAL`, `QUESTION`, or ACP rows.
- [ ] Migration IT asserts counts before/after and that no approved/denied row changed.
- [ ] Commit: `fix(decisions): expire legacy review requests safely`.

### Task 5: One decision count everywhere

**Files:** `DashboardController`, `DashboardSummary`, `ApprovalRepository`, `useDecisionQueue`, `DecisionQueue`, `ShellTopBar`, tests.

- [ ] Add `pendingDecisions` (all PENDING human decisions including FINAL_REVIEW, excluding CLARIFICATION? Clarification is also human input — include it in `pendingDecisions` and label it Question) and optionally `pendingReviews` if needed.
- [ ] Replace the SQL `askTypeNot(REVIEW_REQUEST)` count with the single authority query.
- [ ] Frontend hook consumes `pendingDecisions`; remove the local `reviewCount` subtraction and OpsPage raw fallback.
- [ ] Topbar label changes from `Approvals Pending` to `Decisions`; count equals open decisions.
- [ ] Tests: 0 vs 12 regression; hook consumes backend count; no local derivation; stale/partial phase still null-safe.
- [ ] Commit: `fix(decisions): expose one authoritative pending count`.

### Task 6: Auto-allow read-only tool calls

**Files:** `PermissionCoordinator.java`, tests.

- [ ] `RiskTier.READ` never creates a PENDING approval; it proceeds without a card.
- [ ] Writes/destructive remain gated; unknown risk remains gated.
- [ ] Tests: READ no ask; WRITE_LOCAL/DESTRUCTIVE ask; unknown ask.
- [ ] Commit: `feat(decisions): auto-allow read-only tool calls`.

### Task 7: Enforce one open decision per run/chain

**Files:** ApprovalRepository, ApprovalGate, tests.

- [ ] Add atomic insert-if-absent helpers for run-scoped and chain-scoped decisions.
- [ ] Permission, clarification, and final review paths use the helper; a second open decision is refused or supersedes by documented rule (never two PENDING).
- [ ] Test concurrent inserts and duplicate publish calls.
- [ ] Commit: `fix(decisions): enforce one open decision`.

## Validation

- `cd agent-control-tower && mvn test -pl act-agent -Dtest='*Workflow*Test'`
- `mvn test -pl act-execution -Dtest='*Approval*Test,*Permission*Test,*WorkflowAutoChainer*Test'`
- `mvn verify -pl act-app -Dskip.unit.tests=true -Dit.test=MigrationIntegrationTest`
- `cd act-dashboard && pnpm test -- src/hooks/__tests__/useDecisionQueue.test.tsx src/components/__tests__/DecisionQueue.test.tsx src/components/layout/__tests__/ShellTopBar.test.tsx`
- E2E: `npx playwright test e2e/decision-first-overview.spec.ts e2e/review-decision-zone.spec.ts`
