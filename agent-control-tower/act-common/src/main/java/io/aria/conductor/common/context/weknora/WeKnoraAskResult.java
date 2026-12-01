package io.aria.conductor.common.context.weknora;

/** A verified quick answer, or a stable {@code weknora-ask-*} reason when no answer can be trusted. */
public record WeKnoraAskResult(WeKnoraAnswer answer, String degradedReason) {
}
