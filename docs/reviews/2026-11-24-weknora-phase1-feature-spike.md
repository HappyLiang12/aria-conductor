# WeKnora Phase 1 live feature/API spike

Date: 2026-11-25 (local, UTC+08:00)
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`
HEAD observed: `6870d90fc0311362aaab758a0b551ff497521ac1`
Runtime: WeKnora `v0.9.0`, commit `f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7`
Compose project: `aria-weknora-live`
Evidence root: `/tmp/weknora-phase1-spike/`
Private POC credentials: `/tmp/aria-weknora-phase1-spike/` (all secret-bearing files mode `0600`)

## Decision

**GO for operator-driven verified search, `ask`, document summaries, and Auto-Wiki with derived isolation at the live feature/API-spike level. NO-GO for the currently planned unattended, auto-approved `ask_knowledge` tool contract until Task 7 accounts for the live non-read-only `ask` semantics and explicit agent/model binding.**

This is not an Aria read-path GO. Live Aria summary exclusion, caller-supplied out-of-scope KB selector rejection, and durable `ask` session behavior remain **NOT VERIFIED** pending the updated live acceptance.

| Feature | Result | Direct evidence |
|---|---|---|
| Pinned sidecar and loopback ports | **PASS** | `raw/start.log`, `raw/restart-with-gateway-ip.log`, `raw/containers-before-stop.txt` |
| Actual local Qwen 3.8 from the app container, no auth | **PASS** | `raw/local-models.json`, `raw/container-chat-completion-gateway-ip.txt`, `raw/012-debug-chat-model.response-body.json` |
| Verified fixture import and ready chunks | **PASS** | `raw/030-upload-verified-fixture.response-body.json`, `raw/032-final-knowledge.response-body.json`, `raw/033-ready-chunks.response-body.json` |
| Verified-only MCP endpoint and bearer enforcement | **PASS for configured scope and bearer enforcement; caller-selector override NOT VERIFIED** | `raw/040-create-verified-mcp.request.json`, `raw/050-mcp-initialize.response-body.json`, `raw/054-mcp-no-auth-negative.response-body.json`, `raw/055-mcp-bad-token-negative.response-body.json` |
| Verified `search_knowledge` | **PASS at API level; includes a rank-4 summary chunk** | `raw/052-mcp-search-verified.response-body.json` |
| Synthesized `ask` with verified citations | **PASS** after explicit agent binding; durable session behavior **NOT VERIFIED** | `raw/058-mcp-ask-verified-configured.response-body.json` |
| `ask_knowledge` as an auto-approved read tool | **NO-GO as currently specified** | `raw/051-mcp-tools-list.response-body.json`: `readOnlyHint:false`, `destructiveHint:true`, `openWorldHint:true`; session id returned/allocation observed |
| Document summary regeneration | **PASS for regeneration; Aria-context exclusion NOT VERIFIED** | `raw/060-regenerate-summary.response-body.json`, `raw/061-summary-poll-004.response-body.json` |
| Auto-Wiki generation | **PASS** | `raw/080b-derived-wiki-poll-001.response-body.json`: four pages, `last_edit_source:"pipeline"` |
| Derived isolation | **PASS for the default-scope marker check; selector override NOT VERIFIED** | `raw/090g-verified-search-derived-marker.response-body.json`: `count:0`, `results:[]`; `raw/091-verified-kb-final.response-body.json`: `wiki_enabled:false` |
| Bulk-import API contract | **PASS as a contract** | Exact request/response artifacts listed below |
| 570-document dataload, throughput, restart persistence, Aria Java end-to-end | **NOT VERIFIED** | Not executed by this task |

The GO does not claim that WeKnora `ask` is side-effect free. Session evidence is limited to: session id returned/allocation observed; durable session creation, retrieval, retention and follow-up reuse NOT VERIFIED in this spike. The live tool permits an agent run. Task 7 must either require explicit approval or deliberately accept and govern those effects; it must not advertise this as a read-only auto-approved tool.

## 1. Runtime and actual local Qwen

### 1.1 Pinned start

The Task 1 script was used with the authorized project and distinct loopback ports:

```bash
env \
  ARIA_MEMORY_VAULT_DIR=/Users/happy/aria-memory-vault \
  WEKNORA_RUN_DIR=/tmp/weknora-phase1-spike/run \
  WEKNORA_COMPOSE_PROJECT=aria-weknora-live \
  WEKNORA_PORT=18088 WEKNORA_UI_PORT=18089 WEKNORA_EMBEDDING_PORT=18434 \
  WEKNORA_CHAT_MODE=local \
  WEKNORA_CHAT_LOCAL_BASE_URL=http://192.168.127.254:18090/v1 \
  WEKNORA_CHAT_LOCAL_MODEL=qwen3.8-flash-next-iq3_xxs \
  WEKNORA_CHAT_LOCAL_API_KEY= \
  bash /Users/happy/Documents/project/aria-conductor-retrieval/scripts/weknora-runtime/start-weknora.sh start
```

The first start used `host.docker.internal:18090`; the final start used the Podman gateway address after the reachability probes below. Both runs are retained:

- `/tmp/weknora-phase1-spike/raw/start.log`
- `/tmp/weknora-phase1-spike/raw/restart-with-gateway-ip.log`

Observed final output:

```text
WeKnora app: http://127.0.0.1:18088
WeKnora UI: http://127.0.0.1:18089
WeKnora embedding: http://127.0.0.1:18434
WeKnora MCP: not configured; app-only readiness.
```

The cache was cloned at the pinned tag/commit, recorded in `raw/start.log:1-3`. Six project containers were healthy/running before cleanup; Postgres and docreader reported healthy in `raw/containers-before-stop.txt`.

### 1.2 Model identity and container reachability

The current-machine notes were stale about the active port. Direct observation found:

- Listener: `127.0.0.1:18090`, process `python/bin/python3 -m serve.server --engine strata ... --host 127.0.0.1 --port 18090` (`raw/local-model-process.txt`).
- `GET /v1/models` returned `qwen3.8-flash-next-iq3_xxs`, `status:"loaded"`, `n_ctx:262144` (`raw/local-models.json`).
- A host-side completion with only 16 output tokens ended at `finish_reason:"length"`; it was not used as a readiness pass (`raw/local-chat.json`).
- From the app container, `host.docker.internal` resolved to `192.168.127.254`, but Strata rejected that Host header with HTTP 403 DNS-rebinding protection (`raw/container-chat-reachability.txt`).
- The same gateway IP with no `Authorization` header returned the model list with HTTP 200 (`raw/container-chat-host-header.txt`).
- A real no-auth chat completion through `http://192.168.127.254:18090/v1/chat/completions` returned `content:"WECHAT_READY"`, `finish_reason:"stop"`, HTTP 200 (`raw/container-chat-completion-gateway-ip.txt`).

**Not BLOCKED:** the endpoint was loopback-bound on the host but reachable from WeKnora through Podman's host gateway. No model substitution and no cloud gateway were used.

### 1.3 WeKnora model rows

Two model rows were created:

| Model | ID | Important fields | Final status |
|---|---|---|---|
| Embedding | `e2175462-57d9-4d7c-9c44-ad5997eb389c` | `source:"local"`, `provider:"ollama"`, `base_url:"http://ollama:11434"`, dimension 768 | `active` |
| Chat | `1bb7a408-4b8e-4c3d-aa50-9840b7378eed` | `source:"remote"`, `provider:"generic"`, `spec.api:"openai-completions"`, local gateway base URL, empty API key | `active` |

For the external OpenAI-compatible Qwen row, WeKnora's `source:"remote"` means "API model row, immediately active"; it does **not** mean cloud egress. The base URL is the local Podman gateway and the key is empty. A `source:"local"` chat row incorrectly triggered an Ollama download of the Qwen model name and failed; that failed row was deleted. Raw evidence:

- `raw/010-create-embedding-model.request.json` / `.response-body.json`
- `raw/011-create-chat-model.response-body.json`: rejected `openai-chat` protocol id
- `raw/011b-create-chat-model.response-body.json`: created as local, began downloading
- `raw/011c-delete-failed-chat-model.response-body.json`
- `raw/011d-create-chat-model.request.json` / `.response-body.json`: active API row
- `raw/012-debug-chat-model.response-body.json`: `ok:true`, `content:"WECHAT_MODEL_READY"`

The sidecar Ollama contains only `nomic-embed-text:latest`, ID `0a109f422b47`, 274 MB (`raw/ollama-models.txt`).

## 2. Verified import and indexing

### 2.1 Knowledge bases

| KB | ID | Wiki | Summary model | Purpose |
|---|---|---|---|---|
| `aria-verified` | `c9f73b07-950d-40c8-b2f1-6f07d3f23233` | `false` | local Qwen | Sole Aria-readable KB |
| `aria-derived` | `888cd007-d0c5-48ed-9659-6842d3b3ee1c` | `true` | local Qwen | Auto-Wiki output only; never in the MCP scope |

Raw creation responses: `raw/020-create-verified-kb.response-body.json`, `raw/021-create-derived-kb.response-body.json`.
Final configuration snapshots: `raw/091-verified-kb-final.response-body.json`, `raw/092-derived-kb-final.response-body.json`.

### 2.2 One verified fixture

Source:

```text
/Users/happy/aria-memory-vault/knowledge/verified/projects/aria-conductor/project-build-configuration-76fab265.md
```

Observed upload result (`raw/030-upload-verified-fixture.response-body.json`):

- Knowledge ID: `c7e35fad-0a82-45d2-9a3d-430ac43675b1`
- Size: 1340 bytes
- File hash: `6f46d1a335fa896445ad5e6ed865a781`
- Folder: `verified/projects/aria-conductor`
- Metadata included `source_path`, `source_commit`, `sensitivity:"internal"`, and `verification:"verified"`.

The exact multipart body is retained at `raw/030-upload-verified-fixture.request-body.bin`; its SHA-256 and byte count are in `raw/030-upload-verified-fixture.request.json`.

Final ingest state (`raw/032-final-knowledge.response-body.json`): `parse_status:"completed"`, `enable_status:"enabled"`, `processed_at` present. Chunk listing (`raw/033-ready-chunks.response-body.json`) returned `total:3`; all three chunks have `index_status:"ready"`.

## 3. Verified-only MCP endpoint

Creation request (`raw/040-create-verified-mcp.request.json`):

```json
{
  "name": "aria-verified-only-poc",
  "enabled": true,
  "knowledge_base_ids": ["c9f73b07-950d-40c8-b2f1-6f07d3f23233"],
  "tools": ["search_knowledge", "ask"],
  "rate_limit_per_minute": 60
}
```

Endpoint ID: `a88baa99-2727-4cb0-ac07-5868f90d4f0f`. The one-time bearer token is stored only in `/tmp/aria-weknora-phase1-spike/mcp-token.txt` (0600) and the private raw creation response. The public evidence mirror is redacted.

Observed protocol behavior:

| Call | HTTP | Result | Artifact |
|---|---:|---|---|
| `initialize` | 200 | MCP result, protocol `2025-06-18` | `raw/050-mcp-initialize.response-body.json` |
| `tools/list` | 200 | Exactly `ask` and `search_knowledge` | `raw/051-mcp-tools-list.response-body.json` |
| Missing bearer | 401 | `unauthorized: missing bearer token` | `raw/054-mcp-no-auth-negative.response-body.json` |
| Invalid bearer | 401 | `unauthorized: invalid token` | `raw/055-mcp-bad-token-negative.response-body.json` |

Both advertised tools accept an optional caller-supplied `knowledge_base_ids` selector. The spike's successful calls omitted it, so server-side rejection of an out-of-scope selector is **NOT VERIFIED**. The Aria Java client is selector-free (`agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraClient.java:100-109`) and must remain so. The updated live plan requires a separate operator-only negative check of both tools with the derived KB id/name and a NO-GO if out-of-scope selection is accepted (`docs/superpowers/plans/2026-11-24-weknora-phase1-live.md:133-140`).

`search_knowledge` returned four structured hits, all from the verified KB. Rank 1 was chunk index 2 containing the Maven command section, score `0.6819523382182987`. Ranks 1-3 have `chunk_type:"text"`; **rank 4** (`chunk_id:"0ca6d82e-7f39-4a28-b081-7e7491c2a79d"`, `chunk_index:3`, `result_index:4`, score `0.5792266195562339`) has **`chunk_type:"summary"`** and content beginning `# Summary` (`raw/052-mcp-search-verified.response-body.json`, SHA-256 `011bc756eafde5ba75dcb49920d8255ce28f67d14471c32885b78be42735c477`). The retained app log independently records `Successfully created and indexed summary chunk` for the staged derived document at `raw/app-logs-wiki-second.txt:109` (SHA-256 `66f944b4d431218bb7bbbee7070c124177b4b3c0061ae143c793fdefbfc39629`). That log corroborates summary-chunk indexing; it does not identify the verified rank-4 hit or prove Aria injection.

The Java client now preserves `chunk_type`, admits only exact `text` chunks, and drops summary/other generated chunks before constructing `WeKnoraHit`; a missing or wrongly typed field degrades the whole response. This client-boundary fix and its local tests are recorded in `/Users/happy/Documents/project/aria-conductor-retrieval/.superpowers/sdd/2026-11-24-weknora-phase1-core/task-2-summary-filter-report.md:15-38`. It does not establish live Aria behavior. **Live Aria summary exclusion remains NOT VERIFIED** until the updated live acceptance records raw versus Java-client/tool-filtered results and a real Aria turn (`docs/superpowers/plans/2026-11-24-weknora-phase1-live.md:142-148,201-210`). The API-level search PASS therefore does not constitute an unqualified Aria read-path GO.

## 4. Exact `ask` schema and response shape

### 4.1 Tool schema observed from `tools/list`

```json
{
  "name": "ask",
  "description": "Ask the workspace a question and get a synthesized answer with citations. WeKnora retrieves from the knowledge bases in scope and runs the agent configured on this endpoint. Pass the returned session_id on follow-up questions to keep the conversation going. This can take up to a few minutes for agentic runs; prefer search_knowledge when you only need raw passages.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "question": {"type": "string", "description": "The question to answer"},
      "session_id": {"type": "string", "description": "Session id returned by a previous ask call, to continue that conversation"},
      "knowledge_base_ids": {
        "type": "array",
        "items": {"type": "string"},
        "description": "Optional knowledge base ids or names to retrieve from; defaults to the endpoint scope or the agent's own configuration"
      }
    },
    "required": ["question"]
  },
  "annotations": {
    "readOnlyHint": false,
    "destructiveHint": true,
    "idempotentHint": false,
    "openWorldHint": true
  }
}
```

Source: `raw/051-mcp-tools-list.response-body.json`. The annotations are load-bearing: `ask` is not a read-only MCP operation.

### 4.2 Required agent/model binding

The first live call used the endpoint's default built-in quick-answer agent and failed:

```json
{"jsonrpc":"2.0","id":"...","result":{"content":[{"type":"text","text":"failed to answer: chat model is not configured: please set model_id on agent builtin-quick-answer"}],"isError":true}}
```

Source: `raw/053-mcp-ask-verified.response-body.json`.

A POC agent was then created with `agent_mode:"quick-answer"`, the local Qwen model ID, `kb_selection_mode:"selected"`, only `aria-verified`, no built-in tools, no MCP services, and web search disabled (`raw/056-create-verified-quick-answer-agent.request.json`). The endpoint was updated with that agent ID (`raw/057-bind-mcp-to-ask-agent.request.json`). The retry succeeded in 7.66 seconds.

### 4.3 Success response shape

Observed success (`raw/058-mcp-ask-verified-configured.response-body.json`):

```json
{
  "jsonrpc": "2.0",
  "id": "...",
  "result": {
    "content": [{"type": "text", "text": "answer plus inline <kb ...> citation and session_id"}],
    "structuredContent": {
      "agent_id": "dc6a05f5-5639-477e-9b7a-6f11f6a5f073",
      "answer": "The verified project build configuration ...",
      "references": [
        {
          "knowledge_id": "c7e35fad-0a82-45d2-9a3d-430ac43675b1",
          "knowledge_title": "project-build-configuration-76fab265.md",
          "chunk_id": "4d28dd58-61a7-4edf-9208-4a3a7f26d4db",
          "score": 0.7147634901494735,
          "excerpt": "..."
        }
      ],
      "session_id": "58b9f359-ff31-4b24-8ca1-e74f8c611532"
    }
  }
}
```

The answer listed `mvn clean install -DskipTests`, `mvn spring-boot:run`, and `mvn test`, with verified document citations.

Important contract differences from the current Task 7 sketch:

1. Success has `result.structuredContent.{agent_id,answer,references,session_id}`; it does **not** contain `ok/errorType/message`.
2. Failure uses `result.isError:true` plus `result.content[0].text`; no `structuredContent` was present in the observed failure.
3. Structured references contain `knowledge_id`, `knowledge_title`, `chunk_id`, `score`, and `excerpt`; they do **not** contain a `knowledge_base_id` field. The verified KB id appears in inline answer markup and is known from endpoint scope.
4. `ask` is annotated non-read-only/destructive/open-world. Session evidence is limited to: session id returned/allocation observed; durable session creation, retrieval, retention and follow-up reuse NOT VERIFIED in this spike. Task 7's "auto-approved read tool" wording is not supported by the live schema.

The successful request supplied no `session_id`, and the response returned one. No independent session GET/list artifact, database observation, retention check, or second call reusing that id was retained. The updated live plan requires one follow-up using the returned `session_id` and an explicit durability record (`docs/superpowers/plans/2026-11-24-weknora-phase1-live.md:150-157`). The NO-GO remains independently supported by the non-read-only/destructive annotations and does not depend on this session-evidence gap.

## 5. Document summaries

API sequence:

1. `POST /api/v1/knowledge/c7e35fad-0a82-45d2-9a3d-430ac43675b1/regenerate-summary` with no body.
2. Poll `GET /api/v1/knowledge/c7e35fad-0a82-45d2-9a3d-430ac43675b1`.

Observed:

- Trigger response: HTTP 200, `summary_status:"pending"`, existing summary retained (`raw/060-regenerate-summary.response-body.json`).
- Polls 1-3: pending/processing states retained in `raw/061-summary-poll-001..003.response-body.json`.
- Final poll 4: HTTP 200, `summary_status:"completed"`, refreshed `description` and `profile`, `error_message:""` (`raw/061-summary-poll-004.response-body.json`).

Result: **PASS for summary regeneration**. This does not prove exclusion from Aria context. The Java client's text-only filter is described in section 3, but **live Aria summary exclusion is NOT VERIFIED** until the raw API results, filtered Java client/tool hits, and real Aria context are checked together under the updated live acceptance.

## 6. Auto-Wiki and derived isolation

### 6.1 Supported topology observed in v0.9.0

No API field was observed for "generate Wiki from KB A into separate output KB B." Wiki generation is attached to the KB that holds the source documents. Code-level explanation, not a substitute for the live evidence:

- `internal/types/wiki_page.go:533-547`: `WikiConfig` belongs to a document KB with `indexing_strategy.wiki_enabled`.
- `website-docs/03-features/14-wiki.md:12-23`: enabling Wiki and ingesting documents in that KB generates pages there.

The live run therefore:

1. Created `aria-derived` with `wiki_enabled:true`.
2. Configured `synthesis_model_id`, focused extraction, one-document/one-worker limits, and a literal generated-page marker (`raw/070b-configure-derived-wiki-pure-marker.request.json`).
3. Copied the single verified fixture from `aria-verified` to `aria-derived` (`raw/071-copy-verified-fixture-to-derived.request.json`). No second distinct fixture was imported.
4. Reparsed the copied document to trigger the Wiki pipeline (`raw/075b-trigger-derived-wiki-reparse-pure-marker.request.json`).
5. Polled `GET /api/v1/knowledgebase/888cd007-d0c5-48ed-9659-6842d3b3ee1c/wiki/pages`.

The copy is an operational staging requirement. Generated output was not written into `aria-verified`. If a future requirement forbids even a source-document copy in the derived KB, that stricter topology is **NO-GO** for v0.9.0 without a new cross-KB generation feature.

### 6.2 Generated pages

`raw/080b-derived-wiki-poll-001.response-body.json` contains four pages, all with `knowledge_base_id:"888cd007-d0c5-48ed-9659-6842d3b3ee1c"` and `last_edit_source:"pipeline"`:

- `concept/multi-module-build-and-test`
- `entity/aria-conductor`
- `summary/191358b3-9a6b-4f06-8994-46ed511a73fc`
- `index`

The configured marker `ARIAZEPHYRQUASARWILLOW` appears in pipeline-authored page content.

### 6.3 Exact zero-hit isolation proof

The verified-only MCP endpoint was called with:

```json
{
  "jsonrpc": "2.0",
  "id": "...",
  "method": "tools/call",
  "params": {
    "name": "search_knowledge",
    "arguments": {
      "query": "ARIAZEPHYRQUASARWILLOW",
      "limit": 10,
      "mode": "keyword"
    }
  }
}
```

Raw response (`raw/090g-verified-search-derived-marker.response-body.json`):

```json
{
  "result": {
    "content": [{"type": "text", "text": "No matching chunks for \"ARIAZEPHYRQUASARWILLOW\" (mode=keyword) in 1 knowledge base(s). No chunk contains these exact terms..."}],
    "structuredContent": {
      "count": 0,
      "mode": "keyword",
      "knowledge_base_ids": ["c9f73b07-950d-40c8-b2f1-6f07d3f23233"],
      "query": "ARIAZEPHYRQUASARWILLOW",
      "results": []
    }
  }
}
```

Corroboration: `aria-verified` still has `wiki_enabled:false` and exactly one source document (`raw/091-verified-kb-final.response-body.json`, `raw/093-verified-documents-final.response-body.json`). `aria-derived` has `wiki_enabled:true` (`raw/092-derived-kb-final.response-body.json`).

Result: **PASS for the observed default-scope generated-page marker check**. The request supplied no KB selector. It does not prove server-side rejection of a caller-supplied out-of-scope selector; that remains **NOT VERIFIED** and is assigned to the operator-only negative check in `docs/superpowers/plans/2026-11-24-weknora-phase1-live.md:133-140`.

### 6.4 Keyword-search defect observed during marker selection

The first marker, `ARIA_DERIVED_WIKI_MARKER_7F3C29`, caused ParadeDB `Unsupported query shape (SQLSTATE XX000)` in `search_knowledge mode:"keyword"` (`raw/090-verified-search-derived-marker.response-body.json`). Controls showed:

- `Maven` keyword: same error (`raw/090d-keyword-maven-control.response-body.json`).
- `7F3C29` keyword: same error (`raw/090a-marker-token-keyword.response-body.json`).
- `DERIVED` keyword: HTTP 200, `count:0` (`raw/090e-keyword-derived-control.response-body.json`).
- Pure-letter `ZEPHYRQUASARWILLOW` keyword: HTTP 200, `count:0` (`raw/090f-keyword-pure-letter-marker-control.response-body.json`).

The final marker was therefore regenerated as a pure-letter token. The failed queries are retained and are **not** treated as zero-hit evidence. Exact keyword mode remains unreliable for some query shapes and must not be the sole Aria retrieval path; Task 2's default hybrid path worked.

## 7. Exact authenticated API contract for the 570-document dataload

All tokens/passwords below are placeholders. Exact captured requests use `Authorization: Bearer <REDACTED>`; raw secret-bearing login/MCP responses are mode 0600 under `/tmp/aria-weknora-phase1-spike/raw-secret/`.

### 7.1 One-time setup

```bash
BASE=http://127.0.0.1:18088
JWT=<POC_OR_OPERATOR_JWT>

# Register once, then login. Password is never logged.
curl -sS -X POST "$BASE/api/v1/auth/register" \
  -H 'Content-Type: application/json' \
  --data '{"username":"aria-phase1-admin","email":"<ADMIN_EMAIL>","password":"<POC_PASSWORD>"}'

curl -sS -X POST "$BASE/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  --data '{"email":"<ADMIN_EMAIL>","password":"<POC_PASSWORD>"}'
```

Model creation bodies are reproduced exactly in:

- `raw/010-create-embedding-model.request.json`
- `raw/011d-create-chat-model.request.json`
- `raw/014-set-default-models.request.json`

KB creation bodies are reproduced exactly in:

- `raw/020-create-verified-kb.request.json`
- `raw/021-create-derived-kb.request.json`

### 7.2 Per-document import

```bash
curl -sS -X POST \
  "$BASE/api/v1/knowledge-bases/c9f73b07-950d-40c8-b2f1-6f07d3f23233/knowledge/file" \
  -H "Authorization: Bearer $JWT" \
  -F 'file=@/path/to/verified-document.md' \
  -F 'fileName=verified/projects/aria-conductor/verified-document.md' \
  -F 'metadata={"source_path":"knowledge/verified/projects/aria-conductor/verified-document.md","source_commit":"6870d90fc0311362aaab758a0b551ff497521ac1","sensitivity":"internal","verification":"verified"}' \
  -F 'enable_multimodel=false'
```

Observed response: HTTP 200 with `data.id`. Upstream documents a duplicate-file HTTP 409 carrying the existing Knowledge object; duplicate handling was not exercised in this one-file run.

Poll until `parse_status:"completed"` and `enable_status:"enabled"`:

```bash
curl -sS "$BASE/api/v1/knowledge/<KNOWLEDGE_ID>" -H "Authorization: Bearer $JWT"
curl -sS "$BASE/api/v1/chunks/<KNOWLEDGE_ID>?page=1&page_size=100" -H "Authorization: Bearer $JWT"
```

Require every expected chunk to have `index_status:"ready"`. For 570 documents, repeat upload/poll per file and retain each raw response. Concurrency, retry policy, duplicate-rate behavior, and total wall time are **NOT VERIFIED**.

### 7.3 MCP endpoint and `ask` agent

```bash
curl -sS -X POST "$BASE/api/v1/mcp-endpoints" \
  -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
  --data '{"name":"aria-verified-only-poc","enabled":true,"knowledge_base_ids":["c9f73b07-950d-40c8-b2f1-6f07d3f23233"],"tools":["search_knowledge","ask"],"rate_limit_per_minute":60}'
```

Store the one-time returned token in a 0600 file or secret manager. Create a quick-answer agent pinned to the chat model and verified KB, then set `default_agent_id` on the endpoint; exact bodies are in `raw/056-create-verified-quick-answer-agent.request.json` and `raw/057-bind-mcp-to-ask-agent.request.json`.

MCP calls use:

```bash
curl -sS -X POST "$BASE/mcp/a88baa99-2727-4cb0-ac07-5868f90d4f0f" \
  -H "Authorization: Bearer <MCP_TOKEN>" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":"1","method":"tools/call","params":{"name":"ask","arguments":{"question":"..."}}}'
```

## 8. Commands run and observed results

| Command/stage | Observed result |
|---|---|
| Task 1 `start-weknora.sh start` | Exit 0; app/UI/embedding loopback URLs printed; six containers started |
| `spike_client.py bootstrap` | Admin register 201, login 200 |
| `spike_client.py models` | Embedding 201; initial chat protocol request 400 (retained) |
| `spike_client.py chat-model` | Local-source chat row began downloading and failed debug; replaced after root-cause fix |
| Final chat-model creation/debug | 201 active; debug 200 `ok:true` |
| `spike_client.py poll-model` | Embedding reached `active` |
| `spike_client.py defaults/kbs/upload/poll-ingest` | Defaults 200; KBs 201; upload 200; ingest completed; 3 ready chunks |
| `spike_client.py mcp` | Endpoint 201; one-time token stored privately |
| `spike_client.py exercise-mcp` | Initialize/tools/list/search 200; first ask returned configuration error; auth negatives 401 |
| `spike_client.py configure-ask-agent` | Agent 201, endpoint bind 200, ask 200 with verified citations |
| `spike_client.py summary` | Trigger 200; final `summary_status:"completed"` |
| `spike_client.py wiki-config/wiki-copy/wiki-reparse/wiki-wait` | Four pipeline pages in derived; marker present |
| `spike_client.py isolation` | Exact keyword marker search `count:0`, `results:[]` |
| Task 1 `start-weknora.sh stop` | Exit 0; six project containers and project network removed |
| Post-stop status | No project containers; app not healthy; both project markers absent |
| Credential scan | Four secrets scanned across evidence root; zero leaks |

The external harness is `/tmp/weknora-phase1-spike/spike_client.py`. Every API stage writes:

- `<name>.request.json` with credentials redacted;
- `<name>.response.headers`;
- `<name>.response-body.json` (redacted mirror for secret-bearing responses);
- `<name>.meta.json` with HTTP status and elapsed time;
- the exact multipart request body where applicable.

`raw/manifest.jsonl` contains sizes, modes, and SHA-256 hashes for the evidence files.

## 9. Cleanup and non-interference

Cleanup command:

```bash
env WEKNORA_RUN_DIR=/tmp/weknora-phase1-spike/run \
  WEKNORA_COMPOSE_PROJECT=aria-weknora-live \
  WEKNORA_PORT=18088 WEKNORA_UI_PORT=18089 WEKNORA_EMBEDDING_PORT=18434 \
  bash /Users/happy/Documents/project/aria-conductor-retrieval/scripts/weknora-runtime/start-weknora.sh stop
```

Observed in `raw/stop.log`: app, docreader, Postgres, Redis, frontend, and Ollama stopped/removed; `aria-weknora-live_WeKnora-network` removed. No `-v` was used.

Post-stop evidence:

- `raw/scoped-containers-after-stop.txt`: empty.
- `raw/status-after-stop.txt`: `WeKnora app not healthy: http://127.0.0.1:18088`.
- `raw/markers-after-stop.txt`: both project markers absent.
- `raw/project-volumes-after-stop.txt`: all five project volumes preserved.
- `raw/containers-after-stop.txt`: only `aria-opensandbox` and `aria-qmd` remain, with the same container IDs observed before the spike. Neither was stopped or restarted.

Cached images, the pinned source checkout, evidence files, and named volumes remain. No qmd, OpenSandbox, main Aria backend, or other project container was stopped.

## 10. NOT VERIFIED and follow-ups

- **570-document dataload:** not run; only the API contract and one fixture were exercised.
- **Aria Java `WeKnoraClient` against this live endpoint, including live summary exclusion:** not run; Task 3 used raw MCP HTTP calls. The text-only client fix passed local tests per `/Users/happy/Documents/project/aria-conductor-retrieval/.superpowers/sdd/2026-11-24-weknora-phase1-core/task-2-summary-filter-report.md`, but the updated live acceptance must compare raw and filtered hits and inspect a real Aria turn.
- **Caller-supplied out-of-scope KB selector rejection:** not exercised. The Aria client is selector-free; the updated live plan requires an operator-only negative check of both `search_knowledge` and `ask` with the derived KB id/name.
- **`ask` session semantics:** session id returned/allocation observed; durable session creation, retrieval, retention and follow-up reuse NOT VERIFIED in this spike. The updated live plan requires a follow-up call using the returned id.
- **Task 7 auto-approved `ask_knowledge`:** NO-GO until non-read-only semantics, session side effects/retention, explicit model/agent binding, and error mapping are addressed.
- **Native verified-to-derived cross-KB Wiki target:** not exposed by the observed v0.9.0 API; the successful topology stages one source copy in derived.
- **SSE response transport:** MCP calls returned JSON; an SSE-frame response was not exercised.
- **Restart persistence, token rotation, Viewer RBAC, multi-workspace behavior, concurrent ask/wiki load:** not run.
- **Cloud gateway:** not configured or used.
- **Exact keyword retrieval for arbitrary identifiers:** known ParadeDB query-shape failures were observed; hybrid retrieval passed.
- **Windows runtime:** out of scope for this macOS live spike.

## 11. Key evidence index

All paths below are absolute, ephemeral, and outside the repository. The full inventory is `/tmp/weknora-phase1-spike/raw/manifest.jsonl`.

| Artifact | Supports |
|---|---|
| `/tmp/weknora-phase1-spike/raw/local-models.json` | Actual Qwen model id/status/context |
| `/tmp/weknora-phase1-spike/raw/container-chat-completion-gateway-ip.txt` | No-auth container-to-Qwen completion |
| `/tmp/weknora-phase1-spike/raw/011d-create-chat-model.response-body.json` | Active local Qwen API row |
| `/tmp/weknora-phase1-spike/raw/030-upload-verified-fixture.request-body.bin` | Exact multipart import request |
| `/tmp/weknora-phase1-spike/raw/033-ready-chunks.response-body.json` | Three ready chunks |
| `/tmp/weknora-phase1-spike/raw/051-mcp-tools-list.response-body.json` | Exact `ask`/search schemas and annotations |
| `/tmp/weknora-phase1-spike/raw/052-mcp-search-verified.response-body.json` | Four verified hits, including the rank-4 `summary` chunk |
| `/tmp/weknora-phase1-spike/raw/058-mcp-ask-verified-configured.response-body.json` | Successful answer, references, returned session id |
| `/tmp/weknora-phase1-spike/raw/app-logs-wiki-second.txt` | Summary chunk creation/indexing log at line 109 |
| `/tmp/weknora-phase1-spike/raw/061-summary-poll-004.response-body.json` | Final summary status |
| `/tmp/weknora-phase1-spike/raw/080b-derived-wiki-poll-001.response-body.json` | Four pipeline pages in derived |
| `/tmp/weknora-phase1-spike/raw/090g-verified-search-derived-marker.response-body.json` | Exact zero-hit isolation proof |
| `/tmp/weknora-phase1-spike/raw/stop.log` | Scoped cleanup |
| `/tmp/weknora-phase1-spike/raw/containers-after-stop.txt` | qmd/OpenSandbox still running |
| `/tmp/weknora-phase1-spike/raw/credential-leak-scan.json` | Zero credential leaks in evidence root |
| `/tmp/aria-weknora-phase1-spike/raw-secret/003-login.response-body.json` | Raw login response, 0600, not reproduced |
| `/tmp/aria-weknora-phase1-spike/raw-secret/040-create-verified-mcp.response-body.json` | Raw one-time MCP token response, 0600, not reproduced |

No code, plan, spec, runtime state, commit, or remote branch was changed for this report correction. The retained raw evidence and manifest hashes were not modified.
