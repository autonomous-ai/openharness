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
$check = Join-Path $env:USERPROFILE 'Données é\hc'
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
$psi.Arguments = "`"$cli\node_modules\tsx\dist\cli.mjs`" `"$cli\scripts\windows-dial-e2e\way-desk.mts`" --commands `"$cmds`" --port 18600 --own `"$check`""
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
function Log-Of($m) {
  $o = Get-CimInstance Win32_Process -Filter "ProcessId=$($m.agent)"
  Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
}
function Kinds-Since($file, $from) {
  $fs = New-Object IO.FileStream($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
  $text = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close()
  $lines = $text -split "`n" | Where-Object { $_ }
  $lines | Select-Object -Skip $from | ForEach-Object { if ($_ -match '"recorded_at":(\d+).*?"payload_type":"([a-z_.0-9]+)"') { "  $([long]$Matches[1] / 1000) $($Matches[2])" } elseif ($_ -match '^\{"retained_frame":"([a-z_]+)"') { "  frame $($Matches[1])" } }
  return $lines.Count
}
function Lines-Of($file) { $fs = New-Object IO.FileStream($file, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $t = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close(); @($t -split "`n" | Where-Object { $_ }).Count }
function Read-Pid($label, $target) { $f = Join-Path $out "screen-$label.txt"; & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $target -Do read -Out $f | Out-Null; Say "screen $label (pid $target)"; if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -notmatch '^\s*$' } | ForEach-Object { Write-Host $_ } } }

Say "4) the daemon's folders under $check"
$hookFile = Get-ChildItem -Path $check -Recurse -Filter 'harness-muse-hook.cmd' -ErrorAction SilentlyContinue | Select-Object -First 1
Say "hook file: $($hookFile.FullName)"
if ($hookFile) { Write-Host ([IO.File]::ReadAllText($hookFile.FullName)); & icacls $hookFile.FullName 2>&1 | ForEach-Object { Write-Host $_ } }
Get-Content -LiteralPath (Join-Path $cfg 'settings.json') -Encoding UTF8 | Select-String 'harness-muse-hook' | ForEach-Object { Write-Host $_.Line.Substring(0, [Math]::Min(400, $_.Line.Length)) }

$A = Start-Muse 'A' (Join-Path $t 'work')
Use $A; $from = Mark
Keys 'a-first' 'the first prompt of A' -Enter
Wait-Desk '"t":"agent".*"name":"work"' 20 'A listed' $from | Out-Null
DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'paneless muse' } | ForEach-Object { Write-Host "  $_" }
Watch-Screen 'a-first' 60
$B = Start-Muse 'B' (Join-Path $t 'work2')
Use $B; $from = Mark
Keys 'b-first' 'the first prompt of B' -Enter
Wait-Desk '"t":"agent".*"name":"work2"' 20 'B listed' $from | Out-Null
Watch-Screen 'b-first' 60

Say 'two side by side: words to each'
Use $A; Wait-Idle 'to-a'
Voice 'to-A' 'w-a' 'words for the first one' 15 'work'
Use $B; Wait-Idle 'to-b'
Voice 'to-B' 'w-b' 'words for the second one' 15 'work2'
Use $A; Watch-Screen 'a-after' 60; Screen 'a-after'
Use $B; Watch-Screen 'b-after' 60; Screen 'b-after'
foreach ($r in @(Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl')) { $fs = New-Object IO.FileStream($r.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $x = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close(); Say "log $($r.Directory.Name): first one $(([regex]::Matches($x, 'user_intent.accepted[^\n]*words for the first one')).Count), second one $(([regex]::Matches($x, 'user_intent.accepted[^\n]*words for the second one')).Count), workspace $(if ($x -match 'workspace_root":"([^"]+)"') { $Matches[1] })" }


Say 'after an ordinary answer, after a numbered one, 600 letters timed, the same recording twice, a draft, Double checking'
Use $A; Wait-Idle 'ordinary'
Keys 'ordinary' 'an ordinary prompt' -Enter
Watch-Screen 'ordinary' 60
Voice 'after-ordinary' 'n-1' 'words after an ordinary answer' 15 'work'
Watch-Screen 'after-ordinary' 60
Say "typed: $(Prompts 'words after an ordinary answer')"
Wait-Idle 'numbered'
Keys 'numbered' '  1. Open the file  3 files' -Enter
Watch-Screen 'numbered' 60
Screen 'numbered'
Voice 'after-numbered' 'n-2' 'words after a numbered answer' 15 'work'
Watch-Screen 'after-numbered' 60
Screen 'after-numbered'
Say "typed: $(Prompts 'words after a numbered answer')"
Wait-Idle 'six-hundred'
$l600 = 'six hundred ' + ('longer words ' * 50); $l600 = $l600.Substring(0, 600)
$from = Mark; $at = Ms
Desk "vname work n-3 $l600"
$st = Wait-Desk '"t":"turn.started"' 60 'the 600 turn started' $from
if ($st) { Say "600 letters: turn.started $([long]($st -split ' ')[0] - $at) ms after the words were sent" }
DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'n-3|\[device\] muse' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(200, $_.Length)))" }
Watch-Screen 'six-hundred' 90
Say "typed whole: $(Prompts $l600)"
Wait-Idle 'twice'
Voice 'twice-1' 'n-4' 'the same recording twice' 15 'work'
Watch-Screen 'twice' 60
Voice 'twice-2' 'n-4' 'the same recording twice' 15 'work'
Say "typed: $(Prompts 'the same recording twice')"
Wait-Idle 'draft'
Keys 'draft' 'a draft standing here'
Start-Sleep 1
Voice 'draft' 'n-5' 'words over a draft' 15 'work'
Screen 'draft'
Say "typed: $(Prompts 'words over a draft')"
Clear-Box; Start-Sleep 1
Wait-Idle 'dc'
Keys 'dc' 'a turn to be double checked' -Enter
$sw = [Diagnostics.Stopwatch]::StartNew(); while ($sw.Elapsed.TotalSeconds -lt 30 -and (Busy) -notmatch 'Double checking') { Start-Sleep -Milliseconds 200 }
Voice 'double-checking' 'n-6' 'words while it double checks' 15 'work'
Watch-Screen 'dc' 90
Start-Sleep 8; Watch-Screen 'dc-queued' 60
Say "typed: $(Prompts 'words while it double checks')"


Say "the 'Ask me' mode from /permissions"
Use $A; Wait-Idle 'permissions'
Keys 'permissions' '/permissions' -Enter
Start-Sleep 3
Screen 'permissions-picker'
for ($i = 0; $i -lt 8; $i++) {
  $f = Join-Path $out 'probe.txt'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  $hit = Select-String -LiteralPath $f -Pattern '^\s*(>|›|❯|▸|→).*Ask me' | Select-Object -First 1
  if ($hit) { Say "chosen row: $($hit.Line.Trim())"; Vk 'enter'; break }
  Vk 'down'; Start-Sleep -Milliseconds 500
}
Start-Sleep 3
Screen 'ask-me'
$f = Join-Path $out 'probe.txt'
& powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
$status = Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -match ' · ' } | Select-Object -Last 1
Say "status row in Ask me: '$status' ; last word: $(($status.Trim() -split '\s+')[-1])"
Voice 'ask-me' 'p-1' 'words in ask me mode' 15 'work'
Watch-Screen 'ask-me' 60
Say "typed: $(Prompts 'words in ask me mode')"
Say 'can a permission show in Ask me? a file write by the agent and a ! command'
Wait-Idle 'perm'
Keys 'perm-bang' '!echo asked' -Enter
Start-Sleep 4
Screen 'perm-bang'
Vk 'esc'; Start-Sleep 1
Wait-Idle 'perm2'
Keys 'perm-write' 'write a file named x.txt' -Enter
Start-Sleep 8
Screen 'perm-write'
Vk 'esc'; Start-Sleep 1

Say '2) /compact on A, and words during it'
Use $A; Wait-Idle 'compact'
$logA = (Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' | Where-Object { (Lines-Of $_.FullName) -gt 0 } | ForEach-Object { $fs = New-Object IO.FileStream($_.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $x = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close(); if ($x -match 'D:\\\\a\\\\_temp\\\\way\\\\work"') { $_ } } | Select-Object -First 1).FullName
$n0 = Lines-Of $logA
Say "compact at $(Ms), A's log $logA has $n0 lines"
Keys 'compact' '/compact' -Enter
Start-Sleep -Milliseconds 700
Screen 'compact-0.7s'
Voice 'during-compact' 'w-c' 'words during compact' 15 'work'
Watch-Screen 'compact' 90
Screen 'compact-after'
Say "A's log after /compact (recorded_at s, kind):"
Kinds-Since $logA $n0 | Out-Null
Kinds-Since $logA $n0 | Select-Object -SkipLast 1 | ForEach-Object { Write-Host $_ }
Say "typed 'words during compact': $(Prompts 'words during compact')"

Say "5b) a screen of its own over A's box: the /resume picker, then the transcript (ctrl+t)"
Use $A; Wait-Idle 'prog'
Keys 'picker' '/resume' -Enter
Start-Sleep 3
Screen 'picker'
Voice 'during-picker' 'w-p' 'words while a picker has the screen' 15 'work'
Start-Sleep 3
Screen 'picker-after'
Vk 'esc'; Start-Sleep 2
Screen 'picker-closed'
Say "typed: $(Prompts 'words while a picker has the screen')"

Say "6b) 'muse resume <A's id>' in a third console while A has it open"
$idA = Split-Path (Split-Path $logA) -Leaf
$beforeC = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
$wc = Join-Path $t 'work'
$C = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$wc`" && `"$muse`" resume $idA --provider echo" -WorkingDirectory $wc -PassThru
Start-Sleep 15
$cp = (Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $beforeC -notcontains $_.ProcessId -and $_.CommandLine -match 'resume' } | Select-Object -First 1).ProcessId
Say "third console $($C.Id), its agent $cp"
if ($cp) { Read-Pid 'resume-third' $cp } else { Read-Pid 'resume-third-console' $C.Id }
$rows = @(Muse-Rows); Say "muse rows now: $($rows.Count) :: $(($rows | ForEach-Object { $_.name + '/' + $_.id }) -join ', ')"
if ($cp) { Stop-Process -Id $cp -Force -ErrorAction SilentlyContinue }

Say '5a) B killed between the words and Enter'
Use $B; Wait-Idle 'kill'
$long = 'killed in the middle ' + ('of these words ' * 40); $long = $long.Substring(0, 600)
$from = Mark
Desk "vname work2 w-k $long"
Start-Sleep -Milliseconds 1300
$killAt = Ms
Stop-Process -Id $B.agent -Force
Say "B killed at $killAt"
Start-Sleep 6
Read-Pid 'b-console-after-kill' $B.console
DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'w-k|\[device\] muse|paneless|"t":"toast"' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" }
Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $B.console } | ForEach-Object { Write-Host "  child of B's console: $($_.Name) $($_.ProcessId) :: $($_.CommandLine)" }

Desk 'quit'
$desk.WaitForExit(60000) | Out-Null
Say 'the desk log'
DeskLines | Where-Object { $_ -notmatch '"t":"(ping|pong|welcome|turn.activity)"' } | ForEach-Object { Write-Host $_.Substring(0, [Math]::Min(400, $_.Length)) }
