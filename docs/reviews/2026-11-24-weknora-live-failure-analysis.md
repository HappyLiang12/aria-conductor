# WeKnora Phase 1 live failure analysis

Date: 2026-11-25 (local, UTC+08:00)  
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`  
HEAD observed: `6870d90fc0311362aaab758a0b551ff497521ac1`  
Evidence root: `/tmp/aria-weknora-live/`  
Scope: read-only diagnosis of the initial native `ask` miss, the search-query miss, and normal Aria run `dda5e14f-9a4c-49c8-8534-54014490022a`.

## Decision

**The observed failures are real, but they do not all have the same root cause.**

| Failure | Primary classification | Secondary contribution | Conclusion |
|---|---|---|---|
| Initial native `ask` omitted `mvn clean test -Dspring.profiles.active=h2` | **Retrieval / query construction** | **Prompt / model grounding** | The H2 document was absent from the exact persisted RAG user message. Qwen returned the exact command when given the H2 chunk, so this is not model inability. |
| Natural-language `search_knowledge` missed H2 | **Retrieval / query construction** | Product candidate-window hardening | Splitting the compound question did **not** retrieve H2. A focused command-keyword query did. |
| Normal Aria returned the hosted-CI command instead of the local full-unit command | **Retrieval / query construction + product wiring** | Model source selection | H2 was absent from the initial manifest and from every retained model-visible tool result. It was not present and ignored. |
| Normal Aria returned `prompt` instead of `promptSeed` | **Environment / setup + product wiring** | **Prompt / model** | Memory qmd was disabled, so the verified `promptSeed` fact was unavailable. The model then conflated the `run_agent` MCP schema field with the REST create-run field. |

No fix was implemented. No code/config was edited, no service was restarted/stopped, no importer was duplicated, and no commit/push was made. Live probes were operator-only and non-destructive. The native session/message capture used a PostgreSQL `BEGIN READ ONLY` transaction.

## 1. Runtime and evidence boundaries

Read-only checks during this investigation returned:

```text
Importer PID 89683: alive (node)
Aria PID 93779: alive (java)
WeKnora /health: {"status":"ok"}
Aria /actuator/health: {"status":"UP"}
```

The corpus was still changing. Therefore the original acceptance rank and the current rank are both retained:

- Original exact-command search: H2 command chunk at rank 1, score `0.7007579454905514` (`raw/052-search-h2.response-body.json`).
- Current exact-command search: the same H2 chunk at rank 2 with the same score; newly imported `ci-java-tests-h2-profile-2.md` is rank 1 at `0.7058182965080063` (`raw/fa-search-focused.response-body.json`).

The full 570-source reconciliation remains **NOT VERIFIED** and belongs to the dataload owner.

### Evidence labels used below

- **OBSERVED**: directly present in a retained response, database row, process setting, or source file.
- **INFERRED**: source-supported behavior whose exact live bytes were not retained.
- **NOT VERIFIED**: not measured, not retained, or deliberately not exercised.

Raw evidence under `/tmp/aria-weknora-live/` is retained local evidence, not a committed artifact. Source references below name the observed working-tree files and line ranges. Upstream WeKnora source is pinned to image revision `f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7`.

## 2. Initial native `ask` failure

### 2.1 Agent, model, KB, and retrieval configuration

**OBSERVED** from `raw/fa-weknora-agent.response-body.json`:

| Setting | Value |
|---|---|
| Agent | `02836ea3-4dcf-4a07-b9b6-9927edd87e4d` |
| Mode | `quick-answer` |
| Model row | `8e001e61-8050-49eb-b496-8dde581f0abf` |
| KB selection | `selected` |
| KB | `cff50f92-a11e-4c6d-80ae-b72e9db94a95` only |
| Temperature | `0` |
| System prompt / context template | empty strings, so defaults are inherited |
| Tools | none |
| Web search | disabled |
| Multi-turn / retained retrieval history | disabled |
| Embedding top-k | `10` |
| Vector / keyword thresholds | `0.5` / `0.3` |
| Rerank top-k / threshold | `5` / `0` |
| Rerank model | empty |
| Query expansion / rewrite | disabled |

`raw/011-create-chat-model.response-body.json` identifies the local no-auth OpenAI-compatible Qwen model `qwen3.8-flash-next-iq3_xxs`, context `262144`, max output `8192`.

Upstream source confirms the execution path:

- `internal/mcpserver/tools_ask.go:320-342`: quick-answer agents call `KnowledgeQA`, not `AgentQA`; MCP requests force `WebSearchEnabled:false`.
- `internal/application/service/session_knowledge_qa.go:219-233`: RAG stages are query understanding, parallel chunk search, rerank, merge, top-k filter, chat-message rendering, and chat completion.
- `internal/application/service/session_qa_helpers.go:231-238,262-281,315-317`: empty prompt/template fields inherit defaults; agent retrieval overrides apply; multi-turn disabled forces `MaxRounds=0`.
- `internal/application/service/session_knowledge_qa.go:862-871`: an unavailable/empty rerank model degrades to search without rerank; the final top-k filter still applies.

### 2.2 Initial references and exact model-visible context

**OBSERVED** initial response: `raw/058-mcp-ask-verified.response-body.json`, session `cef67265-e3a2-4a92-9e21-ed6d600842d7`.

The four structured references represented only three documents:

| Reference | Knowledge ID | Type | Meaning |
|---|---|---|---|
| `b2691f8e-8b22-4174-8624-c8df78261da7` | `6b8db046-5df0-4e72-a9b0-71519a6d4465` | summary | Maven build that skips tests |
| `260c309a-5f2d-4dfc-ba7c-35187bd4fa34` | `3abbb8b8-8a87-4168-a0cb-91e25cf0d470` | summary | `mvn clean package -DskipTests` |
| `a1734a75-55f1-42d0-ad37-efef3ba1d9aa` | `eeb08cce-c71d-4a7e-ac10-a3969d1b948e` | summary | Generic build/profile configuration |
| `e9c99973-b445-43e5-ad51-89ae09569bf3` | `6b8db046-5df0-4e72-a9b0-71519a6d4465` | text | `mvn install ... -Dmaven.test.skip=true` |

**No reference was `h2-database-file-path.md`.**

Authenticated operator REST reads returned `session not found` because the session owner is the synthetic MCP endpoint principal (`raw/fa-native-session.response-body.json`, `raw/fa-native-messages-load.response-body.json`). Upstream `internal/mcpserver/tools_ask.go:188-191` confirms owner-scoped lookup.

The session was then captured read-only with:

```sql
BEGIN READ ONLY;
SELECT json_build_object(
  'read_only', true,
  'session', (SELECT row_to_json(t) FROM target t),
  'messages', COALESCE((SELECT json_agg(row_to_json(m)) FROM turns m), '[]'::json)
);
COMMIT;
```

The table names above are placeholders for the actual session/message tables used by the capture. The retained result is `raw/fa-native-session-db.json`; no database write occurred.

**OBSERVED** initial user `rendered_content`:

- Length: `3542` characters.
- Contained three generated summaries and one source-text chunk describing the skip-tests install command.
- Contained neither `h2-database-file-path.md` nor `mvn clean test -Dspring.profiles.active=h2`.

This is the exact RAG-augmented user message persisted by WeKnora, not an inference from citations. Its structure matches pinned `config/prompt_templates/context_template.yaml:3-29` (`default_context`).

The exact live system prompt was not retained byte-for-byte. Pinned `config/prompt_templates/system_prompt.yaml:3-27` (`default_kb`) is the **INFERRED** effective default because the agent's `system_prompt` is empty and upstream inherits defaults. That default says to answer from supplied materials and warns: “Do not claim that the absence of a retrieval result proves something does not exist.”

### 2.3 H2 was retrievable, and Qwen could use it

**OBSERVED** original exact search (`raw/052-search-h2.response-body.json`):

| Field | Value |
|---|---|
| Rank | 1 |
| Title | `h2-database-file-path.md` |
| Knowledge ID | `802344ed-e03c-4781-b61d-a7fe7aba7874` |
| Chunk ID | `11188de8-4e8a-405c-8819-5f14298f2a49` |
| Type | `text` |
| Score | `0.7007579454905514` |
| Relevant content | `mvn clean test -Dspring.profiles.active=h2` |

A direct local Qwen probe used that exact chunk, temperature `0`, max tokens `512`, and a strict answer-only-from-context instruction. **OBSERVED** (`raw/fa-qwen-h2-chunk-probe-verdict.json`):

```json
{
  "http_status": 200,
  "answer_contains_expected_command": true,
  "answer": "`mvn clean test -Dspring.profiles.active=h2`",
  "finish_reason": "stop"
}
```

This excludes “the model cannot read or return the command when supplied the chunk.” It does not prove perfect grounding under every prompt.

### 2.4 Same-session follow-up and citation detail

**OBSERVED** follow-up `rendered_content` was `3537` characters and did contain the H2 title and exact command. The assistant returned the correct H2 path, `agent-control-tower/act-app/data/act_db.mv.db`.

Secondary citation issue: the inline citation names chunk `11188de8-...`, while the structured reference names parent chunk `2d87fe1a-...` and lists `11188de8-...` in `sub_chunk_id`. This is a provenance/citation-mapping inconsistency, not the cause of the initial miss.

### 2.5 Ask classification

- **Primary: retrieval / query construction.** The exact persisted context proves H2 never reached the model. Re-running the original question against the current corpus still returned no H2 in the top 10 (`raw/fa-search-initial-ask-question-summary.json`).
- **Secondary: prompt / model grounding.** The answer generalized from skip-test build documents to a corpus-wide negative. The inferred default prompt explicitly warns against that move, but the model still made it.
- **Not environment/setup.** The verified KB, model, auth, and endpoint were working; a same-session focused follow-up retrieved H2.
- **Not model inability.** The direct exact-chunk probe passed.

## 3. Search failure and decomposition experiment

All rows used the real verified MCP `search_knowledge` endpoint in hybrid mode with limit 10 unless noted.

| Query | H2 document ranks | H2 command chunk ranks | Observation |
|---|---:|---:|---|
| `What Maven command runs the full unit test tier, and what is the exact run API prompt field?` | none in top 10 | none | Combined normal-Aria question missed H2. |
| `Which Maven command runs the full unit test tier?` | none in top 10 | none | Simple per-question decomposition alone was insufficient. |
| Original full `ask` question | none in top 10 | none | Current-corpus recheck reproduced the native miss. |
| `mvn clean test -Dspring.profiles.active=h2` | 2, 8 | 2 | Exact-command query works; original acceptance rank was 1. |
| `full unit test tier Maven H2 profile` | none in top 10 | none | Adding H2/profile words without command structure was insufficient. |
| `Maven clean test h2 profile` | 5 | 5 | Focused command-keyword query retrieved the exact command without revealing it in the query. |

Evidence:

- `raw/fa-search-comparison.json` for combined/separate/focused exact-command results.
- `raw/fa-search-initial-ask-question-summary.json` for the original ask question.
- `raw/fa-search-keyword-comparison.json` for the two targeted keyword probes.

For `Maven clean test h2 profile`, the raw limit-10 H2 hit was:

```text
rank 5
knowledge_id 802344ed-e03c-4781-b61d-a7fe7aba7874
chunk_id    11188de8-4e8a-405c-8819-5f14298f2a49
score       0.5812996290113618
type        text
contains    mvn clean test -Dspring.profiles.active=h2
```

A limit-4 raw probe ranked the same H2 chunk fourth (`raw/fa-search-keyword-command-limit4.response-body.json`). Through Aria's real `query_knowledge`, the same focused query returned two text hits: `maven-2.md` then `h2-database-file-path.md` with the exact command (`raw/aria-query-fa-keyword-command-envelope.json`). The separate `full unit test tier Maven H2 profile` query returned only `ci-java-tests-h2-profile-2.md` and `maven-2.md`, with no H2 command (`raw/aria-query-fa-keyword-h2-envelope.json`).

### Search conclusion

**Per-question decomposition by itself does not solve the failure.** The successful query was focused and command-shaped: `Maven clean test h2 profile`. The retrieval layer needs targeted keyword/identifier query construction, not merely splitting one natural-language sentence into two.

Aria's Java client requests the configured candidate window and then keeps only `chunkType:"text"` (`agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java:99-109,124-138`). This is correct verified-source filtering, but it means candidate generation must place source text high enough before filtering. The observed combined-query miss was already absent from the raw top 10, so filtering was not its primary cause.

## 4. Normal Aria context for run `dda5e14f-9a4c-49c8-8534-54014490022a`

### 4.1 Final answer and manifest

**OBSERVED** run (`raw/aria-run-normal-live-final.json`): `COMPLETED`, OpenCode/HOST, prompt:

```text
What Maven command runs the full unit test tier, and what is the exact run API prompt field?
```

The final answer returned:

- Hosted CI: `mvn test -pl ${{ matrix.modules }} -Dspring.profiles.active=h2 -Dskip.integration.tests=true`.
- Run API field: `prompt`, attributed to the `run_agent` tool schema.

It omitted both required strings: `mvn clean test -Dspring.profiles.active=h2` and `promptSeed`.

**OBSERVED** manifest (`raw/aria-manifest-normal-live.json`):

- `knowledge:weknora`: `1625` chars, `truncated:false`, three verified sources.
- Source knowledge IDs: `e2d82ef7-...`, `e2d82ef7-...`, `a5a3d433-...`.
- No H2 source.
- No `knowledge:qmd`, no `memory:qmd`.
- No dropped or degraded sections.
- `policy.aria`: `5940` chars, `truncated:true`; the knowledge section itself was not truncated.

Because the knowledge section was present, untruncated, and had no H2 source, the H2 command was **absent before the model**, not truncated away and not ignored.

### 4.2 Retained model-visible trajectory

The normal trajectory (`raw/fa-aria-trajectory.response-body.json`) contains only the user prompt and final assistant answer. The richer retained evidence is `raw/fa-aria-progress.response-body.json`:

| Seq | OBSERVED model-visible evidence |
|---:|---|
| 1 | Model immediately treated `prompt` from the `run_agent` schema as the likely REST field. |
| 2, 6, 9, 11, 21, 22 | Maven searches returned `ci-e2e.md`, generic Maven documents, or `git-2.md`; no H2 command chunk. |
| 3, 7, 16 | Run-API searches returned environment-variable text, metadata-only API text, or unrelated fields; no `promptSeed`. |
| 15 | A clean WeKnora miss fell through to knowledge qmd and returned verified vault documents. This proves knowledge qmd was active. |
| 17 | Model explicitly considered that the field might be `promptSeed`, but still anchored on the tool schema. |
| 18 | A `promptSeed` knowledge search returned an unrelated ADK skill-loading document. |
| 19 | `recall_memory` returned `entities:[]`, `facts:[]`, `vault:[]`, `vaultDegraded:"qmd-disabled"`. |
| 20, 23 | Model selected the hosted-CI command and `prompt`. |
| 24 | Final answer matched that selection. |

No retained progress result contains `mvn clean test -Dspring.profiles.active=h2`, `h2-database-file-path`, or the `promptSeed` fact as retrieved content. `promptSeed` appears only in model reasoning.

### 4.3 Exact OpenCode system prompt: NOT VERIFIED byte-for-byte

The exact live OpenCode system prompt/message envelope is **NOT VERIFIED**:

- `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/context/ContextManifest.java:9-12` says the full prompt content is never stored; the manifest is metadata only.
- `AgentLoopEngine.java:540-558` assembles system messages separately and uses `run.getPromptSeed()` as the current user prompt.
- `runtime/core/OpenCodeCoreSession.java:178-184,227-237` sends `task.systemPrompt()` through `client.sendPrompt(...)` and emits the native envelope as `opencode.message`.
- `runtime/CoreExecutionService.java:1543-1552` persists/handles `opencode.progress`, permission requests, and telemetry, but not `opencode.message`.
- The run-owned OpenCode storage was already cleaned except for a startup log and empty final manifest.

Therefore no claim is made that the exact system prompt contained, omitted, truncated, or ignored either fact. The retained progress/tool results directly establish that the required facts were absent from the model-visible evidence the model actually used.

### 4.4 qmd enablement and collection separation

**OBSERVED** selected backend process environment:

```text
ARIA_MEMORY_QMD_ENABLED=false
ARIA_MEMORY_QMD_PROJECT=<unset>
ARIA_KNOWLEDGE_QMD_ENABLED=true
ARIA_KNOWLEDGE_QMD_PROJECT=aria-conductor
ARIA_KNOWLEDGE_WEKNORA_ENABLED=true
LLM_MODEL=qwen3.8-flash-next-iq3_xxs
SPRING_PROFILES_ACTIVE=h2
```

Configuration separates the domains:

- `agent-control-tower/act-app/src/main/resources/application.yml:118-137`: memory qmd defaults to `memory-verified`; knowledge qmd defaults to `knowledge-verified`; each has its own enable flag and project.
- `act-memory/.../QmdMemoryContextContributor.java:76-97`: the memory contributor does not apply unless memory qmd is enabled.
- `act-mcp/.../QmdToolSearch.java:123-156`: memory and knowledge searches use separate source configs and collections.
- `act-mcp/.../MemoryTools.java:165-187`: `recall_memory` surfaces `qmd-disabled` rather than pretending the vault is empty.
- `scripts/start-backend.sh:240-259`: `WITH_MEMORY_HUB=true` starts qmd and enables both memory and knowledge qmd with a project and vault directory. That branch was not active for PID 93779.

The verified fact exists at `/Users/happy/aria-memory-vault/memory/verified/projects/aria-conductor/aria-conductor-api-run-promptseed-2.md:30`:

```text
Aria Conductor REST API中创建run的请求体字段名为`promptSeed`，不是`prompt`，否则会返回500错误。
```

A direct read-only qmd query for `promptSeed` returned that file at rank 1, score `1` (`raw/fa-qmd-memory-promptseed-exact.response-body.json`). A combined natural-language memory query did **not** return it in the top four (`raw/fa-qmd-memory-combined.response-body.json`), so enablement alone is not a substitute for an exact-identifier recall query.

Knowledge qmd could retrieve H2 with focused terms: `h2 database file path` returned `h2-database-file-path-2.md` at rank 1 and `h2-database-file-path.md` at rank 2 (`raw/fa-qmd-knowledge-h2-title.response-body.json`). A diagnostic literal Maven-command qmd request returned HTTP 500 in both vector and vector+lex forms (`raw/fa-qmd-knowledge-h2-exact.response-body.json`, `raw/fa-qmd-knowledge-h2-vector.response-body.json`). That qmd edge case is **NOT VERIFIED / unresolved** and is not used as evidence for the WeKnora root cause.

### 4.5 Product wiring that amplifies the miss

**OBSERVED** source behavior:

- `act-knowledge/.../KnowledgeContextContributor.java:112-128` queries WeKnora with the assembled request text and returns immediately on a non-empty WeKnora section.
- `KnowledgeContextContributor.java:131-166` queries knowledge qmd only after WeKnora is empty/degraded.
- `act-mcp/.../KnowledgeTools.java:90-114` likewise treats a clean non-empty WeKnora answer as sufficient and suppresses the qmd fallback.
- `WeKnoraToolSearch.java:65-88` sends the caller's text to the verified endpoint without query decomposition.
- `QmdToolSearch.java:123-156` keeps memory and knowledge collections separate by design.

Thus a non-empty but irrelevant WeKnora result can prevent a useful fallback. However, the direct combined qmd knowledge probe also missed H2, so merely unioning qmd results would not have fixed this run. Focused query construction is required first; source union/retry is hardening second.

### 4.6 Aria classification

- **H2 command: retrieval / query construction + product wiring.** The initial context and every retained search lacked H2; a focused Aria `query_knowledge` now retrieves it. The model then reasonably selected the hosted-CI text it could see.
- **`promptSeed`: environment / setup + product wiring.** The fact was in `memory-verified`, memory qmd was disabled, and knowledge qmd cannot search that collection. The model's `recall_memory` correctly reported `qmd-disabled`.
- **Secondary prompt / model behavior.** The model conflated the `run_agent` MCP argument `prompt` with the REST create-run field `promptSeed`, despite considering the correct name. A guard should require direct API-contract evidence for exact field names.
- **Not “present but ignored.”** Neither required fact was present in the retained model-visible results.

## 5. Smallest root fixes recommended

These are recommendations only; none was implemented.

### 5.1 Focused multi-query retrieval before top-k

Add deterministic focused-query generation for each subquestion and for literal identifiers/command fragments. For this failure, the empirically successful query shape is:

```text
Maven clean test h2 profile
```

It retrieved the exact H2 command without embedding the answer in the query. Merge focused text hits before the final top-k cut. Do not rely on splitting the compound question alone.

Apply the same query planner to:

1. WeKnora quick-answer `ask` retrieval.
2. Aria `KnowledgeContextContributor`.
3. Aria `query_knowledge`.

Keep generated summaries below source text for exact-command/exact-field questions, or exclude them from the final answer context. The initial native `ask` used three summaries plus one skip-tests text chunk; that context actively primed the wrong conclusion.

### 5.2 Do not let any non-empty WeKnora result suppress all fallback evidence

After focused retrieval works, change the wiring so a clean but weak/non-responsive WeKnora result can trigger a focused qmd retry or merged verified-vault evidence. Preserve collection boundaries and sensitivity ceilings. This is hardening, not a standalone fix: combined qmd queries also missed H2.

Relevant seams:

- `KnowledgeContextContributor.java:112-166`.
- `KnowledgeTools.java:90-114`.

### 5.3 Enable memory qmd and route exact API-contract questions to it

Start the backend through the existing memory-hub path, or explicitly set:

```text
ARIA_MEMORY_QMD_ENABLED=true
ARIA_MEMORY_QMD_PROJECT=aria-conductor
ARIA_MEMORY_QMD_VAULT_DIR=/Users/happy/aria-memory-vault
```

Keep `ARIA_KNOWLEDGE_QMD_ENABLED=true` and `ARIA_KNOWLEDGE_QMD_PROJECT=aria-conductor`.

For exact identifiers such as `promptSeed`, require `recall_memory("promptSeed")` (or an equivalent exact-identifier memory lookup), not only generic `query_knowledge`. Do not copy the memory fact into the knowledge collection merely to pass acceptance; that would erase the governed collection separation.

### 5.4 Add exact-fact grounding guards

For exact commands and request-field names:

- Require a direct supporting quote/source before stating the value.
- Distinguish MCP tool arguments from REST request DTO fields.
- If retrieval is incomplete, say “not found in the retrieved materials,” not “the corpus does not contain it.”
- Do not replace a verified fact with a tool-schema guess.

This addresses the secondary model behavior but should follow, not replace, the retrieval and qmd fixes.

## 6. Focused acceptance rerun plan

Run only after the existing importer finishes and the 570-source reconciliation is complete. Do not restart/stop services or launch another importer as part of this diagnosis.

| Step | Action | Pass criterion |
|---:|---|---|
| 1 | Re-run raw `search_knowledge` for combined, separate, original ask, focused keyword, and exact-command queries. | Focused `Maven clean test h2 profile` returns H2 command text in the candidate window; exact-command query returns H2. Record ranks/IDs/scores. |
| 2 | Re-run Aria `query_knowledge` for the same focused queries. | H2 command text appears in `weknora`, all hits are `chunkType:"text"`, no degradation. |
| 3 | Re-run native `ask` with the original initial question. | Answer includes `mvn clean test -Dspring.profiles.active=h2` and cites H2; no corpus-wide negative. |
| 4 | Reuse the returned session for the H2-path follow-up. | Same session ID; correct path; inline and structured chunk IDs map consistently. |
| 5 | Verify memory qmd runtime config and call `recall_memory("promptSeed")`. | `vaultDegraded:null`; rank-1 verified fact says `promptSeed`, not `prompt`. |
| 6 | Run Aria with the original combined prompt via `{"agentId":..., "promptSeed":...}`. | `COMPLETED`; final answer contains the local H2 command and `promptSeed`; hosted-CI command is not substituted. |
| 7 | Inspect the new run's manifest and retained progress. | H2 source is present or a focused H2 tool result is retained; `promptSeed` fact is retained; no `qmd-disabled`; no claim that either fact was ignored. |
| 8 | Run two isolated Aria prompts: Maven-only and API-field-only. | Each subquestion independently returns the exact expected value, proving decomposition/query routing rather than luck. |
| 9 | If code changes, run focused unit/integration tests plus the project frontend/backend gates appropriate to the changed modules. | Tests assert targeted-query generation, text-only filtering, qmd enablement, and collection separation. No test weakening. |
| 10 | Secret and lifecycle check. | No token/password values in reports/evidence; no new auto-approved `ask` tool; no unintended service lifecycle action. |

The direct Qwen exact-chunk probe is a useful control, not an acceptance substitute: retrieval must deliver the chunk before the model can use it.

## 7. NOT VERIFIED and residual concerns

1. Exact live WeKnora system prompt: **NOT VERIFIED** byte-for-byte; default is inferred from pinned source and empty agent fields.
2. Exact live OpenCode system prompt/message for the Aria run: **NOT VERIFIED**; manifests are metadata-only and `opencode.message` is not persisted.
3. Exact per-request Aria model ID: **NOT VERIFIED**; configured/loaded Qwen model is observed, but the run does not log the selected model ID.
4. Full 570-document corpus reconciliation: **NOT VERIFIED**; import was active.
5. qmd fallback with WeKnora stopped: **NOT VERIFIED** and deliberately not attempted.
6. Cross-run native `ask` session durability: **NOT VERIFIED**; only same-session follow-up was exercised.
7. Cleanup/non-interference sign-off: **NOT VERIFIED**; services were left running.
8. Literal Maven-command qmd HTTP 500: unresolved diagnostic observation; simpler H2 terms work.
9. No fix, regression test, build, or acceptance rerun was performed in this read-only investigation.

## 8. Commands and observed results

| Command/stage | Observed result |
|---|---|
| `ps -p 93779,89683 ...` plus health GETs | Both processes alive; WeKnora `ok`; Aria `UP`. |
| Existing `live_client.py` `search_knowledge` probes | Combined/separate/original questions missed H2; focused keyword and exact-command queries retrieved it. |
| Existing `aria_client.py` `query_knowledge` probes | Focused `Maven clean test h2 profile` returned H2 as a text hit; generic focused wording did not. |
| Direct `http://127.0.0.1:18090/v1/chat/completions` probe | HTTP 200; exact H2 command returned from the exact chunk. |
| Native session/message SQL under `BEGIN READ ONLY` | Initial rendered context lacked H2; follow-up rendered context contained H2. |
| Read-only qmd `/query` probes | Exact `promptSeed` rank 1; H2 title/profile terms returned H2; literal Maven command returned HTTP 500. |
| Selected process-environment read | Memory qmd disabled; knowledge qmd and WeKnora enabled; knowledge project `aria-conductor`. |
| Pinned upstream source reads via `gh api` at `f17ee8a8...` | Confirmed quick-answer pipeline, default inheritance, owner scoping, and default prompt/context templates. |
| Maven tests/build | Not run; no code changed and the task was read-only diagnosis. |

## 9. Final integrity check

- HEAD remained `6870d90fc0311362aaab758a0b551ff497521ac1`.
- No source/config file was edited by this investigation.
- No service was stopped/restarted and no importer was started.
- No commit or push was made.
- Both requested report paths contain this same analysis; byte comparison passed.
- A scan for the five known secret values found zero leaks in either report and zero leaks in public `raw/` evidence. Private `secret/raw/` files remain mode `0600`.
- Post-check: importer PID `89683` alive, Aria PID `93779` alive, WeKnora health `ok`, Aria health `UP`.
- Tree comparison found no changed tracked/staged file and only the requested new review report as an untracked delta; the SDD copy is under the ignored `.superpowers/` area.
