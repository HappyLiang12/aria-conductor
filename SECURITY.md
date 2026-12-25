# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities **privately** via GitHub Security Advisories
(the repository's **Security** tab → **Report a vulnerability**) rather than opening a
public issue. We aim to acknowledge reports within a few business days.

## Known Limitations (read before deploying)

Aria Conductor is an early-stage (v0.1.x) project. The current release makes several
**security trade-offs for ease of local evaluation**. Do **not** expose a default
deployment to untrusted networks or the public internet.

- **Phase 1 local-operator posture (no built-in human authentication).** Every REST endpoint
  (`/api/v1/**`) and every MCP tool executes directly as the local operator. MCP tool execution
  is governed by the unified approval policy (`aria.approvals.default-mode`, default `AUTO`),
  and every tool call is audit-logged. Place the service behind your own gateway/reverse proxy
  with authentication, or keep it on a trusted local network.
- **Agents run with the permissions of their core.** Shell, file and network access
  is owned by the selected core (opencode or qoder) in its `HOST` or `SANDBOX` mode;
  native permission asks are surfaced through the approval gate. Run untrusted agents
  in `SANDBOX` mode and keep the approval gate enabled.
- **LLM provider API keys are stored unencrypted at rest** in the database. Protect
  your database accordingly; encryption at rest is on the roadmap.
- **Change all default credentials.** `.env.example` ships placeholder DB passwords
  (`change-me*`). Set strong values in `.env` before any non-local use.
- **CORS** defaults to the loopback dev origins (`http://localhost:*` and
  `http://127.0.0.1:*`) and does not allow credentials. Configure it for your deployment.
- **H2 console and dev SQL endpoints** are restricted to the `h2` dev profile and are
  not loaded in the production (`mariadb`) profile.
- **Docker bind interface.** `ARIA_BIND_HOST` (default `127.0.0.1` in `docker-compose.yml`)
  controls the host interface the frontend port is published on; by default it binds loopback
  only.
- **Orca runtime control API is fail-closed.** `orca-runtime` (`aria-orca-runtime`) requires a
  non-empty `ORCA_BRIDGE_TOKEN` bearer token protecting its control API endpoints unless
  `ORCA_ALLOW_INSECURE_LOCAL=true` (compose defaults `ORCA_ALLOW_INSECURE_LOCAL` to `false`).
- **Pack credential encryption is fail-closed in production.** `PACK_CREDENTIAL_KEY` is the
  AES-256 key used to encrypt pack credentials at rest; it is required (non-blank) in the
  production (`mariadb` profile).
- **Execution plane isolation.** `aria-orca-runtime` runs as an isolated execution plane: it
  shares no volumes or disk with the backend and has no route to the `aria-internal` network or
  MariaDB.

See the issues labelled `security` for hardening work in progress.
