package io.aria.conductor.mcp.tools;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.reflect.MethodSignature;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.aop.aspectj.annotation.AspectJProxyFactory;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.annotation.Tool;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Behaviour + security tests for {@link ToolAuditAspect}.
 *
 * <p>The aspect logs every {@code @Tool} invocation; credential-bearing arguments
 * ({@code apiKey}, {@code token}, {@code pat}, ...) must be redacted, non-sensitive
 * sibling arguments must stay visible (the positive control that makes the redaction
 * assertions non-vacuous), and unavailable parameter names must fail closed instead of
 * logging raw values. All tokens here are synthetic ({@code qcp_test_...}); no real
 * credential is ever used.
 */
class ToolAuditAspectTest {

    private static final String SYNTHETIC_TOKEN = "qcp_test_abcde12345";
    private static final String NON_SENSITIVE = "eu-west-1";

    static class AuditedFixture {
        @Tool(name = "fixture_tool")
        public String call() {
            return ToolResponses.ok("done");
        }

        @Tool(name = "fixture_tool_credential")
        public String withCredential(String apiKey, String region) {
            return ToolResponses.ok(region);
        }

        @Tool(name = "fixture_tool_all_sensitive")
        public String withAllSensitiveNames(String apiKey, String api_key, String token, String secret,
                                            String pat, String password, String credential,
                                            String authorization, String region) {
            return ToolResponses.ok(region);
        }

        @Tool(name = "fixture_tool_failing")
        public String fail() {
            throw new IllegalStateException("boom");
        }

        @Tool(name = "fixture_tool_failing_with_token")
        public String failWithToken(String token) {
            throw new IllegalStateException("boom");
        }

        /**
         * The R3 ask surface: the question is untrusted operator data, the session id is an
         * upstream handle and the tool context carries the transport actor. None may be logged.
         */
        @Tool(name = "ask_knowledge")
        public String ask(String question, String sessionId, ToolContext context) {
            return ToolResponses.ok("asked");
        }
    }

    @Test
    void audit_passesThrough_andIsInvoked() throws Exception {
        ToolAuditAspect aspect = new ToolAuditAspect();
        AuditedFixture fixture = new AuditedFixture();
        AspectJProxyFactory factory = new AspectJProxyFactory(fixture);
        factory.addAspect(aspect);
        AuditedFixture proxied = factory.getProxy();

        assertThat(proxied.call()).isEqualTo(ToolResponses.ok("done"));
        assertThatThrownBy(proxied::fail).isInstanceOf(IllegalStateException.class).hasMessage("boom");
    }

    @Test
    void audit_noArgTool_keepsTheEmptyArgumentListShape() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThat(proxied.call()).isEqualTo(ToolResponses.ok("done"));

            String record = singleToolRecord(appender);
            assertThat(record).contains("MCP tool 'fixture_tool'", "args=[]", "outcome=ok");
        } finally {
            detach(appender);
        }
    }

    @Test
    void audit_redactsCredentialArgument_andKeepsNonSensitiveSibling_inTheSameRecord() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThat(proxied.withCredential(SYNTHETIC_TOKEN, NON_SENSITIVE))
                    .isEqualTo(ToolResponses.ok(NON_SENSITIVE));

            String record = singleToolRecord(appender);
            // Negative control and positive control on the SAME record: the credential
            // parameter is gone, the sibling value is still visible.
            assertThat(record).contains("[redacted]");
            assertThat(record).doesNotContain(SYNTHETIC_TOKEN);
            assertThat(record).contains(NON_SENSITIVE);
            assertThat(record).contains("MCP tool 'fixture_tool_credential'", "outcome=ok");
        } finally {
            detach(appender);
        }
    }

    @Test
    void audit_redactsEverySensitiveParameterNameVariant_andKeepsSiblings() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        String[] values = {
                "qcp_test_sensitive_01", "qcp_test_sensitive_02", "qcp_test_sensitive_03",
                "qcp_test_sensitive_04", "qcp_test_sensitive_05", "qcp_test_sensitive_06",
                "qcp_test_sensitive_07", "qcp_test_sensitive_08"
        };
        try {
            // Parameters (in order): apiKey, api_key, token, secret, pat, password,
            // credential, authorization, region.
            assertThat(proxied.withAllSensitiveNames(values[0], values[1], values[2], values[3],
                    values[4], values[5], values[6], values[7], NON_SENSITIVE))
                    .isEqualTo(ToolResponses.ok(NON_SENSITIVE));

            String record = singleToolRecord(appender);
            assertThat(record).contains(NON_SENSITIVE);
            for (String value : values) {
                assertThat(record).doesNotContain(value);
            }
            // One redaction marker per sensitive parameter — proves every configured name
            // matched (a single match would leave the others in the clear).
            assertThat(occurrences(record, "[redacted]")).isEqualTo(values.length);
        } finally {
            detach(appender);
        }
    }

    @Test
    void audit_errorPath_redactsCredentialArgument_andKeepsOutcomeShape() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThatThrownBy(() -> proxied.failWithToken(SYNTHETIC_TOKEN))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessage("boom");

            String record = singleToolRecord(appender);
            assertThat(record).contains("[redacted]", "outcome=error", "error=boom");
            assertThat(record).doesNotContain(SYNTHETIC_TOKEN);
        } finally {
            detach(appender);
        }
    }

    @Test
    void audit_hidesArgumentsEntirely_whenParameterNamesAreNull() throws Throwable {
        // Fail closed: no parameter names means no way to tell which argument is a
        // credential, so raw values must never be logged.
        ProceedingJoinPoint joinPoint = mock(ProceedingJoinPoint.class);
        MethodSignature signature = mock(MethodSignature.class);
        when(joinPoint.getSignature()).thenReturn(signature);
        when(joinPoint.getArgs()).thenReturn(new Object[]{SYNTHETIC_TOKEN});
        when(signature.getParameterNames()).thenReturn(null);
        when(joinPoint.proceed()).thenReturn("ok");
        Tool tool = AuditedFixture.class
                .getMethod("withCredential", String.class, String.class).getAnnotation(Tool.class);

        ToolAuditAspect aspect = new ToolAuditAspect();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThat(aspect.audit(joinPoint, tool)).isEqualTo("ok");

            String record = singleToolRecord(appender);
            assertThat(record).contains("[args hidden: parameter names unavailable]");
            assertThat(record).doesNotContain(SYNTHETIC_TOKEN);
        } finally {
            detach(appender);
        }
    }

    @Test
    void audit_hidesArgumentsEntirely_whenParameterNameCountMismatches() throws Throwable {
        ProceedingJoinPoint joinPoint = mock(ProceedingJoinPoint.class);
        MethodSignature signature = mock(MethodSignature.class);
        when(joinPoint.getSignature()).thenReturn(signature);
        when(joinPoint.getArgs()).thenReturn(new Object[]{SYNTHETIC_TOKEN, NON_SENSITIVE});
        when(signature.getParameterNames()).thenReturn(new String[]{"apiKey"});
        when(joinPoint.proceed()).thenReturn("ok");
        Tool tool = AuditedFixture.class
                .getMethod("withCredential", String.class, String.class).getAnnotation(Tool.class);

        ToolAuditAspect aspect = new ToolAuditAspect();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThat(aspect.audit(joinPoint, tool)).isEqualTo("ok");

            String record = singleToolRecord(appender);
            assertThat(record).contains("[args hidden: parameter names unavailable]");
            assertThat(record).doesNotContain(SYNTHETIC_TOKEN, NON_SENSITIVE);
        } finally {
            detach(appender);
        }
    }

    // ---- R3 ask redaction ----

    private static final String ASK_QUESTION = "How do I run the full unit test tier?";
    private static final String ASK_SESSION = "synthetic-session-777";

    /**
     * R3 Task 5: {@code ask_knowledge} parameters are audited as hashes, never raw. The record
     * must carry the question digest and length, the session digest and a hidden tool context,
     * and it must not contain either raw value.
     */
    @Test
    void audit_askToolHashesTheQuestionAndSessionAndHidesTheToolContext() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            assertThat(proxied.ask(ASK_QUESTION, ASK_SESSION,
                    new ToolContext(Map.of("aria.actor", "synthetic-actor"))))
                    .isEqualTo(ToolResponses.ok("asked"));

            String record = singleToolRecord(appender);
            assertThat(record).contains("MCP tool 'ask_knowledge'", "outcome=ok");
            assertThat(record).contains("[question sha256=" + sha256(ASK_QUESTION)
                    + ", len=" + ASK_QUESTION.length() + "]");
            assertThat(record).contains("[session sha256=" + sha256(ASK_SESSION) + "]");
            assertThat(record).contains("[hidden]");
            assertThat(record).doesNotContain(ASK_QUESTION);
            assertThat(record).doesNotContain(ASK_SESSION);
            assertThat(record).doesNotContain("synthetic-actor");
        } finally {
            detach(appender);
        }
    }

    /** A first call has no session; the record must say so instead of hashing nothing. */
    @Test
    void audit_askToolRendersAnAbsentSessionAsNone() {
        AuditedFixture proxied = proxiedFixture();
        ListAppender<ILoggingEvent> appender = attachToAspectLogger();
        try {
            proxied.ask(ASK_QUESTION, null, new ToolContext(Map.of()));

            assertThat(singleToolRecord(appender)).contains("[session none]");
        } finally {
            detach(appender);
        }
    }

    /**
     * The aspect and the approval payload share one renderer, so its exact shape is pinned here:
     * a change to the helper changes both surfaces at once and this test names it.
     */
    @Test
    void theSharedRedactionHelperPinsTheQuestionAndSessionShape() {
        assertThat(ToolRedaction.describeQuestion(ASK_QUESTION))
                .isEqualTo("[question sha256=" + sha256(ASK_QUESTION)
                        + ", len=" + ASK_QUESTION.length() + "]");
        assertThat(ToolRedaction.describeQuestion(null)).isEqualTo("[question sha256=" + sha256("")
                + ", len=0]");
        assertThat(ToolRedaction.describeSession(ASK_SESSION))
                .isEqualTo("[session sha256=" + sha256(ASK_SESSION) + "]");
        assertThat(ToolRedaction.describeSession("  ")).isEqualTo("[session none]");
        assertThat(ToolRedaction.sha256("abc"))
                .isEqualTo("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    /**
     * R3 Task 5 I2: the approval card shows a bounded masked preview of the question. Every
     * alphanumeric run - letters, digits and non-Latin scripts alike - becomes one fixed
     * placeholder, so no token, key, identifier or corpus term survives; punctuation and spacing
     * stay, which is the preview's whole value to the operator.
     */
    @Test
    void theMaskedPreviewRevealsNoAlphanumericRun() {
        assertThat(ToolRedaction.maskedPreview("Is the  acme-prod bearer token rotated?"))
                .isEqualTo("*** ***  ***-*** *** *** ***?");
        assertThat(ToolRedaction.maskedPreview("憑證 token /api/v1/runs"))
                .isEqualTo("*** *** /***/***/***");
        assertThat(ToolRedaction.maskedPreview(null)).isEmpty();
        assertThat(ToolRedaction.maskedPreview("   ")).isEmpty();
        assertThat(ToolRedaction.maskedPreview("word ".repeat(60)))
                .as("bounded, and the truncation marker says so")
                .hasSize(ToolRedaction.PREVIEW_MAX_CHARS + 1)
                .endsWith("…");
    }

    // ---- helpers ----

    private static String sha256(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >> 4) & 0xF, 16))
                        .append(Character.forDigit(b & 0xF, 16));
            }
            return hex.toString();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static AuditedFixture proxiedFixture() {
        AspectJProxyFactory factory = new AspectJProxyFactory(new AuditedFixture());
        factory.addAspect(new ToolAuditAspect());
        return factory.getProxy();
    }

    private static ListAppender<ILoggingEvent> attachToAspectLogger() {
        Logger logger = (Logger) LoggerFactory.getLogger(ToolAuditAspect.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        return appender;
    }

    private static void detach(ListAppender<ILoggingEvent> appender) {
        ((Logger) LoggerFactory.getLogger(ToolAuditAspect.class)).detachAppender(appender);
    }

    /** The single audit record produced by one tool invocation. */
    private static String singleToolRecord(ListAppender<ILoggingEvent> appender) {
        List<ILoggingEvent> records = appender.list.stream()
                .filter(event -> event.getFormattedMessage().startsWith("MCP tool"))
                .toList();
        assertThat(records).hasSize(1);
        return records.get(0).getFormattedMessage();
    }

    private static int occurrences(String haystack, String needle) {
        int count = 0;
        int index = 0;
        while ((index = haystack.indexOf(needle, index)) >= 0) {
            count++;
            index += needle.length();
        }
        return count;
    }
}
