package io.aria.conductor.common.context.weknora;

import java.util.List;

/**
 * A WeKnora quick-answer response: the pinned agent, the answer text, its verified
 * citations and the session id a follow-up may continue.
 */
public record WeKnoraAnswer(
        String agentId,
        String answer,
        List<WeKnoraReference> references,
        String sessionId) {

    public WeKnoraAnswer {
        references = references == null ? List.of() : List.copyOf(references);
    }

    @Override
    public String toString() {
        // The answer is model output over retrieved documents and must not be logged;
        // each reference already redacts its own excerpt.
        return "WeKnoraAnswer[agentId=" + agentId + ", answer=<redacted>, references="
                + references + ", sessionId=" + sessionId + "]";
    }
}
