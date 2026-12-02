# Aria Live — Production Gates (named, not current work)

Status: **recorded 2026-12-02; explicitly NOT in the current local-dev window.** The
operator decided the local gate stack keeps today's simple posture. These are the named
prerequisites that must pass before this stack is exposed beyond the operator's local
network or used for production.

## PROD-AUTH — operator authority on the read API

**Finding (measured 2026-12-02, gate stack 18080).** `GET /api/v1/runs`,
`/api/v1/approvals`, `/api/v1/runs/{id}`, `/tool-calls`, `/trajectory`, `/progress` return
**200 with no Authorization header from a non-loopback source** (a podman container calling
`host.containers.internal:18080`). The write routes (decide) are operator-gated; the read
routes have no resolver and no security filter chain. Same-host requests to the LAN IP are
loopback-sourced and therefore not evidence either way.

**Why it matters.** Run prompts, tool call names, trajectories and pending approvals are
readable by any LAN client. The phone's approvals card currently reads the pending list over
REST, which is only possible because reads are open.

**Gate (acceptance).**
- Every `/api/v1/**` read requires operator authority (operator bearer, operator session
  cookie, or loopback), the same resolver as mutations; `/actuator/health` and static
  assets stay open.
- Remote no-auth → 401; remote with bearer → 200; local dashboard (session) → 200;
  local tools (loopback) → 200.
- The phone's approvals polling sends its bearer; the live WS upgrade stays gated.
- Test evidence comes from a **non-loopback** source (container or phone), never from the
  Mac hitting its own LAN IP.

**Local-dev decision (2026-12-02).** Not implemented now; keep the local stack simple. This
gate must pass before any non-local exposure.

## PROD-AUDIT — decided-by on every approval

**Finding (2026-12-02).** `ApprovalController.decideApproval` resolves the operator, but the
legacy gate path calls `approvalGate.decideApproval(id, approved, reason)` without recording
the principal; the approval row and its API response carry no `decidedBy`. The native
permission path passes the operator to the coordinator, so attribution is inconsistent
between the two kinds. The user's own decisions on 2026-12-02 (approvals `3637e6d0`,
`4f80ff42`) were authorised — no unknown client — but the server cannot prove who decided.

**Gate (acceptance).**
- Every approval decision writes the deciding principal (kind: operator/worker/policy),
  remote address and user agent, on gate and native paths alike, and an audit row.
- Policy/auto settlements are distinguishable from operator decisions and carry the policy
  constant.
- A test decides an approval and reads the actor back from the row/audit.

**Local-dev decision (2026-12-02).** Not implemented now; recorded as a production
prerequisite, not current work.

## PROD-MODES — permission modes (ask / auto / full)

Scoped 2026-12-02 for **Phase 5.1** (not implemented): a mode declared by the phone
(`hello.approvalMode: ask|auto|full`, default `ask`), enforced server-side at the approval
gate and the native permission coordinator, time-boxed, audited, with a HUD chip. `auto`
covers `WRITE_LOCAL` and native permissions; `full` covers tool gates but never
OPERATOR_ONLY/identity operations or host-file grants; expiry falls back to `ask` (fail
closed). Today there is no per-conversation mode and no config that auto-approves
`WRITE_LOCAL`; only read-only tools settle by policy.

## Incident capture (no Aria-side change)

The glasses session shipped `android/docs/tools/debug-bundle.sh` (aria-glass commit
`dfb5ce7`): logcat, screenshots, phone/camera state, runs/approvals lists, per-run
tool-calls/trajectory/progress and the backend log tail, with `Bearer`/`Authorization`
redacted (their test found no tokens). Peer-observed; this repository adds no part to it.
Aria's side is the log file itself (`~/.aria-conductor/prod-backend-18080-p3.log` on the
gate stack; per-run core logs under
`agent-control-tower/act-app/data/workspaces/runs/runs/<runId>/logs/`).
