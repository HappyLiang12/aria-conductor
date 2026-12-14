package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.execution.mcp.registry.HealthCheckResult;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerCommand;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerService;
import io.aria.conductor.execution.mcp.registry.RemoteTool;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** Registry of remote MCP servers reachable over Streamable HTTP/SSE. */
@RestController
@RequestMapping("/api/v1/mcp-servers")
public class RemoteMcpServerController {

    private final RemoteMcpServerService service;

    public RemoteMcpServerController(RemoteMcpServerService service) {
        this.service = service;
    }

    @GetMapping
    public ResponseEntity<List<RemoteMcpServer>> list() {
        return ResponseEntity.ok(service.list());
    }

    @PostMapping
    public ResponseEntity<RemoteMcpServer> create(@RequestBody RemoteMcpServerCommand command) {
        return ResponseEntity.status(HttpStatus.CREATED).body(service.create(command));
    }

    @PutMapping("/{id}")
    public ResponseEntity<RemoteMcpServer> update(@PathVariable String id,
                                                  @RequestBody RemoteMcpServerCommand command) {
        return ResponseEntity.ok(service.update(id, command));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id) {
        service.delete(id);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{id}/health-check")
    public ResponseEntity<HealthCheckResult> healthCheck(@PathVariable String id) {
        return ResponseEntity.ok(service.healthCheck(id));
    }

    @GetMapping("/{id}/tools")
    public ResponseEntity<List<RemoteTool>> tools(@PathVariable String id) {
        return ResponseEntity.ok(service.tools(id));
    }
}
