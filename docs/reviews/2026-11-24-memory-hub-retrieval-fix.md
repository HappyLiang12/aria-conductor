# Memory hub read path: live retrieval fix

Date: 2026-11-24
Worktree: `aria-conductor-retrieval`, branch `fix/qmd-query-decomposition`, based on `6870d90f`
Status: read path live-tested; changes are uncommitted; nothing pushed.
Process note: this was an inline hotfix. The next phase can use subagent-driven execution.

## Summary

| Item | Result |
|---|---|
| Live Aria answer | `promptSeed` and `mvn clean test -Dspring.profiles.active=h2` |
| Run | `eff27f54-a741-4ba8-8579-bb8061e2688b`, COMPLETED, 23,701 tokens, iteration 1 |
| Memory context | `memory:qmd` 2,510 chars / 718 tokens; target `aria-conductor-api-run-promptseed-2.md` first |
| Knowledge context | `knowledge:qmd` 1,626 chars / 465 tokens; `project-build-configuration-76fab265.md` second |
| Data load | 1,114 memory + 570 knowledge files = 1,684 records, matching the qmd collections |
| LLM used for the test | Ollama `inkling-2-mini:latest` at `127.0.0.1:11434`; the intended Flint gateway on `host.containers.internal:8000` is down |

## What was broken

1. The qmd request sent one long `lex` query plus one full-prompt `vec` query. qmd's `lex`
   ANDs every term, so a natural question returned only generic docs; the full-prompt vec
   also diluted two unrelated questions. Per-question vec search retrieves the target at
   rank 1 (memory) and the build config at rank 1-2 (knowledge).
2. The vault snippet was cut at 300 characters. The authoritative Maven command starts at
   character 275 in `project-verification-quirks.md`, so it arrived truncated
   (`mvn clean test -Dspring.…`). Raised to 600.
3. The first query after qmd start could exceed the old 1.5 s timeout while the embedding
   model loaded. Added a warm-up vec query after health and raised the default to 5 s.

## Files changed

- `agent-control-tower/act-common/.../context/qmd/QmdClient.java`
- `agent-control-tower/act-common/.../context/qmd/QmdClientTest.java`
- `agent-control-tower/act-app/src/main/resources/application.yml`
- `agent-control-tower/act-memory/.../service/QmdMemoryContextContributor.java`
- `agent-control-tower/act-knowledge/.../context/KnowledgeContextContributor.java`
- `scripts/qmd-runtime/start-qmd.sh`
- `scripts/qmd-runtime/start-qmd.ps1`
- `scripts/qmd-runtime/README.md`

## Verification run

| Check | Result |
|---|---|
| `bash scripts/mvn-lane.sh inner act-common` | rc=0 |
| `QmdClientTest` | 12/12 |
| `QmdMemoryContextContributorTest` | 7/7 |
| `KnowledgeContextContributorTest` | 7/7 |
| `MemoryContextWiringTest` | 4/4 |
| qmd restart (`start-qmd.sh start`) | healthy + model warm (8.7 s) |
| Live Aria run | COMPLETED; both facts in `finalOutput` |

Local evidence (not committed): `/tmp/aria-live/run-new2-final.json`,
`/tmp/aria-live/manifest-new2-final.json`, `/tmp/aria-live/backend-new2.log`.

## Not verified

- Worker-agent live execution (shared wiring is covered by `MemoryContextWiringTest`).
- The intended product LLM endpoint (Flint gateway is down); the acceptance used Ollama.
- Qoder UI execution of the installed hooks; only the hook binary and qmd MCP were exercised.
- PowerShell startup script syntax (no `pwsh` on this host).
- Full Maven tier, Playwright, and CI (no push).
- Approval/write gate and WeKnora (not started).

## Next phase: options

The live run exposed a new gap before WeKnora: Aria called `recall_memory` and
`list_memory_entities` and got empty results, because those MCP tools are DB-only while the
verified facts live in qmd. The model still answered from the injected `memory:qmd` section,
but the tool loop added latency and can mislead other agents.

| Variant | Scope | Value | Cost | Risk |
|---|---|---|---|---|
| 1. Read-path completion (recommended) | Wire qmd into `recall_memory` / `query_knowledge` with DB fallback; add a small retrieval eval set | High: fixes the observed empty tool loop; makes the vault usable by Aria, workers, Qoder/Codex through MCP | Medium | Scope/sensitivity mapping and tests |
| 2. Governance first | Implement approval/write path (pending → verified), then WeKnora | High long-term governance | Large | Needs write API and human-review workflow |
| 3. Quick prompt guard | Only tell Aria that `memory:qmd` / `knowledge:qmd` are authoritative and not to fall back to DB tools | Low-medium, Aria only | Small | Hides the underlying tool gap |

Recommendation: Variant 1 first, with the eval set in parallel; then WeKnora Phase 1; then
the approval/write gate. This changes the earlier order (WeKnora first) because the live run
showed the DB-only tools returning empty.

Decision needed: pick a variant. I have not started the next phase; per the spec → plan →
execute gates, I will write the spec/plan and stop for review before implementation.
