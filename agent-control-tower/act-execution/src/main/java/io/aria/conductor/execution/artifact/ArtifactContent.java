package io.aria.conductor.execution.artifact;

/**
 * Resolved artifact payload for an HTTP response: {@code 200} full body,
 * {@code 206} partial body with {@code Content-Range}, or {@code 416} for an
 * unsatisfiable range.
 */
public record ArtifactContent(
        int status,
        byte[] body,
        String contentType,
        long totalLength,
        String contentRange,
        String acceptRanges) {

    public static final String BYTES_UNIT = "bytes";

    static ArtifactContent full(byte[] body, String contentType, long totalLength) {
        return new ArtifactContent(200, body, contentType, totalLength, null, BYTES_UNIT);
    }

    static ArtifactContent partial(byte[] body, String contentType, long totalLength,
                                   long start, long end) {
        return new ArtifactContent(206, body, contentType, totalLength,
                BYTES_UNIT + " " + start + "-" + end + "/" + totalLength, BYTES_UNIT);
    }

    static ArtifactContent unsatisfiable(long totalLength) {
        return new ArtifactContent(416, new byte[0], "application/octet-stream", totalLength,
                BYTES_UNIT + " */" + totalLength, BYTES_UNIT);
    }
}
