package io.aria.conductor.dashboard.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.security.CredentialRedactor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Operator proxy for the Orca runtime discovery/pairing/monitor surface.
 *
 * <p>Pairing payloads may contain a pairing URL/QR token; the controller never
 * logs request or response bodies.
 */
@RestController
@RequestMapping("/api/v1/runtime/orca")
public class OrcaRuntimeController {

    private final OrcaHttpClient client;

    public OrcaRuntimeController(OrcaHttpClient client) {
        this.client = client;
    }

    @GetMapping("/capabilities")
    public ResponseEntity<Object> capabilities(
            @RequestParam(name = "refresh", defaultValue = "false") boolean refresh) {
        try {
            JsonNode payload = client.getCapabilities(refresh);
            return ResponseEntity.ok(payload);
        } catch (TaskExecutionException e) {
            if (unavailable(e)) {
                return ResponseEntity.ok(degradedCapabilities(e));
            }
            return failure(e);
        }
    }

    @PostMapping("/pair")
    public ResponseEntity<Object> pair(@RequestBody(required = false) OrcaPairRequest request) {
        try {
            String address = request == null ? null : request.getAddress();
            boolean mobile = request != null && Boolean.TRUE.equals(request.getMobile());
            JsonNode payload = client.createPairing(address, mobile);
            return ResponseEntity.ok(payload);
        } catch (TaskExecutionException e) {
            return failure(e);
        }
    }

    @GetMapping("/monitor")
    public ResponseEntity<Object> monitor() {
        try {
            JsonNode payload = client.getMonitor();
            return ResponseEntity.ok(payload);
        } catch (TaskExecutionException e) {
            if (unavailable(e)) {
                return ResponseEntity.ok(degradedMonitor(e));
            }
            return failure(e);
        }
    }

    private static boolean unavailable(TaskExecutionException e) {
        return e.cause() == TaskExecutionException.Cause.TIMEOUT
                || detail(e).contains("unreachable");
    }

    private static Map<String, Object> degradedCapabilities(TaskExecutionException e) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", false);
        body.put("runtimeState", "unavailable");
        body.put("error", CredentialRedactor.redact(detail(e)));
        body.put("agents", List.of());
        body.put("modelsByAgent", Map.of());
        body.put("worktrees", List.of());
        body.put("pairedDeviceCount", 0);
        return body;
    }

    private static Map<String, Object> degradedMonitor(TaskExecutionException e) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("ok", false);
        body.put("runtimeState", "unavailable");
        body.put("error", CredentialRedactor.redact(detail(e)));
        body.put("worktrees", List.of());
        body.put("agents", List.of());
        body.put("workers", List.of());
        body.put("memory", null);
        return body;
    }

    private static String detail(TaskExecutionException e) {
        return e.getMessage() == null || e.getMessage().isBlank()
                ? "Orca runtime request failed"
                : e.getMessage();
    }

    private static ResponseEntity<Object> failure(TaskExecutionException e) {
        String detail = detail(e);
        HttpStatus status;
        String code;
        if (detail.contains("returned HTTP 400")) {
            status = HttpStatus.BAD_REQUEST;
            code = "ORCA_RUNTIME_BAD_REQUEST";
        } else if (e.cause() == TaskExecutionException.Cause.TIMEOUT
                || detail.contains("unreachable")) {
            status = HttpStatus.SERVICE_UNAVAILABLE;
            code = "ORCA_RUNTIME_UNAVAILABLE";
        } else {
            status = HttpStatus.BAD_GATEWAY;
            code = "ORCA_RUNTIME_ERROR";
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("timestamp", Instant.now().toString());
        body.put("status", status.value());
        body.put("error", status.getReasonPhrase());
        body.put("code", code);
        body.put("message", detail);
        return ResponseEntity.status(status).body(body);
    }
}
