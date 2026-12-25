package io.aria.conductor.common.model;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * Registry row of a remote MCP server reachable over Streamable HTTP/SSE. The tool
 * list is cached from the last successful {@code tools/list} so the engine can route
 * {@code <server>.<tool>} references without a live round trip.
 */
@Entity
@Table(name = "remote_mcp_servers",
        uniqueConstraints = @UniqueConstraint(name = "uk_remote_mcp_servers_name", columnNames = "name"))
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RemoteMcpServer {

    public enum Transport { STREAMABLE_HTTP, SSE }
    public enum Health { UNKNOWN, UP, DOWN }

    @Id
    @Column(length = 36)
    private String id;

    @Column(nullable = false, length = 120)
    private String name;

    @Column(name = "endpoint_url", nullable = false, length = 512)
    private String endpointUrl;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private Transport transport;

    @Column(name = "auth_header_name", length = 120)
    private String authHeaderName;

    @JsonIgnore
    @Column(name = "auth_secret_encrypted", columnDefinition = "TEXT")
    private String authSecretEncrypted;

    @Builder.Default
    @Column(nullable = false)
    private boolean enabled = true;

    @Builder.Default
    @Enumerated(EnumType.STRING)
    @Column(name = "health_status", nullable = false, length = 32)
    private Health healthStatus = Health.UNKNOWN;

    @Column(name = "discovered_tools_json", columnDefinition = "TEXT")
    private String discoveredToolsJson;

    @Column(name = "last_checked_at")
    private Instant lastCheckedAt;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @PrePersist
    void prePersist() {
        if (id == null) id = UUID.randomUUID().toString();
        Instant now = Instant.now();
        if (createdAt == null) createdAt = now;
        if (updatedAt == null) updatedAt = now;
    }

    @PreUpdate
    void preUpdate() {
        updatedAt = Instant.now();
    }

    @JsonIgnore
    public String getAuthSecretEncrypted() {
        return authSecretEncrypted;
    }

    @JsonProperty("hasAuthSecret")
    public boolean isHasAuthSecret() {
        return authSecretEncrypted != null && !authSecretEncrypted.isBlank();
    }
}
