package io.aria.conductor.aria.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.aria.dto.ScheduledJobDto;
import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.ScheduledJob;
import io.aria.conductor.common.port.SchedulerPort;
import io.aria.conductor.common.port.WorkflowTriggerPort;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

@Service
public class ScheduledJobService {

    private static final Logger log = LoggerFactory.getLogger(ScheduledJobService.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    public static final String TARGET_NOTIFICATION = "NOTIFICATION";
    public static final String TARGET_WORKFLOW = "WORKFLOW";
    public static final String TRIGGER_SCHEDULED = "SCHEDULED";

    private static final Map<String, String> CRON_MACROS = Map.of(
            "@hourly", "0 0 * * * *",
            "@daily", "0 0 0 * * *",
            "@midnight", "0 0 0 * * *",
            "@weekly", "0 0 0 * * SUN",
            "@monthly", "0 0 0 1 * *");

    private final ScheduledJobRepository jobRepository;
    private final SchedulerPort schedulerPort;
    private final NotificationService notificationService;
    private final WorkflowTriggerPort workflowTriggerPort;

    public ScheduledJobService(ScheduledJobRepository jobRepository,
                               SchedulerPort schedulerPort,
                               NotificationService notificationService,
                               WorkflowTriggerPort workflowTriggerPort) {
        this.jobRepository = jobRepository;
        this.schedulerPort = schedulerPort;
        this.notificationService = notificationService;
        this.workflowTriggerPort = workflowTriggerPort;
    }

    @Transactional
    public ScheduledJobDto create(ScheduledJobDto input) {
        String targetType = normalizeTargetType(input.targetType());
        String workflowSlug = trimToNull(input.workflowSlug());
        String workflowInputsJson = trimToNull(input.workflowInputsJson());
        if (TARGET_WORKFLOW.equals(targetType)) {
            if (workflowSlug == null) {
                throw new IllegalArgumentException(
                        "workflowSlug is required when targetType is WORKFLOW");
            }
            if (workflowInputsJson != null) {
                parseWorkflowInputs(workflowInputsJson);
            }
        } else {
            workflowSlug = null;
            workflowInputsJson = null;
        }

        Instant now = Instant.now();
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId(UUID.randomUUID().toString());
        entity.setScheduleType(input.scheduleType());
        entity.setCategory(input.category());
        entity.setTitle(input.title());
        entity.setScheduleExpression(input.scheduleExpression());
        entity.setNotificationTitle(input.notificationTitle());
        entity.setNotificationBody(input.notificationBody());
        entity.setTargetType(targetType);
        entity.setWorkflowSlug(workflowSlug);
        entity.setWorkflowInputsJson(workflowInputsJson);
        entity.setStatus("ACTIVE");
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        Instant nextFireAt = computeNextFireAt(input.scheduleType(), input.scheduleExpression(), now);
        if (nextFireAt == null) {
            if ("ONE_SHOT".equalsIgnoreCase(input.scheduleType())) {
                throw new IllegalArgumentException(
                        "One-shot schedule must be a valid future ISO-8601 timestamp (e.g. 2027-01-01T09:00:00Z)");
            }
            throw new IllegalArgumentException("Invalid cron expression: \"" + input.scheduleExpression() + "\"");
        }
        entity.setNextFireAt(nextFireAt);
        ScheduledJobEntity saved = jobRepository.save(entity);

        schedulerPort.schedule(toScheduledJob(saved));
        return toDto(saved);
    }

    @Transactional
    public ScheduledJobDto pause(String id) {
        ScheduledJobEntity entity = jobRepository.findById(id)
                .orElseThrow(() -> notFound(id));
        entity.setStatus("PAUSED");
        entity.setNextFireAt(null);
        entity.setUpdatedAt(Instant.now());
        ScheduledJobEntity saved = jobRepository.save(entity);
        schedulerPort.pause(id);
        return toDto(saved);
    }

    @Transactional
    public ScheduledJobDto resume(String id) {
        ScheduledJobEntity entity = jobRepository.findById(id)
                .orElseThrow(() -> notFound(id));
        Instant now = Instant.now();
        // Resolve the next fire BEFORE mutating: a resume that cannot schedule
        // (expired/malformed one-shot, invalid cron) must leave the paused row
        // untouched -- the refusal is a rollback, not a half-applied ACTIVE status.
        Instant nextFireAt = computeNextFireAt(entity.getScheduleType(), entity.getScheduleExpression(), now);
        if (nextFireAt == null) {
            if ("ONE_SHOT".equalsIgnoreCase(entity.getScheduleType())) {
                throw new IllegalArgumentException(
                        "One-shot schedule must be a valid future ISO-8601 timestamp (e.g. 2027-01-01T09:00:00Z)");
            }
            throw new IllegalArgumentException("Invalid cron expression: \"" + entity.getScheduleExpression() + "\"");
        }
        entity.setStatus("ACTIVE");
        entity.setNextFireAt(nextFireAt);
        entity.setUpdatedAt(now);
        ScheduledJobEntity saved = jobRepository.save(entity);
        schedulerPort.resume(id);
        return toDto(saved);
    }

    @Transactional
    public void delete(String id) {
        schedulerPort.cancel(id);
        jobRepository.deleteById(id);
    }

    @Transactional
    public ScheduledJobDto update(String id, ScheduledJobDto input) {
        ScheduledJobEntity entity = jobRepository.findById(id)
                .orElseThrow(() -> notFound(id));

        String currentTarget = entity.getTargetType() == null || entity.getTargetType().isBlank()
                ? TARGET_NOTIFICATION : normalizeTargetType(entity.getTargetType());
        String targetType = input.targetType() != null
                ? normalizeTargetType(input.targetType()) : currentTarget;
        String workflowSlug = input.workflowSlug() != null
                ? trimToNull(input.workflowSlug()) : trimToNull(entity.getWorkflowSlug());
        String workflowInputsJson = input.workflowInputsJson() != null
                ? trimToNull(input.workflowInputsJson()) : trimToNull(entity.getWorkflowInputsJson());
        if (TARGET_WORKFLOW.equals(targetType)) {
            if (workflowSlug == null) {
                throw new IllegalArgumentException(
                        "workflowSlug is required when targetType is WORKFLOW");
            }
            if (workflowInputsJson != null) {
                parseWorkflowInputs(workflowInputsJson);
            }
        } else {
            workflowSlug = null;
            workflowInputsJson = null;
        }

        if (input.scheduleType() != null) entity.setScheduleType(input.scheduleType());
        if (input.category() != null) entity.setCategory(input.category());
        if (input.title() != null) entity.setTitle(input.title());
        if (input.scheduleExpression() != null) entity.setScheduleExpression(input.scheduleExpression());
        if (input.notificationTitle() != null) entity.setNotificationTitle(input.notificationTitle());
        if (input.notificationBody() != null) entity.setNotificationBody(input.notificationBody());
        entity.setTargetType(targetType);
        entity.setWorkflowSlug(workflowSlug);
        entity.setWorkflowInputsJson(workflowInputsJson);
        Instant now = Instant.now();
        entity.setUpdatedAt(now);
        // A paused job keeps no next fire; an active one recomputes from the
        // (possibly changed) expression so the listing never shows a stale time.
        if ("ACTIVE".equals(entity.getStatus())) {
            Instant nextFireAt = computeNextFireAt(entity.getScheduleType(), entity.getScheduleExpression(), now);
            if (nextFireAt == null) {
                throw new IllegalArgumentException("Invalid schedule expression: \"" + entity.getScheduleExpression() + "\"");
            }
            entity.setNextFireAt(nextFireAt);
        } else {
            entity.setNextFireAt(null);
        }
        ScheduledJobEntity saved = jobRepository.save(entity);

        schedulerPort.cancel(id);
        if ("ACTIVE".equals(saved.getStatus())) {
            schedulerPort.schedule(toScheduledJob(saved));
        }
        return toDto(saved);
    }

    @Transactional
    public void onFire(String id) {
        trigger(id);
    }

    /**
     * Triggers an existing job immediately on demand and returns its execution
     * outcome as JSON-ready data.
     */
    @Transactional
    public Map<String, Object> triggerNow(String id) {
        return trigger(id);
    }

    private Map<String, Object> trigger(String id) {
        ScheduledJobEntity entity = jobRepository.findById(id)
                .orElseThrow(() -> notFound(id));
        Instant now = Instant.now();
        entity.setLastFiredAt(now);
        if ("ONE_SHOT".equalsIgnoreCase(entity.getScheduleType())) {
            entity.setStatus("COMPLETED");
            entity.setNextFireAt(null);
        }
        entity.setUpdatedAt(now);
        jobRepository.save(entity);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("jobId", id);
        result.put("firedAt", now);
        String targetType = entity.getTargetType() == null || entity.getTargetType().isBlank()
                ? TARGET_NOTIFICATION : entity.getTargetType();
        result.put("targetType", targetType);

        if (TARGET_WORKFLOW.equalsIgnoreCase(targetType)) {
            WorkflowTriggerOutcome outcome = triggerWorkflow(entity);
            result.put("status", outcome.success() ? "TRIGGERED" : "FAILED");
            if (outcome.runId() != null) {
                result.put("runId", outcome.runId());
            }
            if (outcome.reason() != null) {
                result.put("error", outcome.reason());
            }
            return result;
        }
        var notification = notificationService.create(categoryOf(entity),
                entity.getNotificationTitle(),
                entity.getNotificationBody(),
                "JOB", id, id);
        result.put("status", "TRIGGERED");
        if (notification != null && notification.id() != null) {
            result.put("notificationId", notification.id());
        }
        return result;
    }

    private WorkflowTriggerOutcome triggerWorkflow(ScheduledJobEntity entity) {
        String slug = trimToNull(entity.getWorkflowSlug());
        String category = categoryOf(entity);
        if (slug == null) {
            notifyWorkflowFailure(entity, category, "(missing workflow slug)", null);
            return new WorkflowTriggerOutcome(false, null, "missing workflow slug");
        }
        Map<String, Object> inputs;
        try {
            inputs = parseWorkflowInputs(entity.getWorkflowInputsJson());
        } catch (IllegalArgumentException e) {
            notifyWorkflowFailure(entity, category, slug, e.getMessage());
            return new WorkflowTriggerOutcome(false, null, e.getMessage());
        }
        if (workflowTriggerPort == null) {
            String reason = "workflow trigger port is not configured";
            notifyWorkflowFailure(entity, category, slug, reason);
            return new WorkflowTriggerOutcome(false, null, reason);
        }
        try {
            String runId = workflowTriggerPort.triggerWorkflow(slug, inputs, TRIGGER_SCHEDULED,
                    entity.getTitle());
            String title = nonBlank(entity.getNotificationTitle())
                    ? entity.getNotificationTitle() : "Workflow started: " + slug;
            String detail = "Workflow '" + slug + "' started (run " + runId + ")";
            String body = nonBlank(entity.getNotificationBody())
                    ? entity.getNotificationBody() + "\n" + detail : detail;
            notificationService.create(category, title, body, "JOB", entity.getId(), entity.getId());
            return new WorkflowTriggerOutcome(true, runId, null);
        } catch (RuntimeException e) {
            log.warn("Scheduled job {} failed to trigger workflow {}: {}",
                    entity.getId(), slug, e.getClass().getSimpleName());
            notifyWorkflowFailure(entity, category, slug, safeMessage(e));
            return new WorkflowTriggerOutcome(false, null, safeMessage(e));
        }
    }

    private record WorkflowTriggerOutcome(boolean success, String runId, String reason) {
    }

    private void notifyWorkflowFailure(ScheduledJobEntity entity, String category,
                                       String slug, String reason) {
        String title = "Workflow trigger failed: " + slug;
        String body = reason == null || reason.isBlank()
                ? "Workflow '" + slug + "' could not be started by scheduled job '" + entity.getTitle() + "'."
                : "Workflow '" + slug + "' could not be started: " + reason;
        notificationService.create(category, title, body, "JOB", entity.getId(), entity.getId());
    }

    public List<ScheduledJobDto> list(String category, String status) {
        if (category != null && status != null) {
            return jobRepository.findByCategoryAndStatus(category, status).stream()
                    .map(this::toDto).toList();
        } else if (category != null) {
            return jobRepository.findByCategory(category).stream()
                    .map(this::toDto).toList();
        } else if (status != null) {
            return jobRepository.findByStatus(status).stream()
                    .map(this::toDto).toList();
        }
        return jobRepository.findAll().stream().map(this::toDto).toList();
    }

    /**
     * The next fire time for a job, or null when the expression is absent,
     * malformed, or (for a ONE_SHOT) already past.
     *
     * <p>A RECURRING expression may be a cron macro ({@code @daily}, {@code @hourly},
     * {@code @weekly}, {@code @monthly}, {@code @midnight}), standard 5-field cron
     * ({@code 0 8 * * *}), which is normalized to Spring's 6-field form, or already
     * 6-field. The reference is pinned to UTC so the listing does not shift with the
     * operator's zone and the scheduled trigger (which also reads UTC).
     */
    public static Instant computeNextFireAt(String scheduleType, String expression, Instant reference) {
        if (expression == null || expression.isBlank() || reference == null) {
            return null;
        }
        String trimmed = expression.trim();
        if ("ONE_SHOT".equalsIgnoreCase(scheduleType)) {
            Instant at = parseOneShotInstant(trimmed);
            return at != null && at.isAfter(reference) ? at : null;
        }
        try {
            String cron = normalizeCronExpression(trimmed);
            ZonedDateTime next = CronExpression.parse(cron).next(reference.atZone(ZoneOffset.UTC));
            return next == null ? null : next.toInstant();
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * Normalizes a recurring expression to Spring's 6-field cron: cron macros expand
     * to their canonical UTC schedule and a 5-field expression gains a leading
     * seconds column. Anything else passes through unchanged.
     */
    public static String normalizeCronExpression(String expression) {
        if (expression == null) {
            return null;
        }
        String trimmed = expression.trim();
        String macro = CRON_MACROS.get(trimmed.toLowerCase(Locale.ROOT));
        if (macro != null) {
            return macro;
        }
        return trimmed.split("\\s+").length == 5 ? "0 " + trimmed : trimmed;
    }

    /**
     * Parses a one-shot instant. ISO-8601 with an offset ({@code Z} or {@code +08:00})
     * is read as that offset; a zone-less ISO datetime (the form's datetime-local
     * shape, e.g. {@code 2027-01-01T09:00}) is read as UTC -- the same zone the
     * recurring cron contract uses. Anything else is malformed and returns null.
     */
    public static Instant parseOneShotInstant(String expression) {
        if (expression == null || expression.isBlank()) {
            return null;
        }
        String trimmed = expression.trim();
        try {
            return OffsetDateTime.parse(trimmed).toInstant();
        } catch (DateTimeParseException ignored) {
            try {
                return LocalDateTime.parse(trimmed).toInstant(ZoneOffset.UTC);
            } catch (DateTimeParseException invalid) {
                return null;
            }
        }
    }

    /** Parses the optional workflow inputs JSON, requiring a JSON object when present. */
    public static Map<String, Object> parseWorkflowInputs(String json) {
        if (json == null || json.isBlank()) {
            return new LinkedHashMap<>();
        }
        try {
            JsonNode node = MAPPER.readTree(json);
            if (node == null || !node.isObject()) {
                throw new IllegalArgumentException("Workflow inputs must be a JSON object");
            }
            return MAPPER.convertValue(node, new TypeReference<LinkedHashMap<String, Object>>() { });
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("Workflow inputs must be a valid JSON object");
        }
    }

    private static ResourceNotFoundException notFound(String id) {
        return new ResourceNotFoundException("Job not found: " + id);
    }

    private static String normalizeTargetType(String raw) {
        if (raw == null || raw.isBlank()) {
            return TARGET_NOTIFICATION;
        }
        String normalized = raw.trim().toUpperCase(Locale.ROOT);
        if (!TARGET_NOTIFICATION.equals(normalized) && !TARGET_WORKFLOW.equals(normalized)) {
            throw new IllegalArgumentException(
                    "Invalid target type: \"" + raw + "\" (expected NOTIFICATION or WORKFLOW)");
        }
        return normalized;
    }

    private static String categoryOf(ScheduledJobEntity entity) {
        return entity.getCategory() == null ? "reminder" : entity.getCategory().toLowerCase(Locale.ROOT);
    }

    private static String safeMessage(Throwable error) {
        if (error == null) {
            return null;
        }
        String message = error.getMessage();
        return message == null || message.isBlank() ? error.getClass().getSimpleName() : message;
    }

    private static boolean nonBlank(String value) {
        return value != null && !value.isBlank();
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private ScheduledJob toScheduledJob(ScheduledJobEntity entity) {
        ScheduledJob job = new ScheduledJob();
        job.setId(entity.getId());
        job.setUserId(entity.getUserId());
        job.setScheduleType(entity.getScheduleType());
        job.setCategory(entity.getCategory());
        job.setTitle(entity.getTitle());
        job.setScheduleExpression(entity.getScheduleExpression());
        job.setNextFireAt(entity.getNextFireAt());
        job.setLastFiredAt(entity.getLastFiredAt());
        job.setStatus(entity.getStatus());
        job.setNotificationTitle(entity.getNotificationTitle());
        job.setNotificationBody(entity.getNotificationBody());
        job.setTargetType(entity.getTargetType());
        job.setWorkflowSlug(entity.getWorkflowSlug());
        job.setWorkflowInputsJson(entity.getWorkflowInputsJson());
        job.setCreatedAt(entity.getCreatedAt());
        job.setUpdatedAt(entity.getUpdatedAt());
        job.setOnFireCallback(id -> onFire(id));
        return job;
    }

    private ScheduledJobDto toDto(ScheduledJobEntity entity) {
        return new ScheduledJobDto(
                entity.getId(),
                entity.getScheduleType(),
                entity.getCategory(),
                entity.getTitle(),
                entity.getScheduleExpression(),
                entity.getNotificationTitle(),
                entity.getNextFireAt(),
                entity.getLastFiredAt(),
                entity.getNotificationBody(),
                entity.getStatus(),
                entity.getCreatedAt(),
                entity.getUpdatedAt(),
                entity.getTargetType() == null ? TARGET_NOTIFICATION : entity.getTargetType(),
                entity.getWorkflowSlug(),
                entity.getWorkflowInputsJson());
    }
}
