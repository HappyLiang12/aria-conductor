package io.aria.conductor.aria.live;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.web.socket.WebSocketHandler;

import java.util.HashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Phase 1: the live upgrade carries no human authentication. The one contract
 * left is recording the offered subprotocol for the handler.
 */
class LiveHandshakeInterceptorTest {

    private final LiveHandshakeInterceptor interceptor = new LiveHandshakeInterceptor();

    @Test
    void theHandshakeAlwaysCompletesAndRecordsTheOfferedProtocol() {
        ServerHttpRequest request = request();
        Map<String, Object> attributes = new HashMap<>();

        boolean accepted = interceptor.beforeHandshake(request, mock(ServerHttpResponse.class),
                mock(WebSocketHandler.class), attributes);

        assertThat(accepted).isTrue();
        assertThat(attributes).containsEntry(LiveHandshakeInterceptor.OFFERED_PROTOCOL_ATTRIBUTE, "aria-live.v1");
    }

    @Test
    void aClientThatOfferedNoProtocolIsRecordedAsNull() {
        ServerHttpRequest request = mock(ServerHttpRequest.class);
        when(request.getHeaders()).thenReturn(new HttpHeaders());
        Map<String, Object> attributes = new HashMap<>();

        boolean accepted = interceptor.beforeHandshake(request, mock(ServerHttpResponse.class),
                mock(WebSocketHandler.class), attributes);

        assertThat(accepted).isTrue();
        assertThat(attributes).containsEntry(LiveHandshakeInterceptor.OFFERED_PROTOCOL_ATTRIBUTE, null);
    }

    private static ServerHttpRequest request() {
        HttpHeaders headers = new HttpHeaders();
        headers.add(LiveWebSocketHandler.PROTOCOL_HEADER, "aria-live.v1");
        ServerHttpRequest request = mock(ServerHttpRequest.class);
        when(request.getHeaders()).thenReturn(headers);
        return request;
    }
}
