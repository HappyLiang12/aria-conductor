package io.aria.conductor.aria.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.aria.dto.AriaChatRequest;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.aria.intent.IntentClassifier;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunErrorText;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.model.SkillContext;
import io.aria.conductor.common.service.SkillContextProvider;
import io.aria.conductor.execution.engine.AgentLoopEngine;
import static io.aria.conductor.execution.engine.AgentLoopEngine.parseMaxIterationsFromConfig;
import io.aria.conductor.execution.llm.LlmMessage;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;

/**
 * The Aria chat turn: creates a Run and streams its progress over SSE.
 *
 * <p>Acts as a thin bridge: creates a Run, then delegates execution to
 * {@link AgentLoopEngine#startRunStream(UUID, SseEmitter, List, String)}.
 * The engine emits SSE events directly into the provided emitter.
 *
 * <p>This adapter owns no prompt: the managed Aria policy comes from
 * {@code AriaPromptContributor}. The only system text it sends is the active
 * slash-command skill, which the engine lifts into {@code ContextRequest.clientPolicy}
 * (P1/P2/P5). Server-side history is loaded by the engine from the run's
 * conversation id; the client history is only the streaming fallback.
 */
@Slf4j
@Service
public class AriaStreamService {

    private static final UUID ARIA_AGENT_ID = AriaConstants.ARIA_AGENT_ID;
    private static final ObjectMapper OBJECT_MAPPER = new ObjectMapper();

    private final AgentLoopEngine agentLoopEngine;
    private final AgentRepository agentRepository;
    private final RunRepository runRepository;
    private final IntentClassifier intentClassifier;
    private final SkillContextProvider skillContextProvider;

    public AriaStreamService(AgentLoopEngine agentLoopEngine,
                             AgentRepository agentRepository,
                             RunRepository runRepository,
                             IntentClassifier intentClassifier,
                             SkillContextProvider skillContextProvider) {
        this.agentLoopEngine = agentLoopEngine;
        this.agentRepository = agentRepository;
        this.runRepository = runRepository;
        this.intentClassifier = intentClassifier;
        this.skillContextProvider = skillContextProvider;
    }

    public void streamChat(AriaChatRequest request, SseEmitter emitter) {
        streamChat(request, new AriaChatAttachmentValidator.Validated(List.of(), ""), emitter);
    }

    public void streamChat(AriaChatRequest request,
                           AriaChatAttachmentValidator.Validated attachments,
                           SseEmitter emitter) {
        emitter.onTimeout(() -> {
            log.warn("Aria SSE stream timed out");
            sendErrorSilent(emitter, errorPayloadJson("stream timed out", null, null));
            emitter.complete();
        });
        emitter.onError(t -> log.warn("Aria SSE stream error: {}", t.getMessage()));

        Run run = null;
        try {
            String conversationId = request.getConversationId() != null
                    ? request.getConversationId()
                    : (request.getSessionId() != null ? request.getSessionId() : UUID.randomUUID().toString());
            String intent = intentClassifier.classify(request.getMessage());
            log.info("Aria stream chat: conversationId={}, intent={}, messageLength={}",
                    conversationId, intent, request.getMessage().length());

            Agent aria = agentRepository.findById(ARIA_AGENT_ID)
                    .orElseThrow(() -> new IllegalStateException(
                            "Aria agent not found"));

            int maxIterations = parseMaxIterationsFromConfig(aria, 0);

            run = Run.builder()
                    .agentId(ARIA_AGENT_ID)
                    .promptSeed(seed(request.getMessage(), attachments.summary()))
                    .maxIterations(maxIterations)
                    .status(RunStatus.PENDING)
                    .conversationId(conversationId)
                    .approvalMode(request.getApprovalMode())
                    .build();
            run = runRepository.save(run);

            List<LlmMessage> contextMessages = buildPriorContext(request);

            agentLoopEngine.startRunStream(run.getId(), emitter, contextMessages, intent, attachments.parts());

        } catch (Exception ex) {
            log.warn("Aria stream chat failed to start: {}", ex.getMessage(), ex);
            // Mark the pre-saved Run as FAILED so it doesn't stay orphaned
            if (run != null) {
                try {
                    run.setStatus(RunStatus.FAILED);
                    run.setErrorMessage(RunErrorText.bound("Stream startup failed: " + ex.getMessage()));
                    runRepository.save(run);
                } catch (Exception ignored) { /* best-effort */ }
            }
            // A persisted run makes this a failed TURN: the error event carries the run
            // id and reason so the client can tell it apart from a transport error.
            sendErrorSilent(emitter, errorPayloadJson(
                    "Aria streaming failed: " + ex.getMessage(), run, ex.getMessage()));
            try { emitter.complete(); } catch (Exception ignored) {}
        }
    }

    /**
     * The turns that precede the current request, in order: at most one client-policy
     * system message for an active skill, then the client's history. The current
     * request itself is the run's prompt seed -- the engine persists it as the run's
     * first timeline row and passes it to the model, so including it here as well
     * would duplicate it in both the messages and the conversation timeline.
     */
    private List<LlmMessage> buildPriorContext(AriaChatRequest request) {
        List<LlmMessage> messages = new ArrayList<>();

        String directive = resolveSkillDirective(request.getSkillId());
        if (!directive.isBlank()) {
            messages.add(LlmMessage.system(directive));
        }

        List<AriaChatRequest.ChatMessage> clientHistory = request.getHistory();
        if (clientHistory != null && !clientHistory.isEmpty()) {
            for (AriaChatRequest.ChatMessage m : clientHistory) {
                if (m == null || m.getContent() == null || m.getContent().isBlank()) continue;
                String role = m.getRole() == null ? "" : m.getRole();
                if ("user".equalsIgnoreCase(role)) {
                    messages.add(LlmMessage.user(m.getContent()));
                } else if ("assistant".equalsIgnoreCase(role)) {
                    messages.add(LlmMessage.assistant(m.getContent()));
                }
            }
        }

        return messages;
    }

    /**
     * Resolve a slash-command skillId into a client-policy system directive.
     * Returns "" when absent, unknown, disabled, non-SKILL stage, or template-less.
     * Governance is delegated to SkillContextProvider — never throws into the stream.
     */
    private String resolveSkillDirective(String skillId) {
        if (skillId == null || skillId.isBlank()) return "";
        try {
            return skillContextProvider.getEnabledSkillsByIds(List.of(skillId)).stream()
                    .findFirst()
                    .map(s -> "## Active Skill: " + s.name() + "\n" + s.template())
                    .orElseGet(() -> {
                        log.warn("Skill {} not injectable (unknown/disabled/non-SKILL/no template)", skillId);
                        return "";
                    });
        } catch (Exception e) {
            log.warn("Skill lookup failed for {}: {}", skillId, e.getMessage());
            return "";
        }
    }

    /**
     * JSON payload of the terminal SSE {@code error} event.
     *
     * <p>When {@code failedRun} is a persisted run the error reports a failed TURN: the
     * legacy {@code message} key is kept and {@code turnFailed}/{@code runId}/{@code reason}
     * are added so the client can distinguish a turn failure from a transport error.
     * Otherwise the payload keeps the legacy {@code {"message": ...}} shape.
     *
     * <p>{@code reason} is the run's error message, falling back to {@code causeMessage}
     * when the run recorded none, then to the shared {@link RunFailureReason} wording when
     * neither is usable — so the live telling and the restored one agree.
     */
    static String errorPayloadJson(String message, Run failedRun, String causeMessage) {
        LinkedHashMap<String, Object> payload = new LinkedHashMap<>();
        payload.put("message", message == null ? "unknown error" : message);
        if (failedRun != null && failedRun.getId() != null) {
            String source = failedRun.getErrorMessage();
            if (source == null || source.isBlank()) {
                source = causeMessage;
            }
            payload.put("turnFailed", true);
            payload.put("runId", failedRun.getId().toString());
            payload.put("reason", RunFailureReason.clip(source));
        }
        try {
            return OBJECT_MAPPER.writeValueAsString(payload);
        } catch (JsonProcessingException e) {
            // Serializing plain strings cannot realistically fail; fall back to the legacy
            // literal rather than dropping the terminal error event.
            return "{\"message\":\"unknown error\"}";
        }
    }

    private void sendErrorSilent(SseEmitter emitter, String json) {
        try {
            emitter.send(SseEmitter.event().name("error").data(json));
        } catch (Exception ignored) {
            // best-effort
        }
    }

    /** The operator's text plus the attachment summary; the summary is the only persisted trace. */
    private static String seed(String message, String summary) {
        return summary == null || summary.isBlank() ? message : message + "\n\n" + summary;
    }
}
