#!/usr/bin/env pwsh
<#
.SYNOPSIS
One-click local-dev startup for Aria Conductor.

Defaults to the Aria 3.2 split execution plane on podman in the local-dev topology
(backend and frontend on the host, orca-runtime in a container). The containerized
full-stack compose stack is available separately via `docker compose up -d --build`
(or `podman compose up -d --build`).

.PARAMETER DryRun
Run the environment checks, print the mode block, then exit. No services are started,
no containers and no ports are touched, and no `.run/` state is written. The one
exception is that the environment check may start a stopped podman machine - that is
the repair this script exists to make, and without it the container engine cannot be read.
#>
param(
    [switch]$DryRun,
    [switch]$NonInteractive,
    [switch]$WithMemoryHub,
    [switch]$WithWeKnora,
    [switch]$RebuildOrca,
    # Test seam: defaults to the repository root.
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "lib/container-runtime.ps1")
. (Join-Path $PSScriptRoot "lib/env-setup.ps1")
. (Join-Path $PSScriptRoot "lib/preflight.ps1")

$RunDir = Join-Path $ProjectRoot ".run"

$provider = 'orca-runtime (opencode/qoder)'
$topology = 'local-dev (backend + frontend on host, orca-runtime in container)'
$phaseTotal = 8

function Write-Phase([int]$Number, [int]$Total, [string]$Text) {
    Write-Host ("[{0}/{1}] {2}" -f $Number, $Total, $Text) -ForegroundColor Cyan
}

function Get-EnvValue([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrWhiteSpace($value)) { return $Default }
    return $value
}

function Get-OrcaRuntimeSourceHash([string]$Root) {
    $relativePaths = @(
        'orca-runtime/Dockerfile',
        'orca-runtime/server.mjs',
        'orca-runtime/native-detection.mjs',
        'orca-runtime/qoder-models.mjs',
        'orca-runtime/aria-upload',
        'orca-runtime/aria-cli-wrap'
    )
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = New-Object System.IO.MemoryStream
        try {
            foreach ($rel in $relativePaths) {
                $full = Join-Path $Root $rel
                if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
                $bytes = [System.IO.File]::ReadAllBytes($full)
                $header = [System.Text.Encoding]::UTF8.GetBytes("$rel`n$($bytes.Length)`n")
                $stream.Write($header, 0, $header.Length)
                $stream.Write($bytes, 0, $bytes.Length)
            }
            $hashBytes = $sha.ComputeHash($stream.ToArray())
            return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Write-ModeSummary([string]$Topology, [string]$Provider, [string]$RuntimeLine,
                          [string]$OrcaRuntimeUrl, [hashtable]$Checks, [switch]$WithWeKnora) {
    Write-Host ""
    Write-Host "=========================================================" -ForegroundColor Green
    Write-Host "  Aria Conductor - READY" -ForegroundColor Green
    Write-Host "=========================================================" -ForegroundColor Green
    Write-Host "  Topology : $Topology"
    Write-Host "  Execution: $Provider"
    Write-Host "  Runtime  : $RuntimeLine"
    if ($OrcaRuntimeUrl) { Write-Host "  Orca Runtime: $OrcaRuntimeUrl" }
    if ($WithWeKnora) { Write-Host "  WeKnora  : optional (degradation allowed)" -ForegroundColor Yellow }
    Write-Host "  Database : h2 (file)"
    Write-Host "---------------------------------------------------------"
    foreach ($k in $Checks.Keys) {
        Write-Host ("  {0,-11}: {1,-40} [{2}]" -f $k, $Checks[$k].Url, $Checks[$k].Result)
    }
    Write-Host "  Swagger  : http://localhost:8080/swagger-ui.html"
    Write-Host "---------------------------------------------------------"
    Write-Host "  Logs : .run\backend.log   .run\frontend.log"
    Write-Host "  Stop : pwsh -File scripts\stop.ps1"
    Write-Host "=========================================================" -ForegroundColor Green
}

# ── Phase 1: environment check ───────────────────────────────────────────────
Write-Host "Aria Conductor - one-click start" -ForegroundColor Cyan
Write-Phase 1 $phaseTotal "Checking environment"

Load-DotEnv $ProjectRoot

# Local dev convenience: orca-runtime fails closed without ORCA_BRIDGE_TOKEN unless
# ORCA_ALLOW_INSECURE_LOCAL=true. Never override an explicit operator setting or a token.
if ([string]::IsNullOrWhiteSpace($env:ORCA_BRIDGE_TOKEN) -and
    [string]::IsNullOrWhiteSpace($env:ORCA_ALLOW_INSECURE_LOCAL)) {
    $env:ORCA_ALLOW_INSECURE_LOCAL = "true"
    Write-Host "      ORCA_BRIDGE_TOKEN not set; enabling ORCA_ALLOW_INSECURE_LOCAL=true for local dev" -ForegroundColor DarkGray
}

# This flow targets podman by default; Docker Desktop is commonly installed alongside
# podman, where auto-detection would prefer docker. Pin podman when its CLI is present and
# only fall back to docker with a loud warning. Whatever is chosen here is what Phase 2
# records in .env, so the next run agrees with this one.
if (-not $env:CONTAINER_RUNTIME) {
    if (Get-Command podman -ErrorAction SilentlyContinue) {
        $env:CONTAINER_RUNTIME = 'podman'
    } else {
        Write-Host "      podman is not installed - falling back to docker" -ForegroundColor Yellow
        $env:CONTAINER_RUNTIME = 'docker'
    }
}

# Repair the machine *before* anything probes `podman info`: a stopped machine makes that
# probe fail, and a failed probe is what used to send this flow to docker, which then got
# written into .env and stuck. The CLI being present is what makes podman the right choice
# here - the machine is merely asleep. This is the only call site; it covers the
# auto-detected and the .env-pinned podman paths, and no-ops when podman is absent.
if ($env:CONTAINER_RUNTIME -eq 'podman') {
    if (Start-PodmanMachineIfNeeded) { Write-Host "      podman machine started" -ForegroundColor DarkGray }
}

$runtimeInfo = Resolve-ContainerRuntime
$runtime = $runtimeInfo.Runtime
if (-not $runtime) { throw "No container runtime available. Install podman (or docker) and retry." }
foreach ($tool in @('java', 'node', 'pnpm')) {
    if (-not (Test-ToolchainCommand $tool)) { throw "$tool not found on PATH. Install it and retry." }
}
$mavenShimDir = Initialize-MavenShim -ProjectRoot (Join-Path $ProjectRoot 'agent-control-tower') -RunDir $RunDir
if ($mavenShimDir) {
    $env:PATH = "$mavenShimDir$([IO.Path]::PathSeparator)$env:PATH"
    Write-Host "      mvn absent - using the repo wrapper (shim in .run/bin)" -ForegroundColor Yellow
}
if (-not (Test-ToolchainCommand 'mvn')) {
    throw "Maven not found and the wrapper bootstrap is unavailable. Install Maven 3.9+, or open a NEW terminal (a PATH change does not affect shells that are already open)."
}
if (Get-Command docker -ErrorAction SilentlyContinue) {
    & docker info *> $null
    if ($LASTEXITCODE -eq 0 -and $runtime -eq 'podman') {
        Write-Host "      NOTE: Docker Desktop is also running. 'docker compose' targets Docker, not podman." -ForegroundColor Yellow
    }
}

# ── Phase 2: env guidance ────────────────────────────────────────────────────
Write-Phase 2 $phaseTotal "Checking .env"
# Only the podman path can read a podman socket: Get-SandboxSocketPath shells out to
# `podman info`, so asking it on the docker fallback would pin a podman socket in .env next
# to CONTAINER_RUNTIME=docker. Docker's own socket lives at a fixed path.
if ($runtime -eq 'podman') {
    $socket = Get-SandboxSocketPath
    if (-not $socket) { throw "Could not read the podman socket path (podman info). Is the machine running?" }
} else {
    $socket = '/var/run/docker.sock'
}
$envPath = Join-Path $ProjectRoot '.env'
if ($DryRun) {
    # -DryRun promises "Nothing is mutated", so it must not call Ensure-EnvFile: on a fresh
    # checkout that would create .env. Get-EnvPlan is the same decision, read-only.
    $plan = Get-EnvPlan -ProjectRoot $ProjectRoot -SandboxSocket $socket `
        -ContainerRuntime $runtime -ApiKey $env:LLM_API_KEY
    if (-not $plan.Exists) {
        Write-Host "      would create .env" -ForegroundColor DarkGray
    } elseif ($plan.Missing.Count -gt 0) {
        Write-Host "      would add to .env: $($plan.Missing -join ', ')" -ForegroundColor DarkGray
    }
} else {
    $envResult = Ensure-EnvFile -ProjectRoot $ProjectRoot -SandboxSocket $socket `
        -ContainerRuntime $runtime -NonInteractive:$NonInteractive -ApiKey $env:LLM_API_KEY
    if ($envResult.Created) {
        Write-Host "      created .env" -ForegroundColor DarkGray
    } elseif ($envResult.AddedKeys.Count -gt 0) {
        Write-Host "      added to .env: $($envResult.AddedKeys -join ', ')" -ForegroundColor DarkGray
    }
}
# A run with no .env at all (only reachable under -DryRun) has nothing to validate; -DryRun
# has to succeed on a fresh checkout instead of failing a check it could never pass.
if (Test-Path $envPath) {
    $llmKey = $null
    foreach ($line in (Get-Content $envPath)) {
        if ($line.Trim() -match '^LLM_API_KEY=(.*)$') { $llmKey = $Matches[1].Trim().Trim('"').Trim("'") }
    }
    if (-not (Test-LlmKeyValid $llmKey)) {
        throw "LLM_API_KEY is missing or still a placeholder in .env. Set a real key and retry."
    }
}

# Ports feed both the summary and the port pre-check.
$backendPort = [int](Get-EnvValue 'BACKEND_PORT' '8080')
$frontendPort = [int](Get-EnvValue 'VITE_PORT' '5173')
$orcaPort = [int](Get-EnvValue 'ORCA_RUNTIME_PORT' '19478')
$orcaUrl = Get-EnvValue 'ARIA_ORCA_ENDPOINT' "http://127.0.0.1:$orcaPort"

# ── Dry run: stop before anything is mutated ─────────────────────────────────
if ($DryRun) {
    Write-ModeSummary -Topology $topology -Provider $provider `
        -RuntimeLine "$runtime ($($runtimeInfo.Mode))" `
        -OrcaRuntimeUrl $orcaUrl -Checks @{} -WithWeKnora:$WithWeKnora
    Write-Host ""
    Write-Host "-DryRun: environment OK, nothing started." -ForegroundColor Yellow
    exit 0
}

# ── Phase 3: resource preparation ────────────────────────────────────────────
Write-Phase 3 $phaseTotal "Preparing orca-runtime"
# orca-runtime is the Aria 3.2 execution plane (opencode + qoder + Playwright). It is
# multi-arch (linux/amd64 + linux/arm64) and isolated from the control plane.
$currentHash = Get-OrcaRuntimeSourceHash -Root $ProjectRoot
Push-Location $ProjectRoot
try {
    $isWindowsHost = $IsWindows -or $env:OS -eq 'Windows_NT'
    # On Windows, `podman compose` may shell out to Docker Desktop's docker-compose.exe,
    # which cannot talk to the podman machine's npipe socket. Pin the podman-compose
    # provider when it is available so podman stays a podman stack.
    if ($isWindowsHost -and $runtime -eq 'podman' -and
        [string]::IsNullOrWhiteSpace($env:PODMAN_COMPOSE_PROVIDER)) {
        $podmanCompose = Get-Command podman-compose -ErrorAction SilentlyContinue
        if ($podmanCompose) { $env:PODMAN_COMPOSE_PROVIDER = $podmanCompose.Source }
    }
    $hashFile = Join-Path $RunDir "orca-runtime.hash"
    $hashChanged = (Test-Path -LiteralPath $hashFile -PathType Leaf) -and ((Get-Content -LiteralPath $hashFile -Raw).Trim() -ne $currentHash)
    $shouldBuild = $RebuildOrca.IsPresent -or $hashChanged
    if ($shouldBuild) {
        Write-Host "      orca-runtime sources changed or -RebuildOrca set; rebuilding image..." -ForegroundColor Yellow
    }
    $composeUpArgs = @('compose', 'up', '-d')
    if ($shouldBuild) { $composeUpArgs += '--build' }
    $composeUpArgs += 'orca-runtime'
    & $runtime @composeUpArgs | Out-Null
    $composeExit = $LASTEXITCODE
    if ($composeExit -ne 0 -and $runtime -eq 'podman' -and $isWindowsHost -and (Test-RuntimeCli 'docker')) {
        Write-Host "      podman compose failed on Windows; falling back to running Docker Desktop. Set CONTAINER_RUNTIME=docker in .env to pin Docker." -ForegroundColor Yellow
        $runtime = 'docker'
        $runtimeInfo = @{ Runtime = 'docker'; Mode = 'fallback' }
        & docker @composeUpArgs | Out-Null
        $composeExit = $LASTEXITCODE
    }
    if ($composeExit -ne 0) {
        throw "Failed to start orca-runtime ($runtime compose up -d orca-runtime, exit $composeExit)"
    }
    New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
    Set-Content -LiteralPath $hashFile -Value $currentHash
} finally {
    Pop-Location
}

# ── Phase 4: port pre-check ──────────────────────────────────────────────────
Write-Phase 4 $phaseTotal "Checking ports"
# Only the ports this script starts on the host. The orca-runtime port is deliberately
# excluded: the orca-runtime container publishes 127.0.0.1:${ORCA_RUNTIME_PORT:-19478}
# and the compose start above owns it.
foreach ($port in @($backendPort, $frontendPort)) {
    $holder = Get-PortHolder -Port $port
    if ($holder) {
        Write-Host "      port $port is held by $($holder.Name) (PID $($holder.Pid))" -ForegroundColor Yellow
        if ($NonInteractive) { throw "Port $port is in use. Stop PID $($holder.Pid) ($($holder.Name)) and retry." }
        $answer = [string](Read-Host "      Stop PID $($holder.Pid) ($($holder.Name))? [y/N]")
        # The [string] cast matters: with stdin not connected Read-Host returns AutomationNull
        # and `AutomationNull -notmatch '^(?i)y'` is not $true at all, so the guard used to
        # fall through to taskkill with no consent at all. No answer means no.
        if ([string]::IsNullOrWhiteSpace($answer) -or $answer -notmatch '^(?i)y') {
            throw "Aborted: port $port is still in use."
        }
        if ($IsWindows -or $env:OS -eq 'Windows_NT') {
            & taskkill /PID $holder.Pid /T /F | Out-Null
        } else {
            Stop-Process -Id $holder.Pid -Force -ErrorAction SilentlyContinue
        }
    }
}

# ── Phase 5: start ───────────────────────────────────────────────────────────
Write-Phase 5 $phaseTotal "Starting services"
New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
$env:VITE_BACKEND_PORT = "$backendPort"
$env:ARIA_ORCA_ENDPOINT = $orcaUrl

$backendArgs = @(
    '-NoProfile', '-File', (Join-Path $PSScriptRoot 'start-backend.ps1')
)
if ($WithMemoryHub) { $backendArgs += '-WithMemoryHub' }
if ($WithWeKnora) { $backendArgs += '-WithWeKnora' }
$startProcessWindowArgs = if ($IsWindows -or $env:OS -eq 'Windows_NT') {
    @{ WindowStyle = 'Hidden' }
} else {
    @{ NoNewWindow = $true }
}
$backend = Start-Process pwsh -ArgumentList $backendArgs @startProcessWindowArgs -PassThru `
    -RedirectStandardOutput (Join-Path $RunDir 'backend.log') `
    -RedirectStandardError (Join-Path $RunDir 'backend.err.log')
Set-Content -Path (Join-Path $RunDir 'backend.pid') -Value $backend.Id

$frontend = Start-Process pwsh -ArgumentList @(
        '-NoProfile', '-File', (Join-Path $PSScriptRoot 'start-frontend.ps1')
    ) @startProcessWindowArgs -PassThru `
    -RedirectStandardOutput (Join-Path $RunDir 'frontend.log') `
    -RedirectStandardError (Join-Path $RunDir 'frontend.err.log')
Set-Content -Path (Join-Path $RunDir 'frontend.pid') -Value $frontend.Id

# ── Phase 6: health verification ─────────────────────────────────────────────
Write-Phase 6 $phaseTotal "Waiting for health"
$checks = [ordered]@{}
# Keep the original 900s cold-build budget and add only the parent-bounded optional
# sidecar wait. A slow or degraded WeKnora runtime therefore cannot consume the Aria
# health budget, and WeKnora readiness is deliberately not part of $allOk below.
$backendHealthTimeoutSeconds = 900
if ($WithWeKnora) {
    $weKnoraOptionalTimeoutSeconds = 120
    if ($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS) {
        $parsedTimeout = 0
        if ($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS -cmatch '^[1-9][0-9]*$' -and
            [int]::TryParse($env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS, [ref]$parsedTimeout) -and
            $parsedTimeout -gt 0) {
            $weKnoraOptionalTimeoutSeconds = $parsedTimeout
        }
    }
    $backendHealthTimeoutSeconds = [int][Math]::Min([int]::MaxValue, 900L + [long]$weKnoraOptionalTimeoutSeconds)
}
$backendOk = Wait-HttpHealthy -Url "http://localhost:$backendPort/actuator/health" `
    -TimeoutSeconds $backendHealthTimeoutSeconds -ExpectBodyMatch '"status"\s*:\s*"UP"'
$dashboardOk = Wait-HttpHealthy -Url "http://localhost:$frontendPort" -TimeoutSeconds 120
$orcaOk = Wait-HttpHealthy -Url "$orcaUrl/health" -TimeoutSeconds 120
$checks['Dashboard'] = @{ Url = "http://localhost:$frontendPort"; Result = $(if ($dashboardOk) { 'OK' } else { 'FAIL' }) }
$checks['Backend'] = @{ Url = "http://localhost:$backendPort"; Result = $(if ($backendOk) { 'OK' } else { 'FAIL' }) }
$checks['Orca Runtime'] = @{ Url = $orcaUrl; Result = $(if ($orcaOk) { 'OK' } else { 'FAIL' }) }
$allOk = $backendOk -and $dashboardOk -and $orcaOk

# ── Phase 7: mode confirmation ───────────────────────────────────────────────
Write-Phase 7 $phaseTotal "Reporting"
Write-ModeSummary -Topology $topology -Provider $provider `
    -RuntimeLine "$runtime ($($runtimeInfo.Mode))" `
    -OrcaRuntimeUrl $orcaUrl -Checks $checks -WithWeKnora:$WithWeKnora
if ($allOk) {
    Start-Process "http://localhost:$frontendPort" | Out-Null
}

# ── Phase 8: exit ────────────────────────────────────────────────────────────
Write-Phase 8 $phaseTotal "Done"
if (-not $allOk) {
    Write-Host "One or more services did not become healthy. Tail of the backend log:" -ForegroundColor Red
    Get-Content (Join-Path $RunDir 'backend.log') -Tail 25 -ErrorAction SilentlyContinue
    Write-Host "Retry after fixing, or stop everything with: pwsh -File scripts\stop.ps1" -ForegroundColor Yellow
    exit 1
}
Write-Host "All services healthy." -ForegroundColor Green
exit 0
