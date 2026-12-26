package io.aria.conductor.memory.service;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.memory.dto.AddFactCommand;
import io.aria.conductor.memory.dto.MemoryActor;
import io.aria.conductor.memory.model.MemoryActorType;
import io.aria.conductor.memory.model.MemoryFact;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class LessonMemoryPromotionAdapterTest {

    private final MemoryCommandService commands = mock(MemoryCommandService.class);
    private final LessonMemoryPromotionAdapter adapter = new LessonMemoryPromotionAdapter(commands);

    @BeforeEach
    void factWritesReturnAFreshFact() {
        when(commands.addFactByKey(anyString(), anyString(), any(AddFactCommand.class),
                any(MemoryActor.class))).thenAnswer(invocation ->
                MemoryFact.builder().id(UUID.randomUUID()).build());
    }

    @Test
    void promotesTheRuleOnTheOperatorEntityAndReturnsItsFactId() {
        UUID factId = UUID.randomUUID();
        when(commands.addFactByKey(org.mockito.ArgumentMatchers.eq("PERSON"),
                org.mockito.ArgumentMatchers.eq("person:operator"), any(AddFactCommand.class),
                any(MemoryActor.class))).thenReturn(MemoryFact.builder().id(factId).build());
        DecisionLesson lesson = lesson("Never deploy to the homelab on a Friday");
        lesson.setDomain(null);

        assertThat(adapter.promoteVerifiedLesson(lesson)).contains(factId);

        ArgumentCaptor<AddFactCommand> command = ArgumentCaptor.forClass(AddFactCommand.class);
        ArgumentCaptor<MemoryActor> actor = ArgumentCaptor.forClass(MemoryActor.class);
        verify(commands).addFactByKey(org.mockito.ArgumentMatchers.eq("PERSON"),
                org.mockito.ArgumentMatchers.eq("person:operator"), command.capture(), actor.capture());
        assertThat(command.getValue().valueText()).isEqualTo("Never deploy to the homelab on a Friday");
        assertThat(command.getValue().factKey()).isEqualTo("verified_lesson." + lesson.getId());
        assertThat(actor.getValue().type()).isEqualTo(MemoryActorType.OPERATOR);
    }

    @Test
    void alsoRecordsTheLessonOnTheWorkflowDomainEntityAndPrefersThatFactId() {
        UUID personFactId = UUID.randomUUID();
        UUID workflowFactId = UUID.randomUUID();
        when(commands.addFactByKey(org.mockito.ArgumentMatchers.eq("PERSON"), anyString(),
                any(AddFactCommand.class), any(MemoryActor.class)))
                .thenReturn(MemoryFact.builder().id(personFactId).build());
        when(commands.addFactByKey(org.mockito.ArgumentMatchers.eq("WORKFLOW"),
                org.mockito.ArgumentMatchers.eq("workflow:homelab-uat"), any(AddFactCommand.class),
                any(MemoryActor.class))).thenReturn(MemoryFact.builder().id(workflowFactId).build());
        DecisionLesson lesson = lesson("Always run the QA agent twice");

        assertThat(adapter.promoteVerifiedLesson(lesson)).contains(workflowFactId);

        ArgumentCaptor<AddFactCommand> command = ArgumentCaptor.forClass(AddFactCommand.class);
        verify(commands).addFactByKey(org.mockito.ArgumentMatchers.eq("WORKFLOW"),
                org.mockito.ArgumentMatchers.eq("workflow:homelab-uat"), command.capture(), any(MemoryActor.class));
        assertThat(command.getValue().valueText()).isEqualTo("Always run the QA agent twice");
        verify(commands, never()).addFactByKey(org.mockito.ArgumentMatchers.eq("PERSON"), anyString(),
                any(AddFactCommand.class), any(MemoryActor.class));
    }

    /**
     * QA F2 (live MariaDB): {@code person:operator} was RETIRED, so the operator
     * write was refused. The workflow-domain write must still run and its fact id
     * must be returned instead of {@link Optional#empty()}.
     */
    @Test
    void theWorkflowFactStillLandsWhenTheOperatorEntityIsUnavailable() {
        UUID workflowFactId = UUID.randomUUID();
        when(commands.addFactByKey(org.mockito.ArgumentMatchers.eq("PERSON"),
                org.mockito.ArgumentMatchers.eq("person:operator"), any(AddFactCommand.class),
                any(MemoryActor.class)))
                .thenThrow(new MemoryValidationException(
                        "an ACTIVE fact needs an ACTIVE parent; person:operator is RETIRED"));
        when(commands.addFactByKey(org.mockito.ArgumentMatchers.eq("WORKFLOW"),
                org.mockito.ArgumentMatchers.eq("workflow:homelab-uat"), any(AddFactCommand.class),
                any(MemoryActor.class))).thenReturn(MemoryFact.builder().id(workflowFactId).build());

        assertThat(adapter.promoteVerifiedLesson(lesson("Never deploy on a Friday")))
                .contains(workflowFactId);

        verify(commands).addFactByKey(org.mockito.ArgumentMatchers.eq("WORKFLOW"),
                org.mockito.ArgumentMatchers.eq("workflow:homelab-uat"), any(AddFactCommand.class),
                any(MemoryActor.class));
    }

    @Test
    void skipsTheWorkflowFactWhenTheLessonHasNoDomain() {
        DecisionLesson lesson = lesson("General rule");
        lesson.setDomain("  ");

        adapter.promoteVerifiedLesson(lesson);

        verify(commands, never()).addFactByKey(org.mockito.ArgumentMatchers.eq("WORKFLOW"),
                anyString(), any(AddFactCommand.class), any(MemoryActor.class));
    }

    @Test
    void returnsEmptyWhenTheStoreRefusesTheWrite() {
        when(commands.addFactByKey(anyString(), anyString(), any(AddFactCommand.class),
                any(MemoryActor.class))).thenThrow(new MemoryValidationException("store unavailable"));

        assertThat(adapter.promoteVerifiedLesson(lesson("Anything"))).isEmpty();
    }

    @Test
    void returnsEmptyWithoutALesson() {
        assertThat(adapter.promoteVerifiedLesson(null)).isEmpty();
    }

    private static DecisionLesson lesson(String rule) {
        return DecisionLesson.builder()
                .id(UUID.randomUUID().toString())
                .domain("homelab-uat")
                .userDecision("DENIED")
                .userComment(rule)
                .ruleSummary(rule)
                .status("VERIFIED")
                .hitCount(1)
                .build();
    }
}
