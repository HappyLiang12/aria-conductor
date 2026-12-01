package io.aria.conductor.execution.context;

import io.aria.conductor.common.context.ContextDataFence;
import io.aria.conductor.common.context.ContextMessage;
import io.aria.conductor.common.context.ContextSection;

import java.util.ArrayList;
import java.util.List;

/**
 * The result of budgeting one envelope: the sections that survived (with the
 * per-section caps applied), the history kept after trimming, and every drop
 * reason recorded along the way.
 */
record BudgetResult(
        List<ContextSection> sections,
        List<ContextMessage> history,
        List<String> dropped) {
}

/**
 * Fits one envelope into {@code maxChars} (spec §8.2 steps 5-6): per-section
 * caps first, then the history cap (oldest-first), then the optional sections
 * scaled proportionally to reclaim an overflow, then history trimmed to the
 * global cap, then the optional groups dropped in the fixed order
 * {@code workspace, skills, knowledge, memory}. Identity, policy and goal are
 * never scaled and never dropped.
 *
 * <p>The budget counts the characters actually sent: a section costs its
 * rendered block and a history message costs its content.
 */
final class ContextBudget {

    static final List<String> DROP_ORDER = List.of("workspace", "skills", "knowledge", "memory");

    /** Never scaled, never dropped: the required sections of spec §8.2 step 6. */
    private static final List<String> REQUIRED_GROUPS = List.of("identity", "policy", "goal");

    /** The last line of a section whose content was cut; a cap never splits a line. */
    static final String TRUNCATION_MARKER = "- ... (truncated)";

    private final ContextProperties properties;
    private final int maxChars;

    ContextBudget(ContextProperties properties, int maxChars) {
        this.properties = properties;
        this.maxChars = maxChars;
    }

    BudgetResult apply(List<ContextSection> sections,
                       List<ContextMessage> history,
                       List<String> dropped) {
        List<ContextSection> capped = new ArrayList<>();
        for (ContextSection section : sections) {
            int cap = properties.getCaps().getOrDefault(group(section.id()), Integer.MAX_VALUE);
            if (section.estimatedChars() <= cap) {
                capped.add(section);
                continue;
            }
            ContextSection truncated = truncate(section, cap);
            if (truncated == null) {
                dropped.add(section.id() + ":budget");
            } else {
                capped.add(truncated);
            }
        }

        List<ContextMessage> kept = new ArrayList<>(history);
        int nextOriginalIndex = 0;
        int historyCap = properties.getCaps().getOrDefault("history", Integer.MAX_VALUE);
        while (!kept.isEmpty() && historyChars(kept) > historyCap) {
            kept.remove(0);
            dropped.add("history:dropped:" + nextOriginalIndex++);
        }

        int total = chars(capped, kept);
        // Spec §8.2 step 5: before anything is dropped, shrink the optional
        // sections proportionally to reclaim the overflow. Required sections
        // (identity, policy, goal) and history stay untouched here.
        while (total > maxChars) {
            List<ContextSection> scalable = capped.stream().filter(ContextBudget::scalable).toList();
            int pool = scalable.stream().mapToInt(section -> section.content().length()).sum();
            if (pool == 0) {
                break;
            }
            int overflow = total - maxChars;
            List<ContextSection> scaled = new ArrayList<>(capped.size());
            for (ContextSection section : capped) {
                if (!scalable(section)) {
                    scaled.add(section);
                    continue;
                }
                int share = (int) Math.ceil((double) overflow * section.content().length() / pool);
                int cap = section.content().length() - share;
                ContextSection adjusted = scale(section, cap, dropped);
                if (adjusted != null) {
                    scaled.add(adjusted);
                }
            }
            capped = scaled;
            int reclaimed = chars(capped, kept);
            if (reclaimed >= total) {
                // Nothing left to reclaim line-safely: the drop order takes over.
                break;
            }
            total = reclaimed;
        }

        while (total > maxChars && !kept.isEmpty()) {
            kept.remove(0);
            // Spec §6.6/§8.2 step 8: a drop is recorded by id and index, never by prompt text.
            dropped.add("history:dropped:" + nextOriginalIndex++);
            total = chars(capped, kept);
        }

        for (String group : DROP_ORDER) {
            if (total <= maxChars) {
                break;
            }
            List<ContextSection> matching = capped.stream()
                    .filter(section -> group(section.id()).equals(group))
                    .toList();
            capped.removeAll(matching);
            matching.forEach(section -> dropped.add(section.id() + ":budget"));
            total = chars(capped, kept);
        }

        return new BudgetResult(List.copyOf(capped), List.copyOf(kept), List.copyOf(dropped));
    }

    /** The section family: {@code knowledge:1} and {@code policy.agent} resolve to their group. */
    static String group(String id) {
        int colon = id.indexOf(':');
        int dot = id.indexOf('.');
        int end = colon < 0 ? dot : (dot < 0 ? colon : Math.min(colon, dot));
        return end < 0 ? id : id.substring(0, end);
    }

    /**
     * A section the proportional pass may shrink: optional, and multi-line enough
     * that dropping its trailing lines leaves a non-empty body behind the marker.
     * A single line — even one that merely ends with a newline — has no line
     * boundary to shrink to, so scaling it would mean emptying the section; the
     * drop order decides its fate instead.
     */
    private static boolean scalable(ContextSection section) {
        if (REQUIRED_GROUPS.contains(group(section.id()))) {
            return false;
        }
        String content = section.content();
        int lineEnd = content.indexOf('\n');
        return lineEnd > 0
                && !content.substring(0, lineEnd).isBlank()
                && !content.substring(lineEnd + 1).isBlank();
    }

    /**
     * Fenced sections must either keep a complete body line and the real footer
     * or be dropped. Other sections retain the existing marker-based scaling.
     */
    private static ContextSection scale(ContextSection section, int cap, List<String> dropped) {
        if (isDataFence(section.content())) {
            ContextSection truncated = truncate(section, cap);
            if (truncated == null) {
                dropped.add(section.id() + ":budget");
            }
            return truncated;
        }
        return keepsWholeLine(section, cap) ? truncate(section, cap) : section;
    }

    /**
     * Whether cutting a non-fenced {@code section} to {@code cap} keeps at least
     * one whole, non-blank line beside {@link #TRUNCATION_MARKER}.
     */
    private static boolean keepsWholeLine(ContextSection section, int cap) {
        return !wholeLinesBefore(section.content(), cap).isBlank();
    }

    /**
     * Cuts {@code section} to at most {@code cap} characters at a line boundary.
     * A closed retrieved-data fence reserves its real footer and returns no
     * section unless one complete body line fits. Other sections retain the
     * generic {@link #TRUNCATION_MARKER} behavior.
     */
    private static ContextSection truncate(ContextSection section, int cap) {
        String content = section.content();
        if (content.length() <= cap) {
            return section;
        }
        if (isDataFence(content)) {
            return truncateDataFence(section, cap);
        }
        String clipped = wholeLinesBefore(content, cap) + TRUNCATION_MARKER;
        return new ContextSection(section.id(), section.title(), clipped, section.sensitivity(),
                section.sourceIds(), true, section.degradedReason());
    }

    private static boolean isDataFence(String content) {
        return content.startsWith(ContextDataFence.BANNER)
                && content.endsWith("\n" + ContextDataFence.END);
    }

    private static ContextSection truncateDataFence(ContextSection section, int cap) {
        String content = section.content();
        int bodyStart = ContextDataFence.BANNER.length() + 1;
        int bodyEnd = content.length() - ContextDataFence.END.length() - 1;
        int bodyCap = cap - bodyStart - ContextDataFence.END.length();
        if (bodyEnd < bodyStart || bodyCap <= 0) {
            return null;
        }
        String retained = wholeLinesWithin(content.substring(bodyStart, bodyEnd), bodyCap);
        if (retained.isBlank()) {
            return null;
        }
        String clipped = ContextDataFence.BANNER + "\n" + retained + ContextDataFence.END;
        return new ContextSection(section.id(), section.title(), clipped, section.sensitivity(),
                section.sourceIds(), true, section.degradedReason());
    }

    /**
     * The whole lines of {@code content} that fit before the marker under
     * {@code cap}, or {@code ""} when no whole line fits beside it.
     */
    private static String wholeLinesBefore(String content, int cap) {
        int room = cap - TRUNCATION_MARKER.length() - 1;
        return room <= 0 ? "" : wholeLinesWithin(content, room);
    }

    private static String wholeLinesWithin(String content, int cap) {
        if (cap <= 0) {
            return "";
        }
        String head = content.substring(0, Math.min(cap, content.length()));
        int lineEnd = head.lastIndexOf('\n');
        return lineEnd < 0 ? "" : head.substring(0, lineEnd + 1);
    }

    static int chars(List<ContextSection> sections, List<ContextMessage> history) {
        return renderedChars(sections) + historyChars(history);
    }

    static int historyChars(List<ContextMessage> history) {
        return history.stream().mapToInt(message -> message.content().length()).sum();
    }

    static int renderedChars(List<ContextSection> sections) {
        return ContextAssembler.render(sections).length();
    }
}
