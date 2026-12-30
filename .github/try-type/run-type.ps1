# A console agent's input typed from another process by harness-pty type, against the real program, made-up words.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$hp = $args[0]
$t = Join-Path $env:RUNNER_TEMP 'ty'
$out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
$OutputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$data = Join-Path $env:USERPROFILE '.local\share\muse'
$script:noRecord = Join-Path $t 'none\session.jsonl'; New-Item -ItemType Directory -Force -Path (Split-Path $script:noRecord) | Out-Null; [IO.File]::WriteAllText($script:noRecord, "{}`n")
function Say($s) { Write-Output ((Get-Date).ToString('HH:mm:ss.fff') + " ---- $s") }
function Dump($label, $target = $script:musePid) {
  $f = Join-Path $out "screen-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $target -Do read -Out $f | Out-Null
  Say "screen $label"; if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -ne '' } | Where-Object { $_ -notmatch '^\s*$' } }
}
function Keys($label, $text, [switch]$Enter, $Form = 'auto', $Delay = 300) {
  $f = Join-Path $out "keys-$label.in"; [IO.File]::WriteAllText($f, $text, $utf8)
  $do = if ($Enter) { 'typeenter' } else { 'type' }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out "$f.result" -Form $Form -EnterDelayMs $Delay | Out-Null
  Say "keys $label (enter=$Enter, delay $Delay ms)"
}
function Vk($do) { & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -Out (Join-Path $out 'vk.result') | Out-Null }
# Waits until the screen shows no turn: no Working, Thinking, Double checking or Queued row (at most 90 s).
function Wait-Idle($label) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt 90) {
    $f = Join-Path $out 'probe.txt'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
    if (-not (Select-String -LiteralPath $f -Pattern 'Working|Thinking|Double checking|Queued|Hooks running' -Quiet)) { break }
    Start-Sleep -Milliseconds 500
  }
  Say "idle before $label after $([int]$sw.Elapsed.TotalSeconds) s"
}
function Record { Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 }
function Row($target) {
  $j = (& $hp ps --json --ancestors $target) -join "`n"
  $x = $j | ConvertFrom-Json
  $rows = @($x.rows)
  $rows | Where-Object { $_.pid -eq $target } | Select-Object -First 1
}
# One call of the helper: the process as ps --json gives it, the record and its length now unless told.
function Type-Words($label, $words, $id, $target = $script:musePid, $lengthDelta = 0, $record = $null) {
  $row = Row $target
  if (-not $row) { Say "helper ${label}: no ps row for $target"; return }
  $rec = if ($record) { $record } else { $r = Record; if ($r) { $r.FullName } else { $script:noRecord } }
  $len = if (Test-Path -LiteralPath $rec) { (Get-Item -LiteralPath $rec).Length + $lengthDelta } else { 0 }
  $wr = if (Test-Path -LiteralPath $rec) { (Get-Item -LiteralPath $rec).LastWriteTimeUtc.ToFileTimeUtc() } else { 0 }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  # Started with pipes for stdin, stdout and stderr: the helper answers to a pipe alone.
  $psi = New-Object Diagnostics.ProcessStartInfo $hp
  $psi.Arguments = "type --pid $($row.pid) --start $($row.startMarker) --exe $($row.executable) --id $id --record `"$rec`" --length $len --written w:$wr"
  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = $utf8; $psi.StandardErrorEncoding = $utf8
  $proc = [Diagnostics.Process]::Start($psi)
  $bytes = $utf8.GetBytes($words); $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length); $proc.StandardInput.Close()
  $answer = $proc.StandardOutput.ReadToEnd().Trim(); $err = $proc.StandardError.ReadToEnd().Trim(); $proc.WaitForExit()
  $answer = $answer + $(if ($err) { " stderr: $err" } else { '' })
  $LASTEXITCODE = $proc.ExitCode
  Say "helper $label (len $len, $($words.Length) letters, id $id, exe $($row.executable)): $answer  [exit $LASTEXITCODE, $($sw.ElapsedMilliseconds) ms]"
}
function Start-Muse($label, $dir, $extra, $mode = '') {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
  $line = "cd /d `"$dir`" && " + $(if ($mode) { "$mode && " } else { '' }) + "`"$muse`" --provider echo $extra"
  $p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', $line -WorkingDirectory $dir -PassThru
  $script:musePid = $null
  for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) { Start-Sleep 1; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId } | Select-Object -First 1; if ($m) { $script:musePid = $m.ProcessId } }
  Write-Host ((Get-Date).ToString('HH:mm:ss.fff') + " ---- start ${label}: cmd $($p.Id), muse $script:musePid")
  Start-Sleep 8
  return $p.Id
}
function Past-Questions {
  for ($i = 1; $i -le 8; $i++) {
    $f = Join-Path $out 'probe.txt'
    & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
    if (Select-String -LiteralPath $f -Pattern 'Do you trust' -Quiet) { Keys "trust-$i" '1'; Start-Sleep 3; continue }
    if (Select-String -LiteralPath $f -Pattern 'Colors for' -Quiet) { Vk 'enter'; Start-Sleep 3; continue }
    Say "no question after $i looks"; break
  }
}

Say 'install'
irm https://dev.meta.ai/install.ps1 | iex
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version; $env:PROCESSOR_ARCHITECTURE
& $hp version
& $muse sandbox windows setup 2>&1 | Select-Object -Last 1
$env:XDG_CONFIG_HOME = Join-Path $t 'cfg'; New-Item -ItemType Directory -Force -Path "$env:XDG_CONFIG_HOME\muse" | Out-Null

# Each echo reply takes 10 s, so a turn can be caught running.
$cmd1 = Start-Muse 'main' (Join-Path $t 'w1') '--echo-delay-ms 10000'
Type-Words 'trust-question-open' 'words while a question stands' 'c-trust'
Past-Questions
Dump 'idle-before-any-prompt'
Type-Words 'no-record-yet' 'first words with no session record' 'c-norec'
Start-Sleep 14
Dump 'after-no-record'
Keys 'first' 'first words by keys' -Enter
Start-Sleep 14
Dump 'idle'

Wait-Idle 'whole-line'
Type-Words 'whole-line' 'a whole line from the helper' 'c1'
Start-Sleep 2
Dump 'whole-line-2s'
Start-Sleep 12
Dump 'whole-line-done'
Wait-Idle 'same-id-again'
Type-Words 'same-id-again' 'a whole line from the helper' 'c1'

Wait-Idle 'draft'
Keys 'draft' 'a draft standing'
Start-Sleep 1
Type-Words 'draft' 'words over a draft' 'c2'
Dump 'draft-after-helper'
Vk 'esc'; [IO.File]::WriteAllText((Join-Path $out 'b.in'), ('x' * 40), $utf8)
& powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do type -TextFile (Join-Path $out 'b.in') -Out (Join-Path $out 'b.result') -Form back | Out-Null
Start-Sleep 1

Wait-Idle 'slow'
Keys 'slow' 'a turn that runs ten seconds' -Enter
Start-Sleep 2
Type-Words 'turn-running' 'words during a turn' 'c3'
Dump 'turn-running-after-helper'
Start-Sleep 14

Say 'the Double checking screen: a turn answered, Muse still checking'
Wait-Idle 'dc'
Keys 'dc' 'a turn to be double checked' -Enter
Start-Sleep 12
Dump 'double-checking-before'
Type-Words 'double-checking' 'words while it double checks' 'c-dc'
Dump 'double-checking-after-helper'
Start-Sleep 20
Dump 'double-checking-later'

Wait-Idle 'stale-length'
Type-Words 'stale-length' 'words with an old record length' 'c4' -lengthDelta -1
Start-Sleep 1
Dump 'after-stale'

Wait-Idle 'long-300'
Type-Words 'long-300' ('b' * 300) 'c5'
Start-Sleep 14
Dump 'after-300'

Wait-Idle 'vietnamese'
Type-Words 'vietnamese' 'Xin chào, đây là một câu tiếng Việt có dấu.' 'c6'
Start-Sleep 14
Dump 'after-vietnamese'

Wait-Idle 'emoji'
Type-Words 'emoji' 'a smile 😀 here' 'c7'
Start-Sleep 2
Dump 'after-emoji'

Wait-Idle 'slash'
Type-Words 'slash' '/help' 'c8'
Type-Words 'at-word' '@readme please' 'c9'
Type-Words 'bang' '!dir' 'c10'
Start-Sleep 2
Dump 'after-signs'

Say 'a paste-like Vietnamese line: keys with Enter at once (0 ms), not by the helper'
Wait-Idle 'paste-vi'
Keys 'paste-vi' 'Một dòng dán vào, rồi Enter ngay.' -Enter -Delay 0
Start-Sleep 3
Dump 'after-paste-like'
Start-Sleep 12

Say 'another program: a plain cmd console'
$other = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', 'echo another program' -PassThru
Start-Sleep 3
Type-Words 'another-program' 'words for the wrong window' 'c11' -target $other.Id
& taskkill /PID $other.Id /T /F 2>&1 | Out-Null

Say 'a permission: the same program asking approval for everything'
$mainPid = $script:musePid
$cmd2 = Start-Muse 'approval' (Join-Path $t 'w2') '--approval-mode untrusted --approval-judge off'
Past-Questions
Keys 'perm-first' 'hello' -Enter
Start-Sleep 4
Keys 'perm-bang' '!echo approval check' -Enter
Start-Sleep 4
Dump 'permission'
Type-Words 'permission-open' 'words while a permission stands' 'c12'
Dump 'permission-after-helper'
& taskkill /PID $cmd2 /T /F 2>&1 | Out-Null

Say 'a narrow window: 50 columns'
$cmd3 = Start-Muse 'narrow' (Join-Path $t 'w3') '' 'mode con: cols=50 lines=25'
Past-Questions
Keys 'narrow-first' 'hello' -Enter
Start-Sleep 4
Dump 'narrow-idle'
Type-Words 'narrow-short' 'short words' 'c13'
Start-Sleep 3
Type-Words 'narrow-long' ('a line longer than the narrow window can hold in one row, ' * 2) 'c14'
Start-Sleep 3
Dump 'narrow-after'
& taskkill /PID $cmd3 /T /F 2>&1 | Out-Null
& taskkill /PID $cmd1 /T /F 2>&1 | Out-Null

Say 'the user prompts in the records'
Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' | ForEach-Object { $_.Directory.Name; Get-Content -LiteralPath $_.FullName -Encoding UTF8 | ForEach-Object { try { $r = $_ | ConvertFrom-Json; if ($r.payload_type -eq 'runtime.user_intent.accepted') { '  ' + (($r.payload | ConvertTo-Json -Depth 6 -Compress) -replace '.*"text":"([^"]{0,120}).*', '$1') } } catch {} } }
Say 'end'
