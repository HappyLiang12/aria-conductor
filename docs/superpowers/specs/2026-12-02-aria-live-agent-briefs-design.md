# Live Agent Briefs — Design (2026-12-02)

Status: approved outline (2026-12-02) for docs first; implementation needs a Java restart and
runs in the window after the phone's polling/single-voice verification. No deploy now.

## 1. Problem

The live model is told to dispatch live-web/out-of-tool questions with `start_agent_run`, and
the recovery path can always use Aria. But the model cannot choose a *fitting* agent:

- Live `list_agents` returns only `id, name, role, agentType, healthStatus` (10 entries,
  `MAX_AGENTS`), with **no description and no skills**.
- `Agent.description` exists but is null on the four real agents (Aria, SDD BA/DEV/QA);
  only test fixtures carry descriptions.
- The gate DB holds **34 agents**, 30 of them e2e/test residue (`e2e-*`, `Wf*`), so the
  capped list is mostly noise even though the real four currently happen to be in the first
  ten.

`get_agent` already returns model/provider/skills for one id, but nothing guides *first*
selection.

## 2. Decisions (operator, 2026-12-02)

1. Enrich the live `list_agents` brief: description (≤160 chars), up to 5 skill names,
   executionMode.
2. Seed real briefs for Aria / SDD BA / SDD DEV / SDD QA.
3. Curate the list: real role agents first; clean the gate DB's e2e leftovers **by retiring**
   them (soft delete through the operator API) — never delete data on other DBs without
   asking.
4. One instruction line: pick by role/description/skills; after approval say which agent and
   why.
5. `create_agent` stays out of the live tier. The model says there is no suitable agent and
   points to the dashboard; a later phase (5.1/6) may expose it approval-gated, never
   auto-created.
6. Nudge (ii) is skipped; the announcement recovery (i) and the stall watchdog stay.
7. The recovery's default agent stays **Aria `00000000-0000-0000-0000-000000000001`**.

## 3. Contract — `list_agents` (live tier)

### 3.1 Shape

```
{"agents":[
  {"id":"…","name":"Aria","role":null,"description":"…≤160…",
   "skills":["a","b"],"executionMode":"HOST","healthStatus":"HEALTHY"},
  {"id":"…","name":"some-agent"}     // name-only overflow entry
]}
```

- **Curated entries** (the reserved four, then other role-bearing agents) carry the full
  brief: `description` clipped to 160 chars, `skills` up to 5 names (names only, never the
  skill template), `executionMode`, `healthStatus`.
- **Overflow entries** are `{id,name}` only, so a long tail stays visible without breaking
  the payload budget.
- Total cap: **8** entries (4 curated-sized + up to 4 name-only), ordered
  Aria → SDD BA → SDD DEV → SDD QA → other role-bearing → the rest; retired agents are
  excluded by the service.
- `agentType` is dropped from the list (constant `ADK` today); `get_agent` keeps the full
  detail (model, provider, skills ≤10) and gains the description.
- Payload stays under the existing 2 KB live-output cap: four full entries ≈ 1.3 KB plus
  four names ≈ 0.3 KB. If a deployment's descriptions are longer, the projection clips
  earlier rather than letting the global bound turn the whole value into a preview marker.

### 3.2 Seeded briefs (Traditional Chinese, matching the spoken language)

| Agent | description |
|---|---|
| Aria `00000000-…-0001` | 控制塔主助手：一般問答、即時資料查詢、跨工具協調；冇更合適嘅 agent 時嘅安全預設。 |
| SDD BA `ba000000-…-0001` | 業務分析：需求釐清、資料蒐集、規格整理。 |
| SDD DEV `de000000-…-0002` | 開發：實作、修復、程式碼變更。 |
| SDD QA `aa000000-…-0003` | 測試與驗證：重現、回歸、驗收。 |

- Filled by an idempotent initializer that writes **only when `description` is null**, so an
  operator's edit is never overwritten and fresh installs get the brief after the seed
  migrations run.

### 3.3 Curation of the gate DB

- Retire (soft delete) the `e2e-*` / `Wf*` agents on the gate DB through the operator API
  (`retire_agent`); they disappear from `list_agents`. No row is deleted; no other database
  is touched.
- Ordering makes the list robust even before the cleanup lands.

## 3.4 Default and invalid identifier on the live write (same window)

The field run on 2026-12-03 (20:21 HKT) showed a second failure class: the model called
`start_agent_run` with a missing or invalid `agentId`, the gate rejected the arguments, no
approval was created, and the model still claimed a dispatch. The live tier therefore gets a
narrow, deterministic rule (the MCP/REST write paths are unchanged):

- **Missing agent id** (absent, null or blank) → the live `start_agent_run` defaults to the
  reserved Aria agent `00000000-0000-0000-0000-000000000001`. The **approval row carries the
  resolved id**, so the card always shows which agent will run; the operator still decides.
- **Present but not a UUID** → a `Failure` whose message names the problem and the default
  (`agentId must be a UUID; omit it to use the default agent 00000000-…-0001`), so the model
  can retry inside the same response instead of pretending.
- `run_skill` is unaffected (it has no agent id); the recovery default stays Aria.

## 4. Instruction (b)

Add one line to the bridge `INSTRUCTIONS` (dist-only), after the dispatch line:

> 揀 agent 要用 list_agents 睇 role、description 同 skills，揀最適合嘅一個；批准之後用一句講你揀咗邊個同原因。

And the no-fit case (c): keep the existing "唔好拒絕" line, plus the model should say no
suitable agent exists and point to the dashboard rather than inventing one. `create_agent` is
not declared.

## 5. Non-goals

- No live `create_agent` (later phase, approval-gated, never auto).
- No nudge retry (revisit only with data).
- No change to the recovery default agent, the stall watchdog, or the approval card contract.

## 6. Testing

- Live projection: curated order; description clipped to 160; skills ≤5, names only;
  executionMode present; retired excluded; overflow entries name-only; serialized value
  under 2 KB.
- Initializer: fills null descriptions once; never overwrites a non-null description;
  idempotent across restarts.
- Bridge: the instruction line is present; `create_agent` is not in the declarations.
- Live acceptance: a live turn asks which agent fits; `list_agents` shows briefs; the model
  chooses one and, after approval, says which and why.

## 7. Deploy

Java restart (projection + initializer) plus the bridge dist (instruction), in one window
after the phone's polling/single-voice verification. The gate DB curation runs once against
18080 only.
