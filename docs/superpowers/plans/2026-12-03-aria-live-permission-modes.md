# Live Permission Modes — Implementation Plan (Phase 5.1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A phone-declared `approvalMode` (ask|auto|full) that Aria validates, enforces
server-side at the approval gate for the socket's own runs, timeboxes and audits — with ask
as the only default.

**Architecture:** A per-socket mode on `LiveSession`, enforced in the live tool handler and
the native-permission coordinator; policy-settled approvals carry a stable reason/marker and
a metadata audit line. The bridge and the phone's wire events are unchanged in 5.1a.

**Spec:** `docs/superpowers/specs/2026-12-03-aria-live-permission-modes-design.md`
**Tech:** Java 21/Spring (act-aria, act-execution), Node bridge unchanged.

## Global Constraints

- Default ask; absent/unknown/malformed → ask; never close for it.
- Per socket only; reconnect re-declares; socket close discards; timebox 30 min
  (`aria.live.approval-mode-window-ms`), expiry reverts to ask.
- Auto/full settle only `WRITE_LOCAL` and native permissions of runs the socket owns (live
  run + `LiveDispatchService`); never OPERATOR_ONLY, identity, host-file grants or other
  runs' approvals.
- Every policy settlement is distinguishable from an operator decision and audited with
  mode + policy + remote; no payloads in logs.
- No persistence; no global setting; the bridge cannot widen authority.

---

### Task 1: hello parsing, per-socket state, ready echo (5.1a)

**Files:** `.../live/LiveSession.java`, `.../live/LiveWebSocketHandler.java`,
`.../live/LiveProperties.java` (or a small `ApprovalModeProperties`), tests.

- [ ] Tests: hello with each mode stored; absent/unknown/wrong-type → ask; a second socket
  does not inherit; `ready` echoes the accepted mode; a malformed value is ignored (no
  close).
- [ ] Implement `ApprovalMode` enum + `LiveSession.approvalMode` (default ASK), parse in
  `acceptHello`, echo in `ready`, reset on close. (Optional control frame
  `{"type":"approvalMode","v":1,"mode":…}` accepted with the same validation.)

### Task 2: gate enforcement for live gated tools

**Files:** `.../live/LiveToolCallHandler.java` / `LiveEventRouter.java` /
`LiveApprovalService.java`, tests.

- [ ] Tests: `ask` parks (today); `auto` writes a policy-settled APPROVED row (stable reason
  with mode/policy), executes the write once, emits no `approval_required` card, and the
  phone sees `tool_status done` + the normal `run_event`; `full` behaves the same; an
  OPERATOR_ONLY/foreign request is untouched; a request after expiry asks.
- [ ] Implement the mode check before parking; on auto/full call the executor's approved
  path with a policy marker/audit; never use an operator principal.

### Task 3: native-permission auto for owned runs

**Files:** `.../execution/approval/PermissionCoordinator.java` (policy entry point),
live listener that maps a request's `runId` to the owning socket, tests.

- [ ] Tests: a bash ask on the socket's live/child run in auto → settled `ALLOW_ONCE` with a
  policy reason, no card; a foreign run's ask stays pending; OPERATOR_ONLY/native identity
  requests never auto; expiry → pending.
- [ ] Implement `decidedAsPolicy(id, choice, PolicyDecision)` (no operator identity) and a
  lookup from the live registry; only when the mode is active for the owning socket.

### Task 4: timebox and fail-closed

**Files:** `LiveSession.java`/handler, tests.

- [ ] Tests: mode active for 30 min then reverts to ask; a decision after expiry follows the
  normal conflict rules; closing the socket discards; an enforcement error falls back to
  ask (no auto).
- [ ] Implement an expiry timestamp on the session and a clock; no scheduled task needed
  (checked at use).

### Task 5: audit without decidedBy

**Files:** `LiveApprovalService`, audit logging, tests.

- [ ] Tests: policy rows carry the stable reason/policy marker (not an operator); the
  metadata audit line has approvalId/runId/toolName/mode/remote and no arguments; operator
  rows are unchanged.
- [ ] Implement; keep `PROD-AUDIT` (decidedBy) as a production gate.

### Task 6: deploy 5.1a

- [ ] Build/restart window (announced; 18080 untouched before it). Verify ask-mode
  regression (card + dispatch unchanged), auto scenario on a test socket, expiry, foreign
  run untouched, and the audit lines.

### Task 7: 5.1b phone

- [ ] Phone: HUD chip (ASK/AUTO/FULL, full conspicuous, expiry display), selector sends the
  mode (control frame and/or next-reconnect hello), engine polling unchanged. Phone tests
  for the chip/selector; device acceptance on the glasses. No Aria change in 5.1b.

## Self-review

Spec §2.1 → Task 1; §2.2 → Tasks 2–4; §2.3 → Task 5; §2.4 → Task 7; §4 → tests in 1–5/7;
§5 rollout → Tasks 6–7 before 5.1b device work.
