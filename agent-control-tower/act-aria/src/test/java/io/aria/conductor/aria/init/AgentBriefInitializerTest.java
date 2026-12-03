package io.aria.conductor.aria.init;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.Agent;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class AgentBriefInitializerTest {

    private final AgentRepository agents = mock(AgentRepository.class);
    private final AgentBriefInitializer initializer = new AgentBriefInitializer(agents);

    @Test
    void fillsOnlyMissingBriefsAndNeverOverwrites() {
        Agent aria = Agent.builder().id(AriaConstants.ARIA_AGENT_ID).name("Aria").build();
        Agent ba = Agent.builder().id(UUID.fromString("ba000000-0000-0000-0000-000000000001"))
                .name("SDD BA Agent").description("operator text").build();
        when(agents.findById(AriaConstants.ARIA_AGENT_ID)).thenReturn(Optional.of(aria));
        when(agents.findById(UUID.fromString("ba000000-0000-0000-0000-000000000001")))
                .thenReturn(Optional.of(ba));
        when(agents.findById(UUID.fromString("de000000-0000-0000-0000-000000000002")))
                .thenReturn(Optional.empty());
        when(agents.findById(UUID.fromString("aa000000-0000-0000-0000-000000000003")))
                .thenReturn(Optional.empty());

        initializer.seedBriefs();

        ArgumentCaptor<Agent> saved = ArgumentCaptor.forClass(Agent.class);
        verify(agents, times(1)).save(saved.capture());
        assertThat(saved.getValue().getId()).isEqualTo(AriaConstants.ARIA_AGENT_ID);
        assertThat(saved.getValue().getDescription()).contains("控制塔主助手");
        assertThat(ba.getDescription()).isEqualTo("operator text");

        // Idempotent: the filled row is non-null on the next run and is not saved again.
        when(agents.findById(AriaConstants.ARIA_AGENT_ID)).thenReturn(Optional.of(aria));
        initializer.seedBriefs();
        verify(agents, times(1)).save(any());
        verify(agents, never()).save(ba);
    }

    @Test
    void anEmptyBriefListTouchesNothing() {
        when(agents.findById(any())).thenReturn(Optional.empty());
        initializer.seedBriefs();
        verify(agents, never()).save(any());
    }
}
