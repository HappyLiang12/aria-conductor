# WeKnora Phase 1 POC — runtime go/no-go (2026-11-24)

Plan: `docs/superpowers/plans/2026-11-24-weknora-phase1-poc.md`
Spec: `docs/superpowers/specs/2026-11-24-memory-knowledge-hub-design.md` (§5.3, §5.9, §10, §11, §12)

**Decision: GO for the WeKnora Phase 1 read path — `WeKnoraKnowledgeContextContributor` over `search_knowledge` — on the Docker/Podman Compose runtime. This GO does not cover `ask`, automatic summaries or Auto-Wiki (NOT VERIFIED; see §6). WeKnora Lite remains NOT VERIFIED at runtime and is not the Phase 1 target on this host.**

Scope note: this track is verification only. Track B modified no Aria Java, config, startup script or
repository code; this report is the only repository artifact produced by the POC run (the plan and spec
pre-date it). The worktree also carries unrelated Track A edits (`act-mcp/**`, `act-aria/**`,
`act-common/**`, `act-knowledge/**`, `application.yml`, `scripts/qmd-runtime/**`); none reference WeKnora,
and `git diff` contains zero `weknora` matches. HEAD is unchanged at `6870d90f` and this report is
untracked. Everything ran from `/tmp/weknora-poc` and disposed containers/volumes.

Evidence rule used below: a value is stated as observed only when a saved artifact contains it. Values that
exist only in a hand-authored summary, or that were never captured, are marked **NOT VERIFIED**.

---

## 1. Host prerequisites and mode choice

`/tmp/weknora-poc/preflight.txt` (8 lines; first line `Tue Nov 24 13:54:19 UTC 2026`):

| Tool | Observed (artifact) | Consequence |
| --- | --- | --- |
| go | `go: MISSING` | Lite native build impossible (v0.9.0 `go.mod:3` declares `go 1.26.0`) |
| node | `v20.20.2` | below the Node 22+ named by the plan (`plan:9`). The repo's `frontend/package.json` has no `engines` field, so this is a plan-level prerequisite, not a repo-declared one |
| pnpm | `9.15.9` | present |
| podman | `podman version 6.2.0`; `podman: running` | Compose is available. The VM arch, CPU and memory (previously stated as "linux/arm64, libkrun, 4 CPU / 8 GiB") are **NOT VERIFIED**: `preflight.txt` does not contain them, and `podman machine inspect` exposes no CPU/memory fields here |
| docker | `docker: MISSING` | `podman compose` is the entry point; the provider is `/Users/happy/.local/bin/docker-compose` (`start.log:1`), version `v5.7.1` confirmed at review time |
| podman machine | not captured in `preflight.txt` | `podman-machine-default` running was confirmed at review time via `podman machine inspect` (name/state/user-mode networking), but no POC artifact records it — **NOT VERIFIED at run time** |

The plan's Task 1 Step 1 also asked for `podman info`; that output was not saved. The preflight is a
summary, not the full capture.

Upstream: `mode.txt` records the clone at tag `v0.9.0`, commit
`f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7`. The commit message/date ("docs: finalize v0.9.0 release
notes…", 2026-10-29) comes from a review-time `git log -1` in the clone, not from a POC artifact.

Why Compose (`/tmp/weknora-poc/mode.txt`):

1. No Go toolchain and Node 20 (not 22) on the host → a Lite build would need a containerised Go/Node
   toolchain, which is not a "local build without global installs". The upstream `Makefile` `build-lite`
   target always runs a host `go build`; only the frontend step is skippable (`SKIP_FRONTEND=1`).
2. The v0.9.0 GitHub release has **no assets**. No POC artifact saved the release response; a review-time
   `gh api repos/Tencent/WeKnora/releases/tags/v0.9.0` returned `{"assets":0,"tag":"v0.9.0"}`, so there is
   no prebuilt Lite binary to run.
3. The services the POC ran — `wechatopenai/weknora-app:v0.9.0`,
   `wechatopenai/weknora-docreader:v0.9.0`, `paradedb/paradedb:v0.25.11-pg17`, `redis:7.0-alpine`, plus a
   disposable `ollama/ollama:0.12.11` — all ran on this arm64 host (`containers_before_cleanup.txt`).
   `mode.txt` also asserts `weknora-ui:v0.9.0` and the others expose `linux/arm64` manifests, but the
   `podman manifest inspect` output was not saved; that explicit multi-arch check is **NOT VERIFIED**.

## 2. Start commands

```bash
cd /tmp/weknora-poc/WeKnora
cp .env.example .env                    # observed mode 0600; POC-only values
podman compose -p weknora-poc pull app docreader
podman compose -p weknora-poc \
  -f docker-compose.yml -f /tmp/weknora-poc/compose.override.yml up -d app ollama
```

`pull.log` records the app and docreader pulls; `start.log` shows redis and postgres already `Running`
and app/docreader recreated. The compose provider line is recorded in `start.log:1`; the exact argument
list is reflected in `compose.override.yml` and the container transitions, not in a shell-history capture.

POC-only `.env` deltas (values, not secrets; `WeKnora/.env` is mode 0600):
`WEKNORA_VERSION=v0.9.0`, `APP_PORT=18088` (8080 is taken by the Aria backend), `TZ=UTC`,
`GIN_MODE=debug`, `OLLAMA_BASE_URL=http://weknora-poc-ollama:11434`,
`SSRF_WHITELIST_EXTRA=weknora-poc-ollama`,
`WEKNORA_BOOTSTRAP_SYSTEM_ADMIN_EMAIL=poc-admin@weknora.local`.

The bootstrap account was configured before the account existed (`register.json` shows the user created at
`14:02:42Z` with `is_system_admin:false`). No artifact captures the bootstrap log, so the previous "only
warned" claim is **NOT VERIFIED**. The tenant **owner** role was sufficient for every step
(`login.json`).

`/tmp/weknora-poc/compose.override.yml` exists for two runtime problems:

- The upstream bind mount `docker-compose.yml:58` (`./config/config.yaml:/app/config/config.yaml`) is
  dropped with `volumes: !reset`. `compose.override.yml` records that the podman machine does not share
  the host `/tmp`, so compose could not resolve the mount; the specific
  `crun: mount … Not a directory` text was not saved, so that error string is **NOT VERIFIED**. The image
  ships `/app/config/config.yaml` (`docker/Dockerfile.app:154`
  `COPY --from=builder /app/config ./config`), and config discovery reads it through
  `viper.AddConfigPath("./config")` at `internal/config/config.go:549` — not the
  `viper.AddConfigPath(".")` at line 548, which is not the path that finds the shipped file. The
  operational conclusion (drop the mount) is supported by `start.log` showing the app healthy without it.
- A disposable `ollama/ollama:0.12.11` container is added on the compose network for the embedding model
  (`compose.override.yml`; `containers_before_cleanup.txt`), so no host daemon or user model store is
  touched.

## 3. Health

```
$ curl -fsS --retry 30 --retry-delay 2 http://127.0.0.1:18088/health
{"status":"ok"}
```

`health.txt` contains exactly the body `{"status":"ok"}` and nothing else. The HTTP status code was not
captured (`curl` had no `-w '%{http_code}'`), so "HTTP 200" is **NOT VERIFIED**; `-fsS` would have failed
on a non-2xx response, which is the only support for it.

The container snapshot is from cleanup time (`containers_before_cleanup.txt`, saved 22:06), not from the
health check: `WeKnora-app`, `WeKnora-docreader` and `WeKnora-postgres` `(healthy)`, `WeKnora-redis Up`,
`weknora-poc-ollama Up`.

## 4. Ingest one verified document

Raw API artifacts: `upload.json`, `chunks.json`, `model.json`, `kb.json`, `ingest_status.txt`.
`ingest.json` is **not** raw API output: it is a hand-authored summary written at 22:06 (after cleanup)
containing prose values. It is cited only where it agrees with a raw artifact; where it is the sole
source, the row is marked **NOT VERIFIED**.

| Item | Value and artifact |
| --- | --- |
| Source | `/Users/happy/aria-memory-vault/knowledge/verified/projects/aria-conductor/project-build-configuration-76fab265.md` — 1340 bytes, `md5 6f46d1a335fa896445ad5e6ed865a781`, mtime `Nov 24 13:04` (before the POC); hash matches `upload.json` `file_hash` |
| Workspace (tenant) | `10000` (`poc-admin's Workspace`, role `owner`) — `login.json` |
| Knowledge base | `cd07009c-2ec5-440f-8c23-2aa342c5236f` (`aria-conductor-verified-poc`) — `kb.json` |
| Embedding model | `53246c86-502f-4300-a2a1-3a0dd36c4c71`, `Embedding`, `source=local`, `nomic-embed-text`, dim 768 — `model.json` |
| Embedding model status | **NOT VERIFIED.** `model.json` (raw creation response, 14:03:36Z) says `"status":"downloading"`. No artifact records `active`. Semantic retrieval later succeeded, which shows the model became usable, but the word `active` comes only from the hand-authored `ingest.json` |
| Document id | `de1195d7-fc48-4e75-a3e3-93d58e83549b` — `upload.json` |
| Folder | `verified/projects/aria-conductor` (`folder_path`) — `upload.json` |
| File hash | `6f46d1a335fa896445ad5e6ed865a781` — `upload.json` |
| `parse_status` / `enable_status` | Creation response was `pending` / `disabled` (`upload.json`); the final poll `ingest_status.txt` ends `2 completed enabled` |
| `processed_at` | **NOT VERIFIED.** `upload.json` has `"processed_at":null`; no artifact contains `processed_at` or any `14:03:58` timestamp. `chunks.json` objects are timestamped `2026-11-24T14:03:55.517Z`. The previously reported `processed_at` value and "~3 s" duration are unsupported and are removed |
| Chunks | 3 (`chunks.json` `total:3`), `seq_id` 100000002–100000004, every one `index_status=ready` |
| `summary_status` | **NOT VERIFIED.** The raw creation response says `"summary_status":"none"` (`upload.json`); only the hand-authored `ingest.json` says `failed`. No raw final document-status snapshot was captured |

Index settings (`kb.json`): `vector_enabled=true`, `keyword_enabled=true`, `wiki_enabled=false`,
`graph_enabled=false` (wiki/graph were left off so no chat model or graph store was needed for this POC).

Ingest success itself is proven by `ingest_status.txt` (`completed enabled`), `chunks.json` (3 ready
chunks) and retrieval returning chunk index 2. The three data gaps above are evidence gaps, not ingest
failures, and must not be cited as observed Phase 1 values.

## 5. Workspace-scoped MCP endpoint

Evidence: `/tmp/weknora-poc/mcp.txt`, `/tmp/weknora-poc/mcp_endpoint.json` (mode 0600, not reproduced here).

```
POST /api/v1/mcp-endpoints
response body (mcp_endpoint.json):
  id 13c42370-1ed3-4c80-bc89-d1cdf8ee071f
  path /mcp/13c42370-1ed3-4c80-bc89-d1cdf8ee071f
  name aria-conductor-readonly-poc
  knowledge_base_ids ["cd07009c-…"]
  tools ["search_knowledge","list_documents","read_document"]
  token_hint mcp_y_…
  rate_limit_per_minute 60
```

The HTTP status of this call was not captured (the artifact is the response body only), so the previously
asserted `201` is **NOT VERIFIED**; `curl -fsS` would fail on a non-2xx.

Bearer token: 47 chars, returned in the creation response and stored only in
`/tmp/weknora-poc/mcp_token.txt` (0600).
Masked in this report as `mcp_y_…`; no real token or key appears in this file (checked against the
bearer token, the endpoint token, the login access/refresh tokens and the POC password).

### 5.1 Handshake

`POST /mcp/<endpoint_id>` with `Authorization: Bearer <token>`, `Content-Type: application/json`,
`Accept: application/json, text/event-stream`:

```
initialize  → HTTP 200 application/json
  mcp_init_headers.txt: HTTP/1.1 200 OK, Content-Type: application/json, Content-Length: 574
  mcp_init.json: {"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"weknora","version":"1.0.0"}}
tools/list  → HTTP 200 application/json, 3 tools: list_documents, read_document, search_knowledge
```

This is a real MCP handshake, not an HTML page or a 404. `GET /mcp/<id>` with the token returns
`200 text/event-stream` and holds the stream open (4 s read timeout, 0 bytes) — the Streamable HTTP SSE
channel, stateless (`internal/mcpserver/server.go:117-120`, `server.WithStateLess(true)`).

Auth negatives: POST without a token → `401 application/json {"error":"unauthorized: missing bearer token"}`
(`mcp_noauth.json`); POST with a bad token → `401 application/json {"error":"unauthorized: invalid token"}`
(`mcp_badtoken.json`); GET an unknown endpoint without a token → `401` (`mcp.txt`).

`tools/list` returns 3 tools while `tools_catalog.json` defines 12 and marks 9 as `default_tools`
(`list_knowledge_bases`, `search_knowledge`, `grep_chunks`, `list_documents`, `read_document`, `ask`,
`wiki_search`, `wiki_read_page`, `wiki_index`). The endpoint's 3-tool allowlist therefore filters
`tools/list`. No `tools/call` to a non-allowed tool was attempted, so call-time allowlist enforcement is
**NOT VERIFIED** (see §6).

### 5.2 Query result payload — `structuredContent` plus a raw text block

`tools/call` → `search_knowledge` with `{"query":"What Maven command runs the full unit test tier?","limit":5}`
produced the captured result (`mcp_query.json`); `mcp.txt` records `http=200` for the timed runs
(`run1`–`run3`). The JSON-RPC result has **two** representations, and both must be accounted for:

1. **`result.structuredContent`** — a JSON object with `count`, `mode`, `requested_mode`, `kb_counts`,
   `knowledge_base_ids`, `queries`, `query`, `display_type`, `results[]`. Each `results[]` element has
   `chunk_id`, `chunk_index`, `chunk_type`, `content`, `knowledge_base_id`, `knowledge_base_type`,
   `knowledge_id`, `knowledge_metadata`, `knowledge_title`, `match_snippet`, `match_type`, `query_type`,
   `result_index`, `score`, `source_query` (`mcp_query.json`, `mcp_semantic.json`). Rank 1 is
   `chunk_id 0eeff7d9-0ccd-4cff-823b-7506f1fc8de4`, `chunk_index 2`,
   `knowledge_id de1195d7-fc48-4e75-a3e3-93d58e83549b`, title
   `project-build-configuration-76fab265.md`, `score 0.5907745355664182`, `mode "hybrid"`.
2. **`result.content[0]`** — a single `type:"text"` block whose text starts
   `<search_results count="3" mode="hybrid">` and contains `<chunk …><match_snippet>…</match_snippet><content>…</content></chunk>`.

**The text block is not well-formed XML.** In the captured payload, `<match_snippet>` escapes `&&` as
`&amp;&amp;`, while `<content>` contains raw `&&` (`cd agent-control-tower/act-dashboard && pnpm build`).
A read-only parse of the `mcp_query.json` text block rejects it: Python's stdlib `ET.fromstring` fails with
`ParseError: not well-formed (invalid token): line 11, column 41`. Raw `&` is invalid XML for any
conforming parser, so a Java `DocumentBuilder`/JAXB parse would fail the same way. The Phase 1 client must
therefore not be specified as "parse the `<chunk>` text".

Rank-1 content (the Maven build section):

```
Maven构建:
- `mvn clean install -DskipTests`: 安装依赖并跳过测试
- `mvn spring-boot:run`: 启动后端服务
- `mvn test`: 运行Java测试
```

Semantic-only (`"mode":"semantic"`, query `如何运行 Java 单元测试`) returns the same chunk at rank 1
(`chunk_index 2`, `score 0.5472096358420904`); ranks 2-3 are chunks 0 and 1 of the **same** document
(`knowledge_id de1195d7-…`). `kb_counts` shows all 3 hits from the single ingested knowledge base, so this
proves the vector/embedding path works but cannot distinguish real ranking from a one-document corpus
(see §6). Latency for three identical hybrid calls: `0.213867 s`, `0.038778 s`, `0.211056 s` (`mcp.txt`).

### 5.3 Quality check against the plan's marker — NOT MET, for a fixture reason

The plan says to check whether the answer text contains `mvn clean test -Dspring.profiles.active=h2`
(`plan:147-152`). That string is **absent from the mandated fixture**: `grep -c
"spring.profiles.active" project-build-configuration-76fab265.md` → `0`; the Maven lines it contains are
only `mvn clean install -DskipTests`, `mvn spring-boot:run`, `mvn test` (lines 31–33 of the file). The
retrieval is correct; the acceptance marker cannot be satisfied by this document. Verified instead: the
rank-1 chunk is exactly the Maven build section, and the returned text contains `mvn test`. This is a
plan/fixture defect, not a retrieval failure, and it does not suppress the separate transport/retrieval
evidence in §5.1–§5.2. The plan/fixture pair should be corrected (see §8).

## 6. What this proves and what it does not

Proven at runtime:

- WeKnora v0.9.0 runs from the published Compose images on this arm64 host; the `/health` body is
  `{"status":"ok"}`.
- A verified vault Markdown file is ingested, chunked (3 chunks) and embedded with a local model: the final
  poll is `completed enabled`, all 3 chunks are `index_status=ready`, and retrieval returns chunk 2.
  Ingest duration is **not** claimed (no artifact records it).
- `/api/v1/mcp-endpoints` returns a workspace-scoped, KB-scoped, tool-allowlisted endpoint with a bearer
  token, and `/mcp/<endpoint_id>` answers a genuine MCP `initialize` / `tools/list` / `tools/call`.
- Retrieval through that route returns the right passage in hybrid and semantic modes, with correct
  rank-1 chunk ids, titles and scores.
- Missing and invalid bearer tokens are rejected with 401; the 3-of-9 `default_tools` list shows the
  allowlist is applied to `tools/list`.

NOT VERIFIED (state explicitly, do not treat as passing):

- **WeKnora Lite at runtime** — no binary asset and no Go/Node 22 on the host. The §12 claim that Lite
  registers the same `/mcp/:endpoint_id` route stays code-level evidence only
  (`internal/router/routes_mcp_endpoint.go:31-47`, `internal/router/router.go:195,329`).
- `ask` (synthesised answer with citations), automatic summaries and Auto-Wiki — no chat-model artifact
  was captured and the final `summary_status` is **NOT VERIFIED**; `ask`/summaries were not exercised.
- RBAC beyond owner (Viewer-scoped endpoint), multi-KB scope, token rotation, restart persistence.
  (`restart.log` shows the app recreated before the ingest, so it cannot support a persistence claim.)
- A real Aria Java client call; the calls above were curl against the documented JSON-RPC surface.
- Lite's single-workspace vs. the standard edition's multi-tenant model.
- **Call-time tool-allowlist enforcement** — no `tools/call` to a non-allowed tool (e.g. `ask`,
  `grep_chunks`) was attempted.
- **Retrieval ranking with more than one document in scope** — the corpus is one file; semantic ranks 2-3
  are sibling chunks of that file, so rank-1 correctness cannot distinguish ranking quality from a
  single-document corpus.
- **Ingest data fields** `processed_at`, final `summary_status` and embedding model `status:"active"` —
  absent from, or contradicted by, the raw artifacts (§4).
- **HTTP status codes** for `/health` and `POST /api/v1/mcp-endpoints` — bodies only (§3, §5).
- **Host/VM details** `linux/arm64` / libkrun / 4 CPU / 8 GiB, the `podman manifest inspect` output, the
  bootstrap "only warned" log line, and the `POST /api/v1/models` SSRF-rejection error text — no artifacts
  (§1, §2).
- **Cleanup execution details** — `podman volume rm weknora-poc_data-files` is not in `cleanup.log`, and no
  post-cleanup `podman ps`/`volume ls` artifact was saved; the end state was confirmed at review time
  (§9). Removal of the cached images is not claimed.
- Host Ollama model store "never written" — **INFERRED** from the disposable `weknora-poc-ollama`
  container and its `ollama-models` volume, not directly observed.

## 7. Go/no-go

**GO — `WeKnoraKnowledgeContextContributor` over `search_knowledge` on the Compose runtime.**

Basis, separated by question:

- **Transport/retrieval: GO.** The seam that could have killed the design (a fake/404 HTML MCP route) is
  real: JSON-RPC `initialize` (`protocolVersion 2025-06-18`, `serverInfo.weknora 1.0.0`), `tools/list`
  returning exactly the three configured tools, 401 for missing/invalid bearer tokens, a real
  `text/event-stream` GET, and hybrid + semantic retrieval returning the correct Maven chunk at rank 1
  with 0.04–0.21 s latency. This evidence is independent of the fixture marker.
- **Fixture/marker: NOT MET, plan defect.** The mandated marker string is absent from the fixture
  (`grep -c` → 0; `mvn` lines 31–33), while retrieval returned exactly the section the query targets. The
  report does not substitute a passing assertion; §8 tells the plan owner how to fix the fixture.
- **Ingest data quality: partly NOT VERIFIED.** Ingest success is proven, but `processed_at`, the final
  `summary_status` and the embedding model's `active` status are not in the raw artifacts. They are
  reported as NOT VERIFIED in §4, not as passes.

Compose is also the only mode this host can run today, which matches spec §11 open decision 3 ("build Lite
from source or use Compose") resolved in favour of Compose. Spec §10 makes Auto-Wiki part of Phase 1, so
the scope exclusion above matters: this POC did not verify it.

Concerns that must be carried into Phase 1:

1. **Operational weight.** The Compose runtime runs app + docreader + Postgres (paradedb pg17) + Redis; a containerised
   Ollama adds an embedding model (~275 MB). This is much heavier than qmd's single container. It must stay
   an optional sidecar per §5.9, never a hard startup dependency.
2. **A chat model is required for the `ask`/summary/wiki surface.** The retrieval path only needs an
   embedding model; the Aria contributor only needs `search_knowledge`, so Phase 1 can ship without one.
   This POC configured no chat model and did not exercise summaries/`ask`; the final `summary_status` is
   **NOT VERIFIED**, so "ingest will log `failed`" is not a captured fact.
3. **Containerised embedding host needs an SSRF allowlist entry.** `SSRF_WHITELIST_EXTRA` is the documented
   env (`internal/utils/security.go:985-1015`), and `model.json` records the model created with
   `"base_url":"http://weknora-poc-ollama:11434"` (a successful creation response). The specific
   `POST /api/v1/models` rejection text was not captured, so the "rejected until set" sequence is
   **NOT VERIFIED**; the operational instruction stands.
4. **The upstream bind mount of `config/config.yaml` breaks on podman-machine (no host `/tmp` share).** For
   a real install outside `/tmp` this is likely moot, but the start script must not assume host `/tmp` is
   visible inside the podman VM.
5. **The `tools/call` result is JSON-first, not XML.** It carries `result.structuredContent` (a JSON object
   with `results[]`) **and** a `result.content[0].text` block. The text block is not well-formed XML:
   `<match_snippet>` escapes `&&` as `&amp;&amp;` while `<content>` contains raw `&&`, so a strict XML/JAXB
   parse would fail. The client must consume `structuredContent.results[]`; if it ever parses text, it must use
   entity-tolerant extraction. Per the Phase 0 ruling, retrieved text must still be fenced as data, never
   as instructions.

## 8. Phase 1 implementation plan (proposal, not implemented)

Env contract: spec §5.9 names `WEKNORA_MCP_URL` (full endpoint URL incl. `/mcp/<endpoint_id>`) and
`WEKNORA_MCP_TOKEN` (the endpoint bearer token). §5.9 specifies **no** timeout variable, so the previous
`WEKNORA_MCP_TIMEOUT_MS` is removed. The adjacent qmd settings are properties `aria.memory.qmd.*` /
`aria.knowledge.qmd.*` bound to `ARIA_MEMORY_QMD_*` / `ARIA_KNOWLEDGE_QMD_*`
(`application.yml:119-137`, e.g. `aria.knowledge.qmd.timeout-ms` →
`ARIA_KNOWLEDGE_QMD_TIMEOUT_MS`). Proposal: declare `aria.knowledge.weknora.url`, `.token`, `.timeout-ms`
as properties with env overrides (`ARIA_KNOWLEDGE_WEKNORA_URL/TOKEN/TIMEOUT_MS`), and keep §5.9's
`WEKNORA_MCP_URL/TOKEN` as documented aliases. If §5.9's bare names are treated as fixed, record that as an
explicit deviation from the `ARIA_*` convention rather than inventing a third scheme. Aria starts without
them and degrades.

1. `WeKnoraMcpClient` (act-common, next to `QmdClient` at
   `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/qmd/QmdClient.java`):
   JSON-RPC 2.0 over
   `POST WEKNORA_MCP_URL`, `Accept: application/json, text/event-stream`, one `tools/call` for
   `search_knowledge`. Prefer `result.structuredContent.results[]` and map `knowledge_id` → id,
   `knowledge_title` → title, `score`, `content`. Only when `structuredContent` is absent, fall back to
   entity-tolerant extraction of `result.content[0].text` (never a strict XML parse). Bearer token from
   configuration properties/env only; never logged. `search_knowledge` requires only `query`
   (`mcp_tools.json`: `required:["query"]`; `knowledge_base_ids` is optional because the endpoint is
   already KB-scoped).
2. `WeKnoraKnowledgeContextContributor` (act-knowledge): same section shape as the qmd knowledge
   contributor, degrade code `knowledge-recall-degraded`, fenced data banner/end marker, newest-five
   fallback when the endpoint is unset or the call fails.
3. Startup: the existing qmd runtime is `scripts/qmd-runtime/start-qmd.sh` / `.ps1`; there is no
   `scripts/start-memory-hub.sh`. Add the optional WeKnora profile as a sibling in `scripts/qmd-runtime/`
   (for example `start-weknora.sh` / `.ps1`) reusing that directory's conventions, rather than a new
   top-level `scripts/start-memory-hub.sh`. It should compose up, wait for `/health`, and export the
   configured env vars; no change to `mvn test` or CI.
4. Tests: a stub HTTP server returning the captured result — both `structuredContent` and the
   `<search_results>` text — for the happy path, 401, timeout and empty result. Add a non-allowed-tool
   `tools/call` case (call-time rejection was not tested) and an entity-escaped/malformed text payload
   case. No live WeKnora in CI.
5. Ingest job: upload `knowledge/verified/**` via
   `POST /api/v1/knowledge-bases/:id/knowledge/file` (`internal/router/routes_knowledge.go:73`); `fileName`
   is read at `internal/handler/knowledge.go:362` and the `metadata` form field is parsed as a
   `map[string]string` at `internal/handler/knowledge.go:376`. `upload.json` has `metadata:null` and
   `custom_metadata:{}`, so the POC's observation that the path otherwise survives only in the document
   frontmatter is consistent. Store the vault source path + commit in the request metadata.

Fix the POC marker in the plan: either point the query at a fixture that actually contains
`mvn clean test -Dspring.profiles.active=h2`, or assert on `mvn test`.

## 9. Cleanup and non-interference

```
podman compose -p weknora-poc -f docker-compose.yml -f /tmp/weknora-poc/compose.override.yml down -v
podman volume rm weknora-poc_data-files          # reported by the operator; not in cleanup.log
```

`cleanup.log` records the compose `down -v`: app, ollama, redis, postgres and docreader stopped/removed;
volumes `weknora-poc_docreader-tmp`, `weknora-poc_ollama-models`, `weknora-poc_postgres-data` removed; the
`weknora-poc_WeKnora-network` network removed. It does **not** record
`podman volume rm weknora-poc_data-files`, and no post-cleanup `podman ps` / `podman volume ls` artifact was
saved, so that step is **NOT VERIFIED as executed**.

End state confirmed at review time (read-only `podman volume ls` / `podman ps -a`): no `weknora-poc` volume
remains; only `aria-qmd` and `aria-opensandbox` run, with uptimes that kept increasing (`aria-opensandbox`
Up 23 hours, `aria-qmd` Up 49 minutes versus Up 46 minutes at cleanup), so neither was restarted by this
POC. `containers_before_cleanup.txt` corroborates both were already `Up` before cleanup.

Cached images `wechatopenai/weknora-app:v0.9.0` and `wechatopenai/weknora-docreader:v0.9.0` remain in the
local image store (review-time `podman images`). This report does not claim image removal; "cleaned" here
means containers, volumes and network, not the image cache.

Host `/Users/happy/aria-memory-vault` was not written: the fixture's mtime (`Nov 24 13:04`) predates the
POC and its `md5` is unchanged. The user's Ollama store was not touched by design (the embedding model ran
in the disposable `weknora-poc-ollama` container with its own `ollama-models` volume); that last point is
**INFERRED** from the override, not directly observed. The clone and evidence files remain in
`/tmp/weknora-poc` (ephemeral, not committed).

Credential hygiene: `poc_password.txt`, `token.txt`, `mcp_token.txt`, `mcp_endpoint.json` and
`mcp_endpoint_id.txt` are mode 0600. **`login.json` is 0644** and contains a 284-char access token and a
216-char refresh token, so the plan's "store with mode 0600" rule (`plan:95-96`) was not fully met. No
secret from any of these files appears in this report (checked against the bearer token, the endpoint
token, the login access/refresh tokens and the POC password).

## 10. Evidence index (all outside the repository, ephemeral)

Every file below exists under `/tmp/weknora-poc` at the time of writing. Modes are as observed.

| Artifact | Mode | Supports |
| --- | --- | --- |
| `preflight.txt` | 0644 | 8-line host summary: `go: MISSING`, `v20.20.2`, `9.15.9`, `podman version 6.2.0`, `docker: MISSING`, `podman: running` |
| `mode.txt` | 0644 | Compose decision; clone tag/commit; arm64 manifest assertion (no inspect output) |
| `pull.log` | 0644 | app and docreader image pulls |
| `start.log` | 0644 | compose provider line (`:1`); container transitions |
| `restart.log` | 0644 | app/docreader recreated before the ingest |
| `health.txt` | 0644 | `/health` body only (no status code) |
| `containers_before_cleanup.txt` | 0644 | all five POC containers; `aria-qmd` / `aria-opensandbox` uptimes |
| `cleanup.log` | 0644 | `down -v`; three volumes and the network removed |
| `compose.override.yml` | 0644 | `volumes: !reset`; disposable ollama service/volume |
| `WeKnora/.env` | 0600 | non-secret POC deltas (secrets not reproduced) |
| `register.json` | 0644 | `poc-admin` user creation, tenant 10000, `is_system_admin:false` |
| `login.json` | **0644** | tenant name/memberships owner; contains access (284) and refresh (216) tokens |
| `token.txt` | 0600 | access token (not reproduced) |
| `poc_password.txt` | 0600 | POC password (not reproduced) |
| `kb.json` | 0644 | KB id/name/capabilities/indexing strategy |
| `model.json` | 0644 | raw embedding-model creation response; `status:"downloading"` |
| `upload.json` | 0644 | raw document creation response; `processed_at:null`, `summary_status:"none"` |
| `ingest.json` | 0644 | hand-authored summary (22:06, after cleanup), not API output |
| `ingest_status.txt` | 0644 | final poll: `1 finalizing enabled`, `2 completed enabled` |
| `chunks.json` | 0644 | 3 chunks, `seq_id` 100000002–4, all `ready`, timestamps `14:03:55.517Z` |
| `mcp_endpoint.json` | 0600 | endpoint response body; id/path/tools/rate/token_hint; token 47 chars |
| `mcp_endpoint_id.txt` | 0600 | endpoint id only |
| `mcp_token.txt` | 0600 | endpoint bearer token, 47 chars (not reproduced) |
| `mcp_init.json` | 0644 | `initialize` result: protocol 2025-06-18, `serverInfo.weknora 1.0.0` |
| `mcp_init_headers.txt` | 0644 | `HTTP/1.1 200 OK`, `application/json`, `Content-Length: 574` |
| `mcp_tools.json` | 0644 | 3 tools; `search_knowledge` schema (`required:["query"]`) |
| `tools_catalog.json` | 0644 | 12 tools defined, 9 `default_tools` |
| `mcp.txt` | 0644 | `tools/list` 200, SSE GET, 401 negatives, hybrid/semantic text, latencies |
| `mcp_query.json` | 0644 | hybrid `structuredContent` + raw `text` block |
| `mcp_semantic.json` | 0644 | semantic `structuredContent`; ranks 1–3 |
| `mcp_noauth.json` | 0644 | 401 missing-token body |
| `mcp_badtoken.json` | 0644 | 401 invalid-token body |
| `probe.txt` | 0644 | connectivity probe (`hello`); not cited as evidence |
| `WeKnora/` clone | dir | v0.9.0 source for the code citations in §1, §2, §6, §8 |

Secret-bearing files are listed for completeness; their contents are not reproduced. The only credential
file not at 0600 is `login.json` (see §9).
