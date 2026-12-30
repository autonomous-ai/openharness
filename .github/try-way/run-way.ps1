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
function Voice($label, $uploadId, $words, $wait = 15) {
  $row = Muse-Row
  if ($null -eq $row) { Say "voice ${label}: no muse row"; return }
  $from = Mark
  Desk "voice $row $uploadId $words"
  $told = Wait-Desk ('"uploadId":"' + $uploadId + '"') $wait "the dial told ($label)" $from
  Start-Sleep 3
  DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'voice\.|turn\.|"t":"(summary|toast|notice)"|\[device\] muse|\[hooks\] paneless muse' } | ForEach-Object { Write-Host "  $_" }
  Say "voice ${label}: prompts holding the words now: $(Prompts $words)"
}

Say 'install the console agent'
irm https://dev.meta.ai/install.ps1 | iex
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version; $env:PROCESSOR_ARCHITECTURE
& $hp version
& $muse sandbox windows setup 2>&1 | Select-Object -Last 1
New-Item -ItemType Directory -Force -Path $cfg | Out-Null
$own = "{`n    `"schema_version`":   1`n}`n"
[IO.File]::WriteAllText((Join-Path $cfg 'settings.json'), $own, $utf8)
$ownHash = (Get-FileHash (Join-Path $cfg 'settings.json')).Hash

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
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 60 -and -not (Select-String -LiteralPath (Join-Path $cfg 'settings.json') -Pattern 'hooks' -Quiet)) { Start-Sleep -Milliseconds 200 }
Say "hooks in the settings after $([int]$sw.Elapsed.TotalSeconds) s:"
Get-Content -LiteralPath (Join-Path $cfg 'settings.json') -Encoding UTF8 | ForEach-Object { Write-Host $_ }
$hookFile = Get-ChildItem -Path $check -Recurse -Filter 'harness-muse-hook.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
Say "hook file: $($hookFile.FullName)"
if ($hookFile) {
  Write-Host ([IO.File]::ReadAllText($hookFile.FullName))
  Say '8) icacls of the hook file and its folder'
  & icacls $hookFile.FullName 2>&1 | ForEach-Object { Write-Host $_ }
  & icacls $hookFile.DirectoryName 2>&1 | ForEach-Object { Write-Host $_ }
  & icacls $check 2>&1 | ForEach-Object { Write-Host $_ }
}

Say 'the console agent in a console of its own'
$w = Join-Path $t 'work'; New-Item -ItemType Directory -Force -Path $w | Out-Null
$before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
$con = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$w`" && `"$muse`" --provider echo --echo-delay-ms 5000" -WorkingDirectory $w -PassThru
$script:musePid = $null
for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) { Start-Sleep 1; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId } | Select-Object -First 1; if ($m) { $script:musePid = $m.ProcessId } }
Say "console $($con.Id), agent $script:musePid"
Start-Sleep 8
for ($i = 1; $i -le 8; $i++) {
  $f = Join-Path $out 'probe.txt'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  if (Select-String -LiteralPath $f -Pattern 'Do you trust' -Quiet) { Keys "trust-$i" '1'; Start-Sleep 3; continue }
  if (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet) { Vk 'enter'; Start-Sleep 3; continue }
  break
}
Screen 'open'

Say '5a) before the first prompt'
Start-Sleep 3
$r = Muse-Row; Say "row before any prompt: $r"
Voice 'before-first-prompt' 'v-before' 'lời nói trước lời nhắc đầu tiên'

Say '1) the first prompt; listed within 2 s?'
$from = Mark
Keys 'first' 'the first prompt of the way' -Enter
$enterAt = Ms
$listed = Wait-Desk '"t":"agent".*"engine":"muse"' 20 'the agent listed' $from
if ($listed) { Say "listed $([long]($listed -split ' ')[0] - $enterAt) ms after Enter" }
Route-Facts 'after the first prompt'
Say '2) it works, then is done when the screen is at rest'
Wait-Desk '"t":"turn.started"' 20 'turn.started' $from | Out-Null
Watch-Screen 'first' 60
Wait-Desk '"t":"turn.done"' 30 'turn.done' $from | Out-Null
Say "the screen at rest at $(Ms)"
Screen 'after-first'

Say '3) spoken words, Vietnamese, as its next prompt, once'
Voice 'vietnamese' 'v-1' 'Xin chào, đây là lời nói tiếng Việt có dấu: ệ ữ đ.'
Watch-Screen 'after-voice-1' 60
Screen 'after-voice-1'
Say "prompts holding the Vietnamese words: $(Prompts 'đây là lời nói tiếng Việt')"

Say '3b) right after an answer'
$from = Mark
Keys 'answer' 'a prompt whose answer comes first' -Enter
Wait-Desk '"t":"turn.done"' 60 'turn.done' $from | Out-Null
Voice 'right-after-answer' 'v-2' 'words right after an answer'
Watch-Screen 'after-voice-2' 60
Say "prompts holding them: $(Prompts 'words right after an answer')"

Say '4) the same uploadId twice'
Voice 'same-id-1' 'v-3' 'the same upload twice'
Watch-Screen 'after-v3a' 60
Voice 'same-id-2' 'v-3' 'the same upload twice'
Watch-Screen 'after-v3b' 30
Say "prompts holding them: $(Prompts 'the same upload twice')"

Say '3c) 300 and 600 letters'
Wait-Idle 'long-300'
$l300 = 'three hundred ' + ('long words ' * 30); $l300 = $l300.Substring(0, 300)
Voice 'long-300' 'v-11' $l300
Watch-Screen 'after-300' 90
Say "prompts holding the 300: $(Prompts $l300.Substring(0, 40))"
Wait-Idle 'long-600'
$l600 = 'six hundred ' + ('longer words ' * 50); $l600 = $l600.Substring(0, 600)
Voice 'long-600' 'v-12' $l600
Watch-Screen 'after-600' 90
Say "prompts holding the 600: $(Prompts $l600.Substring(0, 40))"
Screen 'after-600'

Say "5e) a '!' command running"
Wait-Idle 'ping'
Keys 'ping' '!ping -n 5 127.0.0.1' -Enter
Start-Sleep 1
Screen 'ping'
Voice 'during-ping' 'v-9' 'words while a command runs'
Screen 'ping-after-voice'
Start-Sleep 6
Say "prompts holding them: $(Prompts 'words while a command runs')"

Say '5b) with a draft'
Wait-Idle 'draft'
Keys 'draft' 'a draft standing here'
Start-Sleep 1
Voice 'draft' 'v-4' 'words over a draft'
Screen 'draft'
Say "prompts holding them: $(Prompts 'words over a draft')"
Clear-Box; Start-Sleep 1

Say '5c) in a turn'
Keys 'turn' 'a turn that runs a while' -Enter
Start-Sleep 1
Voice 'in-a-turn' 'v-5' 'words during a turn'
Watch-Screen 'turn' 90
Start-Sleep 8; Watch-Screen 'turn-queued' 60
Say "prompts holding them: $(Prompts 'words during a turn')"

Say '5c2) on the Double checking screen'
Keys 'dc' 'a turn to be double checked' -Enter
$sw = [Diagnostics.Stopwatch]::StartNew(); while ($sw.Elapsed.TotalSeconds -lt 30 -and (Busy) -notmatch 'Double checking') { Start-Sleep -Milliseconds 200 }
Screen 'double-checking'
Voice 'double-checking' 'v-6' 'words while it double checks'
Watch-Screen 'dc' 90
Start-Sleep 8; Watch-Screen 'dc-queued' 60
Say "prompts holding them: $(Prompts 'words while it double checks')"

Say '5d) after /clear'
Wait-Idle 'clear'
$oldLog = Record
$from = Mark
Keys 'clear' '/clear' -Enter
Start-Sleep 4
Screen 'after-clear'
Voice 'after-clear' 'v-7' 'words after clear'
Start-Sleep 3
Say "prompts holding them: $(Prompts 'words after clear')"

Route-Facts 'after /clear'
Wait-Idle 'resume'
$oldId = Split-Path (Split-Path $oldLog.FullName) -Leaf
Say "/resume $oldId"
Keys 'resume' "/resume $oldId" -Enter
Start-Sleep 6
Screen 'after-resume'
Route-Facts 'after /resume'
$rows = @(Muse-Rows); Say "muse rows after /resume: $($rows.Count) :: $(($rows | ForEach-Object { $_.id }) -join ', ')"
Voice 'after-resume' 'v-10' 'words after resume'
Watch-Screen 'after-resume' 60
Say "prompts holding them: $(Prompts 'words after resume'); in the resumed log: $(if ($oldLog) { ((Get-Content -LiteralPath $oldLog.FullName -Encoding UTF8 -ErrorAction SilentlyContinue) -match 'words after resume').Count })"

Say 'a tap: its window named'
$row = Muse-Row
$from = Mark
Desk "tap $row"
Start-Sleep 4
DeskLines | Select-Object -Skip $from | Where-Object { $_ -notmatch '"t":"(ping|welcome)"' } | ForEach-Object { Write-Host "  $_" }
Desk 'list'; Start-Sleep 1
DeskLines | Where-Object { $_ -match '^\d+ rows ' } | Select-Object -Last 1 | ForEach-Object { Write-Host "  $_" }
DeskLines | Where-Object { $_ -match '"t":"apps"' } | Select-Object -Last 1 | ForEach-Object { Write-Host "  $_" }

Say '6) quit: gone?'
$from = Mark
Keys 'exit' '/exit' -Enter
Start-Sleep 5
$alive = Get-Process -Id $script:musePid -ErrorAction SilentlyContinue
Say "agent still running after /exit: $([bool]$alive)"
if ($alive) { Vk 'esc'; Stop-Process -Id $script:musePid -Force; Say 'ended by Stop-Process' }
$goneAt = Ms
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 60) {
  $l = DeskLines | Select-Object -Skip $from
  $b = ($l | Where-Object { $_ -match '"t":"agents.begin"' } | Select-Object -Last 1)
  if ($b) { $i = [array]::LastIndexOf($l, $b); $rest = $l[$i..($l.Count - 1)]; if (($rest -match '"t":"agents.end"') -and -not ($rest -match '"engine":"muse"')) { Say "gone from the list $(Ms - $goneAt) ms after the process ended"; break } }
  Start-Sleep -Milliseconds 200
}

Say '7) harness uninstall'
Desk 'harness uninstall --yes'
Wait-Desk 'harness exit' 180 'uninstall' | Out-Null
Start-Sleep 2
$after = Join-Path $cfg 'settings.json'
Say "settings as before: $(((Get-FileHash $after).Hash) -eq $ownHash)"
Get-Content -LiteralPath $after -Encoding UTF8 | ForEach-Object { Write-Host $_ }
Say "hook file still there: $(if ($hookFile) { Test-Path -LiteralPath $hookFile.FullName } else { 'none was made' })"

Desk 'quit'
$desk.WaitForExit(60000) | Out-Null
Say 'the desk log (dial messages, [device] / [hooks] / cable lines)'
DeskLines | Where-Object { $_ -notmatch '"t":"(ping|pong)"' } | ForEach-Object { Write-Host $_ }
