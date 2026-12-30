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

function Intents { $n = 0; foreach ($r in @(Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue)) { $fs = New-Object IO.FileStream($r.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $x = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close(); $n += ([regex]::Matches($x, 'runtime.user_intent.accepted')).Count }; $n }
function Start-Model-Muse($label, $dir, $flags = '--approval-judge off') {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
  $c = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$dir`" && set META_API_KEY=made-up&& `"$muse`" --provider meta --model stand-in --base-url http://127.0.0.1:8098/v1 $flags" -WorkingDirectory $dir -PassThru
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
# While a permission or a question stands: four kinds of words from the dial, each told, nothing typed or chosen.
function Standing($label, $name) {
  Screen "$label-open"
  Copy-Item (Join-Path $out "screen-$label-open.codes.txt") (Join-Path $out "codes-$label-open.txt") -ErrorAction SilentlyContinue
  $i0 = Intents
  $k = 0
  foreach ($w in @('a short message', 'Yes', '1', 'ends with a line break<NL>')) {
    $k++
    $from = Mark
    Desk "vname $name $label-$k $w"
    Wait-Desk ('"uploadId":"' + "$label-$k" + '"') 15 "the dial told ($label $w)" $from | Out-Null
    Start-Sleep 2
    DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'voice\.|toast|\[device\] muse|notice' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" }
    Screen "$label-after-$k"
  }
  Say "$label : prompts accepted while it stood: $((Intents) - $i0)"
  Say "$label : closed by Esc"
  Vk 'esc'; Start-Sleep 3
  Screen "$label-closed"
  Watch-Screen "$label-closed" 60
  Start-Sleep 6
  Say "$label : prompts accepted after it closed: $((Intents) - $i0)"
  Screen "$label-later"
}

function Vim-Case($label, $m, $name) {
  Use $m; Wait-Idle "$label-vim"
  Keys "$label-vim" '/vim' -Enter
  Start-Sleep 2
  Keys "$label-turn" 'one turn in vim' -Enter
  Watch-Screen "$label-turn" 60
  Wait-Idle "$label-normal"
  Vk 'esc'; Start-Sleep 1
  Screen "$label-normal"
  Copy-Item (Join-Path $out "screen-$label-normal.codes.txt") (Join-Path $out "codes-$label-normal.txt") -ErrorAction SilentlyContinue
  $f = Join-Path $out 'probe.txt'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  $status = Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -match ' · ' } | Select-Object -Last 1
  Say "$label status row: '$status' ; NORMAL shown: $($status -match 'NORMAL')"
  $from = Mark
  Desk "vname $name $label-v words in vim normal mode"
  Wait-Desk ('"uploadId":"' + "$label-v" + '"') 15 "the dial told ($label vim normal)" $from | Out-Null
  Start-Sleep 3
  DeskLines | Select-Object -Skip $from | Where-Object { $_ -match "$label-v|\[device\] muse|toast" } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" }
  Screen "$label-after"
  Say "$label typed in normal mode: $(Prompts 'words in vim normal mode')"
}

$md = Join-Path $t 'model'
function Start-Model($file) {
  New-Item -ItemType Directory -Force -Path $md | Out-Null
  Copy-Item "$here\$file" (Join-Path $md $file) -Force
  $p = Start-Process -FilePath (Get-Command python).Source -ArgumentList $file -WorkingDirectory $md -PassThru -WindowStyle Hidden
  Start-Sleep 3
  try { Say "model $file answers: $((Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8098/v1/models).Content)" } catch { Say "model: $_" }
  $p
}
function Stop-Model($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 2; Remove-Item -LiteralPath (Join-Path $t 'model\req.log') -ErrorAction SilentlyContinue }
function First($m, $name, $label) {
  Use $m; $from = Mark
  Keys "$label-first" 'hello there' -Enter
  Wait-Desk ('"t":"agent".*"name":"' + $name.Substring(0, [Math]::Min(20, $name.Length))) 30 "$label listed" $from | Out-Null
  Watch-Screen "$label-first" 60
}
# A spoken message after the screen comes to rest: wanted typed once.
function After($label, $name, $words) {
  Wait-Idle $label
  Screen "$label-before"
  Copy-Item (Join-Path $out "screen-$label-before.codes.txt") (Join-Path $out "codes-$label-before.txt") -ErrorAction SilentlyContinue
  Voice $label "u-$label" $words 15 $name
  Watch-Screen "$label-words" 60
  Say "$label typed: $(Prompts $words) (wanted 1)"
}

Say '1) real work with --yolo, a message after each answer'
$py = Start-Model 'model-work.py'
$Y = Start-Model-Muse 'Y' (Join-Path $t 'worky') '--yolo'
First $Y 'worky' 'y'
$k = 0
foreach ($p in @(
  'do: bash {"command":"cmd /c dir","description":"Running a list"} ',
  'do: write_file {"path":"n1.ts","content":"alpha"} ',
  'do: read_file {"path":"n1.ts"} say table ',
  'do: edit_file {"path":"n1.ts","find":"alpha","replace":"beta"} say code ',
  'do: write_todos {"todos":[{"text":"One","status":"completed"}]} say bullets ')) {
  $k++
  Use $Y; Wait-Idle "work-$k"
  Keys "work-$k" $p -Enter
  Watch-Screen "work-$k" 60
  After "work$k" 'worky' "spoken after work $k"
}
Stop-Process -Id $Y.agent -Force -ErrorAction SilentlyContinue
Stop-Model $py

Say '2) after a permission, a question, a list (earlier stand-in, default mode)'
$py = Start-Model 'model.py'
$P = Start-Model-Muse 'P' (Join-Path $t 'work')
First $P 'work' 'p'
Use $P; Wait-Idle 'perm'
Keys 'perm' 'permission please' -Enter
Start-Sleep 8; Screen 'perm-open'
Vk 'esc'; Start-Sleep 2
After 'after-perm' 'work' 'spoken after a declined permission'
Use $P; Wait-Idle 'question'
Keys 'question' 'question please' -Enter
Start-Sleep 8; Screen 'question-open'
Vk 'esc'; Start-Sleep 2
After 'after-question' 'work' 'spoken after a closed question'
Use $P; Wait-Idle 'list'
Keys 'list' 'list please' -Enter
Watch-Screen 'list' 60
After 'after-list' 'work' 'spoken after a numbered list'

Say '3) 600 letters, the same recording twice, a draft'
Use $P; Wait-Idle 'six-hundred'
$l600 = 'six hundred ' + ('longer words ' * 50); $l600 = $l600.Substring(0, 600)
$from = Mark; $at = Ms
Desk "vname work n-3 $l600"
$st = Wait-Desk '"t":"turn.started"' 60 'the 600 turn started' $from
if ($st) { Say "600 letters: turn.started $([long]($st -split ' ')[0] - $at) ms after the words were sent" }
DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'n-3|\[device\] muse' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(200, $_.Length)))" }
Watch-Screen 'six-hundred' 90
Say "600 typed whole: $(Prompts $l600)"
Wait-Idle 'twice'
Voice 'twice-1' 'n-4' 'the same recording twice' 15 'work'
Watch-Screen 'twice' 60
Voice 'twice-2' 'n-4' 'the same recording twice' 15 'work'
Say "twice typed: $(Prompts 'the same recording twice') (wanted 1)"
Wait-Idle 'draft'
Keys 'draft' 'a draft standing here'
Start-Sleep 1
Voice 'draft' 'n-5' 'words over a draft' 15 'work'
Screen 'draft'
Say "draft typed: $(Prompts 'words over a draft') (wanted 0)"
Clear-Box; Start-Sleep 1

Say '4) the permission open: four kinds of words, nothing typed'
Use $P; Wait-Idle 'perm2'
Keys 'perm2' 'permission please' -Enter
Start-Sleep 8
Standing 'perm2' 'work'

Say '4) vim in both folders'
Vim-Case 'short' $P 'work'
$longName = 'a-folder-with-a-name-so-long-that-the-status-row-has-no-room-left-for-the-mode-at-its-right-end-x'
$Q = Start-Model-Muse 'Q' (Join-Path $t $longName)
First $Q $longName 'q'
Vim-Case 'long' $Q $longName

Say '3) the kill mid-words'
$K = Start-Model-Muse 'K' (Join-Path $t 'workk')
First $K 'workk' 'k'
Use $K; Wait-Idle 'kill'
Screen 'kill-before'
$long = 'killed in the middle ' + ('of these words ' * 40); $long = $long.Substring(0, 600)
$from = Mark
Desk "vname workk w-k $long"
Start-Sleep -Milliseconds 1300
Stop-Process -Id $K.agent -Force
Say "K killed at $(Ms)"
Start-Sleep 6
Read-Pid 'k-console-after-kill' $K.console
DeskLines | Select-Object -Skip $from | Where-Object { $_ -match 'w-k|\[device\] muse|"t":"toast"' } | ForEach-Object { Write-Host "  $($_.Substring(0, [Math]::Min(300, $_.Length)))" }
Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $K.console } | ForEach-Object { Write-Host "  child of K's console: $($_.Name) $($_.ProcessId)" }

Stop-Process -Id $py.Id -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath (Join-Path $md 'req.log') -ErrorAction SilentlyContinue
Desk 'quit'
$desk.WaitForExit(60000) | Out-Null
Say 'the desk log'
DeskLines | Where-Object { $_ -notmatch '"t":"(ping|pong|welcome|turn.activity)"' } | ForEach-Object { Write-Host $_.Substring(0, [Math]::Min(400, $_.Length)) }
