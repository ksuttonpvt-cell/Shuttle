# Start with Windows: a Task Scheduler task that runs start-shuttle.bat a minute after the PC
# turns on, even when nobody signs in (say, after a Windows Update restart). Shuttle Control
# runs this with administrator rights (Windows asks first). It never stores a password: the
# task runs as this Windows user with "S4U", which is enough for the website and Cloudflare.
param(
  [Parameter(Mandatory = $true)][ValidateSet('on', 'off')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$Root,
  [string]$User
)
$ErrorActionPreference = 'Stop'
$name = 'Turas Shuttle'
if ($Mode -eq 'off') {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  exit 0
}
$bat = Join-Path $Root 'start-shuttle.bat'
if (-not (Test-Path -LiteralPath $bat)) { throw "start-shuttle.bat is not in $Root" }
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$bat`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT1M' # a minute for the network to come up
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited
# Runs for as long as the PC is on (no time limit), on battery too, and never twice at once.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
  -Description 'Starts the Turas Lubtha shuttle website when the PC turns on. Turn it off in Shuttle Control > Power.' -Force | Out-Null
