# How a console agent takes one paste. Everything it reads goes to a file; the log has counts and times alone.
$ErrorActionPreference = 'Continue'
$utf8 = New-Object Text.UTF8Encoding $false
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$t = Join-Path $env:RUNNER_TEMP 'paste'; $out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
$book = Join-Path $out 'r.txt'; $script:n = 0
function Note($x) { [IO.File]::AppendAllText($book, "$x`n", $utf8) }
$sw0 = [Diagnostics.Stopwatch]::StartNew()
function Step($x) { $script:n++; Write-Host "step $($script:n) at $([int]$sw0.Elapsed.TotalSeconds) s"; Note "`n#### $x" }
function Run($target, $do, $text = $null, $form = 'auto') {
  $o = Join-Path $out 'last.txt'; $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$here\keys.ps1", '-TargetPid', $target, '-Do', $do, '-Out', $o, '-Form', $form)
  if ($null -ne $text) { $f = Join-Path $out 'last.in'; [IO.File]::WriteAllText($f, $text, $utf8); $a += @('-TextFile', $f) }
  & powershell @a | Out-Null; [IO.File]::ReadAllText($o, $utf8)
}
function Show($target, $label) { $s = Run $target 'read'; Note "-- $label"; $s -split "`r?`n" | Where-Object { $_.Trim() } | ForEach-Object { Note $_ }; $s }
function Paste($target, $label, $text, $form = 'paste') { $w = Run $target 'type' $text $form; Note "$label : $form $($text.Length) letters: $w"; Start-Sleep -Milliseconds 900; Show $target "$label, after" }
function Mode($target, $label) { Note "mode $label : $(Run $target 'mode')" }
function Clear-Box($target, $many) { Run $target 'type' ('x' * $many) 'back' | Out-Null; Start-Sleep -Milliseconds 500 }

irm https://dev.meta.ai/install.ps1 | iex
Set-StrictMode -Off; $ErrorActionPreference = 'Continue'
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse sandbox windows setup 2>&1 | Out-Null
function Open-One($dir, $flags) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $before = @(Get-Process | Where-Object { $_.ProcessName -like 'muse-bin*' } | ForEach-Object { $_.Id })
  $c = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$dir`" && set META_API_KEY=made-up&& `"$muse`" $flags" -WorkingDirectory $dir -PassThru
  $p = $null; for ($i = 0; $i -lt 60 -and -not $p; $i++) { Start-Sleep -Milliseconds 500; $p = (Get-Process | Where-Object { $_.ProcessName -like 'muse-bin*' -and $before -notcontains $_.Id } | Select-Object -First 1).Id }
  Start-Sleep 5
  @{ console = $c.Id; agent = $p }
}
function To-Rest($p) {
  for ($i = 0; $i -lt 6; $i++) {
    $s = Run $p 'read'
    if ($s -match 'Do you trust') { Run $p 'type' '1' | Out-Null; Start-Sleep 3; continue }
    if ($s -match 'Colors for') { Run $p 'enter' | Out-Null; Start-Sleep 3; continue }
    break
  }
}
function Held($words) {
  $k = 0; $data = Join-Path $env:USERPROFILE '.local\share\muse'
  foreach ($r in @(Get-ChildItem -Path $data -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue)) {
    $fs = New-Object IO.FileStream($r.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete'); $x = (New-Object IO.StreamReader($fs, $utf8)).ReadToEnd(); $fs.Close()
    foreach ($l in ($x -split "`n")) { if ($l.Contains($words) -and $l -match 'runtime.user_intent.accepted') { $k++ } }
  }
  $k
}

Step 'the first card of all, a paste on it'
$A = Open-One (Join-Path $t 'w1') '--provider echo --echo-delay-ms 6000'
Show $A.agent 'opened' | Out-Null; Mode $A.agent 'first card'
Paste $A.agent 'first card' '1' | Out-Null
Paste $A.agent 'first card, more' 'y 1 yes' | Out-Null
To-Rest $A.agent
Step 'at rest'
Show $A.agent 'rest' | Out-Null; Mode $A.agent 'rest'
Paste $A.agent 'short' 'please tidy y p 1 the notes' | Out-Null
Clear-Box $A.agent 40; Show $A.agent 'cleared' | Out-Null
Paste $A.agent 'short, as keys' 'please tidy the notes' 'pastekey' | Out-Null
Clear-Box $A.agent 40
Step 'letters beyond plain ones'
Paste $A.agent 'letters' "xin ch$([char]0xE0)o, ghi ch$([char]0xFA) $([char]0x0111)$([char]0xE3) g$([char]0x1ECD)n $([char]0x6F22) $([char]0xD83D)$([char]0xDE80) end" | Out-Null
Clear-Box $A.agent 60; Show $A.agent 'cleared' | Out-Null
Step 'lengths'
foreach ($len in 200, 500, 900, 1100, 2300) { $x = ('word ' * 500).Substring(0, $len - 3) + 'end'; Paste $A.agent "length $len" $x | Out-Null; Clear-Box $A.agent ($len + 5) }
Show $A.agent 'cleared' | Out-Null
Step 'sent'
Paste $A.agent 'to send' 'made up words to send' | Out-Null
Run $A.agent 'enter' | Out-Null; Start-Sleep 2
Step 'in a turn'
Paste $A.agent 'in a turn' 'made up words in a turn' | Out-Null
Start-Sleep 9; Show $A.agent 'the turn over' | Out-Null
Note "accepted, sent: $(Held 'made up words to send'); in a turn: $(Held 'made up words in a turn')"
Clear-Box $A.agent 40
Step 'cards of a stand-in model'
$md = Join-Path $t 'model'; New-Item -ItemType Directory -Force -Path $md | Out-Null; Copy-Item "$here\model.py" $md
$py = Start-Process -FilePath (Get-Command python).Source -ArgumentList 'model.py' -WorkingDirectory $md -PassThru -WindowStyle Hidden; Start-Sleep 3
$B = Open-One (Join-Path $t 'w2') '--provider meta --model stand-in --base-url http://127.0.0.1:8098/v1 --approval-judge off'
To-Rest $B.agent
foreach ($k in @(@('permission please', 'y'), @('question please', '1'))) {
  Step "a card: $($k[0])"
  Run $B.agent 'type' $k[0] | Out-Null; Start-Sleep -Milliseconds 400; Run $B.agent 'enter' | Out-Null; Start-Sleep 5
  Show $B.agent 'card' | Out-Null; Mode $B.agent 'card'
  Paste $B.agent 'card, one letter' $k[1] | Out-Null
  Paste $B.agent 'card, words' "$($k[1]) p yes 2 made up" | Out-Null
  Note "model asked $(@(Get-Content (Join-Path $md 'req.log') -ErrorAction SilentlyContinue).Count) times"
  Run $B.agent 'type' $k[1] | Out-Null; Start-Sleep 3
  Show $B.agent 'card, the letter typed' | Out-Null
  Note "model asked $(@(Get-Content (Join-Path $md 'req.log') -ErrorAction SilentlyContinue).Count) times"
  Run $B.agent 'esc' | Out-Null; Start-Sleep 2; Show $B.agent 'card left' | Out-Null; Clear-Box $B.agent 60
}
Step 'an editor and shells'
Stop-Process -Id $B.agent -Force; Start-Sleep 2
Mode $B.console 'cmd after it'
$ps = Start-Process powershell -ArgumentList '-NoProfile', '-NoExit' -PassThru; Start-Sleep 5
Mode $ps.Id 'powershell'; Paste $ps.Id 'powershell' 'made up words' | Out-Null
Stop-Process -Id $ps.Id, $py.Id, $A.agent -Force -ErrorAction SilentlyContinue
Write-Host "done, $([int]$sw0.Elapsed.TotalSeconds) s"
