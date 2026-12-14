package io.aria.conductor.execution.workflow.engine;

/** A bounded back-edge was taken more often than its {@code max_attempts} allows. */
public class RouteExhaustedException extends RuntimeException {

    private final String nodeId;
    private final String targetNodeId;
    private final int maxAttempts;

    public RouteExhaustedException(String nodeId, String targetNodeId, int maxAttempts) {
        super("route from '" + nodeId + "' to '" + targetNodeId + "' exhausted after "
                + maxAttempts + " attempts");
        this.nodeId = nodeId;
        this.targetNodeId = targetNodeId;
        this.maxAttempts = maxAttempts;
    }

    public String nodeId() {
        return nodeId;
    }

    public String targetNodeId() {
        return targetNodeId;
    }

    public int maxAttempts() {
        return maxAttempts;
    }
}
