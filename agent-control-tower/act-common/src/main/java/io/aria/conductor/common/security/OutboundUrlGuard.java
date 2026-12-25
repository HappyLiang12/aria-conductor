package io.aria.conductor.common.security;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;

/**
 * Shared SSRF guard for operator-supplied outbound URLs. Only http/https URLs
 * with a host are admitted. Cloud metadata/link-local, unspecified, multicast
 * and (unless explicitly enabled) loopback addresses are refused. RFC1918
 * private LAN addresses stay allowed by default so homelab and Docker compose
 * deployments keep working.
 */
public final class OutboundUrlGuard {

    private OutboundUrlGuard() {
    }

    public static URI validate(String url, boolean allowLoopbackUrls) {
        if (url == null || url.isBlank()) {
            throw new IllegalArgumentException("URL is required");
        }
        URI uri;
        try {
            uri = URI.create(url.trim());
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("URL must be an absolute http(s) URL: " + url, e);
        }
        String scheme = uri.getScheme();
        if (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme)) {
            throw new IllegalArgumentException("URL must use http or https: " + url);
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            throw new IllegalArgumentException("URL must be an absolute http(s) URL with a host: " + url);
        }
        String bareHost = host;
        if (bareHost.startsWith("[") && bareHost.endsWith("]")) {
            bareHost = bareHost.substring(1, bareHost.length() - 1);
        }
        boolean loopbackName = "localhost".equalsIgnoreCase(bareHost)
                || "localhost.".equalsIgnoreCase(bareHost);
        if (loopbackName && !allowLoopbackUrls) {
            throw new IllegalArgumentException("Loopback URLs are not allowed: " + url);
        }
        InetAddress[] addresses;
        try {
            addresses = InetAddress.getAllByName(bareHost);
        } catch (UnknownHostException e) {
            // An unresolvable host cannot be classified as an internal target; the
            // outbound connection will fail on its own. The guard re-runs before use.
            return uri;
        }
        for (InetAddress address : addresses) {
            if (address.isAnyLocalAddress()) {
                throw new IllegalArgumentException(
                        "URL host resolves to an unspecified address: " + url);
            }
            if (address.isLinkLocalAddress()) {
                throw new IllegalArgumentException(
                        "URL host resolves to a link-local or metadata address: " + url);
            }
            if (address.isMulticastAddress()) {
                throw new IllegalArgumentException(
                        "URL host resolves to a multicast address: " + url);
            }
            if (address.isLoopbackAddress() && !allowLoopbackUrls) {
                throw new IllegalArgumentException("Loopback URLs are not allowed: " + url);
            }
        }
        return uri;
    }
}
