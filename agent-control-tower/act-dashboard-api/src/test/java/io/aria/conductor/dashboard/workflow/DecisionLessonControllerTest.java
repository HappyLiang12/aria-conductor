package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.repository.DecisionLessonRepository;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class DecisionLessonControllerTest {

    private final DecisionLessonRepository repository = mock(DecisionLessonRepository.class);
    private final DecisionLessonController controller = new DecisionLessonController(repository);

    @Test
    void listUsesTheNarrowestFilterAvailable() {
        DecisionLesson lesson = lesson("l-1");
        when(repository.findAllByOrderByHitCountDesc()).thenReturn(List.of(lesson));
        when(repository.findByDomainOrderByHitCountDesc("PA")).thenReturn(List.of(lesson));
        when(repository.findByStatusOrderByHitCountDesc("VERIFIED")).thenReturn(List.of(lesson));
        when(repository.findByDomainAndStatusOrderByHitCountDesc("PA", "VERIFIED"))
                .thenReturn(List.of(lesson));

        assertThat(controller.list(null, null).getBody()).containsExactly(lesson);
        assertThat(controller.list("PA", null).getBody()).containsExactly(lesson);
        assertThat(controller.list(null, "verified").getBody()).containsExactly(lesson);
        assertThat(controller.list("PA", "VERIFIED").getBody()).containsExactly(lesson);
    }

    @Test
    void verifyAndDismissSettleTheLesson() {
        when(repository.findById("l-1")).thenReturn(Optional.of(lesson("l-1")));
        when(repository.save(any())).thenAnswer(invocation -> invocation.getArgument(0));

        assertThat(controller.verify("l-1").getBody().getStatus()).isEqualTo("VERIFIED");
        assertThat(controller.dismiss("l-1").getBody().getStatus()).isEqualTo("DISMISSED");
    }

    @Test
    void missingLessonIsNotFound() {
        when(repository.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> controller.verify("missing"))
                .isInstanceOf(WorkflowNotFoundException.class);
    }

    private static DecisionLesson lesson(String id) {
        return DecisionLesson.builder()
                .id(id)
                .domain("PA")
                .userDecision("APPROVED")
                .ruleSummary("approve when...")
                .status("PROPOSED")
                .hitCount(1)
                .build();
    }
}
