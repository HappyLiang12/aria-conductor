package io.aria.conductor.execution.workflow.engine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Allowlist HTML sanitizer for REPORT HTML. Workflow YAML is operator-owned, but
 * report HTML is served from the dashboard origin, so only known-safe structural
 * tags and attributes survive. Dangerous elements are removed together with their
 * contents, every event handler attribute is dropped, and URL-bearing attributes
 * are validated after HTML character references are decoded and control/whitespace
 * characters are stripped.
 */
public final class HtmlSanitizer {

    private static final Set<String> DANGEROUS_TAGS = Set.of(
            "script", "style", "iframe", "object", "embed", "applet", "svg", "math",
            "noscript", "template", "base", "meta", "link", "form");

    /** Dangerous tags that never wrap character content; only the tag itself is removed. */
    private static final Set<String> VOID_DANGEROUS_TAGS = Set.of("base", "meta", "link", "embed");

    /** Dangerous tags whose content is raw text up to the first closing tag. */
    private static final Set<String> RAW_TEXT_DANGEROUS_TAGS = Set.of("script", "style");

    private static final Set<String> SAFE_TAGS = Set.of(
            "html", "head", "body", "title",
            "h1", "h2", "h3", "h4", "h5", "h6",
            "p", "div", "span", "br", "hr", "center",
            "ul", "ol", "li", "dl", "dt", "dd",
            "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
            "a", "img",
            "strong", "em", "b", "i", "u", "s", "strike", "small", "big", "sub", "sup",
            "mark", "code", "pre", "blockquote", "q", "cite", "abbr", "acronym", "time",
            "figure", "figcaption", "section", "article", "header", "footer", "main", "nav",
            "aside", "details", "summary", "wbr", "del", "ins", "kbd", "samp", "var");

    private static final Set<String> VOID_TAGS = Set.of("br", "hr", "img", "col", "wbr");

    private static final Set<String> URL_ATTRIBUTES = Set.of(
            "href", "src", "action", "formaction", "xlink:href", "data", "poster",
            "background", "cite");

    private static final Set<String> SAFE_ATTRIBUTES = Set.of(
            "href", "src", "alt", "title", "class", "id", "width", "height", "align", "valign",
            "colspan", "rowspan", "scope", "target", "rel", "lang", "dir", "loading", "decoding",
            "start", "reversed", "span", "cite", "datetime", "role", "aria-label", "aria-hidden");

    private static final Map<String, String> NAMED_ENTITIES = namedEntities();

    private HtmlSanitizer() {
    }

    public static String sanitize(String html) {
        if (html == null || html.isBlank()) {
            return "";
        }
        StringBuilder out = new StringBuilder(html.length());
        int length = html.length();
        int index = 0;
        while (index < length) {
            int lt = html.indexOf('<', index);
            if (lt < 0) {
                out.append(html, index, length);
                break;
            }
            out.append(html, index, lt);
            if (lt + 1 >= length) {
                out.append("&lt;");
                break;
            }
            char next = html.charAt(lt + 1);
            if (next == '!') {
                if (startsWithIgnoreCase(html, lt, "<!--")) {
                    int end = html.indexOf("-->", lt + 4);
                    index = end < 0 ? length : end + 3;
                    continue;
                }
                if (startsWithIgnoreCase(html, lt, "<!doctype")) {
                    int gt = findTagEnd(html, lt + 9);
                    if (gt < 0) {
                        index = length;
                        break;
                    }
                    out.append("<!DOCTYPE html>");
                    index = gt + 1;
                    continue;
                }
                int gt = findTagEnd(html, lt + 2);
                index = gt < 0 ? length : gt + 1;
                continue;
            }
            if (next == '?') {
                int gt = findTagEnd(html, lt + 2);
                index = gt < 0 ? length : gt + 1;
                continue;
            }
            boolean closing = next == '/';
            int nameStart = closing ? lt + 2 : lt + 1;
            if (nameStart >= length || !isTagNameStart(html.charAt(nameStart))) {
                out.append("&lt;");
                index = lt + 1;
                continue;
            }
            int nameEnd = nameStart;
            while (nameEnd < length && isTagNameChar(html.charAt(nameEnd))) {
                nameEnd++;
            }
            String tag = html.substring(nameStart, nameEnd).toLowerCase(Locale.ROOT);

            if (DANGEROUS_TAGS.contains(tag)) {
                int gt = findTagEnd(html, nameEnd);
                if (closing) {
                    index = gt < 0 ? length : gt + 1;
                    continue;
                }
                if (gt < 0) {
                    index = length;
                    continue;
                }
                if (VOID_DANGEROUS_TAGS.contains(tag)) {
                    int closingEnd = findClosingTagEnd(html, gt + 1, tag);
                    index = closingEnd >= 0 ? closingEnd : gt + 1;
                    continue;
                }
                boolean selfClosing = isSelfClosingTag(html, nameEnd, gt);
                if (selfClosing && !RAW_TEXT_DANGEROUS_TAGS.contains(tag)) {
                    index = gt + 1;
                    continue;
                }
                int end = skipDangerousContent(html, gt + 1, tag);
                if (end < 0) {
                    // Unclosed container: drop only the dangerous start tag and keep
                    // sanitizing the remainder, so a later safe element is preserved.
                    index = gt + 1;
                } else {
                    index = end;
                }
                continue;
            }

            if (closing) {
                int gt = findTagEnd(html, nameEnd);
                if (SAFE_TAGS.contains(tag)) {
                    out.append("</").append(tag).append('>');
                }
                index = gt < 0 ? length : gt + 1;
                continue;
            }

            ParsedTag parsed = parseTag(html, nameEnd);
            index = parsed.end();
            if (!SAFE_TAGS.contains(tag)) {
                continue;
            }
            out.append('<').append(tag);
            for (Attribute attribute : parsed.attributes()) {
                String name = attribute.name().toLowerCase(Locale.ROOT);
                if (name.startsWith("on") || !SAFE_ATTRIBUTES.contains(name)) {
                    continue;
                }
                String value = attribute.value();
                if (URL_ATTRIBUTES.contains(name) && !isSafeUrl(value)) {
                    continue;
                }
                out.append(' ').append(name);
                if (value != null) {
                    out.append("=\"").append(escapeAttribute(value)).append('"');
                }
            }
            out.append('>');
        }
        return out.toString();
    }

    private static ParsedTag parseTag(String html, int start) {
        List<Attribute> attributes = new ArrayList<>();
        int length = html.length();
        int index = start;
        while (index < length) {
            char c = html.charAt(index);
            if (isWhitespace(c)) {
                index++;
                continue;
            }
            if (c == '>') {
                return new ParsedTag(attributes, index + 1);
            }
            if (c == '/') {
                if (index + 1 < length && html.charAt(index + 1) == '>') {
                    return new ParsedTag(attributes, index + 2);
                }
                index++;
                continue;
            }
            int nameStart = index;
            while (index < length) {
                char ch = html.charAt(index);
                if (isWhitespace(ch) || ch == '=' || ch == '>' || ch == '/') {
                    break;
                }
                index++;
            }
            if (index == nameStart) {
                index++;
                continue;
            }
            String name = html.substring(nameStart, index);
            while (index < length && isWhitespace(html.charAt(index))) {
                index++;
            }
            String value = null;
            if (index < length && html.charAt(index) == '=') {
                index++;
                while (index < length && isWhitespace(html.charAt(index))) {
                    index++;
                }
                if (index < length) {
                    char quote = html.charAt(index);
                    if (quote == '"' || quote == '\'') {
                        index++;
                        int valueStart = index;
                        while (index < length && html.charAt(index) != quote) {
                            index++;
                        }
                        value = html.substring(valueStart, index);
                        if (index < length) {
                            index++;
                        }
                    } else {
                        int valueStart = index;
                        while (index < length) {
                            char ch = html.charAt(index);
                            if (isWhitespace(ch) || ch == '>') {
                                break;
                            }
                            if (ch == '/') {
                                if (index + 1 < length && html.charAt(index + 1) == '>') {
                                    break;
                                }
                                if (looksLikeAttributeAssignment(html, index + 1)) {
                                    break;
                                }
                            }
                            index++;
                        }
                        value = html.substring(valueStart, index);
                    }
                }
            }
            attributes.add(new Attribute(name, value == null ? null : decodeEntities(value)));
        }
        return new ParsedTag(attributes, length);
    }

    private static int findClosingTagEnd(String html, int from, String tag) {
        int length = html.length();
        int index = from;
        while (index < length) {
            int lt = html.indexOf('<', index);
            if (lt < 0) {
                return -1;
            }
            if (lt + 2 + tag.length() <= length
                    && html.charAt(lt) == '<' && html.charAt(lt + 1) == '/'
                    && html.regionMatches(true, lt + 2, tag, 0, tag.length())) {
                int after = lt + 2 + tag.length();
                if (after >= length || isWhitespace(html.charAt(after)) || html.charAt(after) == '>') {
                    int gt = findTagEnd(html, after);
                    return gt < 0 ? -1 : gt + 1;
                }
            }
            index = lt + 1;
        }
        return -1;
    }

    private static int skipDangerousContent(String html, int from, String tag) {
        int length = html.length();
        if (RAW_TEXT_DANGEROUS_TAGS.contains(tag)) {
            int index = from;
            while (index < length) {
                int lt = html.indexOf('<', index);
                if (lt < 0) {
                    return length;
                }
                if (lt + 2 + tag.length() <= length
                        && html.charAt(lt) == '<' && html.charAt(lt + 1) == '/'
                        && html.regionMatches(true, lt + 2, tag, 0, tag.length())) {
                    int after = lt + 2 + tag.length();
                    if (after >= length || isWhitespace(html.charAt(after)) || html.charAt(after) == '>') {
                        int gt = findTagEnd(html, after);
                        return gt < 0 ? length : gt + 1;
                    }
                }
                index = lt + 1;
            }
            return length;
        }
        int depth = 1;
        int index = from;
        while (index < length) {
            int lt = html.indexOf('<', index);
            if (lt < 0) {
                return -1;
            }
            if (lt + 2 + tag.length() <= length
                    && html.charAt(lt) == '<' && html.charAt(lt + 1) == '/'
                    && html.regionMatches(true, lt + 2, tag, 0, tag.length())) {
                int after = lt + 2 + tag.length();
                if (after >= length || isWhitespace(html.charAt(after)) || html.charAt(after) == '>') {
                    int gt = findTagEnd(html, after);
                    if (gt < 0) {
                        return -1;
                    }
                    depth--;
                    if (depth == 0) {
                        return gt + 1;
                    }
                    index = gt + 1;
                    continue;
                }
            } else if (lt + 1 + tag.length() <= length
                    && html.regionMatches(true, lt + 1, tag, 0, tag.length())) {
                int after = lt + 1 + tag.length();
                if (after >= length || isWhitespace(html.charAt(after))
                        || html.charAt(after) == '>' || html.charAt(after) == '/') {
                    int gt = findTagEnd(html, after);
                    if (gt < 0) {
                        return -1;
                    }
                    if (!isSelfClosingTag(html, after, gt)) {
                        depth++;
                    }
                    index = gt + 1;
                    continue;
                }
            }
            index = lt + 1;
        }
        return -1;
    }

    private static int findTagEnd(String html, int from) {
        int length = html.length();
        char quote = 0;
        for (int i = from; i < length; i++) {
            char c = html.charAt(i);
            if (quote != 0) {
                if (c == quote) {
                    quote = 0;
                }
            } else if (c == '"' || c == '\'') {
                quote = c;
            } else if (c == '>') {
                return i;
            }
        }
        return -1;
    }

    private static boolean isSelfClosingTag(String html, int from, int gt) {
        for (int i = gt - 1; i >= from; i--) {
            char c = html.charAt(i);
            if (isWhitespace(c)) {
                continue;
            }
            return c == '/';
        }
        return false;
    }

    private static boolean looksLikeAttributeAssignment(String html, int from) {
        int length = html.length();
        if (from >= length || !isAttributeNameStart(html.charAt(from))) {
            return false;
        }
        int index = from + 1;
        while (index < length && isAttributeNameChar(html.charAt(index))) {
            index++;
        }
        while (index < length && isWhitespace(html.charAt(index))) {
            index++;
        }
        return index < length && html.charAt(index) == '=';
    }

    private static boolean isSafeUrl(String raw) {
        if (raw == null) {
            return false;
        }
        String decoded = stripControlsAndWhitespace(decodeEntities(raw));
        if (decoded.isEmpty()) {
            return false;
        }
        if (decoded.startsWith("#")) {
            return true;
        }
        int colon = decoded.indexOf(':');
        int boundary = firstOf(decoded, '/', '?', '#');
        if (colon > 0 && (boundary < 0 || colon < boundary)) {
            String scheme = decoded.substring(0, colon).toLowerCase(Locale.ROOT);
            return scheme.equals("http") || scheme.equals("https") || scheme.equals("mailto");
        }
        return colon != 0;
    }

    private static int firstOf(String value, char... markers) {
        int found = -1;
        for (char marker : markers) {
            int at = value.indexOf(marker);
            if (at >= 0 && (found < 0 || at < found)) {
                found = at;
            }
        }
        return found;
    }

    private static String stripControlsAndWhitespace(String value) {
        StringBuilder sb = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c <= 0x20 || c == 0x7f) {
                continue;
            }
            sb.append(c);
        }
        return sb.toString();
    }

    private static String decodeEntities(String value) {
        if (value == null || value.indexOf('&') < 0) {
            return value;
        }
        StringBuilder out = new StringBuilder(value.length());
        int length = value.length();
        int index = 0;
        while (index < length) {
            char c = value.charAt(index);
            if (c != '&') {
                out.append(c);
                index++;
                continue;
            }
            int semicolon = value.indexOf(';', index + 1);
            int limit = semicolon < 0 ? Math.min(length, index + 16) : semicolon;
            if (index + 1 < length && value.charAt(index + 1) == '#') {
                int cursor = index + 2;
                boolean hex = cursor < length
                        && (value.charAt(cursor) == 'x' || value.charAt(cursor) == 'X');
                if (hex) {
                    cursor++;
                }
                int digitsStart = cursor;
                while (cursor < limit && (hex
                        ? isHexDigit(value.charAt(cursor))
                        : Character.isDigit(value.charAt(cursor)))) {
                    cursor++;
                }
                if (cursor > digitsStart) {
                    int codePoint;
                    try {
                        codePoint = Integer.parseInt(value.substring(digitsStart, cursor), hex ? 16 : 10);
                    } catch (NumberFormatException e) {
                        codePoint = -1;
                    }
                    if (codePoint >= 0 && codePoint <= Character.MAX_CODE_POINT) {
                        out.appendCodePoint(codePoint);
                        index = cursor < length && value.charAt(cursor) == ';' ? cursor + 1 : cursor;
                        continue;
                    }
                }
            } else {
                int cursor = index + 1;
                while (cursor < limit && Character.isLetterOrDigit(value.charAt(cursor))) {
                    cursor++;
                }
                if (cursor > index + 1) {
                    String name = value.substring(index + 1, cursor).toLowerCase(Locale.ROOT);
                    String replacement = NAMED_ENTITIES.get(name);
                    if (replacement != null) {
                        out.append(replacement);
                        index = cursor < length && value.charAt(cursor) == ';' ? cursor + 1 : cursor;
                        continue;
                    }
                }
            }
            out.append(c);
            index++;
        }
        return out.toString();
    }

    private static String escapeAttribute(String value) {
        StringBuilder sb = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '&' -> sb.append("&amp;");
                case '<' -> sb.append("&lt;");
                case '>' -> sb.append("&gt;");
                case '"' -> sb.append("&quot;");
                default -> {
                    if (c < 0x20 || c == 0x7f) {
                        sb.append(' ');
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.toString();
    }

    private static Map<String, String> namedEntities() {
        Map<String, String> entities = new LinkedHashMap<>();
        entities.put("colon", ":");
        entities.put("tab", "\t");
        entities.put("newline", "\n");
        entities.put("nbsp", "\u00a0");
        entities.put("amp", "&");
        entities.put("lt", "<");
        entities.put("gt", ">");
        entities.put("quot", "\"");
        entities.put("apos", "'");
        entities.put("sol", "/");
        entities.put("bsol", "\\");
        entities.put("lpar", "(");
        entities.put("rpar", ")");
        entities.put("semi", ";");
        entities.put("comma", ",");
        entities.put("period", ".");
        entities.put("equals", "=");
        entities.put("plus", "+");
        entities.put("num", "#");
        entities.put("percnt", "%");
        entities.put("quest", "?");
        entities.put("commat", "@");
        return Map.copyOf(entities);
    }

    private static boolean startsWithIgnoreCase(String value, int offset, String prefix) {
        return value.regionMatches(true, offset, prefix, 0, prefix.length());
    }

    private static boolean isTagNameStart(char c) {
        return Character.isLetter(c);
    }

    private static boolean isTagNameChar(char c) {
        return Character.isLetterOrDigit(c) || c == '-' || c == ':' || c == '_';
    }

    private static boolean isAttributeNameStart(char c) {
        return Character.isLetter(c) || c == '_' || c == ':';
    }

    private static boolean isAttributeNameChar(char c) {
        return Character.isLetterOrDigit(c) || c == '-' || c == '_' || c == ':' || c == '.';
    }

    private static boolean isWhitespace(char c) {
        return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
    }

    private static boolean isHexDigit(char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    }

    private record Attribute(String name, String value) {
    }

    private record ParsedTag(List<Attribute> attributes, int end) {
    }
}
