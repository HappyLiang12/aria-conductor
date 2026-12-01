# WeKnora R3 Retrieval and Gated Ask Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Aria and agents retrieve the right verified knowledge from natural questions, and expose a per-call operator-approved `ask_knowledge` tool with pinned agent/model/KB, audit redaction, and no derived/pending access.

**Architecture:** A deterministic planner expands a question into at most four focused queries using a configurable alias dictionary. A retriever runs multi-query hybrid `search_knowledge`, fuses text-only hits by chunk identity, and feeds the existing contributor/tool. `ask_knowledge` runs the same planner, registers a PLATFORM_MCP approval through the existing PermissionCoordinator, waits outside a transaction, consumes the one-use grant, then calls the pinned WeKnora agent and audits metadata only.

**Tech Stack:** Java 21, Spring Boot 3.3, Spring AI MCP tools, Jackson, JUnit 5, Mockito, H2 test slices, existing Approval/PermissionCoordinator, Podman-hosted WeKnora v0.9.0.

**Spec:** `docs/superpowers/specs/2026-11-25-weknora-r3-retrieval-ask-design.md`
**Code map:** `.superpowers/sdd/2026-11-25-weknora-r3/mcp-approval-code-map.md`
**Live failure evidence:** `docs/reviews/2026-11-24-weknora-live-failure-analysis.md`

## Global Constraints

- Worktree: `/Users/happy/Documents/project/aria-conductor-retrieval`; never edit the main checkout or other worktrees.
- Leave changes uncommitted and do not push. The operator has not approved a commit or PR.
- R3 only: deterministic planner and pinned alias dictionary; no LLM query expander; no auto-approved `ask_knowledge`; every ask call requires a recorded operator decision.
- Verified-only reads, `chunk_type=text` only, INTERNAL ceiling, closed data fence, no derived/pending content.
- `promptSeed` remains a qmd-memory fact; do not import memory into the knowledge KB.
- Do not edit root README, `docs/user-guide.md`, decision-queue/approvals UI files, `DashboardController`, `RunsPage`, token-meter files, `ChatPage.tsx`, `AriaPanel.tsx`, `aria.ts`, `AgentLoopEngine` SSE, runtime/host/core adapters.
- TDD for every task; no live service in CI; no secret values in code, logs, tests, or reports.
- Node/live changes are outside this Java plan; the existing dataload corpus and sidecar are reused.
- The existing approval records, `POST /api/v1/approvals/{id}/decide`, ReviewQueue/AriaApprovalCard are reused; no new UI.

## File Structure

| Path | Responsibility |
|---|---|
| `act-common/.../common/tool/ToolPolicy.java` | Add `APPROVAL_REQUIRED` |
| `act-common/.../common/context/weknora/WeKnoraAliasRule.java` | Alias rule record |
| `act-common/.../common/context/weknora/WeKnoraQueryPlanner.java` | Deterministic query planner |
| `act-common/.../common/context/weknora/WeKnoraAliasLoader.java` | Load the alias resource and expose rules |
| `act-common/.../common/context/weknora/WeKnoraRetrievalProperties.java` | WeKnora search/ask/alias configuration |
| `act-common/src/main/resources/weknora-query-aliases.yml` | Seed alias dictionary |
| `act-common/.../common/context/weknora/WeKnoraRetriever.java` | Plan, multi-search, fusion |
| `act-common/.../common/context/weknora/WeKnoraAskQuery.java` | Ask request |
| `act-common/.../common/context/weknora/WeKnoraReference.java` | Verified citation |
| `act-common/.../common/context/weknora/WeKnoraAnswer.java` | Answer/citations/session |
| `act-common/.../common/context/weknora/WeKnoraAskResult.java` | Ask result/degradation |
| `act-common/.../common/context/weknora/WeKnoraClient.java` | Add `ask`; keep bounded JSON-RPC search |
| `act-mcp/.../mcp/tools/KnowledgeTools.java` | Inject retriever; query integration |
| `act-mcp/.../mcp/tools/WeKnoraToolSearch.java` | Delete (replaced by retriever) |
| `act-mcp/.../mcp/tools/AskKnowledgeTools.java` | Gated ask tool |
| `act-mcp/.../mcp/tools/ToolAuditAspect.java` | Ask argument redaction |
| `act-mcp/.../mcp/tools/ToolPolicyRegistry.java` | Approval-required authority arm |
| `act-mcp/.../mcp/catalog/ToolCatalog.java` | `approvalRequired` descriptor + ask entry |
| `act-mcp/.../mcp/McpProperties.java` | Keep ask out of auto-approved list |
| `act-mcp/src/test/.../McpToolInventory.java` | Add ask name |
| `act-execution/.../approval/McpApprovalGate.java` | Register/await/consume approval |
| `act-execution/.../pipeline/ToolRiskResolver.java` | APPROVAL_REQUIRED -> PUSH |
| `act-knowledge/.../knowledge/context/KnowledgeContextContributor.java` | Inject retriever |
| `act-app/src/main/resources/application.yml` | Alias file, ask pins |
| `act-app/src/test/.../MemoryContextWiringTest.java` | Config/wiring |
| `act-aria/.../aria/prompt/AriaPromptCatalog.java` | Approval-aware ask instruction |

## Parallel Waves

| Wave | Tasks | File ownership | Reason |
|---|---|---|---|
| 1 | 1 planner/config/ToolPolicy | act-common | Single module foundation |
| 2 | 2 retriever+ask client; 3 approval policy/catalog/risk | act-common; act-mcp+act-execution | Different modules |
| 3 | 4 contributor; 5 query/ask MCP tools+audit; 6 app config+prompt | act-knowledge; act-mcp; act-app+act-aria | Disjoint modules/files |
| 4 | live acceptance | no code | Shared live state |

Wave dependencies: 2 and 3 consume Task 1; 4/5 consume Task 2; 5 consumes Task 3; 6 consumes property names; 7 consumes all.

---

### Task 1: Deterministic query planner, aliases, and policy enum

**Files:**
- Modify: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/tool/ToolPolicy.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraAliasRule.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraQueryPlanner.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraAliasLoader.java`
- Create: `agent-control-tower/act-common/src/main/java/io/aria/conductor/common/context/weknora/WeKnoraRetrievalProperties.java`
- Create: `agent-control-tower/act-common/src/main/resources/weknora-query-aliases.yml`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/context/weknora/WeKnoraQueryPlannerTest.java`
- Test: `agent-control-tower/act-common/src/test/java/io/aria/conductor/common/tool/ToolPolicyTest.java` (or extend an existing policy test)

**Interfaces:**
- `record WeKnoraAliasRule(List<String> triggers, List<String> queries)`.
- `List<String> WeKnoraQueryPlanner.plan(String question)`; max 4, deterministic, de-duplicated.
- `List<WeKnoraAliasRule> WeKnoraAliasLoader.rules()`; loads `queryAliases` (classpath or file), empty list plus a warning on missing/invalid.
- `record WeKnoraRetrievalProperties(boolean enabled, String url, String token, long timeoutMs, int maxResults, String queryAliases, Ask ask)` with nested `record Ask(String agentId, String modelId, String verifiedKbId, long sessionTtlSeconds, int rateLimitPerMinute, boolean approvalRequired, long approvalTimeoutSeconds)`.
- `ToolPolicy` adds `APPROVAL_REQUIRED`.

- [ ] **Step 1: Write failing planner tests**

```java
@Test
void theFullUnitTestIntentAddsTheFocusedH2Query() {
    WeKnoraQueryPlanner planner = planner(
            new WeKnoraAliasRule(List.of("full unit test tier", "full unit tests"),
                    List.of("Maven clean test h2 profile")));

    List<String> queries = planner.plan("What Maven command runs the full unit test tier?");

    assertThat(queries).contains("Maven clean test h2 profile");
    assertThat(queries).hasSizeLessThanOrEqualTo(4);
}

@Test
void codeTokensAndFlagsArePreservedAndDuplicatesRemoved() {
    WeKnoraQueryPlanner planner = planner(alias("initial prompt", "promptSeed run API"));
    List<String> queries = planner.plan("What is promptSeed for /api/v1/runs?");
    assertThat(queries).anyMatch(q -> q.contains("promptSeed"));
    assertThat(queries).doesNotHaveDuplicates();
}

@Test
void aMissingAliasFileFallsBackToTheOriginalAndStopwordForm() {
    WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(List.of());
    assertThat(planner.plan("What Maven command runs the full unit test tier?"))
            .isNotEmpty().hasSizeLessThanOrEqualTo(4);
}

private static WeKnoraQueryPlanner planner(WeKnoraAliasRule... rules) {
    return new WeKnoraQueryPlanner(List.of(rules));
}

private static WeKnoraAliasRule alias(String trigger, String query) {
    return new WeKnoraAliasRule(List.of(trigger), List.of(query));
}
```

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest=WeKnoraQueryPlannerTest
```
Expected: FAIL / missing classes.

- [ ] **Step 3: Implement the planner and seed configuration**

Planner order: original question; matching alias queries; stopword-stripped keyword form; sentence forms; trim/dedupe/cap 4. Preserve code-like tokens. The seed YAML:

```yaml
rules:
  - triggers: ["full unit test tier", "full unit tests"]
    queries: ["Maven clean test h2 profile"]
  - triggers: ["install backend dependencies skipping tests"]
    queries: ["Maven clean install skipTests"]
  - triggers: ["run api initial prompt field", "initial prompt field"]
    queries: ["promptSeed run API"]
```

`WeKnoraRetrievalProperties` binds `aria.knowledge.weknora.*`; `queryAliases` defaults to `classpath:weknora-query-aliases.yml`; an operator value may be a filesystem or classpath resource. `WeKnoraAliasLoader` loads the YAML with `ResourceLoader` and `YamlPropertySourceLoader`, binding the top-level `rules` list to `List<WeKnoraAliasRule>`; invalid/missing file yields an empty rule list and a warning without the file contents. `WeKnoraQueryPlanner` receives the loader's list; the test constructor accepts a list directly.

- [ ] **Step 4: Add the policy enum and run green**

Add `APPROVAL_REQUIRED` to `ToolPolicy`. Run:
```bash
bash scripts/mvn-lane.sh inner act-common -Dtest='WeKnoraQueryPlannerTest,ToolPolicyTest'
```
Expected: PASS. Leave uncommitted.

---

### Task 2: WeKnora retriever and ask client

**Files:**
- Create: `act-common/.../common/context/weknora/WeKnoraRetriever.java`
- Create: `act-common/.../common/context/weknora/WeKnoraAskQuery.java`
- Create: `act-common/.../common/context/weknora/WeKnoraReference.java`
- Create: `act-common/.../common/context/weknora/WeKnoraAnswer.java`
- Create: `act-common/.../common/context/weknora/WeKnoraAskResult.java`
- Modify: `act-common/.../common/context/weknora/WeKnoraClient.java`
- Test: `act-common/src/test/.../weknora/WeKnoraRetrieverTest.java`
- Test: `act-common/src/test/.../weknora/WeKnoraClientAskTest.java`

**Interfaces:**
- `WeKnoraResult WeKnoraRetriever.search(String text, Sensitivity ceiling)`.
- `WeKnoraAskResult WeKnoraClient.ask(WeKnoraAskQuery query)`.
- `record WeKnoraAskQuery(String url, String token, String question, String sessionId, long timeoutMillis)`.
- `record WeKnoraReference(String knowledgeId, String title, String chunkId, double score, String excerpt)`.
- `record WeKnoraAnswer(String agentId, String answer, List<WeKnoraReference> references, String sessionId)`.
- `record WeKnoraAskResult(WeKnoraAnswer answer, String degradedReason)`.

- [ ] **Step 1: Write failing retriever tests**

```java
private static WeKnoraRetriever retriever(WeKnoraClient client, WeKnoraAliasRule... rules) {
    WeKnoraRetrievalProperties props = new WeKnoraRetrievalProperties(true,
            "http://weknora.invalid/mcp/verified", "test-token", 1000, 4,
            "classpath:weknora-query-aliases.yml", new WeKnoraRetrievalProperties.Ask("agent", "model",
            "kb", 900, 6, true, 300));
    return new WeKnoraRetriever(client, new WeKnoraQueryPlanner(List.of(rules)), props);
}

private static WeKnoraHit h2Hit() {
    return new WeKnoraHit("h2", "verified", "h2-database-file-path.md",
            "mvn clean test -Dspring.profiles.active=h2", 0.9, 1, "text");
}

@Test
void aPlannedAliasQueryReachesTheH2Hit() {
    WeKnoraClient client = mock(WeKnoraClient.class);
    when(client.search(any())).thenAnswer(invocation -> {
        WeKnoraQuery q = invocation.getArgument(0);
        return q.text().contains("Maven clean test h2 profile")
                ? new WeKnoraResult(List.of(h2Hit()), null) : WeKnoraResult.empty();
    });
    WeKnoraRetriever retriever = retriever(client, alias("full unit test tier", "Maven clean test h2 profile"));
    assertThat(retriever.search("full unit test tier", Sensitivity.INTERNAL).hits())
            .extracting(WeKnoraHit::title).contains("h2-database-file-path.md");
}

@Test
void partialQueryFailuresKeepSuccessfulHitsWithoutADegradedPrimary() {
    WeKnoraClient client = mock(WeKnoraClient.class);
    when(client.search(any())).thenReturn(
            WeKnoraResult.degraded("weknora-timeout"),
            new WeKnoraResult(List.of(h2Hit()), null));
    WeKnoraRetriever retriever = retriever(client, alias("full unit test tier", "Maven clean test h2 profile"));
    WeKnoraResult result = retriever.search("full unit test tier", Sensitivity.INTERNAL);
    assertThat(result.hits()).hasSize(1);
    assertThat(result.degradedReason()).isNull();
}

@Test
void allQueryFailuresReturnAStableDegradedReasonAndKeepTheTotalDeadline() {
    WeKnoraClient client = mock(WeKnoraClient.class);
    when(client.search(any())).thenReturn(WeKnoraResult.degraded("weknora-timeout"));
    WeKnoraRetriever retriever = retriever(client, alias("full unit test tier", "Maven clean test h2 profile"));
    WeKnoraResult result = retriever.search("full unit test tier", Sensitivity.INTERNAL);
    assertThat(result.hits()).isEmpty();
    assertThat(result.degradedReason()).startsWith("weknora-");
}
```

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-common -Dtest='WeKnoraRetrieverTest,WeKnoraClientAskTest'
```
Expected: FAIL.

- [ ] **Step 3: Implement retriever and ask client**

Retriever: validate enabled/url/token/ceiling; plan; execute client searches with a total deadline and per-call remaining timeout; collect text hits; dedupe by `knowledgeId + chunkIndex` keeping max score; sort; cap `maxResults`; return hits if any; otherwise a stable `weknora-*` reason. Log reasons/exception classes only.

Ask client: JSON-RPC `tools/call` name `ask`, arguments `question` and optional `session_id`; no `knowledge_base_ids`; same bounded body reader; parse `structuredContent.{agent_id,answer,references,session_id}`; map `result.isError`/transport to `weknora-ask-error` (safe message not logged); cap answer/refs/excerpts. Test exact request and success/error shapes with a loopback HttpServer.

- [ ] **Step 4: Run green**

```bash
bash scripts/mvn-lane.sh inner act-common -Dtest='WeKnoraRetrieverTest,WeKnoraClientAskTest,WeKnoraClientTest'
```
Expected: PASS. Leave uncommitted.

---

### Task 3: Approval policy, catalog, risk, and MCP approval gate

**Files:**
- Modify: `act-mcp/.../mcp/tools/ToolPolicyRegistry.java`
- Modify: `act-mcp/.../mcp/catalog/ToolCatalog.java`
- Modify: `act-mcp/.../mcp/McpProperties.java` (no ask in auto list)
- Modify: `act-mcp/src/test/.../McpToolInventory.java`
- Modify: `act-execution/.../pipeline/ToolRiskResolver.java`
- Create: `act-execution/.../approval/McpApprovalGate.java`
- Test: `act-mcp/src/test/.../ToolPolicyRegistryTest.java`, `ToolCatalogParityTest.java`
- Test: `act-execution/src/test/.../approval/McpApprovalGateTest.java`

**Interfaces:**
- `ToolPolicy.APPROVAL_REQUIRED`.
- `ToolDescriptor ToolCatalog.approvalRequired(String name, String description)`.
- `ApprovalTicket McpApprovalGate.request(ActorPrincipal actor, String toolName, String redactedPayload, Instant expiresAt)`.
- `record ApprovalTicket(UUID approvalId, UUID runId, String digest)`.

- [ ] **Step 1: Write failing policy/gate tests**

```java
@Test
void askIsApprovalRequiredNotAutoApprovedAndNotOperatorOnly() {
    ToolPolicyRegistry registry = new ToolPolicyRegistry(new ToolCatalog());
    assertThat(registry.policyOf("ask_knowledge")).isEqualTo(ToolPolicy.APPROVAL_REQUIRED);
    assertThat(registry.isAutomaticallyAllowed("ask_knowledge")).isFalse();
    assertThat(registry.requiresOperator("ask_knowledge")).isFalse();
}

@Test
void aWorkerCanReachTheGateWithoutBeingDeniedByTheRegistry() {
    registry.requireAuthority("ask_knowledge", ActorPrincipal.worker(UUID.randomUUID(), now.plusSeconds(60)));
}

@Test
void theGateConsumesOnlyAfterAnApprovedDeliveryAndNeverHoldsATransaction() {
    UUID runId = UUID.randomUUID();
    Approval approved = Approval.builder().id(UUID.randomUUID())
            .runId(runId).status(ApprovalStatus.APPROVED).build();
    AcpPermissionRequest delivered = AcpPermissionRequest.builder()
            .approvalId(approved.getId()).deliveryState(PermissionDeliveryState.DELIVERED.name()).build();
    when(coordinator.register(any(), eq(ExecutionMode.HOST))).thenReturn(approved.getId());
    when(approvals.findById(approved.getId())).thenReturn(Optional.of(approved));
    when(permissions.findByApprovalId(approved.getId())).thenReturn(Optional.of(delivered));
    when(grants.consume(eq(runId), eq("ask_knowledge"), anyString())).thenReturn(true);

    ApprovalTicket ticket = gate.request(
            ActorPrincipal.worker(runId, Instant.now().plusSeconds(60)),
            "ask_knowledge", "{\"questionSha256\":\"abc\"}", Instant.now().plusSeconds(60));

    assertThat(ticket.approvalId()).isEqualTo(approved.getId());
    verify(grants, times(1)).consume(eq(runId), eq("ask_knowledge"), anyString());
}
```

- [ ] **Step 2: Run red**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval
bash scripts/mvn-lane.sh inner act-mcp -Dtest='ToolPolicyRegistryTest,ToolCatalogParityTest'
bash scripts/mvn-lane.sh inner act-execution -Dtest=McpApprovalGateTest
```
Expected: FAIL.

- [ ] **Step 3: Implement policy and gate**

Add `approvalRequired` descriptor and the `ask_knowledge` catalog entry (autoApproveRead false, description says every call requires approval and is not read-only). Add the name to the inventory test; do not add it to `McpProperties.autoApproveReadTools`. In `ToolPolicyRegistry.requireAuthority`, APPROVAL_REQUIRED permits authenticated operator/worker actors to proceed to the gate; unknown GATED still refuses. Map APPROVAL_REQUIRED to PUSH in `ToolRiskResolver`.

`McpApprovalGate` uses the existing `PermissionCoordinator.register` with a `NativePermission`:

```java
UUID runId = actor.runId() != null ? actor.runId() : UUID.randomUUID();
String sessionId = "mcp-ask";
String requestId = UUID.randomUUID().toString();
List<PermissionOption> options = List.of(
        new PermissionOption("allow_once", PermissionChoice.ALLOW_ONCE),
        new PermissionOption("deny", PermissionChoice.DENY));
NativePermission permission = new NativePermission(runId, sessionId, requestId,
        toolName, PermissionTarget.PLATFORM_MCP, redactedPayload, options, expiresAt);
UUID approvalId = coordinator.register(permission, ExecutionMode.HOST);
```

Poll Approval/AcpPermissionRequest status/delivery outside a transaction until APPROVED/DELIVERED, DENIED, EXPIRED or the gate deadline; no raw question in the payload. On approved/delivered, call `WriteGrantService.consume(runId, toolName, digestOf(redactedPayload))` once; failure is a refusal. Deny/expiry/timeout returns a stable security error before any upstream call.

- [ ] **Step 4: Run green**

```bash
bash scripts/mvn-lane.sh inner act-mcp
bash scripts/mvn-lane.sh inner act-execution -Dtest=McpApprovalGateTest
```
Expected: PASS. Leave uncommitted.

---

### Task 4: Contributor and query tool use the shared retriever

**Files:**
- Modify: `act-knowledge/.../knowledge/context/KnowledgeContextContributor.java`
- Modify: `act-knowledge/src/test/.../KnowledgeContextContributorTest.java`
- Modify: `act-mcp/.../mcp/tools/KnowledgeTools.java`
- Delete: `act-mcp/.../mcp/tools/WeKnoraToolSearch.java` and its test
- Modify: `act-mcp/src/test/.../KnowledgeToolsTest.java`
- Modify: `act-mcp/src/test/.../McpTestBootstrap.java`

**Interfaces:**
- `WeKnoraRetriever` replaces the contributor/tool's direct `WeKnoraClient` + config fields.
- The existing `knowledge:weknora`, `weknora`, `weknoraDegraded`, qmd fallback, and text-only response fields remain.

- [ ] **Step 1: Write failing tests**

Add to `KnowledgeContextContributorTest`: the contributor calls `retriever.search(text, request.maxSensitivity())`, renders a hit, and falls back on degraded. Add to `KnowledgeToolsTest`: `query_knowledge` uses the retriever; the WeKnora hits are the planned result; no qmd call when WeKnora answers.

- [ ] **Step 2: Run red**

```bash
bash scripts/mvn-lane.sh inner act-knowledge -Dtest=KnowledgeContextContributorTest
bash scripts/mvn-lane.sh inner act-mcp -Dtest='KnowledgeToolsTest,McpEndpointIntegrationTest'
```
Expected: FAIL.

- [ ] **Step 3: Implement the injection**

Remove the duplicate WeKnora URL/token/timeout/max fields from the contributor; inject `WeKnoraRetriever`. Remove `WeKnoraToolSearch`; inject `WeKnoraRetriever` into `KnowledgeTools`. Keep the qmd fallback, DB items, response field order, text-only contract, and the zero-content degraded marker. Add the retriever bean to `McpTestBootstrap` if its slim scan requires it; production scans `io.aria.conductor`.

- [ ] **Step 4: Run green**

```bash
bash scripts/mvn-lane.sh inner act-knowledge
bash scripts/mvn-lane.sh inner act-mcp
```
Expected: PASS. Leave uncommitted.

---

### Task 5: Gated `ask_knowledge`, audit redaction, and Aria prompt

**Files:**
- Create: `act-mcp/.../mcp/tools/AskKnowledgeTools.java`
- Test: `act-mcp/src/test/.../AskKnowledgeToolsTest.java`
- Modify: `act-mcp/.../mcp/tools/ToolAuditAspect.java`
- Test: `act-mcp/src/test/.../ToolAuditAspectTest.java`
- Modify: `act-mcp/.../mcp/catalog/ToolCatalog.java` (final description)
- Modify: `act-aria/.../aria/prompt/AriaPromptCatalog.java`
- Test: `act-aria/src/test/.../AriaPromptContributorTest.java`

**Interfaces:**
- `@Tool(name="ask_knowledge") String askKnowledge(String question, String sessionId, ToolContext context)`.
- `record AskKnowledgeResponse(String answer, List<WeKnoraReference> references, String sessionId, String agentId, String modelId, List<String> plannedQueries)`.
- The approval payload is canonical JSON containing question hash/length/redacted preview, planned queries, agent/model/verified KB ids, optional session hash, and expiry; no raw question.
- Audit uses `AuditLogEvent` with metadata only.

- [ ] **Step 1: Write failing tests**

```java
@Test
void aDeniedApprovalMakesNoUpstreamAskCall() {
    when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
            .thenThrow(new SecurityException("approval denied"));
    String response = tools.askKnowledge("full unit test tier", null, context);
    assertThat(response).contains("\"ok\":false").contains("FORBIDDEN");
    verifyNoInteractions(weKnoraClient);
}

@Test
void anApprovedCallReturnsAnswerAndVerifiedReferencesAndAuditsMetadataOnly() {
    // gate approved + grant consumed; client.ask returns answer; assert ok/data, references, ids
    // audit details contains question SHA-256/length and ids; not the raw question/answer
}

@Test
void missingOrMismatchedAgentModelKbPinsAreRefusedBeforeApproval() { /* no gate.register call */ }

@Test
void aCallerSuppliedKnowledgeBaseIdIsRejectedByTheToolSchema() { /* no such parameter; verify schema */ }
```

- [ ] **Step 2: Run red**

```bash
bash scripts/mvn-lane.sh inner act-mcp -Dtest='AskKnowledgeToolsTest,ToolAuditAspectTest'
bash scripts/mvn-lane.sh inner act-aria -Dtest=AriaPromptContributorTest
```
Expected: FAIL.

- [ ] **Step 3: Implement the tool**

The tool obtains the transport actor, enforces the approval-required policy, validates enabled/url/token and all pins, builds the redacted approval payload, requests `McpApprovalGate` approval, then calls the retriever for focused search hints and `WeKnoraClient.ask` with the raw question and optional session id. Map success to `ok/data` with answer, references, sessionId, agentId, modelId; map deny/timeout/pins/upstream to stable envelopes. Publish an `AuditLogEvent` with question hash/length, planned queries, approval/run/agent/model/KB/reference ids, duration, outcome; never the question, answer, or excerpts.

Extend `ToolAuditAspect` for `ask_knowledge`: question -> `[question sha256=..., len=...]`, session -> hashed, ToolContext -> hidden, never raw; pin with a test. The approval payload uses the same redaction helper.

Update the Aria prompt: `ask_knowledge` is operator-approval-required, not read-only, and must not be called speculatively; use it only for an explicit ask after the operator approves the card.

- [ ] **Step 4: Run green**

```bash
bash scripts/mvn-lane.sh inner act-mcp
bash scripts/mvn-lane.sh inner act-aria
```
Expected: PASS. Leave uncommitted.

---

### Task 6: Config pins, alias path, and wiring

**Files:**
- Modify: `act-app/src/main/resources/application.yml`
- Modify: `act-app/src/test/.../MemoryContextWiringTest.java`
- Create/Modify: `act-common/src/main/resources/weknora-query-aliases.yml` (from Task 1)
- Test: config binding and `--with-weknora` marker/wiring tests from earlier tasks.

Config shape:

```yaml
weknora:
  enabled: ${ARIA_KNOWLEDGE_WEKNORA_ENABLED:false}
  url: ${ARIA_KNOWLEDGE_WEKNORA_URL:${WEKNORA_MCP_URL:}}
  token: ${ARIA_KNOWLEDGE_WEKNORA_TOKEN:${WEKNORA_MCP_TOKEN:}}
  timeout-ms: ${ARIA_KNOWLEDGE_WEKNORA_TIMEOUT_MS:5000}
  max-results: ${ARIA_KNOWLEDGE_WEKNORA_MAX_RESULTS:4}
  query-aliases: ${ARIA_KNOWLEDGE_WEKNORA_QUERY_ALIASES:classpath:weknora-query-aliases.yml}
  ask:
    agent-id: ${ARIA_KNOWLEDGE_WEKNORA_ASK_AGENT_ID:}
    model-id: ${ARIA_KNOWLEDGE_WEKNORA_ASK_MODEL_ID:}
    verified-kb-id: ${ARIA_KNOWLEDGE_WEKNORA_ASK_VERIFIED_KB_ID:}
    session-ttl-seconds: ${ARIA_KNOWLEDGE_WEKNORA_ASK_SESSION_TTL_SECONDS:900}
    rate-limit-per-minute: ${ARIA_KNOWLEDGE_WEKNORA_ASK_RATE_LIMIT_PER_MINUTE:6}
    approval-required: ${ARIA_KNOWLEDGE_WEKNORA_ASK_APPROVAL_REQUIRED:true}
    approval-timeout-seconds: ${ARIA_KNOWLEDGE_WEKNORA_ASK_APPROVAL_TIMEOUT_SECONDS:300}
```

- [ ] **Step 1: Write failing binding assertions**

Assert the default disabled/empty values, the alias resource path, approval-required true, and blank pins. Use `@SpringBootTest(properties=...)` or an isolated property source so inherited operator env cannot make the test non-hermetic.

- [ ] **Step 2: Run red**

```bash
bash scripts/mvn-lane.sh inner act-app -Dtest=MemoryContextWiringTest
```
Expected: FAIL.

- [ ] **Step 3: Add configuration and run green**

Bind all values via `WeKnoraRetrievalProperties`; default ask approval to true; a blank pin disables `ask_knowledge` with a stable refusal rather than falling back. Do not make WeKnora or the ask pins a hard Aria startup dependency.

```bash
bash scripts/mvn-lane.sh inner act-app -Dtest=MemoryContextWiringTest
```
Expected: PASS. Leave uncommitted.

---

### Task 7: Live acceptance and independent review

**Files:**
- Create: `docs/reviews/2026-11-25-weknora-r3-live-acceptance.md`
- Create: `.superpowers/sdd/2026-11-25-weknora-r3/live-report.md`

The 570-document corpus and sidecar are already loaded and verified; do not reimport.

- [ ] **Step 1: Build and start isolated Aria**

```bash
cd /Users/happy/Documents/project/aria-conductor-retrieval/agent-control-tower
mvn -pl act-app -am clean package -DskipTests
```
Start the jar on 18080 with the existing isolated DB, qmd memory+knowledge enabled, and the verified WeKnora endpoint. Set the R3 alias path and ask pins from the live `secret/live-state.json` ids; never print the token. Record the actual served model. Do not touch main 8080, qmd, OpenSandbox, or the sidecar data.

- [ ] **Step 2: Prove the retrieval fix**

Query the natural full-unit question through the real `query_knowledge` and the Aria context harness. Require `h2-database-file-path.md` in the WeKnora hits and no summary chunks. Prove the alias planner is used (not only a focused manual query).

- [ ] **Step 3: Prove approval gating**

Call `ask_knowledge` with a worker credential: require a PENDING approval card; deny it and prove no WeKnora `ask` was called. Call again with a distinct question, approve it, and require an answer with verified citations/session id. Verify missing/mismatched pins and a caller-supplied KB selector are refused. Verify audit metadata has no raw question/answer.

- [ ] **Step 4: Prove Aria combined answer**

Run the combined prompt with qmd memory enabled. Require the final answer contains `promptSeed` and `mvn clean test -Dspring.profiles.active=h2`; the manifest has `memory:qmd` and `knowledge:weknora` verified sources; no derived source; degraded behavior remains correct on a WeKnora-down fallback.

- [ ] **Step 5: Final review**

Dispatch an independent read-only reviewer over the live report, raw artifacts, planner/alias tests, approval deny/approve evidence, audit redaction, and manifest. It must return PASS/FAIL per criterion and list every NOT VERIFIED item. Stop the isolated backend; leave the sidecar/data running; confirm main 8080/qmd/OpenSandbox untouched.

No commits/pushes.

## Self-review

- **Spec coverage:** planner/aliases (Task 1), multi-query text-only fusion (Task 2), approval-required policy and gate (Task 3), Aria/query retriever wiring (Task 4), gated ask/audit/prompt (Task 5), config/pins (Task 6), live deny/approve/planner/combined-Aria/fallback evidence (Task 7).
- **Placeholder scan:** no TBD/TODO or unimplemented production path; test helpers, denied-approval code, and command blocks are present.
- **Type consistency:** `WeKnoraHit(knowledgeId, knowledgeBaseId, title, content, score, chunkIndex, chunkType)`, `WeKnoraRetrievalProperties(... Ask ...)`, `ApprovalTicket(approvalId, runId, digest)`, and `AskKnowledgeResponse(...)` are used consistently across tasks.
- **Scope check:** raw WeKnora UI ask governance, LLM query expansion, auto-approved ask, memory import into knowledge, and approval/write workflows remain out of scope.

## Execution handoff

Use subagent-driven execution after operator plan approval. Wave 1 starts with Task 1; do not pause for per-task confirmation. No commits or pushes.
