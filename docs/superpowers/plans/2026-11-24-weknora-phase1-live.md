# WeKnora Phase 1 Data Load and Live Acceptance Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Load all 570 verified knowledge documents, prove `ask`/summaries/Auto-Wiki and verified/derived isolation, then run a real Aria turn and a qmd-fallback turn with captured evidence.

**Architecture:** A resumable Node importer uses the exact API sequence captured by the core plan's feature spike. Live acceptance uses the Podman sidecar, local Qwen 3.8 (or the configured gateway), an isolated Aria H2 database on port 18080, and qmd on 8181. The operator's main backend on 8080 is never touched.

**Tech Stack:** Node 20+ fetch (actual runtime recorded), WeKnora v0.9.0 REST/MCP, Podman Compose, local Qwen 3.8, Aria Java 21, H2, qmd, Ollama test model for Aria if needed.

**Spec:** `docs/superpowers/specs/2026-11-24-weknora-phase1-design.md`
**Core plan:** `docs/superpowers/plans/2026-11-24-weknora-phase1-core.md`
**Feature spike contract:** `docs/reviews/2026-11-24-weknora-phase1-feature-spike.md`

## Global Constraints

- Work only in `/Users/happy/Documents/project/aria-conductor-retrieval` and `/tmp/aria-weknora-dataload`; do not touch the main checkout or its backend.
- Leave changes uncommitted and do not push. No secrets in the repository, reports, logs, or fixtures.
- Data source is exactly `/Users/happy/aria-memory-vault/knowledge/verified` (570 Markdown files at plan time); never import `pending/`.
- `aria-verified` is the only KB Aria may read. Auto-Wiki may write only `aria-derived`.
- Use the actual local Qwen 3.8 endpoint when container-reachable; if it is loopback-only and cannot be reached, record BLOCKED rather than substituting silently.
- A cloud gateway is used only when explicitly configured; its key is masked and never printed.
- WeKnora is optional in product code, but this live acceptance requires it to be healthy.
- Every factual claim cites a raw artifact or a runnable command with captured output. Unobserved values are NOT VERIFIED.

## Live sequence

The live tasks are sequential because they share one WeKnora database and one Aria test DB.
Core implementation waves remain parallel; this plan does not start until core review is green.

---

### Task 8: Resumable verified-document importer

**Files:**
- Create: `scripts/weknora-runtime/import-verified.mjs`
- Create: `scripts/weknora-runtime/import-verified.test.mjs`
- Modify: `scripts/weknora-runtime/README.md`

**Interfaces:**
- Consumes: the exact API sequence in the feature-spike report; env
  `WEKNORA_APP_URL`, `WEKNORA_ADMIN_EMAIL`, `WEKNORA_ADMIN_PASSWORD`,
  `WEKNORA_VERIFIED_KB_ID`, `WEKNORA_EMBEDDING_MODEL_ID`.
- Produces: `import-verified.mjs --source <dir> --state <json> --concurrency 2`; state
  records `relativePath`, `sha256`, `documentId`, `parseStatus`, `enableStatus`,
  `chunkCount`, `error`.

- [ ] **Step 1: Write failing importer tests with a fake fetch**

Cover: source allow-list (`knowledge/verified` only), deterministic file ordering,
SHA-256 idempotency (existing hash is skipped), bounded concurrency of 2, retry of
transient upload/status failures with a cap, terminal parse failure recorded and
non-zero exit, and state written after every document. No real WeKnora is used.

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
node --test scripts/weknora-runtime/import-verified.test.mjs
```
Expected: FAIL because the importer does not exist.

- [ ] **Step 3: Implement the importer**

Use the spike's authenticated REST sequence exactly: login, resolve/create the verified
KB, resolve the embedding model, upload each Markdown file with source path and SHA-256
metadata, poll document status until `completed` or terminal failure, fetch chunks, and
append state. Keep concurrency at 2. Print only counts, relative paths, ids, and statuses;
never print passwords/tokens/content.

- [ ] **Step 4: Run green and syntax-check**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
node --check scripts/weknora-runtime/import-verified.mjs
node --test scripts/weknora-runtime/import-verified.test.mjs
```
Expected: rc=0. Document resume behavior and the exact env contract. Leave uncommitted.

---

### Task 9: Load all verified knowledge

**Files:**
- Evidence: `/tmp/aria-weknora-dataload/dataload-state.json`
- Evidence: `/tmp/aria-weknora-dataload/dataload.log`
- Create: `docs/reviews/2026-11-24-weknora-dataload.md`

- [ ] **Step 1: Start a clean live sidecar**

Use the core runtime script with `WEKNORA_COMPOSE_PROJECT=aria-weknora-dataload`, app
`18088`, UI `18089`, embedding `18434`; require
`.run/weknora-aria-weknora-dataload.started` and, after MCP provisioning,
`.run/weknora-aria-weknora-dataload.ready`. Create `aria-verified` and `aria-derived`.
Configure the actual local
Qwen 3.8 endpoint and prove `/v1/models` from inside the WeKnora network before ingest.
Record the served model id and raw health output.

- [ ] **Step 2: Run the 570-document import**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
node scripts/weknora-runtime/import-verified.mjs \
  --source /Users/happy/aria-memory-vault/knowledge/verified \
  --state /tmp/aria-weknora-dataload/dataload-state.json \
  --concurrency 2 \
  > /tmp/aria-weknora-dataload/dataload.log 2>&1
```
Record the vault commit before the load and verify it is unchanged afterwards. Run in
the background and monitor the state file, not a short polling loop. Expected: all 570
source paths accounted for, zero terminal failures, zero pending imports, and every state
row carrying SHA-256 + document id (or duplicate-of id) + chunk count. The server deduplicates
by content hash, so remote completed/enabled document count must equal the number of unique
content hashes, not necessarily 570; same-content paths are recorded as duplicate aliases.
Changed content for an already-imported source path fails closed as `source_changed` rather
than creating a second live document.

- [ ] **Step 3: Reconcile the count**

Query WeKnora for the verified KB document list and compare it with the state file.
Reconcile: source paths = imported unique documents + duplicate aliases; remote document
ids = unique content hashes; every remote document is completed/enabled. Any mismatch is a
failed dataload, not a partial success. Record exact counts, duplicate count, vault commit,
and the command/output. Do not claim 570 remote documents from the source directory alone.

- [ ] **Step 4: Write the dataload report**

Report source count, imported count, skipped duplicates, failures, total chunks, elapsed
time, KB id, embedding model id, and raw artifact paths. Mark any unobserved field NOT
VERIFIED. Leave uncommitted.

---

### Task 10: Direct WeKnora feature acceptance

**Files:**
- Evidence: `/tmp/aria-weknora-dataload/feature-*.json`
- Create: `docs/reviews/2026-11-24-weknora-phase1-live-acceptance.md`

- [ ] **Step 1: Create the verified read endpoint**

Create an MCP endpoint scoped only to `aria-verified`; allow `search_knowledge` and `ask`.
Store the token mode 0600; mask it in every artifact/report. Prove missing and invalid
tokens return 401 JSON. As a separate operator-only negative check, attempt
`search_knowledge` and `ask` with the `aria-derived` KB id/name selector and require
rejection or zero derived results; if the server accepts out-of-scope selection, record
NO-GO. The Aria Java client remains selector-free.

- [ ] **Step 2: Prove verified retrieval at corpus scale**

Query for the known Maven build fact and at least two other facts from different loaded
documents. Require the expected source titles in the top results and record scores,
ranks, KB ids, and raw `structuredContent`. The raw API may return a `summary` chunk; run
the Java client/tool path and require zero summary/generated chunks in its hits. Record
both the raw and filtered results.

- [ ] **Step 3: Prove `ask`**

Call `ask` through the verified endpoint with a question whose answer exists in the
loaded corpus. Require a non-empty answer and citations that resolve to `aria-verified`.
Record the exact request/response schema and chat model id. Reuse the returned `session_id`
for one follow-up and record whether the session is durable; if no follow-up is executed,
mark durable session behavior NOT VERIFIED. A transport 200 without a grounded answer is
a failure.

- [ ] **Step 4: Prove summaries**

Trigger summaries for a small sample (at least 3 documents), poll raw status, and require
completed summaries. Record the sample ids and final raw statuses; do not infer success
from a creation response.

- [ ] **Step 5: Prove Auto-Wiki and derived isolation**

Enable Auto-Wiki for a small verified sample, wait for at least one generated page, and
record its derived KB id. Search the verified endpoint for a unique generated marker and
require zero verified hits. Confirm the Aria endpoint's `knowledge_base_ids` contains only
`aria-verified`. If WeKnora cannot target `aria-derived`, the acceptance fails.

- [ ] **Step 6: Write the direct acceptance section**

Record PASS/FAIL for retrieval, ask, summaries, Auto-Wiki, auth, and isolation. No claim
without raw evidence. Leave uncommitted.

---

### Task 11: Real Aria turn and fallback turn

**Files:**
- Evidence: `/tmp/aria-weknora-dataload/backend.log`
- Evidence: `/tmp/aria-weknora-dataload/run-*.json`, `manifest-*.json`
- Modify: `docs/reviews/2026-11-24-weknora-phase1-live-acceptance.md`

**Interfaces:**
- Consumes: core implementation, verified MCP endpoint, qmd on 8181.
- Produces: isolated backend on 18080, H2 DB `/tmp/aria-weknora-dataload/db/act_db`.

- [ ] **Step 1: Build and start the isolated backend**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower
mvn -q -pl act-app -am package -DskipTests -Djacoco.skip=true
```
Start the fat jar on 18080 with the isolated H2 URL, qmd env, and
`ARIA_KNOWLEDGE_WEKNORA_ENABLED=true`, URL/token for the verified endpoint. Use the
existing Aria test LLM provider (Ollama fallback if the product gateway is down) and record
which model actually served the run. Do not touch port 8080.

- [ ] **Step 2: Ask Aria a natural knowledge question**

Create an Aria run with the default Aria agent id and a prompt such as:
`What Maven command runs the full unit test tier, and what is the exact run API prompt field?`
Wait for a terminal state. Require:
- final output contains `mvn clean test -Dspring.profiles.active=h2` and `promptSeed`;
- the turn manifest contains `knowledge:weknora` with verified source ids;
- the normal turn does not also inject `knowledge:qmd`;
- no `aria-derived` source id appears.

- [ ] **Step 3: Exercise `ask_knowledge`**

Call the Aria MCP tool directly or through a controlled Aria turn. Require a grounded answer
with verified citations and the uniform envelope. Record the tool request/response; do not
claim the model called it unless the trajectory shows the call.

- [ ] **Step 4: Prove qmd fallback**

Stop only the WeKnora app container, keep qmd running, and create a second Aria run with a
known qmd knowledge question. Require `knowledge:qmd` in the manifest plus the degraded
reason; if qmd also fails, require newest-five. Restart WeKnora and confirm health.

- [ ] **Step 5: Clean up the isolated backend**

Stop the 18080 backend and its run-owned core. Leave the WeKnora sidecar and its loaded data
running for the operator; record that choice and the project-specific started/ready
markers. Confirm the main 8080 backend and qmd were not signalled.

- [ ] **Step 6: Finish the live report**

Include run ids, final outputs, manifest sections/sources, model ids, dataload count,
feature verdicts, fallback verdict, cleanup, and every NOT VERIFIED item. Leave uncommitted.

---

### Task 12: Independent live-evidence review

**Files:**
- Create: `.superpowers/sdd/2026-11-24-weknora-phase1-live/live-review.md`

- [ ] **Step 1: Dispatch a read-only reviewer**

Give the reviewer the dataload report, live acceptance report, raw artifact directory, and
the design spec. Require it to verify counts against raw state/API artifacts, distinguish
transport success from grounded answers, check derived isolation, and flag every invented
or unsupported claim.

- [ ] **Step 2: Resolve findings through an implementer**

Any Critical/Important evidence or product finding goes back to the owning subagent; rerun
only the affected acceptance. Minor findings are fixed or parked with an explicit ruling.
Do not mark the phase complete while a load-bearing finding is open.

- [ ] **Step 3: Return the final evidence paths**

Return the two report paths, final PASS/FAIL per feature, dataload count, Aria run ids, and
remaining NOT VERIFIED items to the leader. Nothing is committed or pushed.
