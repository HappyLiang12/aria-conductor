package io.aria.conductor.execution.artifact;

/** The artifact id does not resolve to a stored row. */
public class ArtifactNotFoundException extends RuntimeException {

    public ArtifactNotFoundException(String artifactId) {
        super("workflow artifact not found: " + artifactId);
    }
}
