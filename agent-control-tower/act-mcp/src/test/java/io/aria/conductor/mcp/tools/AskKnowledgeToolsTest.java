package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.context.weknora.WeKnoraAliasLoader;
import io.aria.conductor.common.context.weknora.WeKnoraAnswer;
import io.aria.conductor.common.context.weknora.WeKnoraAskQuery;
import io.aria.conductor.common.context.weknora.WeKnoraAskResult;
import io.aria.conductor.common.context.weknora.WeKnoraClient;
import io.aria.conductor.common.context.weknora.WeKnoraHit;
import io.aria.conductor.common.context.weknora.WeKnoraQuery;
import io.aria.conductor.common.context.weknora.WeKnoraQueryPlanner;
import io.aria.conductor.common.context.weknora.WeKnoraReference;
import io.aria.conductor.common.context.weknora.WeKnoraResult;
import io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties;
import io.aria.conductor.common.context.weknora.WeKnoraRetriever;
import io.aria.conductor.common.event.AuditLogEvent;
import io.aria.conductor.common.security.ActorPrincipal;
import io.aria.conductor.execution.approval.McpApprovalGate;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.mcp.McpActorContext;
import io.aria.conductor.mcp.catalog.ToolCatalog;
import io.modelcontextprotocol.server.McpSyncServerExchange;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.mcp.McpToolUtils;
import org.springframework.ai.tool.annotation.Tool;

import java.lang.reflect.Method;
import java.lang.reflect.Parameter;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * R3 Task 5: the gated {@code ask_knowledge} tool.
 *
 * <p>Every assertion is about the boundary, not the answer text: a denied approval, an
 * unconfigured pin, a rate-limited actor and an unknown, expired or mismatched session all
 * refuse before the approval gate is even asked, and the approval payload, the audit event
 * and the log line never carry the raw question, answer or session id.
 *
 * <p>All secrets and questions here are synthetic; no real credential or corpus text is used.
 */
@ExtendWith(MockitoExtension.class)
class AskKnowledgeToolsTest {

    private static final String QUESTION = "How do I run the full unit test tier?";
    private static final String ANSWER_TEXT = "Run the Maven clean test command with the h2 profile.";
    private static final String RAW_SESSION = "synthetic-app-session-1";
    private static final String PINNED_AGENT = "synthetic-agent-pin";
    private static final String PINNED_MODEL = "synthetic-model-pin";
    private static final String PINNED_KB = "synthetic-kb-pin";
    private static final UUID RUN = UUID.fromString("00000000-0000-0000-0000-000000000501");
    private static final Instant NOW = Instant.parse("2026-11-25T00:00:00Z");

    @Mock WeKnoraClient weKnoraClient;
    @Mock WeKnoraQueryPlanner planner;
    @Mock McpApprovalGate approvalGate;
    @Mock org.springframework.context.ApplicationEventPublisher events;

    private MutableClock clock;
    private McpProperties mcpProperties;
    private WeKnoraRetrievalProperties properties;
    private WeKnoraRetriever retriever;
    private Map<String, AskKnowledgeTools.IssuedSession> sessions;
    private AskKnowledgeTools tools;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(NOW);
        mcpProperties = new McpProperties();
        properties = properties(ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 6, true));
        retriever = new WeKnoraRetriever(weKnoraClient, planner, properties);
        sessions = new ConcurrentHashMap<>();
        tools = new AskKnowledgeTools(weKnoraClient, retriever, planner, properties, approvalGate,
                new ToolPolicyRegistry(), mcpProperties, events, clock, sessions);
        lenient().when(planner.plan(anyString())).thenReturn(List.of(QUESTION));
        lenient().when(planner.aliasQueries(anyString())).thenReturn(List.of());
        // A verified search that finds a text passage is the clean result an ask proceeds on.
        lenient().when(weKnoraClient.search(any())).thenReturn(aHit());
    }

    @Test
    void aDeniedApprovalMakesNoUpstreamAskCall() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenThrow(new SecurityException("approval denied"));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false").contains("FORBIDDEN");
        // Approval-first: a denied decision makes no upstream call at all, including search.
        verifyNoInteractions(weKnoraClient);
    }

    @Test
    void anApprovedCallReturnsAnswerAndVerifiedReferencesAndAuditsMetadataOnly() {
        when(planner.plan(QUESTION)).thenReturn(List.of(QUESTION,
                "Maven clean test h2 profile", "full unit test tier"));
        when(planner.aliasQueries(QUESTION)).thenReturn(List.of("Maven clean test h2 profile"));
        UUID approvalId = UUID.randomUUID();
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(approvalId, RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT,
                List.of(new WeKnoraReference("doc-1", "h2-database-file-path.md", "chunk-1", 0.91,
                        "excerpt that must never be logged")),
                RAW_SESSION), null));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":true")
                .contains(ANSWER_TEXT)
                .contains("doc-1")
                .contains(RAW_SESSION)
                .contains(PINNED_AGENT)
                .contains(PINNED_MODEL);

        ArgumentCaptor<WeKnoraAskQuery> query = ArgumentCaptor.forClass(WeKnoraAskQuery.class);
        verify(weKnoraClient).ask(query.capture());
        // F2: the exact outbound question is the original plus the operator dictionary alias as
        // focused terms -- no planner-derived (normalized/stopword/sentence) form is appended.
        assertThat(query.getValue().question()).isEqualTo(QUESTION
                + "\n\nFocused verified-search terms: Maven clean test h2 profile");
        assertThat(query.getValue().sessionId()).isNull();
        assertThat(query.getValue().timeoutMillis()).isEqualTo(60_000L);

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(approvalGate).request(any(), eq("ask_knowledge"), payload.capture(), any());
        assertThat(payload.getValue())
                .as("the approval payload carries the question hash and length, never the question")
                .doesNotContain(QUESTION)
                .doesNotContain("full unit test tier")
                .contains("\"questionSha256\":\"" + sha256(QUESTION) + "\"")
                .contains("\"questionLength\":" + QUESTION.length())
                .containsOnlyOnce("Maven clean test h2 profile")
                .contains(PINNED_AGENT)
                .contains(PINNED_MODEL)
                .contains(PINNED_KB)
                .contains("\"expiresAt\"");

        ArgumentCaptor<org.springframework.context.ApplicationEvent> event =
                ArgumentCaptor.forClass(org.springframework.context.ApplicationEvent.class);
        verify(events).publishEvent(event.capture());
        AuditLogEvent audit = (AuditLogEvent) event.getValue();
        assertThat(audit.getEventType()).isEqualTo("MCP_ASK_KNOWLEDGE");
        assertThat(audit.getAction()).isEqualTo("ask_knowledge");
        assertThat(audit.getResourceId()).isEqualTo(approvalId.toString());
        assertThat(audit.getDetails())
                .as("audit carries metadata only")
                .doesNotContain(QUESTION)
                .doesNotContain(ANSWER_TEXT)
                .doesNotContain("excerpt that must never be logged")
                .doesNotContain(RAW_SESSION)
                .contains(sha256(QUESTION))
                .contains("\"questionLength\":" + QUESTION.length())
                .contains("doc-1")
                .contains(PINNED_AGENT)
                .contains(approvalId.toString())
                .contains("\"outcome\":\"ok\"");
        // The returned session is remembered for an approved follow-up.
        assertThat(sessions).containsKey(RAW_SESSION);
    }

    /**
     * C1 (Ruling 17): the approval payload and the audit row take their query hints from the alias
     * dictionary only. The real planner also emits a whitespace-normalized question, a
     * stopword-stripped form and sentence forms; none is a contiguous substring of a double-spaced
     * question, so a substring filter let the question through verbatim.
     */
    @Test
    void aDoubleSpacedQuestionLeaksNoPlannerFormIntoTheApprovalPayloadOrAudit() {
        WeKnoraQueryPlanner realPlanner = new WeKnoraQueryPlanner(new WeKnoraAliasLoader().rules());
        tools = new AskKnowledgeTools(weKnoraClient, retriever, realPlanner, properties, approvalGate,
                new ToolPolicyRegistry(), mcpProperties, events, clock, sessions);
        String question = "Is the  acme-prod bearer token rotated after the  14:32 outage? Does the "
                + "full unit test tier cover it?";
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT, List.of(), RAW_SESSION), null));

        assertThat(tools.askKnowledge(question, null, context(worker()))).contains("\"ok\":true");

        List<String> aliases = realPlanner.aliasQueries(question);
        assertThat(aliases).containsExactly("Maven clean test h2 profile");
        List<String> leakedForms = realPlanner.plan(question).stream()
                .filter(form -> !aliases.contains(form))
                .toList();
        assertThat(leakedForms).as("normalized, stopword and sentence forms").hasSize(3);

        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(approvalGate).request(any(), eq("ask_knowledge"), payload.capture(), any());
        assertThat(payload.getValue())
                .contains("\"plannedQueries\":[\"Maven clean test h2 profile\"]")
                .doesNotContain("acme-prod", "14:32", "outage", "bearer");
        for (String form : leakedForms) {
            assertThat(payload.getValue()).as("planner form in the approval payload")
                    .doesNotContain(form);
        }

        AuditLogEvent audit = singleAudit();
        assertThat(audit.getDetails())
                .contains("\"plannedQueries\":[\"Maven clean test h2 profile\"]")
                .doesNotContain("acme-prod", "14:32", "outage", "bearer");
        for (String form : leakedForms) {
            assertThat(audit.getDetails()).as("planner form in the audit row").doesNotContain(form);
        }

        // F2: the hint suffix carries the dictionary alias only. Every planner-derived form of
        // the question is absent from the exact bytes the pinned agent receives.
        ArgumentCaptor<WeKnoraAskQuery> ask = ArgumentCaptor.forClass(WeKnoraAskQuery.class);
        verify(weKnoraClient).ask(ask.capture());
        assertThat(ask.getValue().question()).isEqualTo(
                question + "\n\nFocused verified-search terms: Maven clean test h2 profile");
        for (String form : leakedForms) {
            assertThat(ask.getValue().question()).as("planner form as an upstream hint")
                    .doesNotContain(form);
        }
    }

    /**
     * Approval-first: once approved, a degraded verified search makes no ask call and the audit
     * row is attributed to that approval.
     */
    @Test
    void aDegradedVerifiedSearchMakesNoAskAfterApproval() {
        when(planner.plan(QUESTION)).thenReturn(List.of(QUESTION));
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.search(any())).thenReturn(WeKnoraResult.degraded("weknora-timeout"));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false").contains("WEKNORA_DEGRADED")
                .contains("weknora-timeout");
        verify(approvalGate).request(any(), eq("ask_knowledge"), anyString(), any());
        verify(weKnoraClient).search(any());
        verify(weKnoraClient, never()).ask(any());
        assertThat(singleAudit().getDetails()).contains("\"outcome\":\"degraded-search\"");
    }

    /**
     * Approval-first: a clean but empty verified search also makes no ask call after approval.
     */
    @Test
    void anEmptyVerifiedSearchMakesNoAskAfterApproval() {
        when(planner.plan(QUESTION)).thenReturn(List.of(QUESTION));
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.search(any())).thenReturn(WeKnoraResult.empty());

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false").contains("WEKNORA_DEGRADED")
                .contains("weknora-no-hits");
        verify(approvalGate).request(any(), eq("ask_knowledge"), anyString(), any());
        verify(weKnoraClient).search(any());
        verify(weKnoraClient, never()).ask(any());
        assertThat(singleAudit().getDetails()).contains("\"outcome\":\"degraded-search\"");
    }

    /**
     * Approval-first ordering: the operator decision precedes the verified search, and the ask
     * follows it. The hits only contribute a count to the audit row; their content reaches
     * neither the audit nor the answer envelope.
     */
    @Test
    void theApprovalPrecedesTheVerifiedSearchAndTheAsk() {
        when(planner.plan(QUESTION)).thenReturn(List.of(QUESTION));
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.search(any())).thenReturn(new WeKnoraResult(List.of(
                new WeKnoraHit("doc-1", PINNED_KB, "h2-database-file-path.md",
                        "retrieved chunk text that must never be logged", 0.87, 3, "text")), null));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT, List.of(), RAW_SESSION), null));

        assertThat(tools.askKnowledge(QUESTION, null, context(worker()))).contains("\"ok\":true");

        InOrder order = inOrder(weKnoraClient, approvalGate);
        order.verify(approvalGate).request(any(), eq("ask_knowledge"), anyString(), any());
        order.verify(weKnoraClient).search(any());
        order.verify(weKnoraClient).ask(any());

        ArgumentCaptor<WeKnoraQuery> search = ArgumentCaptor.forClass(WeKnoraQuery.class);
        verify(weKnoraClient).search(search.capture());
        assertThat(search.getValue().text()).isEqualTo(QUESTION);

        assertThat(singleAudit().getDetails())
                .contains("\"searchHits\":1")
                .doesNotContain("retrieved chunk text that must never be logged")
                .contains("\"outcome\":\"ok\"");
    }

    /**
     * I2: the approval document carries a bounded masked preview, the session retention policy and
     * the rate-limit state. The preview replaces every alphanumeric run, so no question word - and
     * therefore no token - reaches the operator card.
     */
    @Test
    void theApprovalDocumentCarriesAMaskedPreviewAndRetentionAndRateState() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT, List.of(), RAW_SESSION), null));

        tools.askKnowledge(QUESTION, null, context(worker()));

        String payload = lastApprovalPayload();
        assertThat(payload)
                .contains("\"questionPreview\":\"" + ToolRedaction.maskedPreview(QUESTION) + "\"")
                .contains("\"sessionTtlSeconds\":900")
                .contains("\"rateLimitPerMinute\":6")
                .contains("\"rateLimitRemaining\":5")
                .as("the preview is masked, so no question word reaches the document")
                .doesNotContain("How", "Maven", "unit", "tier");
        assertThat(payload.indexOf("\"questionPreview\""))
                .isLessThan(payload.indexOf("\"plannedQueries\""));
    }

    /**
     * I2: the grant is bound to the document's digest, so the same state must serialize to the same
     * bytes - no wall-clock read, no unordered collection and no per-call identifier inside it.
     */
    @Test
    void theApprovalDocumentIsByteDeterministicForTheSameState() {
        AskKnowledgeTools first = new AskKnowledgeTools(weKnoraClient, retriever, planner, properties,
                approvalGate, new ToolPolicyRegistry(), mcpProperties, events, clock, sessions);
        AskKnowledgeTools second = new AskKnowledgeTools(weKnoraClient, retriever, planner, properties,
                approvalGate, new ToolPolicyRegistry(), mcpProperties, events, clock, sessions);
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT, List.of(), RAW_SESSION), null));

        first.askKnowledge(QUESTION, null, context(worker()));
        second.askKnowledge(QUESTION, null, context(worker()));

        ArgumentCaptor<String> payloads = ArgumentCaptor.forClass(String.class);
        verify(approvalGate, times(2)).request(any(), eq("ask_knowledge"), payloads.capture(), any());
        assertThat(payloads.getAllValues().get(1)).isEqualTo(payloads.getAllValues().get(0));
    }

    @Test
    void missingOrMismatchedPinsAreRefusedBeforeApproval() {
        assertRefusedBeforeApproval(properties(ask("", PINNED_MODEL, PINNED_KB, 900, 6, true)));
        assertRefusedBeforeApproval(properties(ask(PINNED_AGENT, "", PINNED_KB, 900, 6, true)));
        assertRefusedBeforeApproval(properties(ask(PINNED_AGENT, PINNED_MODEL, "", 900, 6, true)));
        assertRefusedBeforeApproval(new WeKnoraRetrievalProperties(true, "", "synthetic-token",
                5_000, 4, WeKnoraRetrievalProperties.DEFAULT_QUERY_ALIASES,
                ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 6, true)));
        assertRefusedBeforeApproval(new WeKnoraRetrievalProperties(true, "https://weknora.example/mcp", "",
                5_000, 4, WeKnoraRetrievalProperties.DEFAULT_QUERY_ALIASES,
                ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 6, true)));
        assertRefusedBeforeApproval(new WeKnoraRetrievalProperties(false,
                "https://weknora.example/mcp", "synthetic-token", 5_000, 4,
                WeKnoraRetrievalProperties.DEFAULT_QUERY_ALIASES,
                ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 6, true)));
        // approvalRequired=false must not be an opt-out.
        assertRefusedBeforeApproval(properties(ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 6, false)));

        verifyNoInteractions(approvalGate, weKnoraClient);
    }

    @Test
    void aCallerSuppliedKnowledgeBaseIdIsRejectedByTheToolSchema() throws Exception {
        Method method = AskKnowledgeTools.class.getDeclaredMethod(
                "askKnowledge", String.class, String.class, ToolContext.class);
        List<String> names = Arrays.stream(method.getParameters()).map(Parameter::getName).toList();

        assertThat(names).containsExactly("question", "sessionId", "context");
        assertThat(names).noneMatch(name -> name.contains("knowledge_base") || name.equals("agentId")
                || name.equals("modelId") || name.equals("sessionOwner"));

        Tool annotation = method.getAnnotation(Tool.class);
        assertThat(annotation).isNotNull();
        assertThat(annotation.name()).isEqualTo("ask_knowledge");
        assertThat(annotation.description())
                .isEqualTo(new ToolCatalog().find("ask_knowledge").orElseThrow().description());
    }

    @Test
    void theRateLimitCountsDeniedAttemptsAndRefusesBeforeApproval() {
        properties = properties(ask(PINNED_AGENT, PINNED_MODEL, PINNED_KB, 900, 1, true));
        tools = new AskKnowledgeTools(weKnoraClient, retriever, planner, properties, approvalGate,
                new ToolPolicyRegistry(), mcpProperties, events, clock, sessions);
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenThrow(new SecurityException("approval denied"));

        assertThat(tools.askKnowledge(QUESTION, null, context(worker()))).contains("FORBIDDEN");
        assertThat(tools.askKnowledge(QUESTION, null, context(worker())))
                .contains("\"ok\":false").contains("RATE_LIMITED");
        verify(approvalGate, times(1)).request(any(), eq("ask_knowledge"), anyString(), any());
        // Approval-first: the denied attempt makes no upstream call; the rate-limited attempt
        // never reaches the gate either.
        verify(weKnoraClient, never()).search(any());
        verify(weKnoraClient, never()).ask(any());

        ArgumentCaptor<org.springframework.context.ApplicationEvent> event =
                ArgumentCaptor.forClass(org.springframework.context.ApplicationEvent.class);
        verify(events, times(2)).publishEvent(event.capture());
        List<AuditLogEvent> audits = event.getAllValues().stream()
                .map(AuditLogEvent.class::cast)
                .toList();
        assertThat(audits).extracting(AuditLogEvent::getDetails)
                .anySatisfy(details -> assertThat(details).contains("\"outcome\":\"forbidden\""))
                .anySatisfy(details -> assertThat(details).contains("\"outcome\":\"rate-limited\""));
        assertThat(audits).allSatisfy(audit ->
                assertThat(audit.getDetails()).doesNotContain(QUESTION));
    }

    @Test
    void anUnknownOrExpiredOrMismatchedSessionIsRefusedBeforeApproval() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, ANSWER_TEXT, List.of(), RAW_SESSION), null));

        assertThat(tools.askKnowledge(QUESTION, "never-issued", context(worker())))
                .contains("\"ok\":false").contains("SESSION_INVALID");
        verifyNoInteractions(weKnoraClient);

        // One approved call issues a session; after its TTL the follow-up is refused.
        assertThat(tools.askKnowledge(QUESTION, null, context(worker()))).contains("\"ok\":true");
        verify(weKnoraClient).ask(any());
        clock.advanceSeconds(901);
        assertThat(tools.askKnowledge("follow-up question", RAW_SESSION, context(worker())))
                .contains("\"ok\":false").contains("SESSION_INVALID");
        verify(approvalGate, times(1)).request(any(), eq("ask_knowledge"), anyString(), any());

        // A session issued for different pins is refused even while it is still fresh.
        sessions.put("pinned-elsewhere", new AskKnowledgeTools.IssuedSession(
                "another-agent", PINNED_MODEL, PINNED_KB, clock.instant().plusSeconds(60)));
        assertThat(tools.askKnowledge("follow-up question", "pinned-elsewhere", context(worker())))
                .contains("\"ok\":false").contains("SESSION_INVALID");
        verify(approvalGate, times(1)).request(any(), eq("ask_knowledge"), anyString(), any());
    }

    @Test
    void anAgentMismatchDiscardsTheAnswer() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                "another-agent", ANSWER_TEXT, List.of(), RAW_SESSION), null));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false").contains("AGENT_MISMATCH")
                .doesNotContain(ANSWER_TEXT);
        assertThat(sessions).doesNotContainKey(RAW_SESSION);
    }

    @Test
    void aDegradedAskReturnsAStableEnvelopeWithoutAnswerText() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(null, "weknora-ask-timeout"));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false")
                .contains("WEKNORA_DEGRADED")
                .contains("weknora-ask-timeout")
                .doesNotContain(ANSWER_TEXT);
    }

    @Test
    void aBlankAnswerIsRefused() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, "   ", List.of(), null), null));

        assertThat(tools.askKnowledge(QUESTION, null, context(worker())))
                .contains("\"ok\":false").contains("WEKNORA_DEGRADED");
    }

    /**
     * Live-report C4: WeKnora reports its own per-response output-cap sentinel as a non-blank
     * answer, which the platform would otherwise audit {@code ok} and return as an answer. The
     * fixed upstream prefix is refused as a degraded ask, audited as {@code model-output-cap}.
     */
    @Test
    void theUpstreamModelOutputCapSentinelIsRefusedAsADegradedAnswer() {
        when(approvalGate.request(any(), eq("ask_knowledge"), anyString(), any()))
                .thenReturn(new McpApprovalGate.ApprovalTicket(UUID.randomUUID(), RUN, "sha256:abc"));
        String sentinel = "Sorry, this answer hit the model's per-response output limit before any "
                + "text was produced. Try narrowing the question, or raise max_completion_tokens.";
        when(weKnoraClient.ask(any())).thenReturn(new WeKnoraAskResult(new WeKnoraAnswer(
                PINNED_AGENT, sentinel, List.of(), RAW_SESSION), null));

        String response = tools.askKnowledge(QUESTION, null, context(worker()));

        assertThat(response).contains("\"ok\":false").contains("WEKNORA_DEGRADED")
                .doesNotContain("Sorry, this answer hit");
        assertThat(singleAudit().getDetails()).contains("\"outcome\":\"model-output-cap\"");
        assertThat(sessions).doesNotContainKey(RAW_SESSION);
    }

    @Test
    void anUnauthenticatedCallIsForbiddenWithoutAnApproval() {
        String response = tools.askKnowledge(QUESTION, null, new ToolContext(Map.of()));

        assertThat(response).contains("\"ok\":false").contains("FORBIDDEN");
        verifyNoInteractions(approvalGate, weKnoraClient);
    }

    @Test
    void aBlankQuestionIsRefusedBeforeApproval() {
        assertThat(tools.askKnowledge("  ", null, context(worker())))
                .contains("\"ok\":false").contains("VALIDATION");
        verifyNoInteractions(approvalGate, weKnoraClient);
    }

    // ---- helpers ----

    /** The one audit event a single ask published. */
    private AuditLogEvent singleAudit() {
        ArgumentCaptor<org.springframework.context.ApplicationEvent> event =
                ArgumentCaptor.forClass(org.springframework.context.ApplicationEvent.class);
        verify(events).publishEvent(event.capture());
        return (AuditLogEvent) event.getValue();
    }

    /** The canonical document the gate was asked to decide on. */
    private String lastApprovalPayload() {
        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(approvalGate).request(any(), eq("ask_knowledge"), payload.capture(), any());
        return payload.getValue();
    }

    private void assertRefusedBeforeApproval(WeKnoraRetrievalProperties candidate) {
        AskKnowledgeTools candidateTools = new AskKnowledgeTools(weKnoraClient, retriever, planner,
                candidate, approvalGate, new ToolPolicyRegistry(), mcpProperties, events, clock,
                sessions);
        assertThat(candidateTools.askKnowledge(QUESTION, null, context(worker())))
                .as("pins/endpoint policy %s", candidate)
                .contains("\"ok\":false").contains("ASK_UNCONFIGURED");
    }

    private ActorPrincipal worker() {
        return ActorPrincipal.worker(RUN, NOW.plusSeconds(3_600));
    }

    /** A clean, non-empty verified result: the ask proceeds on any returned text passage. */
    private static WeKnoraResult aHit() {
        return new WeKnoraResult(List.of(new WeKnoraHit("synthetic-doc", PINNED_KB,
                "synthetic-passage.md", "synthetic passage text", 0.75, 0, "text")), null);
    }

    private static ToolContext context(ActorPrincipal actor) {
        McpSyncServerExchange exchange = org.mockito.Mockito.mock(McpSyncServerExchange.class);
        when(exchange.transportContext()).thenReturn(McpActorContext.transportContext(actor));
        return new ToolContext(Map.of(McpToolUtils.TOOL_CONTEXT_MCP_EXCHANGE_KEY, exchange));
    }

    private static WeKnoraRetrievalProperties properties(WeKnoraRetrievalProperties.Ask ask) {
        return new WeKnoraRetrievalProperties(true, "https://weknora.example/mcp", "synthetic-token",
                5_000, 4, WeKnoraRetrievalProperties.DEFAULT_QUERY_ALIASES, ask);
    }

    private static WeKnoraRetrievalProperties.Ask ask(String agentId, String modelId, String kbId,
                                                      long ttl, int rateLimit, boolean approvalRequired) {
        return new WeKnoraRetrievalProperties.Ask(agentId, modelId, kbId, ttl, rateLimit,
                approvalRequired, 300);
    }

    /** The hex SHA-256 the tool must print, computed independently of the production helper. */
    private static String sha256(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >> 4) & 0xF, 16))
                        .append(Character.forDigit(b & 0xF, 16));
            }
            return hex.toString();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        private MutableClock(Instant now) {
            this.now = now;
        }

        void advanceSeconds(long seconds) {
            now = now.plusSeconds(seconds);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
