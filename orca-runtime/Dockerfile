# Aria Conductor - split Orca runtime execution plane
# Browser-capable workspace runner (Playwright + orcad + opencode), isolated from
# the backend and the MariaDB data plane. Build context: ./orca-runtime

FROM mcr.microsoft.com/playwright:v1.52.0-noble

ARG TARGETARCH
ARG ORCA_VERSION=1.4.318
ARG ORCA_SERVER_URL=""
ARG OPENCODE_VERSION=1.19.6
ARG QODERCLI_VERSION=1.2.5
ARG INSTALL_GH=true

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/home/orca \
    ORCA_WORKSPACES_ROOT=/orca-workspaces \
    ORCA_RUNTIME_PORT=19478 \
    ORCAD_PORT=19477 \
    OPENCODE_BIN=opencode \
    ORCA_IDE_BIN=/opt/orca-server/bin/orca-ide \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_PATH=/usr/local/lib/node_modules:/usr/lib/node_modules

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl git jq tar && \
    if [ "$INSTALL_GH" = "true" ]; then \
        curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
            -o /usr/share/keyrings/githubcli-archive-keyring.gpg && \
        chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg && \
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
            > /etc/apt/sources.list.d/github-cli.list && \
        apt-get update && apt-get install -y --no-install-recommends gh; \
    fi && \
    rm -rf /var/lib/apt/lists/*

# Orca server (orcad) - the runtime's session/project supervisor.
# Multi-arch: linux/amd64 -> x64 archive, linux/arm64 -> arm64 archive.
RUN mkdir -p /opt/orca-server && \
    ORCA_ARCH="${TARGETARCH:-$(dpkg --print-architecture)}" && \
    case "$ORCA_ARCH" in \
        amd64) ORCA_SERVER_ARCH=x64 ;; \
        arm64) ORCA_SERVER_ARCH=arm64 ;; \
        *) echo "Unsupported TARGETARCH/architecture: $ORCA_ARCH" >&2; exit 1 ;; \
    esac && \
    ORCA_TARBALL="orca-server-linux-${ORCA_SERVER_ARCH}.tar.gz" && \
    if [ -n "${ORCA_SERVER_URL}" ]; then \
        echo "WARNING: custom ORCA_SERVER_URL is set; skipping release checksum verification" >&2; \
        curl -fsSL "${ORCA_SERVER_URL}" -o /tmp/orca-server.tar.gz; \
    else \
        ORCA_DOWNLOAD_URL="https://github.com/stablyai/orca/releases/download/v${ORCA_VERSION}/${ORCA_TARBALL}" && \
        ORCA_CHECKSUMS_URL="https://github.com/stablyai/orca/releases/download/v${ORCA_VERSION}/orca-server-sha256sums.txt" && \
        echo "Downloading orca server (${ORCA_ARCH}) from ${ORCA_DOWNLOAD_URL}" && \
        curl -fsSL "${ORCA_DOWNLOAD_URL}" -o /tmp/orca-server.tar.gz && \
        curl -fsSL "${ORCA_CHECKSUMS_URL}" -o /tmp/orca-server-sha256sums.txt && \
        CHECKSUM_LINE="$(awk -v f="${ORCA_TARBALL}" '$2 == f || $2 == "*" f { print; exit }' /tmp/orca-server-sha256sums.txt)" && \
        if [ -z "${CHECKSUM_LINE}" ]; then \
            echo "No checksum entry for ${ORCA_TARBALL} in orca-server-sha256sums.txt" >&2; \
            exit 1; \
        fi && \
        EXPECTED_SHA="$(printf '%s\n' "${CHECKSUM_LINE}" | awk '{ print $1 }')" && \
        printf '%s  /tmp/orca-server.tar.gz\n' "${EXPECTED_SHA}" | sha256sum -c - || { \
            echo "Checksum verification failed for ${ORCA_TARBALL}" >&2; \
            exit 1; \
        }; \
    fi && \
    tar -xzf /tmp/orca-server.tar.gz -C /opt/orca-server && \
    rm -f /tmp/orca-server.tar.gz /tmp/orca-server-sha256sums.txt && \
    if [ ! -x /opt/orca-server/bin/orca-ide ]; then \
        ORCA_IDE_FOUND="$(find /opt/orca-server -type f -name 'orca-ide' -perm -111 | head -n 1)"; \
        if [ -z "$ORCA_IDE_FOUND" ]; then echo "orca-ide binary not found in orca-server archive" >&2; exit 1; fi; \
        mkdir -p /opt/orca-server/bin && ln -sf "$ORCA_IDE_FOUND" /opt/orca-server/bin/orca-ide; \
    fi && \
    /opt/orca-server/bin/orca-ide --version || true

# OpenCode CLI used to execute each session turn.
RUN npm install -g "opencode-ai@${OPENCODE_VERSION}" && opencode --version

# Qoder CLI used by Orca's native qoder agent (detected by `orca-ide agent installed`).
RUN npm install -g "@qoder-ai/qodercli@${QODERCLI_VERSION}" && qodercli --version

# Global Playwright package matching the base image's preinstalled Chromium so
# sandboxed agents can require('playwright') immediately via NODE_PATH.
RUN npm install -g playwright@1.52.0 && node -e "require('playwright')"

RUN groupadd -r orca && useradd -m -r -g orca -d /home/orca -s /bin/bash orca && \
    mkdir -p /orca-workspaces/aria-main /orca-workspaces/runs /app \
        /home/orca/.config/orca /home/orca/.qoder \
        /home/orca/.config/opencode /home/orca/.local/share/opencode && \
    chown -R orca:orca /orca-workspaces /home/orca /app && \
    git config --system --add safe.directory '*'

COPY server.mjs /app/server.mjs
COPY native-detection.mjs /app/native-detection.mjs
COPY qoder-models.mjs /app/qoder-models.mjs
COPY contract-smoke.mjs /app/contract-smoke.mjs
RUN chmod 0644 /app/server.mjs /app/native-detection.mjs /app/qoder-models.mjs /app/contract-smoke.mjs && \
    chown orca:orca /app/server.mjs /app/native-detection.mjs /app/qoder-models.mjs /app/contract-smoke.mjs

COPY aria-upload /usr/local/bin/aria-upload
COPY aria-cli-wrap /usr/local/bin/aria-cli-wrap
RUN sed -i 's/\r$//' /app/server.mjs /app/native-detection.mjs /app/qoder-models.mjs /app/contract-smoke.mjs /usr/local/bin/aria-upload /usr/local/bin/aria-cli-wrap
RUN chmod 0755 /usr/local/bin/aria-upload /usr/local/bin/aria-cli-wrap && \
    chown root:root /usr/local/bin/aria-upload /usr/local/bin/aria-cli-wrap

RUN touch /home/orca/.profile /home/orca/.bashrc && \
    for rc in /home/orca/.profile /home/orca/.bashrc; do \
        grep -qxF '[ -f "$HOME/.qoder/.pat_env" ] && . "$HOME/.qoder/.pat_env"' "$rc" \
            || printf '%s\n' '[ -f "$HOME/.qoder/.pat_env" ] && . "$HOME/.qoder/.pat_env"' >> "$rc"; \
    done && \
    chown orca:orca /home/orca/.profile /home/orca/.bashrc

USER orca
WORKDIR /app

EXPOSE 19478

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s \
    CMD curl -sf http://localhost:19478/health || exit 1

ENTRYPOINT ["node", "/app/server.mjs"]
