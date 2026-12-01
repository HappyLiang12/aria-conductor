# WeKnora qmd fallback and cleanup — 2026-11-24

Date: 2026-11-25 (local, UTC+08:00)  
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`  
HEAD observed: `6870d90fc0311362aaab758a0b551ff497521ac1` (pre-existing dirty tree preserved)  
Evidence root: `/tmp/aria-weknora-live/`

## Decision

**Strict Task 11 fallback verdict: FAIL on manifest degradation evidence.**  
**Runtime qmd fallback behavior: PASS. WeKnora restoration, data reconciliation, and isolated-backend cleanup: PASS.**

The natural Aria run completed, returned `mvn clean install -DskipTests`, and received four verified qmd knowledge sources in `knowledge:qmd`, including the known producer. A direct `query_knowledge` call while WeKnora was down returned `weknoraDegraded:"weknora-error"` and four qmd hits. However, the run manifest's top-level `degraded` array was empty. Its `knowledge:weknora` marker had zero characters and no serialized per-section degradation reason. The direct envelope proves the fallback occurred, but it does not satisfy the stricter requirement that the degraded reason be visible in the run manifest.

| Criterion | Verdict | Evidence |
|---|---|---|
| Isolated backend restarted with qmd memory + knowledge enabled | **PASS** | `/tmp/aria-weknora-live/raw/task11-backend-fallback-start.json` |
| Correct final answer contains `mvn clean install -DskipTests` | **PASS** | `/tmp/aria-weknora-live/raw/aria-run-fallback-final.json` |
| Manifest contains `knowledge:qmd` with verified sources | **PASS** | `/tmp/aria-weknora-live/raw/aria-manifest-fallback.json` |
| Known qmd producer retrieved | **PASS** | `/tmp/aria-weknora-live/raw/task11-qmd-producer-query.json`, `/tmp/aria-weknora-live/raw/aria-query-fallback-envelope.json` |
| Degraded reason shows WeKnora fallback | **PASS in direct tool envelope; FAIL in manifest** | `weknoraDegraded:"weknora-error"` in the envelope; `degraded:[]` in the manifest |
| Actual served model recovered from persisted run binding | **PASS** | `/tmp/aria-weknora-live/raw/task11-fallback-binding-model.json` |
| Only WeKnora app stopped/restarted; health restored | **PASS** | `/tmp/aria-weknora-live/raw/task11-weknora-app-stop.json`, `/tmp/aria-weknora-live/raw/task11-weknora-app-restored.json` |
| Loaded data intact after restart | **PASS** | `/tmp/aria-weknora-live/raw/dataload-reconciliation.json` |
| Isolated backend and run-owned core stopped | **PASS** | `/tmp/aria-weknora-live/raw/task11-backend-fallback-stop.json`, `/tmp/aria-weknora-live/raw/task11-final-state.json` |
| Main `8080`, qmd, and OpenSandbox not signalled by this task | **PASS** | Exact signal scope plus unchanged PID/container identities and start times in `/tmp/aria-weknora-live/raw/task11-final-state.json` |
| `ask_knowledge` | **NOT VERIFIED / not exercised** | Explicitly outside this task; no implementation or registration changed |

## 1. Isolated runtime restart

The previous isolated backend PID `93779` was stopped with `SIGTERM`; no `SIGKILL` was sent. The replacement isolated backend was PID `27530`, started at `2026-11-24T22:04:37.506505Z` on port `18080`.

Both instances used the same existing fat jar and isolated H2 database:

- Jar: `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-app/target/act-app-0.1.0-SNAPSHOT.jar`
- Jar SHA-256: `d7f3ea7736cb9bf27e939e56341dba340aa49f9f6279560698c3ce2401c3b992`
- H2 URL: `jdbc:h2:file:/tmp/aria-weknora-live/db/act_db;MODE=MySQL;DB_CLOSE_ON_EXIT=FALSE`
- Flyway schema observed: `83`; no migration ran during the restart
- Health: HTTP 200, `{"status":"UP"}`

The replacement process environment enabled both qmd paths with URL `http://127.0.0.1:8181`, project `aria-conductor`, and vault `/Users/happy/aria-memory-vault`:

- `ARIA_MEMORY_QMD_ENABLED=true`, collection `memory-verified`
- `ARIA_KNOWLEDGE_QMD_ENABLED=true`, collection `knowledge-verified`
- Verified WeKnora endpoint: `http://127.0.0.1:18088/mcp/e03db760-7b0f-43f6-a568-24cbfc963a2b`
- Verified KB ID: `cff50f92-a11e-4c6d-80ae-b72e9db94a95`

Secret-bearing environment values were redacted from the evidence artifact. Evidence: `/tmp/aria-weknora-live/raw/task11-backend-fallback-start.json`.

## 2. Known qmd producer

Prompt:

```text
What Maven command installs the backend dependencies while skipping tests?
```

A project-filtered direct qmd query returned this source at rank 1 with score `1`:

```text
qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-76fab265.md
```

The corresponding tracked vault file is:

```text
/Users/happy/aria-memory-vault/knowledge/verified/projects/aria-conductor/project-build-configuration-76fab265.md
```

Its frontmatter records `verified_by:"HappyLiang12"`, `verified_at:"2026-11-24T03:42:42Z"`, and `scope:"project:aria-conductor"` at lines 11-14. Line 31 contains:

```text
- `mvn clean install -DskipTests`: 安装依赖并跳过测试
```

Evidence: `/tmp/aria-weknora-live/raw/task11-qmd-producer-query.json`.

## 3. Natural Aria fallback run

- Run ID: `fbb576b0-135c-4c5e-9db6-4c75118accc4`
- Agent ID: `00000000-0000-0000-0000-000000000001`
- Prompt field: `promptSeed`
- Status: `COMPLETED`
- Core/mode: `opencode` / `HOST`
- Created/completed: `2026-11-24T22:08:52.371039Z` / `2026-11-24T22:09:44.805855Z`
- Iterations/tokens: `1` / `17739`
- Manifest ID: `585749f6-4f0c-4517-8c7f-21c68f7210f1`, turn `2`

Final output, retained verbatim in `/tmp/aria-weknora-live/raw/aria-run-fallback-final.json`:

```text
`mvn clean install -DskipTests`

Note: in this repo use `mvn install -DskipTests -pl <module> -am` if you hit "package does not exist" from stale `~/.m2` SNAPSHOTs.

Sources: `qmd://knowledge-verified/projects/aria-conductor/project-build-configuration-76fab265.md`, `project-build-configuration-57e613ef.md`
```

The required command is present. The model-added module-scoped alternative does not replace or contradict the required answer.

### Manifest provenance

Section IDs:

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

All four resolve to existing Git-tracked files under `/Users/happy/aria-memory-vault/knowledge/verified/`. The known producer and `57e613ef` contain the required command. Full source checks are in `/tmp/aria-weknora-live/raw/aria-fallback-acceptance-verdict.json`.

The same manifest contained:

```json
{
  "id": "knowledge:weknora",
  "sources": [],
  "chars": 0,
  "tokens": 0,
  "truncated": false
}
```

and top-level:

```json
{
  "dropped": [],
  "degraded": []
}
```

Evidence: `/tmp/aria-weknora-live/raw/aria-manifest-fallback.json`.

### Direct query envelope

A direct `query_knowledge` call with the same prompt returned:

```text
ok=true
items=[]
weknora=[]
weknoraDegraded="weknora-error"
vault=<4 entries>
vaultDegraded=null
```

The exact source IDs and scores in `vault` were `76fab265` (`1.0`), `57e613ef` (`0.5`), `19af28dd` (`0.33`), and `eba23730` (`0.25`). Evidence: `/tmp/aria-weknora-live/raw/aria-query-fallback-envelope.json`.

### Actual served model

After the isolated backend stopped, a read-only H2 Shell query against `run_execution_bindings` returned:

```text
fbb576b0-135c-4c5e-9db6-4c75118accc4 | opencode | HOST | qwen3.8-flash-next-iq3_xxs | COMPLETED/UNVERIFIED
```

This is persisted per-run `observed_model` evidence, not an inference from provider configuration. Evidence: `/tmp/aria-weknora-live/raw/task11-fallback-binding-model.json`.

## 4. Degradation observability gap

The runtime behavior is visible in two places:

- `KnowledgeContextContributor` adds an empty `knowledge:weknora` marker with `degradedReason:"knowledge-recall-degraded"` when WeKnora fails and qmd fallback runs (`agent-control-tower/act-knowledge/src/main/java/io/aria/conductor/knowledge/context/KnowledgeContextContributor.java:114-128`, `:169-182`).
- `KnowledgeTools` independently returns `weknora.degradedReason()` in the direct envelope (`agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/KnowledgeTools.java:101-114`). The live reason was `weknora-error`, produced for an `IOException` at `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java:76-86`.

The manifest does not expose that section reason:

- `ContextAssembler` only adds contributor IDs to `assembled.degraded()` for thrown contributor exceptions; it does not copy `ContextSection.degradedReason()` (`agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/context/ContextAssembler.java:47-80`).
- `ContextManifestService` serializes section ID/sources/chars/tokens/truncation and the separate `assembled.degraded()` list, but no per-section degraded reason (`agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/context/ContextManifestService.java:48-55`).

**INFERRED root cause of the empty manifest degradation list:** the section-level reason is dropped before persistence. The live manifest and direct envelope confirm the behavior; no code was changed to manufacture a pass.

## 5. WeKnora stop, fallback window, and restoration

Only the exact app container was stopped:

- Name: `aria-weknora-dataload-app`
- ID: `d5a866d53dd934615072dbe612b3b99170d3343c19523fa9da922f2465505083`
- Compose project/service: `aria-weknora-dataload` / `app`
- Stop command: `podman stop aria-weknora-dataload-app`
- Stop exit code: `0`
- WeKnora health during the fallback window: connection refused, as intended
- qmd, main `8080`, and OpenSandbox health during that window: HTTP 200

Postgres, Redis, docreader, Ollama, and frontend were not stopped. No Compose `down`, volume removal, or data mutation command was used.

After the run, only the same app container was restarted with `podman start aria-weknora-dataload-app`. Its container ID was preserved. Final observations:

```text
WeKnora /health: HTTP 200 {"status":"ok"}
WeKnora app container: running, health=healthy
WeKnora app StartedAt: 2026-11-25T06:11:49.408296967+08:00
```

Evidence: `/tmp/aria-weknora-live/raw/task11-weknora-app-stop.json`, `/tmp/aria-weknora-live/raw/task11-weknora-app-start.json`, `/tmp/aria-weknora-live/raw/task11-weknora-app-restored.json`.

## 6. Loaded-data reconciliation after restart

The first reconciliation attempt failed HTTP 401 because the retained sidecar access token had expired. The existing bootstrap helper then received HTTP 400 (`user with this email already exists`) rather than the 409 it handles. A direct login using the existing private credentials returned HTTP 200 and refreshed only the private token state; the subsequent read-only reconciliation passed.

Final reconciliation:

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

The pre-restart reconciliation and page artifacts were preserved under `/tmp/aria-weknora-live/raw/task11-dataload-before-restart/` before rerunning the read-only check. Final artifact: `/tmp/aria-weknora-live/raw/dataload-reconciliation.json`.

The dataload state/log hashes remained unchanged:

```text
3dd98f88f766305b1ff884cf1f640c4131b0da28b2595cd34664ffe01de377a6  dataload-state.json
460d5ec977d8e78ca4628de933dabc1b5aa38bc7337ca4206deea1a9dfe8c21a  dataload.log
```

The vault remained at commit `f15ab77c7f1bd4cce28dc7b5e4f841b4fa79ab6f`, clean, with 570 verified Markdown files.

## 7. Isolated backend and core cleanup

The validated replacement backend PID `27530` received one `SIGTERM` at `2026-11-24T22:13:11.495815Z` and exited at `2026-11-24T22:13:42.259721Z`. No `SIGKILL` was sent.

Before cleanup, its process tree contained only PID `27530`; the run-owned core had already exited after run finalization. The core's recorded port `65368` had no listener afterward, no fallback-run-related process remained, and port `18080` had no listener. The unrelated global OpenCode probe PID `96476` on port `5123` was not signalled and remained running.

Spring logged a 30-second graceful-shutdown timeout while waiting for an active asynchronous request, then closed JPA and Hikari. The process exited cleanly afterward. Evidence: `/tmp/aria-weknora-live/backend.log:367-368`, `:573-575`; `/tmp/aria-weknora-live/raw/task11-backend-fallback-stop.json`.

Final protected-runtime identities:

| Runtime | Final observation |
|---|---|
| Main Aria | PID `34067`, start `Wed Nov 25 02:12:33 2026`, `/actuator/health` HTTP 200 `UP` |
| qmd | Container `c4f61be3f13b90e681ba1763b98b28d2e469607eeccda162014cadb2b95337f9`, start `2026-11-24 21:20:10.619451319 +0800`, health HTTP 200 `ok` |
| qmd host proxy | PID `32502`, start `Mon Nov 23 23:36:26 2026`, still running |
| OpenSandbox | Container `6f2c7aae322daeef830df148ee7589be8238d5a0c026b38c4b650ece7e28138e`, start `2026-11-23 23:36:50.322898529 +0800`, health HTTP 200 `healthy` |
| WeKnora sidecar | App plus Postgres, Redis, docreader, Ollama, and frontend running; loaded volumes retained |

This task issued no stop, restart, kill, or signal command to main `8080`, qmd, or OpenSandbox. Their unchanged identities/start times and health corroborate that scope. Final artifact: `/tmp/aria-weknora-live/raw/task11-final-state.json` (`pass:true`).

The sidecar was deliberately left running for the operator. Project markers remained present:

```text
/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.started
/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.ready
```

## 8. Commands and observed results

| Command/stage | Observed result |
|---|---|
| Existing `aria_client.py` helpers, inline custom prompt | Created and polled `fbb576b0...` to `COMPLETED`; captured final output and manifest |
| Direct `query_knowledge` while WeKnora app was stopped | `ok:true`, zero WeKnora hits, `weknoraDegraded:"weknora-error"`, four qmd hits, no qmd degradation |
| `podman stop aria-weknora-dataload-app` | Exit `0`; only the validated app container stopped |
| `podman start aria-weknora-dataload-app` | Exit `0`; same container ID; health endpoint and container health passed |
| `python3 /tmp/aria-weknora-live/live_client.py reconcile` | First attempt HTTP 401 expired token; after direct login HTTP 200, reconciliation passed 570/570 and 1,999 chunks |
| Read-only H2 Shell query | Recovered `observed_model=qwen3.8-flash-next-iq3_xxs` for the fallback run |
| `SIGTERM` to validated PID `27530` | Process exited; ports `18080` and `65368` closed; no fallback-run process remained |
| `ps`, `lsof`, `podman inspect`, health checks | Final cleanup/non-interference/data-integrity checks all true |
| Maven tests/build, frontend tests/E2E | Not run; no code or configuration changed and the existing jar was used |

## 9. Concerns and NOT VERIFIED

1. **Strict fallback acceptance FAIL:** the manifest has `knowledge:qmd` and verified sources, but `degraded:[]`; the WeKnora fallback reason exists only in the direct tool envelope.
2. **Manifest degradation root cause is INFERRED:** source inspection explains why the section reason is not serialized, but no code fix or regression test was performed in this task.
3. **Both WeKnora and qmd unavailable:** NOT VERIFIED. The newest-five fallback path was not exercised because qmd returned four hits.
4. **`ask_knowledge`:** NOT VERIFIED and not implemented, registered, or called by this task.
5. **Graceful-shutdown timeout owner:** NOT VERIFIED. The log proves a 30-second wait for an active asynchronous request but does not identify the remaining client/request owner.
6. **Normal Aria and earlier feature acceptance:** not rerun here; their prior results remain in `docs/reviews/2026-11-24-weknora-phase1-live-acceptance.md`.
7. **Secret handling:** a preflight Podman inspect artifact captured a Redis command-line credential. The raw copy was redacted and the original preserved mode `0600` at `/tmp/aria-weknora-live/secret/raw/task11-preflight.original.json`; metadata is in `/tmp/aria-weknora-live/raw/task11-evidence-redaction.json`. The final known-secret scan passed with zero leak files across 1,427 raw artifacts and both reports (`/tmp/aria-weknora-live/raw/task11-secret-scan.json`). No secret value is included in either report.
8. **Repository tests/build:** NOT RUN, because this task changed no code/configuration and used the existing isolated jar.

No commit, push, subagent, source/config edit, `ask_knowledge` implementation, qmd/OpenSandbox/main-backend signal, or loaded-volume deletion was performed. Only the two requested reports were added to the repository; the pre-existing dirty worktree was otherwise preserved.
