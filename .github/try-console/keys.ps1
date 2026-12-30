# keys.ps1 -TargetPid <pid> -Do type|enter|read [-TextFile <utf8 file>] -Out <file>
# Attaches to the console of the process with that pid (only ever the Muse this test started), writes key events
# (WriteConsoleInput) or reads the visible screen (ReadConsoleOutputCharacter), then detaches.
param([int]$TargetPid, [string]$Do, [string]$TextFile, [string]$Out)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Con {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern short VkKeyScanW(char ch);
  [DllImport("user32.dll")] public static extern uint MapVirtualKeyW(uint code, uint type);
  static KEY_INPUT Key(int down, ushort vk, char ch, uint state) { var k = new KEY_INPUT(); k.EventType = 1; k.bKeyDown = down; k.wRepeatCount = 1; k.wVirtualKeyCode = vk; k.wVirtualScanCode = (ushort)MapVirtualKeyW(vk, 0); k.UnicodeChar = ch; k.dwControlKeyState = state; return k; }
  [StructLayout(LayoutKind.Explicit, CharSet=CharSet.Unicode)] public struct KEY_INPUT {
    [FieldOffset(0)] public ushort EventType; [FieldOffset(4)] public int bKeyDown; [FieldOffset(8)] public ushort wRepeatCount;
    [FieldOffset(10)] public ushort wVirtualKeyCode; [FieldOffset(12)] public ushort wVirtualScanCode; [FieldOffset(14)] public char UnicodeChar; [FieldOffset(16)] public uint dwControlKeyState; }
  [DllImport("kernel32.dll", SetLastError=true, EntryPoint="WriteConsoleInputW")] public static extern bool WriteConsoleInput(IntPtr h, KEY_INPUT[] r, uint n, out uint w);
  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X; public short Y; }
  [StructLayout(LayoutKind.Sequential)] public struct SMALL_RECT { public short Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct CSBI { public COORD dwSize; public COORD dwCursorPosition; public ushort wAttributes; public SMALL_RECT srWindow; public COORD dwMaximumWindowSize; }
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetConsoleScreenBufferInfo(IntPtr h, out CSBI i);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool ReadConsoleOutputCharacterW(IntPtr h, StringBuilder b, uint n, COORD c, out uint r);
  public static IntPtr Open(string name) { return CreateFileW(name, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); }
  public static string Type(uint pid, string text, bool enter, ushort vkOnly) {
    FreeConsole(); if (!AttachConsole(pid)) return "attach failed " + Marshal.GetLastWin32Error();
    IntPtr h = Open("CONIN$"); var list = new System.Collections.Generic.List<KEY_INPUT>();
    foreach (char ch in text) {
      // A letter on the keyboard goes as its key (with Shift when it needs it); any other letter as a packet, as an IME or a paste gives it.
      short scan = VkKeyScanW(ch); ushort vk = scan == -1 ? (ushort)0xE7 : (ushort)(scan & 0xFF); uint state = (scan != -1 && (scan & 0x100) != 0) ? 0x10u : 0u;
      list.Add(Key(1, vk, ch, state)); list.Add(Key(0, vk, ch, state)); }
    if (vkOnly != 0) { list.Add(Key(1, vkOnly, '\0', 0)); list.Add(Key(0, vkOnly, '\0', 0)); }
    if (enter) { list.Add(Key(1, 0x0D, '\r', 0)); list.Add(Key(0, 0x0D, '\r', 0)); }
    uint w; bool ok = WriteConsoleInput(h, list.ToArray(), (uint)list.Count, out w); int err = Marshal.GetLastWin32Error();
    CloseHandle(h); FreeConsole(); return ok ? "wrote " + w + " of " + list.Count + " events" : "write failed " + err;
  }
  public static string Read(uint pid) {
    FreeConsole(); if (!AttachConsole(pid)) return "attach failed " + Marshal.GetLastWin32Error();
    IntPtr h = Open("CONOUT$"); CSBI i; if (!GetConsoleScreenBufferInfo(h, out i)) { int e = Marshal.GetLastWin32Error(); CloseHandle(h); FreeConsole(); return "info failed " + e; }
    var sb = new StringBuilder(); sb.AppendLine("buffer " + i.dwSize.X + "x" + i.dwSize.Y + " window " + i.srWindow.Left + "," + i.srWindow.Top + "-" + i.srWindow.Right + "," + i.srWindow.Bottom + " cursor " + i.dwCursorPosition.X + "," + i.dwCursorPosition.Y);
    int width = i.srWindow.Right - i.srWindow.Left + 1;
    for (short y = i.srWindow.Top; y <= i.srWindow.Bottom; y++) { var line = new StringBuilder(width); uint r; var c = new COORD(); c.X = i.srWindow.Left; c.Y = y; ReadConsoleOutputCharacterW(h, line, (uint)width, c, out r); sb.AppendLine(line.ToString(0, (int)Math.Min(r, (uint)line.Length)).TrimEnd()); }
    CloseHandle(h); FreeConsole(); return sb.ToString();
  }
}
'@
$p = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
if (-not $p -or ($p.ProcessName -notlike 'muse*' -and $p.ProcessName -ne 'cmd')) { "refused: pid $TargetPid is not a muse process"; exit 2 }
$utf8 = New-Object Text.UTF8Encoding $false
if ($Do -eq 'read') { $r = [Con]::Read([uint32]$TargetPid) }
elseif ($Do -eq 'type') { $r = [Con]::Type([uint32]$TargetPid, [IO.File]::ReadAllText($TextFile, $utf8), $false, 0) }
elseif ($Do -eq 'typeenter') { $r = [Con]::Type([uint32]$TargetPid, [IO.File]::ReadAllText($TextFile, $utf8), $true, 0) }
elseif ($Do -eq 'enter') { $r = [Con]::Type([uint32]$TargetPid, '', $true, 0) }
elseif ($Do -eq 'down') { $r = [Con]::Type([uint32]$TargetPid, '', $false, 0x28) }
elseif ($Do -eq 'esc') { $r = [Con]::Type([uint32]$TargetPid, '', $false, 0x1B) }
[IO.File]::WriteAllText($Out, $r, $utf8)
"done: $Do"
