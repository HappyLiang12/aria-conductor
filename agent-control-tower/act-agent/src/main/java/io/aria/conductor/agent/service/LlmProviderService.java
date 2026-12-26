package io.aria.conductor.agent.service;

import io.aria.conductor.agent.dto.LlmProviderRequest;
import io.aria.conductor.agent.dto.LlmProviderResponse;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.LlmProvider;
import io.aria.conductor.common.model.LlmProviderType;
import io.aria.conductor.common.security.OutboundUrlGuard;
import io.aria.conductor.agent.repository.LlmProviderRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Slf4j
@Service
public class LlmProviderService {

    private static final int MAX_LOGGED_BODY_CHARS = 500;
    private static final Pattern GITHUB_PAT = Pattern.compile("\\bgh[pousr]_[A-Za-z0-9]{20,}\\b");
    private static final Pattern GITHUB_FINE_GRAINED =
            Pattern.compile("\\bgithub_pat_[A-Za-z0-9_]{20,}\\b");
    private static final Pattern PROVIDER_KEY = Pattern.compile("\\bsk-[A-Za-z0-9_-]{16,}\\b");
    private static final Pattern AWS_ACCESS_KEY = Pattern.compile("\\bAKIA[0-9A-Z]{16}\\b");
    private static final Pattern BEARER =
            Pattern.compile("(?i)(bearer\\s+)[A-Za-z0-9._~+/=-]{8,}");
    private static final Pattern NAMED_SECRET_JSON_VALUE = Pattern.compile(
            "(?i)(\\\\?\"(?:token|access[_-]?token|api[_-]?key|secret|password|authorization)\\\\?\"\\s*:\\s*)(\\\\?\")((?:[^\"\\\\]|\\\\.)*?)\\2(?=[\\s,}\\]]|$)");

    private final LlmProviderRepository providerRepository;
    private final HttpClient httpClient;
    private final ObjectMapper objectMapper;
    @Value("${aria.security.allow-loopback-urls:true}")
    private boolean allowLoopbackUrls = true;

    public LlmProviderService(LlmProviderRepository providerRepository) {
        this.providerRepository = providerRepository;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(10))
                .build();
        this.objectMapper = new ObjectMapper();
    }

    @Transactional
    public LlmProviderResponse create(LlmProviderRequest request) {
        log.info("Creating LLM provider: name={}, type={}", request.getName(), request.getType());

        LlmProvider provider = LlmProvider.builder()
                .name(request.getName())
                .type(request.getType())
                .baseUrl(request.getBaseUrl())
                .apiKey(request.getApiKey())
                .defaultModel(request.getDefaultModel())
                .defaultMaxTokens(request.getMaxTokens() != null ? request.getMaxTokens() : 4096)
                .active(false)
                .build();

        LlmProvider saved = providerRepository.save(provider);
        log.info("LLM provider created: id={}", saved.getId());
        return toResponse(saved);
    }

    @Transactional(readOnly = true)
    public List<LlmProviderResponse> listAll() {
        return providerRepository.findAll().stream()
                .map(this::toResponse)
                .collect(Collectors.toList());
    }

    @Transactional(readOnly = true)
    public LlmProviderResponse getById(UUID id) {
        return toResponse(findOrThrow(id));
    }

    @Transactional
    public LlmProviderResponse update(UUID id, LlmProviderRequest request) {
        LlmProvider provider = findOrThrow(id);
        log.info("Updating LLM provider: id={}", id);

        if (request.getName() != null) provider.setName(request.getName());
        if (request.getType() != null) provider.setType(request.getType());
        if (request.getBaseUrl() != null) provider.setBaseUrl(request.getBaseUrl());
        if (request.getApiKey() != null) provider.setApiKey(request.getApiKey());
        if (request.getDefaultModel() != null) provider.setDefaultModel(request.getDefaultModel());
        if (request.getMaxTokens() != null) provider.setDefaultMaxTokens(request.getMaxTokens());

        LlmProvider saved = providerRepository.save(provider);
        return toResponse(saved);
    }

    @Transactional
    public void delete(UUID id) {
        LlmProvider provider = findOrThrow(id);
        log.info("Deleting LLM provider: id={}, name={}", id, provider.getName());
        providerRepository.delete(provider);
    }

    @Transactional
    public LlmProviderResponse activate(UUID id) {
        LlmProvider provider = findOrThrow(id);
        log.info("Activating LLM provider: id={}, name={}", id, provider.getName());

        // If this provider is already active, no-op
        if (provider.isActive()) {
            log.info("LLM provider already active: id={}", id);
            return toResponse(provider);
        }

        // Deactivate any currently active provider (if different from target)
        providerRepository.findByActiveTrue().ifPresent(currentActive -> {
            if (!currentActive.getId().equals(provider.getId())) {
                currentActive.setActive(false);
                providerRepository.save(currentActive);
                log.info("Deactivated previous active provider: id={}", currentActive.getId());
            }
        });

        provider.setActive(true);
        LlmProvider saved = providerRepository.save(provider);
        log.info("LLM provider activated: id={}", saved.getId());
        return toResponse(saved);
    }

    @Transactional(readOnly = true)
    public LlmProvider getActiveProvider() {
        return providerRepository.findByActiveTrue().orElse(null);
    }

    /**
     * Test connectivity by sending a simple "hello" completion request.
     * Returns true if the provider responds successfully.
     */
    public boolean testConnection(UUID id) {
        LlmProvider provider = findOrThrow(id);
        log.info("Testing connection for LLM provider: id={}, name={}", id, provider.getName());

        try {
            String baseUrl = provider.getBaseUrl();
            if (baseUrl == null || baseUrl.isBlank()) {
                log.warn("LLM provider connection test failed: id={}, baseUrl is missing", id);
                return false;
            }
            LlmProviderType type = provider.getType();
            if (type == null) {
                log.warn("LLM provider connection test failed: id={}, type is missing", id);
                return false;
            }
            String apiKey = provider.getApiKey();
            if (apiKey == null || apiKey.isBlank()) {
                log.warn("LLM provider connection test failed: id={}, apiKey is missing", id);
                return false;
            }
            baseUrl = baseUrl.trim();
            if (baseUrl.endsWith("/")) {
                baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
            }

            String url = baseUrl + "/chat/completions";
            OutboundUrlGuard.validate(url, allowLoopbackUrls);
            boolean azure = type == LlmProviderType.AZURE;
            String authHeader = azure ? "api-key" : "Authorization";

            ObjectNode body = objectMapper.createObjectNode();
            body.put("model", provider.getDefaultModel());
            body.put("max_tokens", 5);
            ArrayNode messages = body.putArray("messages");
            ObjectNode msg = messages.addObject();
            msg.put("role", "user");
            msg.put("content", "Hi");
            String jsonBody = objectMapper.writeValueAsString(body);

            String headerValue = azure ? apiKey : "Bearer " + apiKey;

            java.net.http.HttpRequest httpRequest = java.net.http.HttpRequest.newBuilder()
                    .uri(java.net.URI.create(url))
                    .header("Content-Type", "application/json")
                    .header(authHeader, headerValue)
                    .POST(java.net.http.HttpRequest.BodyPublishers.ofString(jsonBody))
                    .timeout(java.time.Duration.ofSeconds(30))
                    .build();

            java.net.http.HttpResponse<String> response = httpClient.send(
                    httpRequest, java.net.http.HttpResponse.BodyHandlers.ofString());

            boolean success = response.statusCode() >= 200 && response.statusCode() < 300;
            if (success) {
                log.info("LLM provider connection test successful: id={}", id);
            } else {
                log.warn("LLM provider connection test failed: id={}, status={}, body={}",
                        id, response.statusCode(),
                        sanitizeLoggedBody(response.body(), apiKey));
            }
            return success;
        } catch (Exception e) {
            log.error("LLM provider connection test error: id={}", id, e);
            return false;
        }
    }

    static String sanitizeLoggedBody(String body, String apiKey) {
        if (body == null || body.isEmpty()) {
            return "";
        }
        String redacted = body;
        if (apiKey != null && !apiKey.isBlank()) {
            redacted = redacted.replace(apiKey, "[REDACTED]");
        }
        redacted = GITHUB_PAT.matcher(redacted).replaceAll("[REDACTED]");
        redacted = GITHUB_FINE_GRAINED.matcher(redacted).replaceAll("[REDACTED]");
        redacted = PROVIDER_KEY.matcher(redacted).replaceAll("[REDACTED]");
        redacted = AWS_ACCESS_KEY.matcher(redacted).replaceAll("[REDACTED]");
        redacted = BEARER.matcher(redacted).replaceAll("$1[REDACTED]");
        redacted = NAMED_SECRET_JSON_VALUE.matcher(redacted)
                .replaceAll("$1$2[REDACTED]$2");
        redacted = redacted.replace('\n', ' ').replace('\r', ' ');
        if (redacted.length() > MAX_LOGGED_BODY_CHARS) {
            redacted = redacted.substring(0, MAX_LOGGED_BODY_CHARS) + "...";
        }
        return redacted;
    }

    private LlmProvider findOrThrow(UUID id) {
        return providerRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("LlmProvider", id));
    }

    private LlmProviderResponse toResponse(LlmProvider provider) {
        return LlmProviderResponse.builder()
                .id(provider.getId())
                .name(provider.getName())
                .type(provider.getType())
                .baseUrl(provider.getBaseUrl())
                .apiKeyMasked(maskApiKey(provider.getApiKey()))
                .defaultModel(provider.getDefaultModel())
                .defaultMaxTokens(provider.getDefaultMaxTokens())
                .active(provider.isActive())
                .createdAt(provider.getCreatedAt())
                .updatedAt(provider.getUpdatedAt())
                .build();
    }

    private String maskApiKey(String apiKey) {
        if (apiKey == null || apiKey.length() <= 4) {
            return "****";
        }
        return "****" + apiKey.substring(apiKey.length() - 4);
    }
}
