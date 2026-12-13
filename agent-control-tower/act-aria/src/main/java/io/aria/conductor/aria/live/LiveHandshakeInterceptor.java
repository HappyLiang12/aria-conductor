package io.aria.conductor.aria.live;

import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;

import java.util.Map;

/**
 * Records the offered subprotocol for the live handler (Phase 1: no human
 * authentication — the handshake always completes, and the handler closes 4002
 * after {@code ready} only when a protocol was offered and the one Spring
 * accepted is not {@code aria-live.v1}).
 */
@Component
public class LiveHandshakeInterceptor implements HandshakeInterceptor {

    /** Offered {@code Sec-WebSocket-Protocol}, verbatim, or {@code null} when the client sent none. */
    static final String OFFERED_PROTOCOL_ATTRIBUTE = "aria.live.offeredProtocol";

    @Override
    public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response,
            WebSocketHandler wsHandler, Map<String, Object> attributes) {
        attributes.put(OFFERED_PROTOCOL_ATTRIBUTE,
                request.getHeaders().getFirst(LiveWebSocketHandler.PROTOCOL_HEADER));
        return true;
    }

    @Override
    public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response,
            WebSocketHandler wsHandler, Exception exception) {
        // Nothing to do: the session attributes set before the upgrade carry what
        // the handler needs.
    }
}
