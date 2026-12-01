# WeKnora Phase 1 runtime

Optional, repo-managed WeKnora `v0.9.0` sidecar for Aria Conductor. The runtime
uses **Podman Compose only**; Docker Desktop and Docker CLI fallback are not
supported. Upstream source is cloned on first start, never vendored here.

Aria does not require this sidecar. When WeKnora is absent or unhealthy, Aria's
knowledge path degrades to qmd and then the existing newest-five database
knowledge. This directory only provides the runtime; Aria startup wiring is a
separate Phase 1 task.

## Prerequisites and first start

Install Podman with its Compose provider, plus `git` and `curl`. Bash 3.2+ is
sufficient on macOS/Linux; Windows uses PowerShell 5.1+.

```bash
cd /path/to/aria-conductor-retrieval
export ARIA_MEMORY_VAULT_DIR="$HOME/aria-memory-vault"

# Optional chat backend. Use a URL reachable from inside the WeKnora network.
export WEKNORA_CHAT_MODE=local
export WEKNORA_CHAT_LOCAL_BASE_URL=http://host.docker.internal:8095/v1
export WEKNORA_CHAT_LOCAL_MODEL=your-served-model-id

scripts/weknora-runtime/start-weknora.sh start
```

Windows:

```powershell
$env:ARIA_MEMORY_VAULT_DIR = Join-Path $HOME "aria-memory-vault"
$env:WEKNORA_CHAT_MODE = "local"
$env:WEKNORA_CHAT_LOCAL_BASE_URL = "http://host.docker.internal:8095/v1"
$env:WEKNORA_CHAT_LOCAL_MODEL = "your-served-model-id"
pwsh -File scripts/weknora-runtime/start-weknora.ps1 start
```

Before any Podman or Git operation, `start` requires the vault directory to
exist. It does not mount or modify the vault; the verified-document importer
reads it separately. The default is `$HOME/aria-memory-vault`.

On first start the script caches upstream at
`${WEKNORA_HOME:-$HOME/.aria-conductor/weknora}/v0.9.0` using a shallow clone of
tag `v0.9.0`. Every start, stop, and logs operation that consumes the cache
verifies both exact tag `v0.9.0` and commit
`f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7`. A mismatch fails closed; the script
never fetches, resets, or overwrites an existing checkout. If the cache has no
`.env`, the script copies upstream `.env.example` to `.env` and sets mode `0600`
on Unix. Review that cached file before use: upstream template credentials are
development defaults, not production secrets. Real keys may instead stay in the
operator environment. Do not commit the cached `.env`.

## Project, container, and marker identity

`WEKNORA_COMPOSE_PROJECT` defaults to `aria-weknora`. The live acceptance stack
sets it to `aria-weknora-live`:

```bash
export WEKNORA_COMPOSE_PROJECT=aria-weknora-live
scripts/weknora-runtime/start-weknora.sh start
```

Names must match `^[a-z0-9][a-z0-9_-]*$` case-sensitively. Uppercase,
traversal, and option-like names are rejected before marker paths are touched.
The validated value is passed to Compose `-p`, prefixed onto the six core
container names (`app`, `frontend`, `postgres`, `redis`, `docreader`, and
`ollama`), used by status/stop label filters, and written into both marker files:

- `.run/weknora-<project>.started`: app `/health` succeeded.
- `.run/weknora-<project>.ready`: endpoint id and token were configured and a
  bearer-authenticated MCP `initialize` probe returned an MCP result.

`start` clears both markers before any fallible work. App health writes only the
started marker. A configured MCP probe writes the ready marker after success;
a failed probe exits nonzero and leaves the started marker but no ready marker.
When either MCP value is absent, start succeeds with app-only readiness and does
not print an MCP-ready URL. The probe never prints the token or response body.
`WEKNORA_MCP_URL` is derived from the loopback app URL and validated endpoint id;
an inherited full URL is ignored. Set `WEKNORA_RUN_DIR` only for isolated
automation.

Project isolation does not reserve host ports. Concurrent projects must use
different `WEKNORA_PORT`, `WEKNORA_UI_PORT`, and `WEKNORA_EMBEDDING_PORT` values.
The live plan's default ports require the default project to be stopped first.

## Commands

| Command | Effect |
|---|---|
| `start-weknora.sh start` | Clear markers, validate vault/cache/configuration, start the scoped stack, wait for app health, write `.started`, optionally probe MCP and write `.ready` |
| `start-weknora.sh stop` | Verify the pinned cache, run project-scoped `compose down --remove-orphans`, then remove both markers; safe to repeat while the cache remains valid |
| `start-weknora.sh status` | Read project containers and probe app health; does not clone, create directories, or change markers |
| `start-weknora.sh logs` | Verify the pinned cache and print the last 100 lines for the scoped Compose project |

The same commands are available through `start-weknora.ps1`. Its
`-ValidateProject` switch checks `WEKNORA_COMPOSE_PROJECT` (or the default) and
exits without invoking Podman/Git, changing the environment, or touching marker
paths. Stop never uses global container/volume pruning and never passes `-v`.
If the cached Compose source or override is absent, stop fails clearly and
preserves both markers; it does not treat an absent Podman pod as proof that the
Compose stack stopped. Restore or deliberately rebuild the verified cache before
retrying cleanup.

## Loopback ports and internal services

| Surface | Host address | Container service |
|---|---|---|
| App API / health / MCP | `127.0.0.1:18088` | `app:8080` |
| UI | `127.0.0.1:18089` | `frontend:80` |
| Embedding Ollama API | `127.0.0.1:18434` | `ollama:11434` |

Postgres (`5432`), Redis (`6379`), and docreader gRPC (`50051`) have no host
publication. The frontend remains on `WeKnora-network` so it can proxy to the
app. Optional upstream profiles are not started. Do not change these mappings to
`0.0.0.0` without a separate security review.

## Compose overlay and persistent volumes

`compose.override.yaml` is applied after the cached upstream
`docker-compose.yml`:

- `ports: !override` on app/frontend replaces upstream's all-interface
  `8080`/`80` publications with Aria's loopback mappings. `!reset` would clear
  the inherited list and discard the replacement.
- App `volumes: !override` replaces the inherited mounts, removing
  `./config/config.yaml:/app/config/config.yaml`. The image's shipped config
  remains in use; no host `/tmp` or Podman-machine path sharing is assumed. The
  only app mounts are `data-files:/data/files` and
  `docreader-tmp:/tmp/docreader:ro`.
- `ollama/ollama:0.12.11` is pinned and stores models in `ollama-models`.
- Postgres, Redis, docreader, frontend, app, and Ollama stay on the internal
  `WeKnora-network`.

Named volumes are project-prefixed by Compose. For the default project:

| Volume | Purpose | Survives `stop`? |
|---|---|---|
| `aria-weknora_postgres-data` | WeKnora metadata, KB state, settings | Yes |
| `aria-weknora_data-files` | Uploaded/local file storage | Yes |
| `aria-weknora_docreader-tmp` | DocReader temporary output, read-only to app | Yes |
| `aria-weknora_redis-data` | Redis append-only queue/cache data | Yes |
| `aria-weknora_ollama-models` | Downloaded embedding models | Yes |

The live project uses the same names with `aria-weknora-live_` prefixes.
`stop` intentionally preserves them. Destructive volume removal is not part of
this runtime contract.

## Chat selection and SSRF hosts

`WEKNORA_CHAT_MODE` follows the Phase 1 selection rule:

- `gateway`: require `WEKNORA_CHAT_GATEWAY_BASE_URL` and
  `WEKNORA_CHAT_GATEWAY_MODEL`; the gateway API key stays in the operator env.
- `local`: select `WEKNORA_CHAT_LOCAL_BASE_URL`; it is configured only when
  `WEKNORA_CHAT_LOCAL_MODEL` is also present. No key is required for a no-auth
  server.
- `auto`: use the gateway only when both gateway URL and model are configured;
  otherwise select local. A local URL without a model is reported as incomplete
  and not configured, while verified search can still start.

A local URL must be container-reachable. `127.0.0.1` inside WeKnora means the
app container, not the host; use a reachable host address or
`host.docker.internal` as appropriate for the Podman setup. A cloud gateway is
an explicit operator choice and sends data off-host.

At start, the script extracts the selected chat URL's hostname and exports
`SSRF_WHITELIST_EXTRA=ollama,<chat-host>` to app and docreader. It does not copy
an operator-provided broad allowlist. If no chat URL is configured, the value
is `ollama` and chat features may degrade while verified search can still work.
Malformed chat URL errors are generic and never include userinfo, query values,
fragments, or the full URL. The `WEKNORA_CHAT_*` and `WEKNORA_EMBEDDING_*` values
document the Phase 1 operator/importer contract; model registration still
happens through the WeKnora UI/API, not automatically in this scaffold.

## Environment contract

See `.env.example` for every Phase 1 variable and its default. Important values:

| Variable | Default / meaning |
|---|---|
| `ARIA_MEMORY_VAULT_DIR` | `$HOME/aria-memory-vault`; required existing directory for `start` |
| `WEKNORA_HOME` | `$HOME/.aria-conductor/weknora`; cache parent |
| `WEKNORA_COMPOSE_VERSION` | `v0.9.0`; any other value is rejected |
| `WEKNORA_COMPOSE_PROJECT` | `aria-weknora`; validated Compose/container/marker/status/stop scope |
| `WEKNORA_PORT` | `18088`; app loopback port |
| `WEKNORA_UI_PORT` | `18089`; UI loopback port |
| `WEKNORA_EMBEDDING_PORT` | `18434`; Ollama loopback port |
| `WEKNORA_APP_URL` | `http://127.0.0.1:18088`; derived/printed by start |
| `WEKNORA_UI_URL` | `http://127.0.0.1:18089`; derived/printed by start |
| `WEKNORA_EMBEDDING_URL` | `http://127.0.0.1:18434`; derived/printed by start |
| `WEKNORA_HEALTH_ATTEMPTS` / `WEKNORA_HEALTH_INTERVAL_SECONDS` | `180` / `1`; used for app and configured-MCP probes |
| `WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS` | `120`; parent-side deadline for `--with-weknora` / `-WithWeKnora`, independent of the runtime's health loops. Positive decimal integer with no leading zeros; PowerShell accepts `1-2147483647`, while Bash validation has no explicit upper bound |
| `WEKNORA_CHAT_MODE` | `auto` |
| `WEKNORA_CHAT_GATEWAY_BASE_URL` / `_MODEL` / `_API_KEY` | Operator gateway configuration; key is secret |
| `WEKNORA_CHAT_LOCAL_BASE_URL` / `_MODEL` / `_API_KEY` | Container-reachable local endpoint; model required for configured chat; key optional |
| `WEKNORA_EMBEDDING_BASE_URL` / `_MODEL` | `http://ollama:11434` / `nomic-embed-text` |
| `WEKNORA_MCP_ENDPOINT_ID` / `WEKNORA_MCP_TOKEN` | Verified-KB endpoint id and secret bearer token; both required for `.ready` |
| `WEKNORA_MCP_URL` | Derived output only; inherited full URLs are ignored |
| `SSRF_WHITELIST_EXTRA` | Computed as `ollama` plus selected chat host |
| `GIN_MODE` | Enforced `release` |

The script prints URLs but cannot export variables into its parent shell.
Aria startup wiring consumes the configured values explicitly. Tokens and API
keys are never written to markers or printed by this runtime.

The optional-start timeout must be a positive decimal integer with no leading
zeros; `0`, `0120`, signs, whitespace, and non-decimal forms are invalid.
PowerShell accepts only `1-2147483647`. The Bash validator has no explicit upper
bound. An invalid value or an expired deadline warns, leaves WeKnora disabled,
and starts Aria with the qmd/database fallback. On timeout the launcher stops the
optional runtime process tree so the sidecar's internal health/MCP loops cannot
consume Aria's startup budget. This parent-owned deadline is separate from
`WEKNORA_HEALTH_ATTEMPTS` and `WEKNORA_HEALTH_INTERVAL_SECONDS`.

## Verified-document importer

`import-verified.mjs` imports only the canonical verified vault directory. It does
not start containers, register models, import `knowledge/pending/`, or read the
derived knowledge base. Both the exported `runImport` API and the CLI enforce the
source boundary before environment validation, path enumeration, or
authentication: lexical resolution and canonical `realpath` resolution must both
identify exactly `/Users/happy/aria-memory-vault/knowledge/verified`. The exported
`validateVerifiedSourceForTest` and `runImportUncheckedForTest` helpers exist only
for synthetic test fixtures and must not be used for live imports. Node 24 is the
live-plan runtime.

```bash
export WEKNORA_APP_URL=http://127.0.0.1:18088
export WEKNORA_ADMIN_EMAIL=operator@example.invalid
export WEKNORA_ADMIN_PASSWORD= # supply the real value only in the operator environment
export WEKNORA_VERIFIED_KB_ID=replace-with-verified-kb-id
export WEKNORA_EMBEDDING_MODEL_ID=replace-with-active-embedding-model-id

node scripts/weknora-runtime/import-verified.mjs \
  --source /Users/happy/aria-memory-vault/knowledge/verified \
  --state /tmp/aria-weknora-live/dataload-state.json \
  --concurrency 2
```

All five environment variables are required. The app URL must be an HTTP(S) origin
without userinfo, query, fragment, or non-root path. The KB id is tried first; on
HTTP 404 the importer looks for exactly one KB named `aria-verified`, then creates
that document KB if no match exists. Both existing and created KBs must have the
configured embedding model, vector and keyword indexing enabled, and Wiki and
graph disabled; another name, type, model, or indexing strategy fails closed. KB
creation is attempted once without blind retries. After any ambiguous create
failure the importer re-lists by name and accepts exactly one valid KB; multiple
matches fail as `verified_kb_ambiguous`, and no match preserves the create error.
The embedding model must already exist, have type `Embedding`, and be `active`.

Recursive traversal collects and sorts regular `.md` paths only, skips symlinks
and other file types, and retains no document content. The two workers read and
hash files lazily after authentication. Each file is limited to 8 MiB, checked for
growth or metadata changes during the read, and its buffer is released after the
upload attempt or immediately when an existing document will be polled. Uploads
use the captured multipart contract: `file`, `fileName=verified/<relative-path>`,
`enable_multimodel=false`, and JSON metadata containing `source_path`, `sha256`,
`sensitivity:"internal"`, and `verification:"verified"`.

Two document workers run at a time; `--concurrency` accepts only `2`. Every request
has a 30-second timeout. Transient fetch and response-body failures, plus HTTP
408/425/429/500/502/503/504, receive at most three attempts with bounded backoff;
non-idempotent KB creation is excluded. Unread error bodies are cancelled before
retry or return. Successful JSON bodies are read through a 256 KiB limit, chunk
responses through a 1 MiB limit, and oversized bodies are cancelled rather than
parsed. Malformed JSON and malformed duplicate envelopes are terminal.

Each uploaded document id is atomically persisted before status polling. Status
polling is bounded to 900 polls at one-second intervals and accepts only
`completed`/`enabled`; `completed`/`disabled` fails immediately as
`document_disabled`, while `failed`, `cancelled`, `deleting`, and timeout are also
terminal for that run. A newly observed `failed`, `cancelled`, or `deleting`
status is recorded as `parse_failed`. On a later resume of a row already in one
of those states, the retained id is polled once; if it remains terminal, the row
records `operator_recovery_required` and the command exits nonzero without an
upload. Chunk pages contain at most 100 entries, all pages are fetched, every
chunk must be `ready`, and a document is rejected if its declared total exceeds
10,000 unique chunks. Not-ready chunk scans retry at most three times. A terminal
document failure does not cancel other documents, but the command exits nonzero
if any document fails.

The state file is mode `0600`, replaced atomically after each state transition,
and has this shape:

```json
{
  "version": 1,
  "documents": [
    {
      "relativePath": "projects/example/note.md",
      "sha256": "<64 lowercase hex characters>",
      "documentId": "<weknora-document-id>",
      "duplicate_of": "",
      "parseStatus": "completed",
      "enableStatus": "enabled",
      "chunkCount": 3,
      "error": ""
    }
  ]
}
```

On resume, a row is skipped only after the worker re-reads the current file, its
relative path and SHA-256 match, it has a nonempty document id, is already
`completed`/`enabled`, has at least one ready chunk recorded, and has no error. An
incomplete row with the same hash resumes polling its recorded document id instead
of uploading again. A matching-hash row whose prior remote status was `failed`,
`cancelled`, or `deleting` retains that id and polls it once. If it is still
terminal, the importer records `operator_recovery_required` with the retained id
and status and fails nonzero; it never uploads a second row automatically.

If the retained id's authenticated status request returns HTTP 404, the importer
treats that as verified operator deletion: it re-reads and re-checks the source
SHA-256, clears the stale id, and uploads one replacement. A timeout, network
failure, 5xx response, or `deleting` status is not evidence of absence and never
authorizes replacement. The importer does not call reparse or delete itself.

#### Operator recovery for terminal remote rows

1. Find the state row and JSON log entry with
   `error:"operator_recovery_required"`. Keep its `documentId`, `parseStatus`,
   and `relativePath`; do not clear the id, delete the state file, or upload the
   file manually.
2. Prefer reparsing the same remote identity. With an operator/admin bearer token
   in `OPERATOR_BEARER_TOKEN`, submit the pinned server's reparse operation:

   ```bash
   curl -sS -X POST \
     "$WEKNORA_APP_URL/api/v1/knowledge/$DOCUMENT_ID/reparse" \
     -H "Authorization: Bearer $OPERATOR_BEARER_TOKEN"
   ```

   Poll `GET /api/v1/knowledge/$DOCUMENT_ID` with the same bearer token until it
   reports `parse_status:"completed"` and `enable_status:"enabled"`. Then rerun
   the importer with the same `--state` file. It polls the retained id, verifies
   ready chunks, and succeeds without creating another remote document.
3. If reparse is not appropriate, the operator may instead delete that exact
   remote id:

   ```bash
   curl -sS -X DELETE \
     "$WEKNORA_APP_URL/api/v1/knowledge/$DOCUMENT_ID" \
     -H "Authorization: Bearer $OPERATOR_BEARER_TOKEN"
   ```

   Deletion is asynchronous. Poll `GET /api/v1/knowledge/$DOCUMENT_ID` until it
   returns a verified HTTP 404. Do not rerun the importer on `deleting`, timeout,
   network failure, or any 5xx response. After the 404, rerun with the same
   `--state`; the importer clears the stale id and uploads exactly one
   replacement.
4. For a row already in `deleting`, do not reparse or upload. Wait for the
   deletion worker to finish and verify the 404 above. If it remains `deleting`,
   investigate the WeKnora deletion task; the importer intentionally leaves the
   id intact and fails nonzero.

These steps preserve the Task 9 invariant that remote document ids reconcile to
unique content hashes and every retained remote row is completed/enabled.

Verified sources are immutable. If a row already has a document id and the local
SHA-256 changes, the importer records `source_changed`, retains the previous hash
and document identity, and performs no upload or status request. It never creates
a replacement or reports success for changed content. Keep the state file: losing
it removes the local evidence needed to enforce this immutability check. Use a
separate state file for each target KB, and run only one importer process against
a given state file.

WeKnora v0.9.0 deduplicates ordinary file uploads by content MD5/`file_hash`, not
`source_path`. On HTTP 409 the importer validates the `duplicate_file` envelope,
existing document id, metadata `source_path` and SHA-256, and existing MD5 against
the local bytes. Same content at a different path becomes a duplicate alias to the
existing remote document and records its id in `duplicate_of`; it does not fail.
A wrong hash, missing metadata, empty id, or malformed envelope fails closed.
Consequently, Task 9 must reconcile remote document count against unique content
hashes, not assume one remote document or 570 remote documents for 570 paths.

Logs are JSON lines containing counts, relative paths, document/KB/model ids,
statuses, chunk counts, and fixed error codes. Passwords, bearer tokens, document
content, server error bodies, and full app URLs are never logged or written to
state.

Importer verification uses only a fake fetch, synthetic credentials, and temporary
canonical-root fixtures; it does not require an operator vault or a running
WeKnora instance:

```bash
node --check scripts/weknora-runtime/import-verified.mjs
node --check scripts/weknora-runtime/import-verified.test.mjs
node --test scripts/weknora-runtime/import-verified.test.mjs
```

The Task 8 round-2 fix suite was executed under Node `v20.20.2` (50 tests passing).
Node 24 is the live-plan target, but Node 24 execution is **NOT VERIFIED** on this
host and must be run before live acceptance. These checks do not verify the live
570-document load, actual duplicate rate, WeKnora throughput, peak corpus memory,
or restart persistence; those belong to the dataload/live-acceptance tasks.

## Verification

```bash
bash -n scripts/weknora-runtime/start-weknora.sh
bash -n scripts/weknora-runtime/start-weknora.test.sh
bash scripts/weknora-runtime/start-weknora.test.sh
```

The test first re-executes under `env -i` with an explicit allow-list, then runs
the **real** `podman compose config` parser over `compose.test-base.yaml` plus
`compose.override.yaml` for both default and live project names. It asserts the
merged loopback ports, app mounts, images, internal-only service ports, project
container/volume names, networks, and pinned environment. This starts no
containers and pulls no images. Python 3 is required for JSON assertions.

Only the lifecycle/failure-injection portion puts fake `podman`, `curl`, `git`,
`mkdir`, and `docker` binaries on `PATH`. Those fakes are not Compose-validity
evidence. The Bash suite also statically guards the PowerShell project check
against regression to case-insensitive `-notmatch` and checks both runtimes'
exact `.started`/`.ready` marker names.

On Windows, run the validation-only regression with:

```powershell
pwsh -File scripts/weknora-runtime/start-weknora.ps1.test.ps1
```

It asserts valid-project positive controls, rejection of uppercase/traversal/
option-like names, and preservation of existing project markers. PowerShell
syntax/runtime behavior is **NOT VERIFIED** on this macOS host and must be
checked on a Windows runner before the Windows path is considered accepted.
