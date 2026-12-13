package io.aria.conductor.execution.controller;

import io.aria.conductor.execution.maintenance.LegacySetupService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Maintenance surface (plan section 2.2):
 *
 * <ul>
 *   <li>{@code POST /api/v1/maintenance/initialize-builtins} — explicit setup;
 *       idempotent and create-only.</li>
 * </ul>
 *
 * <p>There is no startup hook, scheduler or health-path trigger for this
 * route. Phase 1 removed human authentication: every REST route executes
 * directly as the local operator, so this route hands the setup straight to
 * the service.
 */
@RestController
@RequestMapping("/api/v1/maintenance")
public class MaintenanceController {

    private final LegacySetupService setup;

    public MaintenanceController(LegacySetupService setup) {
        this.setup = setup;
    }

    @PostMapping("/initialize-builtins")
    public ResponseEntity<Object> initializeBuiltins() {
        return ResponseEntity.ok(setup.initializeMissingBuiltins());
    }
}
