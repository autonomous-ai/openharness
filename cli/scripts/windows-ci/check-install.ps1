# Run as the user who installed Harness with install.ps1 (the Windows workflow's install job; the VM end to end,
# docs/testing/windows-cli-e2e.md scenario 1). Checks what the install promises: the version, the inbox follower, the
# scheduled task, the user PATH entry, a running daemon, a PowerShell harness on the terminal host, and engine allow
# rules that name only files that exist. Prints each check; exits 1 on the first that fails.
param([Parameter(Mandatory)][string]$Version, [string]$Project = (Join-Path $env:TEMP 'harness-check-proj'))
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE '.harness'
$harness = Join-Path $root 'bin\harness.exe'
$bounded = Join-Path $PSScriptRoot 'bounded.ps1'
# On a FAIL, what says why, in the job's own output: the daemon's status, the Harness processes, the terminal host's
# discovery file, each log's tail, then the harnesses. Run 39083518767 failed with none of it: its log artifact came out
# empty, and the FAIL line alone could not tell a host that never started from one the check did not count. The
# harnesses come from harness ps, a CLI command, which goes over the daemon's pipe: the daemon's TCP port wants the
# local credential (audit H1) and without it answers a cut-down status. Nothing here may end the script or call
# Processes/Fail (whose WMI failure calls Fail).
function Show-Diagnosis {
  $ErrorActionPreference = 'Continue'
  Write-Host '--- diagnosis: harness status'
  try { & $harness status 2>&1 | Out-String | Write-Host } catch { Write-Host "harness status: $($_.Exception.Message)" }
  Write-Host '--- diagnosis: processes'
  Get-Process -Name 'harness*', 'node', 'OpenConsole', 'conhost', 'powershell', 'pwsh' -ErrorAction SilentlyContinue |
    Format-Table Id, ProcessName, SessionId, StartTime, Path -AutoSize | Out-String -Width 300 | Write-Host
  try {
    # The master and the core run as node.exe on Windows (harnessd/processName.ts): their command lines say which.
    Get-CimInstance Win32_Process -Filter "Name LIKE 'harness%' OR Name = 'node.exe'" -ErrorAction Stop |
      Format-List ProcessId, ParentProcessId, Name, CommandLine | Out-String -Width 300 | Write-Host
  } catch { Write-Host "WMI: $($_.Exception.Message)" }
  Write-Host '--- diagnosis: the terminal host (current-pty, its version folders, its discovery file without the token)'
  $runtimePty = Join-Path $root 'runtime\pty'
  try { Write-Host "current-pty: $((Get-Content (Join-Path $runtimePty 'current-pty') -ErrorAction Stop) -join ' ')" } catch { Write-Host "current-pty: $($_.Exception.Message)" }
  Get-ChildItem $runtimePty -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name)" }
  foreach ($found in @(Get-ChildItem (Join-Path $root 'pty\run') -Filter 'pty-host-*.json' -ErrorAction SilentlyContinue)) {
    try { Write-Host "$($found.Name): $(Get-Content $found.FullName -Raw | ConvertFrom-Json | Select-Object protocol, pid, version, endpoint | ConvertTo-Json -Compress)" }
    catch { Write-Host "$($found.Name): $($_.Exception.Message)" }
  }
  # The master and the core write cli\data\harness.log, harness-launch.exe cli\data\logs\launch.log, the host
  # pty\logs\pty-host-<instance>.log (pty/src/logfile.rs), the dial logs\dial-*.log.
  foreach ($tree in @('cli\data', 'pty\logs', 'logs')) {
    $dir = Join-Path $root $tree
    $files = @(Get-ChildItem $dir -Filter '*.log' -Recurse -File -Force -ErrorAction SilentlyContinue)
    if (-not $files.Count) { Write-Host "--- diagnosis: no *.log under $dir$(if (-not (Test-Path $dir)) { ' (it does not exist)' })"; continue }
    foreach ($file in $files) {
      Write-Host "--- diagnosis: $($file.FullName) ($($file.Length) bytes, written $($file.LastWriteTime.ToString('o'))), its last 80 lines"
      try { Get-Content $file.FullName -Tail 80 -ErrorAction Stop | Write-Host } catch { Write-Host "  $($_.Exception.Message)" }
    }
  }
  # Last, as only this can hang: harness ps waits for the daemon with no bound of its own. bounded.ps1 ends its whole
  # tree past 20 s and prints what it wrote; what it returns ends nothing here.
  Write-Host '--- diagnosis: harness ps --all --json'
  try { & $bounded -Seconds 20 -Name 'harness ps --all --json' -FilePath $harness -ArgumentList 'ps', '--all', '--json' }
  catch { Write-Host "harness ps --all --json: $($_.Exception.Message)" }
}
function Fail([string]$message) { Write-Host "FAIL $message"; Show-Diagnosis; exit 1 }

$v = ((& $harness version) | Select-Object -First 1).Trim()
if ($v -ne $Version) { Fail "harness version says '$v', expected '$Version'" }
Write-Host "ok   version $v"
# The inbox follower (docs/plans/2026-11-27-windows-follower-ram-design.md): install.ps1 puts inbox.mjs in the version
# folder and harness.exe runs it for `device claude inbox`. An id that names no session answers {"off":true} with exit 0
# at once, with no daemon. A Fail names the exit code, never the output: it is the follower's, not this script's.
if (-not (Test-Path -PathType Leaf -LiteralPath (Join-Path $root "cli\$Version\inbox.mjs"))) { Fail "no cli\$Version\inbox.mjs in $root" }
$out = ((& $harness device claude inbox not-a-session-id) -join "`n").Trim()
$code = $LASTEXITCODE
$differs = $out -ne '{"off":true}'
if ($code -ne 0 -or $differs) { Fail "the follower exited $code$(if ($differs) { ' and did not answer {"off":true}' })" }
Write-Host "ok   the follower answers {`"off`":true} from cli\$Version\inbox.mjs"

# This user's own task, in the root folder (harnessd/platform.ts taskName: the account name without its domain).
$task = "Harness harnessd ($env:USERNAME)"
schtasks.exe /Query /TN $task /FO LIST /V | Out-Host
if ($LASTEXITCODE -ne 0) { Fail "the task '$task' is not registered" }
# Normal priority, as Task Scheduler has it registered: whether or not it is the task that started the daemon here.
# Joined by lines and without NULs, as harnessd/platform.ts reads it: in a pipe schtasks's XML may come as UTF-16.
$registered = (@(schtasks.exe /Query /TN $task /XML) -join "`n") -replace "`0", ''
if ($registered -notmatch '<Priority>4</Priority>') { Fail "the task '$task' does not run at normal priority (Priority 4):`n$registered" }
Write-Host "ok   task $task"
# The logon task beside it (harnessd/platform.ts logonTaskName): the start at sign-in, which forgets a harness stop.
$logonTask = "Harness harnessd at sign-in ($env:USERNAME)"
$logon = (@(schtasks.exe /Query /TN $logonTask /XML) -join "`n") -replace "`0", ''
if ($LASTEXITCODE -ne 0) { Fail "the task '$logonTask' is not registered" }
if ($logon -notmatch '--at-logon</Arguments>' -or $logon -notmatch '<Priority>4</Priority>') { Fail "the task '$logonTask' does not run harness start --if-down --at-logon at normal priority:`n$logon" }
Write-Host "ok   task $logonTask"

$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
$raw = $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
$bin = (Join-Path $root 'bin').ToLower()
$onPath = @($raw -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).Trim('"').TrimEnd('\').ToLower() -eq $bin })
if ($onPath.Count -ne 1) { Fail "the user PATH names $bin $($onPath.Count) times: $raw" }
Write-Host "ok   PATH has $bin"

# The status row, not the word anywhere: it is what states the daemon's state (the footer said "running in background"
# even when stopped until d127faded, seen on the VM), and Windows PowerShell reads the row's dot in its console code page,
# as three other characters. (This file stays ASCII: Windows PowerShell reads a .ps1 without a BOM in the ANSI code page.)
$running = '(?m)^\s*status\s+\S+\s+running'
$deadline = (Get-Date).AddSeconds(90)
do { $status = (& $harness status) -join "`n"; if ($status -match $running) { break }; Start-Sleep 2 } while ((Get-Date) -lt $deadline)
if ($status -notmatch $running) { Fail "the daemon is not running:`n$status" }
Write-Host $status

New-Item -ItemType Directory -Force $Project | Out-Null
$created = (& $harness new terminal $Project --json) -join "`n" | ConvertFrom-Json
if (-not $created.ok -or -not $created.agent.id) { Fail "harness new terminal answered: $($created | ConvertTo-Json -Compress)" }
$deadline = (Get-Date).AddSeconds(30)
# WMI gives the parent pids the shell check needs; a standard user signed in over SSH is refused it, which is a FAIL here.
function Processes([string]$filter) {
  try { if ($filter) { @(Get-CimInstance Win32_Process -Filter $filter) } else { @(Get-CimInstance Win32_Process) } }
  catch { Fail "could not list processes through WMI ($($_.Exception.Message)); run this at the desktop or as a batch logon" }
}
# @( ): a function's array comes back unrolled, and one CimInstance has no .Count in Windows PowerShell 5.1, so a lone
# host would never count (seen on the VM, task B5.14).
# Only this install's hosts: WMI lists every user's harness-pty.exe by name, and another Windows user's host (and its
# shells) passed the check for this one on the VM (task B5.14). Another user's process shows no ExecutablePath here.
do { $hosts = @(Processes "Name='harness-pty.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$root\", 'OrdinalIgnoreCase') }); if ($hosts.Count) { break }; Start-Sleep 1 } while ((Get-Date) -lt $deadline)
if (-not $hosts.Count) { Fail "no harness-pty.exe from $root runs after creating a terminal" }
# The dial's watch (sub-project E): a stale payload or an open/probe child under this install root must not satisfy
# this check. Require the selected payload's binary and its watch command, even with no dial plugged in.
$ptyVersion = (Get-Content -LiteralPath (Join-Path $root 'runtime\pty\current-pty') -Raw).Trim()
$serialBinary = "$root\runtime\pty\$ptyVersion\harness-serial.exe"
$watchCommand = '^(?:"' + [regex]::Escape($serialBinary) + '"|' + [regex]::Escape($serialBinary) + ')\s+watch\s*$'
$deadline = (Get-Date).AddSeconds(30)
do { $watch = @(Processes "Name='harness-serial.exe'" | Where-Object { [string]::Equals($_.ExecutablePath, $serialBinary, 'OrdinalIgnoreCase') -and $_.CommandLine -match $watchCommand }); if ($watch.Count) { break }; Start-Sleep 1 } while ((Get-Date) -lt $deadline)
if (-not $watch.Count) { Fail "no harness-serial.exe watch from $serialBinary runs 30 s after the daemon started" }
if ($watch.Count -ne 1) { Fail "$($watch.Count) harness-serial.exe watches from $serialBinary run; one watch was expected" }
Write-Host "ok   the dial watch runs: $($watch[0].CommandLine)"
# The PowerShell the terminal runs, a child of the host: what the install promises, so none is a failure.
$deadline = (Get-Date).AddSeconds(30)
do {
  $shells = @(Processes '' | Where-Object { $_.Name -match '^(powershell|pwsh)\.exe$' -and $_.ParentProcessId -in $hosts.ProcessId })
  if ($shells.Count) { break }; Start-Sleep 1
} while ((Get-Date) -lt $deadline)
if (-not $shells.Count) { Fail "no PowerShell runs under harness-pty.exe (pid $($hosts.ProcessId -join ', ')) 30 s after creating terminal $($created.agent.id)" }
Write-Host "ok   terminal $($created.agent.id) on harness-pty pid $($hosts[0].ProcessId) ($($shells.Count) shell(s) under it)"
# Normal priority: Task Scheduler starts a task at its default priority 7, below normal, unless the task says otherwise,
# and the daemon, the terminal host and every shell in it inherit it (harnessd/platform.ts taskSchedulerXml, Priority 4;
# final review R1b-1). Get-Process, not WMI: these are this user's own processes, and it is what gives the class.
$ids = @($hosts.ProcessId) + @($shells.ProcessId)
$mine = @(Get-Process -Name 'harness-pty', 'node' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith("$root\", 'OrdinalIgnoreCase') })
$mine += @(Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object { $mine.Id -notcontains $_.Id })
if (-not @($mine | Where-Object { $_.ProcessName -eq 'node' }).Count) { Fail "no node.exe from $root runs, so the daemon's priority cannot be read" }
$slow = @($mine | Where-Object { "$($_.PriorityClass)" -ne 'Normal' })
if ($slow.Count) { Fail "not at normal priority: $(($slow | ForEach-Object { "$($_.ProcessName) $($_.Id) $($_.PriorityClass)" }) -join ', ')" }
Write-Host "ok   priority Normal for $($mine.Count) process(es): $(($mine | ForEach-Object { "$($_.ProcessName) $($_.Id)" }) -join ', ')"
# The engine allow rules Harness wrote as the daemon started (engines/kit/hookSettings.ts harnessRules): an engine allow
# rule names only files the install wrote, so each absolute path in one must be a file that is there (#5072). The daemon
# writes Codex's rules file and Claude Code's permissions.allow whether or not either engine is installed
# (core/engines/hooks.ts installEngineHooks), so here both are always read, and one not written is a failure. Codex's
# file is Harness's whole; Claude Code's list is shared with the person's own rules, so this expects a profile with none
# of its own (the runner's, a fresh user's), as check-uninstall.ps1 does. The paths are each rule's placeholders
# (codex/hookContract.ts, claude/hookContract.ts): host_executable's {launcher}, a prefix_rule's {node} then {cli}, as
# Starlark strings (`\\` for `\`), and Claude Code's Bash({launcher} ...). The daemon writes them after it is ready:
# waited for 30 s at most, and no file read past 1 MiB.
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$codexRules = Join-Path $codexHome 'rules\harness.rules'
$claudeSettings = Join-Path $env:USERPROFILE '.claude\settings.json'
function Read-Rules([string]$file) {
  $item = Get-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  if (-not $item) { return $null }
  if ($item.Length -gt 1MB) { Fail "$file is $($item.Length) bytes, more than Harness writes there" }
  [IO.File]::ReadAllText($file)
}
$deadline = (Get-Date).AddSeconds(30)
do {
  $codexText = Read-Rules $codexRules
  $claudeText = Read-Rules $claudeSettings
  $allow = @()
  # A settings file caught between two writes does not parse: read again.
  if ($claudeText) { try { $allow = @(($claudeText | ConvertFrom-Json).permissions.allow | Where-Object { $_ }) } catch { $allow = @() } }
  if ($codexText -and $allow.Count) { break }
  Start-Sleep 1
} while ((Get-Date) -lt $deadline)
if (-not $codexText) { Fail "Harness wrote no $codexRules within 30 s of the daemon's start" }
if (-not $allow.Count) { Fail "Harness wrote no permissions.allow in $claudeSettings within 30 s of the daemon's start" }
$paths = @()
foreach ($line in ($codexText -split '\r?\n')) {
  $rule = [regex]::Match($line, '^\s*(host_executable|prefix_rule)\(')
  if (-not $rule.Success) { continue }
  # @( ): one kind alone would come back a string, and $kinds[0] its first character.
  $kinds = @(if ($rule.Groups[1].Value -eq 'host_executable') { '{launcher}' } else { '{node}', '{cli}' })
  $at = 0
  foreach ($string in [regex]::Matches($line, '"((?:[^"\\]|\\.)*)"')) {
    $value = [regex]::Replace($string.Groups[1].Value, '\\(.)', '$1')
    if ($value -notmatch '^(?:[A-Za-z]:\\|\\\\)') { continue }
    $paths += [pscustomobject]@{ File = "Codex's harness.rules"; Kind = $(if ($at -lt $kinds.Count) { $kinds[$at] } else { 'a path' }); Path = $value }
    $at++
  }
}
$codexCount = $paths.Count
foreach ($rule in $allow) {
  # The path runs to its last backslash's name: a folder may hold a space, the words after it none.
  $found = [regex]::Match([string]$rule, '^Bash\(((?:[A-Za-z]:\\|\\\\)[^)]*\\[^\\ :)]*)')
  if ($found.Success) { $paths += [pscustomobject]@{ File = "Claude Code's settings.json"; Kind = '{launcher}'; Path = $found.Groups[1].Value } }
}
$missing = @($paths | Where-Object { -not (Test-Path -LiteralPath $_.Path -PathType Leaf) } | ForEach-Object { "$($_.Kind) $($_.Path) in $($_.File)" } | Select-Object -Unique)
if ($missing.Count) { Fail "an engine allow rule names a path that is not a file: $($missing -join '; ')" }
Write-Host "ok   the engine allow rules name only files that exist: $codexCount path(s) in Codex's harness.rules, $($paths.Count - $codexCount) in Claude Code's settings.json"
# The Store packages against this daemon (task #2161, audit W1): each reaches it over its named pipe with the pipe auth, and
# never its TCP port, which the Team account's daemon can hold from boot. From a checkout, which has them beside this script.
$storePipe = Join-Path $PSScriptRoot '..\..\..\store\tools\windows-ci\store-pipe.mjs'
if (Test-Path -LiteralPath $storePipe) {
  & node $storePipe
  if ($LASTEXITCODE -ne 0) { Fail "a Store package did not reach the daemon over its pipe ($storePipe printed why above)" }
  Write-Host "ok   the Store packages reach the daemon over its pipe"
} else { Write-Host "skip the Store packages: no checkout of store\ beside this script" }
