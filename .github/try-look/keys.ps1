# keys.ps1 -TargetPid <pid> -Do type|enter|read [-TextFile <utf8 file>] -Out <file>
# Attaches to the console of the process with that pid (only ever the Muse this test started), writes key events
# (WriteConsoleInput) or reads the visible screen (ReadConsoleOutputCharacter), then detaches.
param([int]$TargetPid, [string]$Do, [string]$TextFile, [string]$Out, [string]$Form = 'auto', [int]$EnterDelayMs = 300)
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
  [StructLayout(LayoutKind.Sequential)] public struct CCI { public uint dwSize; public int bVisible; }
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetConsoleCursorInfo(IntPtr h, out CCI i);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern bool ReadConsoleOutputCharacterW(IntPtr h, StringBuilder b, uint n, COORD c, out uint r);
  public static IntPtr Open(string name) { return CreateFileW(name, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero); }
  // Forms: auto (a key on the layout, else a packet), A (key + SHIFT state), Ashift (A with VK_SHIFT down/up around it),
  // B (VK_PACKET per UTF-16 unit), C (the base letter's key carrying the letter), back (that many Backspaces).
  static void Add(System.Collections.Generic.List<KEY_INPUT> l, ushort vk, char ch, uint state) { l.Add(Key(1, vk, ch, state)); l.Add(Key(0, vk, ch, state)); }
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetConsoleMode(IntPtr h, out uint m);
  public static string Mode(uint pid) { FreeConsole(); if (!AttachConsole(pid)) return "attach failed"; IntPtr h = Open("CONIN$"); uint m; bool ok = GetConsoleMode(h, out m); IntPtr o = Open("CONOUT$"); uint n; bool ok2 = GetConsoleMode(o, out n); CloseHandle(h); CloseHandle(o); FreeConsole(); return (ok ? "in 0x" + m.ToString("X") : "none") + (ok2 ? " out 0x" + n.ToString("X") : ""); }
  static void Letter(System.Collections.Generic.List<KEY_INPUT> l, char ch, string form) {
    short scan = VkKeyScanW(ch);
    if (form == "B" || (form == "auto" && scan == -1)) { var k = Key(1, 0xE7, ch, 0); k.wVirtualScanCode = 0; l.Add(k); k.bKeyDown = 0; l.Add(k); return; }
    if (form == "C") { string d = ch.ToString().Normalize(NormalizationForm.FormD); short bs = VkKeyScanW(d[0]); ushort bvk = bs == -1 ? (ushort)0xE7 : (ushort)(bs & 0xFF); Add(l, bvk, ch, 0); return; }
    if (scan == -1) { var k = Key(1, 0xE7, ch, 0); k.wVirtualScanCode = 0; l.Add(k); k.bKeyDown = 0; l.Add(k); return; }
    ushort vk = (ushort)(scan & 0xFF); bool shift = (scan & 0x100) != 0; uint state = shift ? 0x10u : 0u;
    if (form == "Ashift" && shift) l.Add(Key(1, 0x10, '\0', 0x10));
    Add(l, vk, ch, state);
    if (form == "Ashift" && shift) l.Add(Key(0, 0x10, '\0', 0));
  }
  public static string Type(uint pid, string text, string form, bool enter, int enterDelayMs, ushort vkOnly) {
    FreeConsole(); if (!AttachConsole(pid)) return "attach failed " + Marshal.GetLastWin32Error();
    IntPtr h = Open("CONIN$"); var list = new System.Collections.Generic.List<KEY_INPUT>();
    if (form == "paste" || form == "pastekey") {
      foreach (char ch in "\x1b[200~" + text + "\x1b[201~") { if (form == "pastekey") Letter(list, ch, "auto"); else Add(list, 0, ch, 0); }
    } else
    if (form == "back") { for (int i = 0; i < text.Length; i++) Add(list, 0x08, '\b', 0); }
    else foreach (char ch in text) Letter(list, ch, form);
    if (vkOnly != 0) Add(list, vkOnly, '\0', 0);
    uint w = 0, w2 = 0; bool ok = list.Count == 0 || WriteConsoleInput(h, list.ToArray(), (uint)list.Count, out w); int err = Marshal.GetLastWin32Error();
    string more = "";
    if (ok && enter) { if (enterDelayMs > 0) System.Threading.Thread.Sleep(enterDelayMs); var e = new System.Collections.Generic.List<KEY_INPUT>(); Add(e, 0x0D, '\r', 0); ok = WriteConsoleInput(h, e.ToArray(), 2, out w2); err = Marshal.GetLastWin32Error(); more = " + enter " + w2 + " after " + enterDelayMs + " ms"; }
    CloseHandle(h); FreeConsole(); return ok ? "wrote " + w + " of " + list.Count + " events" + more : "write failed " + err;
  }
  public static string LastCodes = "";
  public static string Read(uint pid) {
    FreeConsole(); if (!AttachConsole(pid)) return "attach failed " + Marshal.GetLastWin32Error();
    IntPtr h = Open("CONOUT$"); CSBI i; CCI cci; if (!GetConsoleScreenBufferInfo(h, out i)) { int e = Marshal.GetLastWin32Error(); CloseHandle(h); FreeConsole(); return "info failed " + e; }
    var sb = new StringBuilder(); sb.AppendLine("buffer " + i.dwSize.X + "x" + i.dwSize.Y + " window " + i.srWindow.Left + "," + i.srWindow.Top + "-" + i.srWindow.Right + "," + i.srWindow.Bottom + " cursor " + i.dwCursorPosition.X + "," + i.dwCursorPosition.Y + " visible " + (GetConsoleCursorInfo(h, out cci) ? (cci.bVisible != 0 ? "yes" : "no") : "unknown"));
    int width = i.srWindow.Right - i.srWindow.Left + 1; var codes = new StringBuilder();
    for (short y = i.srWindow.Top; y <= i.srWindow.Bottom; y++) { var line = new StringBuilder(width); uint r; var c = new COORD(); c.X = i.srWindow.Left; c.Y = y; ReadConsoleOutputCharacterW(h, line, (uint)width, c, out r); string row = line.ToString(0, (int)Math.Min(r, (uint)line.Length)).TrimEnd(); sb.AppendLine(row); codes.Append("row " + y + ":"); foreach (char ch in row) codes.Append(" " + ((int)ch).ToString("X4")); codes.AppendLine(); }
    LastCodes = codes.ToString();
    CloseHandle(h); FreeConsole(); return sb.ToString();
  }
}
'@
$p = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
if (-not $p -or ($p.ProcessName -notlike 'muse*' -and $p.ProcessName -ne 'cmd' -and $p.ProcessName -ne 'powershell')) { "refused: pid $TargetPid is not a muse process"; exit 2 }
$utf8 = New-Object Text.UTF8Encoding $false
if ($Do -eq 'mode') { $r = [Con]::Mode([uint32]$TargetPid) }
elseif ($Do -eq 'read') { $r = [Con]::Read([uint32]$TargetPid); [IO.File]::WriteAllText(($Out -replace '\.txt$', '.codes.txt'), [Con]::LastCodes, $utf8) }
else {
  $text = if ($TextFile) { [IO.File]::ReadAllText($TextFile, $utf8) } else { '' }
  $vk = switch ($Do) { 'down' { 0x28 } 'up' { 0x26 } 'esc' { 0x1B } default { 0 } }
  $r = [Con]::Type([uint32]$TargetPid, $text, $Form, ($Do -eq 'typeenter' -or $Do -eq 'enter'), $EnterDelayMs, [uint16]$vk)
}
[IO.File]::WriteAllText($Out, $r, $utf8)
"done: $Do"
