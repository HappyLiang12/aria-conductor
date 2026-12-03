package io.aria.conductor.aria.init;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.Agent;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Seeds a short brief on the reserved agents once, for the live model's fit selection
 * (spec 2026-12-02 agent briefs). Writes only when {@code description} is null or blank, so
 * an operator's edit is never overwritten and the run is idempotent across restarts.
 */
@Slf4j
@Component
public class AgentBriefInitializer {

    private static final Map<UUID, String> BRIEFS = new LinkedHashMap<>();

    static {
        BRIEFS.put(AriaConstants.ARIA_AGENT_ID,
                "控制塔主助手：一般問答、即時資料查詢、跨工具協調；冇更合適嘅 agent 時嘅安全預設。");
        BRIEFS.put(UUID.fromString("ba000000-0000-0000-0000-000000000001"),
                "業務分析：需求釐清、資料蒐集、規格整理。");
        BRIEFS.put(UUID.fromString("de000000-0000-0000-0000-000000000002"),
                "開發：實作、修復、程式碼變更。");
        BRIEFS.put(UUID.fromString("aa000000-0000-0000-0000-000000000003"),
                "測試與驗證：重現、回歸、驗收。");
    }

    private final AgentRepository agents;

    public AgentBriefInitializer(AgentRepository agents) {
        this.agents = agents;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void seedBriefs() {
        int filled = 0;
        for (Map.Entry<UUID, String> entry : BRIEFS.entrySet()) {
            Agent agent = agents.findById(entry.getKey()).orElse(null);
            if (agent == null || (agent.getDescription() != null && !agent.getDescription().isBlank())) {
                continue;
            }
            agent.setDescription(entry.getValue());
            agents.save(agent);
            filled += 1;
        }
        if (filled > 0) {
            log.info("agent briefs seeded: {}", filled);
        }
    }
}
