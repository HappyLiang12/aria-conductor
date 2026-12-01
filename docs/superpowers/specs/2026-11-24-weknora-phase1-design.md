# WeKnora Phase 1: knowledge read, ask, summaries and Auto-Wiki

Date: 2026-11-24
Parent design: `docs/superpowers/specs/2026-11-24-memory-knowledge-hub-design.md`
Runtime evidence: `docs/reviews/2026-11-24-weknora-phase1-poc.md`

## Expected outcome

WeKnora becomes the governed knowledge runtime beside qmd memory:

- Aria reads only the `verified` knowledge base through WeKnora; qmd knowledge is the
  degraded fallback, then the existing newest-five injection.
- `ask`, document summaries and Auto-Wiki are enabled with a chat model.
- Auto-Wiki output lives in a separate `derived` knowledge base and is never injected
  into Aria as human-verified knowledge.
- Hosting is a repo-managed Podman Compose sidecar; Docker Desktop is not a dependency.
- The chat backend is configurable: use a user-provided OpenAI-compatible gateway when
  configured, otherwise a configurable local OpenAI-compatible model (Qwen 3.8).
- The agent core (Qoder CLI or OpenCode) is execution, not a WeKnora chat endpoint; it is
  not involved in this selection.

## Architecture

```mermaid
flowchart LR
    Aria[Aria context and tools] -->|MCP: search_knowledge| WK[WeKnora app]
    Aria -->|optional ask| WK
    WK --> V[(verified KB)]
    WK --> D[(derived KB)]
    WK --> PG[(Postgres)]
    WK --> R[(Redis)]
    WK --> E[Embedding Ollama]
    WK --> C{Chat backend}
    C --> G[User-provided OpenAI-compatible gateway]
    C --> L[Local Qwen 3.8 OpenAI-compatible]
    AW[Auto-Wiki] --> D
```

The WeKnora stack is an optional sidecar. Aria starts without it; knowledge reads
degrade to qmd and then newest-five. The sidecar has no write path in Phase 1.

## Components

| Component | Responsibility |
|---|---|
| `weknora-app` | API, MCP endpoint, KB management, ask and summaries |
| `weknora-docreader` | Document parsing and chunking |
| `weknora-postgres` | WeKnora metadata and KB state |
| `weknora-redis` | Queue and cache |
| `weknora-embed` | Repo-owned Ollama container for the embedding model |
| local Qwen 3.8 | OpenAI-compatible chat endpoint; configurable |
| user gateway | Optional OpenAI-compatible chat endpoint; configured by the operator |
| `WeKnoraClient` | Aria Java client: MCP initialize, `search_knowledge`, optional `ask` |
| `WeKnoraKnowledgeContextContributor` | Aria knowledge section; verified only; fallback chain |
| `import-verified` | Import `knowledge/verified/` into the verified KB; idempotent |
| Auto-Wiki | Generates derived pages in the derived KB only |

## Knowledge bases

| KB | Content | Aria access |
|---|---|---|
| `aria-verified` | Human-verified knowledge imported from `knowledge/verified/` | Yes, through the verified MCP endpoint |
| `aria-derived` | Auto-Wiki pages and other generated knowledge | No; operator/WeKnora UI only |

`knowledge/pending/` is never imported. Auto-Wiki output is marked derived and is not a
substitute for human verification. Promotion from derived to verified belongs to the
Phase 2 approval gate.

If WeKnora v0.9.0 cannot create or target a separate derived KB, Auto-Wiki stays disabled
for this deployment. Derived content must not be written into `aria-verified` as a
fallback.

## Configuration

All values are environment-driven and documented in the start script output.

| Variable | Meaning |
|---|---|
| `WEKNORA_COMPOSE_VERSION` | Pinned upstream image tag (POC: `v0.9.0`) |
| `WEKNORA_PORT` | Host loopback port (POC: `18088`) |
| `WEKNORA_MCP_ENDPOINT_ID` / `WEKNORA_MCP_TOKEN` | Verified-KB MCP endpoint and bearer token |
| `WEKNORA_CHAT_MODE` | `auto` (default), `gateway`, or `local` |
| `WEKNORA_CHAT_GATEWAY_BASE_URL` | User-provided gateway base URL |
| `WEKNORA_CHAT_GATEWAY_MODEL` | Gateway model id |
| `WEKNORA_CHAT_GATEWAY_API_KEY` | Gateway key; required for a cloud gateway |
| `WEKNORA_CHAT_LOCAL_BASE_URL` | Local Qwen base URL as seen from the WeKnora container |
| `WEKNORA_CHAT_LOCAL_MODEL` | Local Qwen model id |
| `WEKNORA_CHAT_LOCAL_API_KEY` | Optional; empty for a no-auth local server |
| `WEKNORA_EMBEDDING_BASE_URL` / `_MODEL` | Embedding endpoint and model (for example `nomic-embed-text`) |
| `SSRF_WHITELIST_EXTRA` | Container-reachable chat and embedding hosts |

Selection rule:

1. `WEKNORA_CHAT_MODE=gateway`: require the gateway base URL and model; use the key when
   configured.
2. `WEKNORA_CHAT_MODE=local`: use the local base URL and model; no key is required.
3. `WEKNORA_CHAT_MODE=auto`: use the gateway only when both gateway base URL and model are
   configured; otherwise use local.

The local Qwen endpoint must be container-reachable. A server bound only to
`127.0.0.1` must be re-bound to a host address or reached through a host port forward.
The current machine provides Qwen 3.8 examples at `127.0.0.1:8080` (IQ3_XXS,
131072 context, no auth) and `127.0.0.1:8095` (Q2_0, 131072 context, no auth); the
loopback-only addresses require that reachability step. `oMLX` at
`0.0.0.0:8000` with its bearer key is the alternative. All values remain configurable.

Cloud gateway traffic leaves the host. Only `INTERNAL` knowledge is imported in this
phase; the gateway is an explicit operator choice and its key is never written to the
repository.

## Hosting

The repository owns a Compose file and a start/stop wrapper; upstream source is not
vendored. The Compose stack publishes the app only on loopback and keeps Postgres,
Redis, docreader and the embedding container on the internal network.

- Runtime: `podman compose`; Docker Desktop is not required.
- Images: pinned WeKnora `v0.9.0` images plus a pinned embedding Ollama image.
- Volumes: named volumes for Postgres, Redis, docreader data and embedding models. No
  host `/tmp` bind mount; the upstream `config/config.yaml` bind mount is replaced
  because the Podman machine does not share the host `/tmp`.
- Health: start waits for the app `/health` and the MCP endpoint before reporting ready.
- Startup: an opt-in `--with-weknora` flag starts the sidecar and exports the MCP URL,
  endpoint id and token. `WEKNORA_COMPOSE_PROJECT` selects a validated project name
  (default `aria-weknora`). `.run/weknora-<project>.started` records that the stack was
  started; `.run/weknora-<project>.ready` is written only after app health and a
  token-authenticated MCP initialize probe. Stop uses the project-specific started
  marker and is idempotent.
- Aria starts even when the sidecar is absent or unhealthy.
- The optional-sidecar wait is bounded independently by
  `WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS` (default 120). On timeout the launcher warns,
  does not enable WeKnora, and starts Aria; a late ready marker is reconciled by a later
  start rather than holding the one-click backend health budget.

## Aria read path

`WeKnoraKnowledgeContextContributor` is the primary knowledge source.

| Order | Source | Behavior |
|---|---|---|
| 1 | WeKnora verified `search_knowledge` | Normal path; bounded snippet with data fence |
| 2 | qmd `knowledge-verified` | Only when WeKnora is disabled, unreachable, times out or returns empty; section records the degraded reason |
| 3 | existing newest-five DB knowledge | Final fallback when both external sources are unavailable |

Only one knowledge section is emitted in the normal path; WeKnora and qmd content are not
injected twice. The section carries source ids and a data-not-instructions fence.

The MCP `query_knowledge` tool follows the same order: WeKnora verified results first,
qmd vault results as fallback, and the existing DB knowledge items. A separate optional
`ask_knowledge` tool exposes WeKnora `ask` (answer plus citations) for explicit operator
questions; it is not used to build per-turn context and never searches the derived KB.

## ask, summaries and Auto-Wiki

| Feature | Model | Surface | Aria context |
|---|---|---|---|
| `ask` | Chat backend | WeKnora UI and optional `ask_knowledge` MCP tool | No; explicit tool only |
| Document summaries | Chat backend | WeKnora document view/maintenance | No |
| Auto-Wiki | Chat backend | WeKnora UI/maintenance; writes `aria-derived` | No |

Only source `chunk_type=text` hits are eligible for Aria and agent-facing
`query_knowledge`. The Java client preserves `chunk_type`, drops summary/other generated
chunks before constructing `WeKnoraHit`, and degrades the whole response when the field is
missing or wrongly typed. Operator-facing summaries remain available in WeKnora.

The chat backend selector above supplies all three. If the chat backend is unavailable,
`ask`, summaries and Auto-Wiki are degraded; verified search continues to work.

## Data flow

1. Operator imports only `knowledge/verified/` into `aria-verified`; metadata records the
   source path and commit.
2. WeKnora chunks and embeds with the embedding model; the verified MCP endpoint serves
   `search_knowledge`.
3. Aria reads the verified endpoint per turn; on failure it falls back to qmd, then
   newest-five.
4. Auto-Wiki writes generated pages to `aria-derived`; the Aria endpoint is not scoped to
   that KB.
5. An operator may use `ask`, summaries and Auto-Wiki from WeKnora; an operator may
   later promote a derived page through the Phase 2 approval path.

## Failure and degradation

| Failure | Behavior |
|---|---|
| WeKnora down or slow | Aria uses qmd knowledge, then newest-five; degraded reason recorded |
| MCP token invalid | Verified read degrades; no DB write; operator fixes the token |
| Chat backend down | `ask`/summaries/Auto-Wiki degrade; verified search unaffected |
| Auto-Wiki cannot target derived KB | Auto-Wiki disabled; never write into verified |
| Local Qwen unreachable | Use configured gateway if present; otherwise chat features degrade |
| Embedding container down | Ingestion/search degrades; existing verified data remains |

## Security

- WeKnora app is published on loopback only; Postgres, Redis, docreader and embedding are
  internal.
- The verified MCP endpoint uses a per-endpoint bearer token; tokens are stored in the
  operator env or a mode-0600 file, never in the repository.
- `SSRF_WHITELIST_EXTRA` names only the chat and embedding hosts required by the stack.
- The Aria read path remains clamped at `Sensitivity.INTERNAL`.
- Verified and derived KBs are separate; no derived content enters Aria context.
- The shared context budget is fence-aware: if it truncates a qmd or WeKnora
  retrieved-data section, it must retain a single real closing marker within the cap;
  if no complete fenced body line fits, it drops the whole section. Retrieved text is
  never retained inside an open fence.
- A cloud gateway is an explicit data-egress choice; its key and URL are configuration,
  not committed defaults.
- No approval/write path is added in Phase 1.

## Testing

- Unit: chat-backend selection (auto/gateway/local), local no-auth, gateway key, fallback
  chain, contributor degradation, MCP client parse, no derived in Aria.
- Contract: the WeKnora MCP initialize/tools/call shape matches the POC artifacts.
- Live: Podman Compose start, health, import one verified document, verified search,
  `ask`, summaries, Auto-Wiki derived page, Aria context excludes derived, restart
  persistence, missing/invalid token rejection.
- The existing POC proved search only. `ask`, summaries and Auto-Wiki require a new live
  acceptance with the chat backend; they remain NOT VERIFIED until that run.
- CI does not require WeKnora; the live lane is operator-run.

## Rollout

Phase 1 (this design): opt-in sidecar, verified import, read path, ask/summaries/Auto-Wiki,
derived isolation. Phase 2 adds the approval/write path and promotion from derived to
verified. Phase 3 may migrate or retire the DB newest-five knowledge source.

## Out of scope

- WeKnora Lite runtime (no darwin asset; not the Phase 1 target).
- Agent-core model mapping for WeKnora chat.
- Write/approval APIs, pending import, Auto-Wiki promotion, and Qoder SessionEnd propose.
- Multi-workspace RBAC beyond the single local workspace.
- Cloud-hosted WeKnora as a service.
