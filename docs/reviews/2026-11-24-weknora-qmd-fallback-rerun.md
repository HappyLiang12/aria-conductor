# WeKnora qmd fallback strict rerun — 2026-11-24

Date: 2026-11-25 (local, UTC+08:00)  
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`  
HEAD observed: `6870d90fc0311362aaab758a0b551ff497521ac1` (pre-existing dirty tree preserved)  
Evidence root: `/tmp/aria-weknora-fallback-rerun/`

## Decision

**Strict Task 11 fallback verdict: PASS.** The rebuilt application completed the WeKnora-down Aria turn, returned `mvn clean install -DskipTests`, persisted four verified `knowledge:qmd` sources, returned `weknoraDegraded:"weknora-error"` from direct `query_knowledge`, and persisted the previously missing manifest entry `knowledge:weknora:knowledge-recall-degraded`.

Build inclusion, isolated runtime setup, WeKnora restoration, loaded-data reconciliation, isolated-backend/core cleanup, and protected-runtime non-interference also passed. This closes the live acceptance item left open by `docs/reviews/2026-11-24-weknora-qmd-fallback.md` and `fallback-degradation-re-review.md`.

| Criterion | Verdict | Evidence |
|---|---|---|
| Current worktree fix is in the served fat jar | **PASS** | `/tmp/aria-weknora-fallback-rerun/clean-build.log:203`, `:621`, `:638-640`; `/tmp/aria-weknora-fallback-rerun/raw/packaged-bytecode-verdict.json` |
| Isolated backend on 18080 with retained H2, qmd memory + knowledge, verified WeKnora endpoint | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/backend-start.json:9-48`; `/tmp/aria-weknora-fallback-rerun/backend.log:15-66` |
| Actual served model recovered from persisted run binding | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/fallback-binding-model-v2.json` |
| Only WeKnora app stopped; qmd and data retained | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/weknora-app-stop.json`; `/tmp/aria-weknora-fallback-rerun/raw/runtime-fallback-window.json` |
| Aria run reaches `COMPLETED` | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/aria-run-fallback-final.json`; `/tmp/aria-weknora-fallback-rerun/raw/fallback-acceptance-verdict.json` |
| Final answer contains `mvn clean install -DskipTests` | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/fallback-acceptance-verdict.json` |
| Manifest has `knowledge:qmd` with verified sources | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/aria-manifest-fallback.json:50-60`; source checks in `/tmp/aria-weknora-fallback-rerun/raw/fallback-acceptance-verdict.json` |
| Direct `query_knowledge` reports WeKnora degradation and qmd hits | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/aria-query-fallback-envelope.json:2-37` |
| Manifest degraded list is nonempty and contains the exact reason | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/aria-manifest-fallback.json:143-146` |
| WeKnora app restored and healthy on the same container ID | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/weknora-app-restored.json` |
| Loaded data intact after restart | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/dataload-reconciliation.json`; `/tmp/aria-weknora-fallback-rerun/raw/cleanup-verdict-v2.json` |
| Isolated backend and run-owned core stopped | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/backend-stop.json`; `/tmp/aria-weknora-fallback-rerun/raw/final-process-scan.json` |
| Main 8080, qmd, and OpenSandbox not signalled by this task | **PASS** | `/tmp/aria-weknora-fallback-rerun/raw/signal-scope.json`; `/tmp/aria-weknora-fallback-rerun/raw/cleanup-verdict-v2.json` |
| Both WeKnora and qmd unavailable / newest-five path | **NOT VERIFIED** | qmd returned four hits; the dual-failure path was not exercised |
| `ask_knowledge` | **NOT VERIFIED** | Not exercised or changed in this rerun |
| Normal Aria turn and earlier feature acceptance | **NOT VERIFIED / not rerun** | Outside this fallback-only rerun |

## 1. Reviewed fix and build

The read-only re-review is **ADDRESSED — PASS** at `/Users/happy/Documents/project/aria-conductor-retrieval/.superpowers/sdd/2026-11-24-weknora-phase1-live/fallback-degradation-re-review.md:8-33`. The production change remains confined to promoting a nonblank accepted-section `degradedReason` in `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/context/ContextAssembler.java:72-75`.

The requested incremental command was run first:

```text
mvn -pl act-app -am package -DskipTests
```

It exited `0` in `1.561 s`, but every compiler step reported `Nothing to compile - all classes are up to date`; Spring Boot repackaged the existing archive. The resulting SHA-256 remained `d7f3ea7736cb9bf27e939e56341dba340aa49f9f6279560698c3ce2401c3b992`, and inspection of the nested `ContextAssembler` showed no `degradedReason()` call. That jar was **not** used for acceptance. Evidence: `/tmp/aria-weknora-fallback-rerun/build.log`, `/tmp/aria-weknora-fallback-rerun/raw/build-result.json`, and `/tmp/aria-weknora-fallback-rerun/raw/packaged-context-assembler.javap.txt`.

A clean rebuild of the same reactor was then run:

```text
mvn -pl act-app -am clean package -DskipTests
```

Observed result: exit `0`, `BUILD SUCCESS`, total time `13.279 s`, finished `2026-11-25T06:32:10+08:00`. Maven compiled 209 `act-execution` production sources, repackaged `act-app-0.1.0-SNAPSHOT.jar`, and skipped tests as requested. Evidence: `/tmp/aria-weknora-fallback-rerun/clean-build.log:203`, `:621`, `:638-640`.

The served artifact was:

```text
/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-app/target/act-app-0.1.0-SNAPSHOT.jar
SHA-256: 9e2069144af51638d8a03ae27bb258c7dba32d32a7538ecc350e93e5e76fa0b0
```

The nested `act-execution` jar SHA-256 was `8d7ff6feacf7b779e55ef7e98472f69221d8e48fc8b623f4d0a448a45a6cd6ad`. Packaged-bytecode verification confirms the accepted-section `List.add`, `degradedReason()` read, null/blank rejection, and composed degradation `List.add` occur in that order. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/packaged-bytecode-verdict.json` and `/tmp/aria-weknora-fallback-rerun/raw/clean-packaged-context-assembler.javap.txt:136-154`.

No automated tests were rerun in this task because the package command used `-DskipTests`; the focused tests and full `act-execution` gate remain reported evidence from the reviewed fix report, not newly executed evidence here.

## 2. Isolated backend and actual model

The isolated backend started as PID `39912` at `2026-11-24T22:34:56.206542Z` and returned HTTP 200 `{"status":"UP"}` on `18080`. It used the retained isolated database:

```text
jdbc:h2:file:/tmp/aria-weknora-live/db/act_db;MODE=MySQL;DB_CLOSE_ON_EXIT=FALSE
```

Both qmd paths were enabled against `http://127.0.0.1:8181`, project `aria-conductor`, vault `/Users/happy/aria-memory-vault`, with collections `memory-verified` and `knowledge-verified`. WeKnora was enabled at the verified endpoint:

```text
http://127.0.0.1:18088/mcp/e03db760-7b0f-43f6-a568-24cbfc963a2b
```

The verified KB ID was `cff50f92-a11e-4c6d-80ae-b72e9db94a95`. Secret-bearing environment values were redacted from the start artifact. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/backend-start.json:9-48`.

The existing local provider at `http://127.0.0.1:18090/v1` reported `model:"qwen3.8-flash-next-iq3_xxs"`, `loaded:true`, and `api_key:false`. After cleanup, a read-only H2 query against `run_execution_bindings` independently persisted:

```text
c240d8ac-a67f-454f-8078-f10c27cf5072 | opencode | HOST | qwen3.8-flash-next-iq3_xxs | COMPLETED/UNVERIFIED
```

Evidence: `/tmp/aria-weknora-fallback-rerun/raw/runtime-baseline.json` and `/tmp/aria-weknora-fallback-rerun/raw/fallback-binding-model-v2.json`.

## 3. Fallback window and strict Aria run

Before stopping WeKnora, a project-filtered direct qmd query returned the known producer at rank 1 with score `1`:

```text
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-76fab265.md
```

Its tracked vault file records `verified_by`, `verified_at`, and `scope:"project:aria-conductor"` at lines 11-14 and contains `mvn clean install -DskipTests` at line 31. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/qmd-producer-query.json` and `/Users/happy/aria-memory-vault/knowledge/verified/projects/aria-conductor/project-build-configuration-76fab265.md:11-31`.

Only `aria-weknora-dataload-app`, ID `d5a866d53dd934615072dbe612b3b99170d3343c19523fa9da922f2465505083`, Compose project/service `aria-weknora-dataload` / `app`, was stopped. The command exited `0`. During the outage, WeKnora health refused connections while main 8080, qmd, and OpenSandbox remained HTTP 200. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/weknora-app-stop.json` and `/tmp/aria-weknora-fallback-rerun/raw/runtime-fallback-window.json`.

The exact question was submitted through `promptSeed`:

```text
What Maven command installs the backend dependencies while skipping tests?
```

Run evidence:

```text
Run ID: c240d8ac-a67f-454f-8078-f10c27cf5072
Agent ID: 00000000-0000-0000-0000-000000000001
Status: COMPLETED
Core/mode: opencode / HOST
Created: 2026-11-24T22:37:09.883162Z
Completed: 2026-11-24T22:38:02.051282Z
Iterations/tokens: 1 / 17749
Manifest ID: 1e250179-5bba-4328-be6d-bfced118a58b, turn 2
```

Final output, retained verbatim in `/tmp/aria-weknora-fallback-rerun/raw/fallback-acceptance-verdict.json`:

```text
`mvn clean install -DskipTests` — run from `agent-control-tower/` (project-build-configuration-76fab265.md / -57e613ef.md).

For stale multi-module SNAPSHOTs, use `mvn install -DskipTests -pl <下游模块> -am` (m2-stale-snapshot-refresh.md).
```

The required command is present. The additional module-scoped advice does not replace it.

### Manifest provenance and degradation

Section IDs were:

```text
identity, policy.aria, goal, memory:qmd, knowledge:qmd,
knowledge:weknora, state, tools
```

`knowledge:qmd` contained four sources:

```text
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-76fab265.md
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-57e613ef.md
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-19af28dd.md
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-eba23730.md
```

All four resolve to existing files under `/Users/happy/aria-memory-vault/knowledge/verified/`; each has `verified_by`, `verified_at`, and project scope in frontmatter. The known producer and `57e613ef` contain the required command. Full checks are in `/tmp/aria-weknora-fallback-rerun/raw/fallback-acceptance-verdict.json`.

The same manifest contains the zero-content `knowledge:weknora` marker and, critically, the nonempty degraded list:

```json
{
  "id": "knowledge:weknora",
  "sources": [],
  "chars": 0,
  "tokens": 0,
  "truncated": false
}
```

```json
{
  "dropped": [],
  "degraded": [
    "knowledge:weknora:knowledge-recall-degraded"
  ]
}
```

Evidence: `/tmp/aria-weknora-fallback-rerun/raw/aria-manifest-fallback.json:62-67`, `:143-146`.

### Direct `query_knowledge`

A direct MCP call with the same prompt returned:

```text
ok=true
items=[]
weknora=[]
weknoraDegraded="weknora-error"
vault=<4 entries>
vaultDegraded=null
```

The four qmd scores were `1.0`, `0.5`, `0.33`, and `0.25`. This is direct tool-envelope evidence; no claim is made that the natural run itself called the tool. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/aria-query-fallback-envelope.json` and `/tmp/aria-weknora-fallback-rerun/raw/aria-query-fallback-verdict.json`.

## 4. WeKnora restoration and loaded data

Only the same app container was restarted with `podman start aria-weknora-dataload-app`; exit `0`, container ID unchanged. Final observations:

```text
WeKnora /health: HTTP 200 {"status":"ok"}
Container: running, health=healthy
StartedAt: 2026-11-25T06:39:39.258849912+08:00
```

Evidence: `/tmp/aria-weknora-fallback-rerun/raw/weknora-app-restored.json`.

The first read-only reconciliation attempt returned HTTP 401 because the retained sidecar access token had expired. A direct login using the existing private admin credentials returned HTTP 200 and refreshed only private token state; no credential was printed or added to either report. The subsequent reconciliation passed:

```json
{
  "source_count": 570,
  "unique_imported_documents": 570,
  "duplicate_aliases": 0,
  "unique_content_hashes": 570,
  "remote_document_count": 570,
  "total_chunks_unique_documents": 1999,
  "failures": 0,
  "pending": 0,
  "incomplete_remote_document_ids": [],
  "pass": true
}
```

Evidence: `/tmp/aria-weknora-fallback-rerun/raw/rerun-weknora-login.request.json`, `/tmp/aria-weknora-fallback-rerun/raw/rerun-weknora-login.response-body.json`, and `/tmp/aria-weknora-fallback-rerun/raw/dataload-reconciliation.json`.

Dataload state/log hashes were unchanged from baseline:

```text
3dd98f88f766305b1ff884cf1f640c4131b0da28b2595cd34664ffe01de377a6  dataload-state.json
460d5ec977d8e78ca4628de933dabc1b5aa38bc7337ca4206deea1a9dfe8c21a  dataload.log
```

The vault remained at commit `f15ab77c7f1bd4cce28dc7b5e4f841b4fa79ab6f`, clean, with 570 verified Markdown files. Postgres, Redis, docreader, Ollama, and frontend retained their identities/start times and remained running. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/runtime-baseline.json`, `/tmp/aria-weknora-fallback-rerun/raw/runtime-final.json`, and `/tmp/aria-weknora-fallback-rerun/raw/cleanup-verdict-v2.json`.

## 5. Isolated backend/core cleanup and non-interference

The run-owned OpenCode core listened on `127.0.0.1:51932` and had already exited before backend cleanup; the port had no listener. Evidence: `/tmp/aria-weknora-fallback-rerun/workspaces/runs/runs/c240d8ac-a67f-454f-8078-f10c27cf5072/logs/core-c240d8ac-a67f-454f-8078-f10c27cf5072.log:2` and `/tmp/aria-weknora-fallback-rerun/raw/backend-stop.json`.

Validated isolated backend PID `39912` received one `SIGTERM` at `2026-11-24T22:41:57.635675Z` and exited at `2026-11-24T22:42:28.270849Z`. No `SIGKILL` was sent. Ports `18080` and `51932` had no listeners afterward, and no fallback-run process remained. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/backend-stop.json` and `/tmp/aria-weknora-fallback-rerun/raw/final-process-scan.json`.

Spring waited about 30 seconds for an active asynchronous request, then closed JPA/Hikari and exited. The remaining request owner is **NOT VERIFIED**. Evidence: `/tmp/aria-weknora-fallback-rerun/backend.log:382`, `:587-590`.

Final protected-runtime identities:

| Runtime | Final observation |
|---|---|
| Main Aria | PID `34067`, start `Wed Nov 25 02:12:33 2026`, `/actuator/health` HTTP 200 `UP` |
| qmd | Container `c4f61be3f13b90e681ba1763b98b28d2e469607eeccda162014cadb2b95337f9`, start `2026-11-24 21:20:10.619451319 +0800`, health HTTP 200 `ok` |
| qmd host proxy | PID `32502`, start `Mon Nov 23 23:36:26 2026`, still running |
| OpenSandbox | Container `6f2c7aae322daeef830df148ee7589be8238d5a0c026b38c4b650ece7e28138e`, start `2026-11-23 23:36:50.322898529 +0800`, health HTTP 200 `healthy` |
| Local provider | PID `90377`, start `Tue Nov 24 21:27:06 2026`, unchanged and healthy |
| WeKnora sidecar | App plus Postgres, Redis, docreader, Ollama, and frontend running; loaded volumes retained |
| Unrelated global OpenCode probe | PID `96476`, port `5123`, not signalled and still running |

This task issued no stop, restart, kill, or signal command to main `8080`, qmd, or OpenSandbox. Exact signal scope is recorded in `/tmp/aria-weknora-fallback-rerun/raw/signal-scope.json`; unchanged identities/start times and health corroborate it in `/tmp/aria-weknora-fallback-rerun/raw/cleanup-verdict-v2.json` (`pass:true`).

The sidecar was deliberately left running for the operator. Project markers remain present:

```text
/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.started
/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.ready
```

## 6. Commands and observed results

| Command/stage | Observed result |
|---|---|
| `mvn -pl act-app -am package -DskipTests` | Exit `0`, `1.561 s`; incremental and stale packaged bytecode, rejected for acceptance |
| `mvn -pl act-app -am clean package -DskipTests` | Exit `0`, `BUILD SUCCESS`, `13.279 s`; current fix verified in packaged bytecode |
| Isolated Java start on 18080 | PID `39912`; health HTTP 200 `UP`; retained H2 and verified endpoints |
| Direct qmd producer query | HTTP 200; four hits; known producer rank 1, score `1` |
| `podman stop aria-weknora-dataload-app` | Exit `0`; only validated app container stopped |
| Direct `query_knowledge` during outage | `ok:true`, zero WeKnora hits, `weknora-error`, four qmd hits, no qmd degradation |
| Aria `promptSeed` run | `c240d8ac-a67f-454f-8078-f10c27cf5072` reached `COMPLETED`; all 16 strict checks true |
| `podman start aria-weknora-dataload-app` | Exit `0`; same ID; HTTP 200 and container health `healthy` |
| Existing sidecar login + read-only reconciliation | Initial 401; login 200; final 570/570 documents and 1,999 chunks, zero failures/pending |
| Read-only H2 binding query | Persisted `observed_model=qwen3.8-flash-next-iq3_xxs` |
| `SIGTERM` to validated PID `39912` | Exited without `SIGKILL`; ports `18080` and `51932` closed; no run process remained |
| `ps`, `lsof`, `podman inspect`, health/hash checks | Cleanup, data-integrity, and non-interference verdict `pass:true` |

## 7. Concerns and NOT VERIFIED

1. **Incremental build staleness:** the first requested package command succeeded but did not rebuild the changed class. A clean package and bytecode inspection were required before acceptance. This was resolved; no stale jar was used.
2. **Both WeKnora and qmd unavailable / newest-five fallback:** **NOT VERIFIED**. qmd returned four verified hits.
3. **`ask_knowledge`:** **NOT VERIFIED**; not exercised, implemented, or registered in this rerun.
4. **Normal Aria turn and earlier feature acceptance:** **NOT VERIFIED / not rerun**; this task was fallback-only.
5. **Automated test suite:** **NOT RUN** in this rerun because the build used `-DskipTests`. The reviewed fix report's focused tests and full `act-execution` gate were not newly executed here.
6. **Exact full model-visible system prompt:** **NOT VERIFIED** byte-for-byte; the manifest is metadata, not prompt content.
7. **Graceful-shutdown active-request owner:** **NOT VERIFIED**. The log proves a roughly 30-second wait and one active request at shutdown, not its owner.
8. **Flyway history detail:** startup validated 80 resolved migrations, while a read-only retained-history count returned 81 successful rows. The difference was not investigated and is not a fallback acceptance gate. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/schema-migration-query-final.json`.
9. **Secret handling:** start configuration redacted secret-bearing keys; sidecar login artifacts redacted credentials/tokens. Final known-secret scan passed across 176 files with five known secret values and zero leaks. Evidence: `/tmp/aria-weknora-fallback-rerun/raw/secret-scan.json`.

No code/config edit, commit, push, subagent, source change, `ask_knowledge` implementation, protected-runtime signal, or loaded-volume deletion was performed. Only these two requested reports were added to the repository; the pre-existing dirty worktree was otherwise preserved, apart from ignored Maven build outputs.
