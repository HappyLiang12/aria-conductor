package io.aria.conductor.aria.live;

import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class ApprovalModeTest {

    @Test
    void parsesCaseInsensitivelyAndFailsToAsk() {
        assertThat(ApprovalMode.parse("auto")).isEqualTo(ApprovalMode.AUTO);
        assertThat(ApprovalMode.parse(" FULL ")).isEqualTo(ApprovalMode.FULL);
        assertThat(ApprovalMode.parse("ask")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse("turbo")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse(null)).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse("")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.AUTO.wireName()).isEqualTo("auto");
        assertThat(ApprovalMode.ASK.settlesPolicy()).isFalse();
        assertThat(ApprovalMode.FULL.settlesPolicy()).isTrue();
    }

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
