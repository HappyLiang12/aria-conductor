#!/usr/bin/env bash
# Podman-only WeKnora v0.9.0 sidecar. Docker is deliberately not a fallback.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
VERSION="v0.9.0"
PINNED_COMMIT="f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7"
UPSTREAM_URL="https://github.com/Tencent/WeKnora.git"
OVERRIDE="$SCRIPT_DIR/compose.override.yaml"
PROJECT="${WEKNORA_COMPOSE_PROJECT:-aria-weknora}"
WEKNORA_HOME="${WEKNORA_HOME:-$HOME/.aria-conductor/weknora}"
SOURCE="$WEKNORA_HOME/$VERSION"
VAULT_DIR="${ARIA_MEMORY_VAULT_DIR:-$HOME/aria-memory-vault}"
RUN_DIR="${WEKNORA_RUN_DIR:-$REPO_ROOT/.run}"
STARTED_MARKER="$RUN_DIR/weknora-$PROJECT.started"
READY_MARKER="$RUN_DIR/weknora-$PROJECT.ready"

APP_PORT="${WEKNORA_PORT:-18088}"
UI_PORT="${WEKNORA_UI_PORT:-18089}"
EMBEDDING_PORT="${WEKNORA_EMBEDDING_PORT:-18434}"
WEKNORA_APP_URL="http://127.0.0.1:$APP_PORT"
WEKNORA_UI_URL="http://127.0.0.1:$UI_PORT"
WEKNORA_EMBEDDING_URL="http://127.0.0.1:$EMBEDDING_PORT"
HEALTH_URL="$WEKNORA_APP_URL/health"
MCP_INITIALIZE_PAYLOAD='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"aria-conductor","version":"1"}}}'
CHAT_BACKEND_CONFIGURED=0
CHAT_CONFIG_INCOMPLETE=0
MCP_CONFIGURED=0
MCP_URL=""

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  printf 'usage: %s {start|stop|status|logs}\n' "$0" >&2
  exit 2
}

validate_project() {
  local value="$1"
  [[ "$value" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail "WEKNORA_COMPOSE_PROJECT is invalid; use lowercase letters, digits, hyphens, or underscores, starting with a letter or digit."
}

validate_project "$PROJECT"
export WEKNORA_COMPOSE_PROJECT="$PROJECT"
# The MCP URL is always derived from the validated endpoint id. Never inherit an
# operator-supplied full URL that could contain userinfo, query secrets, or a fragment.
export WEKNORA_MCP_URL=""

require_podman() {
  command -v podman >/dev/null 2>&1 || fail "podman is required; Docker is not a fallback."
  PODMAN="$(command -v podman)"
}

validate_port() {
  local name="$1"
  local value="$2"
  [[ "$value" =~ ^[0-9]+$ ]] || fail "$name must be an integer from 1 to 65535."
  (( 10#$value >= 1 && 10#$value <= 65535 )) || fail "$name must be an integer from 1 to 65535."
}

url_host() {
  local url="$1"
  local authority host
  [[ "$url" == http://* || "$url" == https://* ]] || fail "chat base URL must use http or https."
  authority="${url#*://}"
  authority="${authority%%/*}"
  authority="${authority%%\?*}"
  authority="${authority%%\#*}"
  authority="${authority##*@}"
  if [[ "$authority" == \[* ]]; then
    host="${authority#\[}"
    host="${host%%\]*}"
  else
    host="${authority%%:*}"
  fi
  [ -n "$host" ] || fail "chat base URL has no host."
  printf '%s' "$host"
}

configure_start_env() {
  local compose_version="${WEKNORA_COMPOSE_VERSION:-$VERSION}"
  local chat_mode="${WEKNORA_CHAT_MODE:-auto}"
  local chat_base_url="" chat_model="" chat_host="" ssrf_hosts="ollama"
  local endpoint_id="${WEKNORA_MCP_ENDPOINT_ID:-}"
  local endpoint_token="${WEKNORA_MCP_TOKEN:-}"

  [ "$compose_version" = "$VERSION" ] || fail "WEKNORA_COMPOSE_VERSION is pinned to $VERSION."
  validate_port WEKNORA_PORT "$APP_PORT"
  validate_port WEKNORA_UI_PORT "$UI_PORT"
  validate_port WEKNORA_EMBEDDING_PORT "$EMBEDDING_PORT"

  case "$chat_mode" in
    auto)
      if [ -n "${WEKNORA_CHAT_GATEWAY_BASE_URL:-}" ] && [ -n "${WEKNORA_CHAT_GATEWAY_MODEL:-}" ]; then
        chat_base_url="$WEKNORA_CHAT_GATEWAY_BASE_URL"
        chat_model="$WEKNORA_CHAT_GATEWAY_MODEL"
      else
        chat_base_url="${WEKNORA_CHAT_LOCAL_BASE_URL:-}"
        chat_model="${WEKNORA_CHAT_LOCAL_MODEL:-}"
      fi
      ;;
    gateway)
      [ -n "${WEKNORA_CHAT_GATEWAY_BASE_URL:-}" ] || fail "WEKNORA_CHAT_GATEWAY_BASE_URL is required in gateway mode."
      [ -n "${WEKNORA_CHAT_GATEWAY_MODEL:-}" ] || fail "WEKNORA_CHAT_GATEWAY_MODEL is required in gateway mode."
      chat_base_url="$WEKNORA_CHAT_GATEWAY_BASE_URL"
      chat_model="$WEKNORA_CHAT_GATEWAY_MODEL"
      ;;
    local)
      chat_base_url="${WEKNORA_CHAT_LOCAL_BASE_URL:-}"
      chat_model="${WEKNORA_CHAT_LOCAL_MODEL:-}"
      ;;
    *)
      fail "WEKNORA_CHAT_MODE must be auto, gateway, or local."
      ;;
  esac

  CHAT_BACKEND_CONFIGURED=0
  CHAT_CONFIG_INCOMPLETE=0
  if [ -n "$chat_base_url" ]; then
    chat_host="$(url_host "$chat_base_url")"
    ssrf_hosts="$ssrf_hosts,$chat_host"
    if [ -n "$chat_model" ]; then
      CHAT_BACKEND_CONFIGURED=1
    else
      CHAT_CONFIG_INCOMPLETE=1
    fi
  fi

  export WEKNORA_VERSION="$VERSION"
  export GIN_MODE=release
  export APP_PORT="$APP_PORT"
  export FRONTEND_PORT="$UI_PORT"
  export OLLAMA_BASE_URL=http://ollama:11434
  export SSRF_WHITELIST_EXTRA="$ssrf_hosts"
  export WEKNORA_APP_URL WEKNORA_UI_URL WEKNORA_EMBEDDING_URL
  export WEKNORA_EMBEDDING_BASE_URL="${WEKNORA_EMBEDDING_BASE_URL:-http://ollama:11434}"
  export WEKNORA_EMBEDDING_MODEL="${WEKNORA_EMBEDDING_MODEL:-nomic-embed-text}"

  MCP_CONFIGURED=0
  MCP_URL=""
  export WEKNORA_MCP_URL=""
  if [ -n "$endpoint_id" ]; then
    [[ "$endpoint_id" =~ ^[A-Za-z0-9._~-]+$ ]] || fail "WEKNORA_MCP_ENDPOINT_ID must be a single URL path segment."
    case "$endpoint_token" in
      *$'\n'*|*$'\r'*) fail "WEKNORA_MCP_TOKEN must not contain line breaks." ;;
    esac
    if [ -n "$endpoint_token" ]; then
      MCP_CONFIGURED=1
      MCP_URL="$WEKNORA_APP_URL/mcp/$endpoint_id"
      export WEKNORA_MCP_URL="$MCP_URL"
    fi
  fi
}

verify_source_pin() {
  local head tag
  command -v git >/dev/null 2>&1 || fail "git is required to verify the cached WeKnora source."
  if ! head="$(git -C "$SOURCE" rev-parse HEAD 2>/dev/null)"; then
    fail "cached WeKnora source is not a Git checkout: $SOURCE"
  fi
  if ! tag="$(git -C "$SOURCE" describe --tags --exact-match HEAD 2>/dev/null)"; then
    fail "cached WeKnora tag mismatch; expected $VERSION at $PINNED_COMMIT."
  fi
  [ "$head" = "$PINNED_COMMIT" ] || fail "cached WeKnora commit mismatch; expected $PINNED_COMMIT."
  [ "$tag" = "$VERSION" ] || fail "cached WeKnora tag mismatch; expected $VERSION at $PINNED_COMMIT."
}

ensure_source() {
  if [ ! -d "$SOURCE" ]; then
    command -v git >/dev/null 2>&1 || fail "git is required to cache the upstream WeKnora source."
    mkdir -p "$(dirname "$SOURCE")"
    git clone --branch "$VERSION" --depth 1 "$UPSTREAM_URL" "$SOURCE"
  fi
  [ -f "$SOURCE/docker-compose.yml" ] || fail "cached WeKnora source is incomplete: $SOURCE"
  [ -f "$OVERRIDE" ] || fail "Compose override is missing: $OVERRIDE"
  verify_source_pin
  if [ ! -f "$SOURCE/.env" ]; then
    [ -f "$SOURCE/.env.example" ] || fail "upstream .env.example is missing: $SOURCE"
    (umask 077; cp "$SOURCE/.env.example" "$SOURCE/.env")
  fi
  chmod 600 "$SOURCE/.env"
}

compose() {
  "$PODMAN" compose -p "$PROJECT" -f "$SOURCE/docker-compose.yml" -f "$OVERRIDE" "$@"
}

validate_health_controls() {
  local attempts="${WEKNORA_HEALTH_ATTEMPTS:-180}"
  local interval="${WEKNORA_HEALTH_INTERVAL_SECONDS:-1}"
  [[ "$attempts" =~ ^[1-9][0-9]*$ ]] || fail "WEKNORA_HEALTH_ATTEMPTS must be a positive integer."
  [[ "$interval" =~ ^[0-9]+([.][0-9]+)?$ ]] || fail "WEKNORA_HEALTH_INTERVAL_SECONDS must be a non-negative number."
}

wait_health() {
  local attempts="${WEKNORA_HEALTH_ATTEMPTS:-180}"
  local interval="${WEKNORA_HEALTH_INTERVAL_SECONDS:-1}"
  local i
  validate_health_controls
  for ((i = 1; i <= attempts; i++)); do
    if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    if (( i < attempts )); then
      sleep "$interval"
    fi
  done
  printf 'ERROR: WeKnora did not become healthy at %s; check: %s logs\n' "$HEALTH_URL" "$0" >&2
  return 1
}

wait_mcp_ready() {
  local attempts="${WEKNORA_HEALTH_ATTEMPTS:-180}"
  local interval="${WEKNORA_HEALTH_INTERVAL_SECONDS:-1}"
  local endpoint_token="${WEKNORA_MCP_TOKEN:-}"
  local response i
  validate_health_controls
  for ((i = 1; i <= attempts; i++)); do
    if response="$(curl -fsS --max-time 5 \
      -H "Authorization: Bearer $endpoint_token" \
      -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' \
      --data "$MCP_INITIALIZE_PAYLOAD" "$MCP_URL" 2>/dev/null)"; then
      if printf '%s' "$response" | grep -Eq '"result"[[:space:]]*:[[:space:]]*\{' \
        && printf '%s' "$response" | grep -Eq '"protocolVersion"[[:space:]]*:'; then
        return 0
      fi
    fi
    if (( i < attempts )); then
      sleep "$interval"
    fi
  done
  printf 'ERROR: WeKnora MCP initialize probe did not succeed at %s; check endpoint id, token, and logs.\n' "$MCP_URL" >&2
  return 1
}

clear_markers() {
  rm -f -- "$STARTED_MARKER" "$READY_MARKER"
}

start_runtime() {
  # Marker semantics are per attempt: clear both before any fallible work.
  clear_markers
  # This preflight intentionally precedes Podman, Git, and every image pull.
  [ -d "$VAULT_DIR" ] || fail "vault not found: $VAULT_DIR"
  require_podman
  configure_start_env
  ensure_source
  compose up -d app frontend ollama
  wait_health
  mkdir -p "$RUN_DIR"
  printf '%s\n' "$PROJECT" > "$STARTED_MARKER"
  if [ "$MCP_CONFIGURED" -eq 1 ]; then
    wait_mcp_ready
    printf '%s\n' "$PROJECT" > "$READY_MARKER"
  fi
  printf 'WeKnora app: %s\n' "$WEKNORA_APP_URL"
  printf 'WeKnora UI: %s\n' "$WEKNORA_UI_URL"
  printf 'WeKnora embedding: %s\n' "$WEKNORA_EMBEDDING_URL"
  if [ "$MCP_CONFIGURED" -eq 1 ]; then
    printf 'WeKnora MCP ready: %s\n' "$MCP_URL"
  else
    printf 'WeKnora MCP: not configured; app-only readiness.\n'
  fi
  if [ "$CHAT_CONFIG_INCOMPLETE" -eq 1 ]; then
    printf 'WeKnora chat backend: not configured (incomplete: selected URL has no model); ask, summaries, and Auto-Wiki may degrade.\n'
  elif [ "$CHAT_BACKEND_CONFIGURED" -eq 0 ]; then
    printf 'WeKnora chat backend: not configured; ask, summaries, and Auto-Wiki may degrade.\n'
  fi
}

stop_runtime() {
  require_podman
  if [ ! -f "$SOURCE/docker-compose.yml" ] || [ ! -f "$OVERRIDE" ]; then
    fail "cached WeKnora Compose source is missing; cannot verify project $PROJECT stopped; markers preserved."
  fi
  verify_source_pin
  # No -v: named volumes survive stop/start. --remove-orphans is scoped by -p.
  compose down --remove-orphans
  rm -f -- "$STARTED_MARKER" "$READY_MARKER"
}

status_runtime() {
  validate_port WEKNORA_PORT "$APP_PORT"
  validate_port WEKNORA_UI_PORT "$UI_PORT"
  validate_port WEKNORA_EMBEDDING_PORT "$EMBEDDING_PORT"
  require_podman
  "$PODMAN" ps --filter "label=io.podman.compose.project=$PROJECT" --format '{{.Names}} {{.Status}}'
  if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
    printf 'WeKnora app healthy: %s\n' "$WEKNORA_APP_URL"
  else
    printf 'WeKnora app not healthy: %s\n' "$WEKNORA_APP_URL"
  fi
}

logs_runtime() {
  require_podman
  [ -f "$SOURCE/docker-compose.yml" ] || fail "cached WeKnora source is missing: $SOURCE"
  [ -f "$OVERRIDE" ] || fail "Compose override is missing: $OVERRIDE"
  verify_source_pin
  compose logs --tail 100
}

cmd="${1:-start}"
case "$cmd" in
  start) start_runtime ;;
  stop) stop_runtime ;;
  status) status_runtime ;;
  logs) logs_runtime ;;
  *) usage ;;
esac
