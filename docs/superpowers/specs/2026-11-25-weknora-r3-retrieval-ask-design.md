# WeKnora R3: deterministic retrieval planner and gated ask

Date: 2026-11-25
Parent spec: `docs/superpowers/specs/2026-11-24-weknora-phase1-design.md`
Live failure evidence: `docs/reviews/2026-11-24-weknora-live-failure-analysis.md`
Status: design selected by the operator; pending written-spec review.

## Decision

R3 replaces the earlier optional auto-approved `ask_knowledge` design with:

- a shared deterministic retrieval query planner used by Aria context,
  `query_knowledge`, and `ask_knowledge`;
- a configurable alias dictionary for project vocabulary;
- a gated `ask_knowledge` MCP tool that requires a recorded operator decision for
  every call and is never classified as an auto-approved read;
- a pinned WeKnora quick-answer agent, chat model, and verified knowledge base.

This supersedes the auto-approved read-tool wording in the 2026-11-24 spec and core
plan Task 7. Raw WeKnora UI `ask` remains operator-only; the governed Aria/MCP path is
`ask_knowledge`.

## Expected outcome

- The natural question about the full unit-test tier retrieves
  `h2-database-file-path.md` through the real Aria `query_knowledge` and context path.
- A governed `ask_knowledge` call answers from verified references, cites them, and
  never claims the corpus is empty when a focused verified search has the answer.
- Aria answers the combined memory + knowledge question when qmd memory is enabled:
  `promptSeed` comes from `memory:qmd`; the Maven command comes from WeKnora verified
  knowledge. Memory is not imported into the knowledge KB to satisfy this criterion.
- No worker or Aria credential can invoke `ask` without operator approval.
- No caller can select a derived or pending KB through `ask_knowledge`.

## Architecture

```mermaid
flowchart LR
    Q[Natural question] --> P[Deterministic query planner]
    P -->|original + alias + keyword queries| S[WeKnora search_knowledge]
    S --> T[text-only fusion + dedupe]
    T --> C[Aria context / query_knowledge]
    Q --> G[ask_knowledge approval gate]
    G -->|approved only| A[Pinned WeKnora quick-answer agent]
    P -->|focused search hints| A
    A --> R[Answer + verified references + session id]
```

## Query planner

`WeKnoraQueryPlanner` is a pure, deterministic component. It accepts the natural
question and returns an ordered, de-duplicated list of at most four search queries:

1. the original question, for semantic recall;
2. alias-expanded keyword queries from the configured dictionary;
3. a stopword-stripped keyword form of the question;
4. sentence-level forms when the question contains multiple clauses.

Code-like tokens (`promptSeed`, paths, flags, versions) are preserved. The planner
never calls an LLM. Invalid or missing alias configuration degrades to the original
and stopword-stripped forms.

The initial alias dictionary is operator-configurable and includes:

| Intent / phrase | Focused query |
|---|---|
| full unit test tier / full unit tests | `Maven clean test h2 profile` |
| install backend dependencies skipping tests | `Maven clean install skipTests` |
| run API initial prompt field | `promptSeed run API` |

`WeKnoraClient.search` executes `search_knowledge` in hybrid mode for each planned
query against the configured verified endpoint. It fuses and de-duplicates by
`knowledge_id + chunk_index`, admits only `chunk_type=text`, applies the existing
response/hit/content caps, and preserves the current degraded reason contract. The
client never sends a caller-supplied KB selector.

The same planner is used by:

- `KnowledgeContextContributor` for `knowledge:weknora`;
- `KnowledgeTools.query_knowledge` for the `weknora` array;
- `ask_knowledge` for focused search hints.

## Gated `ask_knowledge`

`ask_knowledge(question, toolContext)` is an MCP tool with an approval-required
policy. It is not auto-approved, not operator-only bypass, and not advertised as
read-only.

Before any upstream call, the platform must obtain a recorded operator decision. The
approval request contains a redacted question preview/hash, planned search queries,
verified KB id, pinned agent/model ids, session-retention policy, and rate-limit
state. Denial or timeout returns a stable error envelope and makes no WeKnora call.

After approval, the tool:

1. runs the deterministic planner and verified-only hybrid search;
2. invokes the pinned WeKnora quick-answer agent with the original question and
   focused search hints;
3. requires the agent to answer only from verified references, cite file titles/ids,
   and say `not found in verified knowledge` rather than use parametric knowledge;
4. maps the real success shape
   `structuredContent.{agent_id,answer,references,session_id}` to the uniform
   `ok/data` envelope;
5. maps `result.isError` and transport failures to stable `errorType/message` values;
6. returns the session id for an explicitly approved follow-up call.

The agent configuration is pinned and validated:

- `ask.agent-id`, `ask.model-id`, and `ask.verified-kb-id` are required;
- the endpoint is scoped only to the verified KB;
- the agent has no tools, MCP services, web search, or caller KB selector;
- retrieval is hybrid with a bounded top-k;
- the system prompt enforces verified-only answers and citations;
- session ids are validated as belonging to the same agent/KB and have a configured
  retention/TTL;
- endpoint and application rate limits both apply.

Every approval decision and tool call is audited. Audit records contain question
hash/length, planned queries, agent/model/KB ids, decision, reference ids, and outcome;
they do not contain credentials, full question text, or document content.

## Configuration

| Property / env | Purpose |
|---|---|
| `aria.knowledge.weknora.query-aliases` / `ARIA_KNOWLEDGE_WEKNORA_QUERY_ALIASES` | Ordered alias dictionary; safe default seed included |
| `aria.knowledge.weknora.ask.agent-id` / `ARIA_KNOWLEDGE_WEKNORA_ASK_AGENT_ID` | Pinned quick-answer agent |
| `aria.knowledge.weknora.ask.model-id` / `ARIA_KNOWLEDGE_WEKNORA_ASK_MODEL_ID` | Pinned chat model |
| `aria.knowledge.weknora.ask.verified-kb-id` / `ARIA_KNOWLEDGE_WEKNORA_ASK_VERIFIED_KB_ID` | Verified KB scope |
| `aria.knowledge.weknora.ask.session-ttl` / `ARIA_KNOWLEDGE_WEKNORA_ASK_SESSION_TTL` | Session retention bound |
| `aria.knowledge.weknora.ask.rate-limit` / `ARIA_KNOWLEDGE_WEKNORA_ASK_RATE_LIMIT` | Per-operator application limit |
| `aria.knowledge.weknora.ask.approval-required` / `ARIA_KNOWLEDGE_WEKNORA_ASK_APPROVAL_REQUIRED` | Must remain true in Phase 1 |

If the existing approval mechanism cannot express a per-call MCP approval, the plan
must add a narrow policy and test it; it must not silently fall back to auto-approval.

## Failure behavior

| Failure | Behavior |
|---|---|
| Alias config invalid | Planner uses original + stopword form; audit the config error |
| Search degraded/empty | Normal context falls back to qmd, then newest-five; `ask_knowledge` returns degraded |
| Approval denied/timeout | No upstream call; stable error envelope |
| Agent/model/KB pin missing or mismatched | Refuse before approval/upstream call |
| Chat backend down | `ask_knowledge` degrades; verified search remains available |
| Session invalid/expired | Reject follow-up; require a new approved call |
| Rate limit exceeded | Refuse before upstream call; audit |

## Security and governance

- `ask_knowledge` is approval-required for every call, including follow-ups.
- No derived or pending KB can be selected by a caller.
- The verified endpoint, agent, model, and KB pins are server-side configuration.
- The tool never accepts `knowledge_base_ids`, agent id, model id, or session owner
  from the caller.
- Questions and answers are treated as untrusted data; retrieved text remains fenced.
- Audit logs redact credentials, full questions, and document content.
- The memory write/approval gate remains deferred; this is an ask-call approval only.

## Testing and acceptance

- Unit: planner aliases/order/dedupe/code tokens/fallback; multi-query search fusion;
  text-only filtering; approval deny/timeout/approve; pinned config refusal; session
  validation; rate limit; audit redaction; envelope mapping.
- Contract: `ask_knowledge` is present in tool annotations, catalog, inventory, policy,
  and audit tests; it is absent from the auto-approved read set.
- Live: the 570-document corpus remains reconciled; the H2 alias query retrieves
  `h2-database-file-path.md`; governed ask answers with verified citations; Aria with
  qmd memory enabled answers both `promptSeed` and the exact Maven command; derived
  selector negatives still fail; qmd fallback still records degradation.
- The live acceptance must capture the actual model-visible evidence available. Aria
  manifests are metadata-only, so exact prompt bytes remain NOT VERIFIED unless a
  supported trace is added.

## Out of scope

- LLM query expansion (R2).
- Auto-approved `ask_knowledge` (the earlier C option).
- Native WeKnora UI ask governance beyond the pinned operator agent.
- Memory write/approval workflows and WeKnora Lite.
- Importing memory records into the knowledge KB to answer memory questions.
