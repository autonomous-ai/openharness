# End to end on Windows: a debug build's NSIS installer, installed per user, against the fake CLI
# (src-tauri/tests/fake-harness.cmd).
#
#   pwsh device-app/scripts/e2e/windows.ps1 -Installer <setup.exe> [-Out <folder>]
#   pwsh device-app/scripts/e2e/windows.ps1 -Update <OUT> [-Out <folder>]
#   pwsh device-app/scripts/e2e/windows.ps1 -Installer <setup.exe> -Screens <folder> [-Out <folder>]
#
# -Update first installs update-pair.sh's 0.0.1 from OUT on a full virtual disk, where OUT's 0.0.2 installer's copy
# fails, which puts 0.0.1 back and starts it again (GitHub-hosted runners only). It then installs 0.0.1 in its own
# folder, runs OUT's 0.0.2 installer over it with a copy that fails, which puts 0.0.1 back and starts it again, and
# with a harness-device.exe it may neither move nor write, which leaves 0.0.1 and starts it again, serves
# OUT on 127.0.0.1:8765 and checks that 0.0.1 becomes 0.0.2, quiet (/S) as the updater runs its installer, then runs
# OUT's 0.0.2 installer over a hung 0.0.2, over a harness-device.exe held as a virus scanner holds it, and over a
# harness-device.exe another program holds, and checks that the app removes a harness-device.exe.old as it starts.
# -Screens saves what a person sees as PNGs in the folder, for a person to judge: the shortcuts, the tray icon on a dark
# then a light taskbar, its menu, About, and Explorer showing the logs' zip. It clicks Start at login off, on and off,
# against the registry. For the run it sets this account's taskbar theme and shows the app's tray icon in the taskbar,
# which Clean-Up undoes.
#
# Prints `ok: <check>` for each check, `note:` for what it saw but does not judge, and stops at the first
# `FAILED: <check>`, exiting 1. It stops before it starts, exiting 2, when this account has a Harness Device, its data or
# its login item already, or a Harness CLI: it makes and removes only what it installed. Everything the app runs is the
# fake CLI or the test's own programs; never an account, a backend or the CDN. -Out keeps the app's log, the fake CLI's
# files of each part, and the foreground changes Windows reported beside the front check's steps.
#
# The app reads its folders from Windows (the known folders), not from USERPROFILE or LOCALAPPDATA, so it runs in this
# account's own: run it only in a throwaway Windows account (the VM kit's user-add) or on a GitHub runner. It opens the
# default browser, a cmd window, and presses Alt and moves the mouse to bring windows to the front; for the run conhost
# hosts the account's console windows, which Clean-Up undoes. One check changes the machine and runs only on a
# GitHub-hosted runner (RUNNER_ENVIRONMENT): the install line's, which an Image File Execution Options entry sends to a
# stand-in for Windows PowerShell so the line is seen, never run.
[CmdletBinding(DefaultParameterSetName = 'install')]
param(
  [Parameter(Mandatory, ParameterSetName = 'install')]
  [Parameter(Mandatory, ParameterSetName = 'screens')][string]$Installer,
  [Parameter(Mandatory, ParameterSetName = 'update')][string]$Update,
  [Parameter(Mandatory, ParameterSetName = 'screens')][string]$Screens,
  [string]$Out)
$ErrorActionPreference = 'Stop'

# Every wait ends on what it waits for, bounded by this; an update by UPDATE_WAIT, from the launch. The update's first
# installer waits out the hook's 30 s on harness-device.exe, and the 0.0.1 it starts again waits 2 checks (120 s) before
# it downloads and installs again: 240 s more than an update that installs at once.
#
# -Update's time, typical then bound, inside the step's 15 minutes (ci.yml): the full disk, its making 10 s, 0.0.1's /S
# install on it 20 s, the quiet installer's failure and put back 10 s, the uninstall and the disk's removal 15 s: about
# 55 s (WAIT, 300 s, INSTALLER_WAIT, WAIT, WAIT, WAIT). The tools and 0.0.1's /S install, about 60 s (300 s).
# The put back over 0.0.1: the block's start 1 s, the silent installer's start, failure and put back once the 8 s
# block ends 10 s, 0.0.1 started again and stopped 5 s: about 16 s (WAIT, INSTALLER_WAIT, WAIT, WAIT, WAIT, WAIT). The
# refused move aside: the deny 1 s, the silent installer's start and failure, with no wait, 10 s, 0.0.1 started
# again and stopped 5 s: about 16 s (WAIT, INSTALLER_WAIT, WAIT, WAIT, WAIT). The main flow, from the launch: the first check and download 15 s, the first installer's wait 30 s, the second 0.0.1's 2
# checks 120 s, its download and install 15 s, the hold's 10 s, 0.0.2's first check and the next a minute later 70 s:
# about 262 s, bounded by UPDATE_WAIT (540 s). The hung 0.0.2: the installer's wait 30 s, ending it and the install
# 15 s, the new app 5 s: about 50 s
# (INSTALLER_WAIT then WAIT). The scanner-like hold: stopping the app and a new hold 5 s, the install with no wait 15 s,
# the new app and the hold's end 5 s: about 25 s (WAIT, INSTALLER_WAIT, WAIT, WAIT, WAIT). The count: stopping the app
# and a new hold 5 s, the installer's wait 30 s, the app started again 5 s: about 40 s (WAIT, INSTALLER_WAIT, WAIT,
# WAIT). The .old removed at the app's start, and the app stopped: about 5 s (WAIT, WAIT). The clean-up's uninstall,
# about 20 s (WAIT). About 9 minutes in all. A wait that runs out stops the run at once, so a failure costs at most its
# own bound and the clean-up.
$WAIT = 60
$UPDATE_WAIT = 540
# The test's hold on harness-device.exe ends by itself after this, at the latest (Update-Checks): past the second
# installer's start, about 200 s after the hold's.
$HOLD_CAP = 360
# How long an installer run by the test itself may take: the hook's 30 s wait, its 10 s end of a hung app, the install.
$INSTALLER_WAIT = 120
# The hook's line when harness-device.exe is still held at the end of its wait (installer-hooks.nsh).
$HELD_LINE = 'update: install failed: harness-device.exe held (code update-held)'
# The hook's line when it moved harness-device.exe aside, to harness-device.exe.old, for the copy to write a path
# nothing holds.
$ASIDE_LINE = 'update: harness-device.exe moved aside'
# The hook's line when an install failed after that move, and the old harness-device.exe went back (.onInstFailed).
$PUT_BACK_LINE = 'update: install failed; harness-device.exe put back (code update-install-failed)'
# The hook's line when the move aside failed with an error that is no hold, here access denied (5): the update ends
# there, as a held one does, and never writes the old harness-device.exe in place.
$MOVE_DENIED_LINE = 'update: install failed: harness-device.exe not moved aside (error 5) (code update-move-failed)'
# The hook's line each time it starts the old harness-device.exe again with --update-held (HARNESS_START_HELD), and
# either of its lines, the start or the failed one with Windows' error.
$STARTED_LINE = 'update: started the old app'
$START_LINES = '^update: (started the old app|the old app did not start \(error \d+\) \(code update-start-failed\))$'
# The line an install that failed with nothing moved aside logged before the update ended at a failed move (#5444): no
# install logs it now.
$FAILED_LINE = 'update: install failed (code update-install-failed)'
# The hook's line for each wait on harness-device.exe, and the bound of that wait (HARNESS_RELEASE_WAIT_MS).
$WAITED_LINE = '^update: waited (\d+) ms for harness-device\.exe$'
$RELEASE_WAIT_MS = 30000
# The hook's line when Harness Device still runs from the file at the end of the wait, and the hook ended it.
$ENDS_LINE = '^update: harness-device\.exe still ran after (\d+) ms; ended it$'
# The app's update check, every CHECK_EVERY_SECS (app.rs). Started again by an installer that found harness-device.exe
# held, the app waits CHECK_EVERY_SECS << tries for the version it names, and says so (app.rs); a version that is not
# newer than its own it drops, unsaid.
$CHECK_EVERY_SECS = 60
$APP_HELD_1 = 'update: held 0.0.2 (try 1), retry after 120 s'
# The start of every line the app says of its launch argument (app.rs).
$APP_HELD_ANY = '^update: (held |ignored launch argument)'
$PORT = 8765
# `harness start --if-down` runs in seconds 10 to 19 of a minute, after two downs of the watch.
$START_WAIT = 150
$RUN_VALUE = 'Harness Device'
$ELLIPSIS = [string][char]0x2026
$CHECK = [string][char]0x2713
# Its login item is turned off in Startup Apps.
$MENU_REMOVED = 'menu: Harness removed | Install | Start at login | About | Quit'
$MENU = "menu: Plug in your device | Sign in$ELLIPSIS | Start at login $CHECK | Export logs | About | Quit"
# install.rs WINDOWS and POWERSHELL_ARGS, byte for byte.
$INSTALL_LINE = '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); iex "& { $(irm ''https://cdn.autonomous.ai/harness/cli/install.ps1'' -ErrorAction Stop) } -Desktop"; exit $LASTEXITCODE'
$INSTALL_ARGS = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', $INSTALL_LINE)

$id = 'ai.autonomous.harness.device'
$local = [Environment]::GetFolderPath('LocalApplicationData')
$roaming = [Environment]::GetFolderPath('ApplicationData')
$programs = [Environment]::GetFolderPath('Programs')
$installDir = Join-Path $local 'Harness Device'
$exe = Join-Path $installDir 'harness-device.exe'
# Where an update moves the old harness-device.exe aside, one at a time (installer-hooks.nsh).
$aside = Join-Path $installDir 'harness-device.exe.old'
$shortcut = Join-Path $programs 'Harness Device.lnk'
$desktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Harness Device.lnk'
# Tauri's folders: state.json and instance.lock in the roaming one, the log and the webview's data in the local one.
$data = Join-Path $roaming $id
$appLocal = Join-Path $local $id
$logs = Join-Path $appLocal 'logs'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Harness Device'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approvedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$ifeoKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\powershell.exe'
# Which program hosts the account's console windows (Settings' default terminal app), and conhost's id there.
$consoleHostKey = 'HKCU:\Console\%%Startup'
$CONSOLE_HOST_VALUES = @('DelegationConsole', 'DelegationTerminal')
$CONHOST = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'
# The installer's own key, named by the publisher. Up to 0.1.14 the publisher was "autonomous": the installer moves the
# folder an older install wrote there to the new key.
$vendorKey = 'HKCU:\Software\Autonomous Inc.'
$productKey = 'HKCU:\Software\Autonomous Inc.\Harness Device'
$oldVendorKey = 'HKCU:\Software\autonomous'
$oldProductKey = 'HKCU:\Software\autonomous\Harness Device'
$fakeCli = Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'src-tauri\tests\fake-harness.cmd'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'

# --- Before anything: this account has none of what the run makes

function Stop-Before([string]$why) {
  Write-Host "windows.ps1: $why"
  Write-Host 'windows.ps1 runs only in a throwaway Windows account (the VM kit''s user-add) or on a GitHub runner'
  exit 2
}

if ($Update) {
  if (-not (Test-Path -LiteralPath $Update -PathType Container)) { Stop-Before "no update pair at $Update" }
  $Update = (Resolve-Path -LiteralPath $Update).Path
  $pair = @(Get-ChildItem -Path (Join-Path $Update '0.0.1\Harness-Device-windows-*-setup.exe'))
  if ($pair.Count -ne 1) { Stop-Before "$Update\0.0.1 holds one installer, not $($pair.Count)" }
  $Installer = $pair[0].FullName
  $updated = Join-Path $Update "0.0.2\$($pair[0].Name)"
  foreach ($file in @($updated, (Join-Path $Update 'metadata.json'))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { Stop-Before "no $file" }
  }
}
if (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) { Stop-Before "no installer at $Installer" }
$Installer = (Resolve-Path -LiteralPath $Installer).Path
if (-not (Test-Path -LiteralPath $fakeCli -PathType Leaf)) { Stop-Before "no fake CLI at $fakeCli" }
foreach ($there in @($installDir, $data, $appLocal, $shortcut, $desktopShortcut, $uninstallKey, $productKey, $oldProductKey)) {
  if (Test-Path -LiteralPath $there) { Stop-Before "$there is there: this account has a Harness Device already" }
}
foreach ($key in @($runKey, $approvedKey)) {
  if (Get-ItemProperty -LiteralPath $key -Name $RUN_VALUE -ErrorAction SilentlyContinue) {
    Stop-Before "$key has a $RUN_VALUE value: this account has a Harness Device login item already"
  }
}
$session = (Get-Process -Id $PID).SessionId
if (@(Get-Process -Name 'harness-device' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }).Count) {
  Stop-Before 'a Harness Device runs in this session'
}
$userHome = [Environment]::GetFolderPath('UserProfile')
if ((Test-Path -LiteralPath (Join-Path $userHome '.harness')) -or (Get-Command 'harness.exe' -ErrorAction SilentlyContinue)) {
  Stop-Before 'this account has a Harness CLI: the checks need an account without one'
}
if ($env:HARNESS_DEVICE_CLI -or $env:FAKE_HARNESS) { Stop-Before 'HARNESS_DEVICE_CLI or FAKE_HARNESS is set already' }

# What the desktop app's install has here, which must be as it was after the Device app's.
$desktopApp = [ordered]@{
  folder = (Join-Path $local 'Programs\Harness')
  shortcut = (Join-Path $programs 'Harness.lnk')
  entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Harness'
}
$desktopBefore = @{}
foreach ($name in $desktopApp.Keys) { $desktopBefore[$name] = Test-Path -LiteralPath $desktopApp[$name] }
$hadVendorKey = Test-Path -LiteralPath $vendorKey
$hadOldVendorKey = Test-Path -LiteralPath $oldVendorKey
$hadApprovedKey = Test-Path -LiteralPath $approvedKey

$work = Join-Path ([IO.Path]::GetTempPath()) ('harness-device-e2e-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$fake = Join-Path $work 'fake'
$tools = Join-Path $work 'tools'
$apps = Join-Path $work 'apps'
$evidence = Join-Path $work 'evidence'
foreach ($folder in @($fake, $tools, $apps, $evidence)) { New-Item -ItemType Directory -Force -Path $folder | Out-Null }
$consoles = Join-Path $work 'consoles.log'
$served = Join-Path $work 'served.log'
$frontEvents = Join-Path $work 'foreground.log'
$frontSteps = Join-Path $work 'front-steps.log'
$holdRecord = Join-Path $work 'hold.log'
$holdAgainRecord = Join-Path $work 'hold-again.log'
$scanRecord = Join-Path $work 'hold-scan.log'
$blockRecord = Join-Path $work 'hold-block.log'
$holdRecords = @($blockRecord, $holdRecord, $holdAgainRecord, $scanRecord)
# The file whose making tells the hold on harness-device.exe to let go.
$letGo = Join-Path $work 'let-go'
# The full-disk check's virtual disk while it is there: its file, the folder it is mounted on, and the install on it.
$script:disk = $null
$script:diskpartRuns = 0
$script:diskpartSaid = ''

$script:failure = $null
$script:app = $null
$script:installed = $false
$script:ranInstaller = $false
$script:ifeo = $null
# Once the run hosts consoles in conhost: whether the key was there, and each value before (null when absent).
$script:consoleHost = $null
# The console host key, when the run made it: Clean-Up removes it last.
$script:consoleKeyMade = $false
$script:phase = 'start'
# The update check's hold on harness-device.exe, which only it can end (Update-Checks).
$script:holder = $null
# Once the update check denies adding files to the install folder (Refuse-Folder): Clean-Up allows it again.
$script:refused = $false
$started = New-Object System.Collections.Generic.List[System.Diagnostics.Process]
$tokens = New-Object System.Collections.Generic.List[string]

function Ok([string]$check) { Write-Host "ok: $check" }
function Note([string]$text) { Write-Host "note: $text" }
function Fail([string]$check) {
  $script:failure = $check
  throw "FAILED: $check"
}

$githubHosted = ($env:GITHUB_ACTIONS -eq 'true' -and $env:RUNNER_ENVIRONMENT -eq 'github-hosted')
# GitHub's hosted Windows Arm runner refuses every foreground change the test makes: there the checks that need one are
# noted and skipped. Anywhere else a refusal fails, and the Windows ARM VM checks the front on arm64.
$frontLimited = ($githubHosted -and [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq 'Arm64')
function Front-Refused([string]$what) {
  if (-not $frontLimited) { Fail "the test brings $what to the front (Windows refused every way it tried)" }
  Note "GitHub's hosted Windows Arm runner refuses to bring $what to the front: the check that needs it is skipped here"
}

# Runs `waitUntil` until it answers true, for `waitSeconds` at most. The block reads its caller's variables through
# this function's scope, where a name of its own would hide the caller's (Hold-Exe's `$ready` did, #5444): so its
# names are ones no other code in this file uses (test_e2e_windows.py).
function Wait-For([scriptblock]$waitUntil, [int]$waitSeconds = $WAIT) {
  $waitDeadline = [DateTime]::UtcNow.AddSeconds($waitSeconds)
  while (-not (& $waitUntil)) {
    if ([DateTime]::UtcNow -ge $waitDeadline) { return $false }
    Start-Sleep -Milliseconds 100
  }
  return $true
}

# A file another process writes: opened sharing everything, so neither waits on the other.
function Read-Shared([string]$path) {
  try {
    $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite, Delete')
  } catch [IO.IOException] {
    return ''
  }
  try { (New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd() } finally { $stream.Dispose() }
}

function Lines-Of([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return @() }
  @((Read-Shared $path) -split "`n" | Where-Object { $_ })
}

# --- The test's own programs, compiled here with the .NET Framework's compiler every Windows has

$csc = @('FrameworkArm64', 'Framework64', 'Framework') |
  ForEach-Object { Join-Path $env:WINDIR "Microsoft.NET\$_\v4.0.30319\csc.exe" } |
  Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

function Build-Tool([string]$name, [string]$target, [string]$source, [string[]]$references) {
  $file = Join-Path $tools "$name.cs"
  $built = Join-Path $tools "$name.exe"
  [IO.File]::WriteAllText($file, $source)
  $output = & $csc /nologo "/target:$target" "/out:$built" @($references | ForEach-Object { "/r:$_" }) $file | Out-String
  if ($LASTEXITCODE -ne 0) { Fail "the test's own $name.exe compiles: $output" }
  $built
}

# A window, titled by its argument, that does nothing: an app to bring to the front.
$windowSource = @'
using System;
using System.Windows.Forms;
static class TestWindow {
  [STAThread]
  static void Main(string[] args) {
    Form form = new Form();
    form.Text = args[0];
    form.Width = 360;
    form.Height = 200;
    Application.Run(form);
  }
}
'@

# Writes `ready`, then a line for each console window shown on this desktop (conhost's, or Windows Terminal's): its
# class, then its process and that process's parents, `name:pid` each. Pushed by the system, nothing polled.
$watcherSource = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
static class ConsoleWatch {
  delegate void Proc(IntPtr hook, uint happened, IntPtr window, int what, int child, uint thread, uint time);
  [StructLayout(LayoutKind.Sequential)]
  struct Msg { public IntPtr window; public uint message; public IntPtr w, l; public uint time; public int x, y; }
  [DllImport("user32.dll")]
  static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, Proc proc, uint pid, uint thread, uint flags);
  [DllImport("user32.dll")]
  static extern int GetMessage(out Msg msg, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  static extern IntPtr DispatchMessage(ref Msg msg);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  const uint EVENT_OBJECT_SHOW = 0x8002;
  static string output;
  static Proc kept = Shown;
  static void Main(string[] args) {
    output = args[0];
    if (SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, IntPtr.Zero, kept, 0, 0, 0) == IntPtr.Zero) {
      Write("no hook");
      return;
    }
    Write("ready");
    Msg msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref msg);
  }
  static void Shown(IntPtr hook, uint happened, IntPtr window, int what, int child, uint thread, uint time) {
    if (what != 0) return;
    StringBuilder name = new StringBuilder(256);
    if (GetClassName(window, name, name.Capacity) == 0) return;
    string kind = name.ToString();
    if (kind != "ConsoleWindowClass" && kind != "CASCADIA_HOSTING_WINDOW_CLASS") return;
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    Write(kind + " " + Chain(pid));
  }
  static string Chain(uint pid) {
    Dictionary<uint, uint> parents = new Dictionary<uint, uint>();
    Dictionary<uint, string> names = new Dictionary<uint, string>();
    using (ManagementObjectSearcher search =
        new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId, Name FROM Win32_Process")) {
      foreach (ManagementObject process in search.Get()) {
        uint id = (uint)process["ProcessId"];
        parents[id] = (uint)process["ParentProcessId"];
        names[id] = (string)process["Name"];
      }
    }
    List<string> chain = new List<string>();
    HashSet<uint> seen = new HashSet<uint>();
    for (uint at = pid; names.ContainsKey(at) && seen.Add(at); at = parents[at]) chain.Add(names[at] + ":" + at);
    return chain.Count > 0 ? string.Join(" < ", chain.ToArray()) : "gone:" + pid;
  }
  static void Write(string line) { File.AppendAllText(output, line + "\n"); }
}
'@

# Writes `ready`, then a line for each foreground change Windows reports (EVENT_SYSTEM_FOREGROUND, hooked as the app
# hooks it): the time (UTC), the window, its process's id and name. A witness apart from the app, so a failure says
# whether Windows reported the change or the app missed it.
$frontWatchSource = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
static class FrontWatch {
  delegate void Proc(IntPtr hook, uint happened, IntPtr window, int what, int child, uint thread, uint time);
  [StructLayout(LayoutKind.Sequential)]
  struct Msg { public IntPtr window; public uint message; public IntPtr w, l; public uint time; public int x, y; }
  [DllImport("user32.dll")]
  static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, Proc proc, uint pid, uint thread, uint flags);
  [DllImport("user32.dll")]
  static extern int GetMessage(out Msg msg, IntPtr window, uint min, uint max);
  [DllImport("user32.dll")]
  static extern IntPtr DispatchMessage(ref Msg msg);
  [DllImport("user32.dll")]
  static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
  static string output;
  static Proc kept = Changed;
  static void Main(string[] args) {
    output = args[0];
    if (SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, kept, 0, 0, 0) == IntPtr.Zero) {
      Write("no hook");
      return;
    }
    Write("ready");
    Msg msg;
    while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) DispatchMessage(ref msg);
  }
  static void Changed(IntPtr hook, uint happened, IntPtr window, int what, int child, uint thread, uint time) {
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    string name = "gone";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    Write(DateTime.UtcNow.ToString("HH:mm:ss.fff") + " " + window.ToInt64() + " " + pid + " " + name);
  }
  static void Write(string line) { File.AppendAllText(output, line + "\n"); }
}
'@

# Stands in for Windows PowerShell while the install line runs: writes whether it has a console window and each argument
# it got (the first is the program the app ran) to powershell.<parent pid>.record beside itself, then prints an
# install.ps1 step line and its failure, and exits 1, as install.ps1 that could not download.
$standInSource = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
static class StandIn {
  [DllImport("kernel32.dll")]
  static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")]
  static extern bool IsWindowVisible(IntPtr window);
  static int Main(string[] args) {
    IntPtr console = GetConsoleWindow();
    StringBuilder record = new StringBuilder();
    record.Append("console: ").Append(console == IntPtr.Zero ? "none" : IsWindowVisible(console) ? "visible" : "hidden");
    record.Append('\n');
    foreach (string arg in args) record.Append("arg: ").Append(arg).Append('\n');
    uint parent = 0;
    using (ManagementObjectSearcher search = new ManagementObjectSearcher(
        "SELECT ParentProcessId FROM Win32_Process WHERE ProcessId = " + Process.GetCurrentProcess().Id)) {
      foreach (ManagementObject process in search.Get()) parent = (uint)process["ParentProcessId"];
    }
    string folder = AppDomain.CurrentDomain.BaseDirectory;
    string name = "powershell." + parent + ".record";
    string temp = Path.Combine(folder, name + ".tmp");
    File.WriteAllText(temp, record.ToString(), new UTF8Encoding(false));
    File.Move(temp, Path.Combine(folder, name));
    StreamWriter stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    stdout.AutoFlush = true;
    stdout.Write("  Downloading Harness 0.6.99 (e2e)...\n");
    stdout.Write("Harness could not be installed. The step that failed: e2e.\n");
    return 1;
  }
}
'@

if (-not ('E2E.Native' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace E2E {
  public static class Native {
    delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr size, StringBuilder text, uint flags,
      uint milliseconds, out IntPtr copied);
    const uint WM_GETTEXT = 0x000D;
    const uint SMTO_ABORTIFHUNG = 0x0002;
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int show);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
    const uint MOUSEEVENTF_MOVE = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const byte VK_MENU = 0x12;
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inJob);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    // The visible top-level window of `pid` titled `title`.
    public static IntPtr Find(int pid, string title) {
      IntPtr found = IntPtr.Zero;
      EnumWindows(delegate (IntPtr window, IntPtr data) {
        uint owner;
        GetWindowThreadProcessId(window, out owner);
        if (owner != (uint)pid || !IsWindowVisible(window)) return true;
        StringBuilder text = new StringBuilder(256);
        GetWindowText(window, text, text.Capacity);
        if (text.ToString() != title) return true;
        found = window;
        return false;
      }, IntPtr.Zero);
      return found;
    }

    // Each visible top-level window of `pid`, its class and title, then each visible control in it that has text: what
    // a dialog the process waits on says, and its buttons.
    public static string[] Windows(int pid) {
      List<string> lines = new List<string>();
      EnumWindows(delegate (IntPtr window, IntPtr data) {
        uint owner;
        GetWindowThreadProcessId(window, out owner);
        if (owner != (uint)pid || !IsWindowVisible(window)) return true;
        lines.Add(ClassOf(window) + " \"" + TextOf(window) + "\"");
        EnumChildWindows(window, delegate (IntPtr control, IntPtr unused) {
          if (!IsWindowVisible(control)) return true;
          string text = TextOf(control);
          if (text.Length > 0) lines.Add("  " + ClassOf(control) + " \"" + text + "\"");
          return true;
        }, IntPtr.Zero);
        return true;
      }, IntPtr.Zero);
      return lines.ToArray();
    }

    static string ClassOf(IntPtr window) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      return name.ToString();
    }

    // WM_GETTEXT, as GetWindowText does not read a control of another process; bounded, so a hung window costs a
    // second of the diagnosis, not all of it. A message's line breaks become ` / `, one line per control.
    static string TextOf(IntPtr window) {
      StringBuilder text = new StringBuilder(1024);
      IntPtr copied;
      IntPtr answered =
        SendMessageTimeout(window, WM_GETTEXT, (IntPtr)text.Capacity, text, SMTO_ABORTIFHUNG, 1000, out copied);
      if (answered == IntPtr.Zero) return "(no answer)";
      return text.ToString().Replace("\r", "").Replace("\n", " / ");
    }

    // The way the last Raise tried last: the one that put the window in front when it answered true.
    public static string Way = "";

    // The window in front and its process: `handle pid`.
    public static string Front() {
      IntPtr window = GetForegroundWindow();
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      return window.ToInt64() + " " + pid;
    }

    // Brings `window` to the front; true when it is there. Windows lets a process that is not in front set the front
    // only when it gave the last input, so each way first gives some: a mouse move of nothing, then the Alt key, which
    // only `alt` allows, as a released Alt puts the window in its menu mode, where Return opens the system menu.
    public static bool Raise(IntPtr window, bool alt) {
      Way = "in front already";
      if (GetForegroundWindow() == window) return true;
      ShowWindow(window, 9);
      mouse_event(MOUSEEVENTF_MOVE, 0, 0, 0, UIntPtr.Zero);
      Way = "SetForegroundWindow";
      if (SetForegroundWindow(window) && GetForegroundWindow() == window) return true;
      uint pid;
      uint front = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      uint me = GetCurrentThreadId();
      bool attached = front != 0 && front != me && AttachThreadInput(me, front, true);
      Way = attached ? "AttachThreadInput" : "BringWindowToTop";
      BringWindowToTop(window);
      SetForegroundWindow(window);
      if (attached) AttachThreadInput(me, front, false);
      if (GetForegroundWindow() == window || !alt) return GetForegroundWindow() == window;
      Way = "Alt";
      keybd_event(VK_MENU, 0, 0, UIntPtr.Zero);
      SetForegroundWindow(window);
      keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
      return GetForegroundWindow() == window;
    }

    public static void Press(byte key) {
      keybd_event(key, 0, 0, UIntPtr.Zero);
      keybd_event(key, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    // "yes", "no", or "unknown" when the process cannot be asked.
    public static string InJob(int pid) {
      IntPtr process = OpenProcess(0x1000, false, (uint)pid);
      if (process == IntPtr.Zero) return "unknown";
      bool inJob;
      bool asked = IsProcessInJob(process, IntPtr.Zero, out inJob);
      CloseHandle(process);
      return asked ? (inJob ? "yes" : "no") : "unknown";
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool GetDiskFreeSpaceEx(string folder, out ulong available, out ulong total, out ulong free);
    // The bytes this account may still write on the volume that `folder` is on, a volume mounted there included; -1
    // when Windows does not say.
    public static long FreeBytes(string folder) {
      ulong available, total, free;
      return GetDiskFreeSpaceEx(folder, out available, out total, out free) ? (long)available : -1;
    }

    [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr process);
    // Stops every thread of `pid`, as a hung app: 0 when it did, else NtSuspendProcess's status, or -1 when the
    // process does not open (PROCESS_SUSPEND_RESUME).
    public static int Suspend(int pid) {
      IntPtr process = OpenProcess(0x0800, false, (uint)pid);
      if (process == IntPtr.Zero) return -1;
      int status = NtSuspendProcess(process);
      CloseHandle(process);
      return status;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RM_UNIQUE_PROCESS {
      public int dwProcessId;
      public uint startLow, startHigh;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO {
      public RM_UNIQUE_PROCESS Process;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
      public int ApplicationType;
      public uint AppStatus;
      public uint TSSessionId;
      [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint session);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps,
      RM_UNIQUE_PROCESS[] processes, uint services, string[] serviceNames);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] list,
      ref uint reasons);
    const int ERROR_MORE_DATA = 234;

    // The ids of the processes that hold `path` now, as Restart Manager lists them, in `ids`; it returns 0, or
    // Restart Manager's error with no ids, as access denied (5) on a file whose ACL denied Everyone deleting it
    // (#5444). One query at a failure, not a watch; it reads none of the file.
    public static int Holders(string path, out int[] ids) {
      ids = new int[0];
      uint session;
      int error = RmStartSession(out session, 0, new StringBuilder(33));
      if (error != 0) return error;
      try {
        error = RmRegisterResources(session, 1, new string[] { path }, 0, null, 0, null);
        if (error != 0) return error;
        RM_PROCESS_INFO[] list = new RM_PROCESS_INFO[0];
        uint count = 0;
        // The list can grow between the call that sizes it and the one that fills it: a few tries, then the error.
        for (int attempt = 0; attempt < 3; attempt++) {
          uint needed;
          uint reasons = 0;
          count = (uint)list.Length;
          error = RmGetList(session, out needed, ref count, list, ref reasons);
          if (error != ERROR_MORE_DATA) break;
          list = new RM_PROCESS_INFO[needed + 4];
        }
        if (error != 0) return error;
        ids = new int[count];
        for (int i = 0; i < ids.Length; i++) ids[i] = list[i].Process.dwProcessId;
        return 0;
      } finally {
        RmEndSession(session);
      }
    }
  }
}
'@
}

# --- The app, its log and its state

function Log-Text {
  $files = @(Get-ChildItem -LiteralPath $logs -Filter 'app-*.log' -ErrorAction SilentlyContinue | Sort-Object Name)
  ($files | ForEach-Object { Read-Shared $_.FullName }) -join ''
}

$script:mark = 0
# This launch's log lines, without their time.
function Run-Log {
  $text = Log-Text
  if ($text.Length -le $script:mark) { return @() }
  @($text.Substring($script:mark) -split "`n" | Where-Object { $_ } | ForEach-Object {
      $at = $_.IndexOf(' ')
      if ($at -ge 0) { $_.Substring($at + 1) } else { $_ }
    })
}
function Times-Logged([string]$line) { @(Run-Log | Where-Object { $_ -ceq $line }).Count }
function Logged([string]$line) { (Times-Logged $line) -gt 0 }

function Save-State([bool]$cliSeen, [bool]$askedSignIn, [bool]$loginItem) {
  $word = @{ $true = 'true'; $false = 'false' }
  New-Item -ItemType Directory -Force -Path $data | Out-Null
  $json = '{"version":1,"cliSeen":' + $word[$cliSeen] + ',"askedSignIn":' + $word[$askedSignIn] + ',"loginItem":' +
    $word[$loginItem] + '}'
  [IO.File]::WriteAllText((Join-Path $data 'state.json'), $json)
}

# The fake CLI's script for `name` (its arguments joined with `_`).
function Fake-Script([string]$name, [string[]]$lines) {
  [IO.File]::WriteAllText((Join-Path $fake $name), (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}
function Fake-Lines([string]$name) { @(Lines-Of (Join-Path $fake $name)) }
function Called([string]$call) { @(Fake-Lines 'calls.log' | Where-Object { $_ -ceq $call }).Count -gt 0 }
function Told([string]$exeName) {
  $line = '{"front":"' + $exeName + '"}'
  @(Fake-Lines 'stdin.log' | Where-Object { $_ -ieq $line }).Count
}

# The foreground changes Windows reported, as the witness wrote them: `time handle pid name`.
function Front-Events { @(Lines-Of $frontEvents | Where-Object { $_ -ne 'ready' }) }
# True when Windows reported a window of process `id` in front, from its `since`-th change on.
function Reported([int]$since, [int]$id) {
  @(Front-Events | Select-Object -Skip $since | Where-Object { ($_ -split ' ')[2] -eq "$id" }).Count -gt 0
}
# The window in front now, as GetForegroundWindow names it: `handle pid name`.
function In-Front {
  $handle, $owner = ([E2E.Native]::Front()) -split ' '
  "$handle $owner $((Get-Process -Id $owner -ErrorAction SilentlyContinue).ProcessName)"
}
# One line of the front check's steps, timed as the witness's lines are.
function Step([string]$text) {
  [IO.File]::AppendAllText($frontSteps, "$([DateTime]::UtcNow.ToString('HH:mm:ss.fff')) $text`n")
}

# The app's environment: the fake CLI, or no CLI at all.
function Use-Fake([bool]$on) {
  if ($on) {
    $env:HARNESS_DEVICE_CLI = $fakeCli
    $env:FAKE_HARNESS = $fake
  } else {
    Remove-Item Env:HARNESS_DEVICE_CLI, Env:FAKE_HARNESS -ErrorAction SilentlyContinue
  }
}

function Launch([string]$phase) {
  $script:phase = $phase
  $script:mark = (Log-Text).Length
  $script:app = Start-Process -FilePath $exe -WorkingDirectory $work -PassThru
}

# The installer's /S, per user. The state is seeded before, so no launch ever reaches the install line on its own.
# Clean-Up ends it if the run fails first.
function Install-Silently {
  Save-State $true $true $true
  $script:installed = $true
  $script:ranInstaller = $true
  $setup = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru
  $started.Add($setup)
  # Held from the start: Windows PowerShell has no exit code for a process whose handle it opened after the exit.
  $null = $setup.Handle
  if (-not $setup.WaitForExit(300000)) { Fail 'the installer ends within 5 minutes' }
  if ($setup.ExitCode -ne 0) { Fail "the installer exits 0, not $($setup.ExitCode)" }
}

# The harness-device.exe processes of this install, or of the one at `file`: another account's or another copy's are
# never touched.
function Our-Apps {
  param([string]$file = $exe)
  @(Get-Process -Name 'harness-device' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -ieq $file })
}

function Gone([int]$processId) {
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  (-not $process) -or $process.HasExited
}

function Fakes-Gone {
  foreach ($line in (Fake-Lines 'pids.log')) {
    $process = Get-Process -Id ([int]$line) -ErrorAction SilentlyContinue
    if ($process -and -not $process.HasExited -and $process.ProcessName -eq 'powershell') { return $false }
  }
  return $true
}

# What a part left in the fake's folder goes to the evidence, then the folder is cleared for the next part.
function Keep-Fake {
  $kept = Join-Path $evidence $script:phase
  New-Item -ItemType Directory -Force -Path $kept | Out-Null
  Get-ChildItem -LiteralPath $fake -File | Where-Object { $_.Name -like '*.log' -or $_.Name -like '*.pid' } |
    ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination $kept
      Remove-Item -LiteralPath $_.FullName -Force
    }
}

# Ends the app's process, as a crash or Task Manager does, then waits for the fake CLI's runs, which its jobs end.
function Stop-App {
  if ($script:app.HasExited) { Fail 'the app runs until it is ended' }
  Stop-Process -Id $script:app.Id -Force
  if (-not (Wait-For { $script:app.HasExited })) { Fail "the app's process ends" }
  $script:app = $null
  if (-not (Wait-For { Fakes-Gone })) { Fail "the fake CLI's runs end with the app's process (their jobs close)" }
  Keep-Fake
}

function Run-Value {
  $item = Get-ItemProperty -LiteralPath $runKey -Name $RUN_VALUE -ErrorAction SilentlyContinue
  if ($item) { $item.$RUN_VALUE } else { $null }
}

# Startup Apps' switch for the app: its bytes, as text, or null.
function Startup-Switch {
  $item = Get-ItemProperty -LiteralPath $approvedKey -Name $RUN_VALUE -ErrorAction SilentlyContinue
  if ($item) { $item.$RUN_VALUE -join ',' } else { $null }
}

# Turns the app off as Startup Apps does.
function Turn-Off-Startup {
  # Never New-Item -Force on a key that is there: it would empty it.
  if (-not $hadApprovedKey -and -not (Test-Path -LiteralPath $approvedKey)) { New-Item -Path $approvedKey -Force | Out-Null }
  New-ItemProperty -LiteralPath $approvedKey -Name $RUN_VALUE -PropertyType Binary -Force `
    -Value ([byte[]](3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)) | Out-Null
}

function Url-Processes([string]$token) {
  @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($token) })
}

# What the app did with the sign-in URL carrying `token`: a program got it, or the log says the shell refused it.
function Open-Page([string]$token) {
  $script:opened = @()
  $answered = Wait-For {
    if (@(Run-Log | Where-Object { $_.StartsWith('browser: could not open') }).Count) { return $true }
    $script:opened = @(Url-Processes $token)
    $script:opened.Count -gt 0
  }
  $refused = @(Run-Log | Where-Object { $_.StartsWith('browser: could not open') })
  if (-not $answered) { Fail 'the shell opens the sign-in page: no program got its URL, and the log has no browser: line' }
  if ($refused.Count -and $refused[0].Contains('(os error 1155)')) {
    # ERROR_NO_ASSOCIATION: the shell was reached and answered; this Windows has no browser set for https.
    Note "this Windows has no program for https: $($refused[0])"
  } elseif ($refused.Count) {
    Fail "the shell opens the sign-in page: the log has $($refused[0])"
  } else {
    Note "the shell handed the sign-in page to $((@($script:opened | ForEach-Object { $_.Name }) | Sort-Object -Unique) -join ', ')"
    Ok 'the sign-in page opens through the shell (ShellExecuteW, on a thread of its own with COM set up)'
  }
  Stop-Tree @($script:opened | ForEach-Object { [int]$_.ProcessId })
}

# The processes and everything they started.
function Stop-Tree([int[]]$roots) {
  $all = @(Get-CimInstance Win32_Process)
  $ending = New-Object System.Collections.Generic.HashSet[int]
  $next = @($roots)
  while ($next.Count) {
    $found = @()
    foreach ($processId in $next) {
      if ($ending.Add($processId)) { $found += @($all | Where-Object { $_.ParentProcessId -eq $processId } | ForEach-Object { [int]$_.ProcessId }) }
    }
    $next = $found
  }
  foreach ($processId in $ending) { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue }
}

# A process a fake run started (`@spawn`, `@breakaway`), from its pid file: ping, nothing else.
function Stop-Ping([string]$pidFile) {
  foreach ($kept in @((Join-Path $fake $pidFile), (Get-ChildItem -LiteralPath $evidence -Recurse -Filter $pidFile -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }))) {
    if (-not $kept -or -not (Test-Path -LiteralPath $kept)) { continue }
    $text = (Read-Shared $kept).Trim()
    if ($text -notmatch '^\d+$') { continue }
    $process = Get-Process -Id ([int]$text) -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'PING') { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
  }
}

function Show-Diagnosis {
  $ErrorActionPreference = 'Continue'
  # First, as near the failure as can be: who holds the app's file now, so each failed run names its holder (#5444).
  Write-Host '--- holders of harness-device.exe'
  try {
    $holders = $null
    $rmError = [E2E.Native]::Holders($exe, [ref]$holders)
    if ($rmError -ne 0) {
      Write-Host "holders: unknown (error $rmError)"
    } else {
      # The image name only, never its path or the account that runs it.
      foreach ($id in $holders) {
        $process = Get-Process -Id $id -ErrorAction SilentlyContinue
        Write-Host "pid $id $(if ($process) { $process.ProcessName } else { 'gone' })"
      }
      if (-not $holders.Count) { Write-Host 'none' }
    }
  } catch { Write-Host $_ }
  Write-Host "--- the app's log"
  try { (Log-Text) -split "`n" | Select-Object -Last 60 | ForEach-Object { Write-Host $_ } } catch { Write-Host $_ }
  foreach ($name in @('calls.log', 'ends.log', 'stdin.log')) {
    Write-Host "--- the fake CLI's $name"
    Fake-Lines $name | ForEach-Object { Write-Host $_ }
  }
  Write-Host '--- the console windows seen'
  Lines-Of $consoles | ForEach-Object { Write-Host $_ }
  Write-Host '--- the requests served'
  Lines-Of $served | ForEach-Object { Write-Host $_ }
  Write-Host '--- the foreground changes Windows reported'
  Lines-Of $frontEvents | ForEach-Object { Write-Host $_ }
  Write-Host "--- the front check's steps"
  Lines-Of $frontSteps | ForEach-Object { Write-Host $_ }
  Write-Host '--- the holds on harness-device.exe'
  foreach ($record in $holdRecords) { Lines-Of $record | ForEach-Object { Write-Host $_ } }
  Write-Host '--- the processes'
  Get-Process -Name 'harness-device', 'powershell', 'cmd', 'PING' -ErrorAction SilentlyContinue |
    Format-Table Id, ProcessName, SessionId, StartTime -AutoSize | Out-String -Width 200 | Write-Host
  # The app and the updater's installer (`Harness Device-<version>-installer.exe`): an installer that never ends waits
  # on a window a person would answer (#5444), which a quiet one never shows.
  Write-Host '--- the Harness Device processes and the windows they show'
  try {
    $ours = @(Get-CimInstance Win32_Process |
        Where-Object { $_.Name -like 'Harness Device*' -or $_.Name -ieq 'harness-device.exe' })
    foreach ($process in $ours) {
      Write-Host "$($process.ProcessId), started by $($process.ParentProcessId): $($process.CommandLine)"
      $shown = [E2E.Native]::Windows([int]$process.ProcessId)
      if ($shown.Count) { $shown | ForEach-Object { Write-Host "  $_" } } else { Write-Host '  no visible window' }
    }
  } catch { Write-Host $_ }
}

# Where Windows Terminal hosts consoles (windows-latest), a console's window is WindowsTerminal.exe's, or a tab in one
# already open, so no console window could be traced to what opened it: for the run, conhost hosts them, whose window
# names its process.
function Use-Conhost {
  $before = @{ key = (Test-Path -LiteralPath $consoleHostKey) }
  foreach ($name in $CONSOLE_HOST_VALUES) {
    $before[$name] = (Get-ItemProperty -LiteralPath $consoleHostKey -Name $name -ErrorAction SilentlyContinue).$name
  }
  $script:consoleHost = $before
  if (-not $before.key) { New-Item -Path $consoleHostKey | Out-Null }
  foreach ($name in $CONSOLE_HOST_VALUES) {
    New-ItemProperty -LiteralPath $consoleHostKey -Name $name -PropertyType String -Value $CONHOST -Force | Out-Null
  }
}

function Restore-ConsoleHost {
  $before = $script:consoleHost
  if (-not $before) { return }
  foreach ($name in $CONSOLE_HOST_VALUES) {
    if ($null -eq $before[$name]) { Remove-ItemProperty -LiteralPath $consoleHostKey -Name $name -ErrorAction SilentlyContinue }
    else { Set-ItemProperty -LiteralPath $consoleHostKey -Name $name -Value $before[$name] }
  }
  $script:consoleKeyMade = -not $before.key
  $script:consoleHost = $null
}

# The evidence so far to -Out, copied: the fake's files of the part running stay for the clean-up to read.
function Save-Out {
  if (-not $Out) { return }
  New-Item -ItemType Directory -Force -Path (Join-Path $Out $script:phase) | Out-Null
  Copy-Item -Path (Join-Path $evidence '*') -Destination $Out -Recurse -Force -ErrorAction SilentlyContinue
  Get-ChildItem -LiteralPath $fake -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*.log' -or $_.Name -like '*.pid' } |
    Copy-Item -Destination (Join-Path $Out $script:phase) -Force -ErrorAction SilentlyContinue
  $saved = @((Join-Path $logs 'app-*.log'), $consoles, (Join-Path $tools 'powershell.*.record'), $served, $frontEvents,
    $frontSteps) + $holdRecords
  Copy-Item -Path $saved -Destination $Out -Force -ErrorAction SilentlyContinue
}

function Clean-Up {
  $ErrorActionPreference = 'Continue'
  # The machine-wide entry first: nothing else may reach the stand-in.
  if ($script:ifeo) {
    Remove-ItemProperty -LiteralPath $ifeoKey -Name 'Debugger' -ErrorAction SilentlyContinue
    if ($script:ifeo -eq 'key') { Remove-Item -LiteralPath $ifeoKey -ErrorAction SilentlyContinue }
  }
  # Then the evidence: a step that timed out stops this script within seconds, and the rest below can take longer
  # (#5278). Saved again, whole, once the runs are ended.
  Save-Out
  Restore-ConsoleHost
  Use-Fake $false
  Our-Apps | Stop-Process -Force -ErrorAction SilentlyContinue
  foreach ($line in (Fake-Lines 'pids.log')) {
    $process = Get-Process -Id ([int]$line) -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'powershell') { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
  }
  foreach ($pidFile in @('daemon.pid', 'inside.pid')) { Stop-Ping $pidFile }
  foreach ($process in $started) { if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue } }
  foreach ($token in $tokens) {
    $opened = @(Url-Processes $token | ForEach-Object { [int]$_.ProcessId })
    if ($opened.Count) { Stop-Tree $opened }
  }
  # The holder is told to let go, and ends by HOLD_CAP at the latest; until then the uninstaller cannot remove the file
  # it holds. Its deny of PROCESS_TERMINATE refuses the Stop-Process above only on an account without the debug
  # privilege: on the runner's full administrator token that ended it already, with no last line in its record.
  # Elsewhere it is waited for before the evidence is saved, so the hold's record keeps its last line.
  if ($script:holder) {
    [IO.File]::WriteAllText($letGo, '')
    Wait-For { $script:holder.HasExited } $HOLD_CAP | Out-Null
  }
  # Before the uninstall, so it finds the folder as an install leaves it.
  if ($script:refused) { $null = Refuse-Folder $false }
  if ($Out) {
    Keep-Fake
    Save-Out
  }
  if (-not (Remove-Disk)) { Write-Host "the test's virtual disk stays attached: diskpart said $script:diskpartSaid" }
  # The uninstaller copies itself away and returns at once: what it removes is waited for.
  if ($script:installed -and (Test-Path -LiteralPath (Join-Path $installDir 'uninstall.exe'))) {
    Start-Process -FilePath (Join-Path $installDir 'uninstall.exe') -ArgumentList '/S' | Out-Null
    Wait-For { -not (Test-Path -LiteralPath $installDir) } | Out-Null
  }
  if ($script:ranInstaller) {
    foreach ($left in @($installDir, $shortcut, $desktopShortcut, $uninstallKey)) {
      if (Test-Path -LiteralPath $left) { Remove-Item -LiteralPath $left -Recurse -Force -ErrorAction SilentlyContinue }
    }
  }
  Remove-ItemProperty -LiteralPath $runKey -Name $RUN_VALUE -ErrorAction SilentlyContinue
  Remove-ItemProperty -LiteralPath $approvedKey -Name $RUN_VALUE -ErrorAction SilentlyContinue
  if (-not $hadApprovedKey -and (Test-Path -LiteralPath $approvedKey)) {
    Remove-Item -LiteralPath $approvedKey -ErrorAction SilentlyContinue
  }
  foreach ($folder in @($data, $appLocal)) { Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }
  # The preflight stops on either product key, so one here is the run's.
  foreach ($key in @($productKey, $oldProductKey)) { Remove-Item -LiteralPath $key -Recurse -ErrorAction SilentlyContinue }
  if (-not $hadVendorKey -and (Test-Path -LiteralPath $vendorKey) -and -not (Get-ChildItem -LiteralPath $vendorKey)) {
    Remove-Item -LiteralPath $vendorKey -ErrorAction SilentlyContinue
  }
  if (-not $hadOldVendorKey -and (Test-Path -LiteralPath $oldVendorKey) -and -not (Get-ChildItem -LiteralPath $oldVendorKey)) {
    Remove-Item -LiteralPath $oldVendorKey -ErrorAction SilentlyContinue
  }
  if ($Screens) { Screens-Clean }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  # Removed only now: on Windows 11 the key came back, empty, after Restore-ConsoleHost had removed it while what the
  # run started was still running.
  if ($script:consoleKeyMade) { Remove-Item -LiteralPath $consoleHostKey -Recurse -Force -ErrorAction SilentlyContinue }
}

function Report-Failure($record) {
  if ($script:failure) { Write-Host "FAILED: $script:failure" }
  else { Write-Host "FAILED: the script stopped: $($record.Exception.Message) $($record.InvocationInfo.PositionMessage)" }
  Show-Diagnosis
}

# --- The update: 0.0.1 from update-pair.sh, installed, finds 0.0.2 at 127.0.0.1:8765 and becomes it

# Serves the folder it is given on 127.0.0.1:8765, one request at a time, and writes `ready`, then each request's line,
# to the file it is given.
$serverSource = @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
static class Serve {
  static void Main(string[] args) {
    string root = Path.GetFullPath(args[0]).TrimEnd('\\') + "\\";
    TcpListener listener = new TcpListener(IPAddress.Loopback, int.Parse(args[2]));
    listener.Start();
    File.AppendAllText(args[1], "ready\n");
    while (true) {
      using (TcpClient client = listener.AcceptTcpClient()) {
        try { Answer(client.GetStream(), root, args[1]); } catch (IOException) { }
      }
    }
  }
  static void Answer(NetworkStream stream, string root, string log) {
    StreamReader reader = new StreamReader(stream, Encoding.ASCII);
    string request = reader.ReadLine();
    if (request == null) return;
    for (string header = reader.ReadLine(); !string.IsNullOrEmpty(header); header = reader.ReadLine()) { }
    File.AppendAllText(log, request + "\n");
    string[] parts = request.Split(' ');
    string path = parts.Length > 1 ? Uri.UnescapeDataString(parts[1].Split('?')[0]).TrimStart('/') : "";
    string file = Path.GetFullPath(Path.Combine(root, path.Replace('/', '\\')));
    bool found = file.StartsWith(root, StringComparison.OrdinalIgnoreCase) && File.Exists(file);
    byte[] body = found ? File.ReadAllBytes(file) : new byte[0];
    byte[] head = Encoding.ASCII.GetBytes((found ? "HTTP/1.1 200 OK" : "HTTP/1.1 404 Not Found") +
      "\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n");
    stream.Write(head, 0, head.Length);
    stream.Write(body, 0, body.Length);
  }
}
'@

function Manifest-Requests { @(Lines-Of $served | Where-Object { $_.StartsWith('GET /metadata.json ') }).Count }
function Checked([int]$count) { (Manifest-Requests) -ge $count }

# The updater's installer, `Harness Device-<version>-installer.exe` in a folder of its own.
function Installers { @(Get-Process -Name 'Harness Device-*-installer' -ErrorAction SilentlyContinue) }

# harness-device.exe's version, this install's or the one at `file`, read once no updater installer runs: the read maps
# the file, so a read while one runs can be the very hold that fails its copy, and the test would measure itself
# (#5444). Each caller reads it once.
function Installed-Version {
  param([string]$file = $exe)
  if (-not (Wait-For { (Installers).Count -eq 0 } $INSTALLER_WAIT)) {
    $ids = @(Installers | ForEach-Object { $_.Id }) -join ', '
    Fail "the updater's installer ends within $INSTALLER_WAIT s, before the test reads harness-device.exe, not: $ids"
  }
  try { (Get-Item -LiteralPath $file).VersionInfo.ProductVersion } catch { $null }
}

# Holds harness-device.exe (args[0]) so that nobody may write it, as an earlier Harness Device still exiting does, until
# the second updater installer has run for 10 s, then ends: the first installer's wait runs out, the second's does not.
# 10 s, not less, so that the second installer, however slow its cold start, reaches its wait while the file is held.
# args[4] is how it shares the file: `read`, so nobody may move it aside either, or `read-delete`, as a virus scanner
# opens a file, so it may be moved aside or deleted under the hold, which follows it. It denies PROCESS_TERMINATE to
# everyone, which refuses only a caller without the debug privilege, as on a standard account: a full administrator
# token passes it, and on the runner the template's RmShutdown(RmForceShutdown) ended a holder it listed (#5444), as
# Stop-Process ends one. So no check rests on the deny: no installer's Restart Manager step lists a `read` or
# `read-delete` hold, as one that meets the hold quits in the hook, or has moved the file aside first, and is asked
# about a path the hold no longer holds (Scanned-Checks); a `block` holds no file. It lets go once the file args[3] is
# there, and by itself after args[2] seconds. Writes `<time> holding`, `<time> installer <n> started` and
# `<time> let go` (or `let go on the signal`, or `let go at the cap`) to args[1].
# With args[4] `block` it holds no file: it writes `watching`, and when the hook moves harness-device.exe aside it makes
# a folder of that name first, so the installer's copy is refused, then `blocked` and, 8 s later, the folder removed,
# `let go`; or `saw no harness-device.exe.old` at the cap or the signal, `lost: <why>` when the copy made the file
# first, or `kept: <why>` when the folder does not go within 2 s.
$holderSource = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
static class ExeHolder {
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl, uint revision, out IntPtr sd, IntPtr size);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern bool SetKernelObjectSecurity(IntPtr handle, uint info, IntPtr sd);
  [DllImport("kernel32.dll")]
  static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")]
  static extern IntPtr LocalFree(IntPtr memory);
  const uint DACL_SECURITY_INFORMATION = 4;
  static string record;
  static void Main(string[] args) {
    record = args[1];
    DateTime cap = DateTime.UtcNow.AddSeconds(int.Parse(args[2]));
    IntPtr sd;
    // Everyone: PROCESS_TERMINATE (0x1) denied, every other right allowed.
    if (!ConvertStringSecurityDescriptorToSecurityDescriptor("D:(D;;0x1;;;WD)(A;;0x1fffff;;;WD)", 1, out sd, IntPtr.Zero)) {
      Write("no guard: " + Marshal.GetLastWin32Error());
      return;
    }
    bool guarded = SetKernelObjectSecurity(GetCurrentProcess(), DACL_SECURITY_INFORMATION, sd);
    int error = Marshal.GetLastWin32Error();
    LocalFree(sd);
    if (!guarded) {
      Write("no guard: " + error);
      return;
    }
    if (args[4] == "block") {
      Block(args[0], args[3], cap);
      return;
    }
    FileShare share;
    if (args[4] == "read") share = FileShare.Read;
    else if (args[4] == "read-delete") share = FileShare.Read | FileShare.Delete;
    else {
      Write("no share mode: " + args[4]);
      return;
    }
    FileStream held;
    try {
      held = new FileStream(args[0], FileMode.Open, FileAccess.Read, share);
    } catch (Exception e) {
      Write("no hold: " + e.Message);
      return;
    }
    Write("holding");
    int started = 0;
    bool running = false;
    DateTime letGo = cap;
    bool told = false;
    while (DateTime.UtcNow < letGo) {
      if (File.Exists(args[3])) {
        told = true;
        break;
      }
      bool now = Installing();
      // Counted as they appear: the first installer has ended before 0.0.1 runs again and starts the second.
      if (now && !running) {
        started++;
        Write("installer " + started + " started");
        if (started == 2 && DateTime.UtcNow.AddSeconds(10) < cap) letGo = DateTime.UtcNow.AddSeconds(10);
      }
      running = now;
      Thread.Sleep(50);
    }
    held.Dispose();
    Write(told ? "let go on the signal" : letGo < cap ? "let go" : "let go at the cap");
  }
  // The block, a new exe refused as a virus scanner refuses one: the moment harness-device.exe.old appears, a folder
  // named harness-device.exe, before the installer's copy can make the file. No process holds a folder, so the
  // template's Restart Manager step finds nothing to end: a new file held open was found, and on the runner's
  // administrator token ended, holder and all, so the copy went on (#5444). The copy cannot open a folder for writing,
  // so the quiet install fails; the put back cannot move a file over one (access denied), so it tries again until the
  // folder goes. Kept BLOCK_MS, longer than the 5 s the put back once gave up after, within its 30 s, then removed.
  // Polled without a pause, so the copy, which comes after the hook's log line and Restart Manager's look at the path,
  // is always later. CreateDirectoryW, not Directory.CreateDirectory, which succeeds on a folder already there. A
  // virus scanner can open the new folder without sharing its deletion, so its removal is tried again every 100 ms, for
  // REMOVE_MS at most.
  const int BLOCK_MS = 8000;
  const int REMOVE_MS = 2000;
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateDirectoryW(string path, IntPtr security);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool RemoveDirectoryW(string path);
  static void Block(string exe, string signal, DateTime cap) {
    string aside = exe + ".old";
    Write("watching");
    while (!File.Exists(aside)) {
      if (DateTime.UtcNow >= cap || File.Exists(signal)) {
        Write("saw no harness-device.exe.old");
        return;
      }
      Thread.Yield();
    }
    if (!CreateDirectoryW(exe, IntPtr.Zero)) {
      Write("lost: error " + Marshal.GetLastWin32Error());
      return;
    }
    Write("blocked");
    Thread.Sleep(BLOCK_MS);
    DateTime removeBy = DateTime.UtcNow.AddMilliseconds(REMOVE_MS);
    while (!RemoveDirectoryW(exe)) {
      int error = Marshal.GetLastWin32Error();
      if (DateTime.UtcNow >= removeBy) {
        Write("kept: error " + error);
        return;
      }
      Thread.Sleep(100);
    }
    Write("let go");
  }
  static bool Installing() {
    bool found = false;
    foreach (Process process in Process.GetProcesses()) {
      string name = process.ProcessName;
      if (name.StartsWith("Harness Device-", StringComparison.Ordinal) && name.EndsWith("-installer", StringComparison.Ordinal)) {
        found = true;
      }
      process.Dispose();
    }
    return found;
  }
  static void Write(string text) {
    File.AppendAllText(record, DateTime.UtcNow.ToString("HH:mm:ss.fff") + " " + text + "\n");
  }
}
'@

# A program that sleeps until it is ended, built as harness-device.exe in the test's own folder: a process of that name
# whose image is not the installed file.
$sleeperSource = @'
using System.Threading;
static class Sleeper {
  static void Main() { Thread.Sleep(Timeout.Infinite); }
}
'@

# A holder's lines without their time.
function Hold-Lines([string]$record = $holdRecord) {
  @(Lines-Of $record | ForEach-Object { $_.Substring($_.IndexOf(' ') + 1) })
}

# Whether the test's exe-holder still runs, or its exit code: one ended from outside writes no last line.
function Holder-State {
  if ($script:holder.HasExited) { "the holder exited, code $($script:holder.ExitCode)" } else { 'the holder runs' }
}

# Starts the test's exe-holder on harness-device.exe in `mode` (its args[4]: `read`, `read-delete` or `block`), writing
# to `record`, and waits until it holds the file, or for `block` watches for it to be moved aside. A let-go signal left
# by a hold before is removed first.
function Hold-Exe([string]$holderExe, [string]$record, [string]$mode) {
  Remove-Item -LiteralPath $letGo -Force -ErrorAction SilentlyContinue
  $script:holder =
    Start-Process -FilePath $holderExe -ArgumentList "`"$exe`" `"$record`" $HOLD_CAP `"$letGo`" $mode" -PassThru
  $started.Add($script:holder)
  # Held from the start, for Holder-State: Windows PowerShell has no exit code for a process whose handle it opened
  # after the exit.
  $null = $script:holder.Handle
  $ready = if ($mode -eq 'block') { 'watching' } else { 'holding' }
  # A holder that ends first, as on `no guard`, fails at once.
  $null = Wait-For { ((Hold-Lines $record) -contains $ready) -or $script:holder.HasExited }
  if ((Hold-Lines $record) -notcontains $ready) {
    Fail "the test's $mode hold on harness-device.exe starts: $(Holder-State): $((Hold-Lines $record) -join ', ')"
  }
}

# A process's command line, as Windows keeps it, its trailing spaces cut.
function Command-Line([int]$processId) {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction SilentlyContinue
  if ($process) { "$($process.CommandLine)".TrimEnd() } else { '' }
}

# When this launch's log said `line`, each time, in UTC: the log's times are whole seconds.
function Times-Of([string]$line) {
  $text = Log-Text
  if ($text.Length -le $script:mark) { return @() }
  @($text.Substring($script:mark) -split "`n" | ForEach-Object {
      $at = $_.IndexOf(' ')
      if ($at -gt 0 -and $_.Substring($at + 1) -ceq $line) {
        $styles = [Globalization.DateTimeStyles]'AssumeUniversal, AdjustToUniversal'
        [DateTime]::ParseExact($_.Substring(0, $at), "yyyy-MM-dd'T'HH:mm:ss'Z'",
          [Globalization.CultureInfo]::InvariantCulture, $styles)
      }
    })
}

# This launch's lines of the hook starting the old app again, for a failure to say whether it did.
function Start-Lines {
  $said = @(Run-Log | Where-Object { $_ -cmatch $START_LINES })
  if ($said.Count) { "the log says: $($said -join ', ')" } else { 'the log has no start line of the hook' }
}

# Every harness-device process running now, of any folder, by image name and id only, never its path, and whether it
# runs from this install's file: for a failure to say whether the app ran at all.
function Device-Processes {
  $ours = @(Our-Apps | ForEach-Object { $_.Id })
  $running = @(Get-CimInstance Win32_Process -Filter "Name LIKE 'harness-device%'" -ErrorAction SilentlyContinue)
  if (-not $running.Count) { return 'no harness-device process runs' }
  $named = @($running | ForEach-Object {
      $whose = if ($ours -contains [int]$_.ProcessId) { 'this install' } else { 'not this install' }
      "$($_.Name) $($_.ProcessId) ($whose)"
    })
  "running: $($named -join ', ')"
}

# This launch's waits on harness-device.exe, in ms, as the hook logs them.
function Waits { @(Run-Log | ForEach-Object { if ($_ -cmatch $WAITED_LINE) { [int]$Matches[1] } }) }
# This launch's lines of the hook ending Harness Device itself, still running from the file at the end of the wait.
function Ends { @(Run-Log | Where-Object { $_ -cmatch $ENDS_LINE }) }

# Runs the 0.0.2 installer of the pair as the updater does, quiet and in update mode, and waits for its exit code.
# Clean-Up ends it if the run fails first.
function Run-Updated([string]$arguments) {
  $setup = Start-Process -FilePath $updated -ArgumentList $arguments -PassThru
  $started.Add($setup)
  # Held from the start: Windows PowerShell has no exit code for a process whose handle it opened after the exit.
  $null = $setup.Handle
  if (-not $setup.WaitForExit($INSTALLER_WAIT * 1000)) {
    Fail "the 0.0.2 installer, $arguments, ends within $INSTALLER_WAIT s"
  }
  $setup.ExitCode
}

function Update-Checks {
  if (-not $csc) { Fail 'the .NET Framework compiler (csc.exe) is on this Windows' }
  $server = Build-Tool 'serve' 'winexe' $serverSource @()
  $holderExe = Build-Tool 'exe-holder' 'winexe' $holderSource @()
  $sameNameExe = Build-Tool 'harness-device' 'winexe' $sleeperSource @()
  $started.Add((Start-Process -FilePath $server -ArgumentList "`"$Update`" `"$served`" $PORT" -PassThru))
  if (-not (Wait-For { (Lines-Of $served) -contains 'ready' })) { Fail "the pair is served on 127.0.0.1:$PORT" }

  Full-Disk-Checks
  Install-Silently
  $running = Our-Apps
  if ($running.Count) {
    $running | Stop-Process -Force
    if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the app started by the installer ends' }
  }
  $found = Installed-Version
  if ($found -ne '0.0.1') { Fail "/S installs 0.0.1, not $found" }
  Ok '/S installs 0.0.1'
  Put-Back-Checks $holderExe
  Refused-Checks

  # The race of #5444, made certain: harness-device.exe stays held after 0.0.1 ends, through the first installer's wait.
  Hold-Exe $holderExe $holdRecord 'read'

  # cliSeen and askedSignIn: nothing is installed and no window opens. The login item is the run's to write, so the
  # update is seen to keep it.
  Save-State $true $true $false
  Use-Fake $false
  $deadline = [DateTime]::UtcNow.AddSeconds($UPDATE_WAIT)
  $left = { [Math]::Max(1, [int]($deadline - [DateTime]::UtcNow).TotalSeconds) }
  Launch 'update'
  if (-not (Wait-For { Logged 'login item: registered' })) { Fail 'the first run registers the login item' }
  $quoted = "`"$exe`""
  if ((Run-Value) -ine $quoted) { Fail "the Run value $RUN_VALUE is the quoted exe, not $(Run-Value)" }
  # Off from here, as the menu's row and Startup Apps leave it: the update is seen to keep that too.
  Turn-Off-Startup
  $off = Startup-Switch
  if (-not (Wait-For { Logged 'update: found 0.0.2' } (& $left))) { Fail '0.0.1 logs update: found 0.0.2' }
  if (-not (Wait-For { Logged 'update: installing 0.0.2' } (& $left))) { Fail '0.0.1 logs update: installing 0.0.2' }
  Ok '0.0.1 logs update: found 0.0.2, then update: installing 0.0.2'

  # The plugin ends the app as it starts the installer, which starts the app again when it is done.
  if (-not (Wait-For { $script:app.HasExited })) { Fail '0.0.1 ends for the install' }
  if (-not (Wait-For { (Installers).Count -gt 0 })) { Fail "0.0.1's installer runs" }
  $first = (Installers)[0]
  # Held from the start: Windows PowerShell has no exit code for a process whose handle it opened after the exit.
  $null = $first.Handle
  # The updater runs its installer quiet, as tauri.conf.json says: /S, never /P, whose boxes wait on a person. Read from
  # Windows' process list while the installer waits on the hold: the installer's file is never opened.
  $setupLine = Command-Line $first.Id
  $switches = @($setupLine -split '\s+')
  if (($switches -cnotcontains '/S') -or ($switches -icontains '/P')) {
    Fail "the updater runs its installer quiet, with /S and no /P, not: $setupLine"
  }
  Ok 'the updater runs its installer quiet: /S, no /P'
  # Still held when its wait ends, the first installer gives up without asking anyone: one coded line, harness-device.exe
  # as it was, and 0.0.1 running again, which finds 0.0.2 again.
  if (-not (Wait-For { Logged $HELD_LINE } (& $left))) { Fail "the first installer logs $HELD_LINE" }
  if (-not (Wait-For { $first.HasExited })) { Fail 'the first installer ends, leaving no window' }
  if ($first.ExitCode -ne 2) { Fail "the first installer, which installed nothing, exits 2, not $($first.ExitCode)" }
  $found = Installed-Version
  if ($found -ne '0.0.1') { Fail "harness-device.exe stays 0.0.1 when the first installer fails, not $found" }
  Ok "the first installer, harness-device.exe still held, logs $HELD_LINE, exits $($first.ExitCode) and leaves 0.0.1"
  # The first installer starts 0.0.1 again and tells it what it could not install, and how often: 0.0.2, once. So the
  # second 0.0.1 waits 2 checks before it downloads 0.0.2 again, as after an install of its own that failed.
  if (-not (Wait-For { (Our-Apps).Count -gt 0 } (& $left))) { Fail 'the first installer starts 0.0.1 again' }
  $again = (Our-Apps)[0]
  # Read while it runs, in whole seconds as the log's times: the app's own clock starts no sooner.
  $againAt = $again.StartTime.ToUniversalTime()
  $againAt = $againAt.AddTicks(-($againAt.Ticks % [TimeSpan]::TicksPerSecond))
  $line = Command-Line $again.Id
  if ($line -cnotmatch '\s--update-held=0\.0\.2,1$') {
    Fail "the first installer starts 0.0.1 again with the one argument --update-held=0.0.2,1, not: $line"
  }
  if (-not (Wait-For { Logged $APP_HELD_1 } (& $left))) { Fail "0.0.1, started again, logs $APP_HELD_1" }
  if ((Times-Logged $STARTED_LINE) -ne 1) { Fail "the first installer logs $STARTED_LINE once: $(Start-Lines)" }
  Ok "the first installer starts 0.0.1 again with --update-held=0.0.2,1, and it logs $APP_HELD_1"
  if (-not (Wait-For { (Times-Logged 'update: found 0.0.2') -ge 2 } (& $left))) {
    Fail '0.0.1 runs again and logs update: found 0.0.2'
  }
  if (-not (Wait-For { (Times-Logged 'update: installing 0.0.2') -ge 2 } (& $left))) {
    Fail '0.0.1, run again, logs update: installing 0.0.2'
  }
  $installing = @(Times-Of 'update: installing 0.0.2')
  $after = [int][Math]::Floor(($installing[1] - $againAt).TotalSeconds)
  if ($after -lt 2 * $CHECK_EVERY_SECS) {
    Fail "0.0.1, started again, installs 0.0.2 no sooner than 2 checks after its start, not $after s"
  }
  Ok "0.0.1 runs again, finds 0.0.2 again and installs it, $after s after its start"

  # 0.0.1 asks again a minute after a check or download that failed, and a 0.0.1 an installer started may have asked:
  # only a request from here on, once the second 0.0.1 is installing, is the relaunched app's.
  $asked = Manifest-Requests
  # The plugin starts the second installer, then ends 0.0.1. harness-device.exe is read once that installer has ended,
  # never polled under it: a read maps the file, and so could be the hold that fails the install.
  if (-not (Wait-For { Gone $again.Id } (& $left))) { Fail '0.0.1, run again, ends for the second install' }
  if (-not (Wait-For { (Installers).Count -eq 0 } (& $left))) {
    $ids = @(Installers | ForEach-Object { $_.Id }) -join ', '
    Fail "the second installer ends within $UPDATE_WAIT s of the launch, not: $ids running"
  }
  $found = Installed-Version
  if ($found -ne '0.0.2') {
    if (-not $found) { $found = 'no version (no file, or one that cannot be read)' }
    Fail "the update makes harness-device.exe 0.0.2 within $UPDATE_WAIT s of the launch: expected 0.0.2, found $found"
  }
  if (-not (Wait-For { $script:holder.HasExited })) { Fail 'the test lets go of harness-device.exe and ends' }
  $hold = Hold-Lines
  if (-not (($hold -contains 'installer 2 started') -and ($hold -contains 'let go'))) {
    Fail "the test held harness-device.exe until 10 s after the second installer started: $($hold -join ', ')"
  }
  Note "the hold on harness-device.exe: $((Lines-Of $holdRecord) -join ', ')"
  # Both installers waited: the first for all of its bound, the second until the hold let go.
  $waits = Waits
  if ($waits.Count -ne 2) {
    Fail "each installer logs update: waited <n> ms for harness-device.exe, two in all, not $($waits.Count): $waits"
  }
  if ($waits[0] -lt $RELEASE_WAIT_MS) {
    Fail "the first installer waits $RELEASE_WAIT_MS ms or more for harness-device.exe, not $($waits[0]) ms"
  }
  if ($waits[1] -ge $RELEASE_WAIT_MS) {
    Fail "the second installer waits under $RELEASE_WAIT_MS ms for harness-device.exe, not $($waits[1]) ms"
  }
  Ok "the first installer waited $($waits[0]) ms for harness-device.exe and the second $($waits[1]) ms"
  # Neither wait ended on Harness Device itself: 0.0.1 had ended, and only the test held the file.
  if ((Ends).Count -ne 0) { Fail "no installer finds Harness Device still running: $((Ends) -join ', ')" }
  # The first installer could not move the file aside under the hold, which shares no deleting; the second did, once
  # the hold let go, and deleted it after the copy.
  if ((Times-Logged $ASIDE_LINE) -ne 1) {
    Fail "the second installer, and only it, logs ${ASIDE_LINE}: $(Times-Logged $ASIDE_LINE) in all"
  }
  if (-not (Wait-For { -not (Test-Path -LiteralPath $aside) })) { Fail 'the update leaves no harness-device.exe.old' }
  Ok 'the installed harness-device.exe is 0.0.2, although it was held until 10 s after the second installer started'
  # Both 0.0.1 runs have ended by now: the installer writes harness-device.exe only once no process runs it.
  $relaunched = { (Our-Apps).Count -gt 0 }
  if (-not (Wait-For $relaunched (& $left))) { Fail 'the app runs again after the update' }
  if (-not (Wait-For { Checked ($asked + 1) } (& $left))) { Fail 'the relaunched app checks the manifest' }
  Ok 'the app runs again, 0.0.2, and checks the manifest'
  if ((Run-Value) -ine $quoted) { Fail "the update keeps the Run value $RUN_VALUE, the quoted exe: it is $(Run-Value)" }
  if ((Startup-Switch) -cne $off) { Fail "the update leaves a login item that is off as it was: $off, not $(Startup-Switch)" }
  Ok "the update keeps the Run value $RUN_VALUE, and Startup Apps' switch off"

  # A check starts only once the one before it was answered, so the relaunched app's second request shows its first was
  # answered: any update it found is logged by then.
  if (-not (Wait-For { Checked ($asked + 2) } (& $left))) { Fail 'the relaunched app checks again, a minute later' }
  if ((Times-Logged 'update: found 0.0.2') -ne 2) { Fail '0.0.2 finds no update: one update: found per 0.0.1 run' }
  if ((Times-Logged $HELD_LINE) -ne 1) { Fail "the second installer installs: one $HELD_LINE in the log" }
  # The second installer passes its arguments on to the 0.0.2 it starts, as the template does, and 0.0.2 drops a held
  # version no newer than its own, unsaid: the second 0.0.1's line is the only one of a launch argument.
  $said = @(Run-Log | Where-Object { $_ -cmatch $APP_HELD_ANY })
  if (($said.Count -ne 1) -or ($said[0] -cne $APP_HELD_1)) {
    Fail "only the second 0.0.1 logs $APP_HELD_1, and 0.0.2 says nothing of its argument, not: $($said -join ', ')"
  }
  Ok '0.0.2 checks the manifest and finds no update'

  Hung-Checks $sameNameExe
  Scanned-Checks $holderExe
  Held-Again-Checks $holderExe
  Aside-Start-Checks
}

# The full-disk check's virtual disk: its largest size, and what the fill leaves free on it, far less than
# harness-device.exe needs, so the copy fails part way.
$DISK_MB = 1024
$DISK_ROOM_BYTES = 1MB

# Runs diskpart's `commands` from a script file, for WAIT at most: true when it exits 0. What it printed is kept in
# $script:diskpartSaid for a failure's message.
function Run-Diskpart([string[]]$commands) {
  $script:diskpartRuns++
  $commandFile = Join-Path $work "diskpart-$($script:diskpartRuns).txt"
  $said = Join-Path $work "diskpart-$($script:diskpartRuns).out"
  [IO.File]::WriteAllLines($commandFile, $commands)
  $diskpart = Join-Path $env:SystemRoot 'System32\diskpart.exe'
  $run = Start-Process -FilePath $diskpart -ArgumentList "/s `"$commandFile`"" -RedirectStandardOutput $said -NoNewWindow -PassThru
  # Held from the start: Windows PowerShell has no exit code for a process whose handle it opened after the exit.
  $null = $run.Handle
  $ended = $run.WaitForExit($WAIT * 1000)
  if (-not $ended) { Stop-Process -Id $run.Id -Force -ErrorAction SilentlyContinue }
  $script:diskpartSaid = @(Lines-Of $said | ForEach-Object { $_.Trim() } | Where-Object { $_ }) -join ' / '
  $ended -and ($run.ExitCode -eq 0)
}

# The full-disk check's disk goes: the 0.0.1 on it ended and uninstalled, the disk detached, then its file and folder
# removed. True once it is gone. The clean-up runs it too, after a failure.
function Remove-Disk {
  $made = $script:disk
  if (-not $made) { return $true }
  Our-Apps $made.exe | Stop-Process -Force -ErrorAction SilentlyContinue
  $null = Wait-For { (Our-Apps $made.exe).Count -eq 0 }
  $uninstaller = Join-Path $made.dir 'uninstall.exe'
  if (Test-Path -LiteralPath $uninstaller) {
    # It copies itself away and returns at once: what it removes is waited for.
    Start-Process -FilePath $uninstaller -ArgumentList '/S' | Out-Null
    $null = Wait-For { -not (Test-Path -LiteralPath $made.dir) }
  }
  if ($made.attached) {
    & mountvol "$($made.mount)\" /D | Out-Null
    if (-not (Run-Diskpart @("select vdisk file=`"$($made.file)`"", 'detach vdisk'))) { return $false }
    $made.attached = $false
  }
  # Only once detached: the folder was the disk's mount point.
  Remove-Item -LiteralPath $made.file -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $made.mount -Recurse -Force -ErrorAction SilentlyContinue
  $script:disk = $null
  -not (Test-Path -LiteralPath $made.file)
}

# A full disk: the quiet installer's copy of the new harness-device.exe fails part way, after the hook moved the old one
# aside, as the volume has no room left for it. Quiet (/S), as the updater runs it, NSIS shows no box for the write
# error, so the install ends by itself, and its .onInstFailed puts 0.0.1 back and starts it again (#5444). The volume is
# a virtual disk of the test's own, mounted on an empty folder, with 0.0.1 installed on it (/D) and all but
# DISK_ROOM_BYTES of its free space taken by one file. Attaching a disk changes the machine, so it runs on a
# GitHub-hosted runner only, where the test runs as an administrator, as diskpart needs. It runs before 0.0.1 is
# installed in its own folder: until the check ends, the install folder Tauri keeps under the product's key is the
# disk's.
function Full-Disk-Checks {
  if (-not $githubHosted) {
    Note 'a full disk is checked on a GitHub-hosted runner only: it attaches a virtual disk'
    return
  }
  $script:phase = 'update-full-disk'
  $script:mark = (Log-Text).Length
  # In the runner's temp folder, whose path has no short names, unlike the TEMP that holds the test's other files.
  $base = Join-Path $env:RUNNER_TEMP ('harness-device-full-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  $dir = Join-Path $base 'Harness Device'
  $made = @{ file = "$base.vhd"; mount = $base; dir = $dir; exe = (Join-Path $dir 'harness-device.exe'); attached = $true }
  $script:disk = $made
  New-Item -ItemType Directory -Force -Path $base | Out-Null
  $created = Run-Diskpart @(
    "create vdisk file=`"$($made.file)`" maximum=$DISK_MB type=expandable",
    "select vdisk file=`"$($made.file)`"",
    'attach vdisk',
    'create partition primary',
    'format fs=ntfs quick',
    "assign mount=`"$base`"")
  if (-not $created) { Fail "the test makes a $DISK_MB MB virtual disk and mounts it: diskpart said $script:diskpartSaid" }
  Save-State $true $true $true
  $script:ranInstaller = $true
  $setup = Start-Process -FilePath $Installer -ArgumentList "/S /D=$dir" -PassThru
  # Clean-Up ends it if the run fails first: running, it holds the disk, whose detach would fail.
  $started.Add($setup)
  # Held from the start: Windows PowerShell has no exit code for a process whose handle it opened after the exit.
  $null = $setup.Handle
  if (-not $setup.WaitForExit(300000)) {
    Fail "the 0.0.1 installer, /S on the disk, ends within 5 minutes, as the first install may start cold"
  }
  if ($setup.ExitCode -ne 0) { Fail "the 0.0.1 installer, /S on the disk, exits 0, not $($setup.ExitCode)" }
  $running = Our-Apps $made.exe
  if ($running.Count) {
    $running | Stop-Process -Force
    if (-not (Wait-For { (Our-Apps $made.exe).Count -eq 0 })) { Fail 'the app started by the installer on the disk ends' }
  }
  $found = Installed-Version $made.exe
  if ($found -ne '0.0.1') { Fail "/S /D= installs 0.0.1 on the disk, not $found" }
  $size = (Get-Item -LiteralPath $made.exe).Length
  $free = [E2E.Native]::FreeBytes("$base\")
  if ($free -le $DISK_ROOM_BYTES) { Fail "the disk has room left after 0.0.1's install: $free bytes" }
  # One file, its clusters taken as its length is set: nothing is written.
  try {
    $fill = [IO.File]::Open((Join-Path $base 'fill'), 'CreateNew', 'Write', 'None')
    try { $fill.SetLength($free - $DISK_ROOM_BYTES) } finally { $fill.Dispose() }
  } catch {
    Fail "the test fills the disk, all but $DISK_ROOM_BYTES of its $free free bytes: $($_.Exception.Message)"
  }
  $free = [E2E.Native]::FreeBytes("$base\")
  if (($free -lt 0) -or ($free -ge $size)) {
    Fail "the full disk has less room than harness-device.exe's $size bytes, not $free"
  }
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $code = Run-Updated '/S /UPDATE'
  $took = $timer.ElapsedMilliseconds
  if ($code -ne 2) { Fail "the quiet installer, the disk full, ends by itself and exits 2, not $code" }
  if ((Times-Logged $ASIDE_LINE) -ne 1) {
    Fail "the installer on the full disk logs $ASIDE_LINE once, not $(Times-Logged $ASIDE_LINE) times"
  }
  if ((Times-Logged $PUT_BACK_LINE) -ne 1) {
    $times = Times-Logged $PUT_BACK_LINE
    Fail "the installer on the full disk logs $PUT_BACK_LINE once, not $times times: $((Run-Log) -join ' | ')"
  }
  if ((Waits).Count -ne 0) { Fail "the installer, nothing holding harness-device.exe, does not wait, not: $(Waits) ms" }
  $found = Installed-Version $made.exe
  if ($found -ne '0.0.1') {
    if (-not $found) { $found = 'no version (no file, or one that cannot be read)' }
    Fail "harness-device.exe on the full disk is 0.0.1 again, put back, not $found"
  }
  if (Test-Path -LiteralPath (Join-Path $dir 'harness-device.exe.old')) {
    Fail 'no harness-device.exe.old is left on the full disk once 0.0.1 is put back'
  }
  if (-not (Wait-For { (Our-Apps $made.exe).Count -gt 0 })) {
    Fail 'the installer starts the 0.0.1 it put back on the full disk'
  }
  $line = Command-Line ((Our-Apps $made.exe)[0].Id)
  if ($line -cnotmatch '\s--update-held=0\.0\.2,1$') {
    Fail "the installer starts the 0.0.1 it put back on the full disk with --update-held=0.0.2,1, not: $line"
  }
  if (-not (Wait-For { Logged $APP_HELD_1 })) { Fail "0.0.1, put back on the full disk and started again, logs $APP_HELD_1" }
  if ((Times-Logged $STARTED_LINE) -ne 1) {
    Fail "the installer on the full disk logs $STARTED_LINE once: $(Start-Lines)"
  }
  Ok "a full disk: the quiet installer ends by itself in $took ms, exits 2, puts 0.0.1 back, logs $PUT_BACK_LINE and starts it again"
  if (-not (Remove-Disk)) { Fail "the test removes its virtual disk: diskpart said $script:diskpartSaid" }
  # The uninstall keeps the install folder under the product's key, which is the disk's: 0.0.1 is next installed in its
  # own folder.
  Remove-Item -LiteralPath $productKey -Recurse -ErrorAction SilentlyContinue
}

# A Harness Device that hangs while it is updated: it still runs from harness-device.exe when the hook's wait ends, so
# the installer ends it itself, moves the file aside and installs (#5444). Another program named harness-device.exe,
# from another folder, runs all along: the installer ends only a process whose image is the installed file, by
# identity, never one by its name.
function Hung-Checks([string]$sameNameExe) {
  $script:phase = 'update-hung'
  $script:mark = (Log-Text).Length
  $sameName = Start-Process -FilePath $sameNameExe -PassThru
  $started.Add($sameName)
  $running = Our-Apps
  if ($running.Count -ne 1) { Fail "one 0.0.2 runs before it hangs, not $($running.Count)" }
  $hung = $running[0]
  $status = [E2E.Native]::Suspend($hung.Id)
  if ($status -ne 0) { Fail "the test suspends 0.0.2, as a hung app: NtSuspendProcess answered $status" }
  $code = Run-Updated '/S /UPDATE /R'
  $waits = Waits
  if (($waits.Count -ne 1) -or ($waits[0] -lt $RELEASE_WAIT_MS)) {
    Fail "the installer waits $RELEASE_WAIT_MS ms or more for the hung app, in one update: waited line, not: $waits"
  }
  $ends = Ends
  if ($ends.Count -ne 1) { Fail "the installer logs once that it ended the hung app, not: $($ends -join ', ')" }
  if ((Times-Logged $HELD_LINE) -ne 0) { Fail "the installer ends the hung app, not $HELD_LINE" }
  # Ended, the hung app's file is moved aside, then deleted after the copy.
  if ((Times-Logged $ASIDE_LINE) -ne 1) {
    Fail "the installer moves the ended app's file aside: $ASIDE_LINE once, not $(Times-Logged $ASIDE_LINE) times"
  }
  if ($code -ne 0) { Fail "the installer, the hung app ended, installs and exits 0, not $code" }
  if (-not (Wait-For { Gone $hung.Id })) { Fail 'the hung 0.0.2 has ended' }
  if (-not (Wait-For { @(Our-Apps | Where-Object { $_.Id -ne $hung.Id }).Count -gt 0 })) {
    Fail 'the installer starts 0.0.2 again'
  }
  if (-not (Wait-For { -not (Test-Path -LiteralPath $aside) })) {
    Fail 'the installer over the hung app leaves no harness-device.exe.old'
  }
  if ($sameName.HasExited) { Fail 'the installer leaves alone a harness-device.exe of another folder, which still runs' }
  Stop-Process -Id $sameName.Id -Force
  if (-not (Wait-For { $sameName.HasExited })) { Fail 'the other harness-device.exe ends when the test ends it' }
  Ok "a hung 0.0.2: the installer waits $($waits[0]) ms, ends it, exits 0 and 0.0.2 runs again; the other one ran on"
}

# Held as a virus scanner holds a file, sharing reading and deleting, from before the installer starts until after it
# ends, harness-device.exe can still be moved aside: the copy writes a path nothing holds, so the update installs at
# once, with no wait (#5444). The hold follows the moved file, which goes once nothing holds it: the installer deletes
# it, or the app as it starts.
function Scanned-Checks([string]$holderExe) {
  $script:phase = 'update-scanned'
  $script:mark = (Log-Text).Length
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail '0.0.2 ends before the scanner-like hold' }
  Hold-Exe $holderExe $scanRecord 'read-delete'
  $code = Run-Updated '/S /UPDATE /R'
  $waits = Waits
  if ($waits.Count -ne 0) { Fail "the installer does not wait on a hold that shares deleting, not: $waits ms" }
  if ((Times-Logged $HELD_LINE) -ne 0) { Fail "the installer, the file held sharing deleting, does not log $HELD_LINE" }
  if ($code -ne 0) { Fail "the installer, the file held sharing deleting, installs and exits 0, not $code" }
  if ((Times-Logged $ASIDE_LINE) -ne 1) {
    Fail "the installer logs $ASIDE_LINE once, not $(Times-Logged $ASIDE_LINE) times"
  }
  # The test's installer is not the updater's, whose start the holder counts: it only held.
  $hold = Hold-Lines $scanRecord
  if (($hold -join ', ') -cne 'holding') {
    Fail "the test held harness-device.exe through the whole install: $($hold -join ', ')"
  }
  $found = Installed-Version
  if ($found -ne '0.0.2') { Fail "the installer writes harness-device.exe 0.0.2, not $found" }
  if (-not (Wait-For { @(Our-Apps).Count -gt 0 })) { Fail 'the installer starts 0.0.2 again' }
  [IO.File]::WriteAllText($letGo, '')
  if (-not (Wait-For { $script:holder.HasExited })) { Fail 'the scanner-like hold lets go and ends' }
  if (-not ((Hold-Lines $scanRecord) -contains 'let go on the signal')) {
    Fail "the test held harness-device.exe until it was told: $((Hold-Lines $scanRecord) -join ', ')"
  }
  if (-not (Wait-For { -not (Test-Path -LiteralPath $aside) })) {
    Fail 'harness-device.exe.old is gone once nothing holds it (the installer deleted it, or the app as it started)'
  }
  Ok 'held as a scanner holds it, harness-device.exe is moved aside and replaced at once: no wait, exit 0, no .old left'
}

# Held by another program past the wait, each update fails; the installer counts one try more than the one it was
# given, and gives the count to the app it starts again, whose wait doubles with each try (app.rs's tests). Here that
# app is 0.0.2, which drops a held 0.0.2, its own version, unsaid.
function Held-Again-Checks([string]$holderExe) {
  $script:phase = 'update-held-again'
  $script:mark = (Log-Text).Length
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail '0.0.2 ends before the next hold' }
  Hold-Exe $holderExe $holdAgainRecord 'read'
  # The app the installer starts again checks the manifest once it has read its launch argument.
  $asked = Manifest-Requests
  $code = Run-Updated '/S /UPDATE /R /ARGS --update-held=0.0.2,4'
  if ((Times-Logged $HELD_LINE) -ne 1) {
    Fail "the installer, harness-device.exe held, logs $HELD_LINE once, not $(Times-Logged $HELD_LINE) times"
  }
  $waits = Waits
  if (($waits.Count -ne 1) -or ($waits[0] -lt $RELEASE_WAIT_MS)) {
    Fail "the installer waits $RELEASE_WAIT_MS ms or more for harness-device.exe, one update: waited line, not: $waits"
  }
  if ((Ends).Count -ne 0) { Fail "the installer finds no Harness Device running: $((Ends) -join ', ')" }
  # The hold shares no deleting, so the file cannot be moved aside either: refused, the installer waited, as above.
  if ((Times-Logged $ASIDE_LINE) -ne 0) { Fail "the installer cannot move the held file aside, not $ASIDE_LINE" }
  if (Test-Path -LiteralPath $aside) { Fail 'the held installer leaves no harness-device.exe.old' }
  if ($code -ne 2) { Fail "the installer, which installed nothing, exits 2, not $code" }
  if (-not (Wait-For { (Our-Apps).Count -gt 0 })) { Fail 'the installer starts 0.0.2 again' }
  $line = Command-Line ((Our-Apps)[0].Id)
  if ($line -cnotmatch '\s--update-held=0\.0\.2,5$') {
    Fail "the installer given try 4 starts the app with the one argument --update-held=0.0.2,5, not: $line"
  }
  if ((Times-Logged $STARTED_LINE) -ne 1) { Fail "the installer given try 4 logs $STARTED_LINE once: $(Start-Lines)" }
  if (-not (Wait-For { Checked ($asked + 1) })) { Fail 'the app started again checks the manifest' }
  $said = @(Run-Log | Where-Object { $_ -cmatch $APP_HELD_ANY })
  if ($said.Count) { Fail "0.0.2 drops --update-held=0.0.2,5, its own version, unsaid, not: $($said -join ', ')" }
  Ok 'held again, the installer given try 4 exits 2 and starts the app with --update-held=0.0.2,5, dropped unsaid'
  [IO.File]::WriteAllText($letGo, '')
  if (-not (Wait-For { $script:holder.HasExited })) { Fail 'the test lets go of harness-device.exe again and ends' }
  if (-not ((Hold-Lines $holdAgainRecord) -contains 'let go on the signal')) {
    Fail "the test held harness-device.exe again until it was told: $((Hold-Lines $holdAgainRecord) -join ', ')"
  }
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the app started again ends' }
}

# An update whose copy fails after the hook moved harness-device.exe aside puts the old one back, so a person is never
# left without the app (#5444). The new exe refused, as a virus scanner can refuse it: the test's block makes a folder
# named harness-device.exe the moment the old one is moved aside, and removes it 8 s later. No process holds it, so the
# template's Restart Manager step has nothing to end, and the copy cannot open it for writing: its file error is
# answered Cancel, the only answer AllowSkipFiles off leaves a silent install, which fails. Its .onInstFailed puts 0.0.1
# back, trying again while the folder is there, and starts it again as after a held update, so the app runs on and tries
# again later. Run over 0.0.1, the version from before tells the old file from a new copy.
function Put-Back-Checks([string]$holderExe) {
  $script:phase = 'update-put-back'
  $script:mark = (Log-Text).Length
  Hold-Exe $holderExe $blockRecord 'block'
  $code = Run-Updated '/S /UPDATE'
  $block = Hold-Lines $blockRecord
  if ($block -notcontains 'blocked') {
    [IO.File]::WriteAllText($letGo, '')
    $seen = "$($block -join ', '), $(Holder-State)"
    Fail "the installer moves harness-device.exe aside, and the test blocks the name before the copy: $seen (exit $code)"
  }
  if (-not (Wait-For { $script:holder.HasExited })) { Fail 'the test removes the folder it made, and ends' }
  $block = Hold-Lines $blockRecord
  if ($block -notcontains 'let go') {
    Fail "the test removes the folder it made after 8 s, not: $(Holder-State), after $($block -join ', ') (exit $code)"
  }
  if (($block -join ', ') -cne 'watching, blocked, let go') {
    Fail "the test blocked harness-device.exe for 8 s, then let go: $($block -join ', ')"
  }
  if ($code -ne 2) { Fail "the silent installer, its copy failed, exits 2, not $code" }
  if ((Times-Logged $ASIDE_LINE) -ne 1) {
    Fail "the installer logs $ASIDE_LINE once, not $(Times-Logged $ASIDE_LINE) times"
  }
  if ((Times-Logged $PUT_BACK_LINE) -ne 1) {
    Fail "the installer logs $PUT_BACK_LINE once, not $(Times-Logged $PUT_BACK_LINE) times: $((Run-Log) -join ' | ')"
  }
  if ((Waits).Count -ne 0) { Fail "the installer, nothing holding harness-device.exe, does not wait, not: $(Waits) ms" }
  $found = Installed-Version
  if ($found -ne '0.0.1') {
    if (-not $found) { $found = 'no version (no file, or one that cannot be read)' }
    Fail "harness-device.exe is 0.0.1 again, put back, not $found"
  }
  if (Test-Path -LiteralPath $aside) { Fail 'no harness-device.exe.old is left once 0.0.1 is put back' }
  # No Harness Device ran before (Update-Checks ended the one /S started), so the installer starts the 0.0.1 it put back.
  if (-not (Wait-For { (Our-Apps).Count -gt 0 })) { Fail 'the installer starts the 0.0.1 it put back' }
  $line = Command-Line ((Our-Apps)[0].Id)
  if ($line -cnotmatch '\s--update-held=0\.0\.2,1$') {
    Fail "the installer starts the 0.0.1 it put back with the one argument --update-held=0.0.2,1, not: $line"
  }
  if (-not (Wait-For { Logged $APP_HELD_1 })) { Fail "0.0.1, put back and started again, logs $APP_HELD_1" }
  if ((Times-Logged $STARTED_LINE) -ne 1) {
    Fail "the installer that put 0.0.1 back logs $STARTED_LINE once: $(Start-Lines)"
  }
  Ok "a copy that fails after the move: the installer exits 2, puts 0.0.1 back, logs $PUT_BACK_LINE and starts it again"
  # The main flow launches 0.0.1 itself.
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the 0.0.1 started again after the put back ends' }
}

# Denies, or with `refuse` false allows again, adding files to the install folder, to everyone (S-1-1-0), this account
# too: FILE_ADD_FILE (WD) on the folder, which a move needs for the new name, so moving harness-device.exe aside fails
# with access denied (5), while harness-device.exe still runs. Nothing is denied on the exe itself: Windows will not
# start an image whose ACL denies DELETE, so such a deny would leave no app to start again (measured on GitHub's
# windows-latest). True when icacls succeeded.
function Refuse-Folder([bool]$refuse) {
  if ($refuse) {
    $script:refused = $true
    & $icacls $installDir /deny '*S-1-1-0:(WD)' | Out-Null
  } else {
    & $icacls $installDir /remove:d '*S-1-1-0' | Out-Null
  }
  $done = $LASTEXITCODE -eq 0
  if ($done -and -not $refuse) { $script:refused = $false }
  $done
}

# An update whose old harness-device.exe cannot be moved aside, as in a folder that refuses new files: a locked-down
# install folder, or Defender's Controlled Folder Access (#5444). No process holds the file, so the move fails at once
# with access denied (5), no hold to wait on. An update writes the new exe only into the path the move freed, never over
# the old one in place, where a copy that failed part way would leave it broken: so the hook ends the update as a held
# one, with one coded line, the old app started again, untouched, and no copy, no .onInstFailed. The deny lets the old
# file be written in place, so a copy over it would succeed here: the version read at the end sees one. Run over 0.0.1,
# with no Harness Device running (Put-Back-Checks stopped it).
function Refused-Checks {
  $script:phase = 'update-refused'
  $script:mark = (Log-Text).Length
  if (-not (Refuse-Folder $true)) { Fail 'the test denies adding files to the install folder (icacls)' }
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $code = Run-Updated '/S /UPDATE'
  $took = $timer.ElapsedMilliseconds
  if ($code -ne 2) { Fail "the quiet installer, its move aside refused, ends by itself and exits 2, not $code" }
  if ((Times-Logged $MOVE_DENIED_LINE) -ne 1) {
    $times = Times-Logged $MOVE_DENIED_LINE
    Fail "the installer logs $MOVE_DENIED_LINE once, not $times times: $((Run-Log) -join ' | ')"
  }
  if ((Waits).Count -ne 0) { Fail "the installer, nothing holding harness-device.exe, does not wait, not: $(Waits) ms" }
  if ((Times-Logged $ASIDE_LINE) -ne 0) { Fail "the installer cannot move the refused file aside, not $ASIDE_LINE" }
  if ((Times-Logged $PUT_BACK_LINE) -ne 0) { Fail "the installer moved nothing aside, so logs no $PUT_BACK_LINE" }
  if ((Times-Logged $FAILED_LINE) -ne 0) { Fail "the update ends at the failed move, before any copy, so logs no $FAILED_LINE" }
  if (-not (Wait-For { (Our-Apps).Count -gt 0 })) {
    Fail "the installer starts the 0.0.1 it could not replace: $(Start-Lines); $(Device-Processes)"
  }
  $line = Command-Line ((Our-Apps)[0].Id)
  if ($line -cnotmatch '\s--update-held=0\.0\.2,1$') {
    Fail "the installer starts the 0.0.1 it could not replace with the one argument --update-held=0.0.2,1, not: $line"
  }
  if (-not (Wait-For { Logged $APP_HELD_1 })) { Fail "0.0.1, started again, logs $APP_HELD_1" }
  if ((Times-Logged $STARTED_LINE) -ne 1) { Fail "the refused installer logs $STARTED_LINE once: $(Start-Lines)" }
  if (-not (Refuse-Folder $false)) { Fail 'the test allows adding files to the install folder again (icacls)' }
  $found = Installed-Version
  if ($found -ne '0.0.1') {
    if (-not $found) { $found = 'no version (no file, or one that cannot be read)' }
    Fail "harness-device.exe stays 0.0.1 when the installer cannot replace it, not $found"
  }
  if (Test-Path -LiteralPath $aside) { Fail 'the refused installer leaves no harness-device.exe.old' }
  Ok "a refused move aside: the quiet installer ends by itself in $took ms, exits 2, logs $MOVE_DENIED_LINE and starts 0.0.1 again"
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the 0.0.1 started again after the refused update ends' }
}

# A harness-device.exe.old the installer could not delete, as it was still in use, goes when the app next starts.
function Aside-Start-Checks {
  [IO.File]::Copy($exe, $aside)
  Launch 'update-aside-start'
  if (-not (Wait-For { -not (Test-Path -LiteralPath $aside) })) {
    Fail 'the app, as it starts, removes the harness-device.exe.old left beside it'
  }
  if ((Our-Apps).Count -ne 1) { Fail "the app, started with a .old beside it, runs: $((Our-Apps).Count) running" }
  $said = @(Run-Log | Where-Object { $_.StartsWith('update: harness-device.exe.old ') })
  if ($said.Count) { Fail "the app removes harness-device.exe.old and says nothing of it, not: $($said -join ', ')" }
  Ok 'a harness-device.exe.old left beside the app is removed as the app starts'
  Our-Apps | Stop-Process -Force
  if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the app ends after the .old check' }
}

if ($Update) {
  $code = 0
  try {
    Update-Checks
    Write-Host '0 FAILED'
  } catch {
    Report-Failure $_
    $code = 1
  } finally {
    Clean-Up
  }
  exit $code
}

# --- Screenshots (-Screens): the shortcuts, the tray icon on a dark then a light taskbar, its menu, About, Export logs

if ($Screens) {
  $Screens = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Screens)
  $personalize = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  $notifyKey = 'HKCU:\Control Panel\NotifyIconSettings'
  # Explorer names a file in a known folder by the folder's id: FOLDERID_LocalAppData's here.
  $notifyPaths = @($exe, '{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}\Harness Device\harness-device.exe')
  $TASKBAR = @('Shell_TrayWnd')
  # The hidden icons' flyout: Windows 10's, then Windows 11's.
  $OVERFLOW = @('NotifyIconOverflowWindow', 'TopLevelWindowForOverflowXamlIsland')
  $ABOUT = 'About Harness Device'
  $exportDir = Join-Path $work 'export'
  $exportTail = '\' + (Split-Path -Leaf $work) + '\export'
  $zipName = 'harness-logs-' + (Get-Date -Format 'yyyyMMdd-HHmm') + '.zip'
  $zip = Join-Path $exportDir $zipName
  # The shots' $script: names (deskIcon, trayMenu, aboutWindow) differ from the script's own ($shortcut, $MENU, $ABOUT):
  # PowerShell ignores case, and a $script: write replaces the script's variable of that name.
  $script:theme = $null
  # NotifyIconSettings' subkeys before the app first starts; null until then.
  $script:notifyBefore = $null
  $script:misses = New-Object System.Collections.Generic.List[string]

  $screensSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace E2E {
  public static class Screens {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Box { public int Left, Top, Right, Bottom; }
    delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Box box);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr w, string l, uint flags, uint timeout,
      out IntPtr result);

    // Pixels, not the points Windows scales an unaware process's coordinates to.
    public static void DpiAware() { SetProcessDPIAware(); }

    // The virtual screen: x, y, width, height.
    public static int[] Screen() {
      return new int[] { GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79) };
    }

    public static int[] Bounds(IntPtr window) {
      Box box;
      if (!GetWindowRect(window, out box)) return null;
      return new int[] { box.Left, box.Top, box.Right - box.Left, box.Bottom - box.Top };
    }

    // The top-level window at a point of the screen: what a person sees there.
    public static IntPtr TopAt(int x, int y) {
      Point point;
      point.X = x;
      point.Y = y;
      return GetAncestor(WindowFromPoint(point), 2);
    }

    public static string ClassOf(IntPtr window) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(window, name, name.Capacity);
      return name.ToString();
    }

    // The first visible top-level window of class `kind`, or zero.
    public static IntPtr Visible(string kind) {
      IntPtr found = IntPtr.Zero;
      EnumWindows(delegate (IntPtr window, IntPtr data) {
        if (!IsWindowVisible(window) || ClassOf(window) != kind) return true;
        found = window;
        return false;
      }, IntPtr.Zero);
      return found;
    }

    public static void MoveTo(int x, int y) { SetCursorPos(x, y); }

    public static void Click(int x, int y, bool right) {
      SetCursorPos(x, y);
      mouse_event(right ? 0x0008u : 0x0002u, 0, 0, 0, UIntPtr.Zero);
      mouse_event(right ? 0x0010u : 0x0004u, 0, 0, 0, UIntPtr.Zero);
    }

    public static void Close(IntPtr window) { PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero); }

    // WM_SETTINGCHANGE "ImmersiveColorSet", which the Settings app sends once it changed the theme: Explorer redraws
    // the taskbar on it.
    public static void ThemeChanged() {
      IntPtr result;
      SendMessageTimeout(new IntPtr(0xffff), 0x001A, IntPtr.Zero, "ImmersiveColorSet", 0x0002, 5000, out result);
    }
  }
}
'@

  function Miss([string]$what) {
    $script:misses.Add($what)
    Note "no screenshot: $what"
  }

  # The taskbar dark (0) or light (1), as the Settings app sets it. The value before is kept for Clean-Up.
  function Set-Taskbar([int]$light) {
    if (-not $script:theme) {
      $script:theme = @{
        key = (Test-Path -LiteralPath $personalize)
        value = (Get-ItemProperty -LiteralPath $personalize -Name 'SystemUsesLightTheme' -ErrorAction SilentlyContinue).SystemUsesLightTheme
      }
      if (-not $script:theme.key) { New-Item -Path $personalize -Force | Out-Null }
    }
    New-ItemProperty -LiteralPath $personalize -Name 'SystemUsesLightTheme' -PropertyType DWord -Value $light -Force | Out-Null
    [E2E.Screens]::ThemeChanged()
  }

  function Restore-Taskbar {
    $before = $script:theme
    if (-not $before) { return }
    if ($null -eq $before.value) {
      Remove-ItemProperty -LiteralPath $personalize -Name 'SystemUsesLightTheme' -ErrorAction SilentlyContinue
    } else {
      New-ItemProperty -LiteralPath $personalize -Name 'SystemUsesLightTheme' -PropertyType DWord -Value $before.value -Force | Out-Null
    }
    if (-not $before.key) { Remove-Item -LiteralPath $personalize -ErrorAction SilentlyContinue }
    [E2E.Screens]::ThemeChanged()
    $script:theme = $null
  }

  # Explorer's entries for this install's tray icon (NotifyIconSettings), which it makes as the icon first shows: by
  # path, or as a subkey new since the app started, since Explorer may save one with no ExecutablePath (Windows 11).
  function Notify-Entries {
    @(Get-ChildItem -LiteralPath $notifyKey -ErrorAction SilentlyContinue |
        Where-Object { $notifyPaths -contains $_.GetValue('ExecutablePath') -or (New-Notify $_) })
  }

  function New-Notify($entry) { $null -ne $script:notifyBefore -and $script:notifyBefore -notcontains $entry.PSChildName }

  # The Explorer window showing the export's folder, as the shell lists its windows, or null.
  function Export-Window {
    try {
      $windows = (New-Object -ComObject Shell.Application).Windows()
      for ($i = 0; $i -lt $windows.Count; $i++) {
        $window = $windows.Item($i)
        try { $path = $window.Document.Folder.Self.Path } catch { continue }
        if ($path -and $path.EndsWith($exportTail, [StringComparison]::OrdinalIgnoreCase)) { return $window }
      }
    } catch { }
    $null
  }

  function Selected-Names($window) {
    try {
      $items = $window.Document.SelectedItems()
      @(for ($i = 0; $i -lt $items.Count; $i++) { Split-Path -Leaf $items.Item($i).Path })
    } catch { @() }
  }

  function Screens-Clean {
    $window = Export-Window
    if ($window) { $window.Quit() }
    Restore-Taskbar
    foreach ($entry in Notify-Entries) {
      if (New-Notify $entry) { Remove-Item -LiteralPath $entry.PSPath -Recurse -ErrorAction SilentlyContinue }
    }
  }

  # --- UI Automation: what the shell shows, found by name as a person finds it

  # The top-level windows of these classes.
  function Ui-Windows([string[]]$classes) {
    $all = [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,
      [Windows.Automation.Condition]::TrueCondition)
    @($all | Where-Object { $classes -contains $_.Current.ClassName })
  }

  function Ui-All($root, $type) {
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, $type)
    @($root.FindAll([Windows.Automation.TreeScope]::Descendants, $condition))
  }

  # x, y, width, height on the screen, or null when it is not shown.
  function Ui-Box($element) {
    try {
      if ($element.Current.IsOffscreen) { return $null }
      $r = $element.Current.BoundingRectangle
    } catch { return $null }
    if ($null -eq $r -or $r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1) { return $null }
    @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
  }

  function Middle([int[]]$box) { @(($box[0] + [int]($box[2] / 2)), ($box[1] + [int]($box[3] / 2))) }

  function Click-Box([int[]]$box, [bool]$right) {
    $x, $y = Middle $box
    [E2E.Screens]::Click($x, $y, $right)
  }

  # The Desktop shortcut's icon on the desktop, or null.
  function Desktop-Icon {
    try {
      foreach ($desk in Ui-Windows @('Progman', 'WorkerW')) {
        foreach ($item in Ui-All $desk ([Windows.Automation.ControlType]::ListItem)) {
          if ($item.Current.Name -ceq 'Harness Device') { return $item }
        }
      }
    } catch { }
    $null
  }

  # Whether the desktop itself is what shows at `box`'s middle: no window covers it.
  function Desktop-At([int[]]$box) {
    $x, $y = Middle $box
    @('Progman', 'WorkerW') -contains [E2E.Screens]::ClassOf([E2E.Screens]::TopAt($x, $y))
  }

  # The app's tray icon (its tooltip is Harness Device) shown in windows of these classes, or null.
  function Harness-Icon([string[]]$classes) {
    try {
      foreach ($bar in Ui-Windows $classes) {
        foreach ($button in Ui-All $bar ([Windows.Automation.ControlType]::Button)) {
          if ($button.Current.Name -eq 'Harness Device' -and (Ui-Box $button)) { return $button }
        }
      }
    } catch { }
    $null
  }

  # The tray icon on the screen: in the taskbar, where its entry's IsPromoted puts it within `seconds`, or else in the
  # hidden icons' flyout, opened for it by its button. Null when it is in neither.
  function Show-Icon([int]$seconds) {
    $script:icon = $null
    if (Wait-For { $script:icon = Harness-Icon ($TASKBAR + $OVERFLOW); $null -ne $script:icon } $seconds) { return $script:icon }
    $opener = $null
    try {
      foreach ($bar in Ui-Windows $TASKBAR) {
        foreach ($button in Ui-All $bar ([Windows.Automation.ControlType]::Button)) {
          $name = $button.Current.Name
          if ($name -like '*hidden icons*' -or $name -eq 'Notification Chevron') { $opener = Ui-Box $button }
        }
      }
    } catch { }
    if (-not $opener) { return $null }
    Note 'the tray icon is not in the taskbar: the hidden icons are opened for it'
    Click-Box $opener $false
    if (Wait-For { $script:icon = Harness-Icon $OVERFLOW; $null -ne $script:icon } 10) { return $script:icon }
    $null
  }

  # --- The screen

  # The screen in `box` (x, y, width, height), grown by `margin` and kept on the screen.
  function Grab([int[]]$box, [int]$margin = 0) {
    $screen = [E2E.Screens]::Screen()
    $left = [Math]::Max($box[0] - $margin, $screen[0])
    $top = [Math]::Max($box[1] - $margin, $screen[1])
    $right = [Math]::Min($box[0] + $box[2] + $margin, $screen[0] + $screen[2])
    $bottom = [Math]::Min($box[1] + $box[3] + $margin, $screen[1] + $screen[3])
    $bitmap = [Drawing.Bitmap]::new($right - $left, $bottom - $top)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($left, $top, 0, 0, $bitmap.Size) } finally { $graphics.Dispose() }
    $bitmap
  }

  # `bitmap` as NAME.png in the screens folder, each pixel drawn `zoom` times over.
  function Save-Png($bitmap, [string]$name, [int]$zoom = 1) {
    $saved = $bitmap
    if ($zoom -gt 1) {
      $saved = [Drawing.Bitmap]::new($bitmap.Width * $zoom, $bitmap.Height * $zoom)
      $graphics = [Drawing.Graphics]::FromImage($saved)
      $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
      $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::Half
      $graphics.DrawImage($bitmap, 0, 0, $saved.Width, $saved.Height)
      $graphics.Dispose()
    }
    $saved.Save((Join-Path $Screens "$name.png"), [Drawing.Imaging.ImageFormat]::Png)
    if ($zoom -gt 1) { $saved.Dispose() }
    $bitmap.Dispose()
    Ok "$name.png"
  }

  function Shot([string]$name, [int[]]$box, [int]$margin = 0, [int]$zoom = 1) { Save-Png (Grab $box $margin) $name $zoom }
  function Whole-Screen([string]$name) { Shot $name ([E2E.Screens]::Screen()) }

  function Union([int[]]$a, [int[]]$b) {
    if (-not $b) { return $a }
    $left = [Math]::Min($a[0], $b[0])
    $top = [Math]::Min($a[1], $b[1])
    @($left, $top, ([Math]::Max($a[0] + $a[2], $b[0] + $b[2]) - $left), ([Math]::Max($a[1] + $a[3], $b[1] + $b[3]) - $top))
  }

  function Brightness($color) { 0.299 * $color.R + 0.587 * $color.G + 0.114 * $color.B }

  # Whether `box` shows the Pixel H in white on a dark taskbar ($white), or in black on a light one. The taskbar's
  # colour is the box's corner; the glyph, any pixel far from it the other way.
  function Glyph-Reads([int[]]$box, [bool]$white) {
    if (-not $box) { return $false }
    $bitmap = Grab $box
    try {
      if ($white -ne ((Brightness ($bitmap.GetPixel(0, 0))) -lt 128)) { return $false }
      for ($y = 0; $y -lt $bitmap.Height; $y++) {
        for ($x = 0; $x -lt $bitmap.Width; $x++) {
          $at = Brightness ($bitmap.GetPixel($x, $y))
          if (($white -and $at -gt 200) -or (-not $white -and $at -lt 60)) { return $true }
        }
      }
      $false
    } finally { $bitmap.Dispose() }
  }

  # Waits until nothing covers `window`'s middle; a miss when something still does.
  function In-Sight([IntPtr]$window, [string]$what) {
    $x, $y = Middle ([E2E.Screens]::Bounds($window))
    if (Wait-For { [E2E.Screens]::TopAt($x, $y) -eq $window } 5) { return }
    Miss "${what}: its window is covered (in front: $(In-Front))"
  }

  # --- The shots

  function Shortcut-Shots {
    (New-Object -ComObject Shell.Application).MinimizeAll()
    $script:deskIcon = $null
    $shown = Wait-For {
      $script:deskIcon = Desktop-Icon
      $box = Ui-Box $script:deskIcon
      $box -and (Desktop-At $box)
    }
    Whole-Screen '1-desktop'
    if ($shown) { Shot '1-desktop-shortcut' (Ui-Box $script:deskIcon) 12 2 } else { Miss 'the Desktop shortcut Harness Device, uncovered' }
    # The Start Menu's search is not reliable on a runner: its entry is the shortcut it lists, whose icon the shell
    # draws for it.
    $icons = [ordered]@{ '1-start-menu-shortcut-icon' = $shortcut; '1-desktop-shortcut-icon' = $desktopShortcut }
    foreach ($name in $icons.Keys) {
      $icon = [Drawing.Icon]::ExtractAssociatedIcon($icons[$name])
      try { Save-Png ($icon.ToBitmap()) $name 8 } finally { $icon.Dispose() }
    }
  }

  # The tray icon once the taskbar is dark ($white glyph) or light: the screen, and the icon zoomed.
  function Tray-Shot([string]$name, [bool]$white) {
    $screen = [E2E.Screens]::Screen()
    # Off the taskbar: a pointer over the icon would light its box.
    [E2E.Screens]::MoveTo($screen[0] + [int]($screen[2] / 2), $screen[1] + [int]($screen[3] / 2))
    $script:box = $null
    $read = Wait-For {
      $icon = Show-Icon 0
      $script:box = if ($icon) { Ui-Box $icon }
      Glyph-Reads $script:box $white
    }
    if (-not $script:box) { Miss "${name}: the tray icon"; return }
    if (-not $read) {
      Miss "${name}: the icon in $(if ($white) { 'white on a dark' } else { 'black on a light' }) taskbar within $WAIT s; saved as it shows"
    }
    Whole-Screen $name
    Shot "$name-zoom" $script:box 6 4
  }

  # Opens the tray menu as a person does, a right click on its icon: the menu's window, or zero.
  function Open-Menu {
    $icon = Show-Icon 0
    $box = if ($icon) { Ui-Box $icon }
    if (-not $box) { return [IntPtr]::Zero }
    Click-Box $box $true
    $script:trayMenu = [IntPtr]::Zero
    Wait-For { $script:trayMenu = [E2E.Screens]::Visible('#32768'); $script:trayMenu -ne [IntPtr]::Zero } 10 | Out-Null
    $script:trayMenu
  }

  function Menu-Items([IntPtr]$menu) {
    try {
      Ui-All ([Windows.Automation.AutomationElement]::FromHandle($menu)) ([Windows.Automation.ControlType]::MenuItem)
    } catch { @() }
  }

  function Menu-Names([IntPtr]$menu) {
    try { (@(Menu-Items $menu | ForEach-Object { $_.Current.Name }) -join ' | ') } catch { '' }
  }

  # Clicks the menu's item `name`; false when it shows none.
  function Choose([IntPtr]$menu, [string]$name) {
    $found = Wait-For {
      $script:choice = $null
      foreach ($item in Menu-Items $menu) {
        try { if ($item.Current.Name -ceq $name) { $script:choice = Ui-Box $item } } catch { }
      }
      $null -ne $script:choice
    } 10
    if (-not $found) {
      [E2E.Native]::Press(0x1B)
      return $false
    }
    Click-Box $script:choice $false
    $true
  }

  function About-Shot {
    $script:aboutWindow = [IntPtr]::Zero
    if (-not (Wait-For { $script:aboutWindow = [E2E.Native]::Find($script:app.Id, $ABOUT); $script:aboutWindow -ne [IntPtr]::Zero })) {
      Miss "About: the window $ABOUT"
      return
    }
    In-Sight $script:aboutWindow 'About'
    Whole-Screen '5-about'
    Shot '5-about-window' ([E2E.Screens]::Bounds($script:aboutWindow)) 8
    [E2E.Screens]::Close($script:aboutWindow)
    if (-not (Wait-For { [E2E.Native]::Find($script:app.Id, $ABOUT) -eq [IntPtr]::Zero })) { Miss 'About: its window closes' }
  }

  function Export-Shot {
    if (-not (Wait-For { Called 'logs export --json' })) { Miss 'Export logs: the app runs harness logs export --json'; return }
    if (-not (Wait-For { Logged 'logs: exported' })) { Miss 'Export logs: the log has logs: exported'; return }
    $script:explorer = $null
    if (-not (Wait-For { $script:explorer = Export-Window; $null -ne $script:explorer })) {
      Miss "Export logs: Explorer opens the zip's folder"
      return
    }
    if (Wait-For { (Selected-Names $script:explorer) -contains $zipName } 10) { Ok "Explorer shows $zipName selected" }
    # A hosted runner's Explorer opens the folder with nothing selected, where Windows 11 selects the zip.
    elseif ($githubHosted) { Note "a GitHub-hosted runner's Explorer selects nothing: the $zipName selection is not checked" }
    else { Miss "Export logs: Explorer selects $zipName; selected: $((Selected-Names $script:explorer) -join ', ')" }
    $window = [IntPtr][long]$script:explorer.HWND
    In-Sight $window 'Explorer'
    Whole-Screen '6-export'
    Shot '6-export-explorer' ([E2E.Screens]::Bounds($window)) 8
  }

  function Menu-Shots {
    $menu = Open-Menu
    if ($menu -eq [IntPtr]::Zero) { Miss 'the tray menu, About and Export logs: the menu opens'; return }
    $script:names = ''
    Wait-For { $script:names = Menu-Names $menu; $script:names } 10 | Out-Null
    Note "the tray menu shows: $script:names"
    Whole-Screen '4-menu'
    Shot '4-menu-crop' (Union ([E2E.Screens]::Bounds($menu)) (Ui-Box $script:icon)) 8
    if (Choose $menu 'About') { About-Shot } else { Miss 'About: the menu item' }
    $menu = Open-Menu
    if ($menu -eq [IntPtr]::Zero) { Miss 'Export logs: the menu opens again'; return }
    if (Choose $menu 'Export logs') { Export-Shot } else { Miss 'Export logs: the menu item' }
  }

  # What the last menu logged says of the login item.
  function Row-Is([string]$to) {
    $last = @(Run-Log | Where-Object { $_ -clike 'menu:*' })[-1]
    $last -clike "* | Start at login$(if ($to -eq 'on') { " $CHECK" }) | *"
  }

  # The row, clicked: off, on again and off, each against the registry, and what the row shows when the menu opens next.
  function Login-Clicks {
    $value = Run-Value
    $shot = 7
    foreach ($to in @('off', 'on', 'off')) {
      $menu = Open-Menu
      if ($menu -eq [IntPtr]::Zero) { Miss "Start at login: the menu opens for $to"; return }
      $before = Times-Logged "login item: turned $to"
      if (-not (Choose $menu 'Start at login')) { Miss 'Start at login: the menu item'; return }
      if (-not (Wait-For { (Times-Logged "login item: turned $to") -eq $before + 1 })) { Fail "a click logs login item: turned $to" }
      $first = if ($to -eq 'off') { '3,' } else { '2,' }
      if (-not (Wait-For { Row-Is $to })) { Fail "turned $to, the menu's row says $to" }
      if (-not "$(Startup-Switch)".StartsWith($first)) { Fail "turned $to, Startup Apps' switch starts $first not $(Startup-Switch)" }
      if ((Run-Value) -cne $value) { Fail "turned $to, the Run value is as it was: $(Run-Value)" }
      $menu = Open-Menu
      if ($menu -eq [IntPtr]::Zero) { Miss "Start at login: the menu opens, $to"; return }
      Shot "$shot-login-$to" (Union ([E2E.Screens]::Bounds($menu)) (Ui-Box $script:icon)) 8
      [E2E.Native]::Press(0x1B)
      if (-not (Wait-For { [E2E.Screens]::Visible('#32768') -eq [IntPtr]::Zero } 10)) { Miss "Start at login: the menu closes, $to" }
      $shot++
    }
    # Changed elsewhere, as Startup Apps does: the row that opens next says so.
    Set-ItemProperty -LiteralPath $approvedKey -Name $RUN_VALUE -Value ([byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))
    $menu = Open-Menu
    if ($menu -eq [IntPtr]::Zero) { Miss 'Start at login: the menu opens after Startup Apps'; return }
    if (-not (Wait-For { Row-Is 'on' })) { Fail 'the row follows Startup Apps when the menu opens' }
    Shot "$shot-login-elsewhere" (Union ([E2E.Screens]::Bounds($menu)) (Ui-Box $script:icon)) 8
    [E2E.Native]::Press(0x1B)
    Turn-Off-Startup
    Ok "Start at login, clicked: off, on and off in Startup Apps' switch, the Run value kept, and the row follows"
  }

  function Screens-Checks {
    Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
    if (-not ('E2E.Screens' -as [type])) { Add-Type -TypeDefinition $screensSource }
    [E2E.Screens]::DpiAware()
    New-Item -ItemType Directory -Force -Path $Screens | Out-Null
    $script:notifyBefore = @(Get-ChildItem -LiteralPath $notifyKey -ErrorAction SilentlyContinue | ForEach-Object { $_.PSChildName })
    # Dark before the app starts, which draws its first icon for the taskbar it finds.
    Set-Taskbar 0

    # --- 1: the shortcuts the installer made
    Install-Silently
    $running = Our-Apps
    if ($running.Count) {
      $running | Stop-Process -Force
      if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the app started by the installer ends' }
    }
    Shortcut-Shots

    # --- 2 to 6: the app with the fake CLI, whose logs export names a real zip
    Fake-Script 'hardware_watch_--json' @('{"attached":false}', '@record')
    Fake-Script 'auth_status_--json' @('{"loggedIn":false}')
    Fake-Script '--version' @('0.6.99')
    New-Item -ItemType Directory -Force -Path $exportDir | Out-Null
    $bundled = Join-Path $work 'harness-device.log'
    [IO.File]::WriteAllText($bundled, "e2e`n")
    Compress-Archive -LiteralPath $bundled -DestinationPath $zip
    $answer = @{ path = $zip; included = @('device'); bytes = (Get-Item -LiteralPath $zip).Length } | ConvertTo-Json -Compress
    Fake-Script 'logs_export_--json' @($answer)
    Use-Fake $true
    Launch 'screens'
    if (-not (Wait-For { Logged $MENU })) { Fail "with the fake CLI, the log has $MENU" }
    # Windows 11 puts a new tray icon among the hidden ones; IsPromoted shows it in the taskbar, as Settings does.
    if (Wait-For { (Notify-Entries).Count -gt 0 } 10) {
      foreach ($entry in Notify-Entries) {
        New-ItemProperty -LiteralPath $entry.PSPath -Name 'IsPromoted' -PropertyType DWord -Value 1 -Force | Out-Null
      }
    } else {
      Note 'Explorer has no NotifyIconSettings entry for the app: its icon is looked for among the hidden ones'
    }
    if (Show-Icon 10) {
      Tray-Shot '2-tray-dark' $true
      Set-Taskbar 1
      Tray-Shot '3-tray-light' $false
      Menu-Shots
      Login-Clicks
    } else {
      Whole-Screen '2-tray-missing'
      Miss 'the tray icon, its menu, About and Export logs: the icon is in neither the taskbar nor the hidden icons'
    }
    Stop-App

    if ($script:misses.Count -and -not $frontLimited) { Fail "every screenshot is taken: $($script:misses -join '; ')" }
    if ($script:misses.Count) {
      Note "GitHub's hosted Windows Arm runner refuses foreground changes: $($script:misses.Count) shot(s) above not taken"
    }
  }

  $code = 0
  try {
    Screens-Checks
    Write-Host '0 FAILED'
  } catch {
    Report-Failure $_
    $code = 1
  } finally {
    Clean-Up
  }
  exit $code
}

$code = 0
try {
  if (-not $csc) { Fail 'the .NET Framework compiler (csc.exe) is on this Windows' }
  $window = Build-Tool 'window' 'winexe' $windowSource @('System.Windows.Forms.dll')
  $watcher = Build-Tool 'console-watch' 'winexe' $watcherSource @('System.Management.dll')
  $frontWatch = Build-Tool 'front-watch' 'winexe' $frontWatchSource @()
  $standIn = Build-Tool 'powershell-stand-in' 'exe' $standInSource @('System.Management.dll')
  Note "this script runs in a job: $([E2E.Native]::InJob($PID))"

  # --- 6, from here: every console window shown on this desktop

  Use-Conhost
  $started.Add((Start-Process -FilePath $watcher -ArgumentList "`"$consoles`"" -PassThru))
  if (-not (Wait-For { (Lines-Of $consoles) -contains 'ready' })) { Fail "the console watcher hooks the desktop: $(Lines-Of $consoles)" }
  # It must see a console window when one opens and trace it to the process that opened it, or the check means nothing.
  $seenBefore = @(Lines-Of $consoles).Count
  $shown = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cmd.exe') -ArgumentList '/k' -PassThru
  $started.Add($shown)
  $opener = "cmd.exe:$($shown.Id)"
  $traced = { @(Lines-Of $consoles | Select-Object -Skip $seenBefore | Where-Object { ($_ -split ' ') -contains $opener }) }
  if (-not (Wait-For { (& $traced).Count -gt 0 })) {
    Fail "the console watcher traces a console to its process, $opener; it saw: $(@(Lines-Of $consoles | Select-Object -Skip $seenBefore) -join ' / ')"
  }
  Stop-Process -Id $shown.Id -Force
  Ok "the console watcher traces a console window to the process that opened it: $(@(& $traced)[0])"

  # --- 1: the silent install, per user, over the key 0.1.14 and older left under the old publisher, and the key a newer
  # version's uninstall left under the new one before 0.1.14 was installed again elsewhere: the last install's wins.

  $stale = Join-Path $work 'stale'
  New-Item -Path $productKey -Value $stale -Force | Out-Null
  New-Item -Path $oldProductKey -Value $installDir -Force | Out-Null
  Install-Silently
  # What the install must add and the uninstall must remove.
  $installedItems = @($installDir, $shortcut, $desktopShortcut, $uninstallKey)
  $missing = @(@($exe) + $installedItems | Where-Object { -not (Test-Path -LiteralPath $_) })
  if ($missing.Count) { Fail "/S installs harness-device.exe, the Start Menu and desktop shortcuts and the uninstall entry: missing $($missing -join ', ')" }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($lnk in @($shortcut, $desktopShortcut)) {
    $target = $shell.CreateShortcut($lnk).TargetPath
    if ($target -ne $exe) { Fail "$lnk points at $exe, not $target" }
  }
  Ok '/S installs Harness Device per user: %LOCALAPPDATA%\Harness Device\harness-device.exe, Harness Device.lnk in the Start Menu and on the Desktop, both pointing at it, and the Harness Device uninstall entry'
  $publisher = (Get-ItemProperty -LiteralPath $uninstallKey).Publisher
  if ($publisher -ne 'Autonomous Inc.') { Fail "the uninstall entry's publisher is Autonomous Inc., not $publisher" }
  $company = (Get-Item -LiteralPath $exe).VersionInfo.CompanyName
  if ($company -ne 'Autonomous Inc.') { Fail "harness-device.exe's company is Autonomous Inc., not $company" }
  Ok 'Settings > Apps and harness-device.exe name Autonomous Inc. as the publisher'
  $folder = (Get-ItemProperty -LiteralPath $productKey -ErrorAction SilentlyContinue).'(default)'
  if ($folder -ne $installDir) { Fail "$productKey holds $installDir, not $folder" }
  if (Test-Path -LiteralPath $oldProductKey) { Fail "the install removes $oldProductKey" }
  if (Test-Path -LiteralPath $stale) { Fail "the install leaves no folder at $stale, the folder $productKey held" }
  Ok "the install moves the folder from $oldProductKey to $productKey, over the one there, and leaves no other folder"
  foreach ($name in $desktopApp.Keys) {
    if ((Test-Path -LiteralPath $desktopApp[$name]) -ne $desktopBefore[$name]) { Fail "the desktop app's $name is as before the install" }
  }
  Ok "the desktop app's folder, Harness.lnk and Harness uninstall entry are as before"
  $running = Our-Apps
  if ($running.Count) {
    Note 'the silent install started the app; it is ended before the checks'
    $running | Stop-Process -Force
    if (-not (Wait-For { (Our-Apps).Count -eq 0 })) { Fail 'the app started by the installer ends' }
  }

  # --- 2, and a login item turned off in Startup Apps: no CLI

  Save-State $true $true $false
  Turn-Off-Startup
  Use-Fake $false
  Launch 'no-cli'
  if (-not (Wait-For { Logged $MENU_REMOVED })) { Fail "with cliSeen and no CLI, the log has $MENU_REMOVED" }
  Ok "with cliSeen and no CLI, the log has $MENU_REMOVED"
  if (-not (Wait-For { Logged 'login item: registered' })) { Fail 'the first run answers its login item' }
  if ($null -ne (Run-Value)) { Fail 'a login item turned off in Startup Apps is not written: the Run value stays absent' }
  Ok 'a login item turned off in Startup Apps (StartupApproved 03) is not written: no Run value'
  Stop-App
  Remove-ItemProperty -LiteralPath $approvedKey -Name $RUN_VALUE

  # --- 3, 4, 5: the fake CLI, the login item, one instance, the app in front

  Save-State $true $true $false
  Fake-Script 'hardware_watch_--json' @('{"attached":false}', '@record')
  Fake-Script 'auth_status_--json' @('{"loggedIn":false}')
  Fake-Script '--version' @('0.6.99')
  Use-Fake $true
  Launch 'fake-cli'
  if (-not (Wait-For { Logged $MENU })) { Fail "with the fake CLI, the log has $MENU" }
  Ok "with the fake CLI, the log has $MENU"

  if (-not (Wait-For { Logged 'login item: registered' })) { Fail 'the first run registers the login item' }
  $quoted = "`"$exe`""
  $value = Run-Value
  if ($value -ine $quoted) { Fail "the Run value $RUN_VALUE is the quoted exe, $quoted, not $value" }
  Ok "the Run value $RUN_VALUE is the quoted exe"
  $second = Start-Process -FilePath $exe -WorkingDirectory $work -PassThru
  $null = $second.Handle
  if (-not $second.WaitForExit($WAIT * 1000)) { Fail 'a second launch exits by itself' }
  if ($second.ExitCode -ne 0) { Fail "a second launch exits 0, not $($second.ExitCode)" }
  if ((Times-Logged 'instance: already running') -ne 1) { Fail 'a second launch logs instance: already running, once' }
  if ($script:app.HasExited) { Fail 'the first launch keeps running' }
  $copies = @(Our-Apps | Where-Object { -not $_.HasExited }).Count
  if ($copies -ne 1) { Fail "one harness-device.exe runs, not $copies" }
  if ((Run-Value) -cne $value) { Fail 'a second launch leaves the Run value as it is' }
  Ok 'a second launch exits with instance: already running; one harness-device.exe runs; the Run value is unchanged'

  # From here, each foreground change Windows reports, seen apart from the app.
  $started.Add((Start-Process -FilePath $frontWatch -ArgumentList "`"$frontEvents`"" -PassThru))
  if (-not (Wait-For { (Lines-Of $frontEvents) -contains 'ready' })) { Fail "the foreground witness hooks the desktop: $(Lines-Of $frontEvents)" }
  $fronts = @{}
  # Raises `name`'s window until GetForegroundWindow names it, and writes the step. False when the runner refuses it
  # (Front-Refused).
  function Raise-Front([string]$name) {
    $handle = $fronts[$name].MainWindowHandle
    $before = In-Front
    $script:calls = 0
    $raised = Wait-For { $script:calls++; [E2E.Native]::Raise($handle, $true) }
    Step "raise $name.exe: in front $before before, $(In-Front) after; Raise $raised by $([E2E.Native]::Way), $script:calls call(s)"
    if (-not $raised) { Front-Refused "$name.exe" }
    $raised
  }
  # Brings `name`'s window to the front from `other`'s until Windows reports the change (EVENT_SYSTEM_FOREGROUND, the
  # event the app follows, as the witness saw it), then waits until the watch has been told its exe once more.
  # GetForegroundWindow naming the window proves no change: the watch has gone untold for a minute while it named it.
  # A change Windows did not report is made again, twice at most. False when the runner refuses the front.
  function Bring([string]$name, [string]$other) {
    $handle = "$($fronts[$name].MainWindowHandle)"
    for ($try = 1; ; $try++) {
      # A change: from `other`, which first takes the front when this window has it.
      if ((([E2E.Native]::Front()) -split ' ')[0] -eq $handle -and -not (Raise-Front $other)) { return $false }
      $count = (Told "$name.exe") + 1
      $since = @(Front-Events).Count
      if (-not (Raise-Front $name)) { return $false }
      $reported = Wait-For { Reported $since ($fronts[$name].Id) } 5
      Step "Windows reported $name.exe in front: $reported"
      if ($reported) { break }
      if ($try -eq 3) { Fail "Windows reports $name.exe's window coming to the front (EVENT_SYSTEM_FOREGROUND), in $try tries" }
      Note "$name.exe's window came to the front with no change reported by Windows: it is brought there again"
    }
    $told = Wait-For { (Told "$name.exe") -ge $count }
    Step "the watch was told $name.exe $(Told "$name.exe") time(s)"
    if (-not $told) {
      Fail "Windows reported $name.exe in front: it reaches the watch's stdin as {`"front`":`"$name.exe`"}, $count time(s)"
    }
    return $true
  }
  # Both open, then each comes to the front in turn, then the first again, while the second is in front.
  foreach ($name in @('e2e-front', 'code')) {
    if (Told "$name.exe") { Fail "no $name.exe is told before it opens" }
    $copy = Join-Path $apps "$name.exe"
    Copy-Item -LiteralPath $window -Destination $copy
    $process = Start-Process -FilePath $copy -ArgumentList $name -PassThru
    $started.Add($process)
    if (-not (Wait-For { $process.Refresh(); $process.MainWindowHandle -ne [IntPtr]::Zero })) { Fail "the test window $name.exe opens" }
    $fronts[$name] = $process
    Step "opened $name.exe: window $($process.MainWindowHandle), pid $($process.Id)"
  }
  if ((Bring 'e2e-front' 'code') -and (Bring 'code' 'e2e-front') -and (Bring 'e2e-front' 'code')) {
    Ok 'two apps brought to the front in turn, each change reported by Windows, reach the watch: {"front":"e2e-front.exe"}, {"front":"code.exe"}, then e2e-front.exe again'
  }
  Stop-App
  foreach ($process in $fronts.Values) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }

  # --- A page from the app: the sign-in window starts harness login, whose URL the shell opens (ShellExecuteW on a
  # thread of its own, in a single-threaded COM apartment)

  $token = [guid]::NewGuid().ToString('N')
  $tokens.Add($token)
  Save-State $true $false $true
  Fake-Script 'hardware_watch_--json' @('{"attached":false}', '@record')
  Fake-Script 'auth_status_--json' @('{"loggedIn":false}')
  Fake-Script '--version' @('0.6.99')
  # .invalid never resolves: whatever opens the page reaches no one.
  Fake-Script 'login_--json' @("{`"type`":`"authorize_url`",`"url`":`"https://example.invalid/harness-e2e?state=$token`"}", '@stdin')
  Launch 'sign-in'
  $script:harness = [IntPtr]::Zero
  if (-not (Wait-For { $script:harness = [E2E.Native]::Find($script:app.Id, 'Harness Device'); $script:harness -ne [IntPtr]::Zero })) {
    Fail 'a first run not asked to sign in shows the Sign in window'
  }
  if (Wait-For { [E2E.Native]::Raise($script:harness, $false) }) {
    # Return takes the window's primary answer, Sign in, once the page has drawn it.
    $signed = Wait-For {
      if (-not [E2E.Native]::Raise($script:harness, $false)) { return $false }
      [E2E.Native]::Press(0x0D)
      Wait-For { Called 'login --json' } 3
    }
    if (-not $signed) { Fail "the Sign in window's Return starts harness login --json" }
    Open-Page $token
  } else {
    Front-Refused 'the Sign in window'
  }
  Stop-App

  # --- The daemon: what `harness start` leaves outside its job outlives the run and the app

  Save-State $true $true $true
  Fake-Script 'hardware_watch_--json' @('@exit 3')
  Fake-Script 'auth_status_--json' @('{"loggedIn":false}')
  Fake-Script '--version' @('0.6.99')
  # `@spawn` stays in the run's job; `@breakaway` leaves it, as harness-launch.exe starts the daemon.
  Fake-Script 'start_--if-down' @('@spawn inside.pid', '@breakaway daemon.pid', '@wait start-may-end', '@exit 0')
  Launch 'daemon'
  $pidFile = { param($name) (Read-Shared (Join-Path $fake $name)).Trim() }
  if (-not (Wait-For { (& $pidFile 'daemon.pid') -and (& $pidFile 'inside.pid') } $START_WAIT)) {
    Fail 'after two downs of the watch, the app runs harness start --if-down in its slot'
  }
  $daemonText = & $pidFile 'daemon.pid'
  if ($daemonText -notmatch '^\d+$') { Fail "the run's job lets the daemon leave it (CREATE_BREAKAWAY_FROM_JOB): $daemonText" }
  $daemon = [int]$daemonText
  $inside = [int](& $pidFile 'inside.pid')
  # A job that does not let a process leave refuses CREATE_BREAKAWAY_FROM_JOB with access denied: a pid is the leave.
  # Whether it is in a job at all says nothing here, as the runner's own job holds every process of the step; that the
  # daemon is out of the app's job, whose handle only the app has, is what it outlives below.
  Ok "the run's job lets the daemon leave it: CREATE_BREAKAWAY_FROM_JOB starts it"
  Note "in a job: the daemon $([E2E.Native]::InJob($daemon)), what stays in the run $([E2E.Native]::InJob($inside)), this script $([E2E.Native]::InJob($PID))"
  if ((Gone $inside) -or (Gone $daemon)) { Fail 'while harness start runs, what it started runs' }
  New-Item -ItemType File -Path (Join-Path $fake 'start-may-end') | Out-Null
  if (-not (Wait-For { @(Fake-Lines 'ends.log' | Where-Object { $_ -ceq 'start --if-down' }).Count -gt 0 })) {
    Fail 'harness start --if-down ends'
  }
  if (-not (Wait-For { Gone $inside })) { Fail "what harness start left in its job ends when the run is reaped" }
  if (Gone $daemon) { Fail 'the daemon outlives the harness start that started it' }
  Ok 'once harness start ends, what it left in its job ends and the daemon runs on'
  Stop-App
  if (Gone $daemon) { Fail "the daemon outlives the app's process" }
  Ok "the daemon outlives the app's process"
  Stop-Process -Id $daemon -Force

  # --- The install line, seen by a stand-in for Windows PowerShell (a GitHub-hosted runner only)

  if ($githubHosted) {
    if (Get-ItemProperty -LiteralPath $ifeoKey -Name 'Debugger' -ErrorAction SilentlyContinue) {
      Fail 'powershell.exe has no Image File Execution Options debugger before the run'
    }
    $script:ifeo = if (Test-Path -LiteralPath $ifeoKey) { 'value' } else { 'key' }
    if ($script:ifeo -eq 'key') { New-Item -Path $ifeoKey | Out-Null }
    New-ItemProperty -LiteralPath $ifeoKey -Name 'Debugger' -PropertyType String -Value "`"$standIn`"" -Force | Out-Null
    # No CLI seen yet: the first launch installs, at once.
    Save-State $false $true $true
    Use-Fake $false
    Launch 'install'
    # The stand-in names its record by its parent's pid: any other powershell.exe started meanwhile has its own.
    $record = Join-Path $tools "powershell.$($script:app.Id).record"
    $seen = Wait-For { Test-Path -LiteralPath $record }
    # Ended while the entry still holds: a late install run would otherwise run the real install.ps1 from the CDN.
    if (-not $seen) {
      Stop-Process -Id $script:app.Id -Force -ErrorAction SilentlyContinue
      Wait-For { $script:app.HasExited } | Out-Null
    }
    Remove-ItemProperty -LiteralPath $ifeoKey -Name 'Debugger'
    if ($script:ifeo -eq 'key') { Remove-Item -LiteralPath $ifeoKey }
    $script:ifeo = $null
    if (-not $seen) { Fail 'a first launch with no CLI runs the install line' }
    $lines = @(Lines-Of $record)
    $console = ($lines | Where-Object { $_.StartsWith('console: ') } | Select-Object -First 1).Substring(9)
    $ran = @($lines | Where-Object { $_.StartsWith('arg: ') } | ForEach-Object { $_.Substring(5) })
    if ($ran.Count -eq 0 -or $ran[0] -ine $powershell) { Fail "the install line runs $powershell, not $(if ($ran.Count) { $ran[0] })" }
    $rest = @($ran | Select-Object -Skip 1)
    if (($rest -join "`n") -cne ($INSTALL_ARGS -join "`n")) {
      Fail "Windows PowerShell gets the fixed arguments; it got: $($rest -join ' | ')"
    }
    Ok 'the install line runs Windows PowerShell by its full path with -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command and the desktop app''s line, as one argument'
    if ($console -eq 'visible') { Fail 'Windows PowerShell runs with no console window' }
    Ok "Windows PowerShell runs with no console window (its console: $console)"
    if (-not (Wait-For { Logged 'install: -Desktop exit 1' })) { Fail 'the log has install: -Desktop exit 1' }
    if (-not (Logged 'install: Downloading Harness 0.6.99 (e2e)...')) { Fail "the log keeps install.ps1's step line" }
    Ok "the log keeps install.ps1's step line and the run's exit"
    Stop-App
  } else {
    Note 'not a GitHub-hosted runner: the install line is not checked here (its stand-in is a machine-wide setting)'
  }

  # --- 6: no console window of the app's

  $theirs = @(Lines-Of $consoles | Where-Object { $_ -match '(^| )harness-device\.exe:' })
  if ($theirs.Count) { Fail "no console window of the app or of what it ran was shown: $($theirs[0])" }
  Ok "no console window of the app or of what it ran was shown from the first launch to here ($(@(Lines-Of $consoles).Count - 1) seen, all of other programs)"

  # --- 7: the silent uninstall

  if ($null -eq (Run-Value)) { Fail 'the Run value is there before the uninstall' }
  # A harness-device.exe.old an update left, which no start of the app has removed yet, goes too, and with it the folder.
  [IO.File]::Copy($exe, $aside)
  Start-Process -FilePath (Join-Path $installDir 'uninstall.exe') -ArgumentList '/S' | Out-Null
  $left = { @(@($aside) + $installedItems | Where-Object { Test-Path -LiteralPath $_ }) + @(if ($null -ne (Run-Value)) { "the Run value $RUN_VALUE" }) }
  if (-not (Wait-For { (& $left).Count -eq 0 })) { Fail "uninstall.exe /S removes everything it installed: left $((& $left) -join ', ')" }
  $script:installed = $false
  Ok 'uninstall.exe /S removes the folder, a harness-device.exe.old in it, the Start Menu and desktop shortcuts, the uninstall entry and the Run value'
  Write-Host '0 FAILED'
} catch {
  Report-Failure $_
  $code = 1
} finally {
  Clean-Up
}
exit $code
