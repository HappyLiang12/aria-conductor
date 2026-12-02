package io.aria.conductor.execution.housekeeping;

import io.aria.conductor.execution.housekeeping.HousekeepingModel.HousekeepingReceipt;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Daily E2E-only test-data sweep (V84).
 *
 * <p>Retires expired {@code origin=E2E} agents and expires the PENDING post-run
 * review cards of their runs -- nothing else. Legitimately long-lived user data
 * is out of scope by construction: only expired E2E rows are selectors.
 *
 * <p>Opt-in by design: {@code aria.housekeeping.test-data.enabled} defaults to
 * {@code false} (tests and fresh deployments), so enabling the scheduler is a
 * deliberate operator action (env {@code ARIA_HOUSEKEEPING_TEST_DATA_ENABLED}).
 * The one-shot cleanup of legacy rows stays the operator's Housekeeping run.
 *
 * <p>The sweep shares the housekeeping execute single-flight: when an operator
 * execute is in flight it is skipped, never interleaved. Selectors and side
 * effects are unit-tested directly; this class only owns the trigger and the gate.
 */
@Slf4j
@Component
public class TestDataSweepTask {

    private final HousekeepingService housekeepingService;

    @Value("${aria.housekeeping.test-data.enabled:false}")
    private boolean enabled;

    public TestDataSweepTask(HousekeepingService housekeepingService) {
        this.housekeepingService = housekeepingService;
    }

    @Scheduled(cron = "${aria.housekeeping.test-data.cron:0 17 3 * * *}")
    public void sweep() {
        if (!enabled) {
            log.debug("Test-data sweep disabled (aria.housekeeping.test-data.enabled=false)");
            return;
        }
        HousekeepingReceipt receipt = housekeepingService.sweepExpiredTestData();
        if (receipt != null) {
            log.info("Test-data sweep finished: {}", receipt.categories());
        }
    }
}
