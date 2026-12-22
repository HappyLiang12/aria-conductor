package io.aria.conductor.agent.dto;

import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.Map;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UpdateAgentRequest {

    private String name;

    private String description;

    private String role;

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

    private Boolean pickupEnabled;
}
