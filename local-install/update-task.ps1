# Fixed-action task: never accept commands or URLs from an HTTP request.
param([switch]$Install)
$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent
$State = Join-Path $Root "local-install\update-state"
$TaskName = "IslandTacosUpdate"
if ($Install) {
    if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "Run setup as Administrator using the Windows account that runs the POS."
    }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $apps = (& pm2 jlist | Out-String) | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not ($apps | Where-Object { $_.name -eq "island-tacos" })) {
        throw "This Windows account cannot see the island-tacos PM2 process. Use the POS account."
    }
    New-Item -ItemType Directory -Force $State | Out-Null
    $home = if ($env:PM2_HOME) { $env:PM2_HOME } else { Join-Path $env:USERPROFILE ".pm2" }
    @{ path=$env:PATH; pm2Home=$home } | ConvertTo-Json | Set-Content "$State\task-environment.json" -Encoding UTF8
    $action = New-ScheduledTaskAction -Execute "$PSHOME\powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -NonInteractive -File `"$PSCommandPath`"" -WorkingDirectory $Root
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null
    Write-Host "Remote update task installed. Keep this Windows account signed in (locking the screen is OK)."
    exit 0
}
New-Item -ItemType Directory -Force $State | Out-Null
Set-Location $Root
$environment = Get-Content "$State\task-environment.json" -Raw | ConvertFrom-Json
$env:PATH = $environment.path
$env:PM2_HOME = $environment.pm2Home
$request = Get-Content "$State\request.json" -Raw | ConvertFrom-Json
if ($request.id -notmatch '^[a-f0-9-]{36}$') { throw "Invalid update request" }
if (([DateTime]::UtcNow - [DateTime]::Parse($request.createdAt).ToUniversalTime()).TotalMinutes -gt 5) { throw "Expired update request; not running it." }
function Status($status, $message) {
    $data = @{ id=$request.id; state=$status; message=$message; updatedAt=[DateTime]::UtcNow.ToString("o") } | ConvertTo-Json
    [IO.File]::WriteAllText("$State\status.tmp", $data)
    Move-Item "$State\status.tmp" "$State\status.json" -Force
}
try {
    Status "running" "Downloading the latest updater from production."
    # Same source and execution model as UPDATE.bat, not the installed UPDATE.ps1.
    $script = (Invoke-WebRequest "https://orders.islandtacosbvi.com/api/download/UPDATE.ps1" -UseBasicParsing -TimeoutSec 60).Content
    if ($script -notmatch 'unattended-update-v1') { throw "Publish the updated updater first." }
    $path = Join-Path $State "latest.ps1"
    [IO.File]::WriteAllText($path, $script)
    $env:ISLAND_TACOS_UNATTENDED_UPDATE = "1"
    Status "running" "Installing the published update. POS may be temporarily unavailable."
    & "$PSHOME\powershell.exe" -NoProfile -ExecutionPolicy Bypass -NonInteractive -File $path *> "$State\last-update.log"
    if ($LASTEXITCODE -ne 0) { throw "Updater returned failure." }
    Status "succeeded" "Updater completed all required steps and its post-restart health check."
} catch {
    Status "failed" "Update did not complete successfully. Check local-install/update-state/last-update.log on the PC. Do not retry blindly."
    exit 1
}
