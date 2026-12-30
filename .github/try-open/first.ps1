# The files a console program writes as it opens, before anything is typed into it: names and sizes, never contents.
# A 30 s control with no program first, then 30 s after it opens. The log has counts and times only; the lists go to
# the artifact. Then the helper's process list and folder read, timed, for the cost of one scan.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$t = Join-Path $env:RUNNER_TEMP 'fo'
$out = Join-Path $t 'out'; New-Item -ItemType Directory -Force -Path $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
function Ms { [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }
function Say($s) { Write-Host ("$(Ms) ---- $s") }
$roots = @($env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:TEMP)
# Each file written or made since [since], once, by its deepest root: 3 TEMP, 2 APPDATA, 1 LOCALAPPDATA, 0 the profile.
function Since([datetime]$since, [string]$name) {
  $seen = @{}
  $rows = for ($r = $roots.Count - 1; $r -ge 0; $r--) {
    Get-ChildItem -LiteralPath $roots[$r] -Recurse -Force -File -ErrorAction SilentlyContinue |
      Where-Object { ($_.LastWriteTime -ge $since -or $_.CreationTime -ge $since) -and -not $seen.ContainsKey($_.FullName) } |
      ForEach-Object {
        $seen[$_.FullName] = $true
        [pscustomobject]@{ root = $r; path = $_.FullName.Substring($roots[$r].Length); bytes = $_.Length
          new = ($_.CreationTime -ge $since); ms = [int]($_.LastWriteTime - $since).TotalMilliseconds }
      }
  }
  $rows = @($rows | Sort-Object ms)
  $rows | ConvertTo-Json -Depth 3 | Out-File -FilePath (Join-Path $out "$name.json") -Encoding utf8
  Say "$name : $($rows.Count) files, $(@($rows | Where-Object { $_.new }).Count) new"
}

Say 'install'
irm https://dev.meta.ai/install.ps1 | iex
$prog = Join-Path $env:LOCALAPPDATA 'Programs\muse\muse.cmd'
& $prog --version | Out-Null
& $prog sandbox windows setup 2>&1 | Out-Null
$w = Join-Path $t 'work'; New-Item -ItemType Directory -Force -Path $w | Out-Null
Start-Sleep 5

Say 'control: 30 s with nothing opened'
$c0 = Get-Date; Start-Sleep 30; Since $c0 'control'

$before = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' } | ForEach-Object { $_.ProcessId })
$a0 = Get-Date
$con = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/k', "cd /d `"$w`" && `"$prog`" --provider echo" -WorkingDirectory $w -PassThru
$pidOf = $null
for ($i = 0; $i -lt 60 -and -not $pidOf; $i++) { Start-Sleep -Milliseconds 500; $m = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'muse-bin*.exe' -and $before -notcontains $_.ProcessId } | Select-Object -First 1; if ($m) { $pidOf = $m.ProcessId } }
Say "opened: program found after $([int]((Get-Date) - $a0).TotalMilliseconds) ms"
Start-Sleep -Milliseconds ([Math]::Max(0, 30000 - [int]((Get-Date) - $a0).TotalMilliseconds))
Since $a0 'opened'
& powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $pidOf -Do read -Out (Join-Path $out 'screen-opened.txt') | Out-Null

# Where the folder's question stands instead of the box, its answer, and 30 s more (keys only into the question).
if (Select-String -LiteralPath (Join-Path $out 'screen-opened.txt') -Pattern 'Do you trust' -Quiet) {
  $f = Join-Path $out 'answer.in'; [IO.File]::WriteAllText($f, '1', $utf8)
  $b0 = Get-Date
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $pidOf -Do type -TextFile $f -Out "$f.r" | Out-Null
  Say 'answered the folder question'
  Start-Sleep 30; Since $b0 'answered'
  & powershell -NoProfile -ExecutionPolicy Bypass -File "$here\keys.ps1" -TargetPid $pidOf -Do read -Out (Join-Path $out 'screen-answered.txt') | Out-Null
} else { Say 'no folder question' }

# What the helper says of the program: its folder and open files.
& $env:HELPER files --json $pidOf | Out-File -FilePath (Join-Path $out 'helper-files.json') -Encoding utf8
Say "helper files exit $LASTEXITCODE"
Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $pidOf -or $_.ProcessId -eq $con.Id } | Select-Object ProcessId, ParentProcessId, Name | ConvertTo-Json | Out-File -FilePath (Join-Path $out 'procs.json') -Encoding utf8

# One scan's helper runs, 20 times each: wall and CPU.
function Cost([string[]]$argv, [string]$name) {
  $wall = @(); $cpu = @()
  for ($i = 0; $i -lt 20; $i++) {
    $psi = New-Object Diagnostics.ProcessStartInfo $env:HELPER, ($argv -join ' ')
    $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.CreateNoWindow = $true
    $s = [Diagnostics.Stopwatch]::StartNew(); $p = [Diagnostics.Process]::Start($psi)
    $null = $p.StandardOutput.ReadToEnd(); $p.WaitForExit(); $s.Stop()
    $wall += $s.Elapsed.TotalMilliseconds; $cpu += $p.TotalProcessorTime.TotalMilliseconds; $p.Dispose()
    Start-Sleep -Milliseconds 200
  }
  $ws = $wall | Sort-Object; $cs = $cpu | Sort-Object
  Say ("cost $name : wall median $([int]$ws[10]) ms, max $([int]$ws[19]) ms; cpu median $([int]$cs[10]) ms, max $([int]$cs[19]) ms")
}
$n = @(Get-CimInstance Win32_Process).Count
Say "processes: $n"
Cost @('ps', '--json') 'ps'
Cost @('files', '--json', "$pidOf") 'files'
