# Live Approval-Announcement Recovery — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** When the live model announces the approval and then ends its response without a
tool call, the bridge creates the approval-only `start_agent_run` ask itself, so the card
always follows the announcement.

**Architecture:** Per-response tracking in the bridge session (output text, tool-call seen),
a one-per-utterance synthetic `tool_call` emitted through the existing action channel, and a
`recovery:`-prefixed `tool_result` interception that becomes an idle TOWER. Java unchanged.

**Spec:** `docs/superpowers/specs/2026-12-02-live-approval-announcement-recovery-design.md`
**Tech:** Node 20 bridge, vitest; dist-only deployment.

## Global Constraints

- Full-phrase trigger `呢一步要你批准`; no extra intent heuristic.
- One-shot per user utterance; reset on a new typed text or a new final input transcript.
- No tool call in the triggering response; any tool call suppresses the recovery.
- Approval-only: the synthetic call goes through the normal gated path; no auto-run.
- Arguments always carry `via:"live-recovery"`; default agent
  `00000000-0000-0000-0000-000000000001`.
- A `recovery:` `tool_result` (approved, denied, unavailable) is injected as an idle TOWER,
  never as a `function_call_output`, and is not counted as a dropped result.
- No Java change; no wire change to the phone.

---

### Task 1: Failing tests for the trigger

**Files:** `packages/qwen-live-bridge/test/session.test.ts`

- [ ] Write tests with the fake provider:
  - text `sendText('叫 agent 查天氣')`; provider emits `response.created`, an
    `output_transcript` delta whose text is 「呢一步要你批准。」, `response.done` → exactly one
    `tool_call` action with `id` starting `recovery:`, `name:"start_agent_run"`,
    `arguments.agentId` default, `arguments.prompt` the text, `arguments.via:"live-recovery"`.
  - same but the response also emits `function_call_arguments.done` (a tool call) → no
    recovery.
  - an announcement-free response → none.
  - one-shot: two completing responses in the same utterance → one recovery; a new
    `sendText` resets it.
  - audio turn: a final `input_transcript` sets the prompt; recovery uses it.
- [ ] Run to fail: `npx vitest run test/session.test.ts`.

### Task 2: Implement the trigger and the synthetic call

**Files:** `packages/qwen-live-bridge/src/session.ts`

- [ ] Track per response: `responseOutputText` (reset at `response.created`, replaced by each
  `output_transcript` text), `toolCallSeenThisResponse` (set in the `tool_call` translation
  branch), and per utterance `recoveryUsed`, `lastUserUtterance` (typed text; final input
  transcript).
- [ ] At `response.done`, if all four conditions hold, emit
  `{kind:'tool_call', id:'recovery:'+randomUUID(), name:'start_agent_run', arguments:{agentId, prompt, via:'live-recovery'}}`
  via `options.onAction`, set `recoveryUsed = true`.
- [ ] Run: `npx vitest run` — Task 1 tests pass.

### Task 3: Intercept the recovery tool result

**Files:** `packages/qwen-live-bridge/src/session.ts`, tests

- [ ] `toolResult(id, ok, output)`: when `id` starts with `recovery:` → `tower(output, 'idle')`
  and return (no dropped-result counter, no outstanding-call bookkeeping).
- [ ] Tests: an approved result (`[tower] {"runId":…}`) injects a message item + one
  `response.create`; a denied result (`[tower] denied by operator`) does the same; a normal
  unknown id still counts as dropped.
- [ ] Run: `npx vitest run`.

### Task 4: Build and report

- [ ] `pnpm build`; record `dist/session.js` sha256 prefix, the dist tree hash, and the source
  commit. New connections only; **no backend restart**.
- [ ] Retest the failing prompt: the announcement is followed by a card within ~1 s; approve
  → child dispatch; deny → idle tower, no run.
- [ ] Commit: `feat(live): recover an announced-but-missing approval ask`.

## Self-review

Spec §2.1 trigger maps to Task 1/2; §2.2 Java-unchanged mechanism to Task 2/3; the explicit
trade-offs (`run_skill`→`start_agent_run`, `via` marker, deny/expiry→tower) are constraints;
no Java change, no auto-run, no heuristic.
