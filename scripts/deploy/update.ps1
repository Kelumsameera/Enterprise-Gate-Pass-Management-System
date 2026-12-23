# Keeps the factory server on the newest commit of main that passed every CI check. Steps: docs/automatic-deployment.md
#   update.ps1            deploy now, if there is something new
#   update.ps1 -Migrate   also update the database. Needed the first time, and when the log asks for it
#   update.ps1 -Retry     try again after a failed deployment
#   update.ps1 -Install   check every two minutes from now on, while this Windows user is signed in
# The server only makes outgoing requests, so nobody can start a deployment, or run anything here, from outside.
param([switch]$Migrate, [switch]$Retry, [switch]$Install, [switch]$Loop,
  [string]$Api = 'https://api.github.com/repos/Kelumsameera/Enterprise-Gate-Pass-Management-System/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=1')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location $root
$deployedFile = "$root\.git\gpms-deployed"; $stoppedFile = "$root\.git\gpms-stopped"; $log = "$root\.git\gpms-deploy.log"

if ($Install) {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Loop"
  $user = "$env:USERDOMAIN\$env:USERNAME"
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName 'GPMS automatic deployment' -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) -Settings $settings -User $user -Force | Out-Null
  Start-ScheduledTask -TaskName 'GPMS automatic deployment'
  Write-Output "Installed. Log: $log"; exit 0
}
if ($Loop) {
  # A new process every time, so an update of this file is used at once.
  while ($true) {
    cmd /c "powershell -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" >> `"$log`" 2>&1"
    Start-Sleep -Seconds 120
  }
}

function Say($text) { Write-Output "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $text" }
function Run { $exe, $rest = $args; & $exe @rest; if ($LASTEXITCODE -ne 0) { throw "$exe $($rest -join ' ') failed ($LASTEXITCODE)" } }
function Read-State($file) { if (Test-Path $file) { (Get-Content $file -Raw).Trim() } else { '' } }
function Start-App {
  Run docker compose up -d --wait --wait-timeout 180
  # The nginx settings are a mounted file, so a change is only seen by a new container.
  Run docker compose up -d --no-deps --force-recreate proxy
  foreach ($try in 1..10) {
    docker compose exec -T proxy sh -c 'curl -fsk -o /dev/null --resolve $SERVER_NAME:443:127.0.0.1 https://$SERVER_NAME/api/v1/health/ready'
    if ($LASTEXITCODE -eq 0) { return }
    Start-Sleep -Seconds 3
  }
  throw 'The application does not answer over HTTPS'
}

$mutex = New-Object Threading.Mutex($false, 'gpms-deploy')
try { $mine = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) { Say 'Another deployment is running.'; exit 0 }
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $deployed = Read-State $deployedFile
  $run = @((Invoke-RestMethod -Uri $Api -UseBasicParsing -TimeoutSec 30).workflow_runs)[0]
  if (-not $run) { if ($Migrate -or $Retry) { Say 'No commit on main has passed CI yet.' }; exit 0 }
  $target = [string]$run.head_sha
  if ($target -notmatch '^[0-9a-f]{40}$') { throw 'Unexpected answer from GitHub' }
  if ($target -eq $deployed -and -not $Migrate) { exit 0 }
  if ($target -eq (Read-State $stoppedFile) -and -not ($Migrate -or $Retry)) { exit 0 }

  Run git fetch --quiet origin main
  git merge-base --is-ancestor $target origin/main
  if ($LASTEXITCODE -ne 0) { throw "$target is not on main" }
  if ($deployed -and $target -ne $deployed) {
    git merge-base --is-ancestor $target $deployed
    if ($LASTEXITCODE -eq 0) { exit 0 } # older than what runs now
  }
  if (git status --porcelain --untracked-files=no) { throw 'Files of the project were changed on this server. Undo that first: git status' }

  # The server does not keep the database owner's address, so a person has to start these updates.
  $needsMigration = $true
  if ($deployed) {
    git diff --quiet $deployed $target -- backend/src/database/migrate.ts backend/src/database/reference.ts shared/domain.ts
    $needsMigration = $LASTEXITCODE -ne 0
  }
  if ($needsMigration -and -not $Migrate) {
    Set-Content $stoppedFile $target
    Say "WAITING $target needs a database update. Make a backup, then run: scripts\deploy\update.ps1 -Migrate"; exit 0
  }

  docker info --format '{{.ServerVersion}}' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Docker is not running' }
  $before = (git rev-parse HEAD)
  Say "START $target"
  try {
    if ($deployed) { foreach ($image in 'gpms-api', 'gpms-web') { Run docker tag "${image}:latest" "${image}:previous" } }
    Run git checkout --quiet --detach $target
    Run docker compose build api web
    if ($Migrate) {
      $secret = Read-Host 'MongoDB address of the database owner (not saved)' -AsSecureString
      try {
        $env:MONGODB_OWNER_URI = (New-Object Net.NetworkCredential('', $secret)).Password
        Run docker compose run --rm tools backend/src/database/migrate.ts
      } finally { Remove-Item Env:MONGODB_OWNER_URI -ErrorAction SilentlyContinue }
    }
    Start-App
    Set-Content $deployedFile $target
    if (Test-Path $stoppedFile) { Remove-Item $stoppedFile }
    Say "DONE $target"
  } catch {
    Say "FAILED $target $($_.Exception.Message)"
    Set-Content $stoppedFile $target
    Run git checkout --quiet --detach $before
    if ($deployed) {
      foreach ($image in 'gpms-api', 'gpms-web') { Run docker tag "${image}:previous" "${image}:latest" }
      Start-App
      Say "RESTORED $deployed"
    }
    exit 1
  }
} catch { Say "ERROR $($_.Exception.Message)"; exit 1 }
finally { $mutex.ReleaseMutex() }
