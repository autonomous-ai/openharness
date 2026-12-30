# Watches one console program's screen and its newest session.jsonl every 50 ms; logs each change with the time.
param([int]$TargetPid, [string]$DataDir, [string]$Log, [string]$StopFile)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class W {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X; public short Y; }
  [StructLayout(LayoutKind.Sequential)] public struct SMALL_RECT { public short Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct CSBI { public COORD dwSize; public COORD dwCursorPosition; public ushort wAttributes; public SMALL_RECT srWindow; public COORD dwMaximumWindowSize; }
  [DllImport("kernel32.dll")] public static extern bool GetConsoleScreenBufferInfo(IntPtr h, out CSBI i);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool ReadConsoleOutputCharacterW(IntPtr h, StringBuilder b, uint n, COORD c, out uint r);
  static IntPtr h;
  public static bool Attach(uint pid) { FreeConsole(); if (!AttachConsole(pid)) return false; h = CreateFileW("CONOUT$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); return true; }
  public static string Screen() {
    CSBI i; if (!GetConsoleScreenBufferInfo(h, out i)) return null;
    int width = i.srWindow.Right - i.srWindow.Left + 1; var sb = new StringBuilder();
    for (short y = i.srWindow.Top; y <= i.srWindow.Bottom; y++) { var line = new StringBuilder(width); uint r; var c = new COORD(); c.X = i.srWindow.Left; c.Y = y; ReadConsoleOutputCharacterW(h, line, (uint)width, c, out r); string row = line.ToString(0, (int)Math.Min(r, (uint)line.Length)).TrimEnd(); if (row.Length > 0) sb.Append(row).Append('\n'); }
    return sb.ToString();
  }
}
'@
$lines = New-Object System.Collections.Generic.List[string]
function Note($s) { $lines.Add((Get-Date).ToString('HH:mm:ss.fff') + ' ' + $s) }
if (-not [W]::Attach([uint32]$TargetPid)) { Note 'attach failed' }
$last = ''; $lastLen = -1; $lastFile = ''
while (-not (Test-Path -LiteralPath $StopFile)) {
  $s = [W]::Screen()
  if ($null -ne $s) {
    # The rows that tell the state: a turn, queued input, a question, the box.
    $state = (($s -split "`n") | Where-Object { $_ -match 'Working|Queued|Hooks running|Do you trust|Set up the|Colors for|Allow|approve|permission|^\S*\s*[>\u276F] ' } | Select-Object -First 6) -join ' | '
    if ($state -ne $last) { Note ('screen: ' + $state); $last = $state }
  }
  $f = Get-ChildItem -Path $DataDir -Recurse -Filter 'session.jsonl' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
  if ($f) { if ($f.FullName -ne $lastFile -or $f.Length -ne $lastLen) { Note ("jsonl: $($f.Length) bytes"); $lastLen = $f.Length; $lastFile = $f.FullName } }
  Start-Sleep -Milliseconds 50
}
[IO.File]::WriteAllLines($Log, $lines)
