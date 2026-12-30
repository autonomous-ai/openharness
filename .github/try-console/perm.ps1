# The same program with approval asked for everything: does a '!' command ask first, and which hook fires.
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
$t = Join-Path $env:RUNNER_TEMP 'ck'
$work = Join-Path $t 'work2'; $out = Join-Path $t 'out'
New-Item -ItemType Directory -Force -Path $work, $out | Out-Null
$env:XDG_CONFIG_HOME = Join-Path $t 'cfg'
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
function Say($s) { Write-Output ((Get-Date).ToString('HH:mm:ss.fff') + " ---- $s") }
function Dump($label) {
  $f = Join-Path $out "screen-perm-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  Say "screen $label"; if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -ne '' } }
}
function Keys($label, $text, [switch]$Enter) {
  $f = Join-Path $out "perm-$label.in"; [IO.File]::WriteAllText($f, $text, (New-Object Text.UTF8Encoding $false))
  $do = if ($Enter) { 'typeenter' } else { 'type' }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out "$f.result" -Form auto | Out-Null
  Say "keys $label"
}
Get-Process | Where-Object { $_.Name -like 'muse-bin*' } | ForEach-Object { Say "a muse still runs: $($_.Id)" }
Say 'start with --approval-mode untrusted --approval-judge off --echo-delay-ms 15000'
$p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$work`" && `"$muse`" --provider echo --approval-mode untrusted --approval-judge off --echo-delay-ms 15000" -WorkingDirectory $work -PassThru
$script:musePid = $null
for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) { Start-Sleep 1; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | Select-Object -First 1; if ($m) { $script:musePid = $m.ProcessId } }
if (-not $script:musePid) { Say 'no muse'; exit 0 }
Start-Sleep 8
Dump 'opened'
Keys 'trust' '1'
Start-Sleep 4
Dump 'after-trust'
$log = Join-Path $t 'hooks.log'; $before = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue).Count
Keys 'bang' '!echo approval check' -Enter
Start-Sleep 4
Dump 'after-bang'
Start-Sleep 6
Dump 'after-bang-10s'
Keys 'slow' 'a reply that takes fifteen seconds' -Enter
Start-Sleep 4
Dump 'echo-delay-running'
Start-Sleep 16
Dump 'echo-delay-done'
Say 'hooks since this start'; @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue) | Select-Object -Skip $before
& taskkill /PID $p.Id /T /F 2>&1 | Out-Null
