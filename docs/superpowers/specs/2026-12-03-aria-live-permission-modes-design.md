# Live Permission Modes (Phase 5.1) — Design (2026-12-03)

Status: approved scope (2026-12-03) for a docs-first draft. No code and no deploy until the
operator confirms; the gate stack (18080) stays untouched.

## 1. Problem

Every live gated write and every native permission ask needs the operator, which is correct
but heavy on the glasses. The user wants a Qoder/Claude-Code-style switch — ask / auto /
full — with Aria supporting it first and the phone exposing it. Nothing in the current code
selects a per-conversation or per-socket policy: `PermissionChoice` is `ALLOW_ONCE`/`DENY`,
`WRITE_LOCAL` always asks, and only read-only tools settle by policy.

## 2. Contract

### 2.1 Declaration

- The phone may send `hello.approvalMode` with one of `"ask" | "auto" | "full"`.
  Absent, unknown or malformed → **ask** (ignore the value; never close for it).
- Aria validates the enum and stores it **per socket**. It is re-declared on every
  reconnect; it is **never inherited** from a previous socket, a conversation, the DB or the
  environment. Closing the socket discards it.
- Only an operator-authenticated socket (bearer/session/loopback, as today) may declare a
  non-ask mode; the mode itself is not a second credential.
- `ready` echoes the accepted mode (`"approvalMode":"ask|auto|full"`) so the phone can
  assert what the server runs.

### 2.2 Enforcement (server, at the gate)

| Mode | Live gated tools (`start_agent_run`, `run_skill`, `WRITE_LOCAL`) | Native permissions of owned runs (bash etc.) | OPERATOR_ONLY / identity / cross-run / host-file grants |
|---|---|---|---|
| `ask` | current behaviour: card, park, operator decides | current behaviour: card via REST polling | always ask/refuse as today |
| `auto` | **policy-settled**: an approval row is written APPROVED by policy, then the write executes | **policy-settled** `ALLOW_ONCE` for requests whose `runId` belongs to this socket's live run or dispatch registry | **never auto**: they keep today's ask/refusal |
| `full` | same as auto | same as auto | **never auto** (tool gates only) |

- "Owned run" = the socket's lazy live run or a child run registered by
  `LiveDispatchService` for that socket. Approvals for any other run are untouched.
- `full` is **not** broader than `auto` at the gate: it exists as a conspicuous posture for
  the phone/HUD and for future tool tiers; OPERATOR_ONLY and identity operations stay
  guarded in both.
- Fail-closed: if the mode is expired, unknown or enforcement fails, the request is treated
  as **ask** (card/park). A socket close discards the mode.
- The mode has a **timebox** (default 30 min, `aria.live.approval-mode-window-ms`); on
  expiry it reverts to `ask` without touching the socket.
- The bridge (Qwen) is not involved: enforcement is in Java, so a model cannot widen its own
  authority.

### 2.3 Audit (without `decidedBy`)

`PROD-AUDIT` (a decidedBy column) remains a production gate. For local dev, every
policy-settled decision must still be attributable:

- The approval row is APPROVED with a stable reason naming the policy and mode, e.g.
  `auto-approved by live approvalMode=auto (policy=live.approval-mode)` and the resolved
  tool name; it is **not** recorded as an operator decision.
- A metadata-only audit line records `approvalId`, `runId`, `toolName`, `mode`, `remote`
  (client address from the resolver, trusted-proxy aware) and the outcome — never a prompt
  or argument text.
- Policy-settled rows are distinguishable from operator decisions by the reason/policy
  marker; a dashboard query can separate them. `PROD-AUDIT` later adds the durable column.

### 2.4 Phone contract (5.1b)

- A persistent HUD chip shows the active mode: `ASK` (neutral), `AUTO` (noticeable),
  `FULL` (**conspicuous**: saturated/danger colour, always visible, not dismissible while
  active).
- A selector (Settings or a long-press affordance) sends `{"type":"ar"}`-style control? No
  new wire frame is needed if the phone re-declares via `hello` on reconnect; for a
  mid-session change the phone sends `{"type":"approvalMode","v":1,"mode":"ask|auto|full"}`
  (additive control, Java validates like `ar`), or — simpler for 5.1b — the phone applies
  the selector on the next reconnect. The spec prefers the control frame for immediacy and
  requires the same validation.
- Engine approvals keep arriving through the existing 5 s REST polling while a TOWER chip is
  active; in `auto`/`full` the ones for owned runs never surface (they are settled), and
  the rest still do.
- The phone shows the mode expiry (countdown or "expires at") and reverts the chip to ASK
  when the server reports expiry (via `ready` on reconnect, or an `approvalMode` echo after
  a change).

## 3. Explicit exclusions

- `OPERATOR_ONLY`, identity-mutating tools, `aria.host.files` grants and approvals for runs
  the socket does not own are **never** auto-approved in any mode.
- No persistence of the mode; no global setting; no silent default other than ask.
- `PROD-AUTH` (read endpoints) and `PROD-AUDIT` (decidedBy) stay production gates, not part
  of 5.1.

## 4. Testing

- Parsing/validation: each mode, absent, unknown, wrong type → ask; `ready` echo; per-socket
  isolation; reconnect without declaration → ask.
- Gate behaviour: ask parks; auto settles WRITE_LOCAL and executes once with a policy
  reason; auto does not touch another socket's run or OPERATOR_ONLY; full equals auto at the
  gate; a disabled/expired mode falls back to ask.
- Timebox: expiry mid-session reverts to ask; a decision arriving after expiry is refused by
  the normal conflict rules.
- Audit: reason/policy marker present; metadata line contains mode/remote/run/tool and no
  payload.
- Phone (5.1b): chip for each mode, full conspicuous; selector sends the mode; reconnect
  re-declares; engine polling unaffected.

## 5. Phase split and rollout

- **5.1a — server** (Java): hello parsing/storage, gate enforcement, native-permission
  auto for owned runs, timebox, audit reason/metadata, `ready` echo, properties. Deploy
  with `ask` as the effective default; no behaviour changes until a phone declares a mode.
- **5.1b — phone**: chip + selector + reconnect declaration; no Aria change.
- Rollout: 5.1a deploy and ask-mode regression (cards unchanged) → 5.1b phone build →
  device tests for auto/full → revisit `full` semantics only with data.
- The gate stack restart is a separate, announced window; 18080 stays untouched until then.

## 6. Open points for implementation

- The native-permission path needs a **policy decision** entry point that is not an
  operator principal (the coordinator's `decide` takes an `ActorPrincipal` today). Prefer a
  first-class `decidedAsPolicy(...)` that records the policy marker, rather than borrowing
  an operator identity.
- Whether a mid-session `approvalMode` control frame ships in 5.1a server-side (accept it)
  even if the phone sends it only in 5.1b.
- The exact HUD copy for FULL (danger wording) is a phone decision.
