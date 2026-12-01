$ErrorActionPreference = "Stop"

$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Runtime = Join-Path $Dir "start-weknora.ps1"
$Project = "aria-weknora"
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ("weknora-powershell-test-" + [guid]::NewGuid().ToString("N"))
$RunDir = Join-Path $Temp ".run"
$StartedMarker = Join-Path $RunDir "weknora-$Project.started"
$ReadyMarker = Join-Path $RunDir "weknora-$Project.ready"
$OriginalProject = $env:WEKNORA_COMPOSE_PROJECT
$OriginalRunDir = $env:WEKNORA_RUN_DIR
$OriginalVault = $env:ARIA_MEMORY_VAULT_DIR

function Assert-True {
  param([bool]$Condition, [string]$Message)
  if (-not $Condition) { throw "FAIL: $Message" }
}

function Invoke-ValidationOnly {
  param([string]$Name)
  $env:WEKNORA_COMPOSE_PROJECT = $Name
  $failed = $false
  $output = try {
    & $Runtime -ValidateProject 2>&1
  } catch {
    $failed = $true
    $_
  }
  return @{ Failed = $failed; Output = ($output | Out-String) }
}

try {
  New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
  Set-Content -LiteralPath $StartedMarker -Value $Project -Encoding ASCII -NoNewline
  Set-Content -LiteralPath $ReadyMarker -Value $Project -Encoding ASCII -NoNewline
  $env:WEKNORA_RUN_DIR = $RunDir
  # If validation-only mode regresses to normal dispatch, missing-vault preflight
  # fails before Podman/Git while the marker assertions expose the unwanted cleanup.
  $env:ARIA_MEMORY_VAULT_DIR = Join-Path $Temp "missing-vault"

  # Positive controls: validation-only must accept both supported project names
  # without clearing markers or invoking Podman, Git, or any runtime command.
  foreach ($validProject in @('aria-weknora', 'aria-weknora-live', '9_project-ok')) {
    $result = Invoke-ValidationOnly $validProject
    Assert-True (-not $result.Failed) "validation-only rejected valid project '$validProject': $($result.Output)"
    Assert-True (Test-Path -LiteralPath $StartedMarker -PathType Leaf) "validation-only removed the default started marker"
    Assert-True (Test-Path -LiteralPath $ReadyMarker -PathType Leaf) "validation-only removed the default ready marker"
    Assert-True ((Get-Content -LiteralPath $StartedMarker -Raw) -ceq $Project) "validation-only changed the default started marker"
    Assert-True ((Get-Content -LiteralPath $ReadyMarker -Raw) -ceq $Project) "validation-only changed the default ready marker"
  }

  # Negative controls cover case-insensitive regex matching, traversal, and
  # option-like names. On Windows, UPPER could alias the lowercase marker path;
  # rejection must happen before any marker path is constructed or touched.
  foreach ($invalidProject in @('UPPER', 'aria-WeKnora', '../escape', '..\escape', '-leading', '--project=other', 'Bad Project')) {
    $result = Invoke-ValidationOnly $invalidProject
    Assert-True $result.Failed "validation-only accepted invalid project '$invalidProject'"
    Assert-True ($result.Output.Contains('WEKNORA_COMPOSE_PROJECT is invalid')) "invalid project '$invalidProject' did not report the validation error: $($result.Output)"
    Assert-True (Test-Path -LiteralPath $StartedMarker -PathType Leaf) "invalid project '$invalidProject' removed the default started marker"
    Assert-True (Test-Path -LiteralPath $ReadyMarker -PathType Leaf) "invalid project '$invalidProject' removed the default ready marker"
    Assert-True ((Get-Content -LiteralPath $StartedMarker -Raw) -ceq $Project) "invalid project '$invalidProject' changed the default started marker"
    Assert-True ((Get-Content -LiteralPath $ReadyMarker -Raw) -ceq $Project) "invalid project '$invalidProject' changed the default ready marker"
  }

  Write-Host "PASS: PowerShell project validation (case-sensitive, traversal and option-like rejection, markers untouched)"
} finally {
  if ($null -eq $OriginalProject) {
    Remove-Item Env:\WEKNORA_COMPOSE_PROJECT -ErrorAction SilentlyContinue
  } else {
    $env:WEKNORA_COMPOSE_PROJECT = $OriginalProject
  }
  if ($null -eq $OriginalRunDir) {
    Remove-Item Env:\WEKNORA_RUN_DIR -ErrorAction SilentlyContinue
  } else {
    $env:WEKNORA_RUN_DIR = $OriginalRunDir
  }
  if ($null -eq $OriginalVault) {
    Remove-Item Env:\ARIA_MEMORY_VAULT_DIR -ErrorAction SilentlyContinue
  } else {
    $env:ARIA_MEMORY_VAULT_DIR = $OriginalVault
  }
  if (Test-Path -LiteralPath $Temp) {
    Remove-Item -LiteralPath $Temp -Recurse -Force
  }
}
