package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.execution.workflow.engine.DecisionLessonService;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DecisionLessonControllerTest {

    private final DecisionLessonService service = mock(DecisionLessonService.class);
    private final DecisionLessonController controller = new DecisionLessonController(service);

    @Test
    void listDelegatesTheFiltersToTheService() {
        DecisionLesson lesson = lesson("l-1");
        when(service.list(null, null)).thenReturn(List.of(lesson));
        when(service.list("PA", "verified")).thenReturn(List.of(lesson));

        assertThat(controller.list(null, null).getBody()).containsExactly(lesson);
        assertThat(controller.list("PA", "verified").getBody()).containsExactly(lesson);
        verify(service).list("PA", "verified");
    }

    @Test
    void verifyPromotesThroughTheService() {
        DecisionLesson verified = lesson("l-1");
        verified.setStatus(DecisionLessonService.STATUS_VERIFIED);
        verified.setMemoryFactId("fact-1");
        when(service.verify("l-1")).thenReturn(verified);

        DecisionLesson body = controller.verify("l-1").getBody();

        assertThat(body.getStatus()).isEqualTo(DecisionLessonService.STATUS_VERIFIED);
        assertThat(body.getMemoryFactId()).isEqualTo("fact-1");
    }

    @Test
    void dismissDelegatesToTheService() {
        DecisionLesson dismissed = lesson("l-1");
        dismissed.setStatus(DecisionLessonService.STATUS_DISMISSED);
        when(service.dismiss("l-1")).thenReturn(dismissed);

        assertThat(controller.dismiss("l-1").getBody().getStatus())
                .isEqualTo(DecisionLessonService.STATUS_DISMISSED);
    }

    @Test
    void missingLessonIsNotFound() {
        when(service.verify("missing"))
                .thenThrow(new WorkflowNotFoundException("decision lesson", "missing"));

        assertThatThrownBy(() -> controller.verify("missing"))
                .isInstanceOf(WorkflowNotFoundException.class);
    }

    private static DecisionLesson lesson(String id) {
        return DecisionLesson.builder()
                .id(id)
                .domain("PA")
                .userDecision("APPROVED")
                .ruleSummary("approve when...")
                .status(DecisionLessonService.STATUS_CANDIDATE)
                .hitCount(1)
                .build();
    }
}
