package io.aria.conductor.execution.workflow.engine;

import java.util.regex.Pattern;

/**
 * Conservative allow-by-removal sanitizer for REPORT HTML. Workflow YAML is
 * operator-owned, but report HTML is still served from the dashboard origin, so the
 * dangerous constructs are stripped rather than trusted: scripts/styles/frames,
 * inline event handlers and {@code javascript:} URLs cannot survive it.
 */
public final class HtmlSanitizer {

    private static final Pattern SCRIPT = Pattern.compile(
            "(?is)<script\\b[^>]*>.*?</script\\s*>");
    private static final Pattern STYLE = Pattern.compile(
            "(?is)<style\\b[^>]*>.*?</style\\s*>");
    private static final Pattern FRAME = Pattern.compile(
            "(?is)<(iframe|object|embed|applet)\\b[^>]*>.*?</\\1\\s*>");
    private static final Pattern FRAME_SELF_CLOSING = Pattern.compile(
            "(?is)<(iframe|object|embed|applet)\\b[^>]*/?>");
    private static final Pattern META_LINK_BASE = Pattern.compile(
            "(?is)<(meta|link|base)\\b[^>]*>");
    private static final Pattern EVENT_HANDLER = Pattern.compile(
            "(?is)\\s+on[a-z]+\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+)");
    private static final Pattern JAVASCRIPT_URL = Pattern.compile(
            "(?is)(href|src)\\s*=\\s*(\"|')\\s*javascript:[^\"']*\\2");
    private static final Pattern DATA_HTML_URL = Pattern.compile(
            "(?is)(href|src)\\s*=\\s*(\"|')\\s*data:text/html[^\"']*\\2");

    private HtmlSanitizer() {
    }

    public static String sanitize(String html) {
        if (html == null || html.isBlank()) {
            return "";
        }
        String clean = SCRIPT.matcher(html).replaceAll("");
        clean = STYLE.matcher(clean).replaceAll("");
        clean = FRAME.matcher(clean).replaceAll("");
        clean = FRAME_SELF_CLOSING.matcher(clean).replaceAll("");
        clean = META_LINK_BASE.matcher(clean).replaceAll("");
        clean = EVENT_HANDLER.matcher(clean).replaceAll("");
        clean = JAVASCRIPT_URL.matcher(clean).replaceAll("$1=$2#$2");
        clean = DATA_HTML_URL.matcher(clean).replaceAll("$1=$2#$2");
        return clean;
    }
}
