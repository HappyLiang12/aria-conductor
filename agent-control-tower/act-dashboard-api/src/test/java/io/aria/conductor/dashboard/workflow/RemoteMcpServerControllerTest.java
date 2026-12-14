package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.execution.mcp.registry.HealthCheckResult;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerCommand;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerService;
import io.aria.conductor.execution.mcp.registry.RemoteTool;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class RemoteMcpServerControllerTest {

    private final RemoteMcpServerService service = mock(RemoteMcpServerService.class);
    private final RemoteMcpServerController controller = new RemoteMcpServerController(service);

    @Test
    void crudHealthCheckAndToolsDelegate() {
        RemoteMcpServer server = RemoteMcpServer.builder()
                .id("srv-1").name("crm").endpointUrl("https://crm.example/mcp")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .healthStatus(RemoteMcpServer.Health.UNKNOWN).enabled(true).build();
        RemoteMcpServerCommand command = new RemoteMcpServerCommand("crm",
                "https://crm.example/mcp", RemoteMcpServer.Transport.STREAMABLE_HTTP,
                null, null, true);
        RemoteTool tool = new RemoteTool("lookup", "lookup", null);
        when(service.list()).thenReturn(List.of(server));
        when(service.create(command)).thenReturn(server);
        when(service.update("srv-1", command)).thenReturn(server);
        when(service.healthCheck("srv-1")).thenReturn(new HealthCheckResult(true, null, List.of(tool)));
        when(service.tools("srv-1")).thenReturn(List.of(tool));

        assertThat(controller.list().getBody()).containsExactly(server);
        assertThat(controller.create(command).getStatusCode().value()).isEqualTo(201);
        assertThat(controller.update("srv-1", command).getBody()).isSameAs(server);
        assertThat(controller.healthCheck("srv-1").getBody().healthy()).isTrue();
        assertThat(controller.tools("srv-1").getBody()).containsExactly(tool);
        assertThat(controller.delete("srv-1").getStatusCode().value()).isEqualTo(204);
        verify(service).delete("srv-1");
    }
}
