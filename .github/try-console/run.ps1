# A console program's input and screen from another process: one terminal app in a console of its own.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$t = Join-Path $env:RUNNER_TEMP 'ck'
$cfg = Join-Path $t 'cfg'; $work = Join-Path $t 'work'; $out = Join-Path $t 'out'
foreach ($d in "$cfg\muse", $work, $out) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
function Say($s) { Write-Output "---- $s" }
function Screen($label) {
  $f = Join-Path $out "screen-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  Say "screen $label"; if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | Where-Object { $_ -ne '' } } else { 'no screen (muse running: ' + [bool](Get-Process -Id $script:musePid -ErrorAction SilentlyContinue) + ')' }
}
function Vk($label, $do) {
  $r = Join-Path $out "vk-$label.result"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -Out $r 2>&1
  Say "key $label ($do): $(if (Test-Path -LiteralPath $r) { Get-Content -LiteralPath $r -Raw } else { 'no result file' })"
}
function Keys($label, $text, [switch]$Enter, $Form = 'auto') {
  $f = Join-Path $out "keys-$label.txt"; [IO.File]::WriteAllText($f, $text, (New-Object Text.UTF8Encoding $false))
  $r = Join-Path $out "keys-$label.result"
  $do = if ($Enter) { 'typeenter' } else { 'type' }
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do $do -TextFile $f -Out $r -Form $Form 2>&1
  $res = if (Test-Path -LiteralPath $r) { Get-Content -LiteralPath $r -Raw -Encoding UTF8 } else { 'no result file' }
  Say "keys $label form=$Form ($($text.Length) units, enter=$Enter): $res"
}

Say 'install'
irm https://dev.meta.ai/install.ps1 | iex
$muse = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $muse --version
Say 'machine'; $env:PROCESSOR_ARCHITECTURE; (Get-CimInstance Win32_OperatingSystem).Caption
Say 'terminal'; Get-AppxPackage -Name Microsoft.WindowsTerminal -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Version

# Hooks only in this test's own settings folder; each writes the event, its shell's parents and its variable names.
$hookCmd = Join-Path $t 'hook.cmd'
(Get-Content "$here\hook.cmd" -Raw).Replace('C:\musetest', $t) | Set-Content -LiteralPath $hookCmd -Encoding ascii
(Get-Content "$here\parents.ps1" -Raw).Replace('C:\musetest', $t) | Set-Content -LiteralPath (Join-Path $t 'parents.ps1') -Encoding utf8
$events = 'SessionStart','UserPromptSubmit','Stop','SubagentStop','SessionEnd','PermissionRequest','Notification','StopFailure','PreToolUse'
$hooks = [ordered]@{}
foreach ($e in $events) { $hooks[$e] = @(@{ hooks = @(@{ type = 'command'; command = "$hookCmd $e" }, @{ type = 'command'; command = "echo $e COMSPEC=%ComSpec% PS=`$PSVersionTable SH=`$0 >> $t\shell.log" }) }) }
[IO.File]::WriteAllText("$cfg\muse\settings.json", (@{ schema_version = 1; hooks = $hooks } | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding $false))

function Start-Muse($label) {
  Say "start in a console of its own ($label)"
  $p = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$work`" && `"$muse`" --provider echo" -WorkingDirectory $work -PassThru
  $script:musePid = $null
  for ($i = 0; $i -lt 60 -and -not $script:musePid; $i++) {
    Start-Sleep 1
    $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | Select-Object -First 1
    if ($m) { $script:musePid = $m.ProcessId }
  }
  if (-not $script:musePid) {
    Say "no muse process; the console of cmd $($p.Id) shows:"
    $script:musePid = $p.Id; Screen 'no-muse'
    Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $p.Id } | ForEach-Object { "  child $($_.ProcessId) $($_.Name)" }
    exit 1
  }
  $script:cmdPid = $p.Id
  Say "muse pid $script:musePid"
  Start-Sleep 8
}
$env:XDG_CONFIG_HOME = $cfg
Start-Muse 'first'
Say 'parents of muse'
$id = $script:musePid
for ($i = 0; $i -lt 8 -and $id; $i++) { $q = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if (-not $q) { break }; "  $($q.ProcessId) $($q.Name) :: $($q.CommandLine -replace [regex]::Escape($env:USERPROFILE), '~')"; $id = $q.ParentProcessId }
Screen 'question'
Vk 'down-on-question' 'down'
Start-Sleep 2
Screen 'question-after-down'
Keys 'digit-1' '1'
Start-Sleep 2
Screen 'question-after-1'
Vk 'esc-on-question' 'esc'
Start-Sleep 3
Say "muse still running after Esc: $([bool](Get-Process -Id $script:musePid -ErrorAction SilentlyContinue))"
& taskkill /PID $script:cmdPid /T /F 2>&1 | Out-Null
Start-Sleep 2
Say 'sandbox set up from the command line, so the TUI asks nothing'
& $muse sandbox windows setup 2>&1 | Select-Object -Last 5
& $muse sandbox windows check 2>&1 | Select-Object -Last 5
Start-Muse 'second'
Screen 'opened'
Vk 'trust-down' 'down'; Start-Sleep 2; Screen 'trust-after-down'
Vk 'trust-up' 'up'; Start-Sleep 2; Screen 'trust-after-up'
Keys 'trust-digit-1' '1' -Form A; Start-Sleep 2; Screen 'trust-after-1'
Vk 'trust-enter' 'enter'; Start-Sleep 4; Screen 'trust-after-enter'
Say "muse still running: $([bool](Get-Process -Id $script:musePid -ErrorAction SilentlyContinue))"
Say 'sessions --json before any prompt'
& $muse sessions --json 2>&1
Say 'runtime session files'
Get-ChildItem -Path $env:LOCALAPPDATA, $env:APPDATA, "$env:USERPROFILE\.local" -Recurse -Filter '*.json' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\runtime\\muse\\sessions\\' } | ForEach-Object { "file: $($_.FullName -replace [regex]::Escape($env:USERPROFILE), '~')"; Get-Content -LiteralPath $_.FullName -Raw }

function Box($label) {
  # The rows of the screen that hold the box: the last rows, with the cursor row.
  $f = Join-Path $out "screen-$label.txt"
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $script:musePid -Do read -Out $f | Out-Null
  if (-not (Test-Path -LiteralPath $f)) { Say "box $label :: no screen"; return }
  $all = @(Get-Content -LiteralPath $f -Encoding UTF8); Say "box $label :: $($all[0])"
  $all | Select-Object -Skip 1 | Where-Object { $_ -ne '' } | Select-Object -Last 6
}
function Probe($label, $text, $form) {
  Keys $label ('x' + $text + 'x') -Form $form; Start-Sleep 1; Box $label
  Keys "$label-clear" ('x' + $text + 'x') -Form back; Start-Sleep 1
}
Probe 'A-a' 'a' 'A'
Probe 'A-A' 'A' 'A'
Probe 'Ashift-A' 'A' 'Ashift'
Probe 'A-question' '?' 'A'
Probe 'Ashift-question' '?' 'Ashift'
Probe 'A-space' ' ' 'A'
Probe 'B-e-dot' 'ệ' 'B'
Probe 'B-d-bar' 'đ' 'B'
Probe 'B-emoji' '😀' 'B'
Probe 'C-e-dot' 'ệ' 'C'
Probe 'C-d-bar' 'đ' 'C'
Probe 'A-slash' '/' 'A'
Probe 'A-at' 'a@b' 'A'
Keys 'hello' 'hello from another console' -Enter
Start-Sleep 6
Screen 'after-hello'
Keys 'vietnamese' 'Xin chào, đây là một câu tiếng Việt có dấu.' -Enter
Start-Sleep 6
Screen 'after-vietnamese-auto'
Keys 'vietnamese-C' 'Tiếng Việt lần hai, chữ gốc mang dấu.' -Enter -Form C
Start-Sleep 6
Screen 'after-vietnamese'
Keys 'long' ('a' * 300) -Enter
Start-Sleep 6
Screen 'after-long'
Keys 'draft' 'a draft not sent'
Start-Sleep 2
Screen 'draft'
Keys 'draft-send' '' -Enter
Start-Sleep 1
Keys 'while-busy' 'typed while busy' -Enter
Start-Sleep 8
Screen 'after-busy'
Say 'sessions --json after prompts'
& $muse sessions --json 2>&1
Say 'runtime session files after'
Get-ChildItem -Path $env:LOCALAPPDATA, $env:APPDATA, "$env:USERPROFILE\.local" -Recurse -Filter '*.json' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\runtime\\muse\\sessions\\' } | ForEach-Object { "file: $($_.FullName -replace [regex]::Escape($env:USERPROFILE), '~')"; Get-Content -LiteralPath $_.FullName -Raw }
Say 'transcripts: the user prompts recorded'
Get-ChildItem -Path $env:LOCALAPPDATA, $env:APPDATA, "$env:USERPROFILE\.local" -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | ForEach-Object { "file: $($_.FullName -replace [regex]::Escape($env:USERPROFILE), '~')"; Get-Content -LiteralPath $_.FullName -Encoding UTF8 | Select-String -Pattern 'hello from another|Xin ch|aaaaaaaaaa|draft not sent|typed while busy' | ForEach-Object { $_.Line.Substring(0, [Math]::Min(400, $_.Line.Length)) } }
Say 'hooks: events'; Get-Content -LiteralPath "$t\hooks.log" -ErrorAction SilentlyContinue
Say 'hooks: shell line'; Get-Content -LiteralPath "$t\shell.log" -ErrorAction SilentlyContinue
foreach ($f in Get-ChildItem -LiteralPath $t -Filter 'hookparents-*.txt' -ErrorAction SilentlyContinue) { Say "hook parents $($f.Name)"; Get-Content -LiteralPath $f.FullName | ForEach-Object { $_ -replace [regex]::Escape($env:USERPROFILE), '~' } }
foreach ($f in Get-ChildItem -LiteralPath $t -Filter 'hookenv-*.txt' -ErrorAction SilentlyContinue | Select-Object -First 1) { Say "hook variable names ($($f.Name))"; (Get-Content -LiteralPath $f.FullName | ForEach-Object { ($_ -split '=', 2)[0] }) -join ' ' }
Say 'settings folder Muse names'; & $muse config --help 2>&1 | Select-Object -First 5
Stop-Process -Id $script:musePid -Force -ErrorAction SilentlyContinue
Say 'end'
