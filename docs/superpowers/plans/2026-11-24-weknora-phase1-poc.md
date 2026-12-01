# WeKnora Phase 1 Runtime POC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decide by runtime evidence whether WeKnora Lite or Docker Compose is the Phase 1 knowledge backend, and prove the ingest-to-MCP-query seam before any Aria code changes.

**Architecture:** Run a throwaway WeKnora instance in `/tmp/weknora-poc` (no shared install). Import one verified knowledge document, create a workspace-scoped MCP endpoint with its bearer token, and query it through the public `/mcp/<endpoint_id>` route. The output is a go/no-go report and a concrete Phase 1 implementation plan; this plan does not modify Aria code.

**Tech Stack:** Go 1.26+ (Lite build), Node 22+ and the WeKnora frontend (Lite build), or Docker/Podman Compose with PostgreSQL and Redis; HTTP MCP.

**Spec:** `docs/superpowers/specs/2026-11-24-memory-knowledge-hub-design.md` (Sections 5.3, 5.9, 10, 11; narrow POC findings)

## Global Constraints

- Worktree for the report: `/Users/happy/Documents/project/aria-conductor-retrieval`; do not touch the main checkout or other worktrees.
- Clone/build/run WeKnora only under `/tmp/weknora-poc` or disposable containers. Do not install packages globally, do not add Homebrew/npm/global tooling, and do not change the user's WeKnora data.
- Leave the repository uncommitted and do not push. The only repository artifact from this track is the report under `docs/reviews/`.
- Do not edit `act-mcp/**`, `act-aria/**`, `act-knowledge/**`, `application.yml`, or the qmd runtime; implementation starts only after this POC's go/no-go report is accepted.
- Never write a real secret into the report, logs, or test fixtures. Mask tokens and API keys.
- Import only a small verified knowledge fixture; do not import the whole vault in this POC.

---

### Task 1: Verify prerequisites and choose the runtime mode

**Files:**
- Evidence: `/tmp/weknora-poc/preflight.txt` (outside the repository)

- [ ] **Step 1: Capture the host tools**

Run:
```bash
{
  date -u
  go version || true
  node --version || true
  pnpm --version || true
  podman --version || true
  docker --version || true
  podman info >/dev/null 2>&1 && echo 'podman: running' || echo 'podman: unavailable'
  docker info >/dev/null 2>&1 && echo 'docker: running' || echo 'docker: unavailable'
} | tee /tmp/weknora-poc/preflight.txt
```
Expected: a record of what is available. A missing Go 1.26+ or Node 22+ is a
reason to choose Compose, not a failure.

- [ ] **Step 2: Inspect the upstream release and Lite docs**

Run:
```bash
mkdir -p /tmp/weknora-poc
git clone --depth 1 --branch v0.9.0 https://github.com/Tencent/WeKnora.git /tmp/weknora-poc/WeKnora || \
  git clone --depth 1 https://github.com/Tencent/WeKnora.git /tmp/weknora-poc/WeKnora
sed -n '1,220p' /tmp/weknora-poc/WeKnora/docs/LITE.md 2>/dev/null || true
sed -n '1,220p' /tmp/weknora-poc/WeKnora/docker-compose.yml 2>/dev/null || true
```
Record the exact tag/commit, the Lite build prerequisites, the health endpoint,
the default port, the API credential/bootstrap flow, and the MCP endpoint route.

- [ ] **Step 3: Choose and record the mode**

Write the decision in `/tmp/weknora-poc/mode.txt`:
- `lite` only if a local build/run is supported without global installs.
- `compose` if Lite cannot run or its MCP route is not present.
State the exact commands the next task will use.

---

### Task 2: Start the POC instance and prove health

**Files:**
- Evidence: `/tmp/weknora-poc/start.log`, `/tmp/weknora-poc/health.txt`

- [ ] **Step 1: Start with the chosen mode**

For Compose, run from the clone:
```bash
cd /tmp/weknora-poc/WeKnora
docker compose up -d 2>&1 | tee /tmp/weknora-poc/start.log
```
or the repository's documented `podman compose` equivalent. For Lite, run the
documented build/run command and redirect to the same log.

- [ ] **Step 2: Wait for health**

Use the health URL documented in Task 1, for example:
```bash
curl -fsS --retry 30 --retry-delay 2 http://127.0.0.1:<port>/health \
  | tee /tmp/weknora-poc/health.txt
```
Do not proceed until the service reports healthy.

- [ ] **Step 3: Record the base URL and bootstrap credential location**

The credential is a POC secret. Store it only in `/tmp/weknora-poc/` with mode
`0600`; never print it in the report or commit it.

---

### Task 3: Ingest one verified knowledge document

**Files:**
- Evidence: `/tmp/weknora-poc/ingest.json`

- [ ] **Step 1: Create or reuse a workspace**

Use the upstream API/UI documented in Task 1. Capture the workspace id and the
Admin/Contributor credential in `/tmp/weknora-poc/`.

- [ ] **Step 2: Upload the fixture**

Use this verified file, which contains the real Maven build command:
```text
/Users/happy/aria-memory-vault/knowledge/verified/projects/aria-conductor/project-build-configuration-76fab265.md
```
Upload it with the documented ingestion API or UI. Record the document id,
workspace id, and the source path in `/tmp/weknora-poc/ingest.json`.

- [ ] **Step 3: Wait for parsing/indexing**

Poll the documented document-status endpoint until the status is completed or
failed. Record the final status. If it failed, capture the error and stop the
task; the report is a no-go until a verified document can be ingested.

---

### Task 4: Prove the per-workspace MCP endpoint

**Files:**
- Evidence: `/tmp/weknora-poc/mcp.txt`

- [ ] **Step 1: Create the MCP endpoint and its token**

Use the documented `/api/v1/mcp-endpoints` management route or UI. Create an
endpoint scoped to the workspace and the ingested knowledge base. Store the
bearer token in a mode-0600 file; mask it in all output.

- [ ] **Step 2: Initialize and list tools over `/mcp/<endpoint_id>`**

Run the MCP initialize and `tools/list` requests with the bearer token. Capture
only the tool names and status codes, not the token. Accept only a real MCP
handshake; an HTML page or a 404 is a no-go for this route.

- [ ] **Step 3: Query the ingested document**

Call the knowledge-search tool for:
```text
What Maven command runs the full unit test tier?
```
Capture the returned document ids, titles, and whether the answer text contains
`mvn clean test -Dspring.profiles.active=h2`. A 200 with no relevant hit is a
quality no-go, not a transport success.

---

### Task 5: Go/no-go report and Phase 1 implementation plan

**Files:**
- Create: `docs/reviews/2026-11-24-weknora-phase1-poc.md`

- [ ] **Step 1: Write the report**

Include:
- Host prerequisites and chosen mode.
- Upstream tag/commit and exact start commands.
- Health evidence.
- Ingest document id/status (source path, no secret).
- MCP handshake/tool names and the query result, with tokens masked.
- A go/no-go decision for `WeKnoraKnowledgeContextContributor`.
- If go: the exact endpoint/token env names the Aria client will use, and a
  proposed Phase 1 implementation plan (client, contributor, startup, tests).
- If no-go: the failing seam and the fallback (Compose or keep qmd knowledge).

- [ ] **Step 2: Clean up only POC resources**

Stop/remove the POC containers you created and any `/tmp` clone if it is no
longer needed. Do not stop qmd or the user's other containers. Do not delete
the user's vault.

- [ ] **Step 3: Leave uncommitted and return the report path**

Return `docs/reviews/2026-11-24-weknora-phase1-poc.md` and the go/no-go decision
to the leader. Do not implement Aria code in this track until the leader accepts
the report.
