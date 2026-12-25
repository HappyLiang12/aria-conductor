package io.aria.conductor.common.security;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class OutboundUrlGuardTest {

    @ParameterizedTest(name = "rejects malformed or non-http URL [{0}]")
    @ValueSource(strings = {
            "", "   ", "not a url", "ftp://example.com/file", "file:///etc/passwd",
            "javascript:alert(1)", "data:text/html,<script>alert(1)</script>",
            "gopher://example.com/", "mailto:ops@example.com", "http://", "https://"
    })
    void rejectsNonHttpOrHostlessUrls(String url) {
        assertThatThrownBy(() -> OutboundUrlGuard.validate(url, true))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void rejectsNullUrl() {
        assertThatThrownBy(() -> OutboundUrlGuard.validate(null, true))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "blocks metadata/link-local/unspecified/multicast [{0}]")
    @ValueSource(strings = {
            "http://169.254.169.254/latest/meta-data",
            "http://169.254.0.1/",
            "http://[fe80::1]/",
            "http://0.0.0.0/",
            "http://[::]/",
            "http://224.0.0.1/",
            "http://[ff02::1]/"
    })
    void blocksDangerousAddressRangesEvenWhenLoopbackIsAllowed(String url) {
        assertThatThrownBy(() -> OutboundUrlGuard.validate(url, true))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "blocks loopback when disabled: [{0}]")
    @ValueSource(strings = {
            "http://127.0.0.1:8080/x", "https://127.1.2.3/", "http://localhost:8080/",
            "http://LOCALHOST/", "http://[::1]:8080/"
    })
    void blocksLoopbackWhenDisabled(String url) {
        assertThatThrownBy(() -> OutboundUrlGuard.validate(url, false))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "allows loopback when enabled: [{0}]")
    @ValueSource(strings = {
            "http://127.0.0.1:8080/x", "http://localhost:8080/", "http://[::1]:8080/"
    })
    void allowsLoopbackWhenEnabled(String url) {
        assertThatCode(() -> OutboundUrlGuard.validate(url, true))
                .doesNotThrowAnyException();
    }

    @ParameterizedTest(name = "allows private LAN address [{0}]")
    @ValueSource(strings = {
            "http://192.168.1.10:8080/mcp", "https://10.0.0.5/", "http://172.16.0.1/",
            "http://172.31.255.254/", "https://203.0.113.10/mcp"
    })
    void allowsPrivateLanAndPublicAddresses(String url) {
        assertThatCode(() -> OutboundUrlGuard.validate(url, false))
                .doesNotThrowAnyException();
    }

    @Test
    void returnsTheParsedUriForAllowedUrls() {
        assertThat(OutboundUrlGuard.validate("http://192.168.1.10:8080/mcp", false).getHost())
                .isEqualTo("192.168.1.10");
    }
}
