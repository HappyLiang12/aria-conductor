# Dashboard Approval Modes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-run ASK/AUTO/FULL approval modes to the Aria Conductor dashboard for Aria and worker runs, with server-side settlement and a visible selector at every dashboard start surface.

**Architecture:** Persist the mode on `runs` (and `kanban_items` before dispatch), inherit it from a parent dispatch run, and settle approvals through one central `RunApprovalAutoDecider`. AUTO excludes destructive and unknown risk; FULL settles every tool permission ask in its run/children while clarification/question/review checkpoints stay human. The glasses live-socket mode remains separate.

**Tech Stack:** Java 21 / Spring Boot / JPA / Flyway / H2 + MariaDB; React 19 / TypeScript / TanStack Query / Vitest / Playwright; Maven lanes and the repository's existing test slices.

**Spec:** `docs/superpowers/specs/2026-12-05-dashboard-approval-modes-design.md`

## Global Constraints

- Dashboard start surfaces default to **AUTO**; API/MCP/live-glasses/legacy requests with no mode are **ASK**.
- `AUTO` settles only a known risk tier that is not `DESTRUCTIVE`; unknown risk stays pending.
- `FULL` settles every tool permission ask of its run and dispatched children, including destructive, OPERATOR_ONLY/identity and `aria.host.files=READ_ONLY` host-file asks. Only clarification/question/review (human checkpoints) remain human.
- A run's mode is immutable after creation. Changing a selector affects only the next run.
- Child runs with `dispatchedByRunId` inherit the parent's mode; a conflicting explicit child mode is rejected 400; a missing parent is ASK.
- Aria conversation selector persists until changed for that conversation; new conversations default AUTO. Runs and Kanban new items default AUTO.
- No global setting, no expiry, no glasses live-socket change, no `decidedBy` column.
- Policy decisions use the reason marker: `auto-approved by approvalMode=<MODE> (policy=dashboard.approval-mode) tool=<governed tool>`.
- Do not log prompts or tool arguments in policy audit metadata.
- All implementation work happens on a dedicated branch/worktree from `origin/main`; never edit the live p3 checkout.

---

### Task 1: Shared enum, schema columns, entities

**Files:**
- Move: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/live/ApprovalMode.java` → `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/model/ApprovalMode.java`
- Modify imports: `LiveSession.java`, `LiveWebSocketHandler.java`, `LivePermissionAutoDecider.java`, `LiveToolCallHandler.java`, `LiveApprovalService.java`, `ApprovalModeTest.java`, `LivePermissionAutoDeciderTest.java`, `LiveWebSocketHandlerTest.java`
- Modify: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/model/Run.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/kanban/KanbanItem.java`
- Create: `agent-control-tower/act-app/src/main/resources/db/migration/V87__dashboard_approval_modes.sql`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/model/ApprovalModeTest.java` (move/rename from live test)
- Test: `agent-control-tower/act-app/src/test/java/io/aria/conductor/app/DashboardApprovalModesMigrationIntegrationTest.java`

**Interfaces:**
- Produces: `io.aria.conductor.common.model.ApprovalMode` with `ASK`, `AUTO`, `FULL`, `parse(String)`, `wireName()`, `settlesPolicy()`.
- Produces: `Run.getApprovalMode()/setApprovalMode(ApprovalMode)`, `KanbanItem.getApprovalMode()/setApprovalMode(ApprovalMode)`.
- Produces: nullable `runs.approval_mode`, `kanban_items.approval_mode` (`VARCHAR(16)`).

- [ ] **Step 1: Move the enum and write the common enum test**

Run from the repository root:
```bash
cd agent-control-tower
git mv act-aria/src/main/java/io/aria/conductor/aria/live/ApprovalMode.java \
        act-common/src/main/java/io/aria/conductor/common/model/ApprovalMode.java
```

Change the package to `io.aria.conductor.common.model` and add this test in act-common:
```java
package io.aria.conductor.common.model;

import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class ApprovalModeTest {
    @Test
    void parsesWireNamesAndRejectsUnknownAsAsk() {
        assertThat(ApprovalMode.parse("auto")).isEqualTo(ApprovalMode.AUTO);
        assertThat(ApprovalMode.parse(" FULL ")).isEqualTo(ApprovalMode.FULL);
        assertThat(ApprovalMode.parse("ask")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse("turbo")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse(null)).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.FULL.settlesPolicy()).isTrue();
        assertThat(ApprovalMode.ASK.settlesPolicy()).isFalse();
    }
}
```

- [ ] **Step 2: Run the test and verify the package/import failures**

Run:
```bash
cd agent-control-tower && mvn -q -pl act-common -Dtest=ApprovalModeTest test
```
Expected: compile fails until the moved enum and imports are corrected.

- [ ] **Step 3: Add the migration and entity fields**

Create `V87__dashboard_approval_modes.sql`:
```sql
ALTER TABLE runs ADD COLUMN approval_mode VARCHAR(16) NULL;
ALTER TABLE kanban_items ADD COLUMN approval_mode VARCHAR(16) NULL;
```

Add to `Run`:
```java
@Enumerated(EnumType.STRING)
@Column(name = "approval_mode", length = 16)
private ApprovalMode approvalMode;
```
Add the same field to `KanbanItem`.

- [ ] **Step 4: Add the migration test**

Create `DashboardApprovalModesMigrationIntegrationTest` using the existing act-app migration test base/JdbcTemplate pattern. Assert both columns exist, are nullable, and a legacy insert reads null:
```java
private String nullable(JdbcTemplate jdbc, String table) {
    return jdbc.queryForObject(
            "select is_nullable from information_schema.columns "
                    + "where table_name = ? and column_name = 'approval_mode'",
            String.class, table);
}

@Test
void approvalModeColumnsAreNullableAndLegacyRowsReadNull() {
    assertThat(nullable(jdbc, "runs")).isEqualTo("YES");
    assertThat(nullable(jdbc, "kanban_items")).isEqualTo("YES");
}
```

- [ ] **Step 5: Update imports and run the focused tests**

Update all moved-enum imports to `io.aria.conductor.common.model.ApprovalMode`; keep the live enum's behaviour (`parse` unknown → ASK).

Run:
```bash
cd agent-control-tower
mvn -q -pl act-common,act-aria -Dtest=ApprovalModeTest,LivePermissionAutoDeciderTest,LiveWebSocketHandlerTest test
mvn -o -B -pl act-common,act-execution,act-app verify -Dskip.unit.tests=true \
  -Dfailsafe.failIfNoSpecifiedTests=false \
  -Dit.test=DashboardApprovalModesMigrationIntegrationTest -Dspring.profiles.active=h2
```
Expected: PASS. The migration guard is an `*IntegrationTest`; do not substitute `mvn test`.

- [ ] **Step 6: Commit**

```bash
git add agent-control-tower
git commit -m "feat(approval): add shared approval mode and run/card columns"
```

---

### Task 2: Run/Kanban contracts, defaults, inheritance

**Files:**
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/dto/AriaChatRequest.java`
- Modify: `agent-control-tower/act-agent/src/main/java/io/aria/conductor/agent/dto/CreateRunRequest.java`
- Modify: `agent-control-tower/act-agent/src/main/java/io/aria/conductor/agent/dto/RunResponse.java`
- Modify: `agent-control-tower/act-agent/src/main/java/io/aria/conductor/agent/service/RunService.java`
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/service/AriaStreamService.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/kanban/CreateKanbanItemRequest.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/kanban/UpdateKanbanItemRequest.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/kanban/KanbanService.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/kanban/KanbanTransitionService.java`
- Test: `agent-control-tower/act-agent/src/test/java/io/aria/conductor/agent/service/RunServiceApprovalModeTest.java`
- Test: `agent-control-tower/act-execution/src/test/java/io/aria/conductor/execution/kanban/KanbanTransitionServiceApprovalModeTest.java`

**Interfaces:**
- Consumes: `ApprovalMode` from Task 1.
- Produces: optional `approvalMode` on the three request DTOs and `RunResponse`.
- Produces: `RunService.createRun` effective-mode rule; `KanbanService.update` accepts mode; Kanban dispatch passes `item.getApprovalMode()`.

- [ ] **Step 1: Write failing inheritance tests**

In `RunServiceApprovalModeTest`, mock `AgentService`/`RunRepository` (use the existing RunService test setup) and assert:
```java
@Test
void absentModeIsAsk() {
    RunResponse response = service.createRun(CreateRunRequest.builder()
            .agentId(AGENT_ID).promptSeed("p").build());
    assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.ASK);
}

@Test
void childInheritsParentMode() {
    Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
            .status(RunStatus.RUNNING).approvalMode(ApprovalMode.FULL).build();
    when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));
    RunResponse response = service.createRun(CreateRunRequest.builder()
            .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID).build());
    assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.FULL);
}

@Test
void conflictingChildModeIsRejected() {
    Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
            .status(RunStatus.RUNNING).approvalMode(ApprovalMode.AUTO).build();
    when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));
    assertThatThrownBy(() -> service.createRun(CreateRunRequest.builder()
            .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID)
            .approvalMode(ApprovalMode.FULL).build()))
            .isInstanceOf(IllegalArgumentException.class);
}
```

In `KanbanTransitionServiceApprovalModeTest` (or the existing pickup test), assert the `RunService.createRun` request carries `item.getApprovalMode()`.

- [ ] **Step 2: Run and verify failure**

Run:
```bash
cd agent-control-tower
bash ../scripts/mvn-lane.sh inner act-agent -Dtest=RunServiceApprovalModeTest
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=KanbanTransitionServiceApprovalModeTest
```
Expected: compile/test failure for the missing field/method.

- [ ] **Step 3: Add request/response fields and effective mode**

Add to `AriaChatRequest`, `CreateRunRequest`, `CreateKanbanItemRequest`, `UpdateKanbanItemRequest`:
```java
private ApprovalMode approvalMode;
```
Add to `RunResponse`:
```java
private ApprovalMode approvalMode;
```
In `RunService.createRun`:
```java
ApprovalMode effectiveMode;
if (request.getDispatchedByRunId() != null) {
    Run parent = runRepository.findById(request.getDispatchedByRunId()).orElse(null);
    ApprovalMode inherited = parent == null || parent.getApprovalMode() == null
            ? ApprovalMode.ASK : parent.getApprovalMode();
    if (request.getApprovalMode() != null && request.getApprovalMode() != inherited) {
        throw new IllegalArgumentException("A dispatched child inherits its parent approval mode");
    }
    effectiveMode = inherited;
} else {
    effectiveMode = request.getApprovalMode() == null ? ApprovalMode.ASK : request.getApprovalMode();
}
```
Use this helper for the run builder and `toResponse`. Add the missing-parent test asserting the child is ASK, and the conflicting-child test asserting 400.

Update `AriaStreamService` run builder with `request.getApprovalMode()`. Update `KanbanService.update` to copy `request.getApprovalMode()` when non-null. In `KanbanTransitionService.pickup`, add `.approvalMode(item.getApprovalMode())` to the `CreateRunRequest`.

- [ ] **Step 4: Run the tests**

Run:
```bash
cd agent-control-tower
bash ../scripts/mvn-lane.sh inner act-agent -Dtest=RunServiceApprovalModeTest
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=KanbanTransitionServiceApprovalModeTest
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add agent-control-tower
git commit -m "feat(approval): persist run modes and inherit dispatch children"
```

---

### Task 3: Central policy decider and FULL host-file branch

**Files:**
- Create: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/approval/RunApprovalAutoDecider.java`
- Create: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/approval/RunApprovalModeReader.java`
- Create: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/approval/RunApprovalModeReaderImpl.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/approval/PermissionCoordinator.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/approval/ApprovalGate.java` only to add a policy-named entry point if `decideApproval(approvalId, true, reason)` cannot carry the marker; no operator principal is introduced.
- Test: `agent-control-tower/act-execution/src/test/java/io/aria/conductor/execution/approval/RunApprovalAutoDeciderTest.java`
- Test: `agent-control-tower/act-execution/src/test/java/io/aria/conductor/execution/approval/PermissionCoordinatorHostApprovalModeTest.java`

**Interfaces:**
- Consumes: `Run.getApprovalMode()`, `PermissionCoordinator.decideAsPolicy`, `ApprovalGate.decideApproval`.
- Produces: `RunApprovalModeReader.modeOf(UUID runId)` returning `ASK` for null/missing.
- Produces: one `ApprovalRequestedEvent` listener; no duplicate settle for ASK, HITL, or already-settled rows.

- [ ] **Step 1: Write the policy matrix tests**

Create `RunApprovalAutoDeciderTest` with a mocked `ApprovalRepository`, `RunRepository`, `ToolRiskResolver`, `PermissionCoordinator`, and a fake `ApprovalGate`. Cover:
```java
@Test void askDoesNothing();
@Test void autoSettlesWriteLocal();
@Test void autoLeavesDestructivePending();
@Test void autoLeavesUnknownRiskPending();
@Test void fullSettlesDestructiveAndOperatorOnly();
@Test void clarificationIsNeverAutoAnswered();
@Test void alreadySettledIsNoOp();
@Test void settleFailureLeavesPending();
@Test void reasonCarriesPolicyMarker();
@Test void policySettlementDoesNotCreateAPendingNotification();
```
Use a real `Approval.builder().source(ApprovalSource.ACP_PERMISSION).askType(Approval.AskType.APPROVAL)` fixture. Assert `decideAsPolicy` receives `PermissionChoice.ALLOW_ONCE` and the exact marker containing `approvalMode=AUTO`/`approvalMode=FULL`.

- [ ] **Step 2: Write the FULL host-file test**

In `PermissionCoordinatorHostApprovalModeTest`, assert:
- `aria.host.files=READ_ONLY` + run mode FULL → no `HOST_READ_ONLY_DENY_REASON`; an approval row is created and can be settled by the policy.
- same host-file policy + AUTO/ASK → existing auto-deny behavior remains.
- an unrelated run with FULL does not change another run's host-file denial.

- [ ] **Step 3: Run and verify failure**

```bash
cd agent-control-tower
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=RunApprovalAutoDeciderTest
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=PermissionCoordinatorHostApprovalModeTest
```
Expected: failure until the decider and branch exist.

- [ ] **Step 4: Implement the reader and decider**

`RunApprovalModeReader`:
```java
@FunctionalInterface
public interface RunApprovalModeReader {
    ApprovalMode modeOf(UUID runId);
}
```
Implement a Spring bean over `RunRepository`; null/missing → `ASK`.

`RunApprovalAutoDecider`:
```java
@TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
public void onRequested(ApprovalRequestedEvent event) {
    Approval approval = approvals.findById(event.getApprovalId()).orElse(null);
    if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) return;
    if (approval.getAskType() != Approval.AskType.APPROVAL
            || approval.getSource() == ApprovalSource.CLARIFICATION) return;
    ApprovalMode mode = modes.modeOf(approval.getRunId());
    if (mode == ApprovalMode.ASK) return;
    String tool = approval.getToolName() == null ? "tool" : approval.getToolName();
    RiskTier risk = risks.knows(tool) ? risks.resolve(tool) : null;
    if (mode == ApprovalMode.AUTO && (risk == null || risk == RiskTier.DESTRUCTIVE)) return;
    String reason = "auto-approved by approvalMode=" + mode.name()
            + " (policy=dashboard.approval-mode) tool=" + tool;
    try {
        if (approval.getSource() == ApprovalSource.ACP_PERMISSION) {
            permissions.decideAsPolicy(approval.getId(), PermissionChoice.ALLOW_ONCE, reason);
        } else {
            approvalGate.decideApproval(approval.getId(), true, reason);
        }
    } catch (RuntimeException e) {
        log.warn("dashboard approval policy settle failed: approval={} reason={}",
                approval.getId(), e.toString());
    }
}
```
Keep the implementation's imports explicit; do not add a retry loop. The policy row is settled before the notification listener observes it, so use the existing settled-state event path; add the notification assertion against the real listener/pending count.

- [ ] **Step 5: Add the FULL host-file bypass**

Inject `RunApprovalModeReader` into `PermissionCoordinator` and change the host-native branch:
```java
boolean fullRun = hostNative && modes.modeOf(request.runId()) == ApprovalMode.FULL;
boolean autoDenied = windowOpen && hostNative && !fullRun
        && hostFiles.deniesNativeAsks() && !readListed && !readOnlyAuto
        && singleOptionId(request.options(), PermissionChoice.DENY).isPresent();
```
Test seams that do not know a run use a reader returning `ASK`.

- [ ] **Step 6: Run the focused tests and commit**

```bash
cd agent-control-tower
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=RunApprovalAutoDeciderTest
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=PermissionCoordinatorHostApprovalModeTest
git add agent-control-tower
git commit -m "feat(approval): settle dashboard run modes at the gate"
```

---

### Task 4: Frontend contracts and ApprovalModeControl

**Files:**
- Modify: `agent-control-tower/act-dashboard/src/types/index.ts`
- Modify: `agent-control-tower/act-dashboard/src/api/aria.ts`
- Modify: `agent-control-tower/act-dashboard/src/api/kanban.ts`
- Create: `agent-control-tower/act-dashboard/src/components/approval/ApprovalModeControl.tsx`
- Create: `agent-control-tower/act-dashboard/src/components/approval/ApprovalModeBadge.tsx`
- Create: `agent-control-tower/act-dashboard/src/components/approval/__tests__/ApprovalModeControl.test.tsx`

**Interfaces:**
- Produces: `export type ApprovalMode = 'ASK' | 'AUTO' | 'FULL'`.
- Produces: `streamMessage` options `approvalMode?: ApprovalMode`.
- Produces: `updateKanbanItem(id, request)` API using `PUT /api/v1/kanban/items/{id}`.
- Produces: `ApprovalModeControl({ value, onChange, onFullRequest, size })`.
- Produces: `ApprovalModeBadge({ mode })` for read-only run/card labels.

- [ ] **Step 1: Write the failing control test**

```tsx
it('defaults to AUTO and exposes all three modes', () => {
  render(<ApprovalModeControl value="AUTO" onChange={vi.fn()} onFullRequest={vi.fn()} />);
  expect(screen.getByRole('radio', { name: /auto/i })).toBeChecked();
  expect(screen.getByRole('radio', { name: /ask/i })).toBeInTheDocument();
  expect(screen.getByRole('radio', { name: /full/i })).toBeInTheDocument();
});

it('does not switch to FULL until confirmation', async () => {
  const onChange = vi.fn(); const onFull = vi.fn();
  render(<ApprovalModeControl value="AUTO" onChange={onChange} onFullRequest={onFull} />);
  await userEvent.click(screen.getByRole('radio', { name: /full/i }));
  expect(onChange).not.toHaveBeenCalled();
  expect(onFull).toHaveBeenCalled();
});
```

- [ ] **Step 2: Run and verify failure**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/components/approval/__tests__/ApprovalModeControl.test.tsx
```
Expected: missing module.

- [ ] **Step 3: Add contracts and component**

Add `ApprovalMode` and fields to `Run`, `CreateRunRequest`, `KanbanItem`, `CreateKanbanItemRequest`, `UpdateKanbanItemRequest`. Add `approvalMode` to the stream request body and its options type.

Implement a three-button segmented control with accessible radio semantics. FULL uses the destructive/danger token; selecting FULL calls `onFullRequest` and only the parent confirmation may call `onChange('FULL')`. Implement `ApprovalModeBadge` as the read-only counterpart for run/card labels.

- [ ] **Step 4: Run the test, typecheck, and commit**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/components/approval/__tests__/ApprovalModeControl.test.tsx
pnpm build
git add agent-control-tower/act-dashboard
git commit -m "feat(ui): add dashboard approval mode control"
```

---

### Task 5: Aria chat selector and request

**Files:**
- Modify: `agent-control-tower/act-dashboard/src/api/aria.ts`
- Modify: `agent-control-tower/act-dashboard/src/chat/ariaAdapter.ts`
- Modify: `agent-control-tower/act-dashboard/src/pages/MainChatPage.tsx`
- Modify: `agent-control-tower/act-dashboard/src/pages/__tests__/MainChatPage.test.tsx`
- Test: `agent-control-tower/act-dashboard/src/pages/__tests__/MainChatApprovalMode.test.tsx`

**Interfaces:**
- Consumes: `ApprovalModeControl`.
- Produces: a per-conversation stored mode, default `AUTO`; every stream request carries it; a new chat resets to `AUTO`.

- [ ] **Step 1: Write the failing page test**

```tsx
it('sends AUTO by default and keeps a changed mode for the next run', async () => {
  renderPage();
  await waitFor(() => expect(streamMessage).toHaveBeenCalled());
  expect(streamMessage).toHaveBeenLastCalledWith(
    expect.anything(), expect.anything(), expect.anything(), expect.anything(),
    expect.anything(), expect.objectContaining({ approvalMode: 'AUTO' }),
  );
  await userEvent.click(screen.getByRole('radio', { name: /ask/i }));
  await sendMessage('hello');
  expect(streamMessage).toHaveBeenLastCalledWith(
    expect.anything(), expect.anything(), expect.anything(), expect.anything(),
    expect.anything(), expect.objectContaining({ approvalMode: 'ASK' }),
  );
});
```
Also test: new chat → AUTO; FULL triggers the confirmation and only then stores FULL.

- [ ] **Step 2: Run and verify failure**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/pages/__tests__/MainChatApprovalMode.test.tsx
```

- [ ] **Step 3: Implement conversation storage and request wiring**

Use a key such as `aria:approval-mode:<conversationId>` in `localStorage`; default `AUTO` when absent. Keep the selection in React state so the chip updates immediately. In `trackedStream`, add `approvalMode: approvalModeRef.current` to the options passed to `streamMessage`; `createAriaAdapter` passes that option through unchanged. Mount `ApprovalModeControl` in the composer/scope area and use `ConfirmDialog` for the one-time FULL explanation. When `startNewChat` runs, set state and storage to AUTO.

- [ ] **Step 4: Run tests and build**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/pages/__tests__/MainChatApprovalMode.test.tsx src/pages/__tests__/MainChatPage.test.tsx
pnpm build
git add agent-control-tower/act-dashboard
git commit -m "feat(aria): send and retain the dashboard approval mode"
```

---

### Task 6: Runs and Kanban start surfaces

**Files:**
- Modify: `agent-control-tower/act-dashboard/src/pages/RunsPage.tsx`
- Modify: `agent-control-tower/act-dashboard/src/components/KanbanBoard.tsx`
- Modify: `agent-control-tower/act-dashboard/src/components/TaskDrawer.tsx`
- Modify: `agent-control-tower/act-dashboard/src/api/kanban.ts`
- Modify: `agent-control-tower/act-dashboard/src/types/index.ts`
- Test: `agent-control-tower/act-dashboard/src/pages/__tests__/RunsPage.approvalMode.test.tsx`
- Test: `agent-control-tower/act-dashboard/src/components/__tests__/KanbanBoard.approvalMode.test.tsx`

**Interfaces:**
- Consumes: `ApprovalModeControl`, `CreateRunRequest.approvalMode`, `CreateKanbanItemRequest.approvalMode`, `UpdateKanbanItemRequest.approvalMode`, `updateKanbanItem`.
- Produces: Start Run sends AUTO by default; New Item stores AUTO; card drawer edits before dispatch; dispatch copies to run.

- [ ] **Step 1: Write failing tests**

Runs:
```tsx
it('defaults Start Run to AUTO and sends it', async () => {
  await openStartRunForm();
  expect(screen.getByRole('radio', { name: /auto/i })).toBeChecked();
  await fillAndSubmitRun();
  expect(createRun).toHaveBeenCalledWith(expect.objectContaining({ approvalMode: 'AUTO' }));
});
```
Kanban:
```tsx
it('stores AUTO on a new item and edits it before dispatch', async () => {
  await createNewItem('Card');
  expect(createKanbanItem).toHaveBeenCalledWith(expect.objectContaining({ approvalMode: 'AUTO' }));
  await openDrawerAndChoose('ASK');
  expect(updateKanbanItem).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ approvalMode: 'ASK' }));
});
```

- [ ] **Step 2: Run and verify failure**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/pages/__tests__/RunsPage.approvalMode.test.tsx src/components/__tests__/KanbanBoard.approvalMode.test.tsx
```

- [ ] **Step 3: Implement form/state/payload changes**

- `RunsPage`: add `approvalMode` to the form state default `AUTO`, render `ApprovalModeControl`, include it in `createRun`.
- `KanbanBoard`: extend `NewItemDraft` and `EMPTY_DRAFT` with `approvalMode: 'AUTO'`, render the control in the New Item modal, include it in `createMutation`.
- `TaskDrawer`: render the control from `item.approvalMode`, call `updateKanbanItem` with the changed mode; hide/disable after the card has dispatched (linked run exists).
- `api/kanban.ts`: add `updateKanbanItem(id, request)` using `PUT`.
- Card face/run detail: use the shared mode badge from Task 4.

- [ ] **Step 4: Run tests and build**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/pages/__tests__/RunsPage.approvalMode.test.tsx src/components/__tests__/KanbanBoard.approvalMode.test.tsx
pnpm build
git add agent-control-tower/act-dashboard
git commit -m "feat(ui): expose approval mode on run and kanban starts"
```

---

### Task 7: Recorded-mode and policy-settled labels

**Files:**
- Modify: `agent-control-tower/act-dashboard/src/pages/RunsPage.tsx`
- Modify: `agent-control-tower/act-dashboard/src/components/TaskDrawer.tsx`
- Modify: `agent-control-tower/act-dashboard/src/components/chat/ApprovalToolUI.tsx` (policy label only; no approval behaviour change)
- Create: `agent-control-tower/act-dashboard/src/components/approval/ApprovalPolicyLabel.tsx`
- Test: `agent-control-tower/act-dashboard/src/pages/__tests__/RunsPage.approvalMode.test.tsx`
- Test: `agent-control-tower/act-dashboard/src/components/__tests__/ApprovalPolicyLabel.test.tsx`

**Interfaces:**
- Consumes: `RunResponse.approvalMode`, approval reason marker.
- Produces: run detail shows `ASK/AUTO/FULL`; policy-settled rows say `Auto-approved · AUTO|FULL`; operator decisions keep today's wording.

- [ ] **Step 1: Write failing label tests**

```tsx
it('labels a policy-settled ask as auto-approved by its mode', () => {
  render(<ApprovalPolicyLabel reason="auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash" />);
  expect(screen.getByText(/auto-approved · full/i)).toBeInTheDocument();
});
it('leaves an operator decision unlabeled', () => {
  render(<ApprovalPolicyLabel reason="looks safe" />);
  expect(screen.queryByText(/auto-approved/i)).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Implement one parser, then render it**

Create a pure parser:
```ts
export function policyApprovalMode(reason: string | null | undefined): 'AUTO' | 'FULL' | null {
  const match = /approvalMode=(AUTO|FULL) \(policy=dashboard\.approval-mode\)/.exec(reason ?? '');
  return match ? (match[1] as 'AUTO' | 'FULL') : null;
}
```
Use it in the run detail and approval list; do not invent a mode from an arbitrary reason.

- [ ] **Step 3: Run tests, build, commit**

```bash
cd agent-control-tower/act-dashboard
pnpm test -- --run src/pages/__tests__/RunsPage.approvalMode.test.tsx src/components/__tests__/ApprovalPolicyLabel.test.tsx
pnpm build
git add agent-control-tower/act-dashboard
git commit -m "feat(ui): show recorded and policy-settled approval modes"
```

---

### Task 8: End-to-end acceptance and live verification

**Files:**
- Create: `agent-control-tower/act-app/src/test/java/io/aria/conductor/app/DashboardApprovalModeIntegrationTest.java`
- Create: `docs/reviews/2026-12-05-dashboard-approval-modes-verification.md` after the run (not in this implementation commit)

**Interfaces:**
- Consumes: all previous tasks.
- Produces: an integration test for run creation/inheritance and a documented live gate.

- [ ] **Step 1: Write the integration test**

Use the existing `@SpringBootTest`/H2 slice pattern to create:
- a parent run with `FULL`;
- a child `CreateRunRequest` with `dispatchedByRunId`, assert FULL;
- a direct run with no mode, assert ASK;
- a Kanban card with AUTO, dispatch and assert the created run is AUTO.

Fail the test until the wiring exists.

- [ ] **Step 2: Run the focused tiers**

```bash
cd agent-control-tower
bash ../scripts/mvn-lane.sh inner act-app -Dtest=DashboardApprovalModeIntegrationTest
bash ../scripts/mvn-lane.sh inner act-execution -Dtest=RunApprovalAutoDeciderTest
bash ../scripts/mvn-lane.sh inner act-agent -Dtest=RunServiceApprovalModeTest
```

- [ ] **Step 3: Live acceptance (manual, exact head)**

Start an isolated stack; do not touch the p3 live stack.
1. Aria + FULL: ask for a destructive operation (`write`/`bash` delete in a scratch dir). Expected: no card, tool executes, run detail shows FULL and approval reason marker.
2. Aria + AUTO: destructive → card; WRITE_LOCAL/PUSH → settles.
3. FULL + `aria.host.files=READ_ONLY`: a host file write is not auto-denied; FULL policy settles it.
4. Aria dispatch worker: child inherits AUTO/FULL; verify child run mode and behavior.
5. Clarification/question in FULL: still stops for an answer.
6. API-created run without mode: ASK; glasses live run: unchanged.
7. No pending notification/decision count for policy-settled asks.

Record exact commands, run ids, approval reasons, screenshots and `PASS/FAIL/NOT VERIFIED`; do not claim a tier that was not run.

- [ ] **Step 4: Rollout and backout**

Ship in this order: schema+enum, server contracts/inheritance, policy decider/host-file branch, then UI. Before the UI lands, every omitted mode is ASK. If the new mode causes an incident, set the dashboard selectors back to ASK (or omit the field); the additive columns need no down migration. Do not remove the columns while deployed. Confirm live-glasses and API-created runs remain ASK before enabling dashboard AUTO.

- [ ] **Step 5: Commit the integration test, then hand off**

```bash
git add agent-control-tower/act-app/src/test/java/io/aria/conductor/app/DashboardApprovalModeIntegrationTest.java
git commit -m "test(approval): cover dashboard run mode inheritance"
```

After the live gate, write the verification report and commit it separately; do not mix the report into the implementation commit.
