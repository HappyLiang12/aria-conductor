# Dashboard Approval Modes (ASK / AUTO / FULL) — Design

Status: approved direction, 2026-12-05. Docs only; no implementation in this change.

## 1. Problem

The glasses live path has a per-socket `ask / auto / full` approval mode
(`2026-12-03-aria-live-permission-modes-design.md`), but the Aria Conductor
dashboard does not. A dashboard operator using Aria must approve every gated
tool call, including routine `WRITE_LOCAL` and `PUSH` work, even though the
operator has already chosen the posture for the task.

The dashboard needs its own per-run approval mode. It is not the glasses
socket mode, is not the conductor's existing
`aria.host.files` setting, and is not a global platform bypass.

## 2. Scope

In scope:

- Aria Conductor dashboard starts: Aria chat, Runs → Start Run, Kanban New
  Item/dispatch.
- Aria-dispatched worker child runs inherit the parent run's mode.
- A per-run selector and run-level audit trail.
- Enforcement at the approval gate, not in the browser.

Out of scope:

- The glasses/phone HUD chip and selector (Phase 5.1b) — unchanged.
- The glasses live socket protocol and `LiveSession` mode — unchanged.
- An approval-mode expiry/timebox. The mode is fixed per run for that run's
  lifetime.
- A global dashboard setting, a per-agent default, or persistence across
  conversations.
- A `decidedBy` column. `PROD-AUDIT` remains a production gate; this design
  uses a policy reason marker.
- Auto-answering clarification, question, post-run review, or any other human
  checkpoint.

## 3. Mode semantics

The enum is shared by the dashboard and the existing live path:
`ASK | AUTO | FULL`.

| Mode | Tool permission asks | Human checkpoints |
|---|---|---|---|
| `ASK` | Current behaviour: park and surface a decision card. | Unchanged. |
| `AUTO` | Auto-approve every tool permission ask whose governed risk tier is known and is **not** `DESTRUCTIVE`. `DESTRUCTIVE` or an unknown risk tier stays pending. This includes `OPERATOR_ONLY`/identity tool asks because the only AUTO exclusion is destructive risk. | Never auto-answered. |
| `FULL` | Auto-approve every tool permission ask of this run and its dispatched children. This includes `DESTRUCTIVE`, `OPERATOR_ONLY`/identity, and host-file operations that `aria.host.files=READ_ONLY` would otherwise auto-deny. | Never auto-answered. |

Definitions:

- **Tool permission ask**: an approval whose ask type is a tool/action
  permission, including ACP native permissions and legacy gated tool calls.
- **Human checkpoint**: clarification, question, post-run review
  (`REVIEW_REQUEST`), and any workflow/review step that is explicitly a human
  decision. AUTO and FULL never answer these.
- **Governed tool name**: the inner tool name after the existing wrapper
  resolution (for example `mcp_call` naming `get_run`), not the dispatcher.
  Risk is resolved through `ToolRiskResolver` with that name.
- **Unknown risk**: no configured tier, catalog policy, or native tier. AUTO
  treats it as ask (fail-closed); FULL approves it as a tool operation.

`FULL` is intentionally broader than `AUTO`: it is the operator's explicit
"all operations by the agent" posture. The UI must make that conspicuous.

## 4. Data and contracts

### 4.1 Run and Kanban persistence

Add nullable columns:

- `runs.approval_mode` — the mode fixed when the run is created. `NULL` means
  `ASK` (legacy rows, API/MCP/live-created runs without a declaration).
- `kanban_items.approval_mode` — the mode chosen on a dashboard card. `NULL`
  means `ASK` for legacy/API cards. A dashboard-created card defaults to
  `AUTO`.

Migrations are additive. No existing row is rewritten. A migration integration
test must assert both columns are nullable and legacy rows read as ask.

### 4.2 Requests and responses

- `AriaChatRequest.approvalMode`
- `CreateRunRequest.approvalMode`
- `CreateKanbanItemRequest.approvalMode`
- `RunResponse.approvalMode` and the Kanban item response expose the recorded
  value for display and audit.

Rules:

- Absent field → `ASK` at the server. This preserves API/MCP/external clients.
  Dashboard clients always send an explicit value (default `AUTO`).
- Unknown/invalid value → HTTP 400; never silently coerced to ask.
- Explicit `ASK` is valid and equivalent to absence.
- When `dispatchedByRunId` is present, the child **inherits** the parent run's
  mode. A child request cannot override it with a different value; a conflicting
  explicit value is rejected 400. If the parent cannot be read, the child is
  `ASK` (fail-closed).
- The mode is immutable for the lifetime of a run. There is no endpoint to
  change an existing run's mode.

### 4.3 UI selection lifetime

- Aria chat keeps the selected mode in the conversation's UI state (persisted
  locally per conversation) until the operator changes it. Every new turn sends
  that mode. A new conversation starts at `AUTO`.
- Runs → Start Run defaults to `AUTO` on every new form.
- Kanban New Item defaults to `AUTO`; the card stores the mode and the drawer
  can change it until the card dispatches. Dispatch copies it to the run; redo
  uses the card's current mode for the new run.
- While a run is active, changing the selector affects the next run only. The
  active run keeps its recorded mode and the UI must state that.

## 5. Architecture

### 5.1 Shared enum

Move the existing `act-aria.live.ApprovalMode` to
`io.aria.conductor.common.model.ApprovalMode`. Update the live path to import
the shared enum. The live path's per-socket semantics, default, and timebox do
not change.

### 5.2 Run creation

- `RunService.createRun` records the effective mode on the run:
  - child (`dispatchedByRunId != null`) → parent's mode;
  - direct dashboard run → request mode;
  - absent → `ASK`.
- `AriaStreamService` persists the Aria request's mode on the turn's run.
- `KanbanTransitionService` copies the card's mode onto the dispatched run.
- Runtime binding and execution do not need the mode; the approval policy reads
  the run row.

### 5.3 Central policy decider

A new `RunApprovalAutoDecider` in `act-execution` listens for
`ApprovalRequestedEvent` at `AFTER_COMMIT`.

Flow:

```mermaid
flowchart TD
  A[ApprovalRequestedEvent] --> B[Load run.approval_mode]
  B -->|ASK or null| Z[Leave pending]
  B -->|AUTO or FULL| C{Human checkpoint?}
  C -->|yes| Z
  C -->|no| D[Resolve governed tool risk]
  D -->|AUTO + destructive/unknown| Z
  D -->|AUTO non-destructive or FULL| E[Settle through owning authority]
  E --> F[Policy reason + audit metadata]
```

Settlement authorities:

- ACP native permission asks → `PermissionCoordinator.decideAsPolicy(...,
  ALLOW_ONCE, reason)`.
- Legacy gated tool approvals → the existing `ApprovalGate` decision path,
  with the policy reason; no operator identity is recorded.
- The source/type split must guarantee exactly-once settlement: a non-PENDING
  ask, an already linked decision, or an already delivered reply is a no-op.
- Any exception is caught and logged; the ask stays pending (fail-closed).
  There is no retry loop that could double-execute a write.

Policy-settled asks must not create a "needs attention" notification or
increase the operator's pending-decision count. Existing settle events update
the request/card state.

### 5.4 Host-file gate exception for FULL

`PermissionCoordinator` currently auto-denies a HOST native ask under
`aria.host.files=READ_ONLY`. For a run whose mode is `FULL`:

- do not auto-deny on the host-file policy;
- create the normal ask;
- let `RunApprovalAutoDecider` settle it under FULL.

`ASK` and `AUTO` keep today's `READ_ONLY` auto-deny. `GATED` host-file asks
continue to surface; `AUTO` follows the normal non-destructive risk rule,
`FULL` approves them. The host-file bypass is scoped to that run and its
children; no other run's host-file policy changes.

### 5.5 Audit

Every policy-settled row records a stable reason:

`auto-approved by approvalMode=AUTO|FULL (policy=dashboard.approval-mode) tool=<governed name>`

- The reason distinguishes a policy decision from an operator decision.
- A metadata log records approval id, run id, governed tool, mode and outcome;
  it never records prompt or argument content.
- The run detail and approval list label these as automatically settled by the
  run's mode, not as an operator approval.
- `PROD-AUDIT` (`decidedBy`) remains a production gate and is not replaced by
  this marker.

## 6. UI

### 6.1 Control

One reusable compact `ApprovalModeControl` with `ASK / AUTO / FULL`:

- `ASK`: neutral.
- `AUTO`: noticeable but not alarming; default on every dashboard start.
- `FULL`: danger styling, always visible while selected, with a one-time
  confirmation per conversation that states: destructive tools,
  `OPERATOR_ONLY`/identity tools and host-file operations will be approved
  automatically; only clarification/question/review checkpoints will stop.

The confirmation is not repeated for every run in the same conversation. It
is required again in a new conversation or after changing back to FULL.

### 6.2 Entry points

| Surface | Behaviour |
|---|---|
| Aria chat | Compact control in the composer/scope area. Selection persists for the conversation until changed; every new run carries it. New conversation → AUTO. |
| Runs → Start Run | Permissions selector in the form; default AUTO; sent with the create request. |
| Kanban → New Item | Mode control in the item form; default AUTO; stored on the card; editable in the drawer until dispatch; dispatch copies to the run; redo uses the card's mode. |
| Aria dispatch worker | No separate control; child inherits the Aria parent's mode. |
| Run detail / card | Shows the recorded mode. Policy-settled approvals read "Auto-approved · AUTO/FULL"; operator decisions read as today. |
| Clarification/question/review | No change; no auto-answer. |

### 6.3 Copy and safety

- FULL copy must not imply it answers human questions.
- A run continues to show its recorded mode even if the selector changes.
- The UI must not hide a FULL posture behind a dismissed banner: the danger
  chip remains visible for the conversation while FULL is selected.

## 7. Failure handling

- Unknown/invalid request value → 400.
- Missing parent on a dispatch → child ASK.
- Mode settle failure, missing approval/run, duplicate delivery → no-op;
  leave the ask pending and log. Never claim auto-approval without a committed
  decision.
- Host-file READ_ONLY → FULL bypass only for the FULL run/children; all other
  runs keep auto-deny.
- Live glasses sockets use their own mode decider and are not touched by
  `RunApprovalAutoDecider`.

## 8. Testing and acceptance

### 8.1 Backend

- Migration: both columns nullable; legacy rows read as ASK; no data rewrite.
- Run creation: absent → ASK; explicit modes; invalid → 400; child inherits
  parent; conflicting child mode → 400; parent missing → ASK; Kanban card
  copied; redo uses card mode.
- Policy matrix:
  - ASK/null → no settlement.
  - AUTO: READ/WRITE_LOCAL/PUSH/OPERATOR_ONLY settle; DESTRUCTIVE and unknown
    ask.
  - FULL: all tool permission asks settle, including destructive,
    OPERATOR_ONLY/identity and host-file asks.
  - Clarification/question/REVIEW_REQUEST never settle.
  - ACP and legacy sources settle through the correct authority; exactly once;
    non-PENDING and failures leave the ask pending.
  - Reason marker present; metadata log has no payload.
- Host-file: FULL + READ_ONLY produces an ask settled by FULL; AUTO/ASK +
  READ_ONLY still auto-denies; other runs unaffected.
- Audit: policy rows distinguishable from operator rows; no pending
  notification for policy-settled asks.

### 8.2 Frontend

- Control renders and defaults to AUTO; conversation persistence; new
  conversation resets to AUTO.
- FULL confirmation once per conversation; danger chip persists.
- Aria request carries the selected mode; active run does not change retroactively.
- Runs Start Run and Kanban New Item send/default the mode; card drawer edits
  before dispatch; dispatch/redo use the recorded mode.
- Run detail/card labels the recorded mode and policy-settled approvals.

### 8.3 Live acceptance

1. Aria FULL + destructive tool: no card, tool executes, approval reason is the
   policy marker.
2. Aria AUTO + destructive tool: card remains; WRITE_LOCAL/PUSH auto-settles.
3. FULL + host-file READ_ONLY: operation is not auto-denied; FULL settles it.
4. Aria dispatches a worker: child inherits AUTO/FULL and behaves accordingly.
5. Clarification/question with FULL: still stops for the human.
6. Other run/API/glasses live run: unchanged, ASK unless declared.
7. No "needs decision" notification for policy-settled asks.

Tests must run against the exact implementation head; a live acceptance claim
is not made from unit tests alone.

## 9. Rollout and rollback

1. Add schema columns and shared enum.
2. Add request/response fields, run creation inheritance, Kanban card copy.
3. Add the policy decider and the FULL host-file branch; ship with ASK for
   clients that omit the field.
4. Add UI control and default AUTO on dashboard starts; FULL requires explicit
   confirmation.
5. Run the backend matrix, frontend tests, and live acceptance.

Rollback: the UI can send ASK (or omit the field) to restore current behaviour;
the additive columns remain harmless. There is no global setting to unwind and
no live-socket change to revert.

## 10. Acceptance criteria

- A dashboard operator can select ASK/AUTO/FULL per run from every dashboard
  start surface, with AUTO as the default and FULL visibly confirmed.
- Aria and its worker children enforce the recorded mode server-side.
- AUTO stops at destructive/unknown risk; FULL stops only at human checkpoints.
- FULL overrides the host-file READ_ONLY ask denial only for its own run/children.
- Policy decisions are attributable via the reason marker and do not appear as
  operator decisions or pending notifications.
- Existing API, MCP, legacy runs, and glasses live sockets keep their current
  ASK behaviour.
