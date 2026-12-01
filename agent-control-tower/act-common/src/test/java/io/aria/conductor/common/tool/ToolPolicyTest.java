package io.aria.conductor.common.tool;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ToolPolicyTest {

    @Test
    void approvalRequiredIsANewPolicyThatIsNeitherReadWriteOperatorOnlyNorGated() {
        assertThat(ToolPolicy.APPROVAL_REQUIRED)
                .isNotEqualTo(ToolPolicy.WORKER_READ)
                .isNotEqualTo(ToolPolicy.WORKER_WRITE)
                .isNotEqualTo(ToolPolicy.OPERATOR_ONLY)
                .isNotEqualTo(ToolPolicy.GATED);
        assertThat(ToolPolicy.valueOf("APPROVAL_REQUIRED")).isEqualTo(ToolPolicy.APPROVAL_REQUIRED);
    }

    @Test
    void theReviewedPolicyOrderIsStableSoOrdinalBasedCallersKeepTheirMeaning() {
        assertThat(ToolPolicy.values()).containsExactly(
                ToolPolicy.WORKER_READ,
                ToolPolicy.WORKER_WRITE,
                ToolPolicy.OPERATOR_ONLY,
                ToolPolicy.GATED,
                ToolPolicy.APPROVAL_REQUIRED);
    }
}
