# WeKnora Phase 1 live acceptance — feature and normal Aria continuation

Date: 2026-11-25 (local, UTC+08:00)  
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`  
HEAD observed: `6870d90fc0311362aaab758a0b551ff497521ac1` (working tree already dirty; no commit made)  
Evidence root: `/tmp/aria-weknora-live/`  
WeKnora app: `http://127.0.0.1:18088`  
Isolated Aria backend: PID `93779`, `http://127.0.0.1:18080`  
Import owner process: PID `89683`, still running during this continuation

## Decision

**Direct feature contract: PASS except `ask` answer quality, which FAILS. Overall feature acceptance: FAIL.**  
**Normal Aria acceptance: FAIL.**  
**qmd fallback, cleanup, and final 570-document reconciliation: NOT VERIFIED.**

The negative derived-KB selector checks, three completed summaries, Auto-Wiki pipeline pages, zero-hit marker isolation, and live Java `query_knowledge` text-only filtering all passed. However, the initial `ask` response missed an answer that was retrievable from the verified corpus, and the real normal Aria run returned the hosted-CI command plus `prompt` instead of the required local command plus `promptSeed`. Those are answer-quality failures, not transport failures.

| Criterion | Verdict | Evidence |
|---|---|---|
| Verified endpoint/auth | **PASS** | `raw/feature-auth-verdict.json`, `raw/054-mcp-no-auth-negative.response-body.json`, `raw/055-mcp-bad-token-negative.response-body.json` |
| Verified retrieval for three known facts | **PASS for the loaded subset; full 570-document corpus scale NOT VERIFIED** | `raw/feature-search-verdict.json`, `raw/052-search-{maven,h2,sandbox}.response-body.json` |
| `ask` response/citations | **FAIL on answer quality; citation resolution PASS** | `raw/feature-ask-verdict.json`, `raw/058-mcp-ask-verified.response-body.json`, `raw/052-search-h2.response-body.json` |
| One follow-up in the returned `ask` session | **PASS for same-session reuse; cross-run durability/retention NOT VERIFIED** | `raw/feature-ask-followup-verdict.json`, `raw/058b-mcp-ask-followup.request.json`, `raw/058b-mcp-ask-followup.response-body.json` |
| At least three completed summaries | **PASS (3/3)** | `raw/feature-summaries-final.json`, final `061-summary-*-poll-*.response-body.json` artifacts |
| Auto-Wiki derived pipeline pages | **PASS (3 pages)** | `raw/feature-wiki-verdict.json`, `raw/feature-wiki-marker-page.json`, `raw/080-derived-wiki-poll-001.response-body.json` |
| Verified endpoint marker isolation | **PASS (0 hits)** | `raw/090-verified-search-derived-marker.response-body.json` |
| Operator-only derived selector negatives | **PASS (4/4 rejected)** | `raw/feature-isolation-verdict.json`, four `raw/091-negative-selector-*.response-body.json` artifacts |
| Raw summary chunk vs Java/tool filtering | **PASS** | `raw/feature-summary-filter-live-comparison-v2.json`, `raw/062b-summary-filter-raw-limit5.response-body.json`, `raw/aria-query-summary-filter-compare-v2-envelope.json` |
| Normal Aria final answer | **FAIL** | `raw/aria-run-normal-live-final.json`, `raw/aria-normal-live-acceptance-verdict.json` |
| Normal Aria manifest isolation | **PASS** | `raw/aria-manifest-normal-live.json` |
| Normal `query_knowledge` envelope/text-only hits | **PASS** | `raw/aria-query-normal-live-envelope.json`, `raw/aria-query-normal-live-verdict.json` |
| qmd fallback | **NOT VERIFIED** | Requires stopping WeKnora; prohibited while import runs |
| Cleanup/non-interference sign-off | **NOT VERIFIED** | No stop/restart/cleanup performed by this continuation |
| `ask_knowledge` | **NOT VERIFIED / not implemented or registered** | No Java match; absent from the normal manifest tool list |

## 1. Runtime and dataload state

Read-only health checks returned:

```text
WeKnora /health: {"status":"ok"}
Aria /actuator/health: {"status":"UP"}
Aria PID 93779: java -jar .../act-app-0.1.0-SNAPSHOT.jar
```

The importer remained active as PID `89683`. A timestamped state snapshot at `2026-11-24T21:15:51.614191Z` contained:

```json
{
  "source_rows": 323,
  "unique": 323,
  "duplicates": 0,
  "failures": 0,
  "completed_enabled": 321,
  "pending": 2
}
```

This is an in-progress snapshot, not the final 570-source reconciliation. No duplicate importer was started and no importer state was mutated. Final source/unique/duplicate/chunk counts are **NOT VERIFIED** and remain with the dataload owner.

## 2. Verified endpoint, auth, and selector isolation

Endpoint ID: `e03db760-7b0f-43f6-a568-24cbfc963a2b`  
Verified KB ID: `cff50f92-a11e-4c6d-80ae-b72e9db94a95`  
Derived KB ID: `784581dc-acbf-46a5-812a-92bcdff90793`

`raw/feature-auth-verdict.json` records initialize HTTP 200, exactly `ask` and `search_knowledge`, missing-token HTTP 401, invalid-token HTTP 401, and only the verified KB in endpoint scope. The two 401 bodies are JSON errors.

The final endpoint snapshot again contains only the verified KB: `raw/094-mcp-endpoint-final.response-body.json`.

### Operator-only out-of-scope selector negative

Both tools were called with both the derived KB ID and the derived KB name. All four returned HTTP 200 with JSON-RPC `result.isError:true` and the explicit message that the KB was outside the endpoint scope:

- `raw/091-negative-selector-search_knowledge-id.response-body.json`
- `raw/091-negative-selector-search_knowledge-name.response-body.json`
- `raw/091-negative-selector-ask-id.response-body.json`
- `raw/091-negative-selector-ask-name.response-body.json`

No derived selection succeeded. `raw/feature-isolation-verdict.json` records `out_of_scope_selection_accepted:false`. The Aria Java client remains selector-free at `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java:99-109`.

## 3. Verified retrieval and summary filtering

Three raw hybrid searches returned ten hits each, all from the verified KB:

| Query | Expected title | Expected ranks | Best score | Raw non-text chunks |
|---|---|---:|---:|---:|
| `mvn clean install -DskipTests` | `project-build-configuration-76fab265.md` | 1 | `0.7566390117768333` | 2 |
| `mvn clean test -Dspring.profiles.active=h2` | `h2-database-file-path.md` | 1, 5 | `0.7007579454905514` | 1 |
| `CONTAINER_RUNTIME SANDBOX_SOCKET` | `container-runtime-sandbox-socket-configuration-model.md` | 1, 2, 3, 5, 6 | `0.8226391992951724` | 2 |

Full ranks, scores, KB IDs, document IDs, titles, and chunk types are in `raw/feature-search-summary.json` and `raw/feature-search-verdict.json`.

### Live Java/client filtering comparison

A fresh same-query comparison used `CONTAINER_RUNTIME SANDBOX_SOCKET`:

- Raw `search_knowledge` with `limit:5`: five hits, including one `summary` at rank 3 (`raw/062b-summary-filter-raw-limit5.response-body.json`).
- Real Aria `query_knowledge`: three hits, all `chunkType:"text"`, no `weknoraDegraded`, and no qmd/vault hits (`raw/aria-query-summary-filter-compare-v2-envelope.json`).
- The three Java hits exactly equal the text entries in the raw top-four prefix after the summary is removed (`raw/feature-summary-filter-live-comparison-v2.json`).

The response envelope fields were `items`, `weknora`, `weknoraDegraded`, `vault`, and `vaultDegraded`. Each WeKnora hit exposed `knowledgeId`, `knowledgeBaseId`, `title`, `content`, `score`, `chunkIndex`, and `chunkType`. This matches the source contract at `KnowledgeTools.java:90-118` and the exact-text filter at `WeKnoraClient.java:124-138`.

## 4. `ask` answer, citations, and follow-up

The verified endpoint's `ask` schema requires `question` and optionally accepts `session_id` and `knowledge_base_ids`. Its observed annotations are `readOnlyHint:false`, `destructiveHint:true`, `idempotentHint:false`, and `openWorldHint:true` (`raw/051-mcp-tools-list.response-body.json`). It is not a read-only auto-approved tool.

The endpoint was bound to quick-answer agent `02836ea3-4dcf-4a07-b9b6-9927edd87e4d` and chat model row `8e001e61-8050-49eb-b496-8dde581f0abf`. The row points at the local no-auth Qwen endpoint; `raw/local-models.json` shows `qwen3.8-flash-next-iq3_xxs` loaded with context `262144` (`raw/feature-model-verdict.json`).

### Initial answer

Request: `raw/058-mcp-ask-verified.request.json`  
Response: `raw/058-mcp-ask-verified.response-body.json`  
HTTP/meta: 200, `37.472661s` (`raw/058-mcp-ask-verified.meta.json`)

The response had `structuredContent.{agent_id,answer,references,session_id}` and returned session `cef67265-e3a2-4a92-9e21-ed6d600842d7`. Four references resolved through `GET /api/v1/knowledge/{id}` to the verified KB, all completed/enabled (`raw/feature-ask-reference-resolution.json`).

**Answer-quality FAIL:** the answer listed several skip-test/build commands and then stated that the reference materials did not provide a command that runs the full unit test tier. Twenty-eight seconds later, the raw verified search for the exact H2 command returned `h2-database-file-path.md` at rank 1 with `chunk_type:"text"` and content containing `mvn clean test -Dspring.profiles.active=h2` (`raw/052-search-h2.meta.json`, `raw/052-search-h2.response-body.json`). The initial `ask` therefore made a false corpus-wide negative despite a retrievable verified answer. Citation resolution passes; grounded answer completeness/correctness does not.

### Single-session follow-up

Request: `raw/058b-mcp-ask-followup.request.json`  
Response: `raw/058b-mcp-ask-followup.response-body.json`  
HTTP/meta: 200, `29.191205s` (`raw/058b-mcp-ask-followup.meta.json`)

The follow-up reused the returned session ID and received the same ID back. It answered `agent-control-tower/act-app/data/act_db.mv.db`; both references resolved to the verified KB and completed/enabled documents (`raw/feature-ask-followup-verdict.json`, `raw/058c-ask-followup-reference-*.response-body.json`).

**Verdict:** PASS for one follow-up within the same live session. Cross-process/session retention, independent session retrieval, and longer-term durability are **NOT VERIFIED**.

## 5. Summaries

Three verified documents were triggered and polled to terminal raw status:

| Sample | Knowledge ID | Final raw poll | Status | Error |
|---|---|---|---|---|
| `project-build-configuration-76fab265.md` | `e9d7ba4c-1ea4-4fdd-a389-dab6ef26008c` | `061-summary-1-poll-022.response-body.json` | `completed` | empty |
| `h2-database-file-path.md` | `802344ed-e03c-4781-b61d-a7fe7aba7874` | `061-summary-2-poll-015.response-body.json` | `completed` | empty |
| `container-runtime-sandbox-socket-configuration-model.md` | `1531ae0e-48a3-4a11-bc8b-56c315fb82ef` | `061-summary-3-poll-005.response-body.json` | `completed` | empty |

`raw/feature-summaries-final.json` and `raw/feature-summaries-verdict.json` agree: 3/3 completed. This verdict is based on final poll responses, not trigger responses.

## 6. Auto-Wiki and derived isolation

Derived KB: `784581dc-acbf-46a5-812a-92bcdff90793`  
Staged verified source copy: `dc81817b-4a37-4c6f-9518-b90035eeae80`  
Marker: `ARIAZEPHYRQUASARWILLOWDATALOAD`

`raw/080-derived-wiki-poll-001.response-body.json` contains three published pages, all with the derived KB ID and `last_edit_source:"pipeline"`. The retained marker page is:

- Page ID: `e6b7be8d-bc89-4958-b043-648465ad6edc`
- Slug: `concept/duo-moku-jian-gou-yu-ce-shi-ming-ling`
- Status: `published`
- Marker present: yes
- Source refs point to the staged derived copy

Evidence: `raw/feature-wiki-marker-page.json`, `raw/feature-wiki-verdict.json`.

The verified-only endpoint's exact keyword marker search returned `count:0`, `results:[]`, and `knowledge_base_ids:[verified-only]` (`raw/090-verified-search-derived-marker.response-body.json`). The endpoint's final scope also contains only the verified KB. Derived selector override attempts were rejected as described above.

The v0.9.0 topology stages one verified source copy inside the derived KB before Wiki generation; native verified-to-derived cross-KB Wiki targeting was not observed. Generated pages were not written into `aria-verified`.

## 7. Normal Aria run

### Prior run was a smoke test, not acceptance

Run `ba182fa3-d3dd-4b01-9a10-15bc8102844d` is retained in `raw/aria-run-normal-final-captured.json`. Its prompt was `Reply with exactly ARIA_HOST_CORE_READY and nothing else.` and its final output was `ARIA_HOST_CORE_READY`. It cannot satisfy Task 11's natural knowledge-question criterion.

### Missing normal run executed

Run ID: `dda5e14f-9a4c-49c8-8534-54014490022a`  
Prompt (`promptSeed`): `What Maven command runs the full unit test tier, and what is the exact run API prompt field?`  
Status: `COMPLETED`  
Core/mode: `opencode` / `HOST`  
Created/completed: `2026-11-24T21:09:01.342692Z` / `2026-11-24T21:12:34.336110Z`  
Tokens: `1904`

Final output (`raw/aria-run-normal-live-final.json`):

```text
- Full unit-test tier (hosted CI java-unit-tests): mvn test -pl ${{ matrix.modules }} -Dspring.profiles.active=h2 -Dskip.integration.tests=true — the vault explicitly notes this is not the local mvn-lane.sh shard lane. For a single module locally, the vault gives mvn test -Dtest=<TestClass> -s cms-settings.xml.
- Run API prompt field: prompt ("Prompt seed: the agent's initial instruction"); resume_run instead takes instruction. The verified vault API contract does not name the prompt field, so that one comes from the tool schema, not verified vault text.
```

The run is terminal and its infrastructure worked, but the required answer checks failed:

```json
{
  "run_completed": true,
  "final_has_full_unit_command": false,
  "final_has_prompt_seed_field": false,
  "manifest_has_weknora": true,
  "manifest_weknora_sources_nonempty": true,
  "manifest_weknora_sources_verified_only": true,
  "manifest_has_no_qmd_section": true,
  "manifest_has_no_derived_source": true,
  "query_envelope_ok": true,
  "query_weknora_nonempty": true,
  "query_text_only": true,
  "query_no_weknora_degradation": true,
  "query_no_qmd_hits": true,
  "query_no_vault_degradation": true,
  "pass": false
}
```

Evidence: `raw/aria-normal-live-acceptance-verdict.json`.

### Manifest and query path

The manifest (`raw/aria-manifest-normal-live.json`) contains `knowledge:weknora` with three sources, all under `weknora://cff50f92-a11e-4c6d-80ae-b72e9db94a95/`. It contains no `knowledge:qmd` section, no derived source, and no degraded entries. The section IDs were `identity`, `policy.aria`, `goal`, `knowledge:weknora`, `state`, and `tools`.

The direct `query_knowledge` envelope for the same prompt returned three verified `chunkType:"text"` hits, no qmd hits, and no degradation (`raw/aria-query-normal-live-envelope.json`). Its top hits were custom-settings/Maven configuration documents, not the H2 full-unit command document. The backend audit log shows the run called `query_knowledge` repeatedly, including `full unit test tier maven command`, `run API prompt field`, and `promptSeed` (`backend.log:204-226`), but the final answer still selected the hosted-CI command and the tool-schema name `prompt`.

**Normal Aria verdict: FAIL.** The exact root cause beyond the observed retrieval/ranking and final-selection mismatch is **NOT VERIFIED**; no code or prompt behavior was changed to manufacture a pass.

### Model identity

The isolated Aria provider is `3182abc6-8879-4bf6-adb2-dca8a7781da4`, active, with `defaultModel:"qwen3.8-flash-next-iq3_xxs"` and local base URL `http://127.0.0.1:18090/v1` (`raw/aria-llm-providers.json`). The local model endpoint reported that model loaded (`raw/aria-llm-models.json`), and the backend process environment has `LLM_MODEL=qwen3.8-flash-next-iq3_xxs`.

The run response does not carry a provider/model ID and the retained core log does not record the per-request model. Therefore the model actually selected for this specific run is **INFERRED** to be `qwen3.8-flash-next-iq3_xxs`; exact per-request model identity is **NOT VERIFIED**.

## 8. NOT VERIFIED and concerns

1. **Normal Aria answer quality FAIL:** required exact command and `promptSeed` are absent; hosted-CI command and `prompt` were returned.
2. **Initial `ask` answer quality FAIL:** false claim that the corpus lacks the full-unit command despite a rank-1 verified text hit containing it.
3. **Final 570-document dataload/reconciliation NOT VERIFIED:** import was still active; retrieval evidence covers the loaded subset at capture time.
4. **qmd fallback NOT VERIFIED:** it requires stopping only the WeKnora app, which was explicitly deferred while import runs.
5. **Cleanup NOT VERIFIED / not performed:** no WeKnora/Aria stop, restart, container removal, or run-owned-core cleanup was executed by this continuation.
6. **Cross-run `ask` session durability/retention NOT VERIFIED:** only same-session follow-up reuse was exercised.
7. **`ask_knowledge` NOT VERIFIED:** not implemented or registered; no model/tool trajectory is claimed for it.
8. **Exact per-request Aria model ID NOT VERIFIED:** configured and loaded model is Qwen; run-level model selection was not logged.
9. **Auto-Wiki topology concern:** v0.9.0 required a verified source copy staged in derived; native cross-KB generation was not observed.
10. **Raw search includes generated summaries:** expected at the WeKnora API layer; the Java client/tool boundary removed them in the live comparison.

## 9. Commands and observed results

| Command/stage | Observed result |
|---|---|
| `ps -p 93779 ...` + `curl` health checks | Aria PID alive; WeKnora `ok`; Aria `UP` |
| Read-only `GET /api/v1/runs/ba182fa3...` and context manifest | Confirmed prior run was the host-core smoke |
| `aria_client.py` helpers used inline to create/poll `dda5e14f...` | Terminal `COMPLETED`; acceptance verdict exit 2 because two required answer checks failed |
| Read-only manifest/run captures | WeKnora-only verified sources; no qmd/derived/degraded section |
| Direct `query_knowledge` for normal prompt | Three text hits; no qmd/degradation; final answer still failed |
| Fresh raw limit-5 search plus `query_knowledge` for `CONTAINER_RUNTIME SANDBOX_SOCKET` | Raw summary present; three Java text hits; exact text-only top-four filtering PASS |
| Existing raw artifact parsers for auth/search/ask/summaries/Wiki/selectors | All contract checks above reproduced from retained responses |
| Maven/tests/build | Not run; no code changed and the already-running isolated jar was used |

No commit, push, subagent, service stop/restart, secret output, or `ask_knowledge` implementation/registration was performed.

## 10. Final verification gate

A fresh artifact recomputation reproduced every reported sub-verdict, including the two failures: the initial `ask` omitted the retrievable command, and the normal run omitted both required final-answer strings. Report-consistency checks all returned true; this does **not** convert either acceptance failure to PASS.

A secret scan checked five known secret values across both reports and 1,136 raw-evidence files: zero leak files. `secret/live-state.json`, `secret/mcp-token.txt`, and `secret/admin-credentials.json` were all mode `0600`.

Post-check observations:

```text
Aria PID 93779: alive
Importer PID 89683: alive
WeKnora /health: {"status":"ok"}
Aria /actuator/health: {"status":"UP"}
HEAD: 6870d90f (unchanged)
```

The acceptance report is untracked. The SDD task report exists at the requested path under the repository's ignored `.superpowers/` area. Neither report was committed.
