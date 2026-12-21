package io.aria.conductor.aria.scheduler;

import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.aria.service.ScheduledJobService;
import io.aria.conductor.common.model.ScheduledJob;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataAccessException;
import org.springframework.scheduling.Trigger;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.scheduling.support.SimpleTriggerContext;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.List;
import java.util.TimeZone;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TaskSchedulerSchedulerPortTest {

    /**
     * Second granularity, so the scheduler really fires inside the test window instead of at the next
     * minute boundary. {@code normalizeCron} pads a 5-field expression to a 6-field
     * {@code "0 * * * * *"}, so the 6-field form is passed through unpadded for recurring jobs.
     */
    private static final String EVERY_SECOND = "* * * * * *";

    /** A one-shot instant just far enough ahead to schedule, but inside the latch budget. */
    private static String oneShotInHalfASecond() {
        return Instant.now().plusMillis(500).toString();
    }

    /**
     * Ceiling for a callback that is scheduled to land within one second. Not a tolerance for a slow
     * machine: it is the delay budget the first fire has to stay inside while the assertion still
     * means "it fired".
     */
    private static final long FIRST_FIRE_BUDGET_SECONDS = 5L;

    @Mock
    private ScheduledJobRepository jobRepository;
    @Mock
    private ScheduledJobService scheduledJobService;
    @Mock
    private ThreadPoolTaskScheduler taskScheduler;
    @Mock
    private ScheduledFuture<Object> scheduledFuture;

    @Test
    void recoverActiveJobs_shouldNotThrow_whenTableDoesNotExist() {
        when(jobRepository.findByStatus("ACTIVE"))
                .thenThrow(new DataAccessException("Table SCHEDULED_JOBS not found") {});

        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);
        assertDoesNotThrow(port::recoverActiveJobs);
    }

    @Test
    void schedule_invokesOnFireCallback_whenJobFires() throws Exception {
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);

        ScheduledJob job = new ScheduledJob();
        job.setId("test-job");
        // JOB-F3: a ONE_SHOT carries an ISO-8601 instant, not a cron expression.
        job.setScheduleExpression(oneShotInHalfASecond());
        job.setScheduleType("ONE_SHOT");

        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> firedId = new AtomicReference<>();
        job.setOnFireCallback(id -> {
            firedId.set(id);
            latch.countDown();
        });

        port.schedule(job);

        assertTrue(latch.await(FIRST_FIRE_BUDGET_SECONDS, TimeUnit.SECONDS),
                "onFire callback was not invoked within " + FIRST_FIRE_BUDGET_SECONDS + " seconds");
        assertEquals("test-job", firedId.get());
    }

    @Test
    void recoverActiveJobs_schedulesRecoveredJobs_withCallback() throws Exception {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("rec1");
        entity.setScheduleExpression(oneShotInHalfASecond());
        entity.setScheduleType("ONE_SHOT");
        entity.setStatus("ACTIVE");
        when(jobRepository.findByStatus("ACTIVE")).thenReturn(List.of(entity));

        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);
        port.recoverActiveJobs();

        verify(scheduledJobService,
                timeout(TimeUnit.SECONDS.toMillis(FIRST_FIRE_BUDGET_SECONDS)).atLeastOnce()).onFire("rec1");
    }

    /**
     * The 5-field form is what callers hand the product, and the padding in {@code normalizeCron} is
     * the only reason Spring's {@code CronExpression} does not reject it. Asserting acceptance costs
     * no wall clock, unlike waiting a minute for the tick it produces, so the contract stays covered
     * while the firing tests above use second granularity.
     */
    @Test
    void schedule_acceptsFiveFieldCron_byPaddingToSecondGranularity() {
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);

        ScheduledJob job = new ScheduledJob();
        job.setId("five-field");
        job.setScheduleExpression("* * * * *");
        job.setScheduleType("RECURRING");

        assertDoesNotThrow(() -> assertEquals("five-field", port.schedule(job)),
                "a 5-field expression must be padded, not passed to CronExpression unpadded");
        port.cancel("five-field");
    }

    @Test
    void schedule_oneShotWithoutACronExpression_schedulesAnInstant() {
        doReturn(scheduledFuture).when(taskScheduler).schedule(any(Runnable.class), any(Instant.class));
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(
                jobRepository, scheduledJobService, taskScheduler);

        String future = Instant.now().plusSeconds(3600).toString();
        ScheduledJob job = new ScheduledJob();
        job.setId("one-shot-future");
        job.setScheduleType("ONE_SHOT");
        job.setScheduleExpression(future);

        assertEquals("one-shot-future", port.schedule(job));

        // JOB-F3: the instant handed to the scheduler is the parsed expression, not
        // a substituted "now".
        ArgumentCaptor<Instant> armedAt = ArgumentCaptor.forClass(Instant.class);
        verify(taskScheduler).schedule(any(Runnable.class), armedAt.capture());
        assertEquals(Instant.parse(future), armedAt.getValue());
    }

    @Test
    void schedule_oneShotWithZoneLessIso_isReadAsUtc() {
        doReturn(scheduledFuture).when(taskScheduler).schedule(any(Runnable.class), any(Instant.class));
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(
                jobRepository, scheduledJobService, taskScheduler);

        ScheduledJob job = new ScheduledJob();
        job.setId("one-shot-local-shape");
        job.setScheduleType("ONE_SHOT");
        // datetime-local shape: no offset, read as UTC (the recurring cron contract).
        job.setScheduleExpression("2030-01-01T09:00");

        assertEquals("one-shot-local-shape", port.schedule(job));

        // The armed instant is explicitly 09:00Z -- the zone-less value is UTC, not
        // the host's default zone.
        ArgumentCaptor<Instant> armedAt = ArgumentCaptor.forClass(Instant.class);
        verify(taskScheduler).schedule(any(Runnable.class), armedAt.capture());
        assertEquals(Instant.parse("2030-01-01T09:00:00Z"), armedAt.getValue());
    }

    /**
     * JOB-F2: an armed recurring trigger must evaluate cron in UTC, exactly like
     * {@link ScheduledJobService#computeNextFireAt}. On a non-UTC host the implicit
     * trigger zone is the host default, so without the explicit UTC zone the next
     * armed fire disagrees with the displayed {@code nextFireAt}.
     */
    @Test
    void schedule_recurringCronIsArmedInUtc_matchingComputeNextFireAt_onANonUtcHost() {
        TimeZone original = TimeZone.getDefault();
        try {
            TimeZone.setDefault(TimeZone.getTimeZone("Asia/Hong_Kong"));
            doReturn(scheduledFuture).when(taskScheduler).schedule(any(Runnable.class), any(Trigger.class));
            TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(
                    jobRepository, scheduledJobService, taskScheduler);

            ScheduledJob job = new ScheduledJob();
            job.setId("utc-cron");
            job.setScheduleType("RECURRING");
            job.setScheduleExpression("0 9 * * *");

            assertEquals("utc-cron", port.schedule(job));

            ArgumentCaptor<Trigger> trigger = ArgumentCaptor.forClass(Trigger.class);
            verify(taskScheduler).schedule(any(Runnable.class), trigger.capture());
            Instant reference = Instant.parse("2026-12-13T00:30:00Z");
            // Mirror the real scheduler's clock: system default zone (Hong Kong here).
            // Under the old zone-less CronTrigger, "0 9 * * *" meant 09:00 HKT = 01:00Z.
            Instant armed = trigger.getValue().nextExecution(
                    new SimpleTriggerContext(Clock.fixed(reference, ZoneId.systemDefault())));

            assertEquals(Instant.parse("2026-12-13T09:00:00Z"), armed);
            assertEquals(
                    ScheduledJobService.computeNextFireAt("RECURRING", "0 9 * * *", reference),
                    armed);
        } finally {
            TimeZone.setDefault(original);
        }
    }

    @Test
    void schedule_acceptsCronMacro() {
        doReturn(scheduledFuture).when(taskScheduler).schedule(any(Runnable.class), any(Trigger.class));
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(
                jobRepository, scheduledJobService, taskScheduler);

        ScheduledJob job = new ScheduledJob();
        job.setId("macro-daily");
        job.setScheduleExpression("@daily");
        job.setScheduleType("RECURRING");

        assertEquals("macro-daily", port.schedule(job));

        ArgumentCaptor<Trigger> trigger = ArgumentCaptor.forClass(Trigger.class);
        verify(taskScheduler).schedule(any(Runnable.class), trigger.capture());
        Instant reference = Instant.parse("2026-12-13T00:30:00Z");
        Instant armed = trigger.getValue().nextExecution(
                new SimpleTriggerContext(Clock.fixed(reference, ZoneId.of("UTC"))));
        assertEquals(Instant.parse("2026-12-14T00:00:00Z"), armed);
        port.cancel("macro-daily");
    }

    @Test
    void schedule_oneShotWithMalformedTimestamp_refuses() {
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);

        ScheduledJob job = new ScheduledJob();
        job.setId("one-shot-bad");
        job.setScheduleType("ONE_SHOT");
        job.setScheduleExpression("0 9 * * *");

        IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> port.schedule(job));
        assertTrue(error.getMessage().contains("Invalid one-shot timestamp"));
    }

    /**
     * The recurring branch schedules through {@code CronTrigger}, which the ONE_SHOT tests never reach.
     * Same callback contract, different scheduling call, so it is exercised on its own.
     */
    @Test
    void schedule_recurringJob_firesOnFireCallback_eachCronMatch() throws Exception {
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);

        ScheduledJob job = new ScheduledJob();
        job.setId("recurring");
        job.setScheduleExpression(EVERY_SECOND);
        job.setScheduleType("RECURRING");

        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<String> firedId = new AtomicReference<>();
        job.setOnFireCallback(id -> {
            firedId.set(id);
            latch.countDown();
        });

        port.schedule(job);

        try {
            assertTrue(latch.await(FIRST_FIRE_BUDGET_SECONDS, TimeUnit.SECONDS),
                    "a CronTrigger job must invoke onFire within "
                            + FIRST_FIRE_BUDGET_SECONDS + " seconds");
            assertEquals("recurring", firedId.get());
        } finally {
            port.cancel("recurring");
        }
    }

    /**
     * Negative control for the two firing tests: the latch counts down only when the port really calls
     * the callback, so cancelling before the first match proves that nothing fires by itself. Without
     * it, a callback invoked synchronously by {@code schedule} - or by the test - would satisfy
     * {@link #schedule_invokesOnFireCallback_whenJobFires} vacuously.
     */
    @Test
    void cancel_beforeFirstMatch_preventsTheFireCallback() throws Exception {
        TaskSchedulerSchedulerPort port = new TaskSchedulerSchedulerPort(jobRepository, scheduledJobService);

        ScheduledJob job = new ScheduledJob();
        job.setId("cancelled");
        job.setScheduleExpression(EVERY_SECOND);
        job.setScheduleType("RECURRING");

        CountDownLatch latch = new CountDownLatch(1);
        job.setOnFireCallback(id -> latch.countDown());

        port.schedule(job);
        port.cancel("cancelled");

        assertFalse(latch.await(1_500, TimeUnit.MILLISECONDS),
                "a cancelled job must not reach the fire callback");
    }
}
