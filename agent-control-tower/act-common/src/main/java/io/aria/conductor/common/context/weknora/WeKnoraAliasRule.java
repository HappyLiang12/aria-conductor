package io.aria.conductor.common.context.weknora;

import java.util.List;

/**
 * One operator-configured alias rule: when the natural question contains any of the
 * {@code triggers}, the planner also searches for each of the {@code queries}.
 *
 * <p>Both lists are immutable copies. An empty trigger or query list makes the rule inert
 * (it expands to nothing) but never invalid, so one malformed entry cannot disable the
 * rest of the dictionary.
 */
public record WeKnoraAliasRule(List<String> triggers, List<String> queries) {

    public WeKnoraAliasRule {
        triggers = triggers == null ? List.of() : List.copyOf(triggers);
        queries = queries == null ? List.of() : List.copyOf(queries);
    }
}
