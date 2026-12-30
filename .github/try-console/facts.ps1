# Facts of the agent's session record: its first lines, what /clear and /resume write, and its last write time while open.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$t = Join-Path $env:RUNNER_TEMP 'fa'
$out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
$OutputEncoding = $utf8; [Console]::OutputEncoding = $utf8
$data = Join-Path $env:USERPROFILE '.local\share\muse'
function Ms { [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
function Say($s) { Write-Host ("$(Ms) ---- $s") }
function Read-Shared($p) { $fs = New-Object IO.FileStream($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $x = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close(); $x }
function Logs { @(Get-ChildItem -Path (Join-Path $data 'sessions') -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object CreationTime) }
function Show($p, $label) {
  $lines = (Read-Shared $p) -split "`n" | Where-Object { $_ }
  Say "$label : $p ($($lines.Count) lines)"
  Say 'first 4 lines, whole:'; $lines | Select-Object -First 4 | ForEach-Object { Write-Host $_ }
  Say 'lines with route or a pid, whole:'; $lines | Where-Object { $_ -match 'route|\bpid\b|"pid"|process_id' } | ForEach-Object { Write-Host $_ }
  Say 'top-level kinds in order:'; Write-Host (($lines | ForEach-Object { if ($_ -match '^\{"retained_frame":"([a-z_]+)"') { "frame:" + $Matches[1] } elseif ($_ -match '"payload_type":"([a-z_.0-9]+)"') { $Matches[1] } else { '?' } }) -join ' ')
  Say 'session_end / ended lines:'; $lines | Where-Object { $_ -match 'session_end|"ended"|SessionEnd' } | ForEach-Object { Write-Host $_.Substring(0, [Math]::Min(800, $_.Length)) }
}
function Screen($label) { $f = Join-Path $out "screen-$label.txt"; & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null; Say "screen $label"; Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -notmatch '^\s*$' } | ForEach-Object { Write-Host $_ } }
function Keys($label, $text, [switch]$Enter) { $f = Join-Path $out "k-$label.in"; [IO.File]::WriteAllText($f, $text, $utf8); $do = if ($Enter) { 'typeenter' } else { 'type' }; & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out "$f.r" | Out-Null; Say "keys $label" }
function Vk($do) { & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -Out (Join-Path $out 'vk.r') | Out-Null }
function Procs { Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*' } | ForEach-Object { Write-Host "  muse-bin pid $($_.ProcessId) parent $($_.ParentProcessId) :: $($_.CommandLine.Substring(0, [Math]::Min(160, $_.CommandLine.Length)))" } }

Say 'install'
irm https://dev.meta.ai/install.ps1 | iex
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version
& $muse sandbox windows setup 2>&1 | Select-Object -Last 1
$w = Join-Path $t 'work'; New-Item -ItemType Directory -Force -Path $w | Out-Null
$before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
$con = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$w`" && `"$muse`" --provider echo --echo-delay-ms 3000" -WorkingDirectory $w -PassThru
$script:musePid = $null
for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) { Start-Sleep 1; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId } | Select-Object -First 1; if ($m) { $script:musePid = $m.ProcessId } }
Say "console $($con.Id), muse-bin $script:musePid"
Start-Sleep 8
for ($i = 1; $i -le 8; $i++) {
  $f = Join-Path $out 'probe.txt'; & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  if (Select-String -LiteralPath $f -Pattern 'Do you trust' -Quiet) { Keys "trust-$i" '1'; Start-Sleep 3; continue }
  if (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet) { Vk 'enter'; Start-Sleep 3; continue }
  break
}
Procs
Say "logs before any prompt: $((Logs | ForEach-Object { $_.FullName }) -join ', ')"
foreach ($l in Logs) { Show $l.FullName 'before any prompt' }

$stop = Join-Path $t 'stop'
$stat = Start-Process -FilePath (Get-Command node).Source -ArgumentList "`"$here\stat.mjs`"", "`"$(Join-Path $data 'sessions')`"", "`"$stop`"" -RedirectStandardOutput (Join-Path $out 'stat.log') -RedirectStandardError (Join-Path $out 'stat.err') -PassThru -NoNewWindow
Start-Sleep 1
Keys 'first' 'the first prompt' -Enter
Start-Sleep 12
Keys 'second' 'a second prompt' -Enter
Start-Sleep 12
$first = (Logs | Select-Object -Last 1).FullName
Show $first 'after two prompts'
Say "path mtime now $((Get-Item -LiteralPath $first).LastWriteTimeUtc.ToString('o')), size $((Get-Item -LiteralPath $first).Length)"

function Idle { for ($i = 0; $i -lt 120; $i++) { $f = Join-Path $out 'probe.txt'; & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null; if (-not (Select-String -LiteralPath $f -Pattern 'Working|Thinking|Double checking|Queued' -Quiet)) { Say "idle after $($i / 2) s"; return }; Start-Sleep -Milliseconds 500 } }
Idle
Say '/clear'
Keys 'clear' '/clear' -Enter
Start-Sleep 6
Screen 'after-clear'
Procs
$logs = Logs; Say "logs now: $(($logs | ForEach-Object { $_.FullName }) -join ', ')"
Show $first 'the old log after /clear'
$second = ($logs | Select-Object -Last 1).FullName
if ($second -ne $first) { Show $second 'the new log after /clear' }
Keys 'after-clear' 'a prompt after clear' -Enter
Start-Sleep 12
if ($second -ne $first) { Show $second 'the new log after a prompt' }

Idle
$oldId = Split-Path (Split-Path $first) -Leaf
Say "/resume $oldId"
Keys 'resume' "/resume $oldId" -Enter
Start-Sleep 8
Screen 'after-resume'
Procs
$logs = Logs; Say "logs now: $(($logs | ForEach-Object { $_.FullName }) -join ', ')"
foreach ($l in $logs) { Show $l.FullName 'after /resume' }
Idle
Keys 'after-resume' 'a prompt after resume' -Enter
Start-Sleep 12
foreach ($l in Logs) { Show $l.FullName 'after a prompt on the resumed one' }

[IO.File]::WriteAllText($stop, '')
$n = 0; foreach ($l in Logs) { $n++; Copy-Item -LiteralPath $l.FullName -Destination (Join-Path $out "session-$n.jsonl") }
Start-Sleep 1
Say 'stat log (Date.now, by path and by a handle)'
Get-Content (Join-Path $out 'stat.log') | ForEach-Object { Write-Host $_ }
Get-Content (Join-Path $out 'stat.err') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "stat err: $_" }
