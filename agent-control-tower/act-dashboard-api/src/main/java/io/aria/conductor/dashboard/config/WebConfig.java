package io.aria.conductor.dashboard.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.Arrays;

@Configuration("dashboardWebConfig")
public class WebConfig implements WebMvcConfigurer {

    private static final String CORRELATION_ID_HEADER = "X-Correlation-ID";

    private final String[] allowedOriginPatterns;

    public WebConfig(@Value("${aria.cors.allowed-origin-patterns:http://localhost:*,http://127.0.0.1:*,https://*.ts.net,http://*.ts.net}") String allowedOriginPatterns) {
        this.allowedOriginPatterns = Arrays.stream(allowedOriginPatterns.split(","))
                .map(String::trim)
                .filter(pattern -> !pattern.isEmpty())
                .toArray(String[]::new);
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        // Configurable origin patterns: loopback for local dev and *.ts.net for the
        // Tailscale MagicDNS host the UAT dashboard is opened from.
        registry.addMapping("/**")
                .allowedOriginPatterns(allowedOriginPatterns)
                .allowedMethods("GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS")
                .allowedHeaders("*")
                .exposedHeaders(CORRELATION_ID_HEADER)
                .maxAge(3600)
                .allowCredentials(false);
    }
}
