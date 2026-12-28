# Throwaway: the review app's footer, each of its tooltips held, and its menu, as the screen shows them.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Rv -Name Win -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
'@
[Rv.Win]::SetProcessDPIAware() | Out-Null
New-Item -ItemType Directory -Force shots | Out-Null
function Shot($name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $image = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($image)
  $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $b.Size)
  $image.Save((Join-Path (Resolve-Path shots) "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $image.Dispose()
}
function Point($x, $y) {
  # Two steps, so that the app is told of a move.
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point ($x - 3), $y
  Start-Sleep -Milliseconds 150
  [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point $x, $y
}
$exe = Get-ChildItem build\windows -Recurse -Filter harness-desktop.exe | Where-Object FullName -match 'Debug' | Select-Object -First 1
$app = Start-Process $exe.FullName -PassThru
try {
  $deadline = (Get-Date).AddSeconds(60)
  do { Start-Sleep -Milliseconds 500; $app.Refresh() } while ($app.MainWindowHandle -eq [IntPtr]::Zero -and -not $app.HasExited -and (Get-Date) -lt $deadline)
  if ($app.HasExited -or $app.MainWindowHandle -eq [IntPtr]::Zero) { Shot 'no-window'; throw 'the review app shows no window' }
  [Rv.Win]::SetForegroundWindow($app.MainWindowHandle) | Out-Null
  Start-Sleep -Seconds 8
  $r = New-Object Rv.Win+RECT
  [Rv.Win]::GetWindowRect($app.MainWindowHandle, [ref]$r) | Out-Null
  "window $($r.Left),$($r.Top) $($r.Right),$($r.Bottom)"
  $y = $r.Bottom - 26
  Point ($r.Left + 500) ($r.Top + 300); Start-Sleep -Seconds 1; Shot 'footer'
  for ($x = $r.Left + 20; $x -lt $r.Right - 20; $x += 40) {
    Point ($r.Left + 500) ($r.Top + 300); Start-Sleep -Milliseconds 400
    Point $x $y; Start-Sleep -Milliseconds 1500; Shot ('held-{0:d4}' -f $x)
  }
} finally { if (-not $app.HasExited) { Stop-Process -Id $app.Id } }
