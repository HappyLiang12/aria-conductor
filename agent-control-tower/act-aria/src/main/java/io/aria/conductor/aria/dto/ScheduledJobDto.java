package io.aria.conductor.aria.dto;

import java.time.Instant;

public record ScheduledJobDto(
        String id,
        String scheduleType,
        String category,
        String title,
        String scheduleExpression,
        String notificationTitle,
        Instant nextFireAt,
        Instant lastFiredAt,
        String notificationBody,
        String status,
        Instant createdAt,
        Instant updatedAt,
        String targetType,
        String workflowSlug,
        String workflowInputsJson) {

    /** Compatibility constructor for callers that predate workflow targets. */
    public ScheduledJobDto(String id, String scheduleType, String category, String title,
                           String scheduleExpression, String notificationTitle,
                           Instant nextFireAt, Instant lastFiredAt, String notificationBody,
                           String status, Instant createdAt, Instant updatedAt) {
        this(id, scheduleType, category, title, scheduleExpression, notificationTitle,
                nextFireAt, lastFiredAt, notificationBody, status, createdAt, updatedAt,
                null, null, null);
    }
}
