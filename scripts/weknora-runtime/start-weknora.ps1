param(
  [ValidateSet("start", "stop", "status", "logs")]
  [string]$Command = "start",
  [switch]$ValidateProject
)

$ErrorActionPreference = "Stop"
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent (Split-Path -Parent $Dir)
$Version = "v0.9.0"
$PinnedCommit = "f17ee8a8da901bd658a4cb25f40b5fd41adbfdd7"
$Project = if ($env:WEKNORA_COMPOSE_PROJECT) { $env:WEKNORA_COMPOSE_PROJECT } else { "aria-weknora" }
# Compose project names are lowercase-only. PowerShell regex operators are
# case-insensitive by default, so this check must remain case-sensitive.
if ($Project -cnotmatch '^[a-z0-9][a-z0-9_-]*$') {
  throw "WEKNORA_COMPOSE_PROJECT is invalid; use lowercase letters, digits, hyphens, or underscores, starting with a letter or digit."
}
# Validation-only mode exits before environment mutation or marker-path work.
if ($ValidateProject) { return }
$env:WEKNORA_COMPOSE_PROJECT = $Project
# The MCP URL is derived only from a validated endpoint id. Ignore inherited URLs.
$env:WEKNORA_MCP_URL = ""
$UpstreamUrl = "https://github.com/Tencent/WeKnora.git"
$Override = Join-Path $Dir "compose.override.yaml"
$WeKnoraHome = if ($env:WEKNORA_HOME) { $env:WEKNORA_HOME } else { Join-Path $HOME ".aria-conductor/weknora" }
$Source = Join-Path $WeKnoraHome $Version
$Vault = if ($env:ARIA_MEMORY_VAULT_DIR) { $env:ARIA_MEMORY_VAULT_DIR } else { Join-Path $HOME "aria-memory-vault" }
$RunDir = if ($env:WEKNORA_RUN_DIR) { $env:WEKNORA_RUN_DIR } else { Join-Path $RepoRoot ".run" }
$StartedMarker = Join-Path $RunDir "weknora-$Project.started"
$ReadyMarker = Join-Path $RunDir "weknora-$Project.ready"
$AppPort = if ($env:WEKNORA_PORT) { $env:WEKNORA_PORT } else { "18088" }
$UiPort = if ($env:WEKNORA_UI_PORT) { $env:WEKNORA_UI_PORT } else { "18089" }
$EmbeddingPort = if ($env:WEKNORA_EMBEDDING_PORT) { $env:WEKNORA_EMBEDDING_PORT } else { "18434" }
$AppUrl = "http://127.0.0.1:$AppPort"
$UiUrl = "http://127.0.0.1:$UiPort"
$EmbeddingUrl = "http://127.0.0.1:$EmbeddingPort"
$HealthUrl = "$AppUrl/health"
$McpInitializePayload = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"aria-conductor","version":"1"}}}'
$script:ChatBackendConfigured = $false
$script:ChatConfigIncomplete = $false
$script:McpConfigured = $false
$script:McpUrl = ""

function Assert-Podman {
  $command = Get-Command podman -CommandType Application -ErrorAction SilentlyContinue
  if (-not $command) { throw "podman is required; Docker is not a fallback." }
  return $command.Source
}

function Assert-Port {
  param([string]$Name, [string]$Value)
  $parsed = 0
  if (-not [int]::TryParse($Value, [ref]$parsed) -or $parsed -lt 1 -or $parsed -gt 65535) {
    throw "$Name must be an integer from 1 to 65535."
  }
}

function Get-ChatHost {
  param([string]$Url)
  $uri = $null
  try {
    $uri = [Uri]$Url
  } catch {
    throw "chat base URL must be an absolute http or https URL with a host."
  }
  if (-not $uri.IsAbsoluteUri -or ($uri.Scheme -ne "http" -and $uri.Scheme -ne "https") -or -not $uri.Host) {
    throw "chat base URL must be an absolute http or https URL with a host."
  }
  return $uri.Host
}

function Set-StartEnvironment {
  $composeVersion = if ($env:WEKNORA_COMPOSE_VERSION) { $env:WEKNORA_COMPOSE_VERSION } else { $Version }
  if ($composeVersion -ne $Version) { throw "WEKNORA_COMPOSE_VERSION is pinned to $Version." }
  Assert-Port "WEKNORA_PORT" $AppPort
  Assert-Port "WEKNORA_UI_PORT" $UiPort
  Assert-Port "WEKNORA_EMBEDDING_PORT" $EmbeddingPort

  $chatMode = if ($env:WEKNORA_CHAT_MODE) { $env:WEKNORA_CHAT_MODE } else { "auto" }
  $chatBaseUrl = ""
  $chatModel = ""
  switch ($chatMode) {
    "auto" {
      if ($env:WEKNORA_CHAT_GATEWAY_BASE_URL -and $env:WEKNORA_CHAT_GATEWAY_MODEL) {
        $chatBaseUrl = $env:WEKNORA_CHAT_GATEWAY_BASE_URL
        $chatModel = $env:WEKNORA_CHAT_GATEWAY_MODEL
      } else {
        $chatBaseUrl = $env:WEKNORA_CHAT_LOCAL_BASE_URL
        $chatModel = $env:WEKNORA_CHAT_LOCAL_MODEL
      }
    }
    "gateway" {
      if (-not $env:WEKNORA_CHAT_GATEWAY_BASE_URL) { throw "WEKNORA_CHAT_GATEWAY_BASE_URL is required in gateway mode." }
      if (-not $env:WEKNORA_CHAT_GATEWAY_MODEL) { throw "WEKNORA_CHAT_GATEWAY_MODEL is required in gateway mode." }
      $chatBaseUrl = $env:WEKNORA_CHAT_GATEWAY_BASE_URL
      $chatModel = $env:WEKNORA_CHAT_GATEWAY_MODEL
    }
    "local" {
      $chatBaseUrl = $env:WEKNORA_CHAT_LOCAL_BASE_URL
      $chatModel = $env:WEKNORA_CHAT_LOCAL_MODEL
    }
    default { throw "WEKNORA_CHAT_MODE must be auto, gateway, or local." }
  }

  $ssrfHosts = "ollama"
  $script:ChatBackendConfigured = $false
  $script:ChatConfigIncomplete = $false
  if ($chatBaseUrl) {
    $ssrfHosts = "$ssrfHosts,$(Get-ChatHost $chatBaseUrl)"
    if ($chatModel) {
      $script:ChatBackendConfigured = $true
    } else {
      $script:ChatConfigIncomplete = $true
    }
  }

  $env:WEKNORA_VERSION = $Version
  $env:GIN_MODE = "release"
  $env:APP_PORT = $AppPort
  $env:FRONTEND_PORT = $UiPort
  $env:OLLAMA_BASE_URL = "http://ollama:11434"
  $env:SSRF_WHITELIST_EXTRA = $ssrfHosts
  $env:WEKNORA_APP_URL = $AppUrl
  $env:WEKNORA_UI_URL = $UiUrl
  $env:WEKNORA_EMBEDDING_URL = $EmbeddingUrl
  if (-not $env:WEKNORA_EMBEDDING_BASE_URL) { $env:WEKNORA_EMBEDDING_BASE_URL = "http://ollama:11434" }
  if (-not $env:WEKNORA_EMBEDDING_MODEL) { $env:WEKNORA_EMBEDDING_MODEL = "nomic-embed-text" }

  $script:McpConfigured = $false
  $script:McpUrl = ""
  $env:WEKNORA_MCP_URL = ""
  $endpointId = $env:WEKNORA_MCP_ENDPOINT_ID
  $endpointToken = $env:WEKNORA_MCP_TOKEN
  if ($endpointId) {
    if ($endpointId -notmatch '^[A-Za-z0-9._~-]+$') { throw "WEKNORA_MCP_ENDPOINT_ID must be a single URL path segment." }
    if ($endpointToken -and ($endpointToken.Contains("`n") -or $endpointToken.Contains("`r"))) {
      throw "WEKNORA_MCP_TOKEN must not contain line breaks."
    }
    if ($endpointToken) {
      $script:McpConfigured = $true
      $script:McpUrl = "$AppUrl/mcp/$endpointId"
      $env:WEKNORA_MCP_URL = $script:McpUrl
    }
  }
}

function Assert-SourcePin {
  $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue
  if (-not $git) { throw "git is required to verify the cached WeKnora source." }
  $head = (& $git.Source -C $Source rev-parse HEAD 2>$null)
  if ($LASTEXITCODE -ne 0) { throw "cached WeKnora source is not a Git checkout: $Source" }
  $tag = (& $git.Source -C $Source describe --tags --exact-match HEAD 2>$null)
  if ($LASTEXITCODE -ne 0) { throw "cached WeKnora tag mismatch; expected $Version at $PinnedCommit." }
  if ($head -ne $PinnedCommit) { throw "cached WeKnora commit mismatch; expected $PinnedCommit." }
  if ($tag -ne $Version) { throw "cached WeKnora tag mismatch; expected $Version at $PinnedCommit." }
}

function Ensure-Source {
  if (-not (Test-Path $Source -PathType Container)) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Source) -Force | Out-Null
    $git = Get-Command git -CommandType Application -ErrorAction SilentlyContinue
    if (-not $git) { throw "git is required to cache the upstream WeKnora source." }
    & $git.Source clone --branch $Version --depth 1 $UpstreamUrl $Source
    if ($LASTEXITCODE -ne 0) { throw "Failed to clone WeKnora $Version." }
  }
  if (-not (Test-Path (Join-Path $Source "docker-compose.yml") -PathType Leaf)) { throw "cached WeKnora source is incomplete: $Source" }
  if (-not (Test-Path $Override -PathType Leaf)) { throw "Compose override is missing: $Override" }
  Assert-SourcePin
  $envFile = Join-Path $Source ".env"
  if (-not (Test-Path $envFile -PathType Leaf)) {
    $envExample = Join-Path $Source ".env.example"
    if (-not (Test-Path $envExample -PathType Leaf)) { throw "upstream .env.example is missing: $Source" }
    Copy-Item $envExample $envFile
  }
}

function Invoke-Compose {
  param([Parameter(Mandatory = $true)][string[]]$ComposeArguments)
  & $script:Podman compose -p $Project -f (Join-Path $Source "docker-compose.yml") -f $Override @ComposeArguments
  if ($LASTEXITCODE -ne 0) { throw "podman compose failed for project $Project." }
}

function Get-HealthControls {
  $attempts = 180
  $interval = 1.0
  if ($env:WEKNORA_HEALTH_ATTEMPTS) {
    if (-not [int]::TryParse($env:WEKNORA_HEALTH_ATTEMPTS, [ref]$attempts) -or $attempts -lt 1) {
      throw "WEKNORA_HEALTH_ATTEMPTS must be a positive integer."
    }
  }
  if ($env:WEKNORA_HEALTH_INTERVAL_SECONDS) {
    if (-not [double]::TryParse($env:WEKNORA_HEALTH_INTERVAL_SECONDS, [ref]$interval) -or $interval -lt 0) {
      throw "WEKNORA_HEALTH_INTERVAL_SECONDS must be a non-negative number."
    }
  }
  return @($attempts, $interval)
}

function Wait-Health {
  $controls = Get-HealthControls
  $attempts = $controls[0]
  $interval = $controls[1]
  for ($i = 0; $i -lt $attempts; $i++) {
    try {
      Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 $HealthUrl | Out-Null
      return
    } catch {
      if ($i -lt ($attempts - 1)) { Start-Sleep -Seconds $interval }
    }
  }
  throw "WeKnora did not become healthy at $HealthUrl; check: start-weknora.ps1 logs"
}

function Wait-McpReady {
  $controls = Get-HealthControls
  $attempts = $controls[0]
  $interval = $controls[1]
  $headers = @{
    Authorization = "Bearer $($env:WEKNORA_MCP_TOKEN)"
    Accept = "application/json, text/event-stream"
  }
  for ($i = 0; $i -lt $attempts; $i++) {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Method Post `
        -Headers $headers -ContentType "application/json" -Body $McpInitializePayload $script:McpUrl
      if ($response.Content -match '"result"\s*:\s*\{' -and $response.Content -match '"protocolVersion"\s*:') {
        return
      }
    } catch {
      # Never include the response, URL credentials, or bearer token in diagnostics.
    }
    if ($i -lt ($attempts - 1)) { Start-Sleep -Seconds $interval }
  }
  throw "WeKnora MCP initialize probe did not succeed at $($script:McpUrl); check endpoint id, token, and logs."
}

function Clear-WeKnoraMarkers {
  foreach ($marker in @($StartedMarker, $ReadyMarker)) {
    if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker -Force -ErrorAction Stop }
  }
}

function Start-WeKnora {
  # Marker semantics are per attempt: clear both before any fallible work.
  Clear-WeKnoraMarkers
  if (-not (Test-Path $Vault -PathType Container)) { throw "vault not found: $Vault" }
  $script:Podman = Assert-Podman
  Set-StartEnvironment
  Ensure-Source
  Invoke-Compose -ComposeArguments @("up", "-d", "app", "frontend", "ollama")
  Wait-Health
  New-Item -ItemType Directory -Path $RunDir -Force | Out-Null
  Set-Content -Path $StartedMarker -Value $Project -Encoding ASCII -NoNewline
  if ($script:McpConfigured) {
    Wait-McpReady
    Set-Content -Path $ReadyMarker -Value $Project -Encoding ASCII -NoNewline
  }
  Write-Host "WeKnora app: $AppUrl"
  Write-Host "WeKnora UI: $UiUrl"
  Write-Host "WeKnora embedding: $EmbeddingUrl"
  if ($script:McpConfigured) {
    Write-Host "WeKnora MCP ready: $($script:McpUrl)"
  } else {
    Write-Host "WeKnora MCP: not configured; app-only readiness."
  }
  if ($script:ChatConfigIncomplete) {
    Write-Host "WeKnora chat backend: not configured (incomplete: selected URL has no model); ask, summaries, and Auto-Wiki may degrade."
  } elseif (-not $script:ChatBackendConfigured) {
    Write-Host "WeKnora chat backend: not configured; ask, summaries, and Auto-Wiki may degrade."
  }
}

function Stop-WeKnora {
  $script:Podman = Assert-Podman
  if (-not (Test-Path (Join-Path $Source "docker-compose.yml") -PathType Leaf) -or -not (Test-Path $Override -PathType Leaf)) {
    throw "cached WeKnora Compose source is missing; cannot verify project $Project stopped; markers preserved."
  }
  Assert-SourcePin
  # No -v: named volumes survive stop/start. --remove-orphans is scoped by -p.
  Invoke-Compose -ComposeArguments @("down", "--remove-orphans")
  Clear-WeKnoraMarkers
}

function Show-WeKnoraStatus {
  Assert-Port "WEKNORA_PORT" $AppPort
  Assert-Port "WEKNORA_UI_PORT" $UiPort
  Assert-Port "WEKNORA_EMBEDDING_PORT" $EmbeddingPort
  $script:Podman = Assert-Podman
  & $script:Podman ps --filter "label=io.podman.compose.project=$Project" --format "{{.Names}} {{.Status}}"
  if ($LASTEXITCODE -ne 0) { throw "Failed to read WeKnora project status." }
  Write-Host "WeKnora project: $Project"
  try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 $HealthUrl | Out-Null
    Write-Host "WeKnora app healthy: $AppUrl"
  } catch {
    Write-Host "WeKnora app not healthy: $AppUrl"
  }
}

function Show-WeKnoraLogs {
  $script:Podman = Assert-Podman
  if (-not (Test-Path (Join-Path $Source "docker-compose.yml") -PathType Leaf)) { throw "cached WeKnora source is missing: $Source" }
  if (-not (Test-Path $Override -PathType Leaf)) { throw "Compose override is missing: $Override" }
  Assert-SourcePin
  Invoke-Compose -ComposeArguments @("logs", "--tail", "100")
}

switch ($Command) {
  "start" { Start-WeKnora }
  "stop" { Stop-WeKnora }
  "status" { Show-WeKnoraStatus }
  "logs" { Show-WeKnoraLogs }
}
