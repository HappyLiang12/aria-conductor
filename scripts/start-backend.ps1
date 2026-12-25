#!/usr/bin/env pwsh
param(
    [string]$Profile = "h2",
    [switch]$SkipBuild,
    [switch]$SkipRuntime,
    [switch]$SkipSandbox,
    [switch]$WithMemoryHub,
    [switch]$WithWeKnora
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $ProjectRoot "agent-control-tower"

# Shared container-runtime helpers (Load-DotEnv, Resolve-ContainerRuntime)
. (Join-Path $PSScriptRoot "lib/container-runtime.ps1")
# Pure startup checks (Resolve-WorkspaceRoots, Get-BridgeDistProblem)
. (Join-Path $PSScriptRoot "lib/startup-checks.ps1")
Load-DotEnv $ProjectRoot

# Local dev convenience: orca-runtime fails closed without ORCA_BRIDGE_TOKEN unless
# ORCA_ALLOW_INSECURE_LOCAL=true. Never override an explicit operator setting or a token.
if ([string]::IsNullOrWhiteSpace($env:ORCA_BRIDGE_TOKEN) -and
    [string]::IsNullOrWhiteSpace($env:ORCA_ALLOW_INSECURE_LOCAL)) {
    $env:ORCA_ALLOW_INSECURE_LOCAL = "true"
    Write-Host "  ORCA_BRIDGE_TOKEN not set; enabling ORCA_ALLOW_INSECURE_LOCAL=true for local dev" -ForegroundColor DarkGray
}

# Aria 3.2: the execution plane is the split orca-runtime service (opencode + qoder + Playwright).
if (-not $env:ARIA_ORCA_ENDPOINT) {
    $env:ARIA_ORCA_ENDPOINT = "http://127.0.0.1:19478"
}
# -SkipSandbox is the backwards-compatible alias for skipping runtime startup.
if ($SkipSandbox) { $SkipRuntime = $true }

# ── Run-owned absolute paths (F30: outside the checkout, never cwd-relative) ──
# A run's worktree, generated configuration and retained results are owned by the
# backend's run roots. The run roots default to a user-scoped location OUTSIDE this checkout
# (LOCALAPPDATA\AriaConductor\workspaces on Windows; $HOME/.aria-conductor/workspaces
# otherwise), so a bare `git` in a run's scratch directory cannot resolve to the
# operator repository and the result clones never land inside it. Paths are absolute
# and do not depend on the working directory the Spring Boot process happens to run in
# (mvn spring-boot:run -pl act-app runs in act-app/). An operator-provided value
# (ARIA_WORKSPACES_RUNTIME_ROOT / ARIA_WORKSPACES_RESULT_ROOT, including one loaded
# from .env) always wins.
$runtimeRootFromOperator = [bool]$env:ARIA_WORKSPACES_RUNTIME_ROOT
$resultRootFromOperator = [bool]$env:ARIA_WORKSPACES_RESULT_ROOT
$workspaceRoots = Resolve-WorkspaceRoots
if (-not $env:ARIA_WORKSPACES_RUNTIME_ROOT) {
    $env:ARIA_WORKSPACES_RUNTIME_ROOT = $workspaceRoots.RuntimeRoot
}
if (-not $env:ARIA_WORKSPACES_RESULT_ROOT) {
    $env:ARIA_WORKSPACES_RESULT_ROOT = $workspaceRoots.ResultRoot
}

# Prerequisites check
function Test-Command($cmd, $hint) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Error "$cmd is not installed. $hint"
        exit 1
    }
}

Test-Command "java" "Install JDK 21: https://adoptium.net/"
Test-Command "mvn" "Install Maven 3.9+: https://maven.apache.org/"

# ── Preflight: report toolchain status (non-fatal warnings only) ──
Write-Host "Preflight:" -ForegroundColor Cyan

$javaVersion = (java -version 2>&1 | Select-Object -First 1)
Write-Host "  Java  : $javaVersion"
if ($javaVersion -notmatch '"21') {
    Write-Warning "JDK 21 is recommended (found: $javaVersion)."
}

$mvnVersion = (mvn -version 2>&1 | Select-Object -First 1)
Write-Host "  Maven : $mvnVersion"

# F30: print where the run roots resolved, so the operator can see the clones land
# outside the checkout (an operator-provided value is marked as such).
$runtimeRootOrigin = if ($runtimeRootFromOperator) { "operator" } else { "default" }
$resultRootOrigin = if ($resultRootFromOperator) { "operator" } else { "default" }
Write-Host "  Workspace runtime root: $($env:ARIA_WORKSPACES_RUNTIME_ROOT) [$runtimeRootOrigin]"
Write-Host "  Workspace result root : $($env:ARIA_WORKSPACES_RESULT_ROOT) [$resultRootOrigin]"

# Container runtime status (optional: only needed to start orca-runtime)
foreach ($rt in @("docker", "podman")) {
    if (Get-Command $rt -ErrorAction SilentlyContinue) {
        & $rt info *> $null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "  $rt : running"
        } else {
            Write-Warning "$rt is installed but not running. Needed to start orca-runtime."
        }
    } else {
        Write-Host "  $rt : not installed" -ForegroundColor DarkGray
    }
}

$runtimeInfo = $null
$runtimeError = $null
try {
    $runtimeInfo = Resolve-ContainerRuntime
} catch {
    $runtimeError = $_.Exception.Message
}
if ($runtimeError) {
    Write-Warning "Container runtime: $runtimeError"
} elseif ($runtimeInfo.Runtime) {
    $reason = if ($runtimeInfo.Mode -eq "explicit") { "explicit: CONTAINER_RUNTIME" } else { "auto-detected" }
    Write-Host "  Container runtime: $($runtimeInfo.Runtime) ($reason)"
} else {
    Write-Warning "No container runtime available. Aria will run in degraded mode until orca-runtime is reachable."
}

if (-not $env:DEEPSEEK_API_KEY) {
    Write-Warning "DEEPSEEK_API_KEY is not set; real LLM calls will fail."
} else {
    Write-Host "  DeepSeek API key: set"
}

if (-not $env:GITHUB_TOKEN) {
    Write-Warning "GITHUB_TOKEN is not set. The backend resolves the git credential per operation, so a credential stored with POST /api/v1/packs/pack-git-0001/credentials is used by the next branch operation without a restart. Store it once (or export GITHUB_TOKEN before starting) if BA/Dev steps need private repository access."
}

# Windows: agent cores run inside orca-runtime; no Python runtime is needed.

# ── Orca runtime execution plane (Aria 3.2) ──
# The backend talks to orca-runtime over HTTP (opencode + qoder + Playwright run there).
# If it is unreachable and a container runtime is available, start it via compose and
# wait for /health. Without a container runtime, warn and continue in degraded mode.
if (-not $SkipRuntime) {
    Write-Host "Checking orca-runtime at $($env:ARIA_ORCA_ENDPOINT)..." -ForegroundColor Cyan
    $orcaHealthy = $false
    try {
        $probe = Invoke-WebRequest -Uri "$($env:ARIA_ORCA_ENDPOINT)/health" -UseBasicParsing -TimeoutSec 3
        if ($probe.StatusCode -ge 200 -and $probe.StatusCode -lt 300) { $orcaHealthy = $true }
    } catch { }
    if ($orcaHealthy) {
        Write-Host "  orca-runtime: already healthy" -ForegroundColor DarkGray
    } else {
        $rt = $null
        if (-not $runtimeError -and $runtimeInfo) { $rt = $runtimeInfo.Runtime }
        if ($rt) {
            Write-Host "  Starting orca-runtime ($rt compose up -d orca-runtime)..." -ForegroundColor Yellow
            Push-Location $ProjectRoot
            try {
                & $rt compose up -d orca-runtime | Out-Null
            } finally {
                Pop-Location
            }
            if ($LASTEXITCODE -ne 0) {
                Write-Warning "Failed to start orca-runtime ($rt compose exit $LASTEXITCODE); Aria will run in degraded mode."
            } else {
                $deadline = (Get-Date).AddSeconds(45)
                while (-not $orcaHealthy -and (Get-Date) -lt $deadline) {
                    Start-Sleep -Seconds 1
                    try {
                        $probe = Invoke-WebRequest -Uri "$($env:ARIA_ORCA_ENDPOINT)/health" -UseBasicParsing -TimeoutSec 3
                        if ($probe.StatusCode -ge 200 -and $probe.StatusCode -lt 300) { $orcaHealthy = $true }
                    } catch { }
                }
                if ($orcaHealthy) {
                    Write-Host "  orca-runtime: healthy" -ForegroundColor DarkGray
                } else {
                    Write-Warning "orca-runtime did not become healthy within 45s; Aria will run in degraded mode."
                }
            }
        } else {
            Write-Warning "orca-runtime is unreachable and no container runtime (docker/podman) is available."
            Write-Host "           Aria will start in degraded mode until orca-runtime is reachable at $($env:ARIA_ORCA_ENDPOINT)." -ForegroundColor Yellow
        }
    }
}

# ── LLM credentials (injected into orca-runtime sessions) ──
# Alias the platform key only on a DeepSeek base URL: the AR locator spends
# DEEPSEEK_API_KEY and must never send another provider's bearer to api.deepseek.com.
if (-not $env:DEEPSEEK_API_KEY -and $env:LLM_API_KEY -and $env:LLM_BASE_URL -like '*api.deepseek.com*') {
    $env:DEEPSEEK_API_KEY = $env:LLM_API_KEY
}

if ($WithMemoryHub) {
    $memoryHubVault = if ($env:ARIA_MEMORY_QMD_VAULT_DIR) {
        $env:ARIA_MEMORY_QMD_VAULT_DIR
    } else {
        Join-Path $HOME "aria-memory-vault"
    }
    $memoryHubProject = if ($env:ARIA_MEMORY_QMD_PROJECT) { $env:ARIA_MEMORY_QMD_PROJECT } else { "aria-conductor" }
    $env:ARIA_MEMORY_VAULT_DIR = $memoryHubVault
    Write-Host "Starting qmd memory hub..." -ForegroundColor Cyan
    & (Join-Path $ProjectRoot "scripts/qmd-runtime/start-qmd.ps1") start
    if ($LASTEXITCODE -ne 0) { Write-Error "qmd memory hub failed to start"; exit 1 }
    $env:ARIA_MEMORY_QMD_ENABLED = "true"
    $env:ARIA_MEMORY_QMD_URL = "http://127.0.0.1:8181"
    $env:ARIA_MEMORY_QMD_PROJECT = $memoryHubProject
    $env:ARIA_MEMORY_QMD_VAULT_DIR = $memoryHubVault
    $env:ARIA_KNOWLEDGE_QMD_ENABLED = "true"
    $env:ARIA_KNOWLEDGE_QMD_URL = "http://127.0.0.1:8181"
    $env:ARIA_KNOWLEDGE_QMD_PROJECT = $memoryHubProject
    $env:ARIA_KNOWLEDGE_QMD_VAULT_DIR = $memoryHubVault
    New-Item -ItemType Directory -Path (Join-Path $ProjectRoot ".run") -Force | Out-Null
    Set-Content -Path (Join-Path $ProjectRoot ".run/memory-hub.started") -Value "aria-qmd"
    Write-Host "  qmd memory hub: enabled (project $memoryHubProject)" -ForegroundColor DarkGray
}

# WeKnora is an independent opt-in sidecar. Its runtime owns marker creation and
# MCP readiness; this parent only consumes the project-scoped markers and derives
# the same loopback URL for Spring. Every failure path leaves Aria available.
if ($WithWeKnora) {
    $weknoraProject = if ($env:WEKNORA_COMPOSE_PROJECT) { $env:WEKNORA_COMPOSE_PROJECT } else { "aria-weknora" }
    $weknoraRunDir = if ($env:WEKNORA_RUN_DIR) { $env:WEKNORA_RUN_DIR } else { Join-Path $ProjectRoot ".run" }
    $weknoraRuntime = Join-Path $PSScriptRoot "weknora-runtime/start-weknora.ps1"
    $weknoraOptionalTimeout = 120
    $weknoraOptionalTimeoutValid = $true
    if ($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS) {
        $parsedTimeout = 0
        if ($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS -cnotmatch '^[1-9][0-9]*$' -or
            -not [int]::TryParse($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS, [ref]$parsedTimeout)) {
            $weknoraOptionalTimeoutValid = $false
        } else {
            $weknoraOptionalTimeout = $parsedTimeout
        }
    }
    $env:ARIA_KNOWLEDGE_WEKNORA_ENABLED = "false"
    $env:ARIA_KNOWLEDGE_WEKNORA_URL = ""
    $env:ARIA_KNOWLEDGE_WEKNORA_TOKEN = ""
    $env:WEKNORA_MCP_URL = ""

    function Write-WeKnoraDegrade([string]$Message) {
        Write-Warning "$Message Aria will start without WeKnora; qmd/database fallback remains."
    }

    if ($weknoraProject -cnotmatch '^[a-z0-9][a-z0-9_-]*$') {
        Write-WeKnoraDegrade "WEKNORA_COMPOSE_PROJECT is invalid."
    } elseif (-not $weknoraOptionalTimeoutValid) {
        Write-WeKnoraDegrade "WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS must be a positive integer."
    } elseif (-not (Test-Path -LiteralPath $weknoraRuntime -PathType Leaf)) {
        Write-WeKnoraDegrade "The WeKnora runtime script is missing."
    } else {
        $env:WEKNORA_COMPOSE_PROJECT = $weknoraProject
        Write-Host "  WeKnora optional start timeout: $weknoraOptionalTimeout seconds" -ForegroundColor DarkGray
        Write-Host "Starting optional WeKnora sidecar (project $weknoraProject)..." -ForegroundColor Cyan
        $weknoraProcess = $null
        try {
            # Run the runtime as a child so its internal health/MCP retry loops can
            # be terminated at the parent-owned deadline instead of blocking Aria.
            $weknoraProcess = Start-Process -FilePath "pwsh" `
                -ArgumentList @('-NoProfile', '-File', $weknoraRuntime, 'start') `
                -NoNewWindow -PassThru
            $weknoraStopwatch = [System.Diagnostics.Stopwatch]::StartNew()
            while (-not $weknoraProcess.HasExited -and
                $weknoraStopwatch.Elapsed.TotalSeconds -lt $weknoraOptionalTimeout) {
                $null = $weknoraProcess.WaitForExit(250)
            }
            if (-not $weknoraProcess.HasExited) {
                try { $weknoraProcess.Kill($true) } catch { }
                $null = $weknoraProcess.WaitForExit(5000)
                Write-WeKnoraDegrade "the optional sidecar did not finish within $weknoraOptionalTimeout seconds; its runtime was stopped."
            } else {
                $weknoraProcess.Refresh()
                if ($weknoraProcess.ExitCode -ne 0) { throw "WeKnora runtime exited with code $($weknoraProcess.ExitCode)." }

                $weknoraStartedMarker = Join-Path $weknoraRunDir "weknora-$weknoraProject.started"
                $weknoraReadyMarker = Join-Path $weknoraRunDir "weknora-$weknoraProject.ready"
                if (-not (Test-Path -LiteralPath $weknoraStartedMarker -PathType Leaf) -or
                    -not (Test-Path -LiteralPath $weknoraReadyMarker -PathType Leaf)) {
                    throw "The project-specific started and ready markers were not both created."
                }
                $startedProject = (Get-Content -LiteralPath $weknoraStartedMarker -Raw).Trim()
                $readyProject = (Get-Content -LiteralPath $weknoraReadyMarker -Raw).Trim()
                if ($startedProject -cne $weknoraProject -or $readyProject -cne $weknoraProject) {
                    throw "The project-specific markers do not match WEKNORA_COMPOSE_PROJECT."
                }
                if ([string]::IsNullOrEmpty($env:WEKNORA_MCP_ENDPOINT_ID) -or
                    [string]::IsNullOrEmpty($env:WEKNORA_MCP_TOKEN)) {
                    throw "The MCP endpoint id or token is empty."
                }

                $weknoraPort = if ($env:WEKNORA_PORT) { $env:WEKNORA_PORT } else { "18088" }
                $weknoraUrl = "http://127.0.0.1:$weknoraPort/mcp/$($env:WEKNORA_MCP_ENDPOINT_ID)"
                $env:ARIA_KNOWLEDGE_WEKNORA_ENABLED = "true"
                $env:ARIA_KNOWLEDGE_WEKNORA_URL = $weknoraUrl
                $env:ARIA_KNOWLEDGE_WEKNORA_TOKEN = $env:WEKNORA_MCP_TOKEN
                $env:WEKNORA_MCP_URL = $weknoraUrl
                Write-Host "  WeKnora: ready ($weknoraUrl)" -ForegroundColor DarkGray
            }
        } catch {
            Write-WeKnoraDegrade "The optional sidecar failed to start or its MCP readiness probe failed."
        } finally {
            if ($null -ne $weknoraProcess) { $weknoraProcess.Dispose() }
        }
    }
}

Write-Host "Starting Aria Conductor backend..." -ForegroundColor Cyan
Write-Host "  Profile: $Profile"
Write-Host "  Orca runtime: $($env:ARIA_ORCA_ENDPOINT)"
Write-Host "  Port: 8080"

Set-Location $BackendDir

if (-not $SkipBuild) {
    Write-Host "Installing backend modules (mvn install -DskipTests -q)..." -ForegroundColor Yellow
    mvn install -DskipTests -q
    if ($LASTEXITCODE -ne 0) { Write-Error "mvn install failed"; exit 1 }
}

Write-Host "Launching Spring Boot..." -ForegroundColor Green
# R-F6 mitigation: JDK 21 HttpClient HTTP/1.1 idle-connection keep-alive tuning.
# The default keepalive.timeout (1200s = 20min) is below the 15-31min opencode task window,
# so idle connections get dropped mid-task; raising it (plus a larger connection pool) reduces
# those drops. NOTE: this cannot fix opencode serve's own timeout on the orca-runtime side.
# java.net.preferIPv4Stack: "localhost" resolves to the IPv6 loopback ([::1]) on this host and
# the JDK client dials the first resolved address, so loopback calls to orca-runtime can
# intermittently fail at connect time. Pinning IPv4 makes the loopback resolution
# deterministic and kills that flake for every dialed URL.
mvn spring-boot:run -pl act-app "-Dspring-boot.run.profiles=$Profile" "-Dspring-boot.run.jvmArguments=--enable-preview -Djdk.httpclient.keepalive.timeout=3600 -Djdk.httpclient.connectionPoolSize=8 -Djava.net.preferIPv4Stack=true"
