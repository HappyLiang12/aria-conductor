package io.aria.conductor.execution.artifact;

/** Artifact kinds and how their bytes are held. */
public enum ArtifactKind {
    HTML(true, false),
    REPORT(true, false),
    JSON(true, false),
    TEXT(true, false),
    LINK(false, false),
    IMAGE(false, true),
    VIDEO(false, true),
    FILE(false, true);

    private final boolean inline;
    private final boolean fileBacked;

    ArtifactKind(boolean inline, boolean fileBacked) {
        this.inline = inline;
        this.fileBacked = fileBacked;
    }

    public boolean inline() {
        return inline;
    }

    public boolean fileBacked() {
        return fileBacked;
    }

    public boolean link() {
        return !inline && !fileBacked;
    }
}
