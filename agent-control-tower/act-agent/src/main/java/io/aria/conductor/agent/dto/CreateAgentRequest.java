package io.aria.conductor.agent.dto;

import io.aria.conductor.common.model.AgentOrigin;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.Map;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CreateAgentRequest {

    @NotBlank(message = "Agent name is required")
    @Size(max = 100, message = "Agent name must be at most 100 characters")
    private String name;

    private String description;

    @NotNull(message = "Agent type is required")
    private AgentType agentType;

    private String role;

    @Size(max = 120, message = "Model must be at most 120 characters")
    @Pattern(
            regexp = "^[A-Za-z0-9._:/@-]*$",
            message = "Model must contain only letters, digits, spaces-free symbols . _ : / @ -")
    private String model;

    private String provider;

    private String adkProvider;

    /** Where the runs execute; omitted values default to {@code SANDBOX}. */
    private ExecutionMode executionMode;

    /** How a Host run obtains its working directory; {@code WORKTREE} when a path is given. */
    private WorkspaceMode workspaceMode;

    /** The admitted repository (worktree) or explicitly selected directory (direct). */
    private String workspacePath;

    /** Optional base ref used when creating a worktree. */
    private String workspaceBaseRef;

    @Size(max = 64, message = "orcaAgentId must be at most 64 characters")
    private String orcaAgentId;

    @Size(max = 255, message = "orcaModelId must be at most 255 characters")
    private String orcaModelId;

    @Size(max = 32, message = "orcaEffort must be at most 32 characters")
    @Pattern(
            regexp = "(?i)^(low|medium|high|xhigh|max)?$",
            message = "orcaEffort must be one of low, medium, high, xhigh, max")
    private String orcaEffort;

    @Size(max = 32, message = "worktreeMode must be at most 32 characters")
    @Pattern(
            regexp = "(?i)^(EPHEMERAL|PERSISTENT|EXISTING)?$",
            message = "worktreeMode must be one of EPHEMERAL, PERSISTENT, EXISTING")
    private String worktreeMode;

    @Size(max = 512, message = "worktreeSelector must be at most 512 characters")
    private String worktreeSelector;

    private Map<String, Object> config;

    /**
     * Who owns this agent (V84). Omitted = {@code USER}; the operator create path
     * never needs to send it. Automated suites send {@code E2E} together with an
     * expiry so the row is recognisable as ephemeral test data.
     */
    private AgentOrigin origin;

    /**
     * Ephemeral lifetime of an {@code E2E} agent. Required when {@code origin} is
     * {@code E2E}: without it housekeeping could never tell when the row became
     * leftover test data.
     */
    private Instant expiresAt;

    /** Split-brain guard: an E2E agent without an expiry is refused with a 400. */
    @AssertTrue(message = "expiresAt is required when origin is E2E")
    @com.fasterxml.jackson.annotation.JsonIgnore
    public boolean isExpiryPresentForTestOrigin() {
        return origin != AgentOrigin.E2E || expiresAt != null;
    }
}
