# Runs a command with two bounds: its stdout and stderr go to files; past -Seconds, or once the machine's free memory
# falls under -MinFreeMB, its whole tree is ended, and so is every process that runs from an -AlsoEnd folder; what it
# wrote is printed either way. Exits with the command's exit code, 124 on the time bound (as GNU timeout does), 125 on
# the memory bound, 127 when it did not start. Call it with & so $LASTEXITCODE carries that.
# Why files and ShellExecute: the GitHub runner ends a step only once the shell's stdout and stderr pipes close, and its
# kill reaches only the shell's process tree, so a process outside that tree holding an inherited copy of those pipes
# would hold the step past every timeout (#5065 took that for the cause of run 48392824396's hang; no log showed it).
# So the command starts through ShellExecuteEx (Start-Process with neither -NoNewWindow nor -RedirectStandard*), which
# hands the new process no handle at all: only this shell holds the runner's pipes, and it ends on the bound.
# Start-Process's other way, CreateProcess, hands on every inheritable handle of this shell, and in run 48413282406 one
# of them still reached the pipe under Windows PowerShell 5.1 with the standard handles made non-inheritable. A hidden
# cmd.exe runs the command and writes its output to the files.
# Why the memory bound: in runs 48485187304 and 48490726042 the OpenCode bind step still hung to the job's 30-minute
# limit and left no log, and in run 48467047107 its pwsh died "Out of memory." 5 minutes into the bind and the next
# step's pwsh crashed. A runner out of memory runs no timeout, so this ends the step while memory is left, naming the
# processes that hold the most first. What grows is outside the command's tree (OpenCode, which the Harness daemon
# starts): -AlsoEnd names the folders whose processes are ended too.
# Runs under Windows PowerShell 5.1 (check-install.ps1) and pwsh 7 (windows.yml). Stays ASCII: Windows PowerShell reads
# a .ps1 without a BOM in the ANSI code page.
param(
  [Parameter(Mandatory)][int]$Seconds,
  [Parameter(Mandatory)][string]$Name,
  [Parameter(Mandatory)][string]$FilePath,
  [string[]]$ArgumentList = @(),
  # Free commit, what an allocation takes from: under it the runner is close to running out of memory.
  [int]$MinFreeMB = 2048,
  # Folders whose processes are ended on either bound, as they may run outside the command's tree.
  [string[]]$AlsoEnd = @()
)
# Not Stop: under it Windows PowerShell 5.1 turns taskkill's stderr, redirected by 2>&1, into an error that ends this.
$ErrorActionPreference = 'Continue'

# Every part of cmd.exe's line is quoted, so cmd takes none of its characters for its own, and the command reads each
# argument back whole (CommandLineToArgvW): with no double quote inside (refused below), only backslashes at the end
# are doubled.
function Quote([string]$argument) { '"' + ($argument -replace '(\\+)$', '$1$1') + '"' }

$out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
$verdict = @()
$p = $null
# Inside quotes cmd.exe still expands %VAR% and ends the command at a line break, and a double quote would leave the
# rest of the line outside quotes, where & | < > ( ) ^ act. Escaping for cmd and then again for the command's own
# reading is easy to get wrong, and the callers pass paths, flags and words: such a part is refused, nothing runs. A
# missing file is told here too, as cmd.exe would start and only say it found nothing to run.
$refused = @(@($FilePath) + $ArgumentList + @($out, $err) | Where-Object { $_ -match '["%\r\n]' })
if ($refused.Count) { $verdict += "${Name}: not started: cmd.exe would not pass on $($refused[0]) whole"; $code = 127 }
elseif (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) { $verdict += "${Name}: did not start: no file at $FilePath"; $code = 127 }
else {
  $line = @(@($FilePath) + $ArgumentList | ForEach-Object { Quote $_ }) -join ' '
  # /d: no AutoRun command first. /v:off: ! stays literal whatever the registry says. /s /c: cmd takes off only the
  # first and the last quote, and exits with the command's exit code. The environment carries over, and so does the
  # working folder: with no -WorkingDirectory both PowerShells give ShellExecuteEx the current file-system location.
  try { $p = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /v:off /s /c `"$line > $(Quote $out) 2> $(Quote $err)`"" -WindowStyle Hidden -PassThru -ErrorAction Stop }
  catch { $verdict += "${Name}: did not start: $($_.Exception.Message)"; $code = 127 }
}
if ($p) {
  # Read now: Windows PowerShell 5.1 leaves ExitCode empty once the process has ended if its handle was never opened.
  $null = $p.Handle
  # Waits of 2 s at most, the memory read between them. $bound says which fired: the command may exit 124 itself.
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $bound = $null
  while ($true) {
    if ($p.WaitForExit([int][Math]::Max(0, [Math]::Min(2000, $Seconds * 1000 - $clock.ElapsedMilliseconds)))) { $code = $p.ExitCode; break }
    if ($clock.ElapsedMilliseconds -ge $Seconds * 1000) { $code = 124; $bound = "after $Seconds s"; break }
    # A read that fails ends nothing: the command waits on under its time bound.
    $free = $null
    try { $free = [int64]((Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 5 -ErrorAction Stop).FreeVirtualMemory / 1024) } catch { }
    if ($null -ne $free -and $free -lt $MinFreeMB) {
      $code = 125; $bound = "under $MinFreeMB MB of memory free"
      # Printed at once, ahead of the command's output: a runner this short of memory may not live to print the rest.
      Write-Host "${Name}: ended with $free MB of memory free, under $MinFreeMB MB"
      # Names and pids only: a command line or a path can carry a token. The parent is named only if it started no
      # later than the child, so a pid Windows gave again is not taken for it.
      $byId = @{}
      try { Get-CimInstance Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop | ForEach-Object { $byId[[int]$_.ProcessId] = $_ } } catch { }
      $most = @(Get-Process | Sort-Object PrivateMemorySize64 -Descending | Select-Object -First 5 | ForEach-Object {
        $self = $byId[[int]$_.Id]
        $ppid = if ($self) { [int]$self.ParentProcessId } else { $null }
        $parent = if ($null -ne $ppid) { $byId[$ppid] } else { $null }
        $of = if ($parent -and $parent.CreationDate -le $self.CreationDate) { "parent $([IO.Path]::GetFileNameWithoutExtension($parent.Name)) pid $ppid" } else { "parent pid $ppid" }
        "$($_.ProcessName) (pid $($_.Id), $of) $([int64]($_.PrivateMemorySize64 / 1MB)) MB"
      })
      Write-Host "${Name}: the most memory: $($most -join ', ')"
      break
    }
  }
  if ($bound) {
    # What runs from an -AlsoEnd folder may be outside the command's tree: OpenCode is started by the Harness daemon.
    # First, before the command's own tree: on the memory bound it is what grows, and the margin left is small.
    # Never this shell or its parents, wherever they run from: the step would lose its report.
    if ($AlsoEnd.Count) {
      $all = @()
      try { $all = @(Get-CimInstance Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop) } catch { $verdict += "${Name}: what runs under $($AlsoEnd -join ', ') could not be listed: $($_.Exception.Message)" }
      $mine = @()
      $id = $PID
      while ($id -and $mine -notcontains $id) { $mine += $id; $id = @($all | Where-Object { $_.ProcessId -eq $id })[0].ParentProcessId }
      foreach ($folder in $AlsoEnd) {
        # As given and as GetFullPath writes it, which expands a short name (RUNNER~1, as TEMP holds on a runner): a
        # process's path may be in either form. With the trailing \, C:\a takes in nothing from C:\ab.
        $prefixes = @($folder, $(try { [IO.Path]::GetFullPath($folder) } catch { $folder })) | ForEach-Object { $_.TrimEnd('\') + '\' }
        $ended = @(); $kept = @()
        foreach ($under in @($all | Where-Object {
          $path = $_.ExecutablePath
          $path -and $mine -notcontains $_.ProcessId -and @($prefixes | Where-Object { $path.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count
        })) {
          $named = "$([IO.Path]::GetFileNameWithoutExtension($under.Name)) (pid $($under.ProcessId))"
          # Gone since the listing, or its pid given to another process: nothing to end.
          $running = Get-Process -Id $under.ProcessId -ErrorAction SilentlyContinue
          if (-not $running -or $running.ProcessName -ne [IO.Path]::GetFileNameWithoutExtension($under.Name)) { continue }
          try {
            $running.Kill()
            if ($running.WaitForExit(5000)) { $ended += $named } else { $kept += "$named did not exit" }
          } catch { $kept += "$named $($_.Exception.Message)" }
        }
        if ($ended.Count) { $verdict += "${Name}: ended under ${folder}: $($ended -join ', ')" }
        if ($kept.Count) { $verdict += "${Name}: could not end under ${folder}: $($kept -join ', ')" }
      }
    }
    # Listed before the kill, which leaves nothing to list: the tree by ParentProcessId, as taskkill /T walks it. A
    # child starts no earlier than its parent, so a pid Windows gave again to an unrelated process is not taken in.
    $tree = @()
    try {
      $all = @(Get-CimInstance Win32_Process -OperationTimeoutSec 5 -ErrorAction Stop)
      $tree = @($all | Where-Object { $_.ProcessId -eq $p.Id })
      for ($i = 0; $i -lt $tree.Count; $i++) {
        $parent = $tree[$i]
        $tree += @($all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate -and $tree.ProcessId -notcontains $_.ProcessId })
      }
    } catch { $verdict += "${Name}: its processes could not be listed: $($_.Exception.Message)" }
    # Over SSH a standard user is refused taskkill (docs/windows-rules.md) and the command runs on: say so, in its
    # words. taskkill exits non-zero too when it ends the command but is refused a child, which runs on.
    $said = (& taskkill.exe /PID $p.Id /T /F 2>&1 | ForEach-Object { "$_" }) -join ' '
    $refused = $LASTEXITCODE
    if ($p.WaitForExit(5000)) { $verdict += "${Name}: killed $bound$(if ($refused) { ", not its whole tree: $said" })" }
    else { $verdict += "${Name}: could not be ended ${bound}: $said" }
    $left = @($tree | Where-Object {
      $alive = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
      $alive -and $alive.ProcessName -eq [IO.Path]::GetFileNameWithoutExtension($_.Name)
    })
    if ($left.Count) { $verdict += "${Name}: still running after taskkill: $(($left | ForEach-Object { "$($_.Name) (pid $($_.ProcessId))" }) -join ', ')" }
  }
}

# Shared for writing: a process the kill did not reach may still hold the file open.
foreach ($file in @($out, $err)) {
  try {
    $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite, Delete')
    try { $text = (New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd() } finally { $stream.Dispose() }
    if ($text) { Write-Host $text.TrimEnd() }
  } catch { Write-Host "${Name}: its output could not be read: $($_.Exception.Message)" }
}
$verdict | ForEach-Object { Write-Host $_ }
Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue
exit $code
