package io.aria.conductor.common.model;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ApprovalModeTest {
    @Test
    void parsesWireNamesAndRejectsUnknownAsAsk() {
        assertThat(ApprovalMode.parse("auto")).isEqualTo(ApprovalMode.AUTO);
        assertThat(ApprovalMode.parse(" FULL ")).isEqualTo(ApprovalMode.FULL);
        assertThat(ApprovalMode.parse("ask")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse("turbo")).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.parse(null)).isEqualTo(ApprovalMode.ASK);
        assertThat(ApprovalMode.FULL.settlesPolicy()).isTrue();
        assertThat(ApprovalMode.ASK.settlesPolicy()).isFalse();
    }
}
