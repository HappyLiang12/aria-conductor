package io.aria.conductor.app;

import io.aria.conductor.ActApplication;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.exception.PickupRejectedException;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.execution.kanban.CreateKanbanItemRequest;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanService;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.execution.kanban.KanbanTransitionService;
import io.aria.conductor.execution.kanban.TransitionRequest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The regression test for the reported defect: on a fresh install the seeded SDD
 * role agents used to be the only pickup candidates. V98 removes those fakes and
 * the eligibility authority refuses any agent without an explicit execution
 * placement and Orca runtime identity, so a fresh install with only the reserved
 * Aria row must reject pickup until the operator configures a real worker.
 *
 * <p>The agent set is produced by the real install path, not a fixture: the
 * class carries its own in-memory database (unique name, no cleanup script) so
 * Flyway runs the full migration chain against an empty schema and
 * {@code AriaDefaultAgentInitializer} creates the Aria row at boot.
 *
 * <p>Runs in the Failsafe lane (the class name ends in IntegrationTest, which
 * Surefire excludes).
 */
@SpringBootTest(
        classes = {ActApplication.class, NoopLlmTestConfig.class},
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "spring.datasource.url=jdbc:h2:mem:kanban_pickup_fresh;MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE")
@ActiveProfiles({"test", "noop-llm"})
class KanbanPickupEligibilityIntegrationTest {

    @Autowired
    KanbanService kanbanService;
    @Autowired
    KanbanTransitionService kanbanTransitionService;
    @Autowired
    RunRepository runRepository;
    @Autowired
    AgentRepository agentRepository;

    @Test
    void freshInstallHasNoFakeSddAgentsAndRejectsPickupUntilConfigured() {
        assertThat(agentRepository.findByHealthStatusNot(HealthStatus.RETIRED))
                .as("only the reserved Aria row remains on a fresh install")
                .extracting(agent -> agent.getName())
                .containsExactly("Aria");

        KanbanItem card = kanbanService.create(CreateKanbanItemRequest.builder()
                .title("fresh install dispatch").build());
        long before = runRepository.count();

        assertThatThrownBy(() -> kanbanTransitionService.transition(card.getId(),
                TransitionRequest.builder().status(KanbanStatus.IN_PROGRESS).build()))
                .isInstanceOf(PickupRejectedException.class)
                .satisfies(e -> assertThat(((PickupRejectedException) e).code())
                        .isEqualTo("NO_ELIGIBLE_AGENT"));
        assertThat(kanbanService.get(card.getId()).getStatus()).isEqualTo(KanbanStatus.TODO);
        assertThat(runRepository.count()).isEqualTo(before);
        assertThat(AriaConstants.ARIA_AGENT_ID).isNotNull();
    }

    @Test
    void createRejectsTerminalBirthStatus() {
        assertThatThrownBy(() -> kanbanService.create(CreateKanbanItemRequest.builder()
                .title("born done").status(KanbanStatus.DONE).build()))
                .hasMessageContaining("INVALID_BIRTH_STATUS");
    }

    @Test
    void createRejectsMalformedRunLink() {
        assertThatThrownBy(() -> kanbanService.create(CreateKanbanItemRequest.builder()
                .title("bad link").linkedRunId("not-a-uuid").build()))
                .hasMessageContaining("INVALID_RUN_LINK");
    }
}
