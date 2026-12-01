#!/usr/bin/env pwsh
# Plain pwsh self-test for Task 6 stop marker isolation and one-click forwarding.
# The real stop.ps1 runs in a temporary checkout with a stub WeKnora runtime.
# No container, Aria process, network request, or operator credential is used.
# Run on Windows: pwsh -NoProfile -File scripts/tests/weknora-stop.ps1.test.ps1

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

$Dir = Split-Path -Parent $PSScriptRoot
$RepoRoot = Split-Path -Parent (Split-Path -Parent $Dir)
$StopSource = Join-Path $RepoRoot "scripts/stop.ps1"
$StartBackendSource = Join-Path $RepoRoot "scripts/start-backend.ps1"
$StartSource = Join-Path $RepoRoot "scripts/start.ps1"
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ("weknora-stop-test-" + [guid]::NewGuid().ToString("N"))
$ProjectRoot = Join-Path $Temp "repo"
$Scripts = Join-Path $ProjectRoot "scripts"
$RunDir = Join-Path $ProjectRoot ".run"
$StopScript = Join-Path $Scripts "stop.ps1"
$RuntimeScript = Join-Path $Scripts "weknora-runtime/start-weknora.ps1"
$CallLog = Join-Path $Temp "runtime-calls.log"
$Project = "aria-weknora"
$LiveProject = "aria-weknora-live"
$OtherProject = "aria-weknora-other"
$script:passes = 0
$environmentNames = @(
    "WEKNORA_COMPOSE_PROJECT",
    "WEKNORA_RUN_DIR",
    "WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS",
    "CONTAINER_RUNTIME",
    "TEST_STOP_CALL_LOG",
    "TEST_STOP_MODE"
)
$originalEnvironment = @{}
foreach ($name in $environmentNames) {
    $originalEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    $script:passes++
    Write-Host "PASS: $Message"
}

function Assert-MarkerState {
    param(
        [string]$Path,
        [string]$ExpectedProject,
        [bool]$Present,
        [string]$Message
    )
    $exists = Test-Path -LiteralPath $Path -PathType Leaf
    Assert-True ($exists -eq $Present) $Message
    if ($Present) {
        $actual = (Get-Content -LiteralPath $Path -Raw).Trim()
        Assert-True ($actual -ceq $ExpectedProject) "$Message has the expected project content"
    }
}

function Set-MarkerPair {
    param([string]$Name)
    New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $RunDir "weknora-$Name.started") -Value $Name -Encoding ASCII -NoNewline
    Set-Content -LiteralPath (Join-Path $RunDir "weknora-$Name.ready") -Value $Name -Encoding ASCII -NoNewline
}

function Reset-Case {
    param([string]$SelectedProject = $Project)
    if (Test-Path -LiteralPath $RunDir) {
        Remove-Item -LiteralPath $RunDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
    Set-Content -LiteralPath $CallLog -Value "" -Encoding ASCII
    $env:WEKNORA_COMPOSE_PROJECT = $SelectedProject
    $env:WEKNORA_RUN_DIR = $RunDir
    $env:CONTAINER_RUNTIME = "invalid-test-runtime"
    $env:TEST_STOP_CALL_LOG = $CallLog
    $env:TEST_STOP_MODE = "success"
}

function Invoke-StopCase {
    param([switch]$SkipContainers)
    $stopArguments = @{}
    if ($SkipContainers) { $stopArguments.SkipContainers = $true }
    $pwsh = (Get-Command pwsh -CommandType Application -ErrorAction Stop).Source
    $output = & $pwsh -NoProfile -File $StopScript -ProjectRoot $ProjectRoot @stopArguments 2>&1
    return @{
        ExitCode = $LASTEXITCODE
        Output = ($output | Out-String)
        Calls = (Get-Content -LiteralPath $CallLog -Raw).Trim()
    }
}

try {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Scripts), (Join-Path $Scripts "lib"), `
        (Split-Path -Parent $RuntimeScript) -Force | Out-Null
    Copy-Item -LiteralPath $StopSource -Destination $StopScript
    Copy-Item -LiteralPath (Join-Path $RepoRoot "scripts/lib/container-runtime.ps1") `
        -Destination (Join-Path $Scripts "lib/container-runtime.ps1")

    $runtimeStub = @'
param(
    [ValidateSet("start", "stop", "status", "logs")]
    [string]$Command = "start"
)
$ErrorActionPreference = "Stop"
$project = if ($env:WEKNORA_COMPOSE_PROJECT) { $env:WEKNORA_COMPOSE_PROJECT } else { "aria-weknora" }
Add-Content -LiteralPath $env:TEST_STOP_CALL_LOG -Value "$Command|$project" -Encoding ASCII
if ($Command -ne "stop") { exit 0 }
if ($env:TEST_STOP_MODE -eq "fail") { exit 17 }
$runDir = $env:WEKNORA_RUN_DIR
Remove-Item -LiteralPath (Join-Path $runDir "weknora-$project.started") -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $runDir "weknora-$project.ready") -Force -ErrorAction SilentlyContinue
exit 0
'@
    Set-Content -LiteralPath $RuntimeScript -Value $runtimeStub -Encoding UTF8

    # A verified scoped stop removes the selected pair. With no remaining marker,
    # .run can be cleaned after the runtime has confirmed the stop.
    Reset-Case
    Set-MarkerPair $Project
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "verified stop exits successfully: $($result.Output)"
    Assert-True ($result.Calls -ceq "stop|$Project") "verified stop invokes only the selected project runtime"
    Assert-True (-not (Test-Path -LiteralPath $RunDir)) "verified stop removes .run after no markers remain"

    # A non-selected project's ownership record survives and keeps .run present.
    Reset-Case
    Set-MarkerPair $Project
    Set-MarkerPair $OtherProject
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "stop with a non-selected marker exits successfully: $($result.Output)"
    Assert-True ($result.Calls -ceq "stop|$Project") "non-selected marker does not redirect the scoped stop"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $Project $false "selected started marker is removed"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $false "selected ready marker is removed"
    Assert-MarkerState (Join-Path $RunDir "weknora-$OtherProject.started") $OtherProject $true "non-selected started marker is preserved"
    Assert-MarkerState (Join-Path $RunDir "weknora-$OtherProject.ready") $OtherProject $true "non-selected ready marker is preserved"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "remaining marker keeps .run present"

    # Two complete project pairs can coexist; stopping the live selector removes
    # only that pair and never falls back to the default project.
    Reset-Case $LiveProject
    Set-MarkerPair $Project
    Set-MarkerPair $LiveProject
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "two-project stop exits successfully: $($result.Output)"
    Assert-True ($result.Calls -ceq "stop|$LiveProject") "two-project stop targets only the live selector"
    Assert-MarkerState (Join-Path $RunDir "weknora-$LiveProject.started") $LiveProject $false "live started marker is removed"
    Assert-MarkerState (Join-Path $RunDir "weknora-$LiveProject.ready") $LiveProject $false "live ready marker is removed"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $Project $true "default started marker survives live stop"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "default ready marker survives live stop"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "two-project stop keeps .run for the surviving project"

    # Stop requires ownership (.started), not MCP readiness (.ready).
    Reset-Case
    New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $RunDir "weknora-$Project.started") -Value $Project -Encoding ASCII -NoNewline
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "started-only stop exits successfully: $($result.Output)"
    Assert-True ($result.Calls -ceq "stop|$Project") "started-only marker still authorizes the scoped stop"
    Assert-True (-not (Test-Path -LiteralPath $RunDir)) "started-only verified stop removes .run"

    # A marker whose content disagrees with the selector is not proof of ownership.
    Reset-Case
    Set-MarkerPair $Project
    Set-Content -LiteralPath (Join-Path $RunDir "weknora-$Project.started") -Value $LiveProject -Encoding ASCII -NoNewline
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "marker mismatch does not abort process cleanup: $($result.Output)"
    Assert-True ([string]::IsNullOrWhiteSpace($result.Calls)) "marker mismatch never invokes the runtime"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $LiveProject $true "mismatched started marker is preserved"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "mismatched ready marker is preserved"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "marker mismatch keeps .run present"
    Assert-True ($result.Output.Contains("does not match")) "marker mismatch reports the preservation reason"

    # Invalid selection with existing state is a preservation condition, not an
    # invitation to recursively remove .run or invoke a default stack.
    Reset-Case "UPPER"
    Set-MarkerPair $Project
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "invalid project does not abort process cleanup: $($result.Output)"
    Assert-True ([string]::IsNullOrWhiteSpace($result.Calls)) "invalid project never invokes the runtime"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $Project $true "invalid selector preserves existing started marker"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "invalid selector preserves existing ready marker"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "invalid selector with state keeps .run present"
    Assert-True ($result.Output.Contains("WEKNORA_COMPOSE_PROJECT is invalid")) "invalid selector reports the validation error"

    # -SkipContainers explicitly skips WeKnora cleanup, so marker ownership and the
    # surrounding .run state must survive for a later verified stop.
    Reset-Case
    Set-MarkerPair $Project
    $result = Invoke-StopCase -SkipContainers
    Assert-True ($result.ExitCode -eq 0) "SkipContainers exits successfully: $($result.Output)"
    Assert-True ([string]::IsNullOrWhiteSpace($result.Calls)) "SkipContainers never invokes the WeKnora runtime"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $Project $true "SkipContainers preserves started marker"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "SkipContainers preserves ready marker"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "SkipContainers keeps .run present"

    # Skipped cleanup is preservation state even when no WeKnora marker exists.
    Reset-Case
    $retryState = Join-Path $RunDir "retry.state"
    Set-Content -LiteralPath $retryState -Value "retry" -Encoding ASCII
    $result = Invoke-StopCase -SkipContainers
    Assert-True ($result.ExitCode -eq 0) "marker-free SkipContainers exits successfully: $($result.Output)"
    Assert-True ([string]::IsNullOrWhiteSpace($result.Calls)) "marker-free SkipContainers never invokes the runtime"
    Assert-True (Test-Path -LiteralPath $retryState -PathType Leaf) "marker-free SkipContainers preserves .run state"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "marker-free SkipContainers keeps .run present"

    # A ready-only orphan is still WeKnora state. It cannot be erased merely because
    # no matching started marker authorized a runtime call.
    Reset-Case
    New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $RunDir "weknora-$Project.ready") -Value $Project -Encoding ASCII -NoNewline
    $result = Invoke-StopCase
    Assert-True ([string]::IsNullOrWhiteSpace($result.Calls)) "ready-only orphan does not authorize a runtime stop"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "ready-only orphan is preserved"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "ready-only orphan keeps .run present"

    # Immediate runtime failure is not a verified stop; both markers survive.
    Reset-Case
    Set-MarkerPair $Project
    $env:TEST_STOP_MODE = "fail"
    $result = Invoke-StopCase
    Assert-True ($result.ExitCode -eq 0) "runtime stop failure does not abort process cleanup: $($result.Output)"
    Assert-True ($result.Calls -ceq "stop|$Project") "failed stop still targets only the selected project"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.started") $Project $true "failed stop preserves started marker"
    Assert-MarkerState (Join-Path $RunDir "weknora-$Project.ready") $Project $true "failed stop preserves ready marker"
    Assert-True (Test-Path -LiteralPath $RunDir -PathType Container) "failed stop keeps .run present"

    # One-click forwarding remains independent of memory-hub. Get-Command checks
    # the real script interfaces without executing their startup bodies; the source
    # assertion pins the actual backend argument append.
    $startParameters = (Get-Command $StartSource).Parameters
    $backendParameters = (Get-Command $StartBackendSource).Parameters
    Assert-True ($startParameters.ContainsKey("WithWeKnora")) "start.ps1 exposes -WithWeKnora"
    Assert-True ($backendParameters.ContainsKey("WithWeKnora")) "start-backend.ps1 exposes -WithWeKnora"
    $startText = Get-Content -LiteralPath $StartSource -Raw
    $backendText = Get-Content -LiteralPath $StartBackendSource -Raw
    Assert-True ($startText.Contains("if (`$WithWeKnora) { `$backendArgs += '-WithWeKnora' }")) `
        "start.ps1 forwards -WithWeKnora to the backend independently"
    Assert-True ($backendText.Contains('$env:WEKNORA_OPTIONAL_START_TIMEOUT_SECONDS')) `
        "PowerShell backend uses the optional-start timeout control"
    Assert-True ($backendText.Contains('.WaitForExit(')) `
        "PowerShell backend waits on a bounded child process"
    Assert-True ($backendText.Contains('.Kill($true)')) `
        "PowerShell timeout terminates the runtime process tree"

    Write-Host ""
    Write-Host "PASS: $($script:passes) PowerShell stop/forwarding assertions" -ForegroundColor Green
} finally {
    foreach ($name in $environmentNames) {
        $previous = $originalEnvironment[$name]
        if ($null -eq $previous) {
            Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -LiteralPath "Env:\$name" -Value $previous
        }
    }
    if (Test-Path -LiteralPath $Temp) {
        Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
    }
}
