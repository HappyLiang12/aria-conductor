package io.aria.conductor.execution.engine;

import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.llm.LlmToolCall;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

class AgentLoopEngineTest {

    // ── parseTrajectoryToolCalls ─────────────────────────────────────────

    @Test
    void shouldParseToolCallsWithNormalArgs() {
        List<LlmToolCall> parsed = AgentLoopEngine.parseTrajectoryToolCalls(
                "[{\"id\":\"call_1\",\"name\":\"search\",\"arguments\":\"{\\\"query\\\":\\\"cats\\\"}\"}]");

        assertThat(parsed).hasSize(1);
        assertThat(parsed.get(0).id()).isEqualTo("call_1");
        assertThat(parsed.get(0).name()).isEqualTo("search");
        assertThat(parsed.get(0).arguments()).isEqualTo("{\"query\":\"cats\"}");
    }

    @Test
    void shouldParseToolCallsWithEscapedControlCharacters() {
        String argsJson = "{\\n\\t\\r\\\\\\\"";
        List<LlmToolCall> parsed = AgentLoopEngine.parseTrajectoryToolCalls(
                "[{\"id\":\"call_x\",\"name\":\"test_tool\",\"arguments\":\"" + argsJson + "\"}]");

        assertThat(parsed).hasSize(1);
        assertThat(parsed.get(0).arguments()).isEqualTo("{\n\t\r\\\"");
    }

    @Test
    void shouldReturnEmptyOnNullInput() {
        assertThat(AgentLoopEngine.parseTrajectoryToolCalls(null)).isEmpty();
    }

    @Test
    void shouldReturnEmptyOnBlankInput() {
        assertThat(AgentLoopEngine.parseTrajectoryToolCalls("   ")).isEmpty();
    }

    @Test
    void shouldReturnEmptyOnNonArrayJson() {
        assertThat(AgentLoopEngine.parseTrajectoryToolCalls("{\"not\":\"array\"}")).isEmpty();
    }

    @Test
    void shouldReturnEmptyOnInvalidJson() {
        assertThat(AgentLoopEngine.parseTrajectoryToolCalls("not json at all")).isEmpty();
    }

    @Test
    void shouldReturnEmptyOnEmptyArray() {
        List<LlmToolCall> result = AgentLoopEngine.parseTrajectoryToolCalls("[]");
        assertThat(result).isEmpty();
    }

    @Test
    void shouldHandleMultipleToolCalls() {
        List<LlmToolCall> parsed = AgentLoopEngine.parseTrajectoryToolCalls(
                "[{\"id\":\"id1\",\"name\":\"tool_a\",\"arguments\":\"{}\"},"
                        + "{\"id\":\"id2\",\"name\":\"tool_b\",\"arguments\":\"{\\\"x\\\":1}\"}]");

        assertThat(parsed).hasSize(2);
        assertThat(parsed.get(0).id()).isEqualTo("id1");
        assertThat(parsed.get(1).id()).isEqualTo("id2");
    }

    // ── isBlockingGateApproval: kanban review asks never block resume ────

    @Test
    void pendingRunGateApprovalBlocksResume() {
        Approval gate = Approval.builder().runId(UUID.randomUUID())
                .status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL).build();
        assertThat(AgentLoopEngine.isBlockingGateApproval(gate)).isTrue();
    }

    @Test
    void pendingReviewRequestAskDoesNotBlockResume() {
        // The auto REVIEW_REQUEST ask is a display-only HITL prompt created
        // after run completion — resuming a paused run must ignore it.
        Approval ask = Approval.builder().runId(UUID.randomUUID())
                .status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.REVIEW_REQUEST).build();
        assertThat(AgentLoopEngine.isBlockingGateApproval(ask)).isFalse();
    }

    @Test
    void decidedApprovalsDoNotBlockResume() {
        Approval decided = Approval.builder().runId(UUID.randomUUID())
                .status(ApprovalStatus.APPROVED)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL).build();
        assertThat(AgentLoopEngine.isBlockingGateApproval(decided)).isFalse();
    }

    // ── parseMaxIterationsFromConfig: run-level value is a hard cap ─────

    private static Agent agentWithConfig(String config) {
        Agent agent = new Agent();
        agent.setConfig(config);
        return agent;
    }

    @Test
    void runLevelMaxIterationsShouldCapAgentConfig() {
        // P0 regression: user sets maxIterations=1 but agent config says 15 -> must be 1
        Agent agent = agentWithConfig("{\"maxToolCallRounds\":15}");
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 1)).isEqualTo(1);
    }

    @Test
    void runLevelMaxIterationsShouldCapLargerAgentConfig() {
        Agent agent = agentWithConfig("{\"maxToolCallRounds\":200}");
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 50)).isEqualTo(50);
    }

    @Test
    void zeroRunMaxIterationsShouldUseAgentConfig() {
        // 0 means "not set by caller" -> fall back to agent config value
        Agent agent = agentWithConfig("{\"maxToolCallRounds\":15}");
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 0)).isEqualTo(15);
    }

    @Test
    void zeroRunMaxIterationsAndNoConfigShouldUseGlobalDefault() {
        Agent agent = agentWithConfig(null);
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 0)).isEqualTo(50);
    }

    @Test
    void agentConfigUsedWhenLargerThanRunLevel() {
        // run-level cap only lowers, never raises, the agent config value
        Agent agent = agentWithConfig("{\"maxToolCallRounds\":5}");
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 100)).isEqualTo(5);
    }

    @Test
    void invalidConfigShouldFallBackToRunLevel() {
        Agent agent = agentWithConfig("not json");
        assertThat(AgentLoopEngine.parseMaxIterationsFromConfig(agent, 7)).isEqualTo(7);
    }

    // ── parseYamlFinalReview (opt-in chain sign-off) ─────────────────────

    @Test
    void yamlFinalReviewReadsAnExplicitTrue() {
        assertThat(AgentLoopEngine.parseYamlFinalReview("""
                final_review: true
                steps:
                  - agentId: 00000000-0000-0000-0000-000000000001
                    promptTemplate: "do it"
                """)).isTrue();
    }

    @Test
    void yamlFinalReviewIsOffWhenTheKeyIsAbsent() {
        assertThat(AgentLoopEngine.parseYamlFinalReview("""
                name: plain
                steps:
                  - agentId: 00000000-0000-0000-0000-000000000001
                    promptTemplate: "do it"
                """)).isFalse();
    }

    @Test
    void yamlFinalReviewIsOffWhenExplicitlyFalse() {
        assertThat(AgentLoopEngine.parseYamlFinalReview("final_review: false\nsteps: []")).isFalse();
    }

    @Test
    void yamlFinalReviewIsOffForBlankOrNonMapDocuments() {
        assertThat(AgentLoopEngine.parseYamlFinalReview(null)).isFalse();
        assertThat(AgentLoopEngine.parseYamlFinalReview("   ")).isFalse();
        assertThat(AgentLoopEngine.parseYamlFinalReview("- just\n- a list")).isFalse();
    }
}
