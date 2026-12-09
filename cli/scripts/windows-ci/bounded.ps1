# Runs a command with a bound: its stdout and stderr go to files, past -Seconds its whole tree is ended, and what it
# wrote is printed either way. Exits with the command's exit code, 124 when the bound fired (as GNU timeout does), 127
# when it did not start. Call it with & so $LASTEXITCODE carries that.
# Why: the GitHub runner ends a step only once the shell's stdout and stderr pipes close, and its kill reaches only the
# shell's process tree. A process holding an inherited copy of those pipes outside that tree holds the step past every
# timeout: in run 48392824396 the OpenCode step hung to the job's 30-minute limit, as `node --import tsx` starts
# esbuild's service with stderr inherited. Here the command inherits files, so the shell running this ends on the bound.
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

# Start-Process joins -ArgumentList with spaces, unquoted, in both PowerShells: quote each argument as
# CommandLineToArgvW reads it back (backslashes doubled only before a quote and at the end).
function Quote([string]$argument) {
  if ($argument -and $argument -notmatch '[\s"]') { return $argument }
  '"' + (($argument -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

$out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()
$start = @{ FilePath = $FilePath; NoNewWindow = $true; PassThru = $true; RedirectStandardOutput = $out; RedirectStandardError = $err }
$start.WorkingDirectory = (Get-Location -PSProvider FileSystem).ProviderPath
if ($ArgumentList.Count) { $start.ArgumentList = @($ArgumentList | ForEach-Object { Quote $_ }) -join ' ' }
$verdict = @()
$p = $null
# Start-Process creates the process with every inheritable handle of this shell, not only the files named above: the
# command would still hold this shell's stdout and stderr, and node's spawn (libuv) hands them on to its own children.
# So they are not inheritable while it starts, and are again after, for the native commands that follow.
Add-Type -Namespace HarnessBounded -Name Handles -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int which);
[DllImport("kernel32.dll")] public static extern bool GetHandleInformation(IntPtr handle, out int flags);
[DllImport("kernel32.dll")] public static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);
'@
$held = @(@(-11, -12) | ForEach-Object {
  $handle = [HarnessBounded.Handles]::GetStdHandle($_)
  $flags = 0
  if ([HarnessBounded.Handles]::GetHandleInformation($handle, [ref]$flags) -and ($flags -band 1)) {
    [void][HarnessBounded.Handles]::SetHandleInformation($handle, 1, 0)
    $handle
  }
})
try { $p = Start-Process @start -ErrorAction Stop } catch { $verdict += "${Name}: did not start: $($_.Exception.Message)"; $code = 127 }
finally { foreach ($handle in $held) { [void][HarnessBounded.Handles]::SetHandleInformation($handle, 1, 1) } }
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
