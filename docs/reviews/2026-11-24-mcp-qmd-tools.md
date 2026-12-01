# MCP qmd read path — implementation report (Track A)

- **Date:** 2026-11-24
- **Worktree:** `/Users/happy/Documents/project/aria-conductor-retrieval`
- **Branch:** `fix/qmd-query-decomposition`, based on `6870d90f`
- **Plan:** `docs/superpowers/plans/2026-11-24-mcp-qmd-tools.md` (Tasks 1–5, verification Task 6)
- **State:** all changes **uncommitted**; nothing pushed. The pre-existing uncommitted qmd hotfix
  (`QmdClient.java`, `QmdClientTest.java`, `application.yml`, the knowledge/memory contributors,
  `scripts/qmd-runtime/*`) was neither reverted nor edited.

## Outcome

`recall_memory` and `query_knowledge` now return verified-vault excerpts beside the DB result, and
the Aria prompt plus both tool-catalog descriptions say those excerpts are authoritative data.
qmd stays optional: a disabled, unreachable or timed-out source still answers the DB half with
`vault: []` and a `vaultDegraded` reason.

## Files changed (this track only)

| File | Change |
|------|--------|
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/QmdToolSearch.java` | **new** — `@Component` adapter: builds `QmdQuery` from `aria.memory.qmd.*` / `aria.knowledge.qmd.*`, one `SourceConfig` per source, ceiling `min(callerCeiling, INTERNAL)`, degraded reasons for the "not asked" states (`qmd-disabled`, `qmd-unconfigured`, `qmd-unscoped`), a `qmd-error` catch at the client boundary, the whole collection list, and the shared data fence around every non-blank snippet |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/QmdToolSearchTest.java` | **new** — 12 tests (5 original + 7 review fixes) |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/MemoryTools.java` | `vaultSearch` field, `RecallResponse(entities, facts, truncated, vault, vaultDegraded)`, `recall_memory` description, vault read beside the DB read |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/tools/KnowledgeTools.java` | `vaultSearch` field, `KnowledgeQueryResponse(items, vault, vaultDegraded)`, `query_knowledge` description and vault read |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/main/java/io/aria/conductor/mcp/catalog/ToolCatalog.java` | `recall_memory` + `query_knowledge` descriptions (byte-identical to the `@Tool` copies) |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/MemoryToolsTest.java` | `@Mock QmdToolSearch`, 6 new tests (vault excerpts, degraded, disabled reason, DB-empty vault answer, fenced serialization, ceiling forwarding), two-arg vault stubs on the existing recall tests |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/tools/KnowledgeToolsTest.java` | `@Mock QmdToolSearch`, 5 new tests (vault excerpts, natural-language vault answer, degraded, disabled reason, fenced serialization), two-arg vault stubs on the existing query tests |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/ToolCatalogParityTest.java` | new `theVaultReadingToolsDescribeTheVaultArrayAndItsDegradedReason`; `registeredDescription` helper now scans `KnowledgeTools` too |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-mcp/src/test/java/io/aria/conductor/mcp/McpTestBootstrap.java` | test-only `QmdClient` bean (context fix, see Deviations D4) |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-aria/src/main/java/io/aria/conductor/aria/prompt/AriaPromptCatalog.java` | vault-authority sentence inside the `IMPORTANT — memory:` block |
| `/Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower/act-aria/src/test/java/io/aria/conductor/aria/prompt/AriaPromptContributorTest.java` | new `policyStatesThatTheVerifiedVaultIsAuthoritativeData` |
| `/Users/happy/Documents/project/aria-conductor-retrieval/scripts/memory-eval/retrieval-eval.mjs` | **new** — live eval, 2 cases |
| `/Users/happy/Documents/project/aria-conductor-retrieval/scripts/memory-eval/README.md` | **new** — command, precondition, "manual, not CI" |

Nothing outside the assigned ownership was touched. Verified by `git diff --stat` on the
out-of-scope paths (still exactly the pre-existing hotfix: `application.yml` 4 lines, `QmdClient`
+70, `QmdClientTest` +70, knowledge/memory contributors 2 lines each, `scripts/qmd-runtime/*`)
and by mtime (`QmdClient.java` 21:33, before this track's first edit).

## TDD evidence (red then green)

Every task's test failed first for the expected reason; the log is
`agent-control-tower/target/mvn-lane/inner.log` (overwritten per lane, so the red text below is
what the run printed).

| Task | Red run | Why it failed |
|------|---------|---------------|
| 1 | `inner act-mcp -Dtest=QmdToolSearchTest` → `rc=1` | `[ERROR] .../QmdToolSearchTest.java:[35,9] cannot find symbol  symbol: class QmdToolSearch` (12 such errors) |
| 2 | `inner act-mcp -Dtest=MemoryToolsTest` → `rc=1` | `[ERROR] .../MemoryToolsTest.java:[94,17] constructor MemoryTools in class io.aria.conductor.mcp.tools.MemoryTools cannot be applied to given types` |
| 3 | `inner act-mcp -Dtest=KnowledgeToolsTest` → `rc=1` | `[ERROR] .../KnowledgeToolsTest.java:[46,17] constructor KnowledgeTools ... cannot be applied to given types` |
| 4 | `inner act-aria` → `rc=1`, 403 tests / 1 failure | `AriaPromptContributorTest.policyStatesThatTheVerifiedVaultIsAuthoritativeData:259  Expecting actual: "… IMPORTANT — memory: You have a durable memory …" to contain: "The memory:qmd and knowledge:qmd sections … the DB arrays are empty."` |

One intermediate failure inside Task 3's green phase: my first fixture asserted `items` had
size 1 for the natural-language query `"how do I build"`, but the DB filter is a literal substring
match, so `items` was empty (`Expected size: 1 but was: 0 in: []`). That is the defect itself, not
an implementation bug; the fixture was split into a keyword case (both halves non-empty) and a
natural-language case (DB empty, vault answers) — see Deviations D5.

Task 4's catalog half never showed red: the `vault` wording landed in `ToolCatalog` during Tasks
2–3 (the byte-parity test requires the two copies to move together), so
`theVaultReadingToolsDescribeTheVaultArrayAndItsDegradedReason` passed on its first run. The prompt
half did fail first, as recorded above. This is a deviation from strict red-first ordering and is
stated rather than hidden.

## Verification (actual output)

Run in `/Users/happy/Documents/project/aria-conductor-retrieval`.

| Command | Result |
|---------|--------|
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=QmdToolSearchTest` | `rc=0`, `Tests run: 12, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=MemoryToolsTest` | `rc=0`, `Tests run: 45, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=KnowledgeToolsTest` | `rc=0`, `Tests run: 20, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=ToolCatalogParityTest` | `rc=0`, `Tests run: 22, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp` (whole module, final state) | `rc=0`, `Tests run: 322, Failures: 0, Errors: 0, Skipped: 0` (298 before the feature; the first round shipped 309; the fix round added 13 — +7 adapter, +4 memory, +2 knowledge — for 322) |
| `bash scripts/mvn-lane.sh inner act-aria` (whole module, final state) | `rc=0`, `Tests run: 403, Failures: 0, Errors: 0, Skipped: 0` (402 before) |
| `bash scripts/mvn-lane.sh inner act-app -Dtest=MemoryContextWiringTest` | `rc=0`, `Tests run: 4, Failures: 0, Errors: 0, Skipped: 0` (real app context boots with the new `QmdToolSearch` bean) |
| `bash scripts/mvn-lane.sh itg act-mcp -Dit.test='McpEndpointIntegrationTest,McpStreamableEndpointIntegrationTest,McpTokenEndpointIntegrationTest,McpActorTransportIntegrationTest'` | `rc=0`, `Tests run: 21, Failures: 0, Errors: 0, Skipped: 0` across the four classes that share `McpTestBootstrap` (5 + 2 + 3 + 11; see D4/M6) |
| `node --check scripts/memory-eval/retrieval-eval.mjs` | `syntax ok` |

## Live eval (manual; final run after the review fixes)

```
$ node scripts/memory-eval/retrieval-eval.mjs
qmd http://127.0.0.1:8181  project=aria-conductor  limit=8  minScore=0.15  maxRank=3
PASS  memory-verified/aria-conductor-api-run-promptseed-2.md  (rank 1, score 1.000)
PASS  memory-verified/project-verification-quirks.md  (rank 1, score 1.000)
PASS  knowledge-verified/project-build-configuration-76fab265.md  (rank 1, score 1.000)
3/3 cases passed
rc=0
```

The third case is the knowledge-vault proof added by the review (I4); the eval now sends the
client's per-sentence `vec` + code-token `lex` decomposition and enforces a top-3 rank (M3), so
the three ranks above are the observed positions, not prose.

Non-vacuity check (case 1 decomposes to one `vec` search — one sentence, no code-like token — so
this is the same request the eval sends): 6 results, not a full dump, and the expected file is the
single top hit —

```
1     qmd://memory-verified/projects/aria-conductor/aria-conductor-api-run-promptseed-2.md
0.5   qmd://memory-verified/projects/aria-conductor/aria-pa-experience-program.md
0.33  qmd://memory-verified/projects/aria-conductor/aria-main-chat-surface-pr126.md
0.25  qmd://memory-verified/projects/aria-conductor/aria-chat-and-approval-expectations.md
0.2   qmd://memory-verified/projects/aria-conductor/project-aria-turn-resilience-design.md
0.17  qmd://memory-verified/projects/aria-conductor/aria-glasses-ar-integration.md
```

qmd environment note: at the start of the session the server answered `/health` but blocked every
`/query` (including a 60 s MCP `tools/call query`) because its bun server is single-threaded and a
concurrent query held it; container log showed `POST /mcp tools/call query (60003ms)`. It recovered
without any restart and the eval runs above are real. This is why the eval timeout defaults to
20 s rather than the client's 5 s (D6).

## Degraded / optional-qmd behaviour (pinned by tests)

- "Not asked" is named, not silent: a disabled source answers `qmd-disabled`, a blank
  url/collection `qmd-unconfigured`, a blank knowledge project `qmd-unscoped`; a blank query
  returns a clean empty result only after those guards pass, so on the shipped `enabled=false`
  default a blank query answers `qmd-disabled`, not an empty result. None of them calls `QmdClient`
  (`QmdToolSearchTest.aDisabledSourceIsReportedAsDisabledWithoutCallingQmd`,
  `anEnabledButUnconfiguredSourceIsReportedAsUnconfigured`,
  `aBlankKnowledgeProjectIsReportedAsUnscopedInsteadOfQueryingUserScope`,
  `aBlankQueryIsNotSentToQmdAndCarriesNoDegradedReason`).
- An unchecked client throw is caught at the adapter and answered `qmd-error`
  (`aClientRuntimeFailureIsDegradedInsteadOfThrown`), so the DB half cannot be lost to it.
- Every non-blank snippet is fenced with `QmdToolSearch.DATA_BANNER` / `DATA_END` (the exact text
  of `QmdSectionRenderer`'s package-private constants, pinned by reflection in
  `aNonBlankSnippetIsFencedAsDataNotInstructions`).
- A degraded client result still answers the DB half:
  `MemoryToolsTest.recallMemoryKeepsTheDbResultWhenTheVaultIsDegraded` asserts `ok=true`,
  `vault=[]`, `vaultDegraded="qmd-timeout"`, and the entity/fact arrays intact;
  `KnowledgeToolsTest.queryKnowledgeKeepsTheDbResultWhenTheVaultIsDegraded` does the same for
  `items` with `vaultDegraded="qmd-http-503"`.
- Ceiling: the adapter applies `min(callerCeiling, INTERNAL)`; `recall_memory` forwards the ceiling
  it already computes (`M2`), and the adapter tests pin both directions — `PUBLIC` stays `PUBLIC`
  (narrowing) and `CONFIDENTIAL`/`RESTRICTED` clamp to `INTERNAL`. No property can widen it.

## Deviations from the plan (reasoned corrections)

- **D1 — `recall_memory` description kept the old sentences.** The plan's replacement text dropped
  "filtered by the fail-closed INTERNAL sensitivity ceiling … Deterministic for the same state and
  query; never returns PENDING proposals." Those are true, reviewed contracts (the ceiling is the
  security statement of this surface), and the plan also says not to remove existing DB-tool
  guidance. Shipped text = old sentences + the vault sentences from the plan.
- **D2 — extra tests.** Added `aKnowledgeSearchUsesItsOwnConfigAndCollection`,
  `aBlankQueryIsNotSentToQmd`, `aBlankMemoryProjectSendsNoScope`,
  `queryKnowledgeAnswersANaturalLanguageQuestionFromTheVaultWhenNoDbItemMatches`. `knowledge()` and
  the blank paths were otherwise unexercised, and the natural-language case is the actual defect.
  The review fix round renamed the blank-query/blank-project tests and added the disabled,
  unconfigured, unscoped, runtime-failure, collection-list, ceiling and fence cases.
- **D3 — catalog half of Task 4 written after the wording.** See TDD evidence above.
- **D4 — `McpTestBootstrap` gained a `QmdClient` bean.** `McpTestBootstrap` scans only
  `io.aria.conductor.mcp`; `QmdClient` lives in `io.aria.conductor.common`, so every MCP
  integration context would have failed to create `QmdToolSearch`. The bean is the same pattern the
  file already uses for `RunStreamRegistry`/`ArRenderSignals`; the client is inert because those
  tests set no `aria.*.qmd.enabled`. Verified by the `itg` run above.
- **D5 — Task 3's "items still present" split in two.** With a natural-language query the DB
  filter legitimately returns no items, so one test cannot assert both "items non-empty" and "the
  question". Keyword case asserts both halves non-empty; the question case asserts `items` is
  present-and-empty while the vault answers.
- **D6 — eval timeout 20 s, `QMD_URL`/`QMD_PROJECT`/`QMD_TIMEOUT_MS` env overrides.** A manual
  live check should not inherit a 5 s turn budget on a CPU embedding model; documented in
  `scripts/memory-eval/README.md`.
- **D7 — eval filter duplicated in JS.** The plan asks the eval to send "the same user/project
  filter used by `QmdClient`"; `QmdClient#filter` is private, so the shape is re-expressed in the
  script with a comment naming the source. If the filter changes, both copies must move.

## Not run / not verified

- **Live Aria tool call** (a real assistant turn invoking `recall_memory`/`query_knowledge` through
  the MCP endpoint against this qmd) — NOT VERIFIED. No backend was started.
- **Full Maven tier** (`mvn clean test`) and the `gate` lane with coverage — NOT RUN. Only the
  `inner` lanes for `act-mcp`, `act-aria`, one filtered `act-app` class, and the four failsafe
  classes that share `McpTestBootstrap`.
- **Playwright / frontend** — NOT RUN (no UI change in this track).
- **`query_knowledge` against the live `knowledge-verified` collection** — covered after the
  review fix: the eval's third case retrieves `project-build-configuration-76fab265.md` at rank 1.
  The full MCP tool call still is not exercised end to end on this collection.
- **Sandbox/Host mode matrix** — not applicable to MCP tool code, not run.

## Risks / follow-ups

- The eval's expected filenames are vault artifacts; renaming them upstream breaks the eval by
  design. Update the case list, never delete a case.
- `QmdToolSearch` now carries the **whole** comma-separated `collections` property (M1). The
  knowledge project is **required** for a useful `query_knowledge` vault read: a blank
  `ARIA_KNOWLEDGE_QMD_PROJECT` answers `vaultDegraded=qmd-unscoped` rather than querying the user
  scope. `application.yml` keeps its empty default; launches through `scripts/start-backend.sh`
  set it, and a launch that bypasses the script will see `qmd-unscoped`.
- `recall_memory` calls qmd synchronously on the tool thread with the configured timeout (default
  5 s), so a cold qmd adds up to that to a turn. `vaultDegraded` makes it visible, not free.

## Response shape change (`query_knowledge`)

`query_knowledge`'s `data` field was a bare JSON array of APPROVED items; it is now an object
`{"items": [...], "vault": [...], "vaultDegraded": null|"reason"}`. The plan mandates the shape,
and no code consumer of the old array was found in this repository (`act-dashboard`,
`act-execution`, `e2e`), but any external MCP client that parsed `data` as an array must read
`data.items` now. `docs/user-guide.md` still describes the old APPROVED-only substring search and
is outside this track's ownership — a docs follow-up is required there (M5).

## Review fixes

Round 1 against `.superpowers/sdd/2026-11-24-mcp-qmd-tools/task-a-review.md`. All changes are
uncommitted; HEAD remains `6870d90f`.

### I1 — a disabled/unconfigured source now names the reason

- `QmdToolSearch.search` splits the old single guard into an ordered set: no config →
  `QmdResult.empty()`; `enabled=false` → `degraded("qmd-disabled")`; blank url or empty collection
  list → `degraded("qmd-unconfigured")`; blank text → `empty()`. The constants are
  `DEGRADED_DISABLED`, `DEGRADED_UNCONFIGURED`, `DEGRADED_UNSCOPED`, `DEGRADED_ERROR`.
- Corrected the javadocs that claimed the disabled path was a clean empty: `QmdToolSearch`'s class
  javadoc, `MemoryTools.RecallResponse`, the inline comment in `recallMemory`,
  `KnowledgeTools.KnowledgeQueryResponse`, its inline comment, and the
  `recallMemoryKeepsTheDbResultWhenTheVaultIsDegraded` test javadoc. Also corrected this report's
  Outcome, file table and degraded-behaviour bullets (above).
- Tests: `QmdToolSearchTest.aDisabledSourceIsReportedAsDisabledWithoutCallingQmd`,
  `anEnabledButUnconfiguredSourceIsReportedAsUnconfigured`,
  `aBlankQueryIsNotSentToQmdAndCarriesNoDegradedReason`; tool level
  `MemoryToolsTest.recallMemoryReportsADisabledVaultInsteadOfAnEmptyOne` and
  `KnowledgeToolsTest.queryKnowledgeReportsADisabledVaultInsteadOfAnEmptyOne`, each asserting
  `ok=true`, `vault=[]`, `vaultDegraded="qmd-disabled"` and the DB arrays/items intact.

### I2 — vault snippets are fenced as data

- `QmdToolSearch` now owns a per-hit data fence. `DATA_BANNER`/`DATA_END` carry the exact text of
  `QmdSectionRenderer`'s package-private constants (act-common is outside this track's file
  ownership, so the strings are mirrored here and pinned by reflection against the renderer).
  `fenced(...)` wraps every non-blank `QmdHit.snippet()` as
  `DATA_BANNER + "\n" + snippet + "\n" + DATA_END`; the markers travel inside the `snippet` value,
  so the response shape is unchanged and any consumer that renders the value sees both boundaries.
  Title, file, score and sensitivity are untouched.
- Tests: `QmdToolSearchTest.aNonBlankSnippetIsFencedAsDataNotInstructions` (instruction-shaped
  fixture; asserts begin/end markers surround the text and that the mirrored constants equal the
  renderer's via reflection), plus serialization-level
  `MemoryToolsTest.anInstructionShapedVaultSnippetStaysFencedDataAfterSerialization` and
  `KnowledgeToolsTest.anInstructionShapedVaultSnippetStaysFencedDataAfterSerialization`, which
  parse the tool JSON and assert the markers and the instruction text are inside
  `data.vault[0].snippet` and no extra top-level `notice` field exists.

### I3 — the vault call is its own failure boundary

- `QmdToolSearch.search` wraps `client.query(...)` in `try … catch (RuntimeException e)` and
  returns `degraded("qmd-error")`. An unchecked client throw can no longer reach the tools'
  catch-all and discard the DB half.
- Test: `QmdToolSearchTest.aClientRuntimeFailureIsDegradedInsteadOfThrown` stubs `QmdClient` to
  throw `IllegalStateException` for both sources and asserts `vault=[]` +
  `vaultDegraded="qmd-error"`.

### I4 — live knowledge-vault case

- `scripts/memory-eval/retrieval-eval.mjs` adds
  `{question: 'What Maven command runs the full unit test tier?', collection: 'knowledge-verified',
  expected: 'project-build-configuration-76fab265.md'}`.
- `scripts/memory-eval/README.md` preconditions now require both `memory-verified` and
  `knowledge-verified` indexed and name both project variables.
- Ran: `node scripts/memory-eval/retrieval-eval.mjs` → `rc=0`, `3/3 cases passed`; the knowledge
  case was observed at **rank 1** (score 1.000). Output is in "Live eval" above.

### M1 — the full collection list, and no silent user-scope knowledge query

- `SourceConfig.collection: String` became `collections: List<String>`; the `@Value` constructor
  parses the whole comma-separated property (trim, drop blanks) instead of `first()`, matching the
  context contributors. `QmdClient` still allow-lists each entry.
- A blank knowledge project now answers `degraded("qmd-unscoped")` instead of sending a user-scope
  query that every project-scoped knowledge record fails. Memory keeps the user scope when no
  project is configured (personal memory is legitimately user-scoped). `ARIA_KNOWLEDGE_QMD_PROJECT`
  is documented as required in the adapter javadoc, the memory-eval README and this report.
  `application.yml` was not edited.
- Tests: `theWholeCommaSeparatedCollectionListReachesTheQuery` (exercises the real `@Value`
  constructor with `" memory-verified , knowledge-verified "` and captures both),
  `aBlankKnowledgeProjectIsReportedAsUnscopedInsteadOfQueryingUserScope`,
  `aBlankMemoryProjectSendsNoScope`.

### M2 — the caller's ceiling reaches the vault read

- `memory(String, Sensitivity)` / `knowledge(String, Sensitivity)`; the adapter applies
  `clamp(ceiling) = min(ceiling, INTERNAL)` (null → INTERNAL). `MemoryTools.recallMemory` forwards
  the ceiling it already computed; `KnowledgeTools.queryKnowledge` passes the deployment ceiling
  (`INTERNAL`), since that surface has no actor ceiling of its own.
- Tests: `QmdToolSearchTest.aPublicCeilingIsSentToTheClient` (PUBLIC preserved),
  `aCeilingAboveInternalIsClampedToInternal` (RESTRICTED/CONFIDENTIAL → INTERNAL), and
  `MemoryToolsTest.recallMemoryPassesItsComputedCeilingToTheVaultRead`.
  The invariant comment in `recallMemory` now states the min-clamp instead of a fixed constant.

### M3 — the eval sends the client's decomposition and enforces a rank

- `retrieval-eval.mjs` ports `QmdClient#queryParts`/`exactTokens`: up to six per-sentence `vec`
  searches plus up to four exact code-token `lex` searches, then the existing filter/limit/minScore.
- A case now passes only when the expected file is in the **top 3** (`MAX_RANK = 3`); every run
  prints the observed rank and score, and a found-but-out-of-range file is reported as
  `expected source was rank N, above the top-3 pass rule`.
- `scripts/memory-eval/README.md` no longer claims "a single `vec` search"; it documents the port,
  the top-3 rule and that a client-shape change must move the copy.
- Ran: `node scripts/memory-eval/retrieval-eval.mjs` → all three cases rank 1 (see above).

### M4 — memory DB-empty/vault-answers test

- Added `MemoryToolsTest.recallMemoryAnswersFromTheVaultWhenTheDbIsEmpty`: `RecallResult` with
  empty entities/facts plus one vault hit; asserts `ok=true`, `entities=[]`, `facts=[]`,
  `vault` size 1 and the expected file. The old test's javadoc was corrected to describe what it
  actually seeds (a DB row beside the vault hit).

### M5 — response-shape note

- Added "Response shape change (`query_knowledge`)" above. `docs/user-guide.md` was **not** edited
  (outside ownership); the lines that still describe the APPROVED-only substring search need a
  docs follow-up.

### M6 — failsafe evidence narrowed to what ran

- Ran all four classes that share `McpTestBootstrap`:
  `bash scripts/mvn-lane.sh itg act-mcp -Dit.test='McpEndpointIntegrationTest,McpStreamableEndpointIntegrationTest,McpTokenEndpointIntegrationTest,McpActorTransportIntegrationTest'`
  → `rc=0`, `Tests run: 21, Failures: 0, Errors: 0, Skipped: 0`
  (`McpEndpointIntegrationTest` 5, `McpStreamableEndpointIntegrationTest` 2,
  `McpTokenEndpointIntegrationTest` 3, `McpActorTransportIntegrationTest` 11). The Verification
  table row and the D4 claim now say 21 across four classes instead of 5 in one.

### Commands run for the fix round (actual output)

Run in `/Users/happy/Documents/project/aria-conductor-retrieval`; `bash scripts/mvn-lane.sh
refresh` was run first (`rc=0`, 9.8 s) because the inner lane compiles `act-mcp` against the
installed `act-common` jar, which predated the uncommitted qmd package in this checkout.

| Command | Result |
|---------|--------|
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=QmdToolSearchTest` | `rc=0`, `Tests run: 12, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=MemoryToolsTest` | `rc=0`, `Tests run: 45, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=KnowledgeToolsTest` | `rc=0`, `Tests run: 20, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=ToolCatalogParityTest` | `rc=0`, `Tests run: 22, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-mcp` | `rc=0`, `Tests run: 322, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-aria` | `rc=0`, `Tests run: 403, Failures: 0, Errors: 0, Skipped: 0` |
| `bash scripts/mvn-lane.sh inner act-app -Dtest=MemoryContextWiringTest` | `rc=0`, `Tests run: 4, Failures: 0, Errors: 0, Skipped: 0` |
| four-class `itg` command above | `rc=0`, `Tests run: 21, Failures: 0, Errors: 0, Skipped: 0` |
| `node --check scripts/memory-eval/retrieval-eval.mjs` | `syntax ok` |
| `node scripts/memory-eval/retrieval-eval.mjs` | `rc=0`, `3/3 cases passed` (ranks 1/1/1) |

### Remaining NOT VERIFIED after the fix round

- **Live Aria/worker MCP turn** invoking `recall_memory`/`query_knowledge` — still not run (no
  backend started).
- **Full Maven tier** (`mvn clean test`) and the `gate` lane with coverage — not run; only the
  lanes listed above.
- **Playwright / frontend** — not run (no UI change).
- **`qmd-unscoped` against a real blank-project deployment** — covered by unit tests only.
- **`docs/user-guide.md` follow-up** (M5) — not done here; outside this track's ownership.

## Review fixes — round 2 (re-review minors N1–N4)

Round 2 against `.superpowers/sdd/2026-11-24-mcp-qmd-tools/task-a-re-review.md`. All changes are
uncommitted; HEAD remains `6870d90f`. Four doc/observability findings, no behaviour change.

### N1 — the client-boundary catch now logs the exception class

- `QmdToolSearch` gained Lombok `@Slf4j` (`QmdToolSearch.java:8,52`) and the
  `catch (RuntimeException)` now warns before degrading
  (`QmdToolSearch.java:162`): `log.warn("qmd query failed at the vault boundary: {}", e.getClass().getName())`.
  Only the class name is logged — no query text, snippet, message or secret — matching the client's
  own `LOG.warn("qmd query degraded: {}", e.getClass().getName())` (`QmdClient.java:88`).
- Verified the compiled class carries the call (the first lane run recompiled; the second reported
  "Nothing to compile"): `javap -c -p -cp target/classes io.aria.conductor.mcp.tools.QmdToolSearch`
  prints `getstatic … Field log:Lorg/slf4j/Logger;`, `ldc #129 // String qmd query failed at the vault
  boundary: {}` and `invokeinterface … Logger.warn`. Existing
  `QmdToolSearchTest.aClientRuntimeFailureIsDegradedInsteadOfThrown` exercises the path and still
  passes; no new assertion was added for log output.

### N2 — the blank-query wording now follows the guard order

- The guard order (`QmdToolSearch.java:136-151`) answers `not enabled`, then `unconfigured`, before
  it looks at the text, so a blank query is only a clean empty on an enabled, configured source. The
  report bullet now says that explicitly instead of "only a blank query returns a clean empty
  result" (above, "Degraded / optional-qmd behaviour").
- The two javadocs the re-review named were corrected the same way, since both carried the same
  overstatement: `MemoryTools.java:112` ("A blank query is answered with a clean empty result only
  after those guards pass — on the shipped `enabled=false` default it reports `qmd-disabled`, not an
  empty result") and `QmdToolSearch.java:27-29` ("a blank query on an enabled, configured source …
  The guards above answer first, so on the shipped `enabled=false` default a blank query reports
  `qmd-disabled` instead").

### N3 — the eval README counts cases, not questions

- `scripts/memory-eval/README.md:53` now reads "these three cases (two distinct questions: one
  memory, one knowledge, with the memory question re-asked of the knowledge collection)", matching
  `retrieval-eval.mjs:30-46` where cases 2 and 3 share `What Maven command runs the full unit test
  tier?` across `memory-verified` and `knowledge-verified`.
- README-only; the eval script and its last live output are unchanged, so the live `3/3` row stays
  report-supplied / NOT VERIFIED here.

### N4 — `KnowledgeQueryResponse` lists every client reason

- `KnowledgeTools.java:36-38` now enumerates the failed reasons as `qmd-collection`,
  `qmd-http-N`, `qmd-timeout`, `qmd-interrupted`, `qmd-error` beside the not-asked trio
  (`qmd-disabled`, `qmd-unconfigured`, `qmd-unscoped`). That is the full set `QmdClient.query`
  returns (`QmdClient.java:66,79,83,86,89`), plus the adapter's not-asked reasons
  (`QmdToolSearch.java:67-70`).

### Commands run for round 2 (actual output)

Run in `/Users/happy/Documents/project/aria-conductor-retrieval`.

| Command | Result |
|---------|--------|
| `bash scripts/mvn-lane.sh inner act-mcp -Dtest=QmdToolSearchTest` | `rc=0`, wall 5.4 s; `Tests run: 12, Failures: 0, Errors: 0, Skipped: 0` (printed to the lane log, which the next run overwrote; the module run below re-printed the same class at 12/12, `inner.log:86`) |
| `bash scripts/mvn-lane.sh inner act-mcp` | `rc=0`, wall 4.8 s; `Tests run: 322, Failures: 0, Errors: 0, Skipped: 0` (`inner.log:116`; `QmdToolSearchTest` 12 at `:86`) |
| `javap -c -p -cp target/classes io.aria.conductor.mcp.tools.QmdToolSearch` | compiled class carries the new `Logger.warn` + format string (see N1) |

Not re-run this round: the live eval, `act-aria`, `act-app -Dtest=MemoryContextWiringTest`, the
four-class `itg` lane, and the full Maven tier — none of them is touched by these four edits (three
javadoc blocks, one log line, one eval-README sentence, plus this report's own wording). Their prior
status stands: live Aria/worker MCP turn and the full tier are still **NOT VERIFIED**.
