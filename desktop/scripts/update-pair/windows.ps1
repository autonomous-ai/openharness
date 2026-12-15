# The update pair on Windows (README.md): an install from before Tim (Programs\Harness, its Start Menu shortcut, a
# shortcut on the Desktop and one pinned to the taskbar) updates to the bridge and is Programs\Tim in place.
#
#   pwsh desktop/scripts/update-pair/windows.ps1 -Step build -Old <N-1 checkout> -Tag <vX.Y.Z_desktop> -Out <out>
#   pwsh desktop/scripts/update-pair/windows.ps1 -Step run -Old <N-1 checkout> -Out <out>
#
# build: N-1 from the release tag's checkout (its launcher from pty, its app, its package-windows.ps1), as that
# release's version; N from this checkout, the next patch: its launcher from pty (the Windows-only pty/src/desktop the
# move runs in), its app, its package-windows.ps1, then the bridge's Harness-windows zip (Tim.exe and Tim.ico named
# Harness by desktop/scripts/harness_shaped_zip.py, the tool upload-desktop-windows.sh --bridge runs), checked by
# check-windows-zip.py. Unsigned, as a release
# is while WINDOWS_SIGNING is off. Both ask only 127.0.0.1:8899's manifest (DESKTOP_UPDATE_METADATA_URL), which offers N
# on the old key.
# run: installs N-1 with its own launcher's --install from the extracted zip, adds the person's shortcuts and one that
# is not Harness's, has N-1's own updater install N (drive_old_updater.dart), and checks what the person has then.
# Prints `ok:` lines and stops at the first `FAILED:`. It changes the user's programs, shortcuts and registry, so it runs
# on a GitHub-hosted runner only.
param(
  [Parameter(Mandatory = $true)][ValidateSet('build', 'run')][string]$Step,
  [Parameter(Mandatory = $true)][string]$Old,
  [string]$Tag = '',
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$ProgressPreference = 'SilentlyContinue'

if ($env:GITHUB_ACTIONS -ne 'true') {
  Write-Error 'windows.ps1: runs on GitHub Actions only (it changes the user''s programs, shortcuts and registry)'
  exit 2
}
$here = $PSScriptRoot
$desktop = Split-Path -Parent (Split-Path -Parent $here)
$repo = Split-Path -Parent $desktop
$Old = (Resolve-Path -LiteralPath $Old).Path
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path -LiteralPath $Out).Path
$logs = Join-Path $Out 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null

$Port = 8899
$BaseUrl = "http://127.0.0.1:$Port"
$MetadataUrl = "$BaseUrl/metadata.json"
# Every wait polls for what it waits for and gives up at its own bound; none sleeps for a fixed time.
$AppWait = 90
$MoveWait = 240
$arch, $target = switch ($env:PROCESSOR_ARCHITECTURE) {
  'AMD64' { 'x64', 'x86_64-pc-windows-msvc' }
  'ARM64' { 'arm64', 'aarch64-pc-windows-msvc' }
  default { throw "windows.ps1: $env:PROCESSOR_ARCHITECTURE is not a Windows this builds for" }
}

function Ok([string]$Line) { Write-Output "ok: $Line" }
function Fail([string]$Line) {
  [Console]::Error.WriteLine("FAILED: $Line")
  Write-Output "::error title=update-pair::$Line"
  exit 1
}
# True once $Condition returns true, polled twice a second; false at the deadline.
function Wait-Until([int]$Seconds, [scriptblock]$Condition) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while (-not (& $Condition)) {
    if ((Get-Date) -ge $deadline) { return $false }
    Start-Sleep -Milliseconds 500
  }
  return $true
}
function Pair {
  $said = & python -I (Join-Path $here 'pair.py') @args 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "pair.py $($args[0]): $said" }
  return $said
}
# Runs a native command with its output in $Log; on failure, its last lines and $Why.
function Invoke-Logged([string]$Log, [string]$Why, [scriptblock]$Command) {
  & $Command *> $Log
  if ($LASTEXITCODE -ne 0) {
    Get-Content -LiteralPath $Log -Tail 60 | ForEach-Object { [Console]::Error.WriteLine($_) }
    Fail "$Why ($(Split-Path -Leaf $Log))"
  }
}
# The build number release builds stamp for X.Y.Z (upload-desktop.sh's formula, which Windows ignores but keeps).
function Build-Number([string]$Version) {
  $major, $minor, $patch = $Version.Split('.') | ForEach-Object { [int]$_ }
  return $major * 10000 + $minor * 100 + $patch
}

# Build-Install <checkout> <version> <log name>: that checkout's launcher, app and package-windows.ps1 zip.
function Build-Install([string]$Checkout, [string]$Version, [string]$Name) {
  Push-Location -LiteralPath (Join-Path $Checkout 'pty')
  try {
    Invoke-Logged (Join-Path $logs "launcher-$Name.log") "the launcher of $Version did not build" {
      cargo build --locked --release --target $target --bin harness-desktop-launcher
    }
  } finally { Pop-Location }
  Push-Location -LiteralPath (Join-Path $Checkout 'desktop')
  try {
    Invoke-Logged (Join-Path $logs "pub-$Name.log") "flutter pub get failed for $Version" { flutter pub get }
    $number = Build-Number $Version
    Invoke-Logged (Join-Path $logs "build-$Name.log") "the app of $Version did not build" {
      flutter build windows --release --build-name $Version --build-number $number "--dart-define=DESKTOP_UPDATE_METADATA_URL=$MetadataUrl"
    }
    $launcher = Join-Path $Checkout "pty\target\$target\release\harness-desktop-launcher.exe"
    Invoke-Logged (Join-Path $logs "package-$Name.log") "package-windows.ps1 failed for $Version" {
      pwsh -NoProfile -File scripts\package-windows.ps1 -Version $Version -Arch $arch -Launcher $launcher
    }
  } finally { Pop-Location }
  $zip = Join-Path $Checkout "desktop\build\windows-zip\harness-desktop-$Version-windows-$arch.zip"
  if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) { Fail "package-windows.ps1 wrote no $zip" }
  return $zip
}

function Build-Pair {
  if (-not $Tag) { Fail '-Step build needs -Tag <vX.Y.Z_desktop>' }
  $versions = Pair versions $Tag
  $oldVersion = ($versions | Where-Object { $_ -like 'old=*' }).Substring(4)
  $newVersion = ($versions | Where-Object { $_ -like 'new=*' }).Substring(4)

  $n1 = Build-Install $Old $oldVersion 'n1'
  New-Item -ItemType Directory -Force -Path (Join-Path $Out 'n1') | Out-Null
  Copy-Item -LiteralPath $n1 -Destination (Join-Path $Out "n1\Harness-windows-$arch.zip")
  Ok "N-1 is $Tag's Harness-windows-$arch zip, $oldVersion"

  $tim = Build-Install $repo $newVersion 'n'
  $bridge = Join-Path $Out "Harness-windows-$arch.zip"
  # The release's own rename (upload-desktop-windows.sh --bridge runs the same tool).
  $renamed = & python -I (Join-Path $desktop 'scripts\harness_shaped_zip.py') $tim $bridge 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "the bridge's zip could not be made: $renamed" }
  Write-Output $renamed
  $checked = & python -I (Join-Path $desktop 'scripts\check-windows-zip.py') $bridge $newVersion Harness 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "the bridge's zip is not an install an old updater takes: $checked" }
  Pair manifest windows $arch $newVersion $bridge (Join-Path $Out 'serve') $BaseUrl | Write-Output
  Set-Content -LiteralPath (Join-Path $Out 'versions') -Value "old=$oldVersion", "new=$newVersion" -Encoding utf8
  Ok "N is this branch's Harness-windows-$arch zip, $newVersion, as the bridge publishes it on the old key"
}

$programs = Join-Path $env:LOCALAPPDATA 'Programs'
$legacy = Join-Path $programs 'Harness'
$timRoot = Join-Path $programs 'Tim'
$startMenu = [Environment]::GetFolderPath('Programs')
$desktopFolder = [Environment]::GetFolderPath('Desktop')
$pinned = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Harness'
$schemeKey = 'HKCU:\Software\Classes\harness\shell\open\command'
# HarnessFileStore's settings: Harness's folder is ~\.harness off Linux (lib/core/harness_home.dart).
$state = Join-Path $env:USERPROFILE '.harness\desktop-app-v2\state.json'
$shell = New-Object -ComObject WScript.Shell

function App-Pid([string]$Exe) {
  $found = @(Get-CimInstance Win32_Process -Filter "Name='harness-desktop.exe'" |
      Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $Exe })
  if ($found.Count) { return [int]$found[0].ProcessId }
  return $null
}
function Gone([int]$Id) { return -not (Get-Process -Id $Id -ErrorAction SilentlyContinue) }
function New-Link([string]$Path, [string]$Target, [string]$Icon, [string]$Dir) {
  $link = $shell.CreateShortcut($Path)
  $link.TargetPath = $Target
  if ($Icon) { $link.IconLocation = "$Icon,0" }
  if ($Dir) { $link.WorkingDirectory = $Dir }
  $link.Save()
}
function Link-Says([string]$Path) {
  $link = $shell.CreateShortcut($Path)
  return [ordered]@{ target = $link.TargetPath; icon = $link.IconLocation; dir = $link.WorkingDirectory }
}
function Expect-Link([string]$Path, [string]$Target, [string]$Icon, [string]$Dir, [string]$What) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Fail "$What ($Path) is gone" }
  $says = Link-Says $Path
  if ($says.target -ine $Target -or ($Icon -and $says.icon -ine "$Icon,0") -or ($Dir -and $says.dir -ine $Dir)) {
    Fail "$What starts $($says.target) (icon $($says.icon), in $($says.dir)), not $Target"
  }
  Ok "$What starts $Target"
}
function Moved([string]$NewVersion) {
  $current = Join-Path $timRoot 'current'
  if (-not (Test-Path -LiteralPath (Join-Path $timRoot 'Tim.exe')) -or -not (Test-Path -LiteralPath $current)) { return $false }
  if ("$(Get-Content -LiteralPath $current -Raw)".Trim() -ne $NewVersion) { return $false }
  if (-not (App-Pid (Join-Path $timRoot "app\$NewVersion\harness-desktop.exe"))) { return $false }
  return -not (Test-Path -LiteralPath $legacy)
}
# A registry value, or $null where the key has none (strict mode refuses a missing property).
function Value-Of([string]$Key, [string]$Name) {
  if (-not (Test-Path -LiteralPath $Key)) { return $null }
  $property = (Get-ItemProperty -LiteralPath $Key).PSObject.Properties[$Name]
  if ($property) { return $property.Value }
  return $null
}
function Keep-Logs {
  foreach ($root in $legacy, $timRoot) {
    $log = Join-Path $root 'launch.log'
    if (Test-Path -LiteralPath $log) {
      Copy-Item -LiteralPath $log -Destination (Join-Path $logs "launch-$(Split-Path -Leaf $root).log")
    }
  }
  $appLogs = Join-Path $env:USERPROFILE '.harness\logs'
  if (Test-Path -LiteralPath $appLogs) {
    Get-ChildItem -LiteralPath $appLogs -Filter 'app-*.log' | Copy-Item -Destination $logs
  }
}

function Run-Pair {
  $versions = Get-Content -LiteralPath (Join-Path $Out 'versions')
  $oldVersion = ($versions | Where-Object { $_ -like 'old=*' }).Substring(4)
  $newVersion = ($versions | Where-Object { $_ -like 'new=*' }).Substring(4)
  foreach ($path in $legacy, $timRoot, $uninstallKey) {
    if (Test-Path -LiteralPath $path) { Fail "$path is already here: this runner is not fresh" }
  }
  $server = $null
  try {
    # --- N-1 as a person has it: its settings, its own launcher's install, and their own shortcuts
    $token = "update-pair-$(Get-Random)$(Get-Random)"
    Pair seed-state $state $token | Out-Null
    try { Invoke-WebRequest -Uri $MetadataUrl -TimeoutSec 2 | Out-Null; Fail "127.0.0.1:$Port already answers" } catch { }
    $server = Start-Process -FilePath python -PassThru -NoNewWindow `
      -ArgumentList "-I -m http.server $Port --bind 127.0.0.1 --directory `"$(Join-Path $Out 'serve')`"" `
      -RedirectStandardOutput (Join-Path $logs 'server.out.log') -RedirectStandardError (Join-Path $logs 'server.log')
    $answers = Wait-Until 30 { try { Invoke-WebRequest -Uri $MetadataUrl -TimeoutSec 2 | Out-Null; $true } catch { $false } }
    if (-not $answers) { Fail "the manifest server did not answer on $MetadataUrl within 30 s" }
    Ok "the manifest at $MetadataUrl offers $newVersion on the old key"

    $extracted = Join-Path $env:USERPROFILE "Downloads\Harness-$oldVersion"
    Expand-Archive -LiteralPath (Join-Path $Out "n1\Harness-windows-$arch.zip") -DestinationPath $extracted
    $install = Start-Process -FilePath (Join-Path $extracted 'Harness.exe') -ArgumentList '--install' -PassThru
    $null = $install.Handle
    if (-not $install.WaitForExit(120000)) { Fail 'Harness.exe --install did not finish within 120 s' }
    if ($install.ExitCode -ne 0) { Fail "Harness.exe --install exited $($install.ExitCode)" }
    $oldExe = Join-Path $legacy "app\$oldVersion\harness-desktop.exe"
    if (-not (Wait-Until $AppWait { App-Pid $oldExe })) { Fail "N-1 did not start from $oldExe within $AppWait s" }
    $appPid = App-Pid $oldExe
    if (-not (Test-Path -LiteralPath (Join-Path $startMenu 'Harness.lnk'))) { Fail "N-1's install made no Start Menu Harness.lnk" }
    Ok "N-1 ($oldVersion) is installed in $legacy and runs (pid $appPid)"

    New-Item -ItemType Directory -Force -Path $pinned | Out-Null
    $oldLauncher = Join-Path $legacy 'Harness.exe'
    $oldIcon = Join-Path $legacy 'Harness.ico'
    $desktopLink = Join-Path $desktopFolder 'Harness.lnk'
    $pinnedLink = Join-Path $pinned 'Harness.lnk'
    $otherLink = Join-Path $desktopFolder 'Notepad.lnk'
    New-Link $desktopLink $oldLauncher $oldIcon $legacy
    New-Link $pinnedLink $oldLauncher $oldIcon $legacy
    New-Link $otherLink (Join-Path $env:WINDIR 'System32\notepad.exe') '' ''
    $otherBefore = (Get-FileHash -LiteralPath $otherLink -Algorithm SHA256).Hash
    Ok 'the Desktop and the taskbar hold a Harness.lnk, and the Desktop a Notepad.lnk'

    # --- the update, by N-1's own updater; N then moves itself
    Copy-Item -LiteralPath (Join-Path $here 'drive_old_updater.dart') -Destination (Join-Path $Old 'desktop\test\update_pair_drive_test.dart')
    Pair state-keys $state (Join-Path $Out 'settings-before') | Out-Null
    # The environment N-1 was started with, for the launcher its swap starts (drive_old_updater.dart says why). Kept
    # out of the logs.
    $environment = Join-Path $Out 'environment'
    $entries = foreach ($variable in [Environment]::GetEnvironmentVariables().GetEnumerator()) {
      "$($variable.Key)=$($variable.Value)"
    }
    [IO.File]::WriteAllText($environment, ($entries -join "`0") + "`0")
    $env:UPDATE_PAIR_ENVIRONMENT = $environment
    $env:UPDATE_PAIR_METADATA = $MetadataUrl
    $env:UPDATE_PAIR_RUNNING = $oldVersion
    $env:UPDATE_PAIR_EXPECTED = $newVersion
    $env:UPDATE_PAIR_ARCH = $arch
    $env:UPDATE_PAIR_PID = "$appPid"
    $env:UPDATE_PAIR_INSTALL = $legacy
    $env:UPDATE_PAIR_RUNNING_EXE = $oldExe
    # Its output goes to files, not through a pipe: the launcher the swap starts outlives the test, and a pipe it
    # inherited would hold this step until it ends (docs/windows-rules.md, "Starting processes").
    $driveLog = Join-Path $logs 'drive.log'
    $drive = Start-Process -FilePath (Get-Command flutter).Source -ArgumentList 'test --no-pub test\update_pair_drive_test.dart' `
      -WorkingDirectory (Join-Path $Old 'desktop') -NoNewWindow -PassThru `
      -RedirectStandardOutput $driveLog -RedirectStandardError (Join-Path $logs 'drive.err.log')
    $null = $drive.Handle
    if (-not $drive.WaitForExit(600000)) { Fail 'the driver did not finish within 10 minutes' }
    if ($drive.ExitCode -ne 0) {
      Get-Content -LiteralPath $driveLog, (Join-Path $logs 'drive.err.log') -Tail 40 | ForEach-Object { [Console]::Error.WriteLine($_) }
      Fail "N-1's updater did not install $newVersion (drive.log)"
    }
    Get-Content -LiteralPath $driveLog | Where-Object { $_ -like '*update-pair:*' }
    Ok "N-1's own updater checked, downloaded, verified and staged $newVersion, and handed it to its launcher"
    # What the app does next is exit(0); the launcher it started waits for that.
    Stop-Process -Id $appPid -Force
    if (-not (Wait-Until 30 { Gone $appPid })) { Fail "N-1 (pid $appPid) did not end" }
    Ok 'N-1 quit, as it does after Update'

    if (-not (Wait-Until $MoveWait { Moved $newVersion })) {
      Get-ChildItem -LiteralPath $programs -Directory | ForEach-Object { [Console]::Error.WriteLine("  $($_.Name)") }
      Fail "within $MoveWait s of N-1 quitting, $newVersion did not run from $timRoot with no $legacy left"
    }
    Ok "Tim $newVersion runs from $timRoot and $legacy is gone"

    # --- what the person has now
    foreach ($name in 'Tim.exe', 'Tim.ico') {
      if (-not (Test-Path -LiteralPath (Join-Path $timRoot $name) -PathType Leaf)) { Fail "$timRoot has no $name" }
    }
    $timLauncher = Join-Path $timRoot 'Tim.exe'
    $timIcon = Join-Path $timRoot 'Tim.ico'
    if (Test-Path -LiteralPath (Join-Path $startMenu 'Harness.lnk')) { Fail "the Start Menu's Harness.lnk is still there" }
    Expect-Link (Join-Path $startMenu 'Tim.lnk') $timLauncher '' '' "the Start Menu's Tim.lnk"
    Expect-Link $desktopLink $timLauncher $timIcon $timRoot "the Desktop's Harness.lnk"
    Expect-Link $pinnedLink $timLauncher $timIcon $timRoot "the taskbar's pinned Harness.lnk"
    if ((Get-FileHash -LiteralPath $otherLink -Algorithm SHA256).Hash -ne $otherBefore) { Fail 'Notepad.lnk was changed' }
    Ok 'Notepad.lnk is as it was'

    $wanted = [ordered]@{
      DisplayName = 'Tim'; DisplayVersion = $newVersion; InstallLocation = $timRoot; DisplayIcon = "$timIcon,0"
      UninstallString = "`"$timLauncher`" --uninstall"
    }
    foreach ($name in $wanted.Keys) {
      $value = Value-Of $uninstallKey $name
      if ("$value" -ine $wanted[$name]) { Fail "the uninstall entry's $name is '$value', not '$($wanted[$name])'" }
    }
    $others = @(Get-ChildItem -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
        Where-Object { $_.PSChildName -ne 'Harness' -and "$(Value-Of $_.PSPath 'InstallLocation')" -ieq $legacy })
    if ($others.Count) { Fail "another uninstall entry still names $legacy" }
    Ok "the uninstall entry is Tim's, $newVersion, in $timRoot"
    $command = Value-Of $schemeKey '(default)'
    if ("$command" -ine "`"$timLauncher`" `"%1`"") { Fail "harness:// opens '$command'" }
    Ok "harness:// opens $timLauncher"

    $appLogs = Join-Path $env:USERPROFILE '.harness\logs'
    if (-not (Select-String -Path (Join-Path $appLogs 'app-*.log') -SimpleMatch 'install move: handing over to its launcher' -Quiet)) {
      Fail "N never logged 'install move: handing over to its launcher'"
    }
    if (-not (Select-String -Path (Join-Path $timRoot 'launch.log') -SimpleMatch "moved from $legacy" -Quiet)) {
      Fail "the launcher never logged 'moved from $legacy' in $timRoot\launch.log"
    }
    Ok "N handed the move to its launcher, which logged it"

    $timPid = App-Pid (Join-Path $timRoot "app\$newVersion\harness-desktop.exe")
    Stop-Process -Id $timPid -Force
    if (-not (Wait-Until 30 { Gone $timPid })) { Fail "Tim (pid $timPid) did not end" }
    $said = & python -I (Join-Path $here 'pair.py') check-state $state $token (Join-Path $Out 'settings-before') 2>&1
    if ($LASTEXITCODE -ne 0) { Fail "$said" }
    Ok "the settings carried over: $("$said".Replace('pair: ', ''))"
    Write-Output "update-pair: Windows $oldVersion -> $newVersion passed"
  } finally {
    Get-CimInstance Win32_Process -Filter "Name='harness-desktop.exe'" | ForEach-Object {
      Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
    if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
    Keep-Logs
  }
}

switch ($Step) {
  'build' { Build-Pair }
  'run' { Run-Pair }
}
