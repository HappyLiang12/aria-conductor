package io.aria.conductor.aria.live;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.support.DefaultHandshakeHandler;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

import java.util.Arrays;

/**
 * Registers the live socket at exactly {@code /api/v1/aria/live} (spec X1).
 *
 * <p>{@link LiveUpgradeFilter} is a component of its own so a plain GET is
 * answered 426 without an MVC mapping shadowing the handler here.
 */
@Configuration
@EnableWebSocket
@EnableConfigurationProperties(LiveProperties.class)
public class LiveWebSocketConfig implements WebSocketConfigurer {

    private final LiveWebSocketHandler handler;
    private final LiveHandshakeInterceptor interceptor;
    private final LiveProperties properties;

    public LiveWebSocketConfig(LiveWebSocketHandler handler, LiveHandshakeInterceptor interceptor,
            LiveProperties properties) {
        this.handler = handler;
        this.interceptor = interceptor;
        this.properties = properties;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, LiveUpgradeFilter.PATH)
                .addInterceptors(interceptor)
                .setAllowedOriginPatterns(allowedOriginPatterns(properties.allowedOriginPatterns()))
                .setHandshakeHandler(handshakeHandler());
    }

    /**
     * A page from any other origin is refused at the handshake, so a cross-site tab cannot
     * ride the loopback auto-authority. A native client (the phone, the glasses, the smoke
     * script) sends no {@code Origin} and is unaffected. {@code aria.live.allowed-origin-patterns}
     * is comma-separated; blanks are ignored and an effectively empty setting keeps the defaults.
     */
    static String[] allowedOriginPatterns(String configured) {
        String[] patterns = configured == null ? new String[0] : Arrays.stream(configured.split(","))
                .map(String::trim)
                .filter(pattern -> !pattern.isEmpty())
                .toArray(String[]::new);
        return patterns.length == 0
                ? LiveProperties.DEFAULT_ALLOWED_ORIGIN_PATTERNS.split(",")
                : patterns;
    }

    /**
     * The container has to admit what the handler itself judges: a legal image frame is
     * 256 KiB of base64, far past the container's 8 KiB default, and a 33 KiB audio frame
     * must reach the handler so it can be dropped there rather than tear the socket down
     * with 1009. The handler's own caps (64 KiB text, 32 KiB binary, 320 KiB frame
     * envelope) are the effective limits; these only give it the message to measure.
     *
     * <p>512 KiB is the ceiling of that arrangement, not a protocol limit: a text frame
     * larger than it is refused by the container with 1009 before the handler runs. The
     * buffer is container-wide, so the STOMP endpoint co-tenant ({@code /ws/events}) gets
     * the same headroom; its frames were never near 8 KiB and nothing else changes.
     */
    /**
     * The container buffer sizes only matter when live is enabled, and the bean needs a
     * real Jakarta WebSocket container: a MOCK servlet test context has no
     * {@code ServerContainer} attribute, so building this bean unconditionally breaks
     * every non-web test context that loads the application.
     */
    @Bean
    @ConditionalOnProperty(name = "aria.live.enabled", havingValue = "true")
    public ServletServerContainerFactoryBean webSocketContainer() {
        ServletServerContainerFactoryBean container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(512 * 1024);
        container.setMaxBinaryMessageBufferSize(64 * 1024);
        return container;
    }

    /**
     * The supported-protocol list is what makes Spring echo {@code aria-live.v1}
     * when the client offers it (Spring 6.2 negotiates on the handshake handler,
     * not on the registration). An offer that does not match is still accepted
     * and refused by the handler after {@code ready}.
     */
    private static DefaultHandshakeHandler handshakeHandler() {
        DefaultHandshakeHandler handshakeHandler = new DefaultHandshakeHandler();
        handshakeHandler.setSupportedProtocols(LiveWebSocketHandler.PROTOCOL);
        return handshakeHandler;
    }
}
