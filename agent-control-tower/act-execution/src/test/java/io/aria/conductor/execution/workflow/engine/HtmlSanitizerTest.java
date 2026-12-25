package io.aria.conductor.execution.workflow.engine;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.Locale;

import static org.assertj.core.api.Assertions.assertThat;

class HtmlSanitizerTest {

    @Test
    void nullAndBlankBecomeEmpty() {
        assertThat(HtmlSanitizer.sanitize(null)).isEmpty();
        assertThat(HtmlSanitizer.sanitize("   \n\t ")).isEmpty();
    }

    @ParameterizedTest(name = "strips dangerous element {0}")
    @ValueSource(strings = {
            "script", "style", "iframe", "object", "embed", "applet", "svg", "math",
            "noscript", "template", "base", "meta", "link", "form"
    })
    void stripsDangerousElementsAndTheirContents(String tag) {
        String payload = "<div>before</div><" + tag + ">SECRET_PAYLOAD</" + tag + "><p>after</p>";

        String clean = HtmlSanitizer.sanitize(payload);

        assertThat(clean.toLowerCase(Locale.ROOT))
                .doesNotContain("<" + tag)
                .doesNotContain("secret_payload");
        assertThat(clean).contains("before").contains("after");
    }

    @Test
    void stripsSelfClosingAndUnclosedDangerousElements() {
        assertThat(HtmlSanitizer.sanitize("<p>ok</p><embed src=/x.swf><meta http-equiv=refresh content=0>"))
                .doesNotContain("embed").doesNotContain("meta").contains("<p>ok</p>");
        assertThat(HtmlSanitizer.sanitize("<p>ok</p><script>alert(1)"))
                .doesNotContain("script").doesNotContain("alert").contains("<p>ok</p>");
        assertThat(HtmlSanitizer.sanitize("<iframe src=x />tail"))
                .doesNotContain("iframe").contains("tail");
    }

    @Test
    void stripsEveryEventHandlerAttributeForm() {
        String payload = "<div onclick=\"steal()\">x</div>"
                + "<div ONMOUSEOVER='steal()'>y</div>"
                + "<img src=\"/ok.png\" onerror=alert(1)>"
                + "<svg/onload=alert(1)>"
                + "<img src=x/onerror=alert(1)>"
                + "<a href=\"https://example.com\" onMouseEnter = \"steal()\">z</a>";

        String clean = HtmlSanitizer.sanitize(payload);
        String lower = clean.toLowerCase(Locale.ROOT);

        assertThat(lower)
                .doesNotContain("onclick", "onmouseover", "onerror", "onload", "onmouseenter")
                .doesNotContain("steal()");
        assertThat(clean).contains("https://example.com");
    }

    @Test
    void decodesCharacterReferencesAndRejectsDangerousSchemes() {
        String payload = "<a href=\"&#106;avascript:alert(1)\">a</a>"
                + "<a href=\"&#x6a;avascript&#x3a;alert(1)\">b</a>"
                + "<a href=\"java&#x09;script:alert(1)\">c</a>"
                + "<a href=\"javascript&colon;alert(1)\">d</a>"
                + "<a href=\"JaVaScRiPt:alert(1)\">e</a>"
                + "<a href=\"vbscript:msgbox(1)\">f</a>"
                + "<a href=\"data:text/html,<script>alert(1)</script>\">g</a>"
                + "<img src=\"&#100;ata:image/svg+xml,<svg onload=alert(1)>\">"
                + "<form action=\"javascript:alert(1)\"><input></form>"
                + "<a href='&#x20;javascript:alert(1)'>h</a>";

        String clean = HtmlSanitizer.sanitize(payload);
        String lower = clean.toLowerCase(Locale.ROOT);

        assertThat(lower)
                .doesNotContain("javascript")
                .doesNotContain("vbscript")
                .doesNotContain("data:");
        assertThat(clean).contains("a</a>").contains("e</a>");
    }

    @Test
    void preservesSafeUrlsAndRelativePaths() {
        String payload = "<a href=\"https://example.com/a?b=1&amp;c=2\">http</a>"
                + "<a href=\"http://example.com\">http2</a>"
                + "<a href=\"mailto:ops@example.com\">mail</a>"
                + "<a href=\"#section-1\">anchor</a>"
                + "<a href=\"/relative/path\">rel</a>"
                + "<img src=\"images/logo.png\" alt=\"Logo\">";

        String clean = HtmlSanitizer.sanitize(payload);

        assertThat(clean)
                .contains("https://example.com/a?b=1&amp;c=2")
                .contains("http://example.com")
                .contains("mailto:ops@example.com")
                .contains("#section-1")
                .contains("/relative/path")
                .contains("images/logo.png")
                .contains("alt=\"Logo\"");
    }

    @Test
    void preservesSafeStructuralAndFormattingMarkup() {
        String payload = "<!DOCTYPE html><html lang=\"en\"><head><title>T</title></head>"
                + "<body><h1>Heading</h1><p class=\"lead\">Hello <strong>bold</strong> "
                + "<em>em</em></p><ul><li>one</li></ul>"
                + "<table><thead><tr><th colspan=\"2\">H</th></tr></thead>"
                + "<tbody><tr><td>v</td><td>v2</td></tr></tbody></table>"
                + "<br><hr></body></html>";

        String clean = HtmlSanitizer.sanitize(payload);

        assertThat(clean)
                .contains("<h1>Heading</h1>")
                .contains("<p class=\"lead\">")
                .contains("<strong>bold</strong>")
                .contains("<em>em</em>")
                .contains("<li>one</li>")
                .contains("colspan=\"2\"")
                .contains("<br>");
    }

    @Test
    void removesCommentsAndUnknownTagsWhileKeepingText() {
        String clean = HtmlSanitizer.sanitize(
                "<p>a</p><!-- <script>alert(1)</script> --><custom-tag onclick=x>b</custom-tag>");

        assertThat(clean)
                .doesNotContain("<!--")
                .doesNotContain("script")
                .doesNotContain("custom-tag")
                .doesNotContain("onclick")
                .contains("a")
                .contains("b");
    }

    @Test
    void slashSeparatedHrefAndQuoteBreakingNameAreNeutralized() {
        String clean = HtmlSanitizer.sanitize(
                "<a/href=javascript:alert(1)>x</a><a href=\"https://e.test\" title='a\"b'>y</a>");

        assertThat(clean.toLowerCase(Locale.ROOT)).doesNotContain("javascript");
        assertThat(clean).contains("https://e.test");
    }

    @Test
    void keepsExistingReportMarkupWorking() {
        String payload = "<div onclick='steal()'>Hello Ada</div><script>alert(1)</script>";

        String clean = HtmlSanitizer.sanitize(payload);

        assertThat(clean).contains("Hello Ada").doesNotContain("<script").doesNotContain("onclick");
    }
}
