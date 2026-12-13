# Aria Conductor Backend - Multi-stage Docker Build
# Build context: repository root (compose: context: ., dockerfile: agent-control-tower/Dockerfile)
# Stages: Maven deps -> Maven build -> qwen-live-bridge -> JRE 21 runtime

# Stage 1: Cache dependencies from every module POM
FROM maven:3.9-eclipse-temurin-21 AS deps
WORKDIR /build
# Copy only POM files first for layer caching
COPY agent-control-tower/pom.xml ./pom.xml
COPY agent-control-tower/act-common/pom.xml act-common/pom.xml
COPY agent-control-tower/act-agent/pom.xml act-agent/pom.xml
COPY agent-control-tower/act-execution/pom.xml act-execution/pom.xml
COPY agent-control-tower/act-knowledge/pom.xml act-knowledge/pom.xml
COPY agent-control-tower/act-memory/pom.xml act-memory/pom.xml
COPY agent-control-tower/act-aria/pom.xml act-aria/pom.xml
COPY agent-control-tower/act-dashboard-api/pom.xml act-dashboard-api/pom.xml
COPY agent-control-tower/act-mcp/pom.xml act-mcp/pom.xml
COPY agent-control-tower/act-app/pom.xml act-app/pom.xml
COPY agent-control-tower/act-test-support/pom.xml act-test-support/pom.xml
RUN mvn dependency:go-offline -B -pl act-app -am || true

# Stage 2: Build
FROM deps AS build
COPY agent-control-tower/ /build/
RUN mvn package -DskipTests -pl act-app -am -B

# Stage 3: Build the qwen-live-bridge (the realtime phone bridge the backend spawns)
FROM node:22-slim AS live-bridge
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /bridge
COPY packages/qwen-live-bridge/package.json packages/qwen-live-bridge/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY packages/qwen-live-bridge/ ./
RUN pnpm build && pnpm prune --prod

# Stage 4: Runtime
FROM eclipse-temurin:21-jre-jammy AS runtime
# git + curl power the git pack and the whitelisted shell tools.
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates && \
    rm -rf /var/lib/apt/lists/*
# gh backs git_create_pr (`gh pr create`, #65) and authenticates from GH_TOKEN, which
# GitPackHandler already injects. This step needs build-time egress to https://cli.github.com;
# set --build-arg INSTALL_GH=false for air-gapped/restricted builds (agents then fall back to the
# GitHub REST API via curl in shell_exec or the http_request tool).
ARG INSTALL_GH=true
RUN if [ "$INSTALL_GH" = "true" ]; then \
        apt-get update && \
        curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
            -o /usr/share/keyrings/githubcli-archive-keyring.gpg && \
        chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg && \
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
            > /etc/apt/sources.list.d/github-cli.list && \
        apt-get update && apt-get install -y --no-install-recommends gh && \
        rm -rf /var/lib/apt/lists/*; \
    fi
# Node runs the bundled qwen-live-bridge; the slim image's binary is glibc-based
# and compatible with this Jammy runtime.
COPY --from=live-bridge /usr/local/bin/node /usr/local/bin/node
COPY --from=live-bridge /bridge/dist /opt/aria/qwen-live-bridge/dist
COPY --from=live-bridge /bridge/node_modules /opt/aria/qwen-live-bridge/node_modules
COPY --from=live-bridge /bridge/package.json /opt/aria/qwen-live-bridge/package.json
RUN groupadd -r aria && useradd -m -r -g aria -s /bin/false aria
RUN mkdir -p /app/data /workspaces && chown -R aria:aria /app/data /workspaces
USER aria
WORKDIR /app
COPY --from=build /build/act-app/target/act-app-*.jar /app/aria-conductor.jar
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=60s \
  CMD curl -sf http://localhost:8080/actuator/health || exit 1
# The wrapper aliases LLM_API_KEY into DEEPSEEK_API_KEY only on a DeepSeek base URL
# (compose cannot test the URL); run it through /bin/sh so no exec bit is needed.
COPY agent-control-tower/docker-entrypoint.sh /app/docker-entrypoint.sh
ENTRYPOINT ["/bin/sh", "/app/docker-entrypoint.sh", "java", "-XX:+UseContainerSupport", "-XX:MaxRAMPercentage=75.0", \
  "--enable-preview", "-jar", "/app/aria-conductor.jar"]
