package io.aria.conductor.execution.housekeeping;

import io.aria.conductor.execution.housekeeping.HousekeepingModel.Exclusions;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.HousekeepingReceipt;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.HousekeepingRequest;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.ScanResult;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Housekeeping S4: cleanup endpoints. Phase 1 removed human authentication:
 * every REST route executes directly as the local operator, so the remaining
 * gate is the explicit body-level {@code confirm} contract below.
 *
 * <p>{@code GET /scan} is strictly read-only; {@code POST /execute} is
 * destructive and also requires an explicit {@code confirm:true} flag (the UI
 * confirm modal is the human gate — the MCP path is additionally gated by the
 * unified tool policy inside the tool callback).
 */
@RestController
@RequestMapping("/api/v1/housekeeping")
public class HousekeepingController {

    private final HousekeepingService housekeepingService;

    public HousekeepingController(HousekeepingService housekeepingService) {
        this.housekeepingService = housekeepingService;
    }

    @GetMapping("/scan")
    public ResponseEntity<ScanResult> scan(
            @RequestParam(required = false, defaultValue = "false") boolean includeStuck) {
        return ResponseEntity.ok(housekeepingService.scan(includeStuck, Exclusions.empty()));
    }

    @PostMapping("/execute")
    public ResponseEntity<?> execute(@RequestBody HousekeepingRequest request) {
        // Body gate (400 before any service interaction); the service
        // re-checks as defense in depth.
        if (request == null || !request.confirm()
                || request.categories() == null || request.categories().isEmpty()) {
            throw new IllegalArgumentException(
                    "Housekeeping execute requires confirm=true and at least one category");
        }
        HousekeepingReceipt receipt = housekeepingService.execute(request);
        return ResponseEntity.ok(receipt);
    }
}
