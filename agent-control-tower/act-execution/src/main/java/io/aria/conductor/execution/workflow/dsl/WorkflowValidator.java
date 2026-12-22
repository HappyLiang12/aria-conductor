package io.aria.conductor.execution.workflow.dsl;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Structural validation of a parsed {@link WorkflowSpec}. Everything is checked
 * against the document alone: required fields per node kind, every reference resolves
 * to a declared node (or the {@code END} terminal), and every cycle is bounded by a
 * route that declares {@code max_attempts > 0}.
 */
public class WorkflowValidator {

    public static final String END = "END";

    private static final Pattern TOOL_REFERENCE = Pattern.compile("^[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*$");
    private static final Pattern MCP_SERVER_REFERENCE = Pattern.compile("^[A-Za-z0-9._-]{1,120}$");
    private static final Pattern SAFE_CLI_TOKEN = Pattern.compile("^[^\\s\\x00-\\x1F\\x7F-][^\\s\\x00-\\x1F\\x7F]*$");
    private static final Set<String> ORCA_EFFORTS = Set.of("low", "medium", "high", "xhigh", "max");

    public void validate(WorkflowSpec spec) {
        if (spec == null) {
            throw new WorkflowValidationException(List.of("workflow spec is null"));
        }
        Set<String> errors = new LinkedHashSet<>();
        if (blank(spec.slug())) errors.add("workflow slug is required");
        if (blank(spec.name())) errors.add("workflow name is required");
        if (spec.category() == null) errors.add("workflow category is required");

        Map<String, NodeSpec> byId = new LinkedHashMap<>();
        List<NodeSpec> nodes = spec.nodes() == null ? List.of() : spec.nodes();
        if (nodes.isEmpty()) errors.add("workflow must declare at least one node");
        for (NodeSpec node : nodes) {
            if (node == null) {
                errors.add("workflow node entry must not be null");
                continue;
            }
            if (blank(node.id())) {
                errors.add("node id is required");
                continue;
            }
            if (byId.putIfAbsent(node.id(), node) != null) {
                errors.add("duplicate node id '" + node.id() + "'");
            }
        }

        if (blank(spec.entry())) {
            errors.add("workflow entry node is required");
        } else if (!byId.containsKey(spec.entry())) {
            errors.add("entry node '" + spec.entry() + "' is not defined");
        }

        for (NodeSpec node : byId.values()) {
            validateNode(node, byId, errors);
        }
        validateCycles(byId, errors);

        if (!errors.isEmpty()) {
            throw new WorkflowValidationException(new ArrayList<>(errors));
        }
    }

    private void validateNode(NodeSpec node, Map<String, NodeSpec> byId, Set<String> errors) {
        String id = node.id();
        if (node.kind() == null) {
            errors.add("node '" + id + "' must declare a kind");
        } else {
            switch (node.kind()) {
                case AGENT -> {
                    if (blank(node.agent())) errors.add("AGENT node '" + id + "' must declare an agent");
                }
                case TOOL -> validateToolNode(node, errors);
                case GATE -> validateGateNode(node, errors);
                case REPORT -> {
                    if (blank(node.report())) errors.add("REPORT node '" + id + "' must declare a report");
                }
                case PARALLEL -> validateParallelNode(node, byId, errors);
                case SUBWORKFLOW -> {
                    if (blank(node.subworkflow())) {
                        errors.add("SUBWORKFLOW node '" + id + "' must declare a subworkflow slug");
                    }
                }
            }
        }

        if (!blank(node.next()) && !END.equals(node.next()) && !byId.containsKey(node.next())) {
            errors.add("node '" + id + "' next target '" + node.next() + "' is not defined");
        }

        List<String> mcpServers = node.mcpServers() == null ? List.of() : node.mcpServers();
        for (String server : mcpServers) {
            if (blank(server) || !MCP_SERVER_REFERENCE.matcher(server.trim()).matches()) {
                errors.add("node '" + id + "' mcp_servers entry '" + server
                        + "' must be a registered remote MCP server name or id");
            }
        }
        validateOrcaRouting(node, errors);

        List<RouteSpec> routes = node.routes() == null ? List.of() : node.routes();
        for (RouteSpec route : routes) {
            if (route == null) {
                errors.add("node '" + id + "' has a null route");
                continue;
            }
            if (blank(route.when())) {
                errors.add("node '" + id + "' route must declare a when condition");
            }
            if (blank(route.gotoTarget())) {
                errors.add("node '" + id + "' route must declare a goto target");
            } else if (!END.equals(route.gotoTarget()) && !byId.containsKey(route.gotoTarget())) {
                errors.add("node '" + id + "' route target '" + route.gotoTarget() + "' is not defined");
            }
            if (route.maxAttempts() != null && route.maxAttempts() <= 0) {
                errors.add("node '" + id + "' route max_attempts must be greater than 0");
            }
            if (!blank(route.onExhausted())
                    && !END.equals(route.onExhausted())
                    && !byId.containsKey(route.onExhausted())) {
                errors.add("node '" + id + "' route on_exhausted target '"
                        + route.onExhausted() + "' is not defined");
            }
        }
    }

    private void validateOrcaRouting(NodeSpec node, Set<String> errors) {
        String id = node.id();
        if (!blank(node.orcaAgent()) && !isSafeCliToken(node.orcaAgent(), 64)) {
            errors.add("node '" + id + "' orca_agent must be a single token of at most 64 characters");
        }
        if (!blank(node.model()) && !isSafeCliToken(node.model(), 255)) {
            errors.add("node '" + id + "' model must be a single token of at most 255 characters");
        }
        if (!blank(node.worktree()) && !isSafeCliToken(node.worktree(), 512)) {
            errors.add("node '" + id + "' worktree must be a single token of at most 512 characters");
        }
        if (!blank(node.effort())
                && !ORCA_EFFORTS.contains(node.effort().trim().toLowerCase(java.util.Locale.ROOT))) {
            errors.add("node '" + id + "' effort '" + node.effort()
                    + "' must be one of low, medium, high, xhigh, max");
        }
    }

    private static boolean isSafeCliToken(String value, int maxLength) {
        String trimmed = value.trim();
        return trimmed.length() <= maxLength && SAFE_CLI_TOKEN.matcher(trimmed).matches();
    }

    private void validateToolNode(NodeSpec node, Set<String> errors) {
        String id = node.id();
        if (blank(node.tool())) {
            errors.add("TOOL node '" + id + "' must declare a tool");
        } else if (!TOOL_REFERENCE.matcher(node.tool()).matches()) {
            errors.add("TOOL node '" + id + "' tool reference '" + node.tool()
                    + "' must be '<builtin>' or '<server>.<tool>'");
        }
    }

    private void validateGateNode(NodeSpec node, Set<String> errors) {
        String id = node.id();
        GateSpec gate = node.gate();
        if (gate == null) {
            errors.add("GATE node '" + id + "' must declare a gate");
            return;
        }
        if (gate.mode() == null) {
            errors.add("GATE node '" + id + "' must declare a gate mode");
            return;
        }
        if (gate.mode() == GateMode.SELECT_OPTION
                && (gate.options() == null || gate.options().isEmpty())) {
            errors.add("SELECT_OPTION gate node '" + id + "' must declare options");
        }
        if (gate.mode() == GateMode.INPUT_FORM
                && (gate.fields() == null || gate.fields().isEmpty())) {
            errors.add("INPUT_FORM gate node '" + id + "' must declare fields");
        }
    }

    private void validateParallelNode(NodeSpec node, Map<String, NodeSpec> byId, Set<String> errors) {
        String id = node.id();
        ParallelSpec parallel = node.parallel();
        if (parallel == null || parallel.branches() == null || parallel.branches().isEmpty()) {
            errors.add("PARALLEL node '" + id + "' must declare at least one branch");
            return;
        }
        for (BranchSpec branch : parallel.branches()) {
            if (branch == null || branch.nodes() == null || branch.nodes().isEmpty()) {
                errors.add("PARALLEL node '" + id + "' has a branch with no nodes");
                continue;
            }
            for (String target : branch.nodes()) {
                if (blank(target) || !(END.equals(target) || byId.containsKey(target))) {
                    errors.add("node '" + id + "' parallel branch target '" + target + "' is not defined");
                }
            }
        }
    }

    private void validateCycles(Map<String, NodeSpec> byId, Set<String> errors) {
        Map<String, Integer> state = new LinkedHashMap<>();
        for (String id : byId.keySet()) {
            if (state.getOrDefault(id, 0) == 0) {
                walk(id, byId, state, errors);
            }
        }
    }

    private void walk(String nodeId, Map<String, NodeSpec> byId, Map<String, Integer> state,
                      Set<String> errors) {
        state.put(nodeId, 1);
        NodeSpec node = byId.get(nodeId);
        if (node != null) {
            visitEdge(nodeId, node.next(), null, byId, state, errors);
            for (RouteSpec route : node.routes() == null ? List.<RouteSpec>of() : node.routes()) {
                if (route != null) {
                    visitEdge(nodeId, route.gotoTarget(), route, byId, state, errors);
                }
            }
            if (node.parallel() != null && node.parallel().branches() != null) {
                for (BranchSpec branch : node.parallel().branches()) {
                    if (branch != null && branch.nodes() != null) {
                        for (String target : branch.nodes()) {
                            visitEdge(nodeId, target, null, byId, state, errors);
                        }
                    }
                }
            }
        }
        state.put(nodeId, 2);
    }

    private void visitEdge(String from, String target, RouteSpec route, Map<String, NodeSpec> byId,
                           Map<String, Integer> state, Set<String> errors) {
        if (blank(target) || END.equals(target) || !byId.containsKey(target)) {
            return;
        }
        int targetState = state.getOrDefault(target, 0);
        if (targetState == 1) {
            if (route == null) {
                errors.add("unbounded cycle: node '" + from + "' links back to node '" + target
                        + "' via next, which cannot declare max_attempts");
            } else if (route.maxAttempts() == null || route.maxAttempts() <= 0) {
                errors.add("cycle route from '" + from + "' to '" + target
                        + "' must declare max_attempts > 0");
            }
        } else if (targetState == 0) {
            walk(target, byId, state, errors);
        }
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
