# A console program's screens, keys from another process, and its hooks' timing.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$t = Join-Path $env:RUNNER_TEMP 'ck'
$cfg = Join-Path $t 'cfg'; $work = Join-Path $t 'work'; $out = Join-Path $t 'out'
foreach ($d in "$cfg\muse", $work, $out) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
$utf8 = New-Object Text.UTF8Encoding $false
function Say($s) { Write-Output ((Get-Date).ToString('HH:mm:ss.fff') + " ---- $s") }
function Dump($label) {
  $f = Join-Path $out "screen-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  Say "screen $label"
  if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -ne '' } } else { 'no screen' }
}
function Keys($label, $text, [switch]$Enter) {
  $f = Join-Path $out "keys-$label.in"; [IO.File]::WriteAllText($f, $text, $utf8)
  $r = Join-Path $out "keys-$label.result"
  $do = if ($Enter) { 'typeenter' } else { 'type' }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out $r -Form auto | Out-Null
  Say "keys $label (enter=$Enter): $(if (Test-Path -LiteralPath $r) { Get-Content -LiteralPath $r -Raw } else { 'no result' })"
}
function Vk($label, $do) {
  $r = Join-Path $out "vk-$label.result"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -Out $r | Out-Null
  Say "key $label ($do)"
}
function Files($label) {
  Say "files under ~\.local\share\muse ($label)"
  Get-ChildItem -Path (Join-Path $env:USERPROFILE '.local\share\muse') -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | ForEach-Object { $_.LastWriteTime.ToString('HH:mm:ss.fff') + ' ' + $_.Length + ' ' + ($_.FullName -replace [regex]::Escape($env:USERPROFILE), '~') }
}
function Procs($label) {
  Say "processes ($label): muse, its children, and its parents"
  $all = @(Get-CimInstance Win32_Process)
  $mine = @($all | Where-Object { $_.Name -like 'muse*' })
  $ids = New-Object System.Collections.Generic.HashSet[int]
  foreach ($m in $mine) { $id = $m.ProcessId; for ($i = 0; $i -lt 6 -and $id; $i++) { [void]$ids.Add($id); $q = $all | Where-Object { $_.ProcessId -eq $id }; if (-not $q -or $q.Name -eq 'Runner.Worker.exe') { break }; $id = $q.ParentProcessId } }
  $kids = @($all | Where-Object { $ids.Contains([int]$_.ParentProcessId) })
  foreach ($k in $kids) { [void]$ids.Add($k.ProcessId) }
  $all | Where-Object { $ids.Contains([int]$_.ProcessId) } | Sort-Object ProcessId | ForEach-Object { "  $($_.ProcessId) <- $($_.ParentProcessId) $($_.Name) :: $($_.CommandLine -replace [regex]::Escape($env:USERPROFILE), '~')" }
}
function Start-Muse($label) {
  Say "start ($label)"
  $p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$work`" && `"$muse`" --provider echo" -WorkingDirectory $work -PassThru
  $script:cmdPid = $p.Id; $script:musePid = $null
  for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) {
    Start-Sleep 1
    $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | Select-Object -First 1
    if ($m) { $script:musePid = $m.ProcessId }
  }
  if (-not $script:musePid) { Say 'no muse process'; $script:musePid = $p.Id; Dump 'no-muse'; exit 1 }
  Say "muse pid $script:musePid"
  Start-Sleep 8
}

Say 'install'
irm https://dev.meta.ai/install.ps1 | iex
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version
$env:PROCESSOR_ARCHITECTURE

$hookCmd = Join-Path $t 'hook.cmd'
(Get-Content "$here\hook.cmd" -Raw).Replace('C:\musetest', $t) | Set-Content -LiteralPath $hookCmd -Encoding ascii
$events = 'SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PermissionRequest','Notification','Stop','StopFailure','SubagentStop','SessionEnd'
$hooks = [ordered]@{}
# A hook that is only the path of a .cmd file, no quotes and no arguments; a space, '&' and '(' in its folder written
# with a caret. Each .cmd starts node on h.mjs with quoted paths of its own and a data folder per form.
$node = (Get-Command node).Source
$ab = Join-Path $t 'a b'; New-Item -ItemType Directory -Force -Path $ab | Out-Null
Copy-Item -LiteralPath "$here\h.mjs" -Destination (Join-Path $ab 'h.mjs')
# Each form: the folder of its .cmd, the folder its node writes to, whether ')' gets a caret, whether the .cmd starts
# with chcp 65001 (its own text read as UTF-8). Hard homes: a space, accented letters, & and ( ) in the user folder.
# No chcp anywhere: a chcp in a hook changes the code page of the console Muse runs in. Forms h-k keep the .cmd text
# ASCII: their own folder comes from %~dp0 (cmd has it from the command line, in UTF-16), h.mjs sits beside the .cmd.
$forms = [ordered]@{
  a  = @((Join-Path $t 'a b'), (Join-Path $t 'c d\a'), $false, $false)
  e  = @('C:\Users\Jo Smith\.harness', 'C:\Users\Jo Smith\.harness-data\e', $false, $false)
  f2 = @('C:\Users\Hoàng Đức\.harness2', 'C:\Users\Hoàng Đức\.harness-data\f2', $false, $false)
  h  = @('C:\Users\Hoàng Đức\.harness3', '%~dp0data', $false, $false)
  i  = @('C:\Users\R&D (Tý)\.harness3', '%~dp0data', $false, $false)
  j  = @('C:\Users\R&D (Tý)\.harness4', '%~dp0data', $true, $false)
  k  = @('C:\Users\Jo Smith\.harness3', '%~dp0data', $false, $false)
  m  = @('C:\Users\Hoàng Đức\.harness5', '%~dp0data', $false, $true)
  p  = @('C:\Users\100% Jo!\.harness', '%~dp0data', $false, $false)
  p2 = @('C:\Users\100% Jo!\.harness2', '%~dp0data', $false, $false)
  q  = @('C:\Users\a%PATH%b\.harness', '%~dp0data', $false, $false)
}
# m: node itself copied beside the .cmd (a place with a space and accents), started as %~dp0node.exe.
# p2 and q: '%' given a caret in the hook command; q's folder holds a real variable's name between two '%'.
$formCmd = @{}
foreach ($k in $forms.Keys) {
  $dir, $dataDir, $closeCaret, $chcp = $forms[$k]
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $mjs = if ($dataDir -like '%~dp0*') { Copy-Item -LiteralPath "$here\h.mjs" -Destination (Join-Path $dir 'h.mjs'); '%~dp0h.mjs' } else { Join-Path $ab 'h.mjs' }
  $line = '@"' + $node + '" "' + $mjs + '" --port 18473 --data-dir "' + $dataDir + '"'
  if ($chcp) { Copy-Item -LiteralPath $node -Destination (Join-Path $dir 'node.exe'); $line = $line.Replace('"' + $node + '"', '"%~dp0node.exe"') }
  [IO.File]::WriteAllText((Join-Path $dir 'h.cmd'), $line + "`r`n", (New-Object Text.UTF8Encoding $false))
  $c = (Join-Path $dir 'h.cmd').Replace(' ', '^ ').Replace('&', '^&').Replace('(', '^(')
  if ($closeCaret) { $c = $c.Replace(')', '^)') }
  if ($k -in 'p2', 'q') { $c = $c.Replace('%', '^%') }
  $formCmd[$k] = $c
  Say "form $k hook command: $c"
  Say "form $k .cmd text: $([IO.File]::ReadAllText((Join-Path $dir 'h.cmd')).Trim())"
  Say "form $k rights (icacls) of the .cmd and its folder:"
  & icacls (Join-Path $dir 'h.cmd') 2>&1 | Select-Object -First 8
  & icacls $dir 2>&1 | Select-Object -First 8
}
foreach ($e in $events) {
  $list = @(@{ type = 'command'; command = "$hookCmd $e" })
  if ($e -eq 'SessionStart' -or $e -eq 'Stop') { foreach ($k in $forms.Keys) { $list += @{ type = 'command'; command = $formCmd[$k]; timeout = 5; async = $true } } }
  $hooks[$e] = @(@{ hooks = $list })
}
[IO.File]::WriteAllText("$cfg\muse\settings.json", (@{ schema_version = 1; hooks = $hooks } | ConvertTo-Json -Depth 8), $utf8)
$env:XDG_CONFIG_HOME = $cfg

Start-Muse 'first'
Dump 'sandbox-question'
& taskkill /PID $script:cmdPid /T /F 2>&1 | Out-Null
Start-Sleep 2
& $muse sandbox windows setup 2>&1 | Select-Object -Last 1

Files 'before the second start'
Start-Muse 'second'
Files 'just opened, trust question, no prompt'
Procs 'just opened'
Dump 'trust-question'
Keys 'trust-1' '1'
Start-Sleep 3
Dump 'theme-question'
# Enter until the theme question is gone: Muse may not take keys while it still loads.
for ($i = 1; $i -le 6; $i++) {
  Vk "theme-enter-$i" 'enter'; Start-Sleep 3
  $f = Join-Path $out 'probe.txt'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  if (-not (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet)) { Say "theme question gone after Enter $i"; break }
}
Dump 'idle-empty'
Files 'idle, no prompt yet'

$data = Join-Path $env:USERPROFILE '.local\share\muse'
$stop = Join-Path $t 'watch.stop'; $wlog = Join-Path $t 'watch.log'
$plog = Join-Path $t 'procs.log'
$pw = Start-Process -FilePath powershell -ArgumentList '-NoProfile', '-Command', "`$seen=@{}; while (-not (Test-Path '$stop')) { Get-CimInstance Win32_Process -Filter 'ParentProcessId=$($script:musePid)' | ForEach-Object { if (-not `$seen[`$_.ProcessId]) { `$seen[`$_.ProcessId]=1; Add-Content -LiteralPath '$plog' -Value ((Get-Date).ToString('HH:mm:ss.fff') + ' ' + `$_.ProcessId + ' ' + `$_.Name + ' :: ' + `$_.CommandLine) } }; Start-Sleep -Milliseconds 20 }" -WindowStyle Hidden -PassThru
$w = Start-Process -FilePath powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$here\watch.ps1", '-TargetPid', $script:musePid, '-DataDir', $data, '-Log', $wlog, '-StopFile', $stop -WindowStyle Hidden -PassThru
Start-Sleep 2

Say 'gate: a plain turn'
Keys 'plain' 'Xin chào, đây là tiếng Việt có dấu: ệ ữ đ.' -Enter
Start-Sleep 12
Say 'gate: a shell command, for a tool and a permission'
Keys 'bang' '!echo hi' -Enter
Start-Sleep 3
Dump 'after-bang'
Start-Sleep 10
Dump 'after-bang-later'

Say 'screens: a turn running, queued input, a draft'
New-Item -ItemType File -Force -Path (Join-Path $t 'slow.flag') | Out-Null
Keys 'slow' 'a slow turn' -Enter
Start-Sleep 3
Dump 'turn-running'
Procs 'in a turn'
Keys 'queued' 'words while it runs' -Enter
Start-Sleep 2
Dump 'queued-input'
Keys 'draft-running' 'a draft during the turn'
Start-Sleep 1
Dump 'draft-while-running'
Remove-Item -LiteralPath (Join-Path $t 'slow.flag') -Force
Start-Sleep 30
Dump 'after-slow'
Vk 'clear-up' 'esc'
Start-Sleep 2
Dump 'after-esc'
Keys 'draft' 'a draft not sent'
Start-Sleep 1
Dump 'draft-idle'
[IO.File]::WriteAllText((Join-Path $out 'eighty.in'), ('x' * 80), $utf8)
& powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do type -TextFile (Join-Path $out 'eighty.in') -Out (Join-Path $out 'back.result') -Form back | Out-Null
Start-Sleep 1
Dump 'before-clear'
Say 'session.jsonl files before /clear'
Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' | ForEach-Object { $_.LastWriteTime.ToString('HH:mm:ss.fff') + ' ' + $_.Length + ' ' + $_.Directory.Name }
Keys 'clear' '/clear' -Enter
Start-Sleep 5
Dump 'after-clear'
Say 'session.jsonl files 5 s after /clear, no prompt'
Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' | ForEach-Object { $_.LastWriteTime.ToString('HH:mm:ss.fff') + ' ' + $_.Length + ' ' + $_.Directory.Name }
Keys 'after-clear-prompt' 'first words after clear' -Enter
Start-Sleep 8
Say 'session.jsonl files after the next prompt'
Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' | ForEach-Object { $_.LastWriteTime.ToString('HH:mm:ss.fff') + ' ' + $_.Length + ' ' + $_.Directory.Name }

New-Item -ItemType File -Force -Path $stop | Out-Null
Start-Sleep 2
Say 'watch log (screen state and session.jsonl size)'
Get-Content -LiteralPath $wlog -Encoding UTF8 -ErrorAction SilentlyContinue
Say 'hooks log (time, event)'
Get-Content -LiteralPath (Join-Path $t 'hooks.log') -ErrorAction SilentlyContinue
foreach ($f in Get-ChildItem -LiteralPath $t -Filter 'hookenv-*.txt' -ErrorAction SilentlyContinue) { Say "variable names $($f.Name)"; (Get-Content -LiteralPath $f.FullName | ForEach-Object { ($_ -split '=', 2)[0] }) -join ' ' }
Say 'session.jsonl record times and types'
$j = Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
if ($j) { Get-Content -LiteralPath $j.FullName -Encoding UTF8 | ForEach-Object { try { $r = $_ | ConvertFrom-Json; ([DateTimeOffset]::FromUnixTimeMilliseconds([long]($r.recorded_at / 1000))).ToLocalTime().ToString('HH:mm:ss.fff') + ' ' + $r.payload_type + ' ' + $r.payload.kind } catch { 'unparsed' } } }
Say 'any h-no-data-dir'; Get-ChildItem -LiteralPath (Join-Path $env:TEMP 'h-no-data-dir') -ErrorAction SilentlyContinue | ForEach-Object { Get-Content -LiteralPath $_.FullName -Raw }
Say 'Muse logs: lines about hooks'
Get-ChildItem -Path (Join-Path $data 'local-tracing') -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { Select-String -LiteralPath $_.FullName -Pattern 'hook' -ErrorAction SilentlyContinue | Select-Object -First 40 | ForEach-Object { $_.Line.Substring(0, [Math]::Min(400, $_.Line.Length)) } }
Say 'children of muse as started (command lines)'
Get-Content -LiteralPath (Join-Path $t 'procs.log') -ErrorAction SilentlyContinue
Say 'session.jsonl lines about hooks with output'
Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | ForEach-Object { Select-String -LiteralPath $_.FullName -Pattern 'stderr|h\.mjs|node\.exe' -ErrorAction SilentlyContinue | Select-Object -First 6 | ForEach-Object { $l = $_.Line; $i = [Math]::Max(0, $l.IndexOf('stderr') - 200); $l.Substring($i, [Math]::Min(700, $l.Length - $i)) } }
foreach ($k in $forms.Keys) { $d = $forms[$k][1].Replace('%~dp0', $forms[$k][0] + '\'); Say "form ${k}: files"; Get-ChildItem -LiteralPath $d -ErrorAction SilentlyContinue | Sort-Object Name | ForEach-Object { "file $($_.Name)"; Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 } }
Copy-Item -LiteralPath $wlog, (Join-Path $t 'hooks.log') -Destination $out -ErrorAction SilentlyContinue
& taskkill /PID $script:cmdPid /T /F 2>&1 | Out-Null
Start-Sleep 2
& powershell -NoProfile -ExecutionPolicy Bypass -File "$here\perm.ps1"
Say 'end'
