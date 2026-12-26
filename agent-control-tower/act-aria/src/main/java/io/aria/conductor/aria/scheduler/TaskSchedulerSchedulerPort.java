package io.aria.conductor.aria.scheduler;

import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.aria.service.ScheduledJobService;
import io.aria.conductor.common.model.ScheduledJob;
import io.aria.conductor.common.port.SchedulerPort;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.scheduling.support.CronTrigger;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.function.Consumer;

@Slf4j
@Component
public class TaskSchedulerSchedulerPort implements SchedulerPort {

    private final ThreadPoolTaskScheduler taskScheduler;
    private final ScheduledJobRepository jobRepository;
    private final ScheduledJobService scheduledJobService;
    private final Map<String, ScheduledFuture<?>> scheduledTasks = new ConcurrentHashMap<>();

    @Autowired
    public TaskSchedulerSchedulerPort(ScheduledJobRepository jobRepository,
                                       @Lazy ScheduledJobService scheduledJobService) {
        this(jobRepository, scheduledJobService, newThreadPoolTaskScheduler());
    }

    /**
     * Test seam: lets a test capture the instant/trigger actually handed to the scheduler
     * without arming real threads.
     */
    TaskSchedulerSchedulerPort(ScheduledJobRepository jobRepository,
                               @Lazy ScheduledJobService scheduledJobService,
                               ThreadPoolTaskScheduler taskScheduler) {
        this.jobRepository = jobRepository;
        this.scheduledJobService = scheduledJobService;
        this.taskScheduler = taskScheduler;
    }

    private static ThreadPoolTaskScheduler newThreadPoolTaskScheduler() {
        ThreadPoolTaskScheduler scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(4);
        scheduler.setThreadNamePrefix("scheduled-job-");
        scheduler.initialize();
        return scheduler;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void recoverActiveJobs() {
        try {
            List<ScheduledJobEntity> activeJobs = jobRepository.findByStatus("ACTIVE");
            for (ScheduledJobEntity entity : activeJobs) {
                try {
                    schedule(toScheduledJob(entity));
                } catch (Exception e) {
                    log.warn("Failed to recover job [{}]: {}", entity.getId(), e.getMessage());
                }
            }
        } catch (Exception e) {
            log.warn("Failed to query active jobs for recovery: {}", e.getMessage());
        }
    }

    @Override
    public String schedule(ScheduledJob job) {
        cancel(job.getId());
        ScheduledFuture<?> future;
        if ("ONE_SHOT".equalsIgnoreCase(job.getScheduleType())) {
            Instant at = ScheduledJobService.parseOneShotInstant(job.getScheduleExpression());
            if (at == null) {
                throw new IllegalArgumentException("Invalid one-shot timestamp: \"" + job.getScheduleExpression() + "\"");
            }
            future = taskScheduler.schedule(
                    () -> fireCallback(job), at.isAfter(Instant.now()) ? at : Instant.now());
        } else {
            // JOB-F2: cron is evaluated in UTC -- the same zone
            // ScheduledJobService.computeNextFireAt pins the listing's nextFireAt to.
            // Without the explicit zone Spring falls back to the host's default
            // timezone, so on a non-UTC host the armed fire and the displayed time
            // disagree.
            future = taskScheduler.schedule(
                    () -> fireCallback(job),
                    new CronTrigger(normalizeCron(job.getScheduleExpression()), ZoneOffset.UTC));
        }
        scheduledTasks.put(job.getId(), future);
        return job.getId();
    }

    @Override
    public void cancel(String jobId) {
        ScheduledFuture<?> future = scheduledTasks.remove(jobId);
        if (future != null) {
            future.cancel(false);
        }
    }

    @Override
    public void pause(String jobId) {
        cancel(jobId);
    }

    @PreDestroy
    public void destroy() {
        for (ScheduledFuture<?> future : scheduledTasks.values()) {
            if (future != null) {
                future.cancel(false);
            }
        }
        scheduledTasks.clear();
        if (taskScheduler != null) {
            taskScheduler.shutdown();
        }
    }

    @Override
    public void resume(String jobId) {
        ScheduledJobEntity entity = jobRepository.findById(jobId).orElse(null);
        if (entity == null) return;
        schedule(toScheduledJob(entity));
    }

    private ScheduledJob toScheduledJob(ScheduledJobEntity entity) {
        ScheduledJob job = new ScheduledJob();
        job.setId(entity.getId());
        job.setScheduleExpression(entity.getScheduleExpression());
        job.setScheduleType(entity.getScheduleType());
        job.setOnFireCallback(id -> scheduledJobService.onFire(id));
        return job;
    }

    private String normalizeCron(String expression) {
        return ScheduledJobService.normalizeCronExpression(expression);
    }

    private void fireCallback(ScheduledJob job) {
        Consumer<String> callback = job.getOnFireCallback();
        if (callback != null) {
            callback.accept(job.getId());
        }
        refreshNextFireAt(job);
    }

    /**
     * The CronTrigger has already armed the next recurring fire; this refreshes
     * the displayed {@code nextFireAt} from the same expression. A read/write
     * failure must not fail a fire that already reached the operator.
     */
    private void refreshNextFireAt(ScheduledJob job) {
        if ("ONE_SHOT".equalsIgnoreCase(job.getScheduleType())) return;
        try {
            jobRepository.findById(job.getId()).ifPresent(entity -> {
                Instant now = Instant.now();
                entity.setNextFireAt(ScheduledJobService.computeNextFireAt(
                        entity.getScheduleType(), entity.getScheduleExpression(), now));
                entity.setUpdatedAt(now);
                jobRepository.save(entity);
            });
        } catch (RuntimeException e) {
            log.warn("Failed to refresh nextFireAt for job [{}]: {}", job.getId(), e.getMessage());
        }
    }
}
