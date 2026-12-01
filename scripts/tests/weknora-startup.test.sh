#!/usr/bin/env bash
# Deterministic Task 6 launcher regressions. The real start-backend.sh runs in a
# temporary checkout; Java, Maven, container CLIs, qmd, and WeKnora are stubs.
# No Aria process, container, network request, or operator credential is used.
set -euo pipefail

if [ "${WEKNORA_STARTUP_TEST_CLEAN_ENV:-0}" != 1 ]; then
  TEST_PATH="$0"
  case "$TEST_PATH" in
    /*) ;;
    *) TEST_PATH="$(pwd -P)/$TEST_PATH" ;;
  esac
  exec /usr/bin/env -i \
    PATH="${PATH:-/usr/bin:/bin}" \
    HOME="${HOME:-/tmp}" \
    TMPDIR="${TMPDIR:-/tmp}" \
    WEKNORA_STARTUP_TEST_CLEAN_ENV=1 \
    /bin/bash "$TEST_PATH" "$@"
fi

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

pass() {
  printf 'PASS: %s\n' "$*"
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd -P)"
LAUNCHER="$REPO_ROOT/scripts/start-backend.sh"
SYSTEM_PATH="$PATH"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/weknora-startup-test.XXXXXX")"
trap '/bin/rm -rf "$TMP"' EXIT

FIXTURE="$TMP/repo"
BIN="$TMP/bin"
RUN_DIR="$FIXTURE/.run"
TEST_MVN_LOG="$TMP/maven.log"
TEST_RUNTIME_LOG="$TMP/runtime.log"
TEST_EXTERNAL_LOG="$TMP/external.log"
TEST_QMD_LOG="$TMP/qmd.log"
CASE_OUT="$TMP/case.out"
CASE_ERR="$TMP/case.err"
LAST_ELAPSED=0
PROJECT="aria-weknora-live"
OTHER_PROJECT="aria-weknora-other"
SYNTHETIC_TOKEN="synthetic-startup-token"

/bin/mkdir -p "$FIXTURE/scripts/lib" "$FIXTURE/scripts/weknora-runtime" \
  "$FIXTURE/scripts/qmd-runtime" "$FIXTURE/agent-control-tower" "$BIN" "$RUN_DIR"
/bin/cp "$LAUNCHER" "$FIXTURE/scripts/start-backend.sh"
/bin/cp "$REPO_ROOT/scripts/lib/container-runtime.sh" "$FIXTURE/scripts/lib/container-runtime.sh"
/bin/cp "$REPO_ROOT/scripts/lib/workspace-roots.sh" "$FIXTURE/scripts/lib/workspace-roots.sh"

assert_file_contains() {
  local file="$1" expected="$2"
  [ -f "$file" ] || fail "missing file: $file"
  grep -F -- "$expected" "$file" >/dev/null 2>&1 || fail "missing text in $file: $expected"
}

assert_file_not_contains() {
  local file="$1" unexpected="$2"
  if [ -f "$file" ] && grep -F -- "$unexpected" "$file" >/dev/null 2>&1; then
    fail "unexpected text in $file: $unexpected"
  fi
}

assert_log_contains() {
  assert_file_contains "$TEST_RUNTIME_LOG" "$1"
}

assert_log_not_contains() {
  assert_file_not_contains "$TEST_RUNTIME_LOG" "$1"
}

assert_file_line_equals() {
  local file="$1" expected="$2"
  [ -f "$file" ] || fail "missing file: $file"
  grep -Fqx -- "$expected" "$file" || fail "missing exact line in $file: $expected"
}

assert_maven_value() {
  local key="$1" expected="$2"
  assert_file_line_equals "$TEST_MVN_LOG" "$key=$expected"
}

assert_marker_value() {
  local marker="$1" expected="$2"
  assert_file_line_equals "$marker" "$expected"
}

assert_no_secret_output() {
  assert_file_not_contains "$CASE_OUT" "$SYNTHETIC_TOKEN"
  assert_file_not_contains "$CASE_ERR" "$SYNTHETIC_TOKEN"
}

seed_marker_pair() {
  local project="$1"
  /bin/mkdir -p "$RUN_DIR"
  printf '%s\n' "$project" > "$RUN_DIR/weknora-$project.started"
  printf '%s\n' "$project" > "$RUN_DIR/weknora-$project.ready"
}

terminate_tree() {
  local pid="$1" child parent
  while read -r child parent; do
    if [ "$parent" = "$pid" ]; then
      terminate_tree "$child"
    fi
  done < <(ps -eo pid=,ppid=)
  kill -KILL "$pid" 2>/dev/null || true
}

prepare_case() {
  local mode="$1"
  /bin/rm -rf "$RUN_DIR"
  /bin/mkdir -p "$RUN_DIR"
  : > "$TEST_MVN_LOG"
  : > "$TEST_RUNTIME_LOG"
  : > "$TEST_EXTERNAL_LOG"
  : > "$TEST_QMD_LOG"
  export TEST_MVN_LOG TEST_RUNTIME_LOG TEST_EXTERNAL_LOG TEST_QMD_LOG
  export TEST_MODE="$mode"
  export WEKNORA_COMPOSE_PROJECT="$PROJECT"
  export WEKNORA_RUN_DIR="$RUN_DIR"
  export WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS=5
  export WEKNORA_MCP_ENDPOINT_ID=synthetic-endpoint
  export WEKNORA_MCP_TOKEN="$SYNTHETIC_TOKEN"
  export WEKNORA_PORT=18088
  export ADK_PROVIDER=test-provider
  export ARIA_WORKSPACES_RUNTIME_ROOT="$TMP/workspaces/runs"
  export ARIA_WORKSPACES_RESULT_ROOT="$TMP/workspaces/results"
}

run_launcher() {
  local name="$1" deadline pid rc start elapsed
  shift
  start="$(date +%s)"
  bash "$FIXTURE/scripts/start-backend.sh" --skip-sandbox --skip-build "$@" \
    > "$CASE_OUT" 2> "$CASE_ERR" &
  pid=$!
  deadline=$((SECONDS + 8))
  while kill -0 "$pid" 2>/dev/null; do
    if (( SECONDS >= deadline )); then
      terminate_tree "$pid"
      wait "$pid" 2>/dev/null || true
      fail "$name held the launcher beyond the 8-second regression bound"
    fi
    sleep 0.1
  done
  set +e
  wait "$pid"
  rc=$?
  set -e
  elapsed=$(( $(date +%s) - start ))
  LAST_ELAPSED="$elapsed"
  [ "$rc" -eq 0 ] || fail "$name exited $rc; inspect $CASE_OUT and $CASE_ERR"
  assert_file_contains "$TEST_MVN_LOG" 'spring-boot:run'
  assert_no_secret_output
}

write_stub() {
  local path="$1"
  /bin/cat > "$path" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
EOF
  shift
  printf '%s\n' "$*" >> "$path"
  chmod +x "$path"
}

write_stub "$BIN/java" 'printf '\''openjdk version "21.0.0"\n'\'' >&2'
write_stub "$BIN/mvn" '
  {
    printf "args:"
    for arg in "$@"; do printf " <%s>" "$arg"; done
    printf "\nenabled=%s\nurl=%s\ntoken=%s\nproject=%s\n" \
      "${ARIA_KNOWLEDGE_WEKNORA_ENABLED-<unset>}" \
      "${ARIA_KNOWLEDGE_WEKNORA_URL-<unset>}" \
      "${ARIA_KNOWLEDGE_WEKNORA_TOKEN-<unset>}" \
      "${WEKNORA_COMPOSE_PROJECT-<unset>}"
  } >> "$TEST_MVN_LOG"
'
write_stub "$BIN/docker" 'printf "docker %s\n" "$*" >> "$TEST_EXTERNAL_LOG"; exit 97'
write_stub "$BIN/podman" 'printf "podman %s\n" "$*" >> "$TEST_EXTERNAL_LOG"; exit 97'
write_stub "$FIXTURE/scripts/qmd-runtime/start-qmd.sh" 'printf "%s\n" "$*" >> "$TEST_QMD_LOG"'

/bin/cat > "$FIXTURE/scripts/weknora-runtime/start-weknora.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$TEST_RUNTIME_LOG"
project="${WEKNORA_COMPOSE_PROJECT:-aria-weknora}"
run_dir="${WEKNORA_RUN_DIR:?}"
mkdir -p "$run_dir"
case "${TEST_MODE:-ready}" in
  fail)
    exit 23
    ;;
  ready)
    printf '%s\n' "$project" > "$run_dir/weknora-$project.started"
    printf '%s\n' "$project" > "$run_dir/weknora-$project.ready"
    ;;
  started-only)
    printf '%s\n' "$project" > "$run_dir/weknora-$project.started"
    ;;
  mismatch)
    printf '%s\n' "$project" > "$run_dir/weknora-$project.started"
    printf '%s\n' another-project > "$run_dir/weknora-$project.ready"
    ;;
  slow)
    printf '%s\n' "$project" > "$run_dir/weknora-$project.started"
    sleep 30
    printf '%s\n' "$project" > "$run_dir/weknora-$project.ready"
    ;;
  *)
    exit 24
    ;;
esac
EOF
chmod +x "$FIXTURE/scripts/weknora-runtime/start-weknora.sh"

export PATH="$BIN:$SYSTEM_PATH"
export HOME="$TMP/home"
/bin/mkdir -p "$HOME"

# No opt-in: the WeKnora runtime is not called and Aria receives no forced config.
prepare_case ready
run_launcher 'default startup'
[ ! -s "$TEST_RUNTIME_LOG" ] || fail 'default startup invoked the WeKnora runtime'
assert_maven_value enabled '<unset>'
pass 'default startup leaves WeKnora opt-in'

# A non-default project and run directory are consumed. A different project's
# ownership markers survive the selected project's startup unchanged.
prepare_case ready
seed_marker_pair "$OTHER_PROJECT"
run_launcher 'ready project markers' --with-weknora
assert_log_contains 'start'
assert_maven_value enabled true
assert_maven_value url 'http://127.0.0.1:18088/mcp/synthetic-endpoint'
assert_maven_value token "$SYNTHETIC_TOKEN"
assert_maven_value project "$PROJECT"
assert_marker_value "$RUN_DIR/weknora-$PROJECT.started" "$PROJECT"
assert_marker_value "$RUN_DIR/weknora-$PROJECT.ready" "$PROJECT"
assert_marker_value "$RUN_DIR/weknora-$OTHER_PROJECT.started" "$OTHER_PROJECT"
assert_marker_value "$RUN_DIR/weknora-$OTHER_PROJECT.ready" "$OTHER_PROJECT"
assert_file_contains "$CASE_OUT" 'WeKnora: ready'
pass 'ready project markers enable WeKnora and preserve non-selected markers'

# Immediate failure is degraded, not promoted into an Aria startup failure.
prepare_case fail
run_launcher 'immediate runtime failure' --with-weknora
assert_log_contains 'start'
assert_maven_value enabled false
assert_maven_value token ''
assert_file_contains "$CASE_ERR" 'Aria will start without WeKnora'
pass 'immediate runtime failure degrades and still launches Aria'

# App-only readiness is not MCP readiness.
prepare_case started-only
run_launcher 'started-only readiness' --with-weknora
assert_maven_value enabled false
[ -f "$RUN_DIR/weknora-$PROJECT.started" ] || fail 'started-only case lost its started marker'
[ ! -e "$RUN_DIR/weknora-$PROJECT.ready" ] || fail 'started-only case invented a ready marker'
pass 'started-only readiness leaves WeKnora disabled'

# Both marker contents must match the selected project.
prepare_case mismatch
run_launcher 'marker mismatch' --with-weknora
assert_maven_value enabled false
assert_marker_value "$RUN_DIR/weknora-$PROJECT.started" "$PROJECT"
assert_marker_value "$RUN_DIR/weknora-$PROJECT.ready" another-project
assert_file_contains "$CASE_ERR" 'markers do not match'
pass 'marker mismatch leaves WeKnora disabled without rewriting markers'

# Invalid selection is rejected before the runtime is invoked and cannot erase
# an existing valid project's ownership record.
prepare_case ready
seed_marker_pair "$PROJECT"
export WEKNORA_COMPOSE_PROJECT='../escape'
run_launcher 'invalid project' --with-weknora
[ ! -s "$TEST_RUNTIME_LOG" ] || fail 'invalid project invoked the WeKnora runtime'
assert_maven_value enabled false
assert_marker_value "$RUN_DIR/weknora-$PROJECT.started" "$PROJECT"
assert_marker_value "$RUN_DIR/weknora-$PROJECT.ready" "$PROJECT"
pass 'invalid project degrades before runtime invocation and preserves markers'

# A runtime that ignores its own long health loops must not hold Aria startup.
# The parent-side one-second deadline must kill the runtime tree and reach Maven.
prepare_case slow
export WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS=1
run_launcher 'slow optional startup' --with-weknora
assert_maven_value enabled false
assert_file_contains "$CASE_ERR" 'optional sidecar did not finish within 1 second'
[ -f "$RUN_DIR/weknora-$PROJECT.started" ] || fail 'slow startup lost its partial ownership marker'
[ ! -e "$RUN_DIR/weknora-$PROJECT.ready" ] || fail 'slow startup was incorrectly reported ready'
[ "$LAST_ELAPSED" -lt 6 ] || fail "slow optional startup took ${LAST_ELAPSED}s instead of staying below 6s"
pass 'slow optional startup times out, warns, and launches Aria disabled'

# qmd and WeKnora remain independent opt-ins.
prepare_case ready
run_launcher 'independent memory flags' --with-memory-hub --with-weknora
assert_file_contains "$TEST_QMD_LOG" 'start'
assert_maven_value enabled true
pass 'memory-hub and WeKnora flags remain independent'

# This host cannot execute PowerShell. These narrow source contracts ensure the
# checked-in Windows harness and the high-risk preservation/timeout branches are
# present; they are not a claim of Windows runtime acceptance.
POWERSHELL_START="$REPO_ROOT/scripts/start-backend.ps1"
POWERSHELL_STOP="$REPO_ROOT/scripts/stop.ps1"
POWERSHELL_ONE_CLICK="$REPO_ROOT/scripts/start.ps1"
POWERSHELL_STOP_TEST="$REPO_ROOT/scripts/tests/weknora-stop.ps1.test.ps1"
assert_file_contains "$POWERSHELL_START" '$env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS'
assert_file_contains "$POWERSHELL_START" '.WaitForExit('
assert_file_contains "$POWERSHELL_START" '.Kill($true)'
assert_file_contains "$POWERSHELL_ONE_CLICK" "if (\$WithWeKnora) { \$backendArgs += '-WithWeKnora' }"
assert_file_contains "$POWERSHELL_STOP" '$SkipContainers'
assert_file_contains "$POWERSHELL_STOP" '$weKnoraStopFailed = $true'
assert_file_contains "$POWERSHELL_STOP" "'weknora-*.started'"
assert_file_contains "$POWERSHELL_STOP" "'weknora-*.ready'"
[ -f "$POWERSHELL_STOP_TEST" ] || fail 'PowerShell stop/forwarding regression is missing'
assert_file_contains "$POWERSHELL_STOP_TEST" 'Invoke-StopCase -SkipContainers'
assert_file_contains "$POWERSHELL_STOP_TEST" 'Reset-Case "UPPER"'
assert_file_contains "$POWERSHELL_STOP_TEST" '$LiveProject = "aria-weknora-live"'
pass 'PowerShell timeout, forwarding, and stop regression contracts are checked in'

printf 'PASS: WeKnora startup contract (%s scenarios; PowerShell execution NOT VERIFIED on this host)\n' '9'
