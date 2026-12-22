package io.aria.conductor.agent.dto;

import io.aria.conductor.common.model.AgentOrigin;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class AgentResponse {

    private UUID id;
    private String name;
    private String description;
    private AgentType agentType;
    private String role;
    private String model;
    private String provider;
    private String adkProvider;
    private ExecutionMode executionMode;
    private WorkspaceMode workspaceMode;
    private String workspacePath;
    private String workspaceBaseRef;
    private String orcaAgentId;
    private String orcaModelId;
    private String orcaEffort;
    private String worktreeMode;
    private String worktreeSelector;
    private String config;
    private HealthStatus healthStatus;
    /** Provenance (V84): {@code USER} for operator-owned rows, {@code E2E} for test data. */
    private AgentOrigin origin;
    private Instant expiresAt;
    private Instant createdAt;
    private Instant updatedAt;
    private Instant retiredAt;
    private boolean pickupEligible;
    private List<String> pickupIneligibleReasons;
    private Instant lastProbedAt;
    private List<String> skills;
}
