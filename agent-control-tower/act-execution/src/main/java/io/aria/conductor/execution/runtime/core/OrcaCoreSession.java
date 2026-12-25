package io.aria.conductor.execution.runtime.core;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.approval.PermissionReply;
import io.aria.conductor.execution.llm.LlmMessage;
import io.aria.conductor.execution.llm.LlmToolCall;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.ControlAck;
import io.aria.conductor.execution.runtime.ControlState;
import io.aria.conductor.execution.runtime.CoreAttachment;
import io.aria.conductor.execution.runtime.CoreEvent;
import io.aria.conductor.execution.runtime.CoreResult;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.CoreTask;
import io.aria.conductor.execution.runtime.UsageSnapshot;
import io.aria.conductor.execution.security.CredentialRedactor;
import io.aria.conductor.execution.telemetry.RunTelemetryService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * One live Orca turn backed by the split orca-runtime HTTP control API.
 *
 * <p>Each prompt posts the turn to {@code POST /api/v1/sessions}, polls
 * {@code GET /api/v1/sessions/:runId} until a terminal status, forwards every
 * observed tool call as {@code tool.call}/{@code tool.result} core events and
 * persists the structured rows into {@code tool_calls}. Usage is emitted as a
 * {@code usage} core event and returned as the turn's {@link UsageSnapshot}.
 * Provider keys and GitHub tokens travel only in the request body and are never
 * logged.
 */
public class OrcaCoreSession implements CoreSession {

    private static final Logger log = LoggerFactory.getLogger(OrcaCoreSession.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final int MAX_INLINE_ATTACHMENT_BYTES = 64 * 1024;
    private static final int MAX_POLLS_WITHOUT_DEADLINE = 500;
    private static final Duration MAX_WALL_CLOCK_WITHOUT_DEADLINE = Duration.ofHours(2);
    private static final Set<String> TEXT_ATTACHMENT_MIME_TYPES = Set.of(
            "application/json", "application/x-yaml", "application/yaml");
    private static final Set<String> TEXT_ATTACHMENT_EXTENSIONS = Set.of(
            ".txt", ".md", ".json", ".yaml", ".yml", ".csv", ".log");

    private final String sessionId;
    private final UUID runId;
    private final OrcaHttpClient client;
    private final OrcaProperties properties;
    private final OrcaHttpClient.LlmConfig llm;
    private final Map<String, String> env;
    private final String persistentFolder;
    private final String repoUrl;
    private final String baseBranch;
    private final ToolCallRepository toolCallRepository;
    private final String apiUrl;
    private final String workflowRunId;
    private final String nodeRunId;
    private final List<OrcaHttpClient.RemoteMcpServerConfig> remoteMcpServers;
    private final String orcaAgentId;
    private final String orcaModelId;
    private final String orcaEffort;
    private final String worktreeSelector;
    private final RunRepository runRepository;

    private final AtomicBoolean cancelled = new AtomicBoolean(false);
    private final Map<String, String> emittedStates = new ConcurrentHashMap<>();
    private final Map<String, Boolean> seenCalls = new ConcurrentHashMap<>();
    private String lastPersistedOrcaSessionId;

    public OrcaCoreSession(String sessionId, UUID runId, OrcaHttpClient client,
            OrcaProperties properties, OrcaHttpClient.LlmConfig llm, Map<String, String> env,
            String persistentFolder, String repoUrl, String baseBranch,
            ToolCallRepository toolCallRepository) {
        this(sessionId, runId, client, properties, llm, env, persistentFolder, repoUrl,
                baseBranch, toolCallRepository, null, null, null, List.of(),
                null, null, null, null);
    }

    public OrcaCoreSession(String sessionId, UUID runId, OrcaHttpClient client,
            OrcaProperties properties, OrcaHttpClient.LlmConfig llm, Map<String, String> env,
            String persistentFolder, String repoUrl, String baseBranch,
            ToolCallRepository toolCallRepository, String apiUrl,
            String workflowRunId, String nodeRunId) {
        this(sessionId, runId, client, properties, llm, env, persistentFolder, repoUrl,
                baseBranch, toolCallRepository, apiUrl, workflowRunId, nodeRunId, List.of(),
                null, null, null, null);
    }

    public OrcaCoreSession(String sessionId, UUID runId, OrcaHttpClient client,
            OrcaProperties properties, OrcaHttpClient.LlmConfig llm, Map<String, String> env,
            String persistentFolder, String repoUrl, String baseBranch,
            ToolCallRepository toolCallRepository, String apiUrl,
            String workflowRunId, String nodeRunId,
            List<OrcaHttpClient.RemoteMcpServerConfig> remoteMcpServers) {
        this(sessionId, runId, client, properties, llm, env, persistentFolder, repoUrl,
                baseBranch, toolCallRepository, apiUrl, workflowRunId, nodeRunId,
                remoteMcpServers, null, null, null, null);
    }

    public OrcaCoreSession(String sessionId, UUID runId, OrcaHttpClient client,
            OrcaProperties properties, OrcaHttpClient.LlmConfig llm, Map<String, String> env,
            String persistentFolder, String repoUrl, String baseBranch,
            ToolCallRepository toolCallRepository, String apiUrl,
            String workflowRunId, String nodeRunId,
            List<OrcaHttpClient.RemoteMcpServerConfig> remoteMcpServers,
            String orcaAgentId, String orcaModelId, String orcaEffort,
            String worktreeSelector) {
        this(sessionId, runId, client, properties, llm, env, persistentFolder, repoUrl,
                baseBranch, toolCallRepository, apiUrl, workflowRunId, nodeRunId,
                remoteMcpServers, orcaAgentId, orcaModelId, orcaEffort, worktreeSelector, null);
    }

    public OrcaCoreSession(String sessionId, UUID runId, OrcaHttpClient client,
            OrcaProperties properties, OrcaHttpClient.LlmConfig llm, Map<String, String> env,
            String persistentFolder, String repoUrl, String baseBranch,
            ToolCallRepository toolCallRepository, String apiUrl,
            String workflowRunId, String nodeRunId,
            List<OrcaHttpClient.RemoteMcpServerConfig> remoteMcpServers,
            String orcaAgentId, String orcaModelId, String orcaEffort,
            String worktreeSelector, RunRepository runRepository) {
        this.sessionId = sessionId;
        this.runId = runId;
        this.client = client;
        this.properties = properties == null ? new OrcaProperties() : properties;
        this.llm = llm;
        this.env = env == null ? Map.of() : Map.copyOf(env);
        this.persistentFolder = persistentFolder;
        this.repoUrl = repoUrl;
        this.baseBranch = baseBranch;
        this.toolCallRepository = toolCallRepository;
        this.apiUrl = blankToNull(apiUrl);
        this.workflowRunId = blankToNull(workflowRunId);
        this.nodeRunId = blankToNull(nodeRunId);
        this.remoteMcpServers = remoteMcpServers == null ? List.of() : List.copyOf(remoteMcpServers);
        this.orcaAgentId = blankToNull(orcaAgentId);
        this.orcaModelId = blankToNull(orcaModelId);
        this.orcaEffort = blankToNull(orcaEffort);
        this.worktreeSelector = blankToNull(worktreeSelector);
        this.runRepository = runRepository;
    }

    @Override
    public String sessionId() {
        return sessionId;
    }

    @Override
    public CompletionStage<CoreResult> prompt(CoreTask task, Consumer<CoreEvent> events) {
        return prompt(task, events, null);
    }

    @Override
    public CompletionStage<CoreResult> prompt(CoreTask task, Consumer<CoreEvent> events, Instant deadline) {
        try {
            return CompletableFuture.completedFuture(runTurn(task, events, deadline));
        } catch (TaskExecutionException e) {
            return CompletableFuture.failedFuture(e);
        } catch (RuntimeException e) {
            return CompletableFuture.failedFuture(new TaskExecutionException(
                    TaskExecutionException.Cause.PROVIDER_ERROR,
                    "Orca runtime turn failed: " + CredentialRedactor.redact(safeMessage(e)), e));
        }
    }

    private CoreResult runTurn(CoreTask task, Consumer<CoreEvent> events, Instant deadline) {
        if (cancelled.get()) {
            return new CoreResult(sessionId, "", usage(null), true, false);
        }
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId.toString(),
                blankToNull(persistentFolder),
                blankToNull(repoUrl),
                blankToNull(baseBranch),
                composePrompt(task),
                task == null ? null : task.systemPrompt(),
                blankToNull(properties.getMcpUrl()),
                llm,
                env,
                apiUrl,
                workflowRunId,
                nodeRunId,
                remoteMcpServers,
                attachmentPayloads(task),
                orcaAgentId,
                orcaModelId,
                orcaEffort,
                worktreeSelector);
        OrcaHttpClient.SessionResult current;
        try {
            current = client.startSession(request);
        } catch (RuntimeException e) {
            if (e instanceof TaskExecutionException taskFailure
                    && taskFailure.cause() == TaskExecutionException.Cause.TIMEOUT) {
                stopQuietly();
                deleteQuietly();
            }
            throw e;
        }
        persistOrcaSessionId(current);
        ingest(current, events);

        int polls = 0;
        Instant fallbackDeadline = deadline == null
                ? Instant.now().plus(MAX_WALL_CLOCK_WITHOUT_DEADLINE) : null;
        while (!current.terminal() && !cancelled.get()) {
            if (deadline != null && !Instant.now().isBefore(deadline)) {
                stopQuietly();
                throw new TaskExecutionException(TaskExecutionException.Cause.TIMEOUT,
                        "Orca run " + runId + " exceeded its turn deadline before completing");
            }
            if (deadline == null && (polls >= MAX_POLLS_WITHOUT_DEADLINE
                    || Instant.now().isAfter(fallbackDeadline))) {
                stopQuietly();
                throw new TaskExecutionException(TaskExecutionException.Cause.TIMEOUT,
                        "Orca run " + runId + " exceeded the fallback poll ceiling without a turn deadline");
            }
            sleepUntilNextPoll(deadline);
            if (cancelled.get()) {
                break;
            }
            current = client.getSession(runId.toString());
            persistOrcaSessionId(current);
            ingest(current, events);
            polls++;
        }

        if (cancelled.get() || current.cancelled()) {
            emitUsage(current, events);
            return new CoreResult(sessionId, safeText(current.outputText()), usage(current), true, false);
        }
        if (current.failed()) {
            emitUsage(current, events);
            String detail = current.errorMessage() == null || current.errorMessage().isBlank()
                    ? "Orca runtime run " + runId + " failed"
                    : CredentialRedactor.redact(current.errorMessage());
            throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR, detail);
        }
        emitUsage(current, events);
        return new CoreResult(sessionId, safeText(current.outputText()), usage(current), false, false);
    }

    private void persistOrcaSessionId(OrcaHttpClient.SessionResult result) {
        if (runRepository == null || result == null) {
            return;
        }
        String orcaSessionId = blankToNull(result.orcaSessionId());
        if (orcaSessionId == null || orcaSessionId.equals(lastPersistedOrcaSessionId)) {
            return;
        }
        try {
            runRepository.updateOrcaSessionId(runId, orcaSessionId, Instant.now());
            lastPersistedOrcaSessionId = orcaSessionId;
        } catch (RuntimeException e) {
            log.debug("Run {}: could not persist the Orca session id: {}", runId,
                    CredentialRedactor.redact(safeMessage(e)));
        }
    }

    private void sleepUntilNextPoll(Instant deadline) {
        Duration interval = properties.getPollInterval() == null
                ? Duration.ofMillis(500) : properties.getPollInterval();
        long sleepMillis = Math.max(1, interval.toMillis());
        if (deadline != null) {
            long remaining = Duration.between(Instant.now(), deadline).toMillis();
            if (remaining <= 0) {
                return;
            }
            sleepMillis = Math.min(sleepMillis, remaining);
        }
        try {
            Thread.sleep(sleepMillis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TaskExecutionException(TaskExecutionException.Cause.ABORTED,
                    "Orca turn for run " + runId + " was interrupted");
        }
    }

    private void stopQuietly() {
        try {
            client.stopSession(runId.toString());
        } catch (RuntimeException e) {
            log.debug("Run {}: stopping the Orca runtime session after a timeout failed: {}",
                    runId, CredentialRedactor.redact(safeMessage(e)));
        }
    }

    private void deleteQuietly() {
        try {
            client.deleteSession(runId.toString());
        } catch (RuntimeException e) {
            log.debug("Run {}: deleting the Orca runtime session after a timeout failed: {}",
                    runId, CredentialRedactor.redact(safeMessage(e)));
        }
    }

    private static String composePrompt(CoreTask task) {
        if (task == null) {
            return "";
        }
        StringBuilder prompt = new StringBuilder();
        for (LlmMessage message : task.history()) {
            if (message == null) {
                continue;
            }
            String role = message.role() == null || message.role().isBlank() ? "user" : message.role();
            if (message.content() != null && !message.content().isBlank()) {
                appendLine(prompt, role + ": " + message.content());
            }
            if (message.toolCalls() != null) {
                for (LlmToolCall toolCall : message.toolCalls()) {
                    if (toolCall != null) {
                        appendLine(prompt, role + " tool_call " + toolCall.name()
                                + " " + (toolCall.arguments() == null ? "{}" : toolCall.arguments()));
                    }
                }
            }
        }
        if (task.userPrompt() != null && !task.userPrompt().isBlank()) {
            appendLine(prompt, task.userPrompt());
        }
        appendAttachments(prompt, task);
        return prompt.toString();
    }

    private static void appendAttachments(StringBuilder prompt, CoreTask task) {
        if (task.attachments() == null || task.attachments().isEmpty()) {
            return;
        }
        for (int index = 0; index < task.attachments().size(); index++) {
            CoreAttachment attachment = task.attachments().get(index);
            if (attachment == null) {
                continue;
            }
            if (isTextAttachment(attachment)) {
                appendLine(prompt, "[Attachment: " + attachment.filename() + " ("
                        + attachment.mimeType() + ")]");
                byte[] bytes = attachment.bytes();
                int limit = Math.min(bytes.length, MAX_INLINE_ATTACHMENT_BYTES);
                appendLine(prompt, new String(bytes, 0, limit, StandardCharsets.UTF_8));
                if (bytes.length > MAX_INLINE_ATTACHMENT_BYTES) {
                    appendLine(prompt, "... [truncated: showing first "
                            + MAX_INLINE_ATTACHMENT_BYTES + " of " + bytes.length + " bytes]");
                }
                appendLine(prompt, "[/Attachment]");
            } else {
                byte[] bytes = attachment.bytes();
                appendLine(prompt, "[Attachment: " + attachment.filename() + " ("
                        + attachment.mimeType() + ", " + bytes.length + " bytes)"
                        + " — saved in workspace .aria-attachments/"
                        + sanitizeAttachmentFilename(attachment.filename(), index) + "]");
            }
        }
    }

    private static List<OrcaHttpClient.AttachmentPayload> attachmentPayloads(CoreTask task) {
        if (task == null || task.attachments() == null || task.attachments().isEmpty()) {
            return List.of();
        }
        List<OrcaHttpClient.AttachmentPayload> payloads = new ArrayList<>();
        for (CoreAttachment attachment : task.attachments()) {
            if (attachment == null) {
                continue;
            }
            payloads.add(new OrcaHttpClient.AttachmentPayload(
                    attachment.filename(),
                    attachment.mimeType(),
                    Base64.getEncoder().encodeToString(attachment.bytes())));
        }
        return List.copyOf(payloads);
    }

    private static boolean isTextAttachment(CoreAttachment attachment) {
        String mime = attachment.mimeType() == null
                ? "" : attachment.mimeType().trim().toLowerCase(Locale.ROOT);
        int semicolon = mime.indexOf(';');
        if (semicolon >= 0) {
            mime = mime.substring(0, semicolon).trim();
        }
        if (mime.startsWith("text/") || TEXT_ATTACHMENT_MIME_TYPES.contains(mime)) {
            return true;
        }
        String name = attachment.filename() == null
                ? "" : attachment.filename().toLowerCase(Locale.ROOT);
        int dot = name.lastIndexOf('.');
        String extension = dot < 0 ? "" : name.substring(dot);
        return TEXT_ATTACHMENT_EXTENSIONS.contains(extension);
    }

    static String sanitizeAttachmentFilename(String filename, int index) {
        String fallback = "attachment-" + (index + 1);
        if (filename == null) {
            return fallback;
        }
        String normalized = filename.replace('\\', '/');
        int slash = normalized.lastIndexOf('/');
        String base = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        base = base.trim().replaceAll("[^A-Za-z0-9._-]", "_");
        base = base.replaceAll("^\\.+", "");
        if (base.length() > 128) {
            base = base.substring(0, 128);
        }
        return base.isEmpty() ? fallback : base;
    }

    private static void appendLine(StringBuilder builder, String line) {
        if (builder.length() > 0) {
            builder.append('\n');
        }
        builder.append(line);
    }

    // ------------------------------------------------------------------ tool calls

    private void ingest(OrcaHttpClient.SessionResult result, Consumer<CoreEvent> events) {
        if (result == null || (toolCallRepository == null && events == null)) {
            return;
        }
        int index = 0;
        for (OrcaHttpClient.ToolCallData data : result.toolCalls()) {
            if (data == null) {
                index++;
                continue;
            }
            String callId = data.id() == null || data.id().isBlank()
                    ? "call-" + (index + 1) : data.id();
            String toolName = data.toolName() == null || data.toolName().isBlank()
                    ? "unknown" : data.toolName();
            String arguments = CredentialRedactor.redact(data.arguments());
            String callResult = CredentialRedactor.redact(data.result());
            String status = normalizeStatus(data.status(), callResult);
            String signature = status + "|" + nullSafe(arguments) + "|" + nullSafe(callResult);

            String previous = emittedStates.get(callId);
            boolean firstSeen = !seenCalls.containsKey(callId);
            boolean changed = previous == null || !previous.equals(signature);
            boolean terminal = isTerminalStatus(status);

            if (firstSeen) {
                seenCalls.put(callId, Boolean.TRUE);
            }
            if (changed) {
                if (firstSeen) {
                    ObjectNode payload = MAPPER.createObjectNode();
                    payload.put("toolCallId", callId);
                    payload.put("toolName", toolName);
                    if (arguments != null) {
                        payload.put("input", arguments);
                    }
                    emit(events, new CoreEvent("tool.call", runId, sessionId, null, writeJson(payload)));
                }
                if (terminal) {
                    ObjectNode payload = MAPPER.createObjectNode();
                    payload.put("toolCallId", callId);
                    payload.put("toolName", toolName);
                    payload.put("result", callResult == null ? "" : callResult);
                    payload.put("isError", "FAILED".equals(status) || "DENIED".equals(status));
                    emit(events, new CoreEvent("tool.result", runId, sessionId, null, writeJson(payload)));
                }
                emittedStates.put(callId, signature);
                persistToolCall(callId, toolName, arguments, callResult, status, data.createdAt());
            }
            index++;
        }
    }

    private void persistToolCall(String callId, String toolName, String arguments,
            String result, String status, Instant createdAt) {
        if (toolCallRepository == null) {
            return;
        }
        UUID rowId = RunTelemetryService.toolCallRowId(runId, callId);
        ToolCall call = null;
        try {
            Optional<ToolCall> existing = toolCallRepository.findById(rowId);
            call = existing == null ? null : existing.orElse(null);
        } catch (RuntimeException e) {
            log.debug("Run {}: could not read tool call row {} before update: {}",
                    runId, callId, CredentialRedactor.redact(safeMessage(e)));
        }
        if (call == null) {
            call = ToolCall.builder()
                    .id(rowId)
                    .runId(runId)
                    .toolName(toolName)
                    .createdAt(createdAt == null ? Instant.now() : createdAt)
                    .build();
        }
        call.setToolName(toolName);
        if (arguments != null) {
            call.setArguments(arguments);
        }
        if (result != null) {
            call.setResult(result);
        }
        ToolCallStatus mapped = mapToolStatus(status);
        call.setStatus(mapped);
        if (call.getCreatedAt() == null) {
            call.setCreatedAt(Instant.now());
        }
        if (mapped == ToolCallStatus.COMPLETED || mapped == ToolCallStatus.FAILED
                || mapped == ToolCallStatus.DENIED) {
            call.setLatencyMs((int) Math.max(0,
                    Duration.between(call.getCreatedAt(), Instant.now()).toMillis()));
        }
        try {
            toolCallRepository.save(call);
        } catch (RuntimeException e) {
            log.warn("Run {}: persisting tool call {} failed: {}",
                    runId, callId, CredentialRedactor.redact(safeMessage(e)));
        }
    }

    static String normalizeStatus(String raw, String result) {
        String status = raw == null ? "" : raw.trim().toUpperCase(Locale.ROOT);
        return switch (status) {
            case "COMPLETED", "COMPLETE", "SUCCESS", "SUCCEEDED", "DONE", "OK" -> "COMPLETED";
            case "FAILED", "FAILURE", "ERROR" -> "FAILED";
            case "DENIED", "REJECTED" -> "DENIED";
            case "CANCELLED", "CANCELED", "ABORTED" -> "CANCELLED";
            case "PENDING", "QUEUED" -> "PENDING";
            case "RUNNING", "EXECUTING", "IN_PROGRESS", "IN-PROGRESS", "STARTED" -> "RUNNING";
            default -> result != null && !result.isBlank() ? "COMPLETED" : "RUNNING";
        };
    }

    private static boolean isTerminalStatus(String status) {
        return "COMPLETED".equals(status) || "FAILED".equals(status)
                || "DENIED".equals(status) || "CANCELLED".equals(status);
    }

    private static ToolCallStatus mapToolStatus(String status) {
        return switch (status) {
            case "COMPLETED" -> ToolCallStatus.COMPLETED;
            case "FAILED", "CANCELLED" -> ToolCallStatus.FAILED;
            case "DENIED" -> ToolCallStatus.DENIED;
            case "PENDING" -> ToolCallStatus.PENDING;
            default -> ToolCallStatus.EXECUTING;
        };
    }

    // ------------------------------------------------------------------ usage

    private UsageSnapshot usage(OrcaHttpClient.SessionResult result) {
        OrcaHttpClient.TokenUsage tokenUsage = result == null ? null : result.tokenUsage();
        Long input = tokenUsage == null ? null : tokenUsage.inputTokens();
        Long output = tokenUsage == null ? null : tokenUsage.outputTokens();
        String model = tokenUsage != null && tokenUsage.model() != null && !tokenUsage.model().isBlank()
                ? tokenUsage.model()
                : (llm == null ? null : llm.model());
        if (input == null && output == null && model == null) {
            return null;
        }
        return new UsageSnapshot(input, output, null, model);
    }

    private void emitUsage(OrcaHttpClient.SessionResult result, Consumer<CoreEvent> events) {
        OrcaHttpClient.TokenUsage tokenUsage = result == null ? null : result.tokenUsage();
        if (tokenUsage == null || !tokenUsage.reported()) {
            return;
        }
        ObjectNode payload = MAPPER.createObjectNode();
        if (tokenUsage.inputTokens() != null) {
            payload.put("inputTokens", tokenUsage.inputTokens());
        }
        if (tokenUsage.outputTokens() != null) {
            payload.put("outputTokens", tokenUsage.outputTokens());
        }
        if (tokenUsage.totalTokens() != null) {
            payload.put("totalTokens", tokenUsage.totalTokens());
        }
        emit(events, new CoreEvent("usage", runId, sessionId, null, writeJson(payload)));
    }

    private void emit(Consumer<CoreEvent> events, CoreEvent event) {
        if (events == null) {
            return;
        }
        try {
            events.accept(event);
        } catch (RuntimeException e) {
            log.debug("Run {}: core event {} could not be delivered: {}",
                    runId, event.type(), CredentialRedactor.redact(safeMessage(e)));
        }
    }

    private static String writeJson(ObjectNode node) {
        try {
            return MAPPER.writeValueAsString(node);
        } catch (RuntimeException | com.fasterxml.jackson.core.JsonProcessingException e) {
            return "{}";
        }
    }

    private static String safeText(String value) {
        return value == null ? "" : value;
    }

    private static String safeMessage(Throwable error) {
        return error == null || error.getMessage() == null ? "" : error.getMessage();
    }

    private static String nullSafe(String value) {
        return value == null ? "" : value;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    // ------------------------------------------------------------------ control

    @Override
    public CompletionStage<ControlAck> pause(Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false));
    }

    @Override
    public CompletionStage<ControlAck> resume(Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false));
    }    @Override
    public CompletionStage<ControlAck> cancel(Instant deadline) {
        cancelled.set(true);
        boolean stopped = false;
        try {
            stopped = client.stopSession(runId.toString());
        } catch (RuntimeException e) {
            log.debug("Run {}: cooperative Orca session cancel failed: {}",
                    runId, CredentialRedactor.redact(safeMessage(e)));
        }
        return CompletableFuture.completedFuture(new ControlAck(ControlState.STOPPED, stopped));
    }

    @Override
    public CompletionStage<Void> decide(PermissionReply reply) {
        return CompletableFuture.completedFuture(null);
    }
}
