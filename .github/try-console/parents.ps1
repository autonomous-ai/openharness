# Writes the parents of this PowerShell (hook.cmd, then the shell Muse ran it with, up) with their command lines.
param([string]$Event)
$out = "C:\musetest\hookparents-$Event.txt"
$id = $PID; $lines = @()
for ($i = 0; $i -lt 8 -and $id; $i++) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if (-not $p) { break }
  $lines += "$($p.ProcessId) $($p.Name) :: $($p.CommandLine)"
  $id = $p.ParentProcessId
}
$lines | Set-Content -LiteralPath $out -Encoding utf8
