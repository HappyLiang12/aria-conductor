# Live Agent Briefs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `list_agents` carries a short brief (description, skills, executionMode) so the
live model can choose a fitting agent; the reserved four are seeded, ordered first, and the
gate DB's test residue no longer crowds them.

**Architecture:** A bounded curated projection in `LiveToolExecutor.agentsView`, an
idempotent null-only description initializer, a one-line bridge instruction, and a one-off
retire of the gate DB's e2e agents. Java restart required.

**Spec:** `docs/superpowers/specs/2026-12-02-aria-live-agent-briefs-design.md`
**Tech:** Java 21/Spring, act-aria live; Node bridge.

## Global Constraints

- Live output stays under the 2 KB cap with the new briefs (curated entries + name-only
  overflow, total 8).
- Descriptions are clipped, never a skill template, never an agent's config or workspace.
- The initializer writes only when `description` is null; never overwrites operator edits.
- No live `create_agent`; no nudge; recovery default remains Aria `00000000-…-0001`.
- Gate DB curation uses the operator retire path (soft delete); no raw deletes; other DBs
  untouched.

---

### Task 1: Failing tests for the enriched projection

**Files:** `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/live/LiveToolExecutorTest.java`

- [ ] Tests: curated order (Aria, SDD BA, DEV, QA, then role-bearing, then rest); a 200-char
  description clips to 160; six skills clip to five names; `executionMode` present; retired
  excluded; entries beyond four are `{id,name}`; the serialized JSON is < 2048 chars with
  realistic strings.
- [ ] Run: `bash scripts/mvn-lane.sh inner act-aria -Dtest=LiveToolExecutorTest` → fail.

### Task 2: Implement the projection

**Files:** `.../live/LiveToolExecutor.java`

- [ ] `agentsView()`: order by the reserved ids, then `role != null`, then the rest; emit
  full entries for the first four (id, name, role, description clipped to 160, skills ≤5,
  executionMode, healthStatus) and `{id,name}` for up to four more; drop `agentType`.
- [ ] `agentView()` (get_agent): add `description` (clipped to 160); keep model/provider/
  skills ≤10.
- [ ] Run the Task 1 tests → pass.

### Task 3: Seed briefs (null-only)

**Files:** new `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/init/AgentBriefInitializer.java` (+ test)

- [ ] On startup, for the four reserved ids, if `description` is null, set the spec §3.2
  text; skip any non-null description; log a count only.
- [ ] Test: null → filled once; second run no-op; a pre-set description is untouched;
  unknown ids ignored.

### Task 3b: Default and invalid agent id on the live write

**Files:** `.../live/LiveToolExecutor.java`, tests

- [ ] Tests: `start_agent_run` with no/blank `agentId` → `PendingApproval` whose arguments
  already carry `00000000-0000-0000-0000-000000000001`; an invalid UUID → `Failure` whose
  message names the default id; a valid id is unchanged; `run_skill` unchanged.
- [ ] Implement: resolve/default inside the **gated** validation so the approval row stores
  the resolved arguments; keep `executeApproved` validating the resolved id. The MCP/REST
  write paths keep requiring an explicit id.
- [ ] Run the executor tests.

### Task 4: Bridge instruction

**Files:** `packages/qwen-live-bridge/src/session.ts`, `test/session.test.ts`

- [ ] Add the instruction line from spec §4; assert it verbatim; assert `create_agent` is not
  among the declarations.
- [ ] `pnpm build`; record the dist hash.

### Task 5: Gate DB curation (window step, 18080 only)

- [ ] List agents with `e2e-*` / `Wf*` names on 18080; retire each through the operator path
  (`retire_agent`/REST); verify `list_agents` shows only real agents.
- [ ] Do not touch 8080 or any other database.

### Task 6: Window deploy and acceptance (includes 3b)

- [ ] Build: `mvn -pl act-aria install -DskipTests`, then
  `mvn -f agent-control-tower/act-app/pom.xml clean package -DskipTests`; verify the boot jar
  embeds the changed class.
- [ ] Restart 18080 in the agreed window (new jar + new dist); record build ids and duration.
- [ ] Acceptance: a live turn asks for a fitting agent; `list_agents` shows briefs; the model
  chooses one, approval → dispatch, and it says which agent and why.

## Self-review

Spec §3 contract → Tasks 1–2; §3.2 seed → Task 3; §3.3 curation → Task 5; §4 instruction →
Task 4; §6 testing → Tasks 1, 3, 4, 6; §7 window → Task 6. No live `create_agent`, no nudge,
no recovery-default change.
