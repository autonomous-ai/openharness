# Runs a command with a bound: its stdout and stderr go to files, past -Seconds its whole tree is ended, and what it
# wrote is printed either way. Exits with the command's exit code, 124 when the bound fired (as GNU timeout does), 127
# when it did not start. Call it with & so $LASTEXITCODE carries that.
# Why: the GitHub runner ends a step only once the shell's stdout and stderr pipes close, and its kill reaches only the
# shell's process tree. A process holding an inherited copy of those pipes outside that tree holds the step past every
# timeout: in run 48392824396 the OpenCode step hung to the job's 30-minute limit, as `node --import tsx` starts
# esbuild's service with stderr inherited. So the command starts through ShellExecuteEx (Start-Process with neither
# -NoNewWindow nor -RedirectStandard*), which hands the new process no handle at all: only this shell holds the
# runner's pipes, and it ends on the bound. Start-Process's other way, CreateProcess, hands on every inheritable handle
# of this shell, and in run 48413282406 one of them still reached the pipe under Windows PowerShell 5.1 with the
# standard handles made non-inheritable. A hidden cmd.exe runs the command and writes its output to the files.
# Runs under Windows PowerShell 5.1 (check-install.ps1) and pwsh 7 (windows.yml). Stays ASCII: Windows PowerShell reads
# a .ps1 without a BOM in the ANSI code page.
param(
  [Parameter(Mandatory)][int]$Seconds,
  [Parameter(Mandatory)][string]$Name,
  [Parameter(Mandatory)][string]$FilePath,
  [string[]]$ArgumentList = @()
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
  if ($p.WaitForExit($Seconds * 1000)) { $code = $p.ExitCode }
  else {
    $code = 124
    # Listed before the kill, which leaves nothing to list: the tree by ParentProcessId, as taskkill /T walks it. A
    # child starts no earlier than its parent, so a pid Windows gave again to an unrelated process is not taken in.
    $tree = @()
    try {
      $all = @(Get-CimInstance Win32_Process -ErrorAction Stop)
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
    if ($p.WaitForExit(5000)) { $verdict += "${Name}: killed after $Seconds s$(if ($refused) { ", not its whole tree: $said" })" }
    else { $verdict += "${Name}: did not exit in $Seconds s and could not be ended: $said" }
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
