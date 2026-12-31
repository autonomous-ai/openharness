param([string]$Helpers, [string]$Part)
$Hp = Join-Path $Helpers 'new\harness-pty.exe'
# How long a look at a console takes. Everything it reads goes to a file; the log has counts and times alone.
$ErrorActionPreference = 'Continue'
$utf8 = New-Object Text.UTF8Encoding $false
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$t = Join-Path $env:RUNNER_TEMP 'look'; $out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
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


function Log-Of { Get-ChildItem -Path (Join-Path $env:USERPROFILE '.local\share\muse') -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 }
# The helper of this try, as the CLI calls it, for the agent at rest.
function Helper($p, $id, $words, $name, $value, $times) {
  $r = Log-Of; $q = Get-Process -Id $p; $file = Join-Path $out "$id.txt"
  $psi = New-Object Diagnostics.ProcessStartInfo $Hp
  $psi.Arguments = "type --pid $p --start w:$($q.StartTime.ToFileTimeUtc()) --exe $($q.ProcessName).exe --id $id --record `"$($r.FullName)`" --length $($r.Length) --written w:$($r.LastWriteTimeUtc.ToFileTimeUtc()) --within 170000"
  $psi.UseShellExecute = $false; $psi.RedirectStandardInput = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables[$name] = $file; $psi.EnvironmentVariables['TRY_TIMES'] = "$times"
  $h = [Diagnostics.Process]::Start($psi); $h.StandardInput.Write($words); $h.StandardInput.Close()
  $said = $h.StandardOutput.ReadToEnd() + $h.StandardError.ReadToEnd(); $h.WaitForExit()
  Note "$id : $said"
  if (Test-Path $file) { $l = @(Get-Content $file); Write-Host "$id : $($l.Count) rows" } else { Write-Host "$id : $($said.Trim())" }
  $file
}
function Sum($file, $label) {
  if (-not (Test-Path $file)) { return }
  $rows = @(Get-Content $file | ForEach-Object { , ($_ -split ' ') })
  $names = 'look', 'record', 'process', 'keys', 'look to last key', 'taken by it'
  for ($c = 0; $c -lt 6; $c++) { $v = @($rows | ForEach-Object { [int]$_[$c] } | Sort-Object); $n = $v.Count; Write-Host ("{0} | {1} | n {2} p50 {3} p90 {4} p99 {5} max {6} us" -f $label, $names[$c], $n, $v[[int]($n * 0.5)], $v[[int]($n * 0.9)], $v[[Math]::Min($n - 1, [int]($n * 0.99))], $v[$n - 1]) }
  Write-Host "$label | all checks held in $(@($rows | Where-Object { $_[6] -eq 'true' -and $_[7] -eq 'true' -and $_[8] -eq 'true' }).Count) of $($rows.Count)"
}
function Log-Main { Get-ChildItem -Path (Join-Path $env:USERPROFILE '.local\share\muse') -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1 }
Step 'a stand-in model'
$md = Join-Path $t 'model'; New-Item -ItemType Directory -Force -Path $md | Out-Null; Copy-Item "$here\model.py" $md
$python = (Get-Command python).Source
$py = Start-Process -FilePath $python -ArgumentList 'model.py' -WorkingDirectory $md -PassThru -WindowStyle Hidden; Start-Sleep 3
$B = Open-One (Join-Path $t 'w2') '--provider meta --model stand-in --base-url http://127.0.0.1:8098/v1 --approval-judge off --approval-mode untrusted'
To-Rest $B.agent; Run $B.agent 'type' 'one first prompt' | Out-Null; Start-Sleep 1; Run $B.agent 'enter' | Out-Null; Start-Sleep 5
$rec = $null; for ($w = 0; $w -lt 60 -and -not $rec; $w++) { $rec = (Log-Main).FullName; if (-not $rec) { Start-Sleep 1 } }; Write-Host "record found $([bool]$rec) after $w s"; $exe = "$((Get-Process -Id $B.agent).ProcessName).exe"
$rounds = 17
& $python "$here\gap.py" $B.agent $exe $rec $Helpers $Part $rounds $out 2>&1 | ForEach-Object { "$_" } | Tee-Object -FilePath (Join-Path $out 'gap.log') | Select-Object -Last 8 | ForEach-Object { Write-Host $_ }
Stop-Process -Id $B.agent, $py.Id -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $md 'req-*.json') $out -ErrorAction SilentlyContinue
Write-Host "done, $([int]$sw0.Elapsed.TotalSeconds) s"
