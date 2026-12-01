# WeKnora verified dataload — 2026-11-24

Date: 2026-11-25 (local, UTC+08:00)
Workspace: `/Users/happy/Documents/project/aria-conductor-retrieval`
Status: **PASS for the Task 9 dataload criteria.**

## Scope and process handling

The continuation owner monitored the existing importer, PID `89683`, rather than starting a second import. The process command observed at handoff was:

```text
node /Users/happy/Documents/project/aria-conductor-retrieval/scripts/weknora-runtime/import-verified.mjs --source /Users/happy/aria-memory-vault/knowledge/verified --state /tmp/aria-weknora-live/dataload-state.json --concurrency 2
```

Monitoring used bounded five-to-eight-minute stretches. No importer process remained after completion, so no resume, replacement upload, new project, new KB, new state file, or volume deletion was performed. The sidecar was left running and the import state was left intact. No feature configuration, Aria backend, commit, or push was changed.

Raw process/runtime evidence:

- `/tmp/aria-weknora-live/raw/dataload-process-start.json`
- `/tmp/aria-weknora-live/raw/dataload-completion.json`

## Runtime and pre-ingest evidence

| Field | Observed value | Evidence |
|---|---|---|
| Compose project | `aria-weknora-dataload` | `/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.started`, `/tmp/aria-weknora-live/run/weknora-aria-weknora-dataload.ready` |
| App URL | `http://127.0.0.1:18088` | `/tmp/aria-weknora-live/raw/000-health.meta.json` |
| Verified KB id | `cff50f92-a11e-4c6d-80ae-b72e9db94a95` | `/tmp/aria-weknora-live/raw/dataload-reconciliation.json` |
| Embedding model record id | `4ca707b7-838a-49b1-86ed-c1df243ebbda` | `/tmp/aria-weknora-live/raw/013-embedding-model-poll-001.response-body.json` |
| Embedding model | `nomic-embed-text`, status `active`, local Ollama | `/tmp/aria-weknora-live/raw/013-embedding-model-poll-001.response-body.json` |
| Local Qwen 3.8 model record | `8e001e61-8050-49eb-b496-8dde581f0abf`, name `qwen3.8-flash-next-iq3_xxs`, status `active` | `/tmp/aria-weknora-live/raw/011-create-chat-model.response-body.json` |
| Served model id before ingest | `qwen3.8-flash-next-iq3_xxs` | `/tmp/aria-weknora-live/raw/container-local-models.json` |
| Node runtime | `v20.20.2` | `node -v`; `/tmp/aria-weknora-live/raw/dataload-process-start.json` |

The Qwen model artifact was last modified at `2026-11-25T04:18:37.209010+08:00`, before the importer started at `04:27:52`. Its paired status artifact contains `200`. The original in-container shell command text was not retained, so that command text is **NOT VERIFIED**; the raw response and pre-ingest timestamp are retained.

Pre-ingest health request evidence:

```text
GET http://127.0.0.1:18088/health
HTTP 200
{"status":"ok"}
```

Raw artifacts:

- `/tmp/aria-weknora-live/raw/000-health.meta.json`
- `/tmp/aria-weknora-live/raw/000-health.response-body.json`
- `/tmp/aria-weknora-live/raw/health-after-start.json`
- `/tmp/aria-weknora-live/raw/container-local-models.json`
- `/tmp/aria-weknora-live/raw/container-local-models.status.txt`

## Monitoring checkpoints

| Local time | PID alive | State rows | Completed/enabled | Pending | Duplicates | Errors |
|---|---:|---:|---:|---:|---:|---:|
| 05:12:52 | yes | 300 | 298 | 2 | 0 | 0 |
| 05:21:14 | yes | 362 | 360 | 2 | 0 | 0 |
| 05:29:20 | yes | 420 | 418 | 2 | 0 | 0 |
| 05:37:25 | yes | 482 | 480 | 2 | 0 | 0 |
| 05:45:32 | yes | 541 | 539 | 2 | 0 | 0 |
| 05:50:40 | no | 570 | 570 | 0 | 0 | 0 |

The final monitoring command exited `1` only because its trailing `pgrep` found no importer and raised `CalledProcessError`; the state summary in the same output showed completion. A separate read-only process check then confirmed no importer remained:

```text
$ ps -p 89683 -o pid,ppid,lstart,etime,state,command
  PID  PPID STARTED                      ELAPSED STAT COMMAND

$ pgrep -af '[i]mport-verified.mjs'
(no output)
```

## Final counts

| Metric | Actual count |
|---|---:|
| Source Markdown paths | 570 |
| State rows / unique source paths | 570 |
| Unique imported documents | 570 |
| Duplicate aliases | 0 |
| Unique content hashes | 570 |
| Unique remote document ids | 570 |
| Remote documents completed/enabled | 570 |
| Terminal failures | 0 |
| Pending imports | 0 |
| Total chunks, unique documents | 1,999 |
| Elapsed import time | 4,912 seconds (`1:21:52.674037`) |
| Node | `v20.20.2` |

Reconciliation identities held exactly:

```text
570 source paths = 570 unique imported documents + 0 duplicate aliases
570 remote document ids = 570 unique content hashes
570/570 remote documents completed and enabled
0 terminal failures; 0 pending imports
```

The importer's terminal log summary was:

```json
{"event":"summary","status":"completed","total":570,"imported":570,"skipped":0,"duplicates":0,"failed":0,"chunkCount":1999}
```

There was one summary event and no `event:"error"` entry in `/tmp/aria-weknora-live/dataload.log`.

Elapsed time was derived from the recorded process start `2026-11-25T04:27:52+08:00` to the final log modification time `2026-11-25T05:49:44.674037+08:00`. The derivation is retained in `/tmp/aria-weknora-live/raw/dataload-completion.json`.

## Source/state reconciliation

Exact command:

```bash
python3 /tmp/aria-weknora-live/reconcile-source.py
```

Observed exit code: `0`. Exact output:

```json
{
  "captured_at": "2026-11-24T21:51:22.953496+00:00",
  "checks": {
    "all_rows_have_hash_id_chunks": true,
    "all_source_hashes_match_state": true,
    "duplicate_aliases_reference_unique_ids": true,
    "source_count_570": true,
    "source_paths_equal_unique_plus_duplicates": true,
    "state_paths_equal_source_paths": true,
    "state_paths_unique": true,
    "state_version_1": true,
    "unique_document_ids_equal_unique_hashes": true,
    "zero_failures": true,
    "zero_pending": true
  },
  "duplicate_aliases": 0,
  "extra_state_paths": [],
  "failures": 0,
  "hash_mismatches": [],
  "missing_source_paths": [],
  "pass": true,
  "pending": 0,
  "source_count": 570,
  "source_root": "/Users/happy/aria-memory-vault/knowledge/verified",
  "state_path": "/tmp/aria-weknora-live/dataload-state.json",
  "state_rows": 570,
  "total_chunks_unique_documents": 1999,
  "unique_content_hashes": 570,
  "unique_document_ids": 570,
  "unique_imported_documents": 570
}
```

Raw artifact: `/tmp/aria-weknora-live/raw/dataload-source-reconciliation.json`.

## Remote KB reconciliation

Exact command:

```bash
python3 /tmp/aria-weknora-live/live_client.py reconcile
```

Observed exit code: `0`. Exact output:

```json
{
  "captured_at": "2026-11-24T21:51:23.120914Z",
  "verified_kb_id": "cff50f92-a11e-4c6d-80ae-b72e9db94a95",
  "embedding_model_id": "4ca707b7-838a-49b1-86ed-c1df243ebbda",
  "source_count": 570,
  "unique_imported_documents": 570,
  "duplicate_aliases": 0,
  "unique_content_hashes": 570,
  "remote_document_count": 570,
  "total_chunks_unique_documents": 1999,
  "failures": 0,
  "pending": 0,
  "incomplete_remote_document_ids": [],
  "checks": {
    "source_count_570": true,
    "source_paths_accounted": true,
    "zero_failures": true,
    "zero_pending": true,
    "all_rows_have_hash_id_chunks": true,
    "remote_count_equals_unique_hashes": true,
    "remote_ids_equal_state_ids": true,
    "remote_hashes_equal_state_hashes": true,
    "remote_all_completed_enabled": true
  },
  "pass": true
}
```

Raw artifacts:

- `/tmp/aria-weknora-live/raw/dataload-reconciliation.json`
- `/tmp/aria-weknora-live/raw/100-verified-documents-page-001.response-body.json` through `006.response-body.json`
- The six pages reported `total:570`; pages 1-5 returned 100 documents each and page 6 returned 70.

## Vault commit evidence

Before-load artifacts recorded commit `f15ab77c7f1bd4cce28dc7b5e4f841b4fa79ab6f`, an empty status, and 570 Markdown files:

- `/tmp/aria-weknora-live/raw/vault-commit-before.txt`
- `/tmp/aria-weknora-live/raw/vault-status-before.txt`
- `/tmp/aria-weknora-live/raw/vault-commit-immediately-before-load.txt`
- `/tmp/aria-weknora-live/raw/vault-status-immediately-before-load.txt`
- `/tmp/aria-weknora-live/raw/vault-md-count-before-load.txt`

Exact after-load commands and output:

```bash
$ git -C /Users/happy/aria-memory-vault rev-parse HEAD
f15ab77c7f1bd4cce28dc7b5e4f841b4fa79ab6f

$ git -C /Users/happy/aria-memory-vault status --porcelain
(no output)

$ find /Users/happy/aria-memory-vault/knowledge/verified -type f -name '*.md' | wc -l
570
```

After-load artifacts:

- `/tmp/aria-weknora-live/raw/vault-commit-after.txt`
- `/tmp/aria-weknora-live/raw/vault-status-after.txt`
- `/tmp/aria-weknora-live/raw/vault-md-count-after.txt`

The commit was unchanged and the vault remained clean.

## Post-import sidecar and artifact integrity

Exact command and output:

```bash
$ curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:18088/health
{"status":"ok"}
HTTP 200
```

Raw artifact: `/tmp/aria-weknora-live/raw/sidecar-health-after.txt`.

Exact checksum command and output:

```bash
$ shasum -a 256 /tmp/aria-weknora-live/dataload-state.json /tmp/aria-weknora-live/dataload.log
3dd98f88f766305b1ff884cf1f640c4131b0da28b2595cd34664ffe01de377a6  /tmp/aria-weknora-live/dataload-state.json
460d5ec977d8e78ca4628de933dabc1b5aa38bc7337ca4206deea1a9dfe8c21a  /tmp/aria-weknora-live/dataload.log
```

The state file mode is `0600`; the log mode is `0644`. Raw checksum artifact: `/tmp/aria-weknora-live/raw/dataload-artifact-sha256.txt`.

## Concerns and NOT VERIFIED

- Node 24 execution is **NOT VERIFIED**; the live importer ran under Node `v20.20.2`.
- The original in-container `/v1/models` shell command text is **NOT VERIFIED** because it was not retained. The pre-ingest response artifact and HTTP 200 status artifact are present.
- The importer's OS exit code was not captured by the continuation owner, so it is **NOT VERIFIED**. Its terminal summary was `status:"completed"` with zero failures, and independent reconciliation passed.
- No same-content duplicate occurred in this corpus, so live duplicate-alias handling was not exercised. The duplicate count is exactly zero.
- Reports are uncommitted. No sidecar stop, feature configuration change, Aria backend change, volume deletion, commit, or push was performed.
