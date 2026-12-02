# Test-data Lifecycle & Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Prevent E2E-created agents, runs, cards and review requests from polluting the operator UI, and give the operator a safe archive/cleanup path.

**Architecture:** Add provenance/expiry to `agents`, tag E2E-created agents, extend the existing operator-gated HousekeepingService to cover legacy `Wf*` agents and expired test agents, and add a scheduled E2E-only sweep. Archive by retiring agents and expiring approvals; never auto-merge identities and never delete USER-owned data.

**Tech stack:** Java 21 / Spring Boot, JPA, Flyway, H2/MySQL, React/Vitest where the Housekeeping panel changes.

**Spec:** Conversation-confirmed design (2026-12-02): archive not delete; no agent auto-merge; test data TTL 24h; copy reference may expose technical IDs, but the Housekeeping preview must not print them.

## Global Constraints

- Never auto-merge agents: `agentId` is referenced by runs/cards/approvals.
- Housekeeping scan is read-only; execute is operator-only, `confirm:true`, idempotent, single-flight.
- Only `origin=E2E` (or legacy `e2e-*`/`Wf*` names during migration) may be auto-retired. USER agents are never candidates.
- Tests must exercise real flows through REST, not direct repository writes, except repository slice tests.
- Migration order: PR1 owns `V84`; PR2 owns later versions.

## File Structure

- `act-common/.../model/AgentOrigin.java` (new enum)
- `act-common/.../model/Agent.java`
- `act-agent/.../dto/CreateAgentRequest.java`, `AgentResponse.java`
- `act-agent/.../service/AgentService.java`, `repository/AgentRepository.java`
- `act-dashboard-api/.../dashboard/agent/AgentController.java`
- `act-execution/.../housekeeping/HousekeepingService.java`, `HousekeepingModel.java`, new `TestDataSweepTask.java`
- `act-app/src/main/resources/db/migration/V84__agent_test_origin.sql`
- `act-dashboard/src/components/HousekeepingPanel.tsx`, `src/api/housekeeping.ts`
- E2E fixtures/specs under `act-dashboard/e2e/`
- Tests listed per task.

### Task 1: Add agent provenance and expiry fields

**Files:** model, migration, repository, migration test.

- [ ] Add `AgentOrigin { USER, E2E, SYSTEM }` and `Agent.origin` (default USER), `Agent.expiresAt` (nullable).
- [ ] Add `V84__agent_test_origin.sql`:
  ```sql
  ALTER TABLE agents ADD COLUMN origin VARCHAR(16) NOT NULL DEFAULT 'USER';
  ALTER TABLE agents ADD COLUMN expires_at TIMESTAMP NULL;
  CREATE INDEX idx_agents_origin_expires ON agents(origin, expires_at);
  ```
- [ ] Extend the agent migration round-trip test (pattern: `ExecutionBindingMigrationIntegrationTest`) to assert both columns and defaults.
- [ ] Run: `cd agent-control-tower && mvn test -pl act-agent -Dtest=Agent*Test` and the migration IT.
- [ ] Commit: `feat(agent): persist test-data origin and expiry`.

### Task 2: Expose origin/expiry on the agent API

**Files:** `CreateAgentRequest`, `AgentResponse`, `AgentService`, controller tests.

- [ ] `CreateAgentRequest` gains optional `origin` (default `USER`) and `expiresAt`; reject `origin=E2E` without an expiry.
- [ ] `AgentService.create` persists them; `AgentResponse` returns both.
- [ ] Test: a default create is USER/null; an E2E create returns E2E and the supplied expiry; invalid E2E without expiry is 400.
- [ ] Run: `mvn test -pl act-agent -Dtest='AgentServiceTest,AgentControllerTest'`.
- [ ] Commit: `feat(agent): accept test origin at creation`.

### Task 3: Tag E2E agents at the source

**Files:** `act-dashboard/e2e/fixtures.ts`, `workflow-lifecycle-e2e.spec.ts`, `workflow-state-machine-e2e.spec.ts`, any direct `POST /agents` helpers.

- [ ] Add `origin: 'E2E', expiresAt: new Date(Date.now()+24h).toISOString()` to every agent created by fixtures/specs.
- [ ] Replace direct `WfE2EAgent-*`/`WfSmAgent-*` creation with the shared helper; keep names for existing assertions.
- [ ] Add a helper test assertion that the create body carries the E2E origin (Vitest or a fixture unit where feasible).
- [ ] Commit: `test(e2e): tag every seeded agent as ephemeral test data`.

### Task 4: Extend Housekeeping agent targeting

**Files:** `HousekeepingService.java`, `HousekeepingServiceTest`, `HousekeepingServiceExecuteTest`.

- [ ] Target if not RETIRED and: `origin=E2E` and (`expiresAt <= now` OR `createdAt <= now-1h`); OR legacy name `e2e-*`; OR legacy name `Wf*`; OR UNHEALTHY.
- [ ] USER agents are excluded even if unhealthy? Keep existing UNHEALTHY rule only for non-USER agents; USER agents must never be auto-retired.
- [ ] Add tests for E2E expired, E2E fresh (not yet), legacy Wf, USER unhealthy (excluded), retired (excluded).
- [ ] Run: `mvn test -pl act-execution -Dtest='HousekeepingService*Test,HousekeepingControllerTest'`.
- [ ] Commit: `feat(housekeeping): archive expired and legacy test agents`.

### Task 5: Scheduled E2E-only sweep

**Files:** new `TestDataSweepTask.java`, `HousekeepingService.java`, tests.

- [ ] Add a daily `@Scheduled` task gated by `aria.housekeeping.test-data.enabled` (default false in tests, true in local config? Document).
- [ ] It retires only expired E2E agents and expires PENDING `REVIEW_REQUEST`s whose run belongs to an E2E agent; never runs/cards owned by USER agents.
- [ ] Emit the existing housekeeping audit/progress events; skip if execute is in flight.
- [ ] Test the selector directly (not by sleeping a scheduler): expired E2E included; fresh E2E excluded; USER excluded; pending review tied to E2E expired.
- [ ] Commit: `feat(housekeeping): sweep expired test data daily`.

### Task 6: Housekeeping preview without visible IDs

**Files:** `HousekeepingPanel.tsx`, `src/api/housekeeping.ts`, tests.

- [ ] Preview rows show `title · status · age`; IDs are not printed.
- [ ] Add a `Copy reference` action per preview row (clipboard) that copies the technical ID for debugging.
- [ ] Keep dry-run/confirm/execute semantics unchanged.
- [ ] Update `HousekeepingPanel.test.tsx`; run `pnpm test -- src/components/__tests__/HousekeepingPanel.test.tsx`.
- [ ] Commit: `fix(housekeeping): keep technical ids out of the visible preview`.

### Task 7: One-time cleanup runbook (do not run in CI)

- [ ] After merge, operator runs scan, verifies counts, executes `agents, approvals, kanban, runs` with confirm.
- [ ] Expected on the observed live DB: 34 agents → 4 (3 SDD + Aria), Wf* included; old terminal runs/cards/approvals removed; recent USER activity untouched.
- [ ] Record actual counts in the PR body; mark anything not observed NOT VERIFIED.

## Validation

- `cd agent-control-tower && mvn test -pl act-agent -Dspring.profiles.active=h2`
- `mvn test -pl act-execution -Dtest='Housekeeping*'`
- Migration IT for V84.
- `cd act-dashboard && pnpm test -- src/components/__tests__/HousekeepingPanel.test.tsx`
- No live DB mutation from the agent; cleanup is operator action.
