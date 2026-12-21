package io.aria.conductor.aria.service;

import io.aria.conductor.aria.dto.ScheduledJobDto;
import io.aria.conductor.aria.persistence.ScheduledJobEntity;
import io.aria.conductor.aria.persistence.ScheduledJobRepository;
import io.aria.conductor.common.port.SchedulerPort;
import io.aria.conductor.common.port.WorkflowTriggerPort;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class ScheduledJobWorkflowTest {

    @Mock ScheduledJobRepository jobRepository;
    @Mock SchedulerPort schedulerPort;
    @Mock NotificationService notificationService;
    @Mock WorkflowTriggerPort workflowTriggerPort;
    @InjectMocks ScheduledJobService service;

    private ScheduledJobDto dto(String targetType, String slug, String inputs) {
        return new ScheduledJobDto(null, "RECURRING", "MONITOR", "Nightly",
                "0 8 * * *", "Nightly run", null, null, "Triggered",
                null, null, null, targetType, slug, inputs);
    }

    private ScheduledJobEntity workflowEntity(String slug, String inputs) {
        ScheduledJobEntity entity = new ScheduledJobEntity();
        entity.setId("j1");
        entity.setScheduleType("RECURRING");
        entity.setCategory("MONITOR");
        entity.setTitle("Nightly");
        entity.setScheduleExpression("0 8 * * *");
        entity.setNotificationTitle("Nightly run");
        entity.setNotificationBody("Triggered");
        entity.setTargetType("WORKFLOW");
        entity.setWorkflowSlug(slug);
        entity.setWorkflowInputsJson(inputs);
        entity.setStatus("ACTIVE");
        return entity;
    }

    // ------------------------------------------------------------------ macros

    @Test
    void computeNextFireAt_expandsCronMacros() {
        Instant reference = Instant.parse("2026-12-13T00:30:00Z");

        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "@hourly", reference))
                .isEqualTo(Instant.parse("2026-12-13T01:00:00Z"));
        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "@daily", reference))
                .isEqualTo(Instant.parse("2026-12-14T00:00:00Z"));
        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "@midnight", reference))
                .isEqualTo(Instant.parse("2026-12-14T00:00:00Z"));
        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "@weekly", reference))
                .isEqualTo(Instant.parse("2026-12-20T00:00:00Z"));
        assertThat(ScheduledJobService.computeNextFireAt("RECURRING", "@MONTHLY", reference))
                .isEqualTo(Instant.parse("2027-01-01T00:00:00Z"));
    }

    @Test
    void normalizeCronExpression_handlesMacrosPaddingSixFieldAndNull() {
        assertThat(ScheduledJobService.normalizeCronExpression(null)).isNull();
        assertThat(ScheduledJobService.normalizeCronExpression(" @daily ")).isEqualTo("0 0 0 * * *");
        assertThat(ScheduledJobService.normalizeCronExpression("@weekly")).isEqualTo("0 0 0 * * SUN");
        assertThat(ScheduledJobService.normalizeCronExpression("0 9 * * *")).isEqualTo("0 0 9 * * *");
        assertThat(ScheduledJobService.normalizeCronExpression("0 0 9 * * *")).isEqualTo("0 0 9 * * *");
    }

    // ------------------------------------------------------------------ create/update validation

    @Test
    void create_workflowTargetPersistsSlugAndInputs() {
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("key");

        ScheduledJobDto result = service.create(dto("WORKFLOW", " nightly-sync ",
                "{\"env\":\"prod\"}"));

        assertThat(result.targetType()).isEqualTo("WORKFLOW");
        assertThat(result.workflowSlug()).isEqualTo("nightly-sync");
        assertThat(result.workflowInputsJson()).isEqualTo("{\"env\":\"prod\"}");
    }

    @Test
    void create_workflowTargetRequiresSlugAndValidJsonObject() {
        assertThatThrownBy(() -> service.create(dto("WORKFLOW", "  ", null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("workflowSlug is required");
        assertThatThrownBy(() -> service.create(dto("WORKFLOW", "wf", "[]")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("JSON object");
        assertThatThrownBy(() -> service.create(dto("WORKFLOW", "wf", "{not json")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("valid JSON object");
        assertThatThrownBy(() -> service.create(dto("WHATEVER", null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid target type");
        verify(jobRepository, never()).save(any());
    }

    @Test
    void create_notificationTargetClearsWorkflowFields() {
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("key");

        ScheduledJobDto result = service.create(dto(null, "wf", "{}"));

        assertThat(result.targetType()).isEqualTo("NOTIFICATION");
        assertThat(result.workflowSlug()).isNull();
        assertThat(result.workflowInputsJson()).isNull();
    }

    @Test
    void update_workflowTargetValidationAndPreservation() {
        ScheduledJobEntity existing = workflowEntity("nightly-sync", "{\"a\":1}");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(existing));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(schedulerPort.schedule(any())).thenReturn("key");

        ScheduledJobDto titleOnly = new ScheduledJobDto(null, null, null, "Renamed",
                null, null, null, null, null, null, null, null, null, null, null);
        ScheduledJobDto updated = service.update("j1", titleOnly);
        assertThat(updated.title()).isEqualTo("Renamed");
        assertThat(updated.targetType()).isEqualTo("WORKFLOW");
        assertThat(updated.workflowSlug()).isEqualTo("nightly-sync");
        assertThat(updated.workflowInputsJson()).isEqualTo("{\"a\":1}");

        ScheduledJobEntity plain = new ScheduledJobEntity();
        plain.setId("j2");
        plain.setStatus("ACTIVE");
        plain.setScheduleType("RECURRING");
        plain.setScheduleExpression("0 8 * * *");
        plain.setCategory("REMINDER");
        plain.setTargetType("NOTIFICATION");
        when(jobRepository.findById("j2")).thenReturn(Optional.of(plain));
        assertThatThrownBy(() -> service.update("j2", dto("WORKFLOW", null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("workflowSlug is required");

        ScheduledJobEntity workflow = workflowEntity("nightly-sync", "{}");
        when(jobRepository.findById("j3")).thenReturn(Optional.of(workflow));
        ScheduledJobDto cleared = service.update("j3", dto("NOTIFICATION", null, null));
        assertThat(cleared.targetType()).isEqualTo("NOTIFICATION");
        assertThat(cleared.workflowSlug()).isNull();
        assertThat(cleared.workflowInputsJson()).isNull();
    }

    @Test
    void update_workflowInputsAreValidated() {
        ScheduledJobEntity existing = workflowEntity("nightly-sync", "{}");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(existing));

        assertThatThrownBy(() -> service.update("j1", dto("WORKFLOW", "nightly-sync", "[]")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("JSON object");
        verify(jobRepository, never()).save(any());
    }

    // ------------------------------------------------------------------ onFire

    @Test
    void onFire_workflowTargetStartsRunAndRecordsNotification() {
        ScheduledJobEntity entity = workflowEntity(" nightly-sync ", "{\"env\":\"prod\",\"count\":2}");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workflowTriggerPort.triggerWorkflow(eq("nightly-sync"), any(), eq("SCHEDULED"),
                eq("Nightly"))).thenReturn("run-42");

        service.onFire("j1");

        ArgumentCaptor<Map<String, Object>> inputs = ArgumentCaptor.forClass(Map.class);
        verify(workflowTriggerPort).triggerWorkflow(eq("nightly-sync"), inputs.capture(),
                eq("SCHEDULED"), eq("Nightly"));
        assertThat(inputs.getValue()).containsEntry("env", "prod").containsEntry("count", 2);
        verify(notificationService).create(eq("monitor"), eq("Nightly run"),
                eq("Triggered\nWorkflow 'nightly-sync' started (run run-42)"),
                eq("JOB"), eq("j1"), eq("j1"));
    }

    @Test
    void onFire_workflowTargetWithoutNotificationCopyUsesDefaults() {
        ScheduledJobEntity entity = workflowEntity("nightly-sync", null);
        entity.setNotificationTitle(null);
        entity.setNotificationBody(" ");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workflowTriggerPort.triggerWorkflow(eq("nightly-sync"), any(), any(), any()))
                .thenReturn("run-7");

        service.onFire("j1");

        verify(notificationService).create(eq("monitor"), eq("Workflow started: nightly-sync"),
                eq("Workflow 'nightly-sync' started (run run-7)"), eq("JOB"), eq("j1"), eq("j1"));
    }

    @Test
    void onFire_workflowFailureFallsBackToErrorNotification() {
        ScheduledJobEntity entity = workflowEntity("nightly-sync", "{}");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workflowTriggerPort.triggerWorkflow(eq("nightly-sync"), any(), any(), any()))
                .thenThrow(new IllegalStateException("missing required workflow inputs: env"));

        service.onFire("j1");

        verify(notificationService).create(eq("monitor"),
                eq("Workflow trigger failed: nightly-sync"),
                eq("Workflow 'nightly-sync' could not be started: missing required workflow inputs: env"),
                eq("JOB"), eq("j1"), eq("j1"));
    }

    @Test
    void onFire_workflowWithInvalidStoredInputsOrMissingSlugNotifiesFailure() {
        ScheduledJobEntity badInputs = workflowEntity("nightly-sync", "[]");
        when(jobRepository.findById("j1")).thenReturn(Optional.of(badInputs));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));
        service.onFire("j1");
        verify(notificationService).create(eq("monitor"),
                eq("Workflow trigger failed: nightly-sync"),
                eq("Workflow 'nightly-sync' could not be started: Workflow inputs must be a JSON object"),
                eq("JOB"), eq("j1"), eq("j1"));

        ScheduledJobEntity missingSlug = workflowEntity(null, null);
        when(jobRepository.findById("j2")).thenReturn(Optional.of(missingSlug));
        missingSlug.setId("j2");
        service.onFire("j2");
        verify(notificationService).create(eq("monitor"),
                eq("Workflow trigger failed: (missing workflow slug)"),
                eq("Workflow '(missing workflow slug)' could not be started by scheduled job 'Nightly'."),
                eq("JOB"), eq("j2"), eq("j2"));
    }

    @Test
    void onFire_workflowWithoutTriggerPortOrWithBlankFailureMessageNotifiesFailure() {
        ScheduledJobService unconfigured = new ScheduledJobService(jobRepository, schedulerPort,
                notificationService, null);
        ScheduledJobEntity entity = workflowEntity("nightly-sync", null);
        when(jobRepository.findById("j1")).thenReturn(Optional.of(entity));
        when(jobRepository.save(any(ScheduledJobEntity.class))).thenAnswer(inv -> inv.getArgument(0));

        unconfigured.onFire("j1");
        verify(notificationService).create(eq("monitor"),
                eq("Workflow trigger failed: nightly-sync"),
                eq("Workflow 'nightly-sync' could not be started: workflow trigger port is not configured"),
                eq("JOB"), eq("j1"), eq("j1"));

        when(workflowTriggerPort.triggerWorkflow(eq("nightly-sync"), any(), any(), any()))
                .thenThrow(new IllegalStateException());
        service.onFire("j1");
        verify(notificationService).create(eq("monitor"),
                eq("Workflow trigger failed: nightly-sync"),
                eq("Workflow 'nightly-sync' could not be started: IllegalStateException"),
                eq("JOB"), eq("j1"), eq("j1"));
    }

    @Test
    void parseWorkflowInputs_handlesBlankAndObject() {
        assertThat(ScheduledJobService.parseWorkflowInputs(null)).isEmpty();
        assertThat(ScheduledJobService.parseWorkflowInputs("  ")).isEmpty();
        assertThat(ScheduledJobService.parseWorkflowInputs("{\"a\":true}"))
                .containsEntry("a", Boolean.TRUE);
        assertThatThrownBy(() -> ScheduledJobService.parseWorkflowInputs("\"text\""))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("JSON object");
    }
}
