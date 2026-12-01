#!/usr/bin/env bash
# Contract test for the Podman-only WeKnora runtime. No containers or network.
set -euo pipefail

# Never inherit operator WeKnora/Aria configuration or credentials. Preserve only
# the process tools needed to locate and run the real Compose parser.
if [ "${WEKNORA_RUNTIME_TEST_CLEAN_ENV:-0}" != 1 ]; then
  TEST_PATH="$0"
  case "$TEST_PATH" in
    /*) ;;
    *) TEST_PATH="$(pwd -P)/$TEST_PATH" ;;
  esac
  exec /usr/bin/env -i \
    PATH="${PATH:-/usr/bin:/bin}" \
    HOME="${HOME:-/tmp}" \
    TMPDIR="${TMPDIR:-/tmp}" \
    WEKNORA_RUNTIME_TEST_CLEAN_ENV=1 \
    /bin/bash "$TEST_PATH" "$@"
fi

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/start-weknora.sh"
POWERSHELL_SCRIPT="$SCRIPT_DIR/start-weknora.ps1"
POWERSHELL_TEST="$SCRIPT_DIR/start-weknora.ps1.test.ps1"
README="$SCRIPT_DIR/README.md"
OVERRIDE="$SCRIPT_DIR/compose.override.yaml"
BASE_FIXTURE="$SCRIPT_DIR/compose.test-base.yaml"
SYSTEM_PATH="$PATH"
SYSTEM_HOME="$HOME"
REAL_PODMAN="$(command -v podman || true)"
[ -n "$REAL_PODMAN" ] || fail "real podman is required for the Compose merge contract"
command -v python3 >/dev/null 2>&1 || fail "python3 is required to inspect Compose JSON"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/weknora-runtime-test.XXXXXX")"
trap '/bin/rm -rf "$TMP"' EXIT

assert_log_contains() {
  grep -F -- "$1" "$FAKE_CALL_LOG" >/dev/null 2>&1 || fail "missing command fragment: $1"
}

assert_log_not_contains() {
  if grep -F -- "$1" "$FAKE_CALL_LOG" >/dev/null 2>&1; then
    fail "unexpected command fragment: $1"
  fi
}

assert_file_contains() {
  grep -F -- "$2" "$1" >/dev/null 2>&1 || fail "missing text in $1: $2"
}

assert_file_not_contains() {
  if grep -F -- "$2" "$1" >/dev/null 2>&1; then
    fail "unexpected text in $1: $2"
  fi
}

assert_windows_project_validation_contract() {
  [ -f "$POWERSHELL_SCRIPT" ] || fail "PowerShell runtime script is missing: $POWERSHELL_SCRIPT"
  [ -f "$POWERSHELL_TEST" ] || fail "PowerShell validation regression is missing: $POWERSHELL_TEST"

  # PowerShell's default regex matching is case-insensitive. Keep the macOS lane
  # honest even though it cannot execute the Windows regression on this host.
  assert_file_contains "$POWERSHELL_SCRIPT" '$Project -cnotmatch'
  assert_file_not_contains "$POWERSHELL_SCRIPT" '$Project -notmatch'
  assert_file_contains "$POWERSHELL_SCRIPT" '[switch]$ValidateProject'
  assert_file_contains "$POWERSHELL_SCRIPT" 'if ($ValidateProject)'
  assert_file_contains "$POWERSHELL_TEST" "'UPPER'"
  assert_file_contains "$POWERSHELL_TEST" "'../escape'"
  assert_file_contains "$POWERSHELL_TEST" "'-leading'"
  assert_file_contains "$POWERSHELL_TEST" 'weknora-$Project.started'
  assert_file_contains "$POWERSHELL_TEST" 'weknora-$Project.ready'
}

assert_marker_name_contract() {
  local file
  for file in "$SCRIPT" "$POWERSHELL_SCRIPT" "$README"; do
    assert_file_not_contains "$file" '.startarted'
    assert_file_not_contains "$file" '.run/weknora.started'
    assert_file_not_contains "$file" '.run/weknora.ready'
  done
  assert_file_contains "$SCRIPT" 'weknora-$PROJECT.started'
  assert_file_contains "$SCRIPT" 'weknora-$PROJECT.ready'
  assert_file_contains "$POWERSHELL_SCRIPT" 'weknora-$Project.started'
  assert_file_contains "$POWERSHELL_SCRIPT" 'weknora-$Project.ready'
  assert_file_contains "$README" '.run/weknora-<project>.started'
  assert_file_contains "$README" '.run/weknora-<project>.ready'
}

count_log_matches() {
  local count
  count="$(grep -Fc -- "$1" "$FAKE_CALL_LOG" || true)"
  printf '%s' "$count"
}

reset_calls() {
  : > "$FAKE_CALL_LOG"
  : > "$FAKE_CURL_COUNT"
  : > "$FAKE_MCP_COUNT"
  export FAKE_CURL_FAILURES=0
  export FAKE_CURL_ALWAYS_FAIL=0
  export FAKE_MCP_FAILURES=0
  export FAKE_MCP_ALWAYS_FAIL=0
  export FAKE_COMPOSE_FAIL=0
}

seed_markers() {
  local project="$1"
  local run_dir="$2"
  /bin/mkdir -p "$run_dir"
  printf '%s\n' "$project" > "$run_dir/weknora-$project.started"
  printf '%s\n' "$project" > "$run_dir/weknora-$project.ready"
}

assert_no_markers() {
  local project="$1"
  local run_dir="$2"
  [ ! -e "$run_dir/weknora-$project.started" ] || fail "start failure left the $project started marker"
  [ ! -e "$run_dir/weknora-$project.ready" ] || fail "start failure left the $project ready marker"
}

validate_merged_compose() {
  local project="$1"
  local output="$TMP/compose-$project.json"
  local errors="$TMP/compose-$project.err"
  if ! env -i \
    PATH="$SYSTEM_PATH" HOME="$SYSTEM_HOME" TMPDIR="$TMP" \
    WEKNORA_COMPOSE_PROJECT="$project" \
    WEKNORA_VERSION=v0.9.0 \
    APP_PORT=18088 FRONTEND_PORT=18089 \
    WEKNORA_PORT=18088 WEKNORA_UI_PORT=18089 WEKNORA_EMBEDDING_PORT=18434 \
    SSRF_WHITELIST_EXTRA=ollama,host.docker.internal \
    GIN_MODE=release \
    "$REAL_PODMAN" compose -p "$project" \
    -f "$BASE_FIXTURE" -f "$OVERRIDE" config --format json \
    > "$output" 2> "$errors"; then
    fail "real Compose parser failed for $project: $(tr '\n' ' ' < "$errors")"
  fi
  if ! python3 - "$output" "$project" <<'PY'
import json
import sys

model = json.load(open(sys.argv[1], encoding="utf-8"))
project = sys.argv[2]
services = model.get("services", {})
required = {"app", "frontend", "postgres", "redis", "docreader", "ollama"}
assert required <= set(services), f"missing services: {sorted(required - set(services))}"

expected_images = {
    "app": "wechatopenai/weknora-app:v0.9.0",
    "frontend": "wechatopenai/weknora-ui:v0.9.0",
    "docreader": "wechatopenai/weknora-docreader:v0.9.0",
    "postgres": "paradedb/paradedb:v0.25.11-pg17",
    "redis": "redis:7.0-alpine",
    "ollama": "docker.io/ollama/ollama:0.12.11",
}
for service, image in expected_images.items():
    assert services[service].get("image") == image, (service, services[service].get("image"), image)
    assert "WeKnora-network" in services[service].get("networks", {}), service

for service, target, published in (("app", 8080, 18088), ("frontend", 80, 18089), ("ollama", 11434, 18434)):
    ports = services[service].get("ports", [])
    assert len(ports) == 1, (service, ports)
    port = ports[0]
    assert port.get("host_ip") == "127.0.0.1", (service, port)
    assert int(port["target"]) == target, (service, port)
    assert str(port["published"]) == str(published), (service, port)
    assert port.get("protocol", "tcp") == "tcp", (service, port)

for service in ("postgres", "redis", "docreader"):
    assert not services[service].get("ports"), (service, services[service].get("ports"))
assert "50051" in [str(value) for value in services["docreader"].get("expose", [])]

for service in required:
    assert services[service].get("container_name") == f"{project}-{service}", (
        service,
        services[service].get("container_name"),
        f"{project}-{service}",
    )

app_mounts = {
    (mount.get("type"), mount.get("source"), mount.get("target"), bool(mount.get("read_only", False)))
    for mount in services["app"].get("volumes", [])
}
assert app_mounts == {
    ("volume", "data-files", "/data/files", False),
    ("volume", "docreader-tmp", "/tmp/docreader", True),
}, app_mounts
ollama_mounts = services["ollama"].get("volumes", [])
assert len(ollama_mounts) == 1, ollama_mounts
assert ollama_mounts[0].get("type") == "volume", ollama_mounts
assert ollama_mounts[0].get("source") == "ollama-models", ollama_mounts
assert ollama_mounts[0].get("target") == "/root/.ollama", ollama_mounts

required_volumes = {"data-files", "docreader-tmp", "postgres-data", "redis-data", "ollama-models"}
volumes = model.get("volumes", {})
assert required_volumes <= set(volumes), sorted(required_volumes - set(volumes))
for name in required_volumes:
    assert volumes[name].get("name") == f"{project}_{name}", (name, volumes[name])

app_env = services["app"].get("environment", {})
docreader_env = services["docreader"].get("environment", {})
assert app_env.get("WEKNORA_VERSION") == "v0.9.0", app_env
assert app_env.get("GIN_MODE") == "release", app_env
assert app_env.get("SSRF_WHITELIST_EXTRA") == "ollama,host.docker.internal", app_env
assert docreader_env.get("SSRF_WHITELIST_EXTRA") == "ollama,host.docker.internal", docreader_env
PY
  then
    fail "real Compose parser rejected the merged contract for $project"
  fi
}

BIN="$TMP/bin"
HOME_DIR="$TMP/home"
VAULT="$TMP/vault"
WORK="$TMP/work"
CACHE="$TMP/cache"
SOURCE="$CACHE/v0.9.0"
RUN_DIR="$TMP/repo/.run"
PROJECT="aria-weknora"
LIVE_PROJECT="aria-weknora-live"
MARKER="$RUN_DIR/weknora-$PROJECT.started"
READY_MARKER="$RUN_DIR/weknora-$PROJECT.ready"
FAKE_CALL_LOG="$TMP/calls.log"
FAKE_CURL_COUNT="$TMP/curl-count"
FAKE_MCP_COUNT="$TMP/mcp-count"
export FAKE_CALL_LOG FAKE_CURL_COUNT FAKE_MCP_COUNT

/bin/mkdir -p "$BIN" "$HOME_DIR" "$VAULT/knowledge/verified" "$WORK"
: > "$FAKE_CALL_LOG"
: > "$FAKE_CURL_COUNT"
: > "$FAKE_MCP_COUNT"

cat > "$BIN/fake-common.sh" <<'EOF'
log_call() {
  local name="$1"
  shift
  {
    printf '%s' "$name"
    local arg
    for arg in "$@"; do
      printf ' <%s>' "$arg"
    done
    printf '\n'
  } >> "$FAKE_CALL_LOG"
}
EOF

cat > "$BIN/podman" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/fake-common.sh"
log_call podman "$@"
printf 'env WEKNORA_VERSION=%s GIN_MODE=%s APP_PORT=%s FRONTEND_PORT=%s SSRF_WHITELIST_EXTRA=%s PROJECT=%s\n' \
  "${WEKNORA_VERSION:-}" "${GIN_MODE:-}" "${APP_PORT:-}" "${FRONTEND_PORT:-}" \
  "${SSRF_WHITELIST_EXTRA:-}" "${WEKNORA_COMPOSE_PROJECT:-}" >> "$FAKE_CALL_LOG"
if [ "${1:-}" = ps ]; then
  printf '%s-app Up\n' "${WEKNORA_COMPOSE_PROJECT:-aria-weknora}"
fi
if [ "${1:-}" = compose ] && [ "${FAKE_COMPOSE_FAIL:-0}" = 1 ]; then
  exit 1
fi
EOF

cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/fake-common.sh"
safe_args=()
is_mcp=0
auth_ok=0
initialize_ok=0
for arg in "$@"; do
  case "$arg" in
    Authorization:\ Bearer\ *) safe_args+=("Authorization: Bearer <redacted>") ;;
    *) safe_args+=("$arg") ;;
  esac
  case "$arg" in
    */mcp/*) is_mcp=1 ;;
  esac
  if [ -n "${FAKE_EXPECT_MCP_TOKEN:-}" ] && [ "$arg" = "Authorization: Bearer $FAKE_EXPECT_MCP_TOKEN" ]; then
    auth_ok=1
  fi
  case "$arg" in
    *'"method":"initialize"'*) initialize_ok=1 ;;
  esac
done
log_call curl "${safe_args[@]}"

if [ "$is_mcp" = 1 ]; then
  count=0
  if [ -f "$FAKE_MCP_COUNT" ]; then
    read -r count < "$FAKE_MCP_COUNT" || true
  fi
  count=$((count + 1))
  printf '%s\n' "$count" > "$FAKE_MCP_COUNT"
  [ "$auth_ok" = 1 ] || exit 22
  [ "$initialize_ok" = 1 ] || exit 22
  if [ "${FAKE_MCP_ALWAYS_FAIL:-0}" = 1 ]; then
    exit 22
  fi
  if [ "$count" -le "${FAKE_MCP_FAILURES:-0}" ]; then
    exit 22
  fi
  printf '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"weknora","version":"test"}}}\n'
  exit 0
fi

count=0
if [ -f "$FAKE_CURL_COUNT" ]; then
  read -r count < "$FAKE_CURL_COUNT" || true
fi
count=$((count + 1))
printf '%s\n' "$count" > "$FAKE_CURL_COUNT"
if [ "${FAKE_CURL_ALWAYS_FAIL:-0}" = 1 ]; then
  exit 22
fi
if [ "$count" -le "${FAKE_CURL_FAILURES:-0}" ]; then
  exit 22
fi
printf '{"status":"ok"}\n'
EOF

cat > "$BIN/git" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/fake-common.sh"
log_call git "$@"
if [ "${1:-}" = clone ]; then
  destination=""
  for destination in "$@"; do :; done
  /bin/mkdir -p "$destination"
  printf 'services: {}\n' > "$destination/docker-compose.yml"
  printf 'DB_USER=postgres\nDB_NAME=WeKnora\n' > "$destination/.env.example"
  printf 'f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7\n' > "$destination/.fake-git-head"
  printf 'v0.9.0\n' > "$destination/.fake-git-tag"
  exit 0
fi
if [ "${1:-}" = -C ] && [ "$#" -ge 3 ]; then
  repo="$2"
  action="$3"
  case "$action" in
    rev-parse)
      IFS= read -r value < "$repo/.fake-git-head"
      printf '%s\n' "$value"
      ;;
    describe)
      IFS= read -r value < "$repo/.fake-git-tag"
      printf '%s\n' "$value"
      ;;
    *) exit 2 ;;
  esac
  exit 0
fi
exit 2
EOF

cat > "$BIN/mkdir" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/fake-common.sh"
log_call mkdir "$@"
exec /bin/mkdir "$@"
EOF

cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/fake-common.sh"
log_call docker "$@"
exit 99
EOF

chmod +x "$BIN/podman" "$BIN/curl" "$BIN/git" "$BIN/mkdir" "$BIN/docker"
export PATH="$BIN:$SYSTEM_PATH"
export HOME="$HOME_DIR"
export WEKNORA_HOME="$CACHE"
export WEKNORA_RUN_DIR="$RUN_DIR"
export ARIA_MEMORY_VAULT_DIR="$VAULT"
export WEKNORA_HEALTH_ATTEMPTS=3
export WEKNORA_HEALTH_INTERVAL_SECONDS=0
export WEKNORA_CHAT_MODE=auto
export WEKNORA_CHAT_LOCAL_BASE_URL=http://host.docker.internal:8095/v1
export WEKNORA_CHAT_LOCAL_MODEL=qwen-local
export WEKNORA_COMPOSE_PROJECT="$PROJECT"
export CONTAINER_RUNTIME=docker
export FAKE_EXPECT_MCP_TOKEN=""

[ -f "$SCRIPT" ] || fail "runtime script is missing: $SCRIPT"
[ -f "$OVERRIDE" ] || fail "Compose override is missing: $OVERRIDE"
[ -f "$BASE_FIXTURE" ] || fail "Compose test fixture is missing: $BASE_FIXTURE"
assert_windows_project_validation_contract
assert_marker_name_contract

# WK-01/WK-02/WK-03: the real provider must merge replacement sequences, images,
# internal-only services, project-qualified names, and named volumes. This runs
# before the fake lifecycle suite and starts/pulls nothing.
validate_merged_compose "$PROJECT"
validate_merged_compose "$LIVE_PROJECT"

# WK-09: start clears both markers before the first fallible preflight.
reset_calls
seed_markers "$PROJECT" "$RUN_DIR"
export ARIA_MEMORY_VAULT_DIR="$TMP/missing-vault"
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/missing.out" 2> "$TMP/missing.err"; then
  fail "start succeeded with a missing vault"
fi
assert_file_contains "$TMP/missing.err" 'vault not found'
assert_no_markers "$PROJECT" "$RUN_DIR"
[ ! -s "$FAKE_CALL_LOG" ] || fail "missing vault invoked a fake external command"
export ARIA_MEMORY_VAULT_DIR="$VAULT"

# Start uses Podman, verifies the clone pin, retries health, and writes only the
# started marker when MCP is unconfigured. An inherited credential URL is ignored.
reset_calls
export FAKE_CURL_FAILURES=2
export WEKNORA_MCP_URL='http://dummy-user:dummy-pass@example.test/mcp?token=dummy-query#dummy-fragment'
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/start.out" 2> "$TMP/start.err"; then
  fail "start failed: $(tr '\n' ' ' < "$TMP/start.err")"
fi
[ -f "$MARKER" ] || fail "start did not write $MARKER"
[ ! -e "$READY_MARKER" ] || fail "unconfigured MCP wrote the ready marker"
assert_file_contains "$MARKER" "$PROJECT"
assert_file_contains "$TMP/start.out" 'http://127.0.0.1:18088'
assert_file_contains "$TMP/start.out" 'http://127.0.0.1:18089'
assert_file_contains "$TMP/start.out" 'http://127.0.0.1:18434'
assert_file_contains "$TMP/start.out" 'WeKnora MCP: not configured'
assert_file_not_contains "$TMP/start.out" 'dummy-user'
assert_file_not_contains "$TMP/start.out" 'dummy-pass'
assert_file_not_contains "$TMP/start.out" 'dummy-query'
assert_log_contains 'git <clone> <--branch> <v0.9.0> <--depth> <1>'
assert_log_contains '<https://github.com/Tencent/WeKnora.git>'
assert_log_contains "<$SOURCE>"
assert_log_contains 'git <-C>'
assert_log_contains '<rev-parse> <HEAD>'
assert_log_contains '<describe> <--tags> <--exact-match> <HEAD>'
assert_log_contains "podman <compose> <-p> <$PROJECT>"
assert_log_contains "<$SOURCE/docker-compose.yml>"
assert_log_contains "<$OVERRIDE>"
assert_log_contains '<up> <-d> <app> <frontend> <ollama>'
assert_log_not_contains 'docker <'
assert_log_contains 'env WEKNORA_VERSION=v0.9.0 GIN_MODE=release APP_PORT=18088 FRONTEND_PORT=18089 SSRF_WHITELIST_EXTRA=ollama,host.docker.internal PROJECT=aria-weknora'
assert_log_contains '<http://127.0.0.1:18088/health>'
[ "$(cat "$FAKE_CURL_COUNT")" -ge 3 ] || fail "start did not retry the health check"
[ -f "$SOURCE/.env" ] || fail "start did not prepare the upstream .env"
unset WEKNORA_MCP_URL

# A second start reuses and re-verifies the cached tag instead of cloning again.
reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/restart.out" 2> "$TMP/restart.err"; then
  fail "second start failed: $(tr '\n' ' ' < "$TMP/restart.err")"
fi
assert_log_not_contains 'git <clone>'
assert_log_contains '<rev-parse> <HEAD>'

# Explicit gateway selection contributes its hostname to the SSRF allowlist.
reset_calls
export WEKNORA_CHAT_MODE=gateway
export WEKNORA_CHAT_GATEWAY_BASE_URL=https://gateway.example.test/v1
export WEKNORA_CHAT_GATEWAY_MODEL=gateway-model
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/gateway.out" 2> "$TMP/gateway.err"; then
  fail "gateway start failed: $(tr '\n' ' ' < "$TMP/gateway.err")"
fi
assert_log_contains 'SSRF_WHITELIST_EXTRA=ollama,gateway.example.test'
export WEKNORA_CHAT_MODE=auto
unset WEKNORA_CHAT_GATEWAY_BASE_URL WEKNORA_CHAT_GATEWAY_MODEL

# Incomplete auto gateway configuration falls back to local; with no local URL,
# start must still say chat features are unconfigured.
reset_calls
export WEKNORA_CHAT_GATEWAY_BASE_URL=https://gateway.example.test/v1
unset WEKNORA_CHAT_LOCAL_BASE_URL WEKNORA_CHAT_LOCAL_MODEL
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/no-chat.out" 2> "$TMP/no-chat.err"; then
  fail "search-only start failed: $(tr '\n' ' ' < "$TMP/no-chat.err")"
fi
assert_file_contains "$TMP/no-chat.out" 'chat backend: not configured'
unset WEKNORA_CHAT_GATEWAY_BASE_URL
export WEKNORA_CHAT_LOCAL_BASE_URL=http://host.docker.internal:8095/v1

# WK-07: local and auto-fallback URLs without a model are incomplete, not configured.
reset_calls
export WEKNORA_CHAT_MODE=local
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/local-incomplete.out" 2> "$TMP/local-incomplete.err"; then
  fail "local search-only start failed: $(tr '\n' ' ' < "$TMP/local-incomplete.err")"
fi
assert_file_contains "$TMP/local-incomplete.out" 'chat backend: not configured (incomplete'
export WEKNORA_CHAT_MODE=auto
export WEKNORA_CHAT_GATEWAY_BASE_URL=https://gateway.example.test/v1
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/auto-incomplete.out" 2> "$TMP/auto-incomplete.err"; then
  fail "auto search-only start failed: $(tr '\n' ' ' < "$TMP/auto-incomplete.err")"
fi
assert_file_contains "$TMP/auto-incomplete.out" 'chat backend: not configured (incomplete'
unset WEKNORA_CHAT_GATEWAY_BASE_URL
export WEKNORA_CHAT_LOCAL_MODEL=qwen-local

# WK-05: configured MCP readiness requires a bearer-authenticated initialize
# response. The started marker survives, but ready appears only after success.
reset_calls
export WEKNORA_MCP_ENDPOINT_ID=verified-endpoint
export WEKNORA_MCP_TOKEN=dummy-mcp-token
export FAKE_EXPECT_MCP_TOKEN="$WEKNORA_MCP_TOKEN"
export FAKE_MCP_FAILURES=1
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/mcp.out" 2> "$TMP/mcp.err"; then
  fail "configured MCP start failed: $(tr '\n' ' ' < "$TMP/mcp.err")"
fi
[ -f "$MARKER" ] || fail "configured MCP start lost the started marker"
[ -f "$READY_MARKER" ] || fail "successful MCP initialize did not write the ready marker"
assert_file_contains "$READY_MARKER" "$PROJECT"
assert_file_contains "$TMP/mcp.out" 'WeKnora MCP ready: http://127.0.0.1:18088/mcp/verified-endpoint'
assert_log_contains '<Authorization: Bearer <redacted>>'
assert_log_contains '<http://127.0.0.1:18088/mcp/verified-endpoint>'
assert_log_contains '"method":"initialize"'
assert_file_not_contains "$TMP/mcp.out" 'dummy-mcp-token'
assert_file_not_contains "$TMP/mcp.err" 'dummy-mcp-token'
assert_log_not_contains 'dummy-mcp-token'
[ "$(cat "$FAKE_MCP_COUNT")" -ge 2 ] || fail "MCP initialize was not retried"

reset_calls
export FAKE_MCP_ALWAYS_FAIL=1
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/mcp-fail.out" 2> "$TMP/mcp-fail.err"; then
  fail "start reported success after a failed MCP initialize"
fi
[ -f "$MARKER" ] || fail "app-health success did not preserve the started marker"
[ ! -e "$READY_MARKER" ] || fail "failed MCP initialize wrote the ready marker"
assert_file_contains "$TMP/mcp-fail.err" 'MCP initialize probe did not succeed'
assert_file_not_contains "$TMP/mcp-fail.out" 'dummy-mcp-token'
assert_file_not_contains "$TMP/mcp-fail.err" 'dummy-mcp-token'

# A partial MCP configuration is app-only readiness, never MCP-ready.
reset_calls
export FAKE_MCP_ALWAYS_FAIL=0
unset WEKNORA_MCP_TOKEN FAKE_EXPECT_MCP_TOKEN
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/mcp-partial.out" 2> "$TMP/mcp-partial.err"; then
  fail "partial MCP configuration failed the app-only start"
fi
[ -f "$MARKER" ] || fail "partial MCP configuration lost the started marker"
[ ! -e "$READY_MARKER" ] || fail "partial MCP configuration wrote the ready marker"
assert_file_contains "$TMP/mcp-partial.out" 'WeKnora MCP: not configured'
unset WEKNORA_MCP_ENDPOINT_ID
export WEKNORA_MCP_TOKEN=dummy-mcp-token
reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/mcp-token-only.out" 2> "$TMP/mcp-token-only.err"; then
  fail "token-only MCP configuration failed the app-only start"
fi
[ -f "$MARKER" ] || fail "token-only MCP configuration lost the started marker"
[ ! -e "$READY_MARKER" ] || fail "token-only MCP configuration wrote the ready marker"
assert_file_contains "$TMP/mcp-token-only.out" 'WeKnora MCP: not configured'
assert_log_not_contains '/mcp/'
unset WEKNORA_MCP_TOKEN

# Status and logs are read-only: no clone, directory creation, lifecycle command,
# or marker/config rewrite. Logs still verify the cached source pin.
marker_before="$(cksum < "$MARKER")"
env_before="$(cksum < "$SOURCE/.env")"
reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" status) > "$TMP/status.out" 2> "$TMP/status.err"; then
  fail "status failed: $(tr '\n' ' ' < "$TMP/status.err")"
fi
assert_log_contains 'podman <ps>'
assert_log_contains "<label=io.podman.compose.project=$PROJECT>"
assert_log_not_contains 'git <'
assert_log_not_contains 'mkdir <'
assert_log_not_contains '<up>'
assert_log_not_contains '<down>'
[ "$marker_before" = "$(cksum < "$MARKER")" ] || fail "status changed the marker"
[ "$env_before" = "$(cksum < "$SOURCE/.env")" ] || fail "status changed the cached .env"

reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" logs) > "$TMP/logs.out" 2> "$TMP/logs.err"; then
  fail "logs failed: $(tr '\n' ' ' < "$TMP/logs.err")"
fi
assert_log_contains "podman <compose> <-p> <$PROJECT>"
assert_log_contains '<logs> <--tail> <100>'
assert_log_contains '<rev-parse> <HEAD>'
assert_log_not_contains 'git <clone>'
assert_log_not_contains 'mkdir <'
[ "$marker_before" = "$(cksum < "$MARKER")" ] || fail "logs changed the marker"

# WK-03: the live selector reaches Compose, marker paths/content, status, logs,
# and stop without touching the default project's markers.
reset_calls
export WEKNORA_COMPOSE_PROJECT="$LIVE_PROJECT"
export WEKNORA_MCP_ENDPOINT_ID=verified-endpoint
export WEKNORA_MCP_TOKEN=dummy-mcp-token
export FAKE_EXPECT_MCP_TOKEN="$WEKNORA_MCP_TOKEN"
if ! (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/live-start.out" 2> "$TMP/live-start.err"; then
  fail "live-project start failed: $(tr '\n' ' ' < "$TMP/live-start.err")"
fi
LIVE_MARKER="$RUN_DIR/weknora-$LIVE_PROJECT.started"
LIVE_READY_MARKER="$RUN_DIR/weknora-$LIVE_PROJECT.ready"
[ -f "$LIVE_MARKER" ] || fail "live-project started marker is missing"
[ -f "$LIVE_READY_MARKER" ] || fail "live-project ready marker is missing"
assert_file_contains "$LIVE_MARKER" "$LIVE_PROJECT"
assert_file_contains "$LIVE_READY_MARKER" "$LIVE_PROJECT"
assert_file_contains "$MARKER" "$PROJECT"
assert_log_contains "podman <compose> <-p> <$LIVE_PROJECT>"

reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" status) > "$TMP/live-status.out" 2> "$TMP/live-status.err"; then
  fail "live-project status failed"
fi
assert_log_contains "<label=io.podman.compose.project=$LIVE_PROJECT>"
reset_calls
if ! (cd "$WORK" && bash "$SCRIPT" logs) > "$TMP/live-logs.out" 2> "$TMP/live-logs.err"; then
  fail "live-project logs failed"
fi
assert_log_contains "podman <compose> <-p> <$LIVE_PROJECT>"

reset_calls
(cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/live-stop1.out" 2> "$TMP/live-stop1.err" || fail "first live stop failed"
(cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/live-stop2.out" 2> "$TMP/live-stop2.err" || fail "second live stop failed"
[ ! -e "$LIVE_MARKER" ] || fail "live stop left the started marker"
[ ! -e "$LIVE_READY_MARKER" ] || fail "live stop left the ready marker"
[ -f "$MARKER" ] || fail "live stop removed the default project's marker"
[ "$(count_log_matches "podman <compose> <-p> <$LIVE_PROJECT>")" = 2 ] || fail "live stop did not run exactly two scoped Compose calls"
assert_log_not_contains '<-v>'
assert_log_not_contains '<volume>'
assert_log_not_contains '<prune>'

export WEKNORA_COMPOSE_PROJECT="$PROJECT"
unset WEKNORA_MCP_ENDPOINT_ID WEKNORA_MCP_TOKEN FAKE_EXPECT_MCP_TOKEN
reset_calls
(cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/stop1.out" 2> "$TMP/stop1.err" || fail "first stop failed"
(cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/stop2.out" 2> "$TMP/stop2.err" || fail "second stop failed"
[ ! -e "$MARKER" ] || fail "stop left the started marker"
[ ! -e "$READY_MARKER" ] || fail "stop left the ready marker"
[ "$(count_log_matches "podman <compose> <-p> <$PROJECT>")" = 2 ] || fail "stop did not run exactly two project-scoped Compose calls"
[ "$(count_log_matches '<down> <--remove-orphans>')" = 2 ] || fail "stop did not preserve volumes on both calls"
assert_log_not_contains '<-v>'
assert_log_not_contains '<volume>'
assert_log_not_contains '<prune>'
assert_log_not_contains '<weknora-poc>'

# WK-04: a missing cache cannot be treated as an absent-pod success. Both stop
# attempts fail clearly, invoke no pod fallback, and preserve both markers.
seed_markers "$PROJECT" "$RUN_DIR"
mv "$SOURCE" "$TMP/source-away"
reset_calls
if (cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/cache-stop1.out" 2> "$TMP/cache-stop1.err"; then
  fail "stop reported success without the cached Compose source"
fi
if (cd "$WORK" && bash "$SCRIPT" stop) > "$TMP/cache-stop2.out" 2> "$TMP/cache-stop2.err"; then
  fail "repeated cache-less stop reported success"
fi
assert_file_contains "$TMP/cache-stop1.err" 'cached WeKnora Compose source is missing'
[ -f "$MARKER" ] || fail "cache-less stop removed the started marker"
[ -f "$READY_MARKER" ] || fail "cache-less stop removed the ready marker"
assert_log_not_contains 'podman <pod>'
[ ! -s "$FAKE_CALL_LOG" ] || fail "cache-less stop invoked an unverified fallback"
mv "$TMP/source-away" "$SOURCE"

# WK-08: existing-cache commit or tag mismatch fails closed, without fetching or
# overwriting, and WK-09 clears stale markers before that preflight.
head_before="$(cat "$SOURCE/.fake-git-head")"
tag_before="$(cat "$SOURCE/.fake-git-tag")"
printf '0000000000000000000000000000000000000000\n' > "$SOURCE/.fake-git-head"
reset_calls
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/pin-head.out" 2> "$TMP/pin-head.err"; then
  fail "start accepted a cached commit mismatch"
fi
assert_file_contains "$TMP/pin-head.err" 'cached WeKnora commit mismatch'
assert_no_markers "$PROJECT" "$RUN_DIR"
assert_log_not_contains 'git <fetch>'
assert_log_not_contains '<up>'
printf '%s\n' "$head_before" > "$SOURCE/.fake-git-head"

printf 'v0.8.0\n' > "$SOURCE/.fake-git-tag"
reset_calls
seed_markers "$PROJECT" "$RUN_DIR"
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/pin-tag.out" 2> "$TMP/pin-tag.err"; then
  fail "start accepted a cached tag mismatch"
fi
assert_file_contains "$TMP/pin-tag.err" 'cached WeKnora tag mismatch'
assert_no_markers "$PROJECT" "$RUN_DIR"
assert_log_not_contains 'git <fetch>'
assert_log_not_contains '<up>'
printf '%s\n' "$tag_before" > "$SOURCE/.fake-git-tag"

# WK-09: invalid runtime configuration also clears stale markers before failing.
reset_calls
seed_markers "$PROJECT" "$RUN_DIR"
export WEKNORA_COMPOSE_VERSION=v0.0.0
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/version.out" 2> "$TMP/version.err"; then
  fail "start accepted an unpinned WeKnora version"
fi
assert_file_contains "$TMP/version.err" 'pinned to v0.9.0'
assert_no_markers "$PROJECT" "$RUN_DIR"
[ ! -s "$FAKE_CALL_LOG" ] || fail "version preflight invoked an external command"
unset WEKNORA_COMPOSE_VERSION

# WK-06: malformed credential-bearing chat URLs produce generic errors and do
# not leak userinfo, query values, fragments, or the full URL.
reset_calls
seed_markers "$PROJECT" "$RUN_DIR"
export WEKNORA_CHAT_MODE=local
DUMMY_CREDENTIAL_URL='ftp://dummy-user:dummy-secret@example.test/v1?api_key=dummy-query#dummy-fragment'
export WEKNORA_CHAT_LOCAL_BASE_URL="$DUMMY_CREDENTIAL_URL"
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/url-leak.out" 2> "$TMP/url-leak.err"; then
  fail "start accepted a credential-bearing unsupported chat URL"
fi
assert_file_contains "$TMP/url-leak.err" 'chat base URL must use http or https'
assert_file_not_contains "$TMP/url-leak.out" 'dummy-user'
assert_file_not_contains "$TMP/url-leak.out" 'dummy-secret'
assert_file_not_contains "$TMP/url-leak.out" 'dummy-query'
assert_file_not_contains "$TMP/url-leak.out" 'dummy-fragment'
assert_file_not_contains "$TMP/url-leak.out" "$DUMMY_CREDENTIAL_URL"
assert_file_not_contains "$TMP/url-leak.err" 'dummy-user'
assert_file_not_contains "$TMP/url-leak.err" 'dummy-secret'
assert_file_not_contains "$TMP/url-leak.err" 'dummy-query'
assert_file_not_contains "$TMP/url-leak.err" 'dummy-fragment'
assert_file_not_contains "$TMP/url-leak.err" "$DUMMY_CREDENTIAL_URL"
assert_no_markers "$PROJECT" "$RUN_DIR"
[ ! -s "$FAKE_CALL_LOG" ] || fail "invalid chat URL invoked an external command"
export WEKNORA_CHAT_LOCAL_BASE_URL=http://host.docker.internal:8095/v1
export WEKNORA_CHAT_LOCAL_MODEL=qwen-local
export WEKNORA_CHAT_MODE=auto

# Invalid project names, including path traversal and option-like prefixes, are
# rejected before any project-scoped operation.
for invalid_project in 'Bad Project' '../escape' '-leading' 'UPPER'; do
  reset_calls
  export WEKNORA_COMPOSE_PROJECT="$invalid_project"
  if (cd "$WORK" && bash "$SCRIPT" status) > "$TMP/project.out" 2> "$TMP/project.err"; then
    fail "status accepted an invalid Compose project name: $invalid_project"
  fi
  assert_file_contains "$TMP/project.err" 'WEKNORA_COMPOSE_PROJECT is invalid'
  [ ! -s "$FAKE_CALL_LOG" ] || fail "invalid project invoked an external command"
done
export WEKNORA_COMPOSE_PROJECT="$PROJECT"

# Every printed endpoint is validated first; an invalid port cannot inject
# userinfo, query data, or a fragment into the status URL.
reset_calls
export WEKNORA_PORT='18088@dummy-user:dummy-pass@example.test?token=dummy-port#dummy-fragment'
if (cd "$WORK" && bash "$SCRIPT" status) > "$TMP/port-leak.out" 2> "$TMP/port-leak.err"; then
  fail "status accepted a credential-bearing invalid app port"
fi
assert_file_contains "$TMP/port-leak.err" 'WEKNORA_PORT must be an integer'
assert_file_not_contains "$TMP/port-leak.out" 'dummy-user'
assert_file_not_contains "$TMP/port-leak.out" 'dummy-pass'
assert_file_not_contains "$TMP/port-leak.out" 'dummy-port'
assert_file_not_contains "$TMP/port-leak.out" 'dummy-fragment'
assert_file_not_contains "$TMP/port-leak.err" 'dummy-user'
assert_file_not_contains "$TMP/port-leak.err" 'dummy-pass'
assert_file_not_contains "$TMP/port-leak.err" 'dummy-port'
assert_file_not_contains "$TMP/port-leak.err" 'dummy-fragment'
[ ! -s "$FAKE_CALL_LOG" ] || fail "invalid status port invoked an external command"
unset WEKNORA_PORT

# A health timeout clears both stale markers and never claims readiness.
reset_calls
seed_markers "$PROJECT" "$RUN_DIR"
export FAKE_CURL_ALWAYS_FAIL=1
export WEKNORA_HEALTH_ATTEMPTS=2
if (cd "$WORK" && bash "$SCRIPT" start) > "$TMP/timeout.out" 2> "$TMP/timeout.err"; then
  fail "start succeeded without a healthy app"
fi
assert_no_markers "$PROJECT" "$RUN_DIR"
assert_file_contains "$TMP/timeout.err" 'did not become healthy'

printf 'PASS: WeKnora runtime contract (real Compose merge, project scoping, pin/cache, chat selection, app/MCP readiness, credential hygiene, status/logs, stop/preflight failures)\n'
