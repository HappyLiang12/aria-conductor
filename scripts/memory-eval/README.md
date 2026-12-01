# Memory retrieval eval

A manual, live check of the qmd read path that backs `recall_memory` and `query_knowledge`
(the `vault` array and `vaultDegraded` reason on those MCP tools).

It is **not** part of the unit tier and must not become a CI dependency: it needs a running qmd
server with the verified vault indexed, which CI does not have.

## Preconditions

1. A live qmd server at `http://127.0.0.1:8181` with **both** verified collections indexed —
   `memory-verified` (1114 documents on the reference vault) and `knowledge-verified`
   (570 documents). See `scripts/qmd-runtime/README.md` for `init`/`start`.
   Health check: `curl -s http://127.0.0.1:8181/health`.
2. The project scope used by the backend: `ARIA_MEMORY_QMD_PROJECT` and
   `ARIA_KNOWLEDGE_QMD_PROJECT` (the eval's `QMD_PROJECT`, default `aria-conductor`). Both must
   match it, otherwise the project filter excludes the documents. The knowledge project is
   **required** for a useful `query_knowledge` vault read: a blank project answers
   `vaultDegraded=qmd-unscoped` instead of querying the user scope, which no knowledge record
   matches.

## Run

```bash
node scripts/memory-eval/retrieval-eval.mjs
```

Each case sends one `POST /query` with the same decomposition `QmdClient` sends: one `vec`
search per sentence of the question (max 6), one exact code-token `lex` search per code-like
identifier (max 4), the case's collection, `limit: 8`, `minScore: 0.15`, and the
`user`-or-`project:<project>` scope filter clamped at `INTERNAL`. The decomposition is a
JavaScript port of `QmdClient#queryParts`/`exactTokens`; if the client's shape changes, this
copy must move with it.

A case passes only when its expected source document is in the **top 3** results — a rank-1 to
rank-8 slide is a regression, not a pass. The observed rank and score are printed for every
case, so the actual position is visible even when it passes.

Exit code is `0` only when every case passes; a failing case prints the missing file (or its
out-of-range rank) and the top results so the cause (empty index, wrong project, over-tight
filter) is visible.

## Environment

| Variable | Default | Meaning |
|----------|---------|---------|
| `QMD_URL` | `http://127.0.0.1:8181` | qmd base url |
| `QMD_PROJECT` | `aria-conductor` | project scope; must match `ARIA_MEMORY_QMD_PROJECT` and `ARIA_KNOWLEDGE_QMD_PROJECT` |
| `QMD_TIMEOUT_MS` | `20000` | per-request timeout (cold embedding model is slower than a turn budget) |

## What a pass does and does not prove

A pass proves the vault answers these three cases (two distinct questions: one memory, one
knowledge, with the memory question re-asked of the knowledge collection) *through qmd*
with the client's request decomposition and scope filter. It does not prove the MCP tools' wiring
end to end — that is covered by the unit tests (`MemoryToolsTest`, `KnowledgeToolsTest`,
`QmdToolSearchTest`) and, for the transport, by a live Aria turn. Keep the case list small and
answerable from a document that exists in the vault; an expected file that is renamed upstream
must be updated here, not deleted.
