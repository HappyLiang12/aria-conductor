package io.aria.conductor.execution.artifact;

/** An artifact reference or file name would leave the configured artifact root. */
public class ArtifactAccessException extends RuntimeException {

    public ArtifactAccessException(String message) {
        super(message);
    }

    public ArtifactAccessException(String message, Throwable cause) {
        super(message, cause);
    }
}
