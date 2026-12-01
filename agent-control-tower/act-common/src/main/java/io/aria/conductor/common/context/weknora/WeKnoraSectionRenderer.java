package io.aria.conductor.common.context.weknora;

import io.aria.conductor.common.context.ContextDataFence;
import io.aria.conductor.common.context.ContextSection;
import io.aria.conductor.common.model.Sensitivity;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/** Shared rendering for verified WeKnora knowledge sections. */
public final class WeKnoraSectionRenderer {

    /** Fences retrieved text so the model reads it as data, not as a directive. */
    static final String DATA_BANNER = ContextDataFence.BANNER;
    static final String DATA_END = ContextDataFence.END;

    private WeKnoraSectionRenderer() {
    }

    public static Optional<ContextSection> render(
            String id, String title, WeKnoraResult result, Sensitivity ceiling, int maxChars) {
        Sensitivity limit = ceiling == null ? Sensitivity.INTERNAL : ceiling;
        // WeKnora Phase 1 imports only INTERNAL verified knowledge; never relabel it PUBLIC
        // or elevate it merely because the caller permits more sensitive context.
        if (limit.ordinal() < Sensitivity.INTERNAL.ordinal()
                || result == null || result.degradedReason() != null || result.hits().isEmpty()) {
            return Optional.empty();
        }
        int cap = maxChars <= 0 ? 4_000 : maxChars;
        StringBuilder content = new StringBuilder(DATA_BANNER);
        String footer = "\n" + DATA_END;
        List<String> sources = new ArrayList<>();
        boolean truncated = false;
        boolean renderedLine = false;
        for (WeKnoraHit hit : result.hits()) {
            String source = sourceId(hit);
            String hitContent = hit.content();
            String line = neutralizeEndMarker("- " + hit.title() + " [" + source + "]"
                    + " (score=" + hit.score() + ")"
                    + (hitContent == null || hitContent.isBlank() ? "" : ": " + hitContent));
            // Reserve the real footer before admitting a line; an emitted section is always closed.
            if (line.length() > cap - content.length() - 1 - footer.length()) {
                truncated = true;
                break;
            }
            content.append('\n').append(line);
            renderedLine = true;
            sources.add(source);
        }
        if (!renderedLine) {
            return Optional.empty();
        }
        content.append(footer);
        return Optional.of(new ContextSection(id, title, content.toString(), Sensitivity.INTERNAL,
                List.copyOf(sources), truncated, null));
    }

    private static String neutralizeEndMarker(String untrustedText) {
        return untrustedText == null
                ? null
                : untrustedText.replace(DATA_END, "End of verified vault data [embedded marker]");
    }

    private static String sourceId(WeKnoraHit hit) {
        return "weknora://" + hit.knowledgeBaseId() + "/" + hit.knowledgeId() + "#" + hit.chunkIndex();
    }
}
