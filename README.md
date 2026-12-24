# Aria Conductor

An open-source AI Agent orchestration and governance platform.

Aria Conductor provides a complete control tower for managing fleets of AI agents with built-in governance workflows, approval gates, and observability.

## Features

- **Multi-Agent Orchestration** — Create, configure, and manage multiple AI agents with different roles (Business Analyst, Developer, QA)
- **Governance Workflows** — Built-in approval gates, review cycles, and compliance checkpoints
- **Aria Assistant** — AI-powered operator assistant for managing your agent fleet
- **LLM Provider Agnostic** — Works with OpenAI, DeepSeek, or any OpenAI-compatible API
- **Aria 3.2 Split Execution Plane** — The backend talks over HTTP to **orca-runtime**, an isolated container running **OpenCode** and **Qoder** (`qodercli`) with Playwright and `orcad`. The runtime is multi-arch (`linux/amd64` + `linux/arm64`), so Windows x86_64, Linux x86_64 and Apple Silicon macOS all work
- **Orca Desktop / Mobile Pairing** — Configure -> Runtime pairs the Orca Desktop app or a mobile device against the runtime (`ORCAD_BIND_HOST`, `ORCA_PAIRING_ADDRESS`)
- **MCP Server** — Embedded Model Context Protocol server at `/mcp` (Java, `act-mcp`)
- **Real-time Dashboard** — React-based dashboard with live agent status, kanban board, and activity timeline

## Dashboard

![Overview: decision-first KPIs above the governed kanban board](docs/reviews/shots/ui-refresh-overview.png)

![Crew: workload signals and the hiring catalog on the same token surfaces](docs/reviews/shots/ui-refresh-crew.png)

![Workflows: the governed workflow surface after the Wave 2 refresh](docs/reviews/shots/ui-refresh-workflows.png)

![Aria chat in its empty state after the Wave 2 refresh](docs/reviews/shots/ui-refresh-aria.png)

A short tour of the refreshed surface:

- **Every route is token-driven.** The Wave 2 refresh rebuilds the shell, Overview, operator pages
  (Crew, Providers, Runs, Ops), knowledge/admin pages (Knowledge, Memory, Reports, Workflows, Jobs,
  Settings), chat and the shared overlays on the same shadcn/Tailwind tokens. The captures above
  come from the current `main`.
- **Grouped navigation** — Operate, Build, Chat and System rails keep runs, governed work,
  conversation and configuration apart.
- **Overview, decisions first** — the four KPIs (active agents, running runs, pending approvals,
  recorded tokens), the "Needs your decision" queue and the recovery list sit above the governed
  kanban board.
- **Crew, Runs, Ops** — the roster and its workload signals, live run detail and the approval
  surface use the same flat card/badge language as the Overview.
- **Knowledge, Workflows, Reports** — versioned knowledge, governed workflow steps and generated
  reports keep their existing behaviour with the new surfaces.
- **Aria** — chat with send and stop controls; approval, clarification and memory-proposal asks
  render as inline decision cards, next to the same decision queue on the Overview.
- **Theme toggle** — dark and light, remembered per browser.
- **Runtime badge and connection indicator** — the topbar names the agent core and shows whether
  the live event feed is connected.

To see it locally, follow [Quick Start](#quick-start) and open
[http://localhost:5173](http://localhost:5173).

## Current limits

- **No spend cap.** There is no per-run token or cost budget; a run is bounded by the configured
  wall-clock deadline. "Recorded tokens" only sums usage a run actually reported, so a timed-out
  or failed run may be under-counted.
- **All agent runs execute in orca-runtime.** The backend no longer spawns agent cores on its own
  host. If `ARIA_ORCA_ENDPOINT` is unreachable, Aria starts in degraded mode and runs fail until
  the runtime is reachable.
- **Memory is operator-fed.** Recall is injected into every prompt, but memory accumulates through
  operator/MCP writes and proposals — there is no automatic post-run extraction.

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Backend | Java 21, Spring Boot 3.3, Spring Data JPA |
| Frontend | React 19, Vite, TypeScript |
| Execution Plane | `orca-runtime` container: `orca-ide`/`orcad`, OpenCode, Qoder CLI (`qodercli`), Playwright |
| Database | H2 (dev) / MariaDB (production) |
| MCP Server | Java, embedded (Spring AI MCP at `/mcp`) |
| Containerization | Docker / Podman, Docker Compose / Podman Compose |

## Quick Start

### Prerequisites

- Docker or Podman with a compose provider (`docker compose` / `podman compose`)
- An LLM API key (OpenAI, DeepSeek, etc.)
- **Local Dev Mode only:** Java 21, Maven 3.9+, Node.js 20+, pnpm 9+

### 1. Clone and configure

```bash
git clone https://github.com/HappyLiang12/aria-conductor.git
cd aria-conductor
cp .env.example .env
```

Edit `.env` and set your LLM API key:
```
LLM_API_KEY=your-api-key-here
```

### 2. Choose a topology

Aria 3.2 supports three host OS targets: **Windows x86_64**, **macOS (Apple Silicon arm64 and Intel)**, and **Linux**.

#### Option A — Full Compose (all services in containers)

```bash
docker compose up -d --build
# or: podman compose up -d --build
```

This starts MariaDB, the backend, the frontend and `orca-runtime` (`aria-orca-runtime`).
Wait for health checks, then open [http://localhost:3000](http://localhost:3000)
(the Dashboard is published on `FRONTEND_PORT`, default `3000`).

#### Option B — Local Dev Mode (backend + frontend on the host)

The host backend talks to `orca-runtime` at `http://127.0.0.1:19478`. The startup scripts
start `orca-runtime` via compose when it is not already healthy; if no container runtime is
available they warn and continue in degraded mode instead of failing startup.

**Windows x86_64 (one-click):**

```powershell
.\scripts\start.ps1
```

`start.ps1` checks the environment, starts/repairs the podman machine, prepares `.env`,
starts `orca-runtime` via compose, starts the backend and frontend on the host, verifies the
backend (`:8080`), dashboard (`:5173`) and `orca-runtime` (`:19478/health`), then prints the
running mode. Stop everything with:

```powershell
.\scripts\stop.ps1
```

`stop.ps1` runs `compose stop orca-runtime` (never `down -v`), so the volumes (`orca_qoder`,
`orca_profile`, `orca_opencode_config`, `orca_opencode_data`, `mariadb_data`) are preserved.

Or start the services individually:

```powershell
.\scripts\start-backend.ps1
.\scripts\start-frontend.ps1
```

**macOS (Apple Silicon arm64 & Intel) / Linux:**

```bash
./scripts/start-backend.sh
./scripts/start-frontend.sh
```

Open [http://localhost:5173](http://localhost:5173). `start-backend.sh` accepts
`--skip-runtime` (skips the `orca-runtime` health check/startup; `--skip-sandbox` is kept as
a backwards-compatible alias) and `--orca-endpoint=http://host:19478`.

> **macOS note:** the standalone macOS `orca` binary cannot run `orca serve`. Run
> `orca-runtime` through the Podman or Docker container (the multi-arch image supports both
> `linux/amd64` and `linux/arm64`), or pair an Orca Desktop install from Configure -> Runtime.

### 3. Open the Dashboard

- **Full Compose**: [http://localhost:3000](http://localhost:3000)
- **Local Dev Mode**: [http://localhost:5173](http://localhost:5173)

### 4. Authenticate Qoder CLI (for the `qoder` core)

Qoder runs inside the `orca-runtime` container. Authenticate it once and the session persists
in the `orca_qoder` volume (`/home/orca/.qoder`):

```bash
docker exec -it -u orca aria-orca-runtime qodercli
# or with podman:
# podman exec -it -u orca aria-orca-runtime qodercli
```

Complete the sign-in flow. Unauthenticated Qoder runs fail fast with an actionable
`qodercli` auth error instead of waiting for a timeout.

### 5. Configure LLM provider

Use the Dashboard Settings page or the API:
```bash
curl -X POST http://localhost:8080/api/v1/llm-providers \
  -H "Content-Type: application/json" \
  -d '{
    "name": "openai",
    "type": "OPENAI",
    "apiKey": "sk-...",
    "baseUrl": "https://api.openai.com/v1",
    "defaultModel": "gpt-4o"
  }'
```

### 6. Create an agent

Agents carry the Orca agent core (`opencode` or `qoder`) plus their worktree policy.
**OpenCode** is the default and recommended core; **Qoder** is the second supported core.

At the API level:
```bash
curl -X PUT http://localhost:8080/api/v1/agents/{id} \
  -H "Content-Type: application/json" \
  -d '{"orcaAgentId": "qoder", "orcaModelId": "qoder-model", "worktreeMode": "EPHEMERAL"}'
```

#### Worktree modes (`worktreeMode`)

| Mode | Behaviour |
|------|-----------|
| `EPHEMERAL` | Default. Each run gets a fresh disposable worktree/workspace. |
| `PERSISTENT` | Reuses the persistent workspace folder (`aria-main` by default) across runs. |
| `EXISTING` | Reuses an existing worktree selected by `worktreeSelector`. |

#### Workflow YAML Orca overrides

A workflow `AGENT` node can override the agent's Orca routing with these keys:

```yaml
nodes:
  - id: implement
    kind: AGENT
    agent: worker
    orca_agent: opencode   # opencode | qoder
    model: oc-model-1      # Orca model id
    effort: high           # optional effort level (requires model)
    worktree: wt-1         # selector (path:, id:, name:, branch:, issue:, active, current)
```

#### Orca Desktop / Mobile pairing

1. Set the bind address for the Orca daemon and optionally a default pairing address in `.env`:
   - `ORCAD_BIND_HOST` — host interface the Orca daemon publishes on (default `127.0.0.1`).
   - `ORCA_PAIRING_ADDRESS` — default `host` or `host:port` offered by `POST /pair`.
2. In the Dashboard open **Configure -> Runtime**, choose **Desktop** or **Mobile**, and pair.
   The runtime exposes `/pair`, `/capabilities` and `/monitor` for discovery and pairing.

> **Approvals**: Task-level runs require human approval by default: the run starts in
> approval-pending state and executes after approval from the Overview decision queue. To disable
> per-agent, set agent config `"taskApprovalRequired": false`.

## Starting the stack

```powershell
# Windows x86_64
.\scripts\start.ps1          # local-dev + orca-runtime on podman (default)
.\scripts\stop.ps1           # stop host services + `compose stop orca-runtime`
```

```bash
# macOS / Linux (local-dev)
./scripts/start-backend.sh
./scripts/start-frontend.sh

# Full containerized stack (any OS)
docker compose up -d --build   # or: podman compose up -d --build
docker compose down            # preserves named volumes; add -v only to delete them
```

`start.ps1` checks the environment, starts the podman machine when needed, creates or tops up
`.env`, starts `orca-runtime` via compose, verifies health, then prints the running mode.
`start.ps1` has no compose mode; use the compose commands above for the full containerized stack.

## Container Runtime Selection

Startup scripts support **podman** and **Docker**.

- `scripts/start.ps1` (Windows) **prefers podman**: whenever the podman CLI is present it pins
  `CONTAINER_RUNTIME=podman` and only falls back to docker, with a warning, when podman is absent.
- The Linux/macOS `.sh` scripts auto-detect only when `CONTAINER_RUNTIME` is unset: docker
  (running) → podman (running).
- Set `CONTAINER_RUNTIME=docker|podman` in `.env` to force one runtime (strict: hard error when
  unavailable). An explicit value always wins over the two behaviours above.

### podman machine (Windows)

1. `podman machine init` then `podman machine start` (Podman Desktop users: start from the app).
2. Verify:
   `podman machine ssh "ls -l /run/user/1000/podman/podman.sock"`
   If missing: `podman machine ssh "systemctl --user enable --now podman.socket"`.
3. Start as usual (`docker compose` commands become `podman compose ...`):
   `podman compose up -d --build`

## Development Setup

For local development; a container runtime is needed to run `orca-runtime`.

### Prerequisites

| Tool | Version | Check |
|------|---------|-------|
| Java | 21 | `java -version` |
| Maven | 3.9+ | `mvn --version` |
| Node.js | 20+ | `node --version` |
| pnpm | 9+ | `pnpm --version` |
| Docker / Podman | 24+ / 4.9+ | runs `orca-runtime` |

### Quick start with scripts

```bash
# Windows (one-click)
.\scripts\start.ps1

# Or start individual services:
# Windows
.\scripts\start-backend.ps1
.\scripts\start-frontend.ps1

# macOS / Linux
./scripts/start-backend.sh     # backend + orca-runtime health/start
./scripts/start-frontend.sh    # Vite dev server
```

`start-backend` ensures `orca-runtime` is reachable at `ARIA_ORCA_ENDPOINT`
(default `http://127.0.0.1:19478`): if `/health` fails and a container runtime is available it
runs `compose up -d orca-runtime` and waits up to 45 seconds; with no container runtime it warns
and starts in degraded mode. Use `--skip-runtime` / `-SkipRuntime` to skip that step
(`--skip-sandbox` / `-SkipSandbox` remain as backwards-compatible aliases).

### Local CI before pushing

Run the hosted CI gates locally before a push. The local run is faster than a hosted
run and catches flakes before they spend a cloud job:

```bash
bash scripts/local-ci.sh affected   # the gates implied by the diff against origin/main
bash scripts/local-ci.sh frontend   # frozen install + unit tests --coverage + build
bash scripts/local-ci.sh java-unit  # reactor install + surefire tier on h2
bash scripts/local-ci.sh integration
bash scripts/local-ci.sh e2e        # needs a running stack; BASE_URL defaults to :5173
bash scripts/local-ci.sh all --with-e2e
```

`affected` mirrors the path filters in `.github/workflows/ci.yml`. It reports E2E as
`NOT RUN` unless the stack is already started; exit code `2` means a prerequisite is
missing, not that the gate passed. The argument contract has its own smoke test:
`bash scripts/local-ci.test.sh`.

### Backend

```bash
cd agent-control-tower
mvn clean install -DskipTests
mvn spring-boot:run -pl act-app -Dspring-boot.run.profiles=h2

# Point the backend at an orca-runtime on another host/port:
# ARIA_ORCA_ENDPOINT=http://127.0.0.1:19478
```

Backend starts at `http://localhost:8080`

### Frontend

```bash
cd agent-control-tower/act-dashboard
pnpm install
pnpm dev
```

Dashboard starts at `http://localhost:5173`.

### orca-runtime

The execution plane is the `orca-runtime` service in `docker-compose.yml`:

```bash
docker compose up -d --build orca-runtime
# or:
podman compose up -d --build orca-runtime
```

It listens on `http://127.0.0.1:19478` (`GET /health`). The image is multi-arch
(`linux/amd64` and `linux/arm64`) and installs `orca-ide`/`orcad`, OpenCode, Qoder CLI and
Playwright. Build it directly with:

```bash
docker build -t aria-orca-runtime ./orca-runtime
```

## Module Structure

| Module | Description |
|--------|-------------|
| `act-common` | Shared models, DTOs, repositories |
| `act-agent` | Agent lifecycle management |
| `act-execution` | LLM client, Orca execution adapter/client/session, approvals, workflows |
| `act-knowledge` | Knowledge base management |
| `act-memory` | Governed long-term memory (entities, relations, facts, assertions, recall) |
| `act-aria` | Aria AI assistant service |
| `act-dashboard-api` | Dashboard REST API controllers |
| `act-app` | Spring Boot application entry point |
| `act-test-support` | Shared test utilities |
| `act-dashboard` | React frontend dashboard |
| `orca-runtime` | Multi-arch execution plane container (orca-ide/orcad, OpenCode, Qoder CLI, Playwright) |

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_API_KEY` | — | Your LLM provider API key |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | LLM API base URL |
| `LLM_MODEL` | `gpt-4o` | Default LLM model |
| `ARIA_ORCA_ENDPOINT` | `http://127.0.0.1:19478` (local) / `http://orca-runtime:19478` (compose) | Orca runtime control API endpoint |
| `ARIA_ORCA_MCP_URL` | `http://aria-backend:8080/mcp` (compose) | MCP URL the runtime uses to reach the backend |
| `ARIA_ORCA_API_URL` | derived from MCP URL | Backend base URL handed to the runtime for uploads/events |
| `ORCA_BRIDGE_TOKEN` | — (empty = no auth) | Bearer token protecting `/api/*`, `/capabilities`, `/pair`, `/monitor` on the runtime |
| `ORCA_RUNTIME_PORT` | `19478` | Host port published for the runtime control API |
| `ORCAD_PORT` | `19477` | Port the Orca daemon (`orcad`) listens on |
| `ORCAD_BIND_HOST` | `127.0.0.1` | Host interface the Orca daemon port is published on (use `0.0.0.0` for LAN/device pairing) |
| `ORCA_PAIRING_ADDRESS` | — | Default `host` or `host:port` used by `POST /pair` when the request omits one |
| `DEEPSEEK_API_KEY` | — | Optional alias/credential for DeepSeek-backed runs |
| `ARIA_OPERATOR_BEARER_TOKEN` | — | Operator credential for CI and remote/non-loopback deployments: a request that presents it as a Bearer credential is the operator. Local/loopback deployments need no token — the dashboard is authorized automatically |
| `ARIA_OPERATOR_TRUSTED_PROXIES` | — | Comma-separated exact peer addresses whose `X-Forwarded-For` is honored (rightmost entry wins). Exact match only: no CIDR, no hostnames. Only relevant to proxied containerized deployments — see the note below |
| `DB_HOST` | `mariadb` | Database host (Docker) |
| `DB_PORT` | `3306` | Database port |
| `DB_NAME` | `aria_conductor` | Database name |
| `CONTAINER_RUNTIME` | auto-detect | Container runtime: `docker` or `podman`. Unset: `scripts/start.ps1` prefers podman, the Linux/macOS `.sh` scripts auto-detect docker first; an explicit value always wins |

#### Operator authority and the Qoder credential

- **Local/loopback deployments** (the default `scripts/start-backend.ps1` / dev flow): no operator
  token needed. An anonymous request from `127.0.0.1`/`::1` is the local operator, so the dashboard
  is authorized automatically.
- **CI and remote/non-loopback deployments**: set `ARIA_OPERATOR_BEARER_TOKEN`; a request that
  presents it as a Bearer credential is the operator.
- **Proxied containerized deployments** (`docker compose`): the frontend nginx proxies `/api` to the
  backend, so the backend's direct peer is the frontend container, not the browser. Docker assigns
  that container a dynamic IP, and `ARIA_OPERATOR_TRUSTED_PROXIES` matches exact peer addresses only
  (no CIDR, no service names), so the compose stack does not grant loopback-style authority to
  forwarded browser sessions out of the box. Practical paths: run the operator's browser against a
  non-containerized backend (loopback auto-authority applies), pin a static IP for the frontend and
  list that exact IP in `ARIA_OPERATOR_TRUSTED_PROXIES` (the forwarded client address then depends
  on the container runtime's NAT and is typically not loopback — verify against your setup), or use
  `ARIA_OPERATOR_BEARER_TOKEN` for non-dashboard clients.
- **Qoder credential**: authenticate `qodercli` once inside `aria-orca-runtime` with
  `docker exec -it -u orca aria-orca-runtime qodercli`. The session is stored in the
  `/home/orca/.qoder` path backed by the `orca_qoder` volume, so it survives container restarts
  and `scripts/stop.ps1`.

### Spring Profiles

| Profile | Description |
|---------|-------------|
| `h2` | Local development with H2 file database (default for dev) |
| `mariadb` | Production deployment with MariaDB (default for the containerized profile) |

### MCP endpoint (aria.mcp.*)

The backend embeds an MCP (Model Context Protocol) server at `http://<host>:8080/mcp`
for AI agents (module `act-mcp`; there is no separate MCP process to run):

- **Orca runtime sessions**: the runtime receives `ARIA_ORCA_MCP_URL` (compose defaults it to
  `http://aria-backend:8080/mcp`) and attaches it to OpenCode sessions.
- **External agents**: point any MCP client at `http://<host>:8080/mcp`.
- **Auth**: `ARIA_MCP_AUTH_MODE=none` (default — no external credential is required and no static token is configured; a run-owned core still receives a run-scoped worker token from the platform-MCP wiring, so it is refused by the ten operator-only tools as a worker; every tool call is audit-logged), `token` (a legacy static bearer authenticates external clients; set `ARIA_MCP_TOKEN`; a run-owned core is not wired in this mode), or `actor` (every request must carry a verifiable credential — the operator bearer credential `aria.operator.bearer-token` or a run-scoped worker token).
- **Operator-only tools**: the ten `OPERATOR_ONLY` tools (approval decisions, memory-proposal decisions, housekeeping execute, provider credential changes, agent deletion, …) are reachable only with an operator credential — `actor` mode, or `none` mode with that credential presented. In `token` mode the filter accepts only its static token (an operator bearer is answered 401) and that token identifies no actor, so those ten refuse every caller there.
- **Debug**: `ARIA_MCP_DEBUG=true` logs a tool error's cause with its full stack in the server log (server-side only — a tool error response is always exactly the `ok`/`errorType`/`message` envelope; default true on the h2 dev profile).
- **Disable**: `ARIA_MCP_ENABLED=false` (the `test` profile disables it by default).

> Exposure note: with the default `none` auth mode, any client that can reach the port can call the worker and read-only tools — the same trust level as the open REST API — and the ten operator-only tools refuse it when it presents no credential. `actor` mode is the mode in which every tool class is reachable with the right credential; prefer it for shared networks.

## API Documentation

When the backend is running, access the Swagger UI:
- `http://localhost:8080/swagger-ui.html`

## Security

Aria Conductor is an early-stage project with known security trade-offs for easy local
evaluation. **Do not expose a default deployment to untrusted networks.** In particular,
the API currently has **no built-in authentication**, and Docker services bind to
`127.0.0.1` only. See [SECURITY.md](SECURITY.md) for the full list and how to report
vulnerabilities.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

This project is licensed under the MIT License — see the [LICENSE](LICENSE) file for details.
