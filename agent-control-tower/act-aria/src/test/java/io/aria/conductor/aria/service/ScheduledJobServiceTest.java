package io.aria.conductor.aria.service;

import io.aria.conductor.aria.dto.ScheduledJobDto;
import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.common.model.ScheduledJob;
import io.aria.conductor.common.port.SchedulerPort;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class ScheduledJobServiceTest {

    @Mock ScheduledJobRepository jobRepository;
    @Mock SchedulerPort schedulerPort;
    @Mock NotificationService notificationService;
    @InjectMocks ScheduledJobService scheduledJobService;

    @Test
    void create_persistsAndSchedules() {
        ScheduledJobDto input = new ScheduledJobDto(null, "RECURRING", "REMINDER",
                "Test Reminder", "0 8 * * *", "Reminder!", null, null, null, null, null, null);

        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("sched-key");

        ScheduledJobDto result = scheduledJobService.create(input);
        assertThat(result.status()).isEqualTo("ACTIVE");
        assertThat(result.title()).isEqualTo("Test Reminder");
        verify(schedulerPort).schedule(any());
    }

    @Test
    void computeNextFireAt_normalizesStandardFiveFieldCron() {
        Instant reference = Instant.parse("2026-12-13T00:00:00Z");

        Instant next = ScheduledJobService.computeNextFireAt("RECURRING", "0 8 * * *", reference);

        assertThat(next).isEqualTo(Instant.parse("2026-12-13T08:00:00Z"));
    }

    @Test
    void computeNextFireAt_invalidOrPastExpressionsReturnNull() {
        Instant reference = Instant.parse("2026-12-13T00:00:00Z");

        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "  ", reference)).isNull();
        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "not a cron", reference)).isNull();
        assertThat(ScheduledJobService.computeNextFireAt("ONE_SHOT",
                "2026-12-12T00:00:00Z", reference)).isNull();
    }

    @Test
    void create_recurringJobPopulatesNextFireAt() {
        ScheduledJobDto input = new ScheduledJobDto(null, "RECURRING", "REMINDER",
                "Morning", "0 8 * * *", "Reminder!", null, null, null, null, null, null);

        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("sched-key");

        ScheduledJobDto result = scheduledJobService.create(input);

        assertThat(result.nextFireAt()).isNotNull();
    }

    @Test
    void pause_clearsNextFireAt() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1");
        entity.setStatus("ACTIVE");
        entity.setNextFireAt(Instant.parse("2026-12-13T08:00:00Z"));
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        ScheduledJobDto result = scheduledJobService.pause("j1");

        assertThat(result.nextFireAt()).isNull();
    }

    @Test
    void pause_changesStatusToPaused() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setStatus("ACTIVE");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        ScheduledJobDto result = scheduledJobService.pause("j1");
        assertThat(result.status()).isEqualTo("PAUSED");
        verify(schedulerPort).pause("j1");
    }

    @Test
    void resume_changesStatusToActive() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setStatus("PAUSED");
        entity.setScheduleType("RECURRING");
        entity.setScheduleExpression("0 9 * * *");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        ScheduledJobDto result = scheduledJobService.resume("j1");
        assertThat(result.status()).isEqualTo("ACTIVE");
        assertThat(result.nextFireAt()).isNotNull();
        verify(schedulerPort).resume("j1");
    }

    @Test
    void delete_cancelsAndRemoves() {
        scheduledJobService.delete("j1");
        verify(schedulerPort).cancel("j1");
        verify(jobRepository).deleteById("j1");
    }

    @Test
    void onFire_createsNotification() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setCategory("REMINDER");
        entity.setNotificationTitle("Time's up!");
        entity.setNotificationBody("Your reminder fired.");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        scheduledJobService.onFire("j1");
        verify(notificationService).create(
                eq("reminder"), eq("Time's up!"), eq("Your reminder fired."),
                eq("JOB"), eq("j1"), eq("j1"));
    }

    @Test
    void create_setsOnFireCallbackOnScheduledJob() {
        ScheduledJobDto input = new ScheduledJobDto(null, "RECURRING", "REMINDER",
                "Test", "0 8 * * *", "Title", null, null, null, null, null, null);

        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("sched-key");

        scheduledJobService.create(input);

        ArgumentCaptor<ScheduledJob> captor = ArgumentCaptor.forClass(ScheduledJob.class);
        verify(schedulerPort).schedule(captor.capture());
        assertThat(captor.getValue().getOnFireCallback()).isNotNull();
    }

    @Test
    void update_modifiesFieldsAndReschedules() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setTitle("Old Title");
        entity.setScheduleExpression("0 8 * * *"); entity.setScheduleType("RECURRING");
        entity.setCategory("REMINDER"); entity.setStatus("ACTIVE");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("sched-key");

        ScheduledJobDto input = new ScheduledJobDto(null, "RECURRING", "MONITOR",
                "Updated Title", "0 9 * * *", "Updated!", null, null, null, null, null, null);
        ScheduledJobDto result = scheduledJobService.update("j1", input);

        assertThat(result.title()).isEqualTo("Updated Title");
        assertThat(result.scheduleType()).isEqualTo("RECURRING");
        assertThat(result.category()).isEqualTo("MONITOR");
        assertThat(result.scheduleExpression()).isEqualTo("0 9 * * *");
        assertThat(result.nextFireAt()).isNotNull();
        verify(schedulerPort).cancel("j1");
        verify(schedulerPort).schedule(any());
    }

    // ------------------------------------------------------------------
    // JOB-F2 / JOB-F3 / JOB-F5: one timezone contract (UTC) and one-shot ISO
    // ------------------------------------------------------------------

    @Test
    void computeNextFireAt_recurringCronIsEvaluatedInUtc() {
        // The scheduler arms the CronTrigger and the listing both read UTC, so
        // "0 9 * * *" is 09:00Z regardless of the operator's browser zone (JOB-F2).
        Instant reference = Instant.parse("2026-12-13T00:30:00Z");

        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "0 9 * * *", reference))
                .isEqualTo(Instant.parse("2026-12-13T09:00:00Z"));
    }

    @Test
    void computeNextFireAt_acceptsSixFieldSpringCronAsWellAsFiveField() {
        // The backend normalizes 5-field to Spring's 6-field form; a 6-field
        // expression passes through unchanged (JOB-F5 grammar contract).
        Instant reference = Instant.parse("2026-12-13T00:30:00Z");

        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "0 0 9 * * *", reference))
                .isEqualTo(Instant.parse("2026-12-13T09:00:00Z"));
    }

    @Test
    void parseOneShotInstant_readsZoneLessAsUtcAndHonoursOffsets() {
        // datetime-local shape (no offset) is the same zone as the cron contract (UTC).
        assertThat(ScheduledJobService.parseOneShotInstant("2027-01-01T09:00:00"))
                .isEqualTo(Instant.parse("2027-01-01T09:00:00Z"));
        assertThat(ScheduledJobService.parseOneShotInstant("2027-01-01T09:00"))
                .isEqualTo(Instant.parse("2027-01-01T09:00:00Z"));
        // an explicit offset is respected rather than reinterpreted as UTC
        assertThat(ScheduledJobService.parseOneShotInstant("2027-01-01T09:00:00+08:00"))
                .isEqualTo(Instant.parse("2027-01-01T01:00:00Z"));
        assertThat(ScheduledJobService.parseOneShotInstant("2027-01-01T09:00:00Z"))
                .isEqualTo(Instant.parse("2027-01-01T09:00:00Z"));
    }

    @Test
    void parseOneShotInstant_rejectsMalformedAndBlankValues() {
        assertThat(ScheduledJobService.parseOneShotInstant(null)).isNull();
        assertThat(ScheduledJobService.parseOneShotInstant("  ")).isNull();
        assertThat(ScheduledJobService.parseOneShotInstant("not-a-timestamp")).isNull();
        assertThat(ScheduledJobService.parseOneShotInstant("0 9 * * *")).isNull();
    }

    @Test
    void create_oneShotAcceptsIsoTimestampAndPersistsTheInstant() {
        String future = Instant.now().plusSeconds(3600).toString();
        ScheduledJobDto input = new ScheduledJobDto(null, "ONE_SHOT", "REMINDER",
                "One shot", future, "Title", null, null, null, null, null, null);

        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("sched-key");

        ScheduledJobDto result = scheduledJobService.create(input);

        assertThat(result.nextFireAt()).isEqualTo(Instant.parse(future));
        assertThat(result.status()).isEqualTo("ACTIVE");
    }

    @Test
    void create_oneShotRejectsPastAndMalformedTimestampsBeforePersisting() {
        ScheduledJobDto past = new ScheduledJobDto(null, "ONE_SHOT", "REMINDER",
                "Past", "2020-01-01T09:00:00Z", "Title", null, null, null, null, null, null);
        ScheduledJobDto malformed = new ScheduledJobDto(null, "ONE_SHOT", "REMINDER",
                "Malformed", "not-a-timestamp", "Title", null, null, null, null, null, null);

        assertThatThrownBy(() -> scheduledJobService.create(past))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("One-shot schedule must be a valid future ISO-8601 timestamp");
        assertThatThrownBy(() -> scheduledJobService.create(malformed))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("One-shot schedule must be a valid future ISO-8601 timestamp");
        verify(jobRepository, never()).save(any());
        verify(schedulerPort, never()).schedule(any());
    }

    @Test
    void create_recurringRejectsInvalidCronBeforePersisting() {
        ScheduledJobDto input = new ScheduledJobDto(null, "RECURRING", "REMINDER",
                "Bad cron", "bad cron", "Title", null, null, null, null, null, null);

        assertThatThrownBy(() -> scheduledJobService.create(input))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid cron expression");
        verify(jobRepository, never()).save(any());
        verify(schedulerPort, never()).schedule(any());
    }

    @Test
    void update_activeJobWithInvalidExpressionIsRefusedWithoutPersisting() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setTitle("Existing");
        entity.setScheduleType("RECURRING"); entity.setScheduleExpression("0 8 * * *");
        entity.setCategory("REMINDER"); entity.setStatus("ACTIVE");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));

        ScheduledJobDto input = new ScheduledJobDto(null, null, null, null,
                "bad cron", null, null, null, null, null, null, null);

        assertThatThrownBy(() -> scheduledJobService.update("j1", input))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid schedule expression");
        verify(jobRepository, never()).save(any());
        verify(schedulerPort, never()).cancel(any());
    }

    @Test
    void resume_expiredOneShotIsRefusedAndLeavesTheJobPaused() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1"); entity.setStatus("PAUSED");
        entity.setScheduleType("ONE_SHOT");
        entity.setScheduleExpression("2020-01-01T09:00:00Z");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));

        assertThatThrownBy(() -> scheduledJobService.resume("j1"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("One-shot schedule must be a valid future ISO-8601 timestamp");
        // The refusal is validated BEFORE any mutation: the row stays exactly as it
        // was (PAUSED, no next fire), not activated-then-rolled-back.
        assertThat(entity.getStatus()).isEqualTo("PAUSED");
        assertThat(entity.getNextFireAt()).isNull();
        assertThat(entity.getUpdatedAt()).isNull();
        verify(jobRepository, never()).save(any());
        verify(schedulerPort, never()).resume(any());
    }

    @Test
    void onFire_oneShotTransitionsToCompletedAndClearsNextFireAt() {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("one-shot-1");
        entity.setStatus("ACTIVE");
        entity.setScheduleType("ONE_SHOT");
        entity.setScheduleExpression("2027-01-01T09:00:00Z");
        entity.setNextFireAt(Instant.parse("2027-01-01T09:00:00Z"));
        entity.setCategory("REMINDER");
        entity.setNotificationTitle("Done");
        when(jobRepository.findById("one-shot-1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        scheduledJobService.onFire("one-shot-1");

        assertThat(entity.getStatus()).isEqualTo("COMPLETED");
        assertThat(entity.getNextFireAt()).isNull();
        assertThat(entity.getLastFiredAt()).isNotNull();
    }

    @Test
    void missingJobIdThrowsResourceNotFoundException() {
        when(jobRepository.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> scheduledJobService.onFire("missing"))
                .isInstanceOf(io.aria.conductor.common.exception.ResourceNotFoundException.class);
        assertThatThrownBy(() -> scheduledJobService.pause("missing"))
                .isInstanceOf(io.aria.conductor.common.exception.ResourceNotFoundException.class);
        assertThatThrownBy(() -> scheduledJobService.resume("missing"))
                .isInstanceOf(io.aria.conductor.common.exception.ResourceNotFoundException.class);
        assertThatThrownBy(() -> scheduledJobService.update("missing",
                new ScheduledJobDto(null, null, null, "x", null, null, null, null,
                        null, null, null, null)))
                .isInstanceOf(io.aria.conductor.common.exception.ResourceNotFoundException.class);
    }
}
