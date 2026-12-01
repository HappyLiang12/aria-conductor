# WeKnora Phase 1 Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the Podman-hosted WeKnora runtime, verified-only Aria read path, configurable chat backend, and MCP `query_knowledge` / `ask_knowledge` integration.

**Architecture:** A repo-owned Podman Compose sidecar runs WeKnora v0.9.0 plus a small embedding Ollama. A stateless Java MCP client reads only `structuredContent.results[]`; the knowledge contributor tries WeKnora first, qmd second, newest-five last. `ask` uses the same client but is never used to build per-turn context.

**Tech Stack:** Java 21, Spring Boot 3.3, Jackson, Java HttpClient, JUnit 5, Mockito, Podman Compose, WeKnora v0.9.0, Ollama embedding model, OpenAI-compatible chat endpoints.

**Spec:** `docs/superpowers/specs/2026-11-24-weknora-phase1-design.md`
**POC evidence:** `docs/reviews/2026-11-24-weknora-phase1-poc.md`
**Companion live plan:** `docs/superpowers/plans/2026-11-24-weknora-phase1-live.md`

## Global Constraints

- Worktree: `/Users/happy/Documents/project/aria-conductor-retrieval`; never edit the main checkout or another worktree.
- Leave changes uncommitted and do not push. The operator has not approved a commit or PR.
- Host only with `podman compose`; Docker Desktop and WeKnora Lite are out of scope.
- Pin WeKnora `v0.9.0`; keep the app, docreader, Postgres, Redis, frontend and embedding container behind loopback host ports.
- Import/query only `aria-verified`. Auto-Wiki may write only `aria-derived`; Aria must never read derived.
- Every read is clamped at `Sensitivity.INTERNAL`; no pending, derived or over-ceiling text enters Aria.
- Chat selection: `auto` uses a configured user gateway (base URL + model); otherwise configurable local Qwen. Local may be no-auth; a cloud gateway requires its key. Agent core is not part of this selection.
- WeKnora is optional. If absent, Aria uses qmd knowledge and then newest-five; CI never requires WeKnora.
- Use TDD. A test must fail before production code. No secret values in code, tests, logs, or reports.
- The existing uncommitted qmd hotfix and Track A MCP changes are inputs; do not revert or rewrite them.

## Parallel waves and file ownership

| Wave | Tasks | Owners | Why parallel |
|---|---|---|---|
| 1 | 1 runtime scaffold, 2 MCP client/renderer | scripts/weknora-runtime; act-common | No shared files or Maven module targets |
| 2 | 3 feature/API spike, 4 knowledge contributor, 5 search MCP integration, 6 config/startup wiring | /tmp + report; act-knowledge/context; act-mcp/act-aria; app yml/start scripts | Disjoint files; all consume Task 2's public interface |
| 3 | 7 `ask_knowledge` after spike | act-common/weknora + act-mcp/act-aria | Consumes Task 3's observed `ask` schema |
| 4 | live plan | dataload + QA | Separate plan after core is green |

Never run two implementers against the same Maven module target in one wave. Review each wave before the next.

---

### Task 1: Podman runtime scaffold

**Files:**
- Create: `scripts/weknora-runtime/compose.override.yaml`
- Create: `scripts/weknora-runtime/start-weknora.sh`
- Create: `scripts/weknora-runtime/start-weknora.ps1`
- Create: `scripts/weknora-runtime/README.md`
- Create: `scripts/weknora-runtime/.env.example`
- Create: `scripts/weknora-runtime/start-weknora.test.sh`

**Interfaces:**
- Produces: `scripts/weknora-runtime/start-weknora.sh {start|stop|status|logs}`; `WEKNORA_APP_URL` (default `http://127.0.0.1:18088`), `WEKNORA_UI_URL` (`http://127.0.0.1:18089`), `WEKNORA_EMBEDDING_URL` (`http://127.0.0.1:18434`).

- [ ] **Step 1: Write the runtime contract test**

Create `scripts/weknora-runtime/start-weknora.test.sh` that uses fake `podman`, `curl`, `git` and `mkdir` binaries on `PATH`; assert:
- `start` selects `podman`, pins `v0.9.0`, passes both Compose files, publishes app `18088`, UI `18089`, embedding `18434` on loopback, waits for `/health`, and writes `.run/weknora-<project>.started`; it writes `.run/weknora-<project>.ready` only after a configured token-authenticated MCP initialize probe.
- `stop` is idempotent and removes only the `aria-weknora` project.
- `status` does not mutate state.
- A missing vault path fails before pulling images.

- [ ] **Step 2: Run it red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/weknora-runtime/start-weknora.test.sh
```
Expected: FAIL because the script does not exist.

- [ ] **Step 3: Implement the runtime**

Use the POC's upstream Compose file, not a vendored copy. Cache the pinned source at
`${WEKNORA_HOME:-$HOME/.aria-conductor/weknora}/v0.9.0`; clone only when absent.
The override must:
- reset the app volume list to `data-files:/data/files` and `docreader-tmp:/tmp/docreader:ro`;
- add `ollama/ollama:0.12.11` with `ollama-models:/root/.ollama`;
- expose only loopback app/UI/embedding ports;
- set `WEKNORA_VERSION=v0.9.0`, `GIN_MODE=release`, `SSRF_WHITELIST_EXTRA` to the
  embedding service plus configured chat host;
- keep Postgres/Redis/docreader/frontend on the internal network.

`start` waits for `http://127.0.0.1:18088/health`, writes
`.run/weknora-<project>.started`, and prints non-secret URLs. When endpoint id and token
are configured it also probes MCP initialize and writes `.run/weknora-<project>.ready`;
otherwise it reports app-only readiness and does not claim MCP-ready.
`WEKNORA_COMPOSE_PROJECT` is validated as lowercase letters/digits/hyphens/underscores
and defaults to `aria-weknora`. `.env.example` documents every variable from the spec;
real keys stay in the operator env.

- [ ] **Step 4: Run it green and syntax-check**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash -n scripts/weknora-runtime/start-weknora.sh
bash scripts/weknora-runtime/start-weknora.test.sh
```
Expected: both rc=0. PowerShell syntax is checked on a Windows runner or marked NOT VERIFIED.

- [ ] **Step 5: Document and leave uncommitted**

README covers Podman-only startup, loopback ports, volumes, the config-mount reset,
SSRF hosts, and the fact that Aria degrades when the sidecar is absent. Do not commit.

---

### Task 2: WeKnora MCP client and section renderer

**Files:**
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraQuery.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraHit.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraResult.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraSectionRenderer.java`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/context/weknora/WeKnoraClientTest.java`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/context/weknora/WeKnoraSectionRendererTest.java`

**Interfaces:**
- Produces:
  - `record WeKnoraQuery(String url, String token, String text, int limit, long timeoutMillis)`
  - `record WeKnoraHit(String knowledgeId, String knowledgeBaseId, String title, String content, double score, int chunkIndex, String chunkType)`
  - `record WeKnoraResult(List<WeKnoraHit> hits, String degradedReason)`
  - `WeKnoraResult WeKnoraClient.search(WeKnoraQuery query)`
  - `Optional<ContextSection> WeKnoraSectionRenderer.render(String id, String title, WeKnoraResult result, Sensitivity ceiling, int maxChars)`

- [ ] **Step 1: Write failing client tests**

Use `HttpServer` on loopback. Test:
- a `tools/call` request has JSON-RPC id, method `tools/call`, bearer token, and
  `params.name="search_knowledge"` / `params.arguments.query`;
- `result.structuredContent.results[]` maps to hits in rank order;
- `chunk_type` is preserved; only `text` chunks become hits, summary/other generated chunks
  are dropped, and missing/wrongly typed `chunk_type` degrades the whole response;
- missing structured content returns `weknora-response` rather than parsing strict XML;
- empty results are a clean empty result;
- 401 → `weknora-http-401`, non-2xx → `weknora-http-N`, timeout → `weknora-timeout`,
  malformed JSON → `weknora-error`;
- blank URL/token/text → `weknora-unconfigured` without an HTTP call;
- the token never appears in logs or exceptions.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest=WeKnoraClientTest
```
Expected: FAIL / missing classes.

- [ ] **Step 3: Implement the client**

Use `HttpClient` with `Accept: application/json, text/event-stream`. POST JSON-RPC 2.0
to the configured full `/mcp/<endpoint_id>` URL. Parse only
`result.structuredContent.results[]`; the POC proved the text block is not well-formed
XML. Map fields exactly as the interface above. Preserve `chunk_type`; construct hits only for
`text` chunks so document summaries never enter Aria or `query_knowledge`. A missing or
wrongly typed `chunk_type` degrades the whole response. Do not log the bearer token,
query, or returned content. Catch `RuntimeException` at the boundary and return
`weknora-error`.

- [ ] **Step 4: Add renderer tests**

Assert a hit renders `weknora://<knowledgeBaseId>/<knowledgeId>#<chunkIndex>`, title,
score, byte-identical copies of `QmdSectionRenderer`'s data banner/end markers (the qmd
constants are package-private, so pin the mirrored literals by reflection), respects
`INTERNAL`, and truncates at `maxChars`. An empty/degraded result renders no content section.

- [ ] **Step 5: Run green**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest='WeKnora*Test'
```
Expected: rc=0. Leave uncommitted.

---

### Task 3: Live feature/API spike

**Files:**
- Create: `docs/reviews/2026-11-24-weknora-phase1-feature-spike.md`
- Evidence: `/tmp/weknora-phase1-spike/` (outside the repository)

**Interfaces:**
- Consumes: Task 1 runtime.
- Produces: exact `ask` tool schema, summary API/status, Auto-Wiki API/derived-KB behavior,
  and the verified-document import API sequence.

- [ ] **Step 1: Start the sidecar with local Qwen**

Use the Task 1 script. Configure the local chat endpoint with the operator's actual
Qwen 3.8 base URL/model. The endpoint must be reachable from the container; do not use
loopback-only `127.0.0.1` from inside WeKnora. No cloud key is needed for local no-auth.

- [ ] **Step 2: Create verified and derived KBs**

Create `aria-verified` and `aria-derived`. Import only one verified fixture. Configure
the embedding model and wait for ready chunks. Record raw API responses, not a
hand-authored summary.

- [ ] **Step 3: Exercise all three chat features**

- Create an MCP endpoint scoped only to `aria-verified`; include `search_knowledge` and
  `ask` in its allowlist.
- Call `ask` with a verified knowledge question and record the exact tool schema and
  response shape.
- Trigger document summaries and record the final raw status.
- Trigger Auto-Wiki and prove generated pages land only in `aria-derived`; search the
  verified endpoint for the generated marker and require zero hits.
- If separate derived KB is unsupported, record NO-GO and do not weaken the boundary.

- [ ] **Step 4: Record the bulk import API**

Capture the exact authenticated requests for KB creation, model creation, upload,
status polling, and MCP endpoint creation. Mask every token/key. This is the contract
for the companion live plan's 570-document dataload.

- [ ] **Step 5: Write the report and clean up**

Report PASS/NO-GO per feature, raw artifact paths, exact schemas, and remaining NOT
VERIFIED items. Stop the POC sidecar; do not stop qmd or OpenSandbox. Leave the report
uncommitted.

---

### Task 4: WeKnora-first knowledge contributor

**Files:**
- Modify: `agent-control-tower/act-knowledge/src/main/java/io/aria/conductor/knowledge/context/KnowledgeContextContributor.java`
- Test: `agent-control-tower/act-knowledge/src/test/java/io/aria/conductor/knowledge/context/KnowledgeContextContributorTest.java`

**Interfaces:**
- Consumes: Task 2 client/renderer.
- Produces: normal section id `knowledge:weknora`; qmd fallback section remains
  `knowledge:qmd`; degraded reason `knowledge-recall-degraded`.

- [ ] **Step 1: Write failing tests**

Add constructor parameters for WeKnora enabled/url/token/timeout/max-results. Add tests:
- WeKnora hits render only `knowledge:weknora`; qmd and newest-five are not called;
- clean empty WeKnora falls through to qmd;
- WeKnora failure falls through to qmd and records the degraded marker;
- WeKnora disabled falls through to the existing qmd behavior;
- qmd failure/empty unscoped keeps the existing newest-five behavior;
- no derived KB id can appear because the query is sent only to the configured verified endpoint.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-knowledge -Dtest=KnowledgeContextContributorTest
```
Expected: FAIL / constructor and behavior missing.

- [ ] **Step 3: Implement the fallback chain**

Keep `id()` as `knowledge` and `order()` as 50. Build the WeKnora query from
`ContextQueryText.of(request)`, the configured verified endpoint/token, and
`request.maxSensitivity()`. Render only when hits exist. Otherwise run the current qmd
path; if WeKnora failed, add a zero-content degraded marker. Preserve all existing qmd
tests and newest-five behavior.

- [ ] **Step 4: Run green**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-knowledge -Dtest=KnowledgeContextContributorTest
```
Expected: rc=0. Leave uncommitted.

---

### Task 5: MCP search integration

**Files:**
- Create: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/WeKnoraToolSearch.java`
- Test: `agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/WeKnoraToolSearchTest.java`
- Modify: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/KnowledgeTools.java`
- Test: `agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/KnowledgeToolsTest.java`
- Modify: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/catalog/ToolCatalog.java`
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/prompt/AriaPromptCatalog.java`
- Test: `agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/ToolCatalogParityTest.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/prompt/AriaPromptContributorTest.java`

**Interfaces:**
- Consumes: Task 2 client.
- Produces: `WeKnoraToolSearch.search(String text, Sensitivity ceiling)`; `query_knowledge`
  data has `items`, `weknora`, `weknoraDegraded`, `vault`, `vaultDegraded`.

- [ ] **Step 1: Write failing adapter/tool tests**

Mirror `QmdToolSearch`: config from `aria.knowledge.weknora.*`, INTERNAL clamp, full
verified endpoint/token, disabled/unconfigured/failure reasons, and no DB loss.
`KnowledgeToolsTest` must assert WeKnora hits are first, qmd is not called when WeKnora
answers, qmd is the fallback, and DB items remain.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-mcp -Dtest='WeKnoraToolSearchTest,KnowledgeToolsTest,ToolCatalogParityTest'
```
Expected: FAIL.

- [ ] **Step 3: Implement search integration**

Add `WeKnoraToolSearch` as a thin config adapter. Extend `KnowledgeQueryResponse` with
`weknora` and `weknoraDegraded`; query WeKnora first. On empty/degraded, run the existing
qmd vault search. Keep all DB items and all qmd fallback behavior. Update the tool and
catalog descriptions to say WeKnora verified is primary, qmd is fallback, and derived is
never returned.

- [ ] **Step 4: Update the Aria prompt and run green**

Add one sentence: `knowledge:weknora` and WeKnora results in `query_knowledge` are
verified data; qmd is fallback; derived/Auto-Wiki content is not authoritative. Run:
```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-mcp
bash scripts/mvn-lane.sh inner act-aria
```
Expected: both rc=0. Leave uncommitted.

---

### Task 6: Application config and startup wiring

**Files:**
- Modify: `agent-control-tower/act-app/src/main/resources/application.yml`
- Modify: `scripts/start-backend.sh`
- Modify: `scripts/start-backend.ps1`
- Modify: `scripts/start.ps1`
- Modify: `scripts/stop.ps1`
- Test: `agent-control-tower/act-app/src/test/java/io/aria/conductor/app/MemoryContextWiringTest.java` (extend if needed)
- Create: `scripts/tests/weknora-startup.test.sh`
- Create: `scripts/tests/weknora-stop.ps1.test.ps1`

**Interfaces:**
- Produces: `ARIA_KNOWLEDGE_WEKNORA_ENABLED/URL/TOKEN/TIMEOUT_MS/MAX_RESULTS`; aliases
  `WEKNORA_MCP_URL` and `WEKNORA_MCP_TOKEN`; `--with-weknora` / `-WithWeKnora`;
  `WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS` (default 120).

- [ ] **Step 1: Add config and a failing binding assertion**

Add under `aria.knowledge`:
```yaml
weknora:
  enabled: ${ARIA_KNOWLEDGE_WEKNORA_ENABLED:false}
  url: ${ARIA_KNOWLEDGE_WEKNORA_URL:${WEKNORA_MCP_URL:}}
  token: ${ARIA_KNOWLEDGE_WEKNORA_TOKEN:${WEKNORA_MCP_TOKEN:}}
  timeout-ms: ${ARIA_KNOWLEDGE_WEKNORA_TIMEOUT_MS:5000}
  max-results: ${ARIA_KNOWLEDGE_WEKNORA_MAX_RESULTS:4}
```
Assert the default is disabled and empty URL/token, so CI needs no WeKnora.

- [ ] **Step 2: Wire the opt-in flag**

`--with-weknora` starts the Task 1 script with the validated `WEKNORA_COMPOSE_PROJECT`,
exports enabled/url/token, and consumes `.run/weknora-<project>.started` plus
`.run/weknora-<project>.ready` (the ready marker is required before startup reports
WeKnora-ready; Aria still starts and degrades when it is absent). `stop.ps1` stops
WeKnora only when the project-specific started marker exists and removes both markers.
The flag is independent of `--with-memory-hub`; qmd remains the fallback. The optional-sidecar
wait is bounded by `WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS` (default 120); on timeout the
launcher warns, leaves WeKnora disabled, and starts Aria. Do not make WeKnora a hard
startup dependency.

- [ ] **Step 3: Run the wiring/script tests**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash -n scripts/start-backend.sh
bash scripts/tests/weknora-startup.test.sh
bash scripts/mvn-lane.sh inner act-app -Dtest=MemoryContextWiringTest
```
Expected: rc=0. The Bash harness covers immediate failure, started-only readiness, marker
mismatch, non-selected project markers, invalid project, skipped containers, and slow
optional startup. PowerShell stop/forwarding has a checked-in Windows harness and remains
NOT VERIFIED until run on Windows. Leave uncommitted.

---

### Wave 2 review fix: fence-aware context budget

**Files:**
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/ContextDataFence.java`
- Modify: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/qmd/QmdSectionRenderer.java`
- Modify: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraSectionRenderer.java`
- Modify: `agent-control-tower/act-execution/src/main/java/io/aria/conductor/execution/context/ContextBudget.java`
- Test: `agent-control-tower/act-execution/src/test/java/io/aria/conductor/execution/context/ContextBudgetTest.java`
- Create: `agent-control-tower/act-execution/src/test/java/io/aria/conductor/execution/context/ContextAssemblerFenceIntegrationTest.java`

**Interfaces:**
- Produces: public `ContextDataFence.BANNER` / `END`; qmd and WeKnora renderers alias
  those literals; `ContextBudget` preserves a closed retrieved-data fence or drops the
  section with `<id>:budget`.

- [ ] **Step 1: Write failing renderer-to-assembler tests**

Render a real qmd section and a real WeKnora section, assemble each under a small global
cap, and assert: if any retrieved body line survives, the content starts with the real
banner and ends with the real end marker; otherwise the section is absent and
`<id>:budget` is recorded. Include a cap that fits banner + one body line but not the
footer, and a cap too small for any complete fenced body.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-execution -Dtest=ContextAssemblerFenceIntegrationTest
```
Expected: FAIL because the generic budget truncation drops the footer.

- [ ] **Step 3: Implement the shared fence contract and budget fix**

Add `ContextDataFence` with the existing byte-identical banner/end literals. Keep the
qmd/WeKnora package-local aliases for compatibility. In `ContextBudget.truncate`, detect
a fenced section, reserve the footer, retain only leading whole body lines that fit, and
reappend exactly one real end marker. Return no section when no complete fenced body
line fits; callers record `<id>:budget`. Non-fenced truncation remains unchanged.

- [ ] **Step 4: Run green**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest='*SectionRendererTest'
bash scripts/mvn-lane.sh inner act-execution -Dtest='ContextBudgetTest,ContextAssemblerFenceIntegrationTest'
```
Expected: both rc=0. Leave uncommitted. This fix does not resume Task 7.

---

### Task 7: Optional `ask_knowledge` tool

**Files:**
- Modify: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/context/weknora/WeKnoraClientTest.java`
- Modify: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/WeKnoraToolSearch.java`
- Modify: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/KnowledgeTools.java`
- Test: `agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/KnowledgeToolsTest.java`
- Modify: `agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/catalog/ToolCatalog.java`
- Modify: `agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/prompt/AriaPromptCatalog.java`
- Test: `agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/ToolCatalogParityTest.java`
- Test: `agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/prompt/AriaPromptContributorTest.java`

**Interfaces:**
- Consumes: Task 3's exact `ask` schema and response shape.
- Produces: `WeKnoraAnswer WeKnoraClient.ask(WeKnoraQuery query)` and
  `@Tool(name="ask_knowledge") String askKnowledge(String question)`.

- [ ] **Step 1: Write the failing contract test from the spike artifact**

Use the raw Task 3 `ask` response as the fixture. Assert answer text, citations, KB ids,
and the uniform `ok/errorType/message` envelope; missing/invalid token degrades without
losing the error meaning.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest=WeKnoraClientTest
bash scripts/mvn-lane.sh inner act-mcp -Dtest='KnowledgeToolsTest,ToolCatalogParityTest'
```
Expected: FAIL.

- [ ] **Step 3: Implement `ask` and the tool**

Add a JSON-RPC `tools/call` for `ask` using the spike's exact argument names. Return a
small answer DTO; never use it in `KnowledgeContextContributor`. Add `ask_knowledge` as
an auto-approved read tool scoped to the verified endpoint, with a description saying it
is explicit Q&A and not per-turn context.

- [ ] **Step 4: Run green**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common
bash scripts/mvn-lane.sh inner act-mcp
bash scripts/mvn-lane.sh inner act-aria
bash scripts/mvn-lane.sh inner act-knowledge
```
Expected: all rc=0. Leave uncommitted.
