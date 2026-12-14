package io.aria.conductor.execution.workflow.dsl;

import java.util.List;

/** One named branch of a PARALLEL node; {@code nodes} are the branch's node ids. */
public record BranchSpec(String name, List<String> nodes) {
}
