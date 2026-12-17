package io.aria.conductor.agent.service;

import io.aria.conductor.agent.dto.AgentResponse;
import io.aria.conductor.agent.dto.AgentTemplateDTO;
import io.aria.conductor.agent.dto.CreateAgentRequest;
import io.aria.conductor.common.model.AgentType;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;

@Slf4j
@Service
public class AgentTemplateService {

    /**
     * CREW-F13: templates deliberately record no model or provider, so an agent
     * created from a template inherits the active LLM provider's default (the PA
     * starter pack always worked this way). Hardcoded aliases such as
     * {@code ali-copilot} / {@code alibaba} would otherwise travel into every new
     * agent even when that provider is not provisioned.
     */
    private static final Map<String, CreateAgentRequest> TEMPLATES = Map.of(
            "ba", CreateAgentRequest.builder()
                    .name("Business Analyst Agent")
                    .description("Analyzes requirements, writes user stories, "
                            + "and produces structured specification documents")
                    .agentType(AgentType.ADK)
                    .role("ba")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            "dev", CreateAgentRequest.builder()
                    .name("Developer Agent")
                    .description("Implements features, refactors code, "
                            + "and reviews diffs against project conventions")
                    .agentType(AgentType.ADK)
                    .role("dev")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            "qa", CreateAgentRequest.builder()
                    .name("QA Agent")
                    .description("Authors tests, validates flows, "
                            + "and screens evidence packs before release")
                    .agentType(AgentType.ADK)
                    .role("qa")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            // PA Starter Pack: the personal-assistant specialists.
            "inbox", CreateAgentRequest.builder()
                    .name("Inbox Triage Agent")
                    .description("Triages email threads, drafts concise replies, "
                            + "and gates anything before sending.")
                    .agentType(AgentType.ADK)
                    .role("inbox")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            "calendar", CreateAgentRequest.builder()
                    .name("Calendar Planner Agent")
                    .description("Resolves scheduling conflicts, proposes slots, "
                            + "and protects focus time.")
                    .agentType(AgentType.ADK)
                    .role("calendar")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            "travel", CreateAgentRequest.builder()
                    .name("Travel Concierge Agent")
                    .description("Compares itineraries, checks budgets, "
                            + "and gates bookings before purchase.")
                    .agentType(AgentType.ADK)
                    .role("travel")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build(),
            "errands", CreateAgentRequest.builder()
                    .name("Errands Assistant Agent")
                    .description("Tracks packages, renewals, "
                            + "and everyday personal errands.")
                    .agentType(AgentType.ADK)
                    .role("errands")
                    .model("")
                    .provider("")
                    .adkProvider("orca")
                    .build()
    );

    private final AgentService agentService;

    public AgentTemplateService(AgentService agentService) {
        this.agentService = agentService;
    }

    public List<AgentTemplateDTO> listTemplates() {
        return TEMPLATES.entrySet().stream()
                .map(entry -> AgentTemplateDTO.builder()
                        .id(entry.getKey())
                        .label(entry.getValue().getName())
                        .agentType(entry.getValue().getAgentType())
                        .role(entry.getValue().getRole())
                        .model(entry.getValue().getModel())
                        .provider(entry.getValue().getProvider())
                        .adkProvider(entry.getValue().getAdkProvider())
                        .description(entry.getValue().getDescription())
                        .build())
                .toList();
    }

    public AgentResponse createFromTemplate(String templateName) {
        CreateAgentRequest template = TEMPLATES.get(templateName.toLowerCase());
        if (template == null) {
            throw new IllegalArgumentException("Unknown template: " + templateName
                    + ". Available: " + TEMPLATES.keySet());
        }
        log.info("Creating agent from template: {}", templateName);
        // Templates own fixed display names; repeated deploys must keep working
        // even while a previously deployed same-named agent is still active.
        return agentService.createAgent(template, false);
    }
}
