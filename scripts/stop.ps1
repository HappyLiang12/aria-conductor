#!/usr/bin/env pwsh
<#
.SYNOPSIS
Stops the services started by scripts/start.ps1.

.PARAMETER All
Also stops the podman machine when the resolved runtime is podman.
#>
param(
    [switch]$All,
    # Test seams.
    [string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot),
    [switch]$SkipContainers
)

$ErrorActionPreference = "Continue"
$RunDir = Join-Path $ProjectRoot ".run"

# Shared container-runtime helpers (Load-DotEnv, Resolve-ContainerRuntime)
. (Join-Path $PSScriptRoot "lib/container-runtime.ps1")

Write-Host "Stopping Aria Conductor services..." -ForegroundColor Cyan

# Set when a recorded pid resisted taskkill: .run/ must then survive so the retry can find it.
$killFailed = $false
# Task 1 preserves WeKnora markers when a scoped stop cannot be verified; keep
# .run/ in that case too, or the next stop would lose the only ownership record.
$weKnoraStopFailed = $false

# Load the same project/run-directory contract even when container cleanup is
# skipped, so marker preservation never depends on an uninitialized selector.
Load-DotEnv $ProjectRoot
$weKnoraProject = if ($env:WEKNORA_COMPOSE_PROJECT) { $env:WEKNORA_COMPOSE_PROJECT } else { "aria-weknora" }
$weKnoraRunDir = if ($env:WEKNORA_RUN_DIR) { $env:WEKNORA_RUN_DIR } else { $RunDir }
$weKnoraRuntime = Join-Path $PSScriptRoot "weknora-runtime/start-weknora.ps1"
$weKnoraMarkerRoots = @($RunDir)
if ($weKnoraRunDir -and $weKnoraMarkerRoots -cnotcontains $weKnoraRunDir) {
    $weKnoraMarkerRoots += $weKnoraRunDir
}

foreach ($name in @('backend', 'frontend')) {
    $pidFile = Join-Path $RunDir "$name.pid"
    if (-not (Test-Path $pidFile)) { continue }
    $processId = (Get-Content $pidFile -Raw).Trim()
    if ($processId -notmatch '^\d+$') { continue }

    $proc = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (-not $proc) {
        Write-Host "  skipped $name (PID $processId is no longer running)" -ForegroundColor DarkGray
        continue
    }
    # The pid file only records a number, and PIDs get recycled, so a stale file can point at
    # an unrelated process. start.ps1 launches these children with pwsh, so anything else is
    # not ours and must not be killed.
    if ($proc.ProcessName -notin @('pwsh', 'powershell')) {
        Write-Host "  skipping $name (PID $processId is not one of our processes)" -ForegroundColor Yellow
        continue
    }

    if ($IsWindows -or $env:OS -eq 'Windows_NT') {
        & taskkill /PID $processId /T /F *> $null
    } else {
        Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
        $LASTEXITCODE = 0
    }
    if ($LASTEXITCODE -eq 0 -or -not (Get-Process -Id $processId -ErrorAction SilentlyContinue)) {
        Write-Host "  stopped $name (PID $processId)" -ForegroundColor DarkGray
    } else {
        $killFailed = $true
        Write-Host "  FAILED to stop $name (PID $processId, taskkill exit $LASTEXITCODE)" -ForegroundColor Yellow
    }
}

if ($SkipContainers) {
    # No scoped stop was attempted. Deleting .run here would orphan every marker
    # for any still-running WeKnora project, including the selected one.
    $weKnoraStopFailed = $true
    Write-Host "  WARNING: container cleanup was skipped; WeKnora markers and .run/ were preserved" -ForegroundColor Yellow
} else {
    # WeKnora project and marker scope come from the same environment contract as
    # start-backend.ps1. Never stop a default or global stack from an unvalidated name.
    if ($weKnoraProject -cnotmatch '^[a-z0-9][a-z0-9_-]*$') {
        Write-Host "  WARNING: WEKNORA_COMPOSE_PROJECT is invalid; no WeKnora stack was stopped" -ForegroundColor Yellow
    } else {
        $weKnoraStartedMarker = Join-Path $weKnoraRunDir "weknora-$weKnoraProject.started"
        $weKnoraReadyMarker = Join-Path $weKnoraRunDir "weknora-$weKnoraProject.ready"
        if (Test-Path -LiteralPath $weKnoraStartedMarker -PathType Leaf) {
            $startedProject = (Get-Content -LiteralPath $weKnoraStartedMarker -Raw).Trim()
            if ($startedProject -cne $weKnoraProject) {
                $weKnoraStopFailed = $true
                Write-Host "  WARNING: WeKnora started marker does not match project $weKnoraProject; markers preserved" -ForegroundColor Yellow
            } elseif (-not (Test-Path -LiteralPath $weKnoraRuntime -PathType Leaf)) {
                $weKnoraStopFailed = $true
                Write-Host "  WARNING: WeKnora runtime script not found; project $weKnoraProject was NOT stopped and markers were preserved" -ForegroundColor Yellow
            } else {
                $env:WEKNORA_COMPOSE_PROJECT = $weKnoraProject
                try {
                    & $weKnoraRuntime stop
                    if ($LASTEXITCODE -ne 0) { throw "WeKnora runtime exited with code $LASTEXITCODE." }
                    foreach ($marker in @($weKnoraStartedMarker, $weKnoraReadyMarker)) {
                        if (Test-Path -LiteralPath $marker -PathType Leaf) {
                            Remove-Item -LiteralPath $marker -Force -ErrorAction Stop
                        }
                    }
                    Write-Host "  stopped WeKnora project $weKnoraProject" -ForegroundColor DarkGray
                } catch {
                    $weKnoraStopFailed = $true
                    Write-Host "  WARNING: could not stop WeKnora project $weKnoraProject; markers were preserved" -ForegroundColor Yellow
                }
            }
        }
    }

    $memoryHubMarker = Join-Path $RunDir "memory-hub.started"
    if (Test-Path -LiteralPath $memoryHubMarker) {
        $qmdRuntime = Join-Path $ProjectRoot "scripts/qmd-runtime/start-qmd.ps1"
        if (Test-Path -LiteralPath $qmdRuntime) {
            & $qmdRuntime stop
            if ($LASTEXITCODE -eq 0) {
                Remove-Item -LiteralPath $memoryHubMarker -Force -ErrorAction SilentlyContinue
                Write-Host "  stopped qmd memory hub" -ForegroundColor DarkGray
            } else {
                Write-Host "  WARNING: could not stop qmd memory hub (exit $LASTEXITCODE)" -ForegroundColor Yellow
            }
        } else {
            Write-Host "  WARNING: qmd runtime script not found; qmd memory hub was NOT stopped" -ForegroundColor Yellow
        }
    }

    # Resolved exactly as start.ps1 phase 1 resolves it - .env first, then podman when its CLI
    # is present, docker otherwise. Any other rule here would target a different engine than
    # the one that started orca-runtime, and the stop would silently miss it.
    if (-not $env:CONTAINER_RUNTIME) {
        if (Get-Command podman -ErrorAction SilentlyContinue) {
            $env:CONTAINER_RUNTIME = 'podman'
        } else {
            $env:CONTAINER_RUNTIME = 'docker'
        }
    }
    $runtime = $null
    try {
        $runtime = (Resolve-ContainerRuntime).Runtime
    } catch {
        # Stopping must not abort on this: the recorded pids still get terminated below.
        Write-Host "  WARNING: could not resolve the container runtime: $($_.Exception.Message)" -ForegroundColor Yellow
        Write-Host "  orca-runtime was NOT stopped" -ForegroundColor Yellow
    }

    if ($runtime) {
        $isWindowsHost = $IsWindows -or $env:OS -eq 'Windows_NT'
        Push-Location $ProjectRoot
        try {
            # `compose stop` (never `down -v`): named volumes orca_qoder, orca_profile,
            # orca_opencode_config, orca_opencode_data and mariadb_data must survive.
            if ($runtime -eq 'podman') {
                if ($isWindowsHost -and [string]::IsNullOrWhiteSpace($env:PODMAN_COMPOSE_PROVIDER)) {
                    $podmanCompose = Get-Command podman-compose -ErrorAction SilentlyContinue
                    if ($podmanCompose) { $env:PODMAN_COMPOSE_PROVIDER = $podmanCompose.Source }
                }
                $podmanNames = (& podman ps --filter name=aria-orca-runtime --format '{{.Names}}' 2>$null) -join "`n"
                & podman compose stop orca-runtime *> $null
                $podmanStopExit = $LASTEXITCODE
                if ($podmanStopExit -eq 0 -and $podmanNames -like '*aria-orca-runtime*') {
                    Write-Host "  stopped orca-runtime (volumes preserved)" -ForegroundColor DarkGray
                } else {
                    # The container may have been started by the Docker Desktop fallback in
                    # start.ps1; stop it there rather than reporting a phantom success.
                    $dockerStopped = $false
                    if (Test-RuntimeCli 'docker') {
                        $dockerNames = (& docker ps --filter name=aria-orca-runtime --format '{{.Names}}' 2>$null) -join "`n"
                        if ($dockerNames -like '*aria-orca-runtime*') {
                            & docker compose stop orca-runtime *> $null
                            if ($LASTEXITCODE -eq 0) {
                                Write-Host "  stopped orca-runtime via Docker Desktop fallback (volumes preserved)" -ForegroundColor DarkGray
                                $dockerStopped = $true
                            } else {
                                Write-Host "  WARNING: docker compose stop orca-runtime failed (exit $LASTEXITCODE)" -ForegroundColor Yellow
                            }
                        }
                    }
                    if (-not $dockerStopped) {
                        if ($podmanStopExit -ne 0) {
                            Write-Host "  WARNING: podman compose stop orca-runtime failed (exit $podmanStopExit)" -ForegroundColor Yellow
                        } else {
                            Write-Host "  orca-runtime was not running under podman (volumes preserved)" -ForegroundColor DarkGray
                        }
                    }
                }
            } else {
                & $runtime compose stop orca-runtime *> $null
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "  stopped orca-runtime (volumes preserved)" -ForegroundColor DarkGray
                } else {
                    Write-Host "  WARNING: $runtime compose stop orca-runtime failed (exit $LASTEXITCODE)" -ForegroundColor Yellow
                }
            }
            if ($All) {
                if ($runtime -eq 'podman') {
                    & podman machine stop *> $null
                    if ($LASTEXITCODE -eq 0) {
                        Write-Host "  stopped the podman machine" -ForegroundColor DarkGray
                    } else {
                        Write-Host "  WARNING: podman machine stop failed (exit $LASTEXITCODE)" -ForegroundColor Yellow
                    }
                }
            }
        } finally {
            Pop-Location
        }
    }
}

# Never recursively delete .run while any project still has an ownership marker.
# Scan both the launcher's .run and an operator-selected marker directory; a
# non-selected project, invalid selector, or ready-only orphan is preservation state.
$remainingWeKnoraMarkers = @()
$weKnoraMarkerScanFailed = $false
try {
    $remainingWeKnoraMarkers = @(
        foreach ($markerRoot in ($weKnoraMarkerRoots | Select-Object -Unique)) {
            if (Test-Path -LiteralPath $markerRoot -PathType Container -ErrorAction Stop) {
                Get-ChildItem -LiteralPath $markerRoot -File -Filter 'weknora-*.started' -ErrorAction Stop
                Get-ChildItem -LiteralPath $markerRoot -File -Filter 'weknora-*.ready' -ErrorAction Stop
            }
        }
    )
} catch {
    # Failure to prove that no markers remain is itself a preservation condition.
    $weKnoraMarkerScanFailed = $true
    Write-Host "  WARNING: could not inspect WeKnora marker directories; preserving .run/" -ForegroundColor Yellow
}
if ($remainingWeKnoraMarkers.Count -gt 0 -or $weKnoraMarkerScanFailed) {
    if (-not $weKnoraStopFailed -and -not $weKnoraMarkerScanFailed) {
        Write-Host "  WARNING: WeKnora markers remain; preserving .run/ for a later scoped stop" -ForegroundColor Yellow
    }
    $weKnoraStopFailed = $true
}

# A pid that survived taskkill is still recorded here, so the retry needs these files.
if ($killFailed -or $weKnoraStopFailed) {
    Write-Host "  keeping .run/ - process or WeKnora cleanup was skipped, failed, or still has markers; retry this script" -ForegroundColor Yellow
} else {
    Remove-Item $RunDir -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "Done." -ForegroundColor Green
exit 0
