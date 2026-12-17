package io.aria.conductor.aria.service;

import io.aria.conductor.aria.dto.ScheduledJobDto;
import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.common.model.ScheduledJob;
import io.aria.conductor.common.port.SchedulerPort;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.UUID;

@Service
public class ScheduledJobService {

    private final ScheduledJobRepository jobRepository;
    private final SchedulerPort schedulerPort;
    private final NotificationService notificationService;

    public ScheduledJobService(ScheduledJobRepository jobRepository,
                               SchedulerPort schedulerPort,
                               NotificationService notificationService) {
        this.jobRepository = jobRepository;
        this.schedulerPort = schedulerPort;
        this.notificationService = notificationService;
    }

    @Transactional
    public ScheduledJobDto create(ScheduledJobDto input) {
        Instant now = Instant.now();
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId(UUID.randomUUID().toString());
        entity.setScheduleType(input.scheduleType());
        entity.setCategory(input.category());
        entity.setTitle(input.title());
        entity.setScheduleExpression(input.scheduleExpression());
        entity.setNotificationTitle(input.notificationTitle());
        entity.setNotificationBody(input.notificationBody());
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
                .orElseThrow(() -> new RuntimeException("Job not found: " + id));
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
                .orElseThrow(() -> new RuntimeException("Job not found: " + id));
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
                .orElseThrow(() -> new RuntimeException("Job not found: " + id));
        if (input.scheduleType() != null) entity.setScheduleType(input.scheduleType());
        if (input.category() != null) entity.setCategory(input.category());
        if (input.title() != null) entity.setTitle(input.title());
        if (input.scheduleExpression() != null) entity.setScheduleExpression(input.scheduleExpression());
        if (input.notificationTitle() != null) entity.setNotificationTitle(input.notificationTitle());
        if (input.notificationBody() != null) entity.setNotificationBody(input.notificationBody());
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
        ScheduledJobEntity entity = jobRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("Job not found: " + id));
        entity.setLastFiredAt(Instant.now());
        entity.setUpdatedAt(Instant.now());
        jobRepository.save(entity);

        notificationService.create(entity.getCategory().toLowerCase(),
                entity.getNotificationTitle(),
                entity.getNotificationBody(),
                "JOB", id, id);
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
     * <p>A RECURRING expression may be standard 5-field cron (`0 8 * * *`),
     * which is normalized to Spring's 6-field form, or already 6-field. The
     * reference is pinned to UTC so the listing does not shift with the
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
            String cron = trimmed.split("\\s+").length == 5 ? "0 " + trimmed : trimmed;
            ZonedDateTime next = CronExpression.parse(cron).next(reference.atZone(ZoneOffset.UTC));
            return next == null ? null : next.toInstant();
        } catch (RuntimeException e) {
            return null;
        }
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
                entity.getUpdatedAt());
    }
}
