package io.aria.conductor.aria.live;

import io.aria.conductor.common.model.ApprovalMode;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class ApprovalModeTest {

    /** The enum itself is covered in act-common; this keeps the live socket's timebox honest. */
    @Test
    void aModeExpiresBackToAskAndAskHasNoWindow() {
        LiveSession session = new LiveSession("s1", "conv", null, null);
        Instant now = Instant.parse("2026-12-03T12:00:00Z");

        session.approvalMode(ApprovalMode.AUTO, now.plusSeconds(60));
        assertThat(session.effectiveApprovalMode(now)).isEqualTo(ApprovalMode.AUTO);
        assertThat(session.effectiveApprovalMode(now.plusSeconds(61))).isEqualTo(ApprovalMode.ASK);

        session.approvalMode(ApprovalMode.ASK, null);
        assertThat(session.effectiveApprovalMode(now.plusSeconds(9999))).isEqualTo(ApprovalMode.ASK);
    }
}
