# The whole way on one machine: a daemon of this branch in the account's own folders, a stand-in dial, and a real console
# agent (echo provider, no account) in a console of its own. Made-up words only.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$hp = $args[0]
$t = Join-Path $env:RUNNER_TEMP 'way'
$out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$data = Join-Path $env:USERPROFILE '.local\share\muse'
$cfg = Join-Path $env:USERPROFILE '.config\muse'
$check = Join-Path $env:USERPROFILE '.harness-dial-check'
$cmds = Join-Path $t 'commands.txt'
$deskOut = Join-Path $out 'desk.log'
function Ms { [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
function Say($s) { Write-Host ("$(Ms) " + (Get-Date).ToString('HH:mm:ss.fff') + " ---- $s") }
function Desk($line) { [IO.File]::AppendAllText($cmds, "$line`n", $utf8); Say "desk command: $line" }
function DeskLines { if (Test-Path -LiteralPath $deskOut) { @(Get-Content -LiteralPath $deskOut -Encoding UTF8) } else { @() } }
function Wait-Desk($pattern, $seconds, $label, $from = 0) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $seconds) {
    $l = DeskLines; $hit = $l | Select-Object -Skip $from | Where-Object { $_ -match $pattern } | Select-Object -First 1
    if ($hit) { Say "seen ${label}: $hit"; return $hit }
    Start-Sleep -Milliseconds 100
  }
  Say "NOT seen in $seconds s: $label"; return $null
}
function Mark { (DeskLines).Count }
function Screen($label) {
  $f = Join-Path $out "screen-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  Say "screen $label"; if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -notmatch '^\s*$' } | ForEach-Object { Write-Host $_ } }
}
function Busy {
  $f = Join-Path $out 'probe.txt'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  $m = Select-String -LiteralPath $f -Pattern 'Working|Thinking|Double checking|Queued|Hooks running' | Select-Object -First 1
  if ($m) { $m.Line.Trim() } else { '' }
}
# The screen's turn state each time it changes, until it has been at rest for [rest] s or [seconds] pass.
function Watch-Screen($label, $seconds = 60, $rest = 4) {
  $sw = [Diagnostics.Stopwatch]::StartNew(); $last = $null; $quiet = $null
  while ($sw.Elapsed.TotalSeconds -lt $seconds) {
    $b = Busy; $state = if ($b) { ($b -replace '\(\d+s', '(Ns') } else { 'at rest' }
    if ($state -ne $last) { Say "screen ${label}: $state"; $last = $state }
    if (-not $b) { if (-not $quiet) { $quiet = [Diagnostics.Stopwatch]::StartNew() } elseif ($quiet.Elapsed.TotalSeconds -ge $rest) { return } } else { $quiet = $null }
    Start-Sleep -Milliseconds 150
  }
}
function Keys($label, $text, [switch]$Enter) {
  $f = Join-Path $out "keys-$label.in"; [IO.File]::WriteAllText($f, $text, $utf8)
  $do = if ($Enter) { 'typeenter' } else { 'type' }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out "$f.result" | Out-Null
  Say "keys $label (enter=$Enter)"
}
function Vk($do) { & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -Out (Join-Path $out 'vk.result') | Out-Null }
function Clear-Box { Vk 'esc'; [IO.File]::WriteAllText((Join-Path $out 'b.in'), ('x' * 80), $utf8); & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do type -TextFile (Join-Path $out 'b.in') -Out (Join-Path $out 'b.result') -Form back | Out-Null }
function Record { Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 }
# How many prompts the session records hold with [words].
function Prompts($words) {
  $n = 0
  foreach ($r in @(Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue)) {
    # Shared read: the agent keeps its record open.
    $fs = New-Object IO.FileStream($r.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
    $text = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close()
    foreach ($l in ($text -split "`n")) { if ($l.Contains($words) -and $l -match 'runtime.user_intent.accepted') { $n++ } }
  }
  $n
}
# The row of the console agent in the dial's last list.
function Wait-Idle($label) { $sw = [Diagnostics.Stopwatch]::StartNew(); while ($sw.Elapsed.TotalSeconds -lt 90 -and (Busy)) { Start-Sleep -Milliseconds 300 }; Say "idle before $label after $([int]$sw.Elapsed.TotalSeconds) s" }
function Route-Facts($label) {
  foreach ($r in @(Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object CreationTime)) {
    $fs = New-Object IO.FileStream($r.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
    $text = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close()
    Say "route_facts ($label) in $($r.FullName):"
    $text -split "`n" | Where-Object { $_ -match 'route_facts' } | ForEach-Object { Write-Host $_ }
  }
  Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*' -and $_.CommandLine -match '--provider' } | ForEach-Object { Write-Host "  muse-bin pid $($_.ProcessId)" }
}
function Muse-Rows { Desk 'list'; Start-Sleep -Milliseconds 600; $rows = (DeskLines | Where-Object { $_ -match '^\d+ rows ' } | Select-Object -Last 1); if (-not $rows) { return @() }; @(($rows -replace '^\d+ rows ', '') | ConvertFrom-Json) | Where-Object { $_.engine -eq 'muse' } }
function Muse-Row {
  Desk 'list'; Start-Sleep -Milliseconds 600
  $rows = (DeskLines | Where-Object { $_ -match '^\d+ rows ' } | Select-Object -Last 1)
  if (-not $rows) { return $null }
  $list = ($rows -replace '^\d+ rows ', '') | ConvertFrom-Json
  for ($i = 0; $i -lt @($list).Count; $i++) { if (@($list)[$i].engine -eq 'muse') { return $i } }
  return $null
}
# Words spoken to the agent: what the dial is told, and whether they were typed (how many prompts hold them).
function Row-Named($name) {
  Desk 'list'; Start-Sleep -Milliseconds 600
  $rows = (DeskLines | Where-Object { $_ -match '^\d+ rows ' } | Select-Object -Last 1)
  if (-not $rows) { return $null }
  $list = @(($rows -replace '^\d+ rows ', '') | ConvertFrom-Json)
  for ($i = 0; $i -lt $list.Count; $i++) { if ($list[$i].engine -eq 'muse' -and $list[$i].name -eq $name) { return $i } }
  return $null
}
function Voice($label, $uploadId, $words, $wait = 15, $name = $null) {
  $from = Mark
  if ($name) { Desk "vname $name $uploadId $words" } else {
    $row = Muse-Row
    if ($null -eq $row) { Say "voice ${label}: no muse row"; return }
    Desk "voice $row $uploadId $words"
  }
  $told = Wait-Desk ('"uploadId":"' + $uploadId + '"') $wait "the dial told ($label)" $from
  Start-Sleep 3
  DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'voice\.|turn\.|"t":"(summary|toast|notice)"|\[device\] muse|\[hooks\] paneless muse' } | ForEach-Object { Write-Host "  $_" }
  Say "voice ${label}: prompts holding the words now: $(Prompts $words)"
}

Say 'install the console agent'
irm https://dev.meta.ai/install.ps1 | iex
# The installer sets these for the whole script.
Set-StrictMode -Off; $ErrorActionPreference = 'Continue'
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version; $env:PROCESSOR_ARCHITECTURE
& $hp version
& $muse sandbox windows setup 2>&1 | Select-Object -Last 1
foreach ($f in @($cfg, $data)) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Recurse -Force } }
Say "Muse's folders before the daemon: config $(Test-Path $cfg), data $(Test-Path $data)"

Say 'the daemon and the stand-in dial'
$cli = Join-Path $env:GITHUB_WORKSPACE 'cli'
$env:HARNESS_PTY_BIN = $hp
$env:E2E_BUNDLE_PATH = Join-Path $t 'bundle\cli.js'
# As a release lays it out: the host beside notify.mjs, which a hook finds with no environment of the daemon's.
New-Item -ItemType Directory -Force -Path (Join-Path $t 'bundle\pty') | Out-Null
Copy-Item -LiteralPath $hp -Destination (Join-Path $t 'bundle\pty\harness-pty.exe')
Say "host beside notify.mjs: $(Test-Path (Join-Path $t 'bundle\pty\harness-pty.exe')), notify.mjs: $(Test-Path (Join-Path $t 'bundle\notify.mjs'))"
$psi = New-Object Diagnostics.ProcessStartInfo (Get-Command node).Source
$psi.Arguments = "`"$cli\node_modules\tsx\dist\cli.mjs`" `"$cli\scripts\windows-dial-e2e\way-desk.mts`" --commands `"$cmds`" --port 18600"
$psi.WorkingDirectory = $cli; $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = $utf8; $psi.StandardErrorEncoding = $utf8
$desk = [Diagnostics.Process]::Start($psi)
# Lines go to the file from the process's own events.
$deskOutLocal = $deskOut
Register-ObjectEvent -InputObject $desk -EventName OutputDataReceived -MessageData $deskOutLocal -Action { if ($null -ne $EventArgs.Data) { [IO.File]::AppendAllText($Event.MessageData, $EventArgs.Data + "`n", (New-Object Text.UTF8Encoding $false)) } } | Out-Null
Register-ObjectEvent -InputObject $desk -EventName ErrorDataReceived -MessageData $deskOutLocal -Action { if ($null -ne $EventArgs.Data) { [IO.File]::AppendAllText($Event.MessageData, 'stderr ' + $EventArgs.Data + "`n", (New-Object Text.UTF8Encoding $false)) } } | Out-Null
$desk.BeginOutputReadLine(); $desk.BeginErrorReadLine()
Wait-Desk '"t":"agents.end"' 120 'the first list' | Out-Null
Say "Muse's settings at the first list: $(Test-Path -LiteralPath (Join-Path $cfg 'settings.json'))"


function Start-Muse($label, $dir, $extra = '') {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
  $c = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$dir`" && `"$muse`" --provider echo --echo-delay-ms 5000 $extra" -WorkingDirectory $dir -PassThru
  $p = $null
  for ($i = 0; $i -lt 60 -and -not $p; $i++) { Start-Sleep 1; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId -and $_.CommandLine -match '--provider' } | Select-Object -First 1; if ($m) { $p = $m.ProcessId } }
  Say "start ${label}: console $($c.Id), agent $p"
  $script:musePid = $p
  Start-Sleep 8
  for ($i = 1; $i -le 8; $i++) {
    $f = Join-Path $out 'probe.txt'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $p -Do read -Out $f | Out-Null
    if (Select-String -LiteralPath $f -Pattern 'Do you trust' -Quiet) { Keys "trust-$label-$i" '1'; Start-Sleep 3; continue }
    if (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet) { Vk 'enter'; Start-Sleep 3; continue }
    break
  }
  return @{ console = $c.Id; agent = $p }
}
function Use($m) { $script:musePid = $m.agent }

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Front {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static uint Pid() { uint p; GetWindowThreadProcessId(GetForegroundWindow(), out p); return p; }
}
'@
function Front($label) { $p = [Front]::Pid(); $n = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName; Say "front $label : $n ($p)"; $n }
function Taps($label, $name) {
  $np = Start-Process notepad -PassThru; Start-Sleep 3
  Front "$label before the tap" | Out-Null
  $from = Mark
  $r = @(Muse-Rows); $i = $null
  Desk 'list'; Start-Sleep -Milliseconds 600
  $rows = (DeskLines | Where-Object { $_ -match '^\d+ rows ' } | Select-Object -Last 1)
  $list = @(($rows -replace '^\d+ rows ', '') | ConvertFrom-Json)
  for ($k = 0; $k -lt $list.Count; $k++) { if ($list[$k].engine -eq 'muse' -and $list[$k].name -eq $name) { $i = $k } }
  Say "$label row $i : host $($list[$i].host)"
  Desk "tap $i"; Start-Sleep 4
  Front "$label after the tap" | Out-Null
  DeskLines | Select-Object -Skip $from | Where-Object { $_ -match '\[device\] (raise|open)|cable: |"t":"toast"|agent.open' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" }
  Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 1
}

Say "Windows Terminal here: $([bool](Get-Command wt.exe -ErrorAction SilentlyContinue)); foreground lock timeout and session:"
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Lock { [DllImport("user32.dll")] public static extern bool SystemParametersInfoW(uint a, uint b, out uint c, uint d);
  [DllImport("user32.dll", EntryPoint="SystemParametersInfoW", SetLastError=true)] public static extern bool Put(uint a, uint b, IntPtr v, uint d);
  public static uint Timeout() { uint v; SystemParametersInfoW(0x2000, 0, out v, 0); return v; } }
'@
Say "lock timeout $([Lock]::Timeout()) ms, session $((Get-Process -Id $PID).SessionId)"
# The runner's own value never lets go; a person's Windows has 200000.
$put = [Lock]::Put(0x2001, 0, [IntPtr]200000, 0); Say "lock timeout set to Windows' own: $put, now $([Lock]::Timeout()) ms"

Say '1) Muse in a console window of its own: a tap from the dial'
$A = Start-Muse 'console' (Join-Path $t 'tapwork')
Start-Sleep 5
Taps 'console' 'tapwork'
Say '2) the helper asked straight, from this background script, for that console window'
$np = Start-Process notepad -PassThru; Start-Sleep 3
Front 'before the straight raise' | Out-Null
$word = & $hp raise --pid $A.console; Say "helper raise --pid console: '$word'"
Start-Sleep 1; Front 'after the straight raise' | Out-Null
Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue
$wt = Get-ChildItem -Path (Join-Path $env:RUNNER_TEMP 'wt') -Recurse -Filter 'WindowsTerminal.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
Say "a Windows Terminal unpacked: $([bool]$wt)"
if ($wt) {
  Say '3) Muse in Windows Terminal'
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt 90 -and -not ((Test-Path -LiteralPath (Join-Path $cfg 'settings.json')) -and (Select-String -LiteralPath (Join-Path $cfg 'settings.json') -Pattern 'harness-muse-hook' -Quiet))) { Start-Sleep 1 }
  Say "hooks in the settings after $([int]$sw.Elapsed.TotalSeconds) s: $([bool](Select-String -LiteralPath (Join-Path $cfg 'settings.json') -Pattern 'harness-muse-hook' -Quiet -ErrorAction SilentlyContinue))"
  $dir = Join-Path $t 'wtwork'; New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
  Start-Process -FilePath $wt.FullName -ArgumentList '-d', "`"$dir`"", 'cmd', '/k', "`"$muse`" --provider echo" | Out-Null
  Start-Sleep 15
  $script:musePid = (Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId } | Select-Object -First 1).ProcessId
  Say "agent in the terminal: $($script:musePid); terminals: $(@(Get-Process WindowsTerminal -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) window $($_.MainWindowHandle)" }) -join ', ')"
  for ($i = 1; $i -le 4; $i++) {
    $f = Join-Path $out 'probe.txt'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
    if (Select-String -LiteralPath $f -Pattern 'Do you trust' -Quiet) { Keys "trust-wt-$i" '1'; Start-Sleep 3; continue }
    if (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet) { Vk 'enter'; Start-Sleep 3; continue }
    break
  }
  Start-Sleep 5
  Taps 'terminal, never prompted' 'wtwork'
  Keys 'wt-first' 'hello there' -Enter
  Start-Sleep 15
  Taps 'terminal, after its first prompt' 'wtwork'
  $np = Start-Process notepad -PassThru; Start-Sleep 3
  $word = & $hp raise --exe WindowsTerminal.exe; Say "helper raise --exe WindowsTerminal.exe: '$word'"
  Start-Sleep 1; Front 'after the straight raise of the terminal' | Out-Null
  Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue
}
Say '4) a control: the same raise with the lock timeout at 0'
$put = [Lock]::Put(0x2001, 0, [IntPtr]0, 0); Say "lock timeout set to 0: $put, now $([Lock]::Timeout()) ms"
$np = Start-Process notepad -PassThru; Start-Sleep 3
Front 'before the control' | Out-Null
$word = & $hp raise --pid $A.console; Say "helper raise --pid console: '$word'"
if ($wt) { $word = & $hp raise --exe WindowsTerminal.exe; Say "helper raise --exe WindowsTerminal.exe: '$word'" }
Start-Sleep 1; Front 'after the control' | Out-Null
Stop-Process -Id $np.Id -Force -ErrorAction SilentlyContinue
Desk 'quit'
$desk.WaitForExit(60000) | Out-Null
