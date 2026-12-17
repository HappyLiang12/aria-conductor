package io.aria.conductor.agent.service;

import io.aria.conductor.agent.dto.AgentResponse;
import io.aria.conductor.agent.dto.AgentTemplateDTO;
import io.aria.conductor.agent.dto.CreateAgentRequest;
import io.aria.conductor.common.model.AgentType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AgentTemplateServiceTest {

    @Mock AgentService agentService;
    @InjectMocks AgentTemplateService service;

    @Test
    void listTemplates_exposesTheThreeSddRolesAndFourPaSpecialists() {
        List<AgentTemplateDTO> templates = service.listTemplates();

        assertThat(templates).hasSize(7);
        assertThat(templates).extracting(AgentTemplateDTO::getId)
                .containsExactlyInAnyOrder(
                        "ba", "dev", "qa",
                        "inbox", "calendar", "travel", "errands");
        assertThat(templates)
                .filteredOn(t -> List.of("ba", "dev", "qa").contains(t.getId()))
                .allSatisfy(t -> {
                    assertThat(t.getAgentType()).isEqualTo(AgentType.ADK);
                    // CREW-F13: no hardcoded model/provider aliases; the agent
                    // inherits the active LLM provider's default.
                    assertThat(t.getModel()).isEmpty();
                    assertThat(t.getProvider()).isEmpty();
                    // Task 18 cutover: the removed langchain provider is never a template
                    // default; the templates seed the supported orca core.
                    assertThat(t.getAdkProvider()).isEqualTo("orca");
                    assertThat(t.getLabel()).isNotBlank();
                    assertThat(t.getDescription()).isNotBlank();
                });
    }

    @Test
    void listTemplates_neverCarriesAHardcodedModelOrProviderAlias() {
        assertThat(service.listTemplates()).allSatisfy(t -> {
            assertThat(t.getModel()).isEmpty();
            assertThat(t.getProvider()).isEmpty();
        });
    }

    @Test
    void listTemplates_exposesThePaStarterPackMetadata() {
        Map<String, AgentTemplateDTO> byId = service.listTemplates().stream()
                .collect(Collectors.toMap(AgentTemplateDTO::getId, t -> t));

        Map<String, String> expectedLabels = Map.of(
                "inbox", "Inbox Triage Agent",
                "calendar", "Calendar Planner Agent",
                "travel", "Travel Concierge Agent",
                "errands", "Errands Assistant Agent");
        Map<String, String> expectedDescriptions = Map.of(
                "inbox", "Triages email threads, drafts concise replies, and gates anything before sending.",
                "calendar", "Resolves scheduling conflicts, proposes slots, and protects focus time.",
                "travel", "Compares itineraries, checks budgets, and gates bookings before purchase.",
                "errands", "Tracks packages, renewals, and everyday personal errands.");

        expectedLabels.forEach((id, label) -> {
            assertThat(byId.get(id)).isNotNull();
            assertThat(byId.get(id).getLabel()).isEqualTo(label);
            assertThat(byId.get(id).getRole()).isEqualTo(id);
            assertThat(byId.get(id).getDescription()).isEqualTo(expectedDescriptions.get(id));
            assertThat(byId.get(id).getModel()).isEmpty();
        });
    }

    @Test
    void listTemplates_devTemplateCarriesRoleSpecificMetadata() {
        AgentTemplateDTO dev = service.listTemplates().stream()
                .filter(t -> t.getId().equals("dev")).findFirst().orElseThrow();

        assertThat(dev.getRole()).isEqualTo("dev");
        assertThat(dev.getLabel()).isEqualTo("Developer Agent");
        // CREW-F13: the created agent inherits the active provider default rather
        // than a stale ali-copilot/alibaba pair.
        assertThat(dev.getModel()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"dev", "DEV", "Dev", "ba", "qa", "QA"})
    void createFromTemplate_isCaseInsensitiveAndDelegatesMatchingTemplate(String name) {
        UUID createdId = UUID.randomUUID();
        when(agentService.createAgent(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.eq(false)))
                .thenReturn(AgentResponse.builder().id(createdId).build());

        AgentResponse response = service.createFromTemplate(name);

        assertThat(response.getId()).isEqualTo(createdId);

        ArgumentCaptor<CreateAgentRequest> captor = ArgumentCaptor.forClass(CreateAgentRequest.class);
        // Templates deploy fixed names, so the template path opts out of the
        // active-name uniqueness guard that protects manual creates.
        verify(agentService).createAgent(captor.capture(), org.mockito.ArgumentMatchers.eq(false));
        assertThat(captor.getValue().getRole()).isEqualTo(name.toLowerCase());
        assertThat(captor.getValue().getAgentType()).isEqualTo(AgentType.ADK);
    }

    @Test
    void createFromTemplate_unknownName_isRejectedWithoutCreatingAgent() {
        assertThatThrownBy(() -> service.createFromTemplate("architect"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("architect");
        verify(agentService, never()).createAgent(org.mockito.ArgumentMatchers.any());
        verify(agentService, never()).createAgent(
                org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyBoolean());
    }
}
