# Aria Conductor

An open-source AI Agent orchestration and governance platform.

Aria Conductor provides a complete control tower for managing fleets of AI agents with built-in governance workflows, approval gates, and observability.

## Features

- **Multi-Agent Orchestration** — Create, configure, and manage multiple AI agents with different roles (Business Analyst, Developer, QA)
- **Governance Workflows** — Built-in approval gates, review cycles, and compliance checkpoints
- **Aria Assistant** — AI-powered operator assistant for managing your agent fleet
- **LLM Provider Agnostic** — Works with OpenAI, DeepSeek, or any OpenAI-compatible API
- **Exchangeable Agent Core** — **OpenCode** is the default and recommended agent core; **Qoder** is the second supported core. Every agent also selects an execution mode: **Host** (no container runtime needed) or **Sandbox** (isolated container via OpenSandbox)
- **OpenCode Sandbox** — Agent code execution in an isolated container per agent via OpenSandbox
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
- **Host file access follows `aria.host.files`.** The default **GATED** posture keeps a HOST
  core's workspace tools read-only at the core but surfaces each edit/write/patch/shell as an
  operator approval. `READ_ONLY` auto-denies those asks; `FULL` auto-approves and lets the core
  edit/write/bash as the backend user (full filesystem, opt-in). SANDBOX runs are unchanged.
  The qoder core in HOST still applies the CLI's own tool defaults.
- **Local files are path-scoped.** A HOST agent sees the workspace path typed on the agent; the
  containerized stack mounts only `/project` read-only.
- **Memory is operator-fed.** Recall is injected into every prompt, but memory accumulates through
  operator/MCP writes and proposals — there is no automatic post-run extraction.

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Backend | Java 21, Spring Boot 3.3, Spring Data JPA |
| Frontend | React 19, Vite, TypeScript |
| Agent Runtime | OpenCode (default core) / Qoder, placed in Host or Sandbox mode |
| OpenSandbox | One sandbox container per agent (Sandbox mode), via a Docker-compatible socket |
| Database | H2 (dev) / MariaDB (production) |
| MCP Server | Java, embedded (Spring AI MCP at `/mcp`) |
| Containerization | Docker / Podman, Docker Compose / Podman Compose |

## Quick Start

### Prerequisites

- Podman (default) or Docker, plus a compose provider (`podman compose` / `docker compose`)
- An LLM API key (OpenAI, DeepSeek, etc.)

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

### 2. Start all services (Windows)

```powershell
.\scripts\start.ps1
```

This is the single Windows entrypoint. It defaults to the **local-dev topology on podman**:
backend and frontend on the host, OpenSandbox in a container. It checks the environment,
creates or tops up `.env`, prepares the sandbox image and the OpenSandbox server, verifies
health, then prints the running mode. Wait until it reports every service healthy.

On Linux/macOS the equivalent is to start the services individually
(`./scripts/start-backend.sh` and `./scripts/start-frontend.sh`); see *Development Setup*.

The raw container stack is still available for a database-backed deployment:

```bash
docker compose up -d        # or: podman compose up -d
```

It starts MariaDB, the backend, the frontend and the OpenSandbox server. `scripts/start.ps1`
has no compose mode any more: the containerized full-stack mode existed only to run the
removed LangChain runtime, and the opencode **Sandbox** mode needs the backend on the host
(see the topology note under *Starting the stack*). Wait ~60 seconds for all services to be healthy.

> **Aria 3.0 execution plane:** Aria 3.0 runs its execution plane — **opencode + orcad + Playwright** —
> in a separate `aria-orca-runtime` container. It is isolated from the control plane
> (`aria-backend`, `aria-frontend`, `aria-mariadb`): it shares no volume or disk with the backend,
> has no route to the internal MariaDB network, and reaches the backend only over `aria-network`.

### 3. Open the Dashboard

The Dashboard port depends on the topology you started:

- **local-dev** (`.\scripts\start.ps1`, the default): [http://localhost:5173](http://localhost:5173) — Vite serves the Dashboard on the host.
- **raw container stack** (`docker compose up -d`): [http://localhost:3000](http://localhost:3000) — the Dashboard is published on `FRONTEND_PORT` (default 3000).

### 4. Configure LLM provider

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

### 5. Create an agent

Agents default to the **opencode** core in **SANDBOX** mode — that is the recommended path.
Every agent carries the supported core (`opencode`, `qoder`) and the execution mode (`HOST`,
`SANDBOX`) plus its workspace selection:

- **HOST** runs the core directly on the backend host and needs **no Docker or Podman at all**.
  Start the backend with `scripts/start-backend.ps1 -SkipSandbox` (Windows) or
  `scripts/start-backend.sh --skip-sandbox` (Linux/macOS): the provider defaults to the
  Host-capable core `qoder`.
- **SANDBOX** runs the core in an isolated OpenSandbox container; the backend then needs a
  container runtime for the OpenSandbox server. This is what `scripts/start.ps1` starts.

A core or mode that is not supported is refused explicitly — there is no fallback and no
removed provider to select.

## Agent Cores

**opencode** is the default and recommended core; **qoder** is the second supported core.
No other core exists — the removed LangChain runtime is neither selectable nor resolvable.

| Core | Description | Modes |
|------|-------------|-------|
| **opencode** (default, recommended) | OpenCode CLI, run on the host or in a sandbox container via OpenSandbox | `HOST`, `SANDBOX` |
| **qoder** | Qoder CLI driven over the ACP bridge, run on the host or in a sandbox container | `HOST`, `SANDBOX` |

> **Approvals**: Task-level runs require human approval by default: the run starts in
> approval-pending state and executes after approval from the Overview decision queue. To disable
> per-agent, set agent config `"taskApprovalRequired": false`.

To select a core for an agent, use the Crew page or the API. opencode is the default:
```bash
curl -X PUT http://localhost:8080/api/v1/agents/{id} \
  -H "Content-Type: application/json" \
  -d '{"adkProvider": "qoder", "executionMode": "HOST"}'
```

## Starting the stack

```powershell
.\scripts\start.ps1          # local-dev + opencode + podman (default)
.\scripts\stop.ps1           # stop what start.ps1 started (local-dev)
```

`start.ps1` checks the environment, starts the podman machine when needed, creates or tops up
`.env`, prepares the sandbox image and the OpenSandbox server, verifies health, then prints the
running mode. The opencode provider requires the **local-dev topology** — backend and frontend on
the host, OpenSandbox in a container. That is what this script starts.

`stop.ps1` stops the backend and frontend processes and the OpenSandbox server container that
`start.ps1` started (`-All` also stops leftover sandbox containers and the podman machine).
A raw `docker compose up -d` stack is not torn down by `stop.ps1`; stop it with
`docker compose down` (use `podman compose down` if you started it with podman).

There is no compose mode in `start.ps1` any more: the containerized full-stack topology
existed to host the removed LangChain runtime. SANDBOX-placed runs still need the backend on
the host, where it can reach the OpenSandbox endpoints (see the topology note in
`opensandbox-config.toml`); HOST-placed runs need no container runtime at all.

## Container Runtime Selection

Startup scripts and the OpenSandbox server support **podman** (the default for local dev) and **Docker**.

- `scripts/start.ps1` (Windows) **prefers podman**: whenever the podman CLI is present it pins
  `CONTAINER_RUNTIME=podman` and only falls back to docker, with a warning, when podman is absent.
- The Linux/macOS `.sh` scripts auto-detect only when `CONTAINER_RUNTIME` is unset: docker
  (running) → podman (running).
- Set `CONTAINER_RUNTIME=docker|podman` in `.env` to force one runtime (strict: hard error when
  unavailable). An explicit value always wins over the two behaviours above.
- The OpenSandbox server mounts the container socket from `SANDBOX_SOCKET` (default `/var/run/docker.sock`).

### podman machine (Windows)

1. `podman machine init` then `podman machine start` (Podman Desktop users: start from the app).
2. Rootless (recommended): the user socket service is enabled by default inside the VM. Verify:
   `podman machine ssh "ls -l /run/user/1000/podman/podman.sock"`
   If missing: `podman machine ssh "systemctl --user enable --now podman.socket"`
3. Rootful: `podman machine set --rootful`, then `podman machine ssh "sudo systemctl enable --now podman.socket"`.
4. In `.env` set:
   ```
   CONTAINER_RUNTIME=podman
   SANDBOX_SOCKET=/run/user/1000/podman/podman.sock   # rootless (or /run/podman/podman.sock for rootful)
   ```
5. Build the sandbox image into podman's store:
   `podman build -t aria-conductor/opencode-sandbox:1.1 agent-control-tower/opencode-sandbox`
6. Start as usual (`docker compose` commands become `podman compose ...`):
   `podman compose up -d`

> Note: OpenSandbox has no native podman runtime; podman is served through its Docker-compatible socket. OpenSandbox support under podman is validated by the project's E2E suite (see `e2e/container-runtime-e2e.ps1`).

## Development Setup

For local development; a container runtime is needed only for SANDBOX-placed runs.

### Prerequisites

| Tool | Version | Check |
|------|---------|-------|
| Java | 21 | `java -version` |
| Maven | 3.9+ | `mvn --version` |
| Node.js | 20+ | `node --version` |
| pnpm | 9+ | `pnpm --version` |
| Docker / Podman (optional) | 24+ / 4.9+ | only for SANDBOX mode; HOST mode needs none |

### Quick start with scripts

```bash
# Windows one-click (see "Starting the stack" above)
.\scripts\start.ps1

# Or start individual services:
./scripts/start-backend.sh     # Starts backend (OpenSandbox only for SANDBOX mode)
./scripts/start-frontend.sh    # Vite dev server
```

The `start-backend` script defaults to the **opencode** core (the recommended path), and with
opencode it also starts the OpenSandbox server (requires a container runtime) and passes the
provider to the backend. Use `--skip-sandbox` or `-SkipSandbox` to skip OpenSandbox startup:
that selects the Host-capable core **qoder** and needs no container runtime at all. An explicit
provider always wins: `--provider=qoder` (Linux/macOS) or `-AdkProvider qoder` (Windows), or
`ADK_PROVIDER=qoder` in the environment — `ADK_PROVIDER` belongs to `scripts/start-backend.{sh,ps1}`
only.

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

# Default (opencode core; SANDBOX placement needs the OpenSandbox server and a container runtime):
mvn spring-boot:run -pl act-app -Dspring-boot.run.profiles=h2

# Host placement without any container runtime: the provider is a startup default, not a
# per-run setting (`--adk.default-provider` is the property name, ADK_DEFAULT_PROVIDER the env var):
mvn spring-boot:run -pl act-app -Dspring-boot.run.profiles=h2 -Dspring-boot.run.arguments=--adk.default-provider=qoder

# Set OpenSandbox URL for local dev:
# OPENCODE_SANDBOX_SERVER_URL=http://127.0.0.1:8090
```

Backend starts at `http://localhost:8080`

### Frontend

```bash
cd agent-control-tower/act-dashboard
pnpm install
pnpm dev
```

Dashboard starts at `http://localhost:5173` — the Vite dev-server port of the **local-dev**
topology (backend and frontend on the host). The raw container stack publishes the Dashboard
on `FRONTEND_PORT` instead, which defaults to `3000`.

### OpenSandbox Server (SANDBOX mode)

Required for SANDBOX-placed runs (the opencode core in `SANDBOX` mode; HOST mode needs none).
Start it with the compose provider of your container runtime — `podman compose` for the local-dev default, `docker compose` is equivalent:

```bash
docker compose up -d opensandbox-server
# or with podman:
# podman compose up -d opensandbox-server
```

OpenSandbox server starts at `http://127.0.0.1:8090`. The opencode sandbox image must be built first:

```bash
docker build -t aria-conductor/opencode-sandbox:1.1 agent-control-tower/opencode-sandbox
# or: podman build -t aria-conductor/opencode-sandbox:1.1 agent-control-tower/opencode-sandbox
```

## Module Structure

| Module | Description |
|--------|-------------|
| `act-common` | Shared models, DTOs, repositories |
| `act-agent` | Agent lifecycle management |
| `act-execution` | LLM client, run-owned core runtime (coordinator, launcher, adapters, Host/Sandbox backends), approvals |
| `act-knowledge` | Knowledge base management |
| `act-aria` | Aria AI assistant service |
| `act-dashboard-api` | Dashboard REST API controllers |
| `act-app` | Spring Boot application entry point |
| `act-test-support` | Shared test utilities |
| `act-dashboard` | React frontend dashboard |
| `opencode-sandbox` | Container image for the OpenCode sandbox (podman or docker) |

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_API_KEY` | — | Your LLM provider API key |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | LLM API base URL |
| `LLM_MODEL` | `gpt-4o` | Default LLM model |
| `OPENCODE_SANDBOX_SERVER_URL` | `http://127.0.0.1:8090` | OpenSandbox server URL |
| `OPENSANDBOX_API_KEY` | — | OpenSandbox API key (empty = insecure mode) |
| `DEEPSEEK_API_KEY` | — | Injected into sandbox for opencode agents |
| `ARIA_OPERATOR_BEARER_TOKEN` | — | Operator credential for CI and remote/non-loopback deployments: a request that presents it as a Bearer credential is the operator. Local/loopback deployments need no token — the dashboard is authorized automatically |
| `ARIA_OPERATOR_TRUSTED_PROXIES` | — | Comma-separated exact peer addresses whose `X-Forwarded-For` is honored (rightmost entry wins). Exact match only: no CIDR, no hostnames. Only relevant to proxied containerized deployments — see the note below |
| `ARIA_CORES_QODER_EXECUTABLE` | `qoder` (on `PATH`) | Absolute path of the pinned Qoder CLI; Host-mode runs need it |
| `ARIA_CORES_QODER_MODEL` | `efficient` | Reviewed model pin of a Qoder run |
| `DB_HOST` | `mariadb` | Database host (Docker) |
| `DB_PORT` | `3306` | Database port |
| `DB_NAME` | `aria_conductor` | Database name |
| `CONTAINER_RUNTIME` | auto-detect | Container runtime: `docker` or `podman`. Unset: `scripts/start.ps1` prefers podman, the Linux/macOS `.sh` scripts auto-detect docker first; an explicit value always wins |
| `SANDBOX_SOCKET` | `/var/run/docker.sock` | Host container-engine socket mounted into the OpenSandbox server |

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
- **Qoder credential**: stored plainly in the `core_credentials` table — no operator-managed
  encryption key — and always masked on read (`****` + last 4) on the dashboard's `/providers` page
  and via `GET /api/v1/cores/qoder/credential`. Runs receive it as `QODER_PERSONAL_ACCESS_TOKEN`.

### Spring Profiles

| Profile | Description |
|---------|-------------|
| `h2` | Local development with H2 file database (default for dev) |
| `mariadb` | Production deployment with MariaDB (default for the containerized profile) |

### MCP endpoint (aria.mcp.*)

The backend embeds an MCP (Model Context Protocol) server at `http://<host>:8080/mcp`
for AI agents (module `act-mcp`; there is no separate MCP process to run):

- **Sandboxed agents**: in `none` and `actor` modes, Aria's opencode sandbox connects automatically (workers do not); `token` mode wires no platform MCP for a run-owned core, because the static platform token is never handed to a run. Requires a sandbox-reachable host address: set `ARIA_MCP_SANDBOX_HOST_ADDRESS`. The backend refuses to guess one, so a blank value leaves the run without the platform MCP.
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

<!-- aria31-post-merge-probe -->
