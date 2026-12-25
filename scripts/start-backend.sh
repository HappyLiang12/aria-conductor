#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
BACKEND_DIR="$PROJECT_ROOT/agent-control-tower"

# Shared container-runtime helpers (load_dotenv, resolve_container_runtime)
# shellcheck source=lib/container-runtime.sh
source "$SCRIPT_DIR/lib/container-runtime.sh"
load_dotenv "$PROJECT_ROOT"

# Parse arguments
PROFILE="${SPRING_PROFILES_ACTIVE:-h2}"
ARIA_ORCA_ENDPOINT="${ARIA_ORCA_ENDPOINT:-http://127.0.0.1:19478}"
SKIP_RUNTIME="${SKIP_RUNTIME:-false}"
SKIP_BUILD="${SKIP_BUILD:-false}"
WITH_MEMORY_HUB="${WITH_MEMORY_HUB:-false}"
WITH_WEKNORA="${WITH_WEKNORA:-false}"

while [[ $# -gt 0 ]]; do
    case $1 in
        --profile=*) PROFILE="${1#*=}"; shift ;;
        --orca-endpoint=*) ARIA_ORCA_ENDPOINT="${1#*=}"; shift ;;
        --skip-runtime) SKIP_RUNTIME="true"; shift ;;
        --skip-sandbox) SKIP_RUNTIME="true"; shift ;;
        --skip-build) SKIP_BUILD="true"; shift ;;
        --with-memory-hub) WITH_MEMORY_HUB="true"; shift ;;
        --with-weknora) WITH_WEKNORA="true"; shift ;;
        *) shift ;;
    esac
done
export ARIA_ORCA_ENDPOINT

# Local dev convenience: orca-runtime fails closed without ORCA_BRIDGE_TOKEN unless
# ORCA_ALLOW_INSECURE_LOCAL=true. Never override an explicit operator setting or a token.
if [ -z "${ORCA_BRIDGE_TOKEN:-}" ] && [ -z "${ORCA_ALLOW_INSECURE_LOCAL:-}" ]; then
    export ORCA_ALLOW_INSECURE_LOCAL=true
    echo "  ORCA_BRIDGE_TOKEN not set; enabling ORCA_ALLOW_INSECURE_LOCAL=true for local dev"
fi

# ── Run-owned absolute paths (F30: outside the checkout, never cwd-relative) ──
# A run's worktree, generated configuration and retained results are owned by the
# backend's run roots. The run roots default to a user-scoped location OUTSIDE this checkout
# ($LOCALAPPDATA/AriaConductor/workspaces on Windows; $HOME/.aria-conductor/workspaces
# otherwise), so a bare git command in a run's scratch directory cannot resolve to the
# operator repository. Paths are absolute and do not depend on the working directory
# the Spring Boot process happens to run in (mvn spring-boot:run -pl act-app runs in
# act-app/). An operator-provided value (including one loaded from .env) always wins.
# shellcheck source=lib/workspace-roots.sh
source "$SCRIPT_DIR/lib/workspace-roots.sh"
workspace_roots="$(resolve_workspace_roots)" || {
    echo "ERROR: cannot resolve the workspace roots: set LOCALAPPDATA or HOME, or set ARIA_WORKSPACES_RUNTIME_ROOT and ARIA_WORKSPACES_RESULT_ROOT explicitly." >&2
    exit 1
}
export ARIA_WORKSPACES_RUNTIME_ROOT="${workspace_roots%%|*}"
export ARIA_WORKSPACES_RESULT_ROOT="${workspace_roots#*|}"
echo "  Workspace runtime root: $ARIA_WORKSPACES_RUNTIME_ROOT"
echo "  Workspace result root : $ARIA_WORKSPACES_RESULT_ROOT"

# Prerequisites check
check_command() {
    if ! command -v "$1" &> /dev/null; then
        echo "ERROR: $1 is not installed. $2"
        exit 1
    fi
}

check_command "java" "Install JDK 21: https://adoptium.net/"
check_command "mvn" "Install Maven 3.9+: https://maven.apache.org/"

java -version 2>&1 | grep -q "21" || echo "WARNING: JDK 21 recommended. Current version may not be compatible."

# Container runtime status (optional: only needed to start orca-runtime)
echo "Container runtimes:"
for rt in docker podman; do
    if command -v "$rt" &> /dev/null; then
        if "$rt" info &> /dev/null; then
            echo "  $rt: running"
        else
            echo "  WARNING: $rt is installed but not running. Needed to start orca-runtime."
        fi
    else
        echo "  $rt: not installed"
    fi
done
if resolve_container_runtime; then
    if [ -n "$CONTAINER_RT" ]; then
        if [ "$CONTAINER_RT_MODE" = "explicit" ]; then
            echo "  Container runtime: $CONTAINER_RT (explicit: CONTAINER_RUNTIME)"
        else
            echo "  Container runtime: $CONTAINER_RT (auto-detected)"
        fi
    else
        echo "  WARNING: No container runtime available. Aria will run in degraded mode until orca-runtime is reachable."
    fi
fi

# ── Orca runtime execution plane (Aria 3.2) ──
# The backend talks to orca-runtime over HTTP (opencode + qoder + Playwright run there).
# If it is unreachable and a container runtime is available, start it via compose and
# wait for /health. Without a container runtime, warn and continue in degraded mode.
if [ "$SKIP_RUNTIME" != "true" ]; then
    echo "Checking orca-runtime at ${ARIA_ORCA_ENDPOINT}..."
    if curl -sf "${ARIA_ORCA_ENDPOINT}/health" >/dev/null 2>&1; then
        echo "  orca-runtime: already healthy"
    else
        rt_available=""
        if resolve_container_runtime && [ -n "$CONTAINER_RT" ]; then
            rt_available="$CONTAINER_RT"
        fi
        if [ -n "$rt_available" ]; then
            echo "  Starting orca-runtime ($rt_available compose up -d orca-runtime)..."
            if (cd "$PROJECT_ROOT" && "$rt_available" compose up -d orca-runtime); then
                waited=0
                while [ "$waited" -lt 45 ]; do
                    if curl -sf "${ARIA_ORCA_ENDPOINT}/health" >/dev/null 2>&1; then
                        echo "  orca-runtime: healthy"
                        break
                    fi
                    sleep 1
                    waited=$((waited + 1))
                done
                if ! curl -sf "${ARIA_ORCA_ENDPOINT}/health" >/dev/null 2>&1; then
                    echo "WARNING: orca-runtime did not become healthy within 45s; Aria will run in degraded mode." >&2
                fi
            else
                echo "WARNING: failed to start orca-runtime; Aria will run in degraded mode." >&2
            fi
        else
            echo "WARNING: orca-runtime is unreachable and no container runtime (docker/podman) is available."
            echo "         Aria will start in degraded mode until orca-runtime is reachable at ${ARIA_ORCA_ENDPOINT}." >&2
        fi
    fi
fi

# ── LLM credentials (injected into orca-runtime sessions) ──
# Alias the platform key only on a DeepSeek base URL: the AR locator spends
# DEEPSEEK_API_KEY and must never send another provider's bearer to api.deepseek.com.
if [ -z "${DEEPSEEK_API_KEY:-}" ] && [ -n "${LLM_API_KEY:-}" ] \
        && [[ "${LLM_BASE_URL:-}" == *api.deepseek.com* ]]; then
    export DEEPSEEK_API_KEY="$LLM_API_KEY"
fi

if [ -z "${GITHUB_TOKEN:-}" ]; then
    echo "WARN: GITHUB_TOKEN is not set; BA/Dev agents cannot read issues or clone repos in orca-runtime. Set GITHUB_TOKEN and restart the backend: the credential is resolved once at startup. The dashboard has no credential editor yet; an operator with API access can store it via POST /api/v1/packs/pack-git-0001/credentials and restart."
fi

echo "Starting Aria Conductor backend..."
echo "  Profile: $PROFILE"
echo "  Orca runtime: $ARIA_ORCA_ENDPOINT"
echo "  Port: 8080"

if [ "$WITH_MEMORY_HUB" = "true" ]; then
    memory_hub_vault="${ARIA_MEMORY_QMD_VAULT_DIR:-${HOME}/aria-memory-vault}"
    memory_hub_project="${ARIA_MEMORY_QMD_PROJECT:-aria-conductor}"
    export ARIA_MEMORY_VAULT_DIR="$memory_hub_vault"
    echo "Starting qmd memory hub..."
    if ! bash "$SCRIPT_DIR/qmd-runtime/start-qmd.sh" start; then
        echo "ERROR: qmd memory hub failed to start" >&2
        exit 1
    fi
    export ARIA_MEMORY_QMD_ENABLED=true
    export ARIA_MEMORY_QMD_URL="http://127.0.0.1:8181"
    export ARIA_MEMORY_QMD_PROJECT="$memory_hub_project"
    export ARIA_MEMORY_QMD_VAULT_DIR="$memory_hub_vault"
    export ARIA_KNOWLEDGE_QMD_ENABLED=true
    export ARIA_KNOWLEDGE_QMD_URL="http://127.0.0.1:8181"
    export ARIA_KNOWLEDGE_QMD_PROJECT="$memory_hub_project"
    export ARIA_KNOWLEDGE_QMD_VAULT_DIR="$memory_hub_vault"
    mkdir -p "$PROJECT_ROOT/.run"
    printf 'aria-qmd\n' > "$PROJECT_ROOT/.run/memory-hub.started"
    echo "  qmd memory hub: enabled (project $memory_hub_project)"
fi

# WeKnora is an independent opt-in sidecar. Its runtime owns marker creation and
# MCP readiness; this parent only consumes the project-scoped markers and derives
# the same loopback URL for Spring. Every failure path leaves Aria available.
if [ "$WITH_WEKNORA" = "true" ]; then
    weknora_project="${WEKNORA_COMPOSE_PROJECT:-aria-weknora}"
    weknora_run_dir="${WEKNORA_RUN_DIR:-$PROJECT_ROOT/.run}"
    weknora_runtime="$SCRIPT_DIR/weknora-runtime/start-weknora.sh"
    weknora_optional_timeout="${WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS:-120}"
    export ARIA_KNOWLEDGE_WEKNORA_ENABLED=false
    export ARIA_KNOWLEDGE_WEKNORA_URL=""
    export ARIA_KNOWLEDGE_WEKNORA_TOKEN=""
    export WEKNORA_MCP_URL=""

    weknora_degrade() {
        echo "WARNING: $* Aria will start without WeKnora; qmd/database fallback remains." >&2
    }

    # The runtime has its own long health/MCP retry loops. Bound the whole optional
    # invocation from the parent so those loops can never consume Aria's startup budget.
    weknora_terminate_runtime() {
        local pid="$1" child parent
        while read -r child parent; do
            if [ "$parent" = "$pid" ]; then
                weknora_terminate_runtime "$child"
            fi
        done < <(ps -eo pid=,ppid=)
        kill -KILL "$pid" 2>/dev/null || true
    }

    if [[ ! "$weknora_project" =~ ^[a-z0-9][a-z0-9_-]*$ ]]; then
        weknora_degrade "WEKNORA_COMPOSE_PROJECT is invalid."
    elif [[ ! "$weknora_optional_timeout" =~ ^[1-9][0-9]*$ ]]; then
        weknora_degrade "WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS must be a positive integer."
    elif [ ! -f "$weknora_runtime" ]; then
        weknora_degrade "the WeKnora runtime script is missing."
    else
        export WEKNORA_COMPOSE_PROJECT="$weknora_project"
        echo "  WeKnora optional start timeout: $weknora_optional_timeout seconds"
        echo "Starting optional WeKnora sidecar (project $weknora_project)..."
        bash "$weknora_runtime" start &
        weknora_runtime_pid=$!
        weknora_wait_started=$SECONDS
        weknora_timed_out=false
        while kill -0 "$weknora_runtime_pid" 2>/dev/null; do
            if (( SECONDS - weknora_wait_started >= weknora_optional_timeout )); then
                weknora_timed_out=true
                weknora_terminate_runtime "$weknora_runtime_pid"
                wait "$weknora_runtime_pid" 2>/dev/null || true
                break
            fi
            sleep 0.2
        done

        if [ "$weknora_timed_out" = "true" ]; then
            weknora_degrade "the optional sidecar did not finish within $weknora_optional_timeout seconds; its runtime was stopped."
        elif wait "$weknora_runtime_pid"; then
            weknora_started_marker="$weknora_run_dir/weknora-$weknora_project.started"
            weknora_ready_marker="$weknora_run_dir/weknora-$weknora_project.ready"
            if [ ! -f "$weknora_started_marker" ] || [ ! -f "$weknora_ready_marker" ]; then
                weknora_degrade "the project-specific started and ready markers were not both created."
            elif [ "$(<"$weknora_started_marker")" != "$weknora_project" ] \
                || [ "$(<"$weknora_ready_marker")" != "$weknora_project" ]; then
                weknora_degrade "the project-specific markers do not match WEKNORA_COMPOSE_PROJECT."
            elif [ -z "${WEKNORA_MCP_ENDPOINT_ID:-}" ] || [ -z "${WEKNORA_MCP_TOKEN:-}" ]; then
                weknora_degrade "the MCP endpoint id or token is empty."
            else
                weknora_url="http://127.0.0.1:${WEKNORA_PORT:-18088}/mcp/$WEKNORA_MCP_ENDPOINT_ID"
                export ARIA_KNOWLEDGE_WEKNORA_ENABLED=true
                export ARIA_KNOWLEDGE_WEKNORA_URL="$weknora_url"
                export ARIA_KNOWLEDGE_WEKNORA_TOKEN="$WEKNORA_MCP_TOKEN"
                export WEKNORA_MCP_URL="$weknora_url"
                echo "  WeKnora: ready ($weknora_url)"
            fi
        else
            weknora_degrade "the optional sidecar failed to start or its MCP readiness probe failed."
        fi
    fi
fi

cd "$BACKEND_DIR"

if [ "$SKIP_BUILD" != "true" ]; then
    echo "Installing backend modules (mvn install -DskipTests -q)..."
    mvn install -DskipTests -q
fi

echo "Launching Spring Boot..."
# R-F6 mitigation: JDK 21 HttpClient HTTP/1.1 idle-connection keep-alive tuning.
# The default keepalive.timeout (1200s = 20min) is below the 15-31min opencode task window,
# so idle connections get dropped mid-task; raising it (plus a larger connection pool) reduces
# those drops. NOTE: this cannot fix opencode serve's own timeout on the sandbox side.
# java.net.preferIPv4Stack: "localhost" resolves to the IPv6 loopback ([::1]) and the JDK client
# dials the first resolved address, so the direct execd endpoints intermittently fail at connect
# time ("Failed to connect to localhost/[0:0:0:0:0:0:0:1]:<port>"); pinning IPv4 kills that flake.
mvn spring-boot:run -pl act-app \
    -Dspring-boot.run.profiles="$PROFILE" \
    -Dspring-boot.run.jvmArguments="--enable-preview -Djdk.httpclient.keepalive.timeout=3600 -Djdk.httpclient.connectionPoolSize=8 -Djava.net.preferIPv4Stack=true"
