# Live Approval-Announcement Recovery (bridge-only) — Design (2026-12-02)

Status: approved outline (2026-12-02) for a narrow, deterministic recovery; docs first, then
the bridge change and its tests. Nothing deploys before the tests pass.

## 1. Problem

The live model is instructed to say 「呢一步要你批准」 and then call `start_agent_run`
(approval-gated). In the field it sometimes says the line and ends the response with no tool
call (observed 2026-12-02 23:33 HKT on dist `f569187d`). Because the response **completed**
normally, the stall watchdog correctly does not fire; the phone holds for a card that never
comes until its 20 s local watchdog. The user hears an announcement with no ask behind it.

## 2. Decision

The bridge performs a **strict, one-shot recovery** at the end of such a response: it emits a
synthetic `start_agent_run` tool call through the existing bridge→Java tool-call path. Java
creates the normal approval row and the phone's card; nothing runs until the operator
decides. **Java is unchanged; the change is dist-only.** There is no automatic run and no new
API.

### 2.1 Trigger (all conditions, checked at `response.done`)

1. That response's output transcript contains the **exact instructed phrase** `呢一步要你批准`.
2. That response produced **no tool call** (any tool call — including `highlight_target` —
   suppresses the recovery; the model is acting).
3. The recovery has not fired yet for this user utterance (one-shot per utterance).
4. `lastUserUtterance` is non-empty (a typed text turn, or the last **final** input
   transcript for an audio turn).

No extra intent heuristic in this version (explicit decision): the phrase itself is the
model's statement that it needs approval, and the non-empty utterance supplies the prompt.
Revisit only if false positives appear.

### 2.2 Mechanism

- The bridge emits, through its existing `onAction`:
  `{"type":"tool_call","id":"recovery:<uuid>","name":"start_agent_run",
    "arguments":{"agentId":"00000000-0000-0000-0000-000000000001",
                 "prompt":"<lastUserUtterance>","via":"live-recovery"}}`.
- The default agent is the reserved Aria agent (`00000000-0000-0000-0000-000000000001`), the
  same id the instruction names.
- Java treats it as any model tool call: `run_event started`, `tool_status running` →
  `approval` → `approval_required` (card), park. `gated` validates `agentId` and `prompt`;
  the extra `via` key stays in the stored arguments as the **audit marker** and does not
  affect execution.
- On approve, Java executes the write and returns the usual `tool_result` for that call id.
  The bridge recognises the `recovery:` prefix and **injects the output as an idle TOWER**
  instead of a `function_call_output` (the provider never issued that call id, so a
  function output would be unknown/corrupting). The model then speaks the start line; the
  Phase 4 dispatch frames and the outcome tower follow as usual.
- Deny/expiry/release answers arrive as `tool_result ok:false` with the same id; the bridge
  injects that text as an idle TOWER (**no run is started**).

### 2.3 Explicit trade-offs

- A `run_skill` intent is mapped to `start_agent_run` in this recovery. The recovered ask is
  always a worker/agent run; there is no skill selection without a model call. Accepted for
  determinism.
- The approval row's arguments carry `via:"live-recovery"`, so the dashboard can distinguish
  a recovered ask from a model-issued one.
- The recovery is approval-only. It never auto-runs, never auto-approves and cannot bypass the
  operator gate.
- One-shot per utterance: a second announcement in the same utterance (without a tool call)
  does not create a second ask; a new typed text or a new final input transcript resets it.

## 3. Non-goals

- No Java change, no new endpoint, no new event type on the wire to the phone.
- No intent detection beyond the phrase and the non-empty utterance.
- No change to the normal announcement→tool-call flow.
- No change to the stall watchdog (a response that never completes still gets
  `turn_timeout`).

## 4. Testing

Bridge unit tests (fake provider): text turn announcing with no tool call → exactly one
synthetic call with the default agent, the utterance and `via`; a response that also calls a
tool → none; no announcement → none; one-shot per utterance and reset on a new text; an audio
turn uses the final input transcript as the prompt; a `recovery:` `tool_result` (approve and
deny) becomes an idle TOWER and is not counted as a dropped result. Live retest: the same
prompt that failed produces a card after the spoken line.
