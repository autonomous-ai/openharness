import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { spawn, spawnSync } from "child_process";
import { join } from "path";
import { afterAll, describe, expect, it } from "vitest";
import { FINISHED, PhasedRunner, STARTED, windowsStallEvidence } from "../../test/phasedRun";

const app = join(process.cwd(), "src", "app");
const bash = normalizeBash(readFileSync(join(app, "flash-circle.sh", "flash-circle.sh"), "utf8"));
const ps1Bytes = readFileSync(join(app, "flash-circle.ps1", "flash-circle.ps1"));
const ps1 = ps1Bytes.toString("utf8");

/** A value as the bash flasher sets it: `NAME="v"` or `NAME="${NAME:-v}"`, alone or after `;`. */
function inBash(name: string): string {
  const match = new RegExp(`(?:^|;\\s*)${name}="(?:\\$\\{[A-Z_]+:-)?([^"}]*)\\}?"`, "m").exec(bash);
  if (!match) throw new Error(`flash-circle.sh does not set ${name}`);
  return match[1];
}

/** A value as the PowerShell flasher sets it: `$NAME = 'v'` or `$NAME = EnvOr 'ENV' 'v'`. */
function inPs1(name: string): string {
  const match = new RegExp(`\\$${name} = (?:\\[int\\]\\()?(?:EnvOr '[A-Z_]+' )?'([^']*)'`, "m").exec(ps1);
  if (!match) throw new Error(`flash-circle.ps1 does not set ${name}`);
  return match[1];
}

// Git on Windows can check out the bash source as CRLF; command parity is independent of checkout EOLs.
function normalizeBash(source: string): string { return source.replace(/\r\n/g, "\n"); }

function assertResetParity(bashSource: string, ps1Source: string) {
  for (const [inBashForm, inPs1Form] of [
    ["--before default_reset --after hard_reset --connect-attempts 1 --no-stub chip_id",
      "'--before', 'default_reset', '--after', 'hard_reset', '--connect-attempts', '1', '--no-stub', 'chip_id'"],
    ['--before default_reset --after no_reset \\\n      erase_region "$OTADATA_OFFSET" "$OTADATA_SIZE"',
      "'--before', 'default_reset', '--after', 'no_reset', 'erase_region', $OTADATA_OFFSET, $OTADATA_SIZE"],
    ['--before default_reset --after no_reset \\\n        erase_region "$NVS_OFFSET" "$NVS_SIZE"',
      "'--before', 'default_reset', '--after', 'no_reset', 'erase_region', $NVS_OFFSET, $NVS_SIZE"],
    ['-b 460800 --before default_reset --after hard_reset \\\n      write_flash --flash_mode "$FLASH_MODE" --flash_size "$FLASH_SIZE" --flash_freq "$FLASH_FREQ"',
      "'-b', '460800', '--before', 'default_reset', '--after', 'hard_reset', 'write_flash', '--flash_mode', $FLASH_MODE, '--flash_size', $FLASH_SIZE, '--flash_freq', $FLASH_FREQ"],
  ]) {
    expect(normalizeBash(bashSource), inBashForm).toContain(inBashForm);
    expect(ps1Source, inPs1Form).toContain(inPs1Form);
  }
}

// Cleanup contracts supplement the Windows behavioral cases below on non-Windows hosts.
it("keeps the child owned through cleanup and process exit bounded after pipe EOF", () => {
  expect(ps1).toContain("if ($open -eq 0 -and $p.HasExited) { break }");
  expect(ps1).toMatch(/finally \{\s*Stop-Child\s*\$p.Dispose\(\)\s*\$captured.Dispose\(\)/);
  expect(ps1).not.toContain("$p.WaitForExit()");
});

// Load only the real function definitions and initialization, never the entry point: these fixtures cannot
// enumerate USB or run an installed Harness. Each child is Windows PowerShell itself, with a private cache.
const entryPoint = ps1.lastIndexOf("\ntry {\n  Invoke-FlashCircle $args");
if (entryPoint < 0) throw new Error("Cannot safely exclude the flasher entry point from fixtures");
const definitions = ps1.slice(0, entryPoint);
const windowsIt = process.platform === "win32" ? it : it.skip;

// Waited on by phase (test/phasedRun.ts, #5444), each bound from green windows-pty runs on x64 and arm64 (2026-12-15,
// 15 jobs): a whole fixture takes 0.6 to 1.2 s at the median and 5.9 s at the slowest, which waits 5 s on purpose.
// Started: PowerShell up and the script parsed, a fraction of the median. Finished: the old 15 s bound on the whole run.
const BOUNDS = { startMs: 5_000, finishMs: 15_000, exitMs: 5_000 };
// So a stall fails with its own line, not the test's timeout: its bounds (20 s at most), its evidence (10 s), ending its
// tree (10 s) and the cleanup's two taskkills (5 s each) all fit.
const FIXTURE_TEST_MS = 60_000;
const fixtures = new PhasedRunner({
  bounds: BOUNDS,
  onStall: async (pid) => { console.log(await windowsStallEvidence(pid)) },
});
// The times each phase took, in the job log, for the bounds to be sized again from.
afterAll(() => { if (process.platform === "win32") console.log(fixtures.summary()) });

async function runFixture(body: string, extraEnvironment: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "harness-flasher-"));
  const system32 = join(process.env.SystemRoot || "C:\\Windows", "System32");
  const powershell = join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
  // An inherited developer PATH must never resolve an installed Harness in a regression fixture.
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "path"));
  try {
    const fixture = join(directory, "fixture.ps1");
    // Its first line says PowerShell started it, its last that the body ran to the end (test/phasedRun.ts).
    writeFileSync(fixture, `[Console]::Out.Write('${STARTED}' + [char]10)\n${definitions}\n${body}\n[Console]::Out.Write('${FINISHED}' + [char]10)\n`, "utf8");
    return await fixtures.run(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fixture], {
        ...environment, Path: `${system32};${join(system32, "WindowsPowerShell", "v1.0")}`,
        NODE_ENV: process.env.NODE_ENV ?? "test",
        USERPROFILE: directory, APPDATA: directory, LOCALAPPDATA: directory,
        ADAPTER_DATA_DIR: join(directory, "data"), HARNESS_AUTH_DIR: join(directory, "auth"),
        HARNESS_FLASHER_CACHE: directory, HARNESS_FLASH_RECOVERY_NODE: "", HARNESS_FLASH_RECOVERY_ARGS: "",
        HARNESS_FLASH_RUN_ID: "", ...extraEnvironment,
    });
  } finally {
    // Regression failures must not leave fixtures running after Vitest kills the wrapper.
    for (const file of ["child-pid", "descendant-pid"]) {
      try {
        const pid = readFileSync(join(directory, file), "utf8").trim();
        if (/^[1-9][0-9]*$/.test(pid)) {
          spawnSync(join(system32, "taskkill.exe"), ["/PID", pid, "/T", "/F"], { timeout: 5_000, windowsHide: true });
        }
      } catch { /* The child may not have reached initialization. */ }
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

async function expectFixture(body: string, extraEnvironment: Record<string, string> = {}) {
  const result = await runFixture(body, extraEnvironment);
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return result;
}

// Run on every Windows job, not only at the next stall: evidence that fails then would say nothing of the cause.
windowsIt("says, for a stall, Defender's state, its recent events and the stuck child's tree, bounded, with no command line", async () => {
  const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const token = "harness-evidence-token-5444";
  const child = spawn(powershell, ["-NoProfile", "-Command", `Start-Sleep -Seconds 60 # ${token}`], { windowsHide: true, stdio: "ignore" });
  try {
    const evidence = await windowsStallEvidence(child.pid!);
    for (const title of ["---- Get-MpComputerStatus", "---- Defender Operational events, last 10 minutes",
      `---- the stuck child ${child.pid} and its descendants`, "---- PowerShell processes, by tasklist", "---- Defender's engine process"]) {
      expect(evidence, evidence).toContain(title);
    }
    expect(evidence, evidence).toMatch(new RegExp(`\\b${child.pid}\\b[^\\n]*powershell\\.exe`, "i"));
    expect(evidence).not.toContain(token);
    expect(evidence.length).toBeLessThan(5 * 6_200 + 200);
  } finally { child.kill() }
}, FIXTURE_TEST_MS);

describe("Windows PowerShell 5.1 flasher behavior without a board", () => {
  windowsIt.each(["", "../escape", "A".repeat(32), "a".repeat(31), "a".repeat(32) + "\n"])("keeps the legacy lease for absent or invalid run identity %j", async (runId) => {
    await expectFixture(`
function harness { }
function Invoke-Harness([string]$Verb) { return 0 }
Stop-HarnessForFlash
$marker = Join-Path $CACHE_DIR 'flashing'
if (-not (Test-Path -LiteralPath $marker)) { throw 'legacy marker missing' }
[long]$stamp = Get-Content -LiteralPath $marker
if ([Math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $stamp) -gt 5) { throw 'legacy timestamp incompatible' }
Start-HarnessAfterFlash
if (Test-Path -LiteralPath $marker) { throw 'legacy cooperative cleanup failed' }
`, { HARNESS_FLASH_RUN_ID: runId });
  }, FIXTURE_TEST_MS);

  windowsIt("owns a unique timestamp lease, keeps foreign same-second markers, and does not pass the run identity to Harness", async () => {
    await expectFixture(`
function harness { }
function Invoke-Harness([string]$Verb) {
  if ($env:HARNESS_FLASH_RUN_ID) { throw 'run identity leaked into daemon command' }
  return 0
}
$shared = Join-Path $CACHE_DIR 'flashing'
$foreign = Join-Path $CACHE_DIR ('flashing.' + ('b' * 32))
$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
Set-Content -LiteralPath $shared -Value $stamp -Encoding ascii
Set-Content -LiteralPath $foreign -Value $stamp -Encoding ascii
Stop-HarnessForFlash
$owned = Join-Path $CACHE_DIR ('flashing.' + ('a' * 32))
if (-not (Test-Path -LiteralPath $owned)) { throw 'per-run marker missing' }
[long]$started = Get-Content -LiteralPath $owned
if ([Math]::Abs($started - $stamp) -gt 5) { throw 'per-run timestamp incompatible' }
Start-HarnessAfterFlash
if (Test-Path -LiteralPath $owned) { throw 'cooperative cleanup left the owned lease' }
if ((Get-Content -LiteralPath $shared) -ne [string]$stamp -or (Get-Content -LiteralPath $foreign) -ne [string]$stamp) { throw 'foreign lease changed' }
`, { HARNESS_FLASH_RUN_ID: "a".repeat(32) });
  }, FIXTURE_TEST_MS);

  // Exercise the real entry function, replacing only hardware/downloads and using a private fake CLI.
  const recoveryFixture = `
$script:Steps = New-Object 'Collections.Generic.List[string]'
function Stop-HarnessForFlash { $script:HarnessStopped = $true; $script:Steps.Add('stop') }
function Install-Esptool { }
function Select-Port { $script:PORT = 'COM3' }
function Resolve-Release { $script:FW_VER = 'fixture' }
function Get-Firmware { }
function Confirm-Flash { }
function Invoke-Flash { $script:Steps.Add('write') }
# Keep the real version reader/parser. Only its serial transport is a fixture, and a read exception
# after one chunk bounds the loop through the same nonfatal catch as a disconnected real port.
$script:RealConfirmRunning = \${function:Confirm-Running}
$script:BootLog = "App version: fixture"
$script:FakePort = [PSCustomObject]@{ ReadTimeout = 0 }
$script:FakePort | Add-Member -MemberType ScriptMethod -Name Open -Value { }
$script:FakePort | Add-Member -MemberType ScriptMethod -Name ReadExisting -Value { return $script:BootLog }
$script:FakePort | Add-Member -MemberType ScriptMethod -Name Dispose -Value { }
function New-Object([string]$TypeName, [object[]]$ArgumentList) {
  if ($TypeName -eq 'System.IO.Ports.SerialPort') { return $script:FakePort }
  Microsoft.PowerShell.Utility\\New-Object @PSBoundParameters
}
function Start-Sleep { throw 'fixture boot read completed' }
function Confirm-Running { $script:Steps.Add('verify'); return (& $script:RealConfirmRunning) }
function Invoke-Harness([string]$Verb) {
  if ($Verb -ne 'start') { throw 'unexpected Harness command' }
  if (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'completed')) { $script:Steps.Add('complete') }
  $script:Steps.Add('start'); return 0
}
$hook = Join-Path $CACHE_DIR 'fake-cli.ps1'
Set-Content -LiteralPath $hook -Encoding ascii -Value 'if ($args.Count -ne 3 -or $args[0] -ne "flash" -or $args[1] -ne "__complete" -or $args[2] -ne "COM3") { exit 9 }; [IO.File]::WriteAllText([IO.Path]::Combine($env:HARNESS_FLASHER_CACHE, "completed"), "COM3"); exit 0'
$env:HARNESS_FLASH_RECOVERY_NODE = (Get-Process -Id $PID).Path
$env:HARNESS_FLASH_RECOVERY_ARGS = ConvertTo-Json -InputObject @('-NoProfile', '-File', $hook) -Compress
`;

  windowsIt("forgets the flashed board after verification, before the stopped daemon starts", async () => {
    await expectFixture(`${recoveryFixture}
try { Invoke-FlashCircle @('--yes') } finally { Start-HarnessAfterFlash }
if (($script:Steps -join ',') -ne 'stop,write,verify,complete,start') { throw ('wrong recovery order: ' + ($script:Steps -join ',')) }
`);
  }, FIXTURE_TEST_MS);

  windowsIt.each(["no-verify", "missing-version", "mismatched-version"])("preserves the verdict after a write with %s", async (mode) => {
    await expectFixture(`${recoveryFixture}
${mode === "missing-version" ? "$script:BootLog = ''" : mode === "mismatched-version" ? "$script:BootLog = 'App version: other'" : ""}
try { Invoke-FlashCircle @('--yes'${mode === "no-verify" ? ", '--no-verify'" : ""}) } finally { Start-HarnessAfterFlash }
if (($script:Steps -join ',') -ne 'stop,write,verify,start') { throw 'unconfirmed firmware cleared the verdict' }
if ($script:ExitCode -ne 0) { throw 'nonfatal version verification changed the exit status' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt.each(["failure", "cancel", "cancel-after-write"])("does not forget a verdict after %s", async (mode) => {
    await expectFixture(`${recoveryFixture}
${mode === "failure" ? "function Invoke-Flash { Die 'fixture write failure' }" : mode === "cancel" ? "function Invoke-Flash { Die 'cancelled' 130 }" : "function Confirm-Running { Die 'cancelled' 130 }"}
try { Invoke-FlashCircle @('--yes'); throw 'failure was ignored' }
catch { if ($_.Exception.Message -ne $StopMarker) { throw } }
finally { Start-HarnessAfterFlash }
if (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'completed')) { throw 'failed or cancelled flash forgot a verdict' }
if ($script:Steps[$script:Steps.Count - 1] -ne 'start') { throw 'failed flash did not restore Harness' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt.each(["--detect-only", "--no-flash", "--version-info"])("does not forget a verdict or stop Harness for %s", async (flag) => {
    await expectFixture(`${recoveryFixture}
try { Invoke-FlashCircle @('${flag}') } finally { Start-HarnessAfterFlash }
if ($script:Steps.Count -ne 0 -or (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'completed'))) { throw 'a read-only invocation changed daemon/verdict state' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt("supports a standalone flasher or older CLI with no completion capability", async () => {
    await expectFixture(`${recoveryFixture}
$env:HARNESS_FLASH_RECOVERY_NODE = ''; $env:HARNESS_FLASH_RECOVERY_ARGS = ''
try { Invoke-FlashCircle @('--yes') } finally { Start-HarnessAfterFlash }
if (($script:Steps -join ',') -ne 'stop,write,verify,start') { throw 'standalone flash did not remain compatible' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt.each(["malformed", "nonzero"])("warns and still restores Harness when the completion capability is %s", async (mode) => {
    const result = await expectFixture(`${recoveryFixture}
${mode === "malformed" ? "$env:HARNESS_FLASH_RECOVERY_ARGS = '{broken'" : "Set-Content -LiteralPath $hook -Encoding ascii -Value 'exit 7'"}
try { Invoke-FlashCircle @('--yes') } finally { Start-HarnessAfterFlash }
if (($script:Steps -join ',') -ne 'stop,write,verify,start') { throw 'callback failure prevented daemon recovery' }
`);
    expect(result.stderr).toContain("could not refresh the flashed board");
  }, FIXTURE_TEST_MS);

  // The esptool install against a fake mirror (#5155): Save-Url and Get-UrlText serve local files and text by URL and
  // record every request; the vendor release serves nothing. The pin is the hash of a zip made here, so the real
  // install code checks, unpacks and finds it with no network. PATH has no esptool.exe: a refusal ends in Die.
  const mirrorUrl = "https://mirror.invalid/flasher/esptool/5.3.1/esptool-v5.3.1-windows-amd64.zip";
  const mirrorEnvironment = {
    FLASHER_BASE: "https://mirror.invalid/flasher", ESPTOOL_VERSION: "5.3.1",
    ESPTOOL_RELEASE_BASE: "https://vendor.invalid/download",
  };
  const mirrorFixture = `
$script:Requests = New-Object 'Collections.Generic.List[string]'
$script:Files = @{}; $script:Texts = @{}
function Save-Url([string]$Url, [string]$OutFile) {
  $script:Requests.Add($Url)
  if (-not $script:Files.ContainsKey($Url)) { return $false }
  Copy-Item -LiteralPath $script:Files[$Url] -Destination $OutFile -Force
  return $true
}
function Get-UrlText([string]$Url) {
  $script:Requests.Add($Url)
  if ($script:Texts.ContainsKey($Url)) { $script:Texts[$Url] } else { $null }
}
function New-FakeZip([string]$Name, [string]$Text) {
  $folder = Join-Path $CACHE_DIR "served\\$Name"
  New-Item -ItemType Directory -Force -Path $folder | Out-Null
  Set-Content -LiteralPath (Join-Path $folder 'esptool.exe') -Value $Text -Encoding ascii
  $zip = Join-Path $CACHE_DIR "served\\$Name.zip"
  Compress-Archive -LiteralPath (Join-Path $folder 'esptool.exe') -DestinationPath $zip
  $zip
}
$pinnedZip = New-FakeZip 'pinned' 'the pinned esptool'
$otherZip = New-FakeZip 'other' 'not the pinned esptool'
$script:Pin = Get-Sha256 $pinnedZip
function Get-PinnedEsptoolSha([string]$Asset) { $script:Pin }
$mirror = '${mirrorUrl}'
$installDir = Join-Path $CACHE_DIR 'esptool\\5.3.1'
$cacheZip = Join-Path $CACHE_DIR 'esptool-v5.3.1-windows-amd64.zip'
# A cached install folder: its esptool.exe says <Text>, and a stray file shows whether the folder was replaced whole.
function Set-CachedFolder([string]$Text) {
  New-Item -ItemType Directory -Force -Path $installDir | Out-Null
  Set-Content -LiteralPath (Join-Path $installDir 'esptool.exe') -Value $Text -Encoding ascii
  Set-Content -LiteralPath (Join-Path $installDir 'stray.txt') -Value 'stray' -Encoding ascii
}
function Assert-PinnedInstalled {
  if (-not $script:ESPTOOL -or (Get-Content -LiteralPath $script:ESPTOOL) -ne 'the pinned esptool') { throw ('not the pinned esptool: ' + $script:ESPTOOL) }
  if (Test-Path -LiteralPath (Join-Path $installDir 'stray.txt')) { throw 'the cached folder was not replaced whole' }
  if (-not (Test-Path -LiteralPath $cacheZip) -or (Get-Sha256 $cacheZip) -ne $script:Pin) { throw 'the pinned zip was not kept in the cache' }
}
function Invoke-Install {
  try { Install-Esptool } catch { if ($_.Exception.Message -ne $StopMarker) { throw } }
  if (@($script:Requests | Where-Object { $_ -like '*.sha256' }).Count) { throw ('read the mirror''s sha256: ' + ($script:Requests -join ' ')) }
}
`;

  windowsIt("installs the pinned zip from the mirror even when the mirror's own sha256 is wrong", async () => {
    await expectFixture(`${mirrorFixture}
$script:Files[$mirror] = $pinnedZip
$script:Texts["$mirror.sha256"] = '0' * 64
Invoke-Install
if (-not $script:ESPTOOL -or (Get-Content -LiteralPath $script:ESPTOOL) -ne 'the pinned esptool') { throw 'the pinned zip from the mirror was not installed' }
if (($script:Requests -join ' ') -ne $mirror) { throw ('unexpected requests: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("refuses a mirror zip that its own sha256 vouches for, naming both hashes", async () => {
    const result = await expectFixture(`${mirrorFixture}
$script:Files[$mirror] = $otherZip
$script:Texts["$mirror.sha256"] = Get-Sha256 $otherZip
Say ('hashes ' + $script:Pin + ' ' + (Get-Sha256 $otherZip))
Invoke-Install
if ($script:ESPTOOL -or (Find-Esptool $installDir)) { throw 'installed a zip that is not the pinned one' }
`, mirrorEnvironment);
    const hashes = /hashes ([0-9a-f]{64}) ([0-9a-f]{64})/.exec(result.stdout);
    expect(hashes, result.stdout).not.toBeNull();
    const [, pin, got] = hashes!;
    expect(result.stderr).toContain(
      `sha256 mismatch for esptool-v5.3.1-windows-amd64.zip from ${mirrorUrl} (pinned ${pin.slice(0, 12)}, got ${got.slice(0, 12)})`,
    );
    expect(result.stderr).toContain("not installing");
  }, FIXTURE_TEST_MS);

  windowsIt("downloads nothing for a version with no pin, though the mirror vouches for its zip", async () => {
    await expectFixture(`${mirrorFixture}
$script:Pin = ''
$script:Files[$mirror] = $pinnedZip
$script:Texts["$mirror.sha256"] = Get-Sha256 $pinnedZip
Invoke-Install
if ($script:ESPTOOL -or (Find-Esptool $installDir)) { throw 'installed an esptool with no pin' }
if ($script:Requests.Count) { throw ('downloaded with no pin: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("runs no cached esptool for a version with no pin", async () => {
    // One an older flasher installed on the mirror's own .sha256.
    await expectFixture(`${mirrorFixture}
$script:Pin = ''
New-Item -ItemType Directory -Force -Path $installDir | Out-Null
Set-Content -LiteralPath (Join-Path $installDir 'esptool.exe') -Value 'cached' -Encoding ascii
Invoke-Install
if ($script:ESPTOOL) { throw ('ran a cached esptool with no pin: ' + $script:ESPTOOL) }
if ($script:Requests.Count) { throw ('downloaded with no pin: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  // The cached esptool is checked on every run (#5167): the pin is the zip's sha256, so the zip stays in the cache and
  // the folder that runs is unpacked from it afresh whenever it differs.
  windowsIt("runs no cached esptool that has no zip to check, and fetches the pinned one again", async () => {
    // Every cache a flasher before #5167 left: the folder alone.
    const result = await expectFixture(`${mirrorFixture}
Set-CachedFolder 'cached with no zip'
$script:Files[$mirror] = $pinnedZip
Invoke-Install
Assert-PinnedInstalled
if (($script:Requests -join ' ') -ne $mirror) { throw ('unexpected requests: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
    expect(result.stderr).toMatch(/cached esptool .+esptool\\5\.3\.1 has no archive to check/);
    expect(result.stderr).toContain("fetching again");
  }, FIXTURE_TEST_MS);

  windowsIt("refuses a cached zip that is not the pinned one, naming both hashes, and fetches the pinned one again", async () => {
    const result = await expectFixture(`${mirrorFixture}
Set-CachedFolder 'cached beside the wrong zip'
Copy-Item -LiteralPath $otherZip -Destination $cacheZip
$script:Files[$mirror] = $pinnedZip
Say ('hashes ' + $script:Pin + ' ' + (Get-Sha256 $otherZip))
Invoke-Install
Assert-PinnedInstalled
if (($script:Requests -join ' ') -ne $mirror) { throw ('unexpected requests: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
    const hashes = /hashes ([0-9a-f]{64}) ([0-9a-f]{64})/.exec(result.stdout);
    expect(hashes, result.stdout).not.toBeNull();
    const [, pin, got] = hashes!;
    expect(result.stderr).toContain(
      `sha256 mismatch for esptool-v5.3.1-windows-amd64.zip in the cache (pinned ${pin.slice(0, 12)}, got ${got.slice(0, 12)})`,
    );
    expect(result.stderr).toContain("fetching again");
  }, FIXTURE_TEST_MS);

  windowsIt("unpacks a cached zip that matches its pin afresh over a changed esptool.exe, and downloads nothing", async () => {
    await expectFixture(`${mirrorFixture}
Set-CachedFolder 'changed after the install'
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
Invoke-Install
Assert-PinnedInstalled
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  // Another flash may be running that esptool.exe, and Windows refuses to delete a running program: the fixture holds
  // it open as one does, readable and not deletable.
  windowsIt("leaves a cached folder that matches its zip as it is, though another run holds its esptool.exe", async () => {
    await expectFixture(`${mirrorFixture}
[System.IO.Compression.ZipFile]::ExtractToDirectory($pinnedZip, $installDir)
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
$held = [IO.File]::Open((Join-Path $installDir 'esptool.exe'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try { Invoke-Install; Assert-PinnedInstalled } finally { $held.Dispose() }
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("unpacks a cached zip that matches its pin afresh over a folder holding a file it does not", async () => {
    await expectFixture(`${mirrorFixture}
[System.IO.Compression.ZipFile]::ExtractToDirectory($pinnedZip, $installDir)
Set-Content -LiteralPath (Join-Path $installDir 'stray.txt') -Value 'stray' -Encoding ascii
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
Invoke-Install
Assert-PinnedInstalled
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  // A junction needs no admin, so any program running as the same user can make one: the esptool that runs would come
  // from a folder the zip never wrote, which can change after the check.
  windowsIt("unpacks a cached zip afresh over an esptool folder that is a junction, and leaves the junction's target as it was", async () => {
    await expectFixture(`${mirrorFixture}
$target = Join-Path $CACHE_DIR 'elsewhere'
[System.IO.Compression.ZipFile]::ExtractToDirectory($pinnedZip, $target)
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $installDir) | Out-Null
New-Item -ItemType Junction -Path $installDir -Target $target | Out-Null
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
Invoke-Install
if ((Get-Item -LiteralPath $installDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'the junction was kept as the esptool folder' }
Assert-PinnedInstalled
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
if ((Get-Content -LiteralPath (Join-Path $target 'esptool.exe')) -ne 'the pinned esptool') { throw 'the junction target was changed' }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("unpacks a cached zip afresh over an esptool folder holding a junction, and deletes the junction as a link", async () => {
    await expectFixture(`${mirrorFixture}
$outside = Join-Path $CACHE_DIR 'outside'
New-Item -ItemType Directory -Force -Path $outside | Out-Null
Set-Content -LiteralPath (Join-Path $outside 'keep.txt') -Value 'keep' -Encoding ascii
[System.IO.Compression.ZipFile]::ExtractToDirectory($pinnedZip, $installDir)
New-Item -ItemType Junction -Path (Join-Path $installDir 'link') -Target $outside | Out-Null
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
try { Invoke-Install } catch { throw ('the install failed on the junction: ' + $_.Exception.Message) }
if (-not (Test-Path -LiteralPath (Join-Path $outside 'keep.txt'))) { throw 'the folder was deleted through the junction' }
if (@(Get-ChildItem -LiteralPath $installDir -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'the junction was kept in the esptool folder' }
Assert-PinnedInstalled
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("keeps a download that matches its pin in the cache, for the next run to check", async () => {
    await expectFixture(`${mirrorFixture}
$script:Files[$mirror] = $pinnedZip
Invoke-Install
Assert-PinnedInstalled
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  // A download lands under a name of its own and one run at a time unpacks (#5237). The lock is <folder>.lock, opened
  // with no sharing; Windows lets it go when its process ends.
  windowsIt("fetches under a name of its own, so a download cut short is never read as the cache's zip", async () => {
    const result = await expectFixture(`${mirrorFixture}
$script:Outs = New-Object 'Collections.Generic.List[string]'
$script:Cut = $true
function Save-Url([string]$Url, [string]$OutFile) {
  $script:Requests.Add($Url); $script:Outs.Add($OutFile)
  $bytes = [IO.File]::ReadAllBytes($pinnedZip)
  if ($script:Cut) {
    [IO.File]::WriteAllBytes($OutFile, [byte[]]$bytes[0..([int]($bytes.Length / 2))])
    throw 'fixture: the download was cut short'
  }
  [IO.File]::WriteAllBytes($OutFile, $bytes)
  return $true
}
try { Install-Esptool; throw 'a cut download was ignored' } catch { if ($_.Exception.Message -ne 'fixture: the download was cut short') { throw } }
if (Test-Path -LiteralPath $cacheZip) { throw 'a cut download was left at the cache zip name' }
if (@(Get-ChildItem -LiteralPath $CACHE_DIR -Filter '*.part.*').Count) { throw 'a cut download left its temp file' }
$script:Cut = $false
Invoke-Install
Assert-PinnedInstalled
if (@($script:Outs | Where-Object { $_ -eq $cacheZip }).Count) { throw 'downloaded straight to the cache zip name' }
if (@(Get-ChildItem -LiteralPath $CACHE_DIR -Filter '*.part.*').Count) { throw 'a download left its temp file' }
`, mirrorEnvironment);
    expect(result.stderr).not.toContain("sha256 mismatch");
  }, FIXTURE_TEST_MS);

  // The holder is another Windows PowerShell; the run's polls for the lock go through a Start-Sleep that lets the
  // holder go on the first one, by a file it waits for, or by ending it.
  windowsIt.each(["released", "ended"])("waits for a lock another process holds until it is %s, then uses the cached zip", async (how) => {
    await expectFixture(`${mirrorFixture}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $installDir) | Out-Null
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
$held = Join-Path $CACHE_DIR 'held'
$release = Join-Path $CACHE_DIR 'release'
$code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes("\`$f = [IO.File]::Open('$installDir.lock', 'OpenOrCreate', 'ReadWrite', 'None'); [IO.File]::WriteAllText('$held', 'held'); \`$i = 0; while (-not (Test-Path -LiteralPath '$release') -and \`$i -lt 300) { Start-Sleep -Milliseconds 50; \`$i++ }; \`$f.Dispose()"))
$holder = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-EncodedCommand', $code -PassThru -WindowStyle Hidden
[IO.File]::WriteAllText((Join-Path $CACHE_DIR 'child-pid'), [string]$holder.Id)
for ($i = 0; -not (Test-Path -LiteralPath $held) -and $i -lt 200; $i++) { Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds 50 }
if (-not (Test-Path -LiteralPath $held)) { throw 'the holder never took the lock' }
$script:Polls = 0
function Start-Sleep([int]$Seconds, [int]$Milliseconds) {
  $script:Polls++
  if ($script:Polls -eq 1) { ${how === "released" ? "[IO.File]::WriteAllText($release, 'go')" : "Stop-Process -Id $holder.Id -Force"} }
  Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds ($Milliseconds + 1000 * $Seconds)
}
Invoke-Install
if ($script:Polls -lt 1) { throw 'did not wait for the held lock' }
Assert-PinnedInstalled
if ($script:Requests.Count) { throw ('downloaded with a pinned zip in the cache: ' + ($script:Requests -join ' ')) }
[void]$holder.WaitForExit(5000)
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  // The wait is counted in polls, so a Start-Sleep that returns at once and adds up each poll shows the bound in full.
  windowsIt("waits about 120 s for a held lock, then stops with what to do", async () => {
    const result = await runFixture(`${mirrorFixture}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $installDir) | Out-Null
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
$script:Files[$mirror] = $pinnedZip
$script:Slept = 0
function Start-Sleep([int]$Seconds, [int]$Milliseconds) { $script:Slept += $Milliseconds + 1000 * $Seconds }
$held = [IO.File]::Open("$installDir.lock", [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try { Install-Esptool; throw 'a held lock was ignored' }
catch { if ($_.Exception.Message -ne $StopMarker) { throw } }
finally { $held.Dispose() }
if ($script:Slept -lt 119800 -or $script:Slept -gt 120200) { throw ('waited ' + $script:Slept + ' ms') }
if ($script:ESPTOOL -or $script:Requests.Count) { throw 'went on without the lock' }
exit $script:ExitCode
`, mirrorEnvironment);
    expect(result.status, result.stderr || result.stdout).toBe(1);
    expect(result.stderr).toContain("error: another flash is unpacking esptool");
    expect(result.stderr).toContain("wait for it to finish, then run this again");
  }, FIXTURE_TEST_MS);

  // A run ended mid-download with no finally (taskkill /F, a power cut) leaves its .part file: a day on, no download is
  // still writing it. A fresh one may be another run's, and a file of another name is not the flasher's.
  windowsIt("deletes a download a run left over a day ago, and keeps a fresh one another run may be writing", async () => {
    await expectFixture(`${mirrorFixture}
Copy-Item -LiteralPath $pinnedZip -Destination $cacheZip
$old = "$cacheZip.part.old123"; $fresh = "$cacheZip.part.new123"; $other = Join-Path $CACHE_DIR 'other.zip.part.old123'
foreach ($file in @($old, $fresh, $other)) { Set-Content -LiteralPath $file -Value 'part of a download' -Encoding ascii }
foreach ($file in @($old, $other)) { (Get-Item -LiteralPath $file).LastWriteTimeUtc = [DateTime]::UtcNow.AddDays(-2) }
Invoke-Install
Assert-PinnedInstalled
if (Test-Path -LiteralPath $old) { throw 'a download left two days ago was kept' }
if (-not (Test-Path -LiteralPath $fresh)) { throw 'a fresh download was deleted' }
if (-not (Test-Path -LiteralPath $other)) { throw 'a file of another name was deleted' }
`, mirrorEnvironment);
  }, FIXTURE_TEST_MS);

  windowsIt("quotes Unicode, spaces, punctuation, quotes and trailing backslashes as individual child arguments", async () => {
    await expectFixture(`
$script:ESPTOOL = (Get-Process -Id $PID).Path
$child = Join-Path $CACHE_DIR 'echo.ps1'
Set-Content -LiteralPath $child -Encoding ascii -Value '[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false); [Console]::Out.Write(($args | ConvertTo-Json -Compress))'
$values = @("C:\\Nguy$([char]0x1EC5)n V$([char]0x0103)n A' & 100%\\firmware.bin", 'a"b', 'with space\\', '')
$result = Invoke-Esptool (@('-NoProfile', '-File', $child) + $values) 5 'none'
if ($result.Code -ne 0) { throw "echo child exited $($result.Code): $($result.Text)" }
# Windows PowerShell 5.1 emits a JSON array as one pipeline object; @() would nest it.
$seen = ConvertFrom-Json -InputObject $result.Text
if ($seen.Count -ne $values.Count) { throw "expected $($values.Count) arguments, got $($seen.Count); JSON: $($result.Text)" }
for ($i = 0; $i -lt $values.Count; $i++) { if ($seen[$i] -cne $values[$i]) { throw "changed argument $i; JSON: $($result.Text)" } }
`);
  }, FIXTURE_TEST_MS);

  windowsIt("forwards carriage-return progress without turning it into lines", async () => {
    const result = await expectFixture(`
$script:ESPTOOL = (Get-Process -Id $PID).Path
$code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('[Console]::Out.Write("progress' + [char]96 + 'r100%' + [char]96 + 'r")'))
$result = Invoke-Esptool @('-NoProfile', '-EncodedCommand', $code) 5
if ($result.Code -ne 0 -or $result.Text -cne "progress\`r100%\`r") { throw 'progress was changed' }
`);
    expect(result.stdout).toBe("progress\r100%\r");
  }, FIXTURE_TEST_MS);

  windowsIt("times out a child that closes both pipes but remains alive", async () => {
    const code = Buffer.from(String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class FixtureHandles {
  [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
[IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + '\child-pid', [string]$PID)
[void][FixtureHandles]::CloseHandle([FixtureHandles]::GetStdHandle(-11))
[void][FixtureHandles]::CloseHandle([FixtureHandles]::GetStdHandle(-12))
[IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + '\pipes-closed', 'closed')
Start-Sleep -Seconds 30
`, "utf16le").toString("base64");
    await expectFixture(`
$script:ESPTOOL = (Get-Process -Id $PID).Path
$pidFile = Join-Path $CACHE_DIR 'child-pid'
$code = '${code}'
$clock = [Diagnostics.Stopwatch]::StartNew()
$result = Invoke-Esptool @('-NoProfile', '-EncodedCommand', $code) 5 'none'
if ($result.Code -ne 124 -or $clock.Elapsed.TotalSeconds -gt 12) { throw 'timeout was not bounded' }
if (-not (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'pipes-closed'))) { throw 'child never closed its pipes' }
$childId = [int](Get-Content -LiteralPath $pidFile)
if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { throw 'timed-out child survived' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt("stops the entire esptool tree on cancel and exits 130 after restoring only the stopped Harness", async () => {
    const result = await runFixture(`
$script:ESPTOOL = (Get-Process -Id $PID).Path
$script:HarnessStopped = $true
$script:FlashingMarked = $true
Set-Content -LiteralPath (Join-Path $CACHE_DIR 'flashing') -Value 'owned'
function Invoke-Harness([string]$Verb) { [IO.File]::WriteAllText((Join-Path $CACHE_DIR 'restored'), $Verb); return 0 }
$code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('[IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + "\\child-pid", [string]$PID); $p = Start-Process powershell.exe -ArgumentList "-NoProfile", "-Command", "Start-Sleep -Seconds 30" -PassThru -NoNewWindow; [IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + "\\descendant-pid", [string]$p.Id); [IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + "\\cancel", "cancel"); Start-Sleep -Seconds 30'))
try { Invoke-Esptool @('-NoProfile', '-EncodedCommand', $code) 8 'none' | Out-Null; throw 'cancel ignored' }
catch { if ($_.Exception.Message -ne $StopMarker) { throw } }
finally { Stop-Child; Start-HarnessAfterFlash }
$childId = [int](Get-Content -LiteralPath (Join-Path $CACHE_DIR 'descendant-pid'))
if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { throw 'cancelled descendant survived' }
if (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'flashing')) { throw 'marker survived cancellation' }
if ((Get-Content -LiteralPath (Join-Path $CACHE_DIR 'restored')) -ne 'start') { throw 'Harness was not restored' }
exit $script:ExitCode
`);
    expect(result.status, result.stderr || result.stdout).toBe(130);
    expect(result.stderr).toContain("error: cancelled");
  }, FIXTURE_TEST_MS);

  windowsIt("cleans its marker after a failed stop without starting Harness", async () => {
    await expectFixture(`
function harness { }
function Invoke-Harness([string]$Verb) { if ($Verb -eq 'start') { throw 'must not start after a failed stop' }; return 1 }
try { Stop-HarnessForFlash; throw 'stop failure ignored' }
catch { if ($_.Exception.Message -ne $StopMarker) { throw } }
finally { Start-HarnessAfterFlash }
if (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'flashing')) { throw 'marker survived failed stop' }
if ($script:HarnessStopped) { throw 'failed stop claimed daemon ownership' }
`);
  }, FIXTURE_TEST_MS);

  windowsIt("cleans a running child when the stream loop throws", async () => {
    await expectFixture(`
$script:ESPTOOL = (Get-Process -Id $PID).Path
$code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('[IO.File]::WriteAllText($env:HARNESS_FLASHER_CACHE + "\\child-pid", [string]$PID); [Console]::Out.Write("progress"); Start-Sleep -Seconds 30'))
# Inject an exceptional loop exit after the real child has started.
function Test-Cancel { if ($script:Child -and (Test-Path -LiteralPath (Join-Path $CACHE_DIR 'child-pid'))) { throw 'fixture read failure' } }
try { Invoke-Esptool @('-NoProfile', '-EncodedCommand', $code) 8 'none' | Out-Null; throw 'failure ignored' }
catch { if ($_.Exception.Message -ne 'fixture read failure') { throw } }
if ($script:Child) { throw 'child ownership was not cleared' }
$pidFile = Join-Path $CACHE_DIR 'child-pid'
$childId = [int](Get-Content -LiteralPath $pidFile)
if (Get-Process -Id $childId -ErrorAction SilentlyContinue) { throw 'child survived a stream-loop exception' }
`);
  }, FIXTURE_TEST_MS);
});

describe("/flash-circle.ps1, the Windows flasher", () => {
  it("starts with the marker harness flash checks, and is ASCII only", () => {
    expect(ps1.split(/\r?\n/)[0]).toBe("# flash-circle.ps1");
    // Windows PowerShell 5.1 reads a script without a BOM in the ANSI code page: one non-ASCII byte is mojibake.
    expect([...ps1Bytes].findIndex((byte) => byte > 0x7f)).toBe(-1);
  });

  it("writes with exactly the bash flasher's numbers", () => {
    for (const name of [
      "CHIP", "APP_OFFSET", "OTADATA_OFFSET", "OTADATA_SIZE", "NVS_OFFSET", "NVS_SIZE",
      "FLASH_MODE", "FLASH_FREQ", "FLASH_SIZE", "ESPTOOL_VERSION", "OTA_KEY", "METADATA_PATH",
      "FIRMWARE_PATH_PREFIX", "GCS_BUCKET", "FLASHER_VERSION", "PROBE_TIMEOUT",
    ]) {
      expect(inPs1(name), name).toBe(inBash(name));
    }
  });

  it.each(["LF", "CRLF"])("matches reset and speed choices with a %s bash checkout", (lineEnding) => {
    const checkout = bash.replace(/\r?\n/g, lineEnding === "CRLF" ? "\r\n" : "\n");
    assertResetParity(checkout, ps1);
  });

  it.each([
    ["before", "'--before', 'no_reset', '--after', 'no_reset'"],
    ["after", "'--before', 'default_reset', '--after', 'hard_reset'"],
  ])("rejects a change to the NVS %s reset choice", (_flag, replacement) => {
    const command = "'--before', 'default_reset', '--after', 'no_reset', 'erase_region', $NVS_OFFSET, $NVS_SIZE";
    expect(ps1).toContain(command);
    const changed = ps1.replace(command, `${replacement}, 'erase_region', $NVS_OFFSET, $NVS_SIZE`);
    expect(() => assertResetParity(bash, changed)).toThrow();
  });

  it("pins the Windows esptool by the vendor's own digest", () => {
    expect(ps1).toContain("'esptool-v5.3.1-windows-amd64.zip' { '2b4a73c45db27426685896f64ce3e557f63a64f43cc100cb65c0cc3486af96d3' }");
    expect(ps1).toContain('$ESPTOOL_ASSET = "esptool-v$ESPTOOL_VERSION-windows-amd64.zip"');
  });

  it("prints the lines the desktop app reads, as bash does", () => {
    // desktop/lib/flash/flasher.dart: `>> board: `, `more than one ESP32-S3`, `no permission`, `error: `.
    expect(bash).toContain('say ">> board: $PORT"');
    expect(ps1).toContain('Say ">> board: $($script:PORT)"');
    expect(bash).toContain('warn "more than one ESP32-S3 is connected:"');
    expect(ps1).toContain("Warn 'more than one ESP32-S3 is connected:'");
    expect(ps1).toContain('Warn "error: $Text"');
    expect(ps1).toContain("Say '>> detect-only: nothing was written.'");
  });

  it("stops Harness only to flash, and starts it again however the run ends", () => {
    expect(ps1).toContain("if (-not $script:DETECT_ONLY) { Stop-HarnessForFlash }");
    expect(ps1).toMatch(/finally \{\s*Stop-Child\s*Start-HarnessAfterFlash\s*\}/);
    // Only what this script stopped is started again.
    expect(ps1).toContain("if (-not $script:HarnessStopped) { return }");
    expect(ps1).toContain("Join-Path $CACHE_DIR 'flashing'");
  });

  it("is cancelled by a file, ends esptool's whole tree, and exits 130", () => {
    expect(ps1).toContain("$CANCEL_FILE = Join-Path $CACHE_DIR 'cancel'");
    expect(ps1).toContain("Die 'cancelled' 130");
    expect(ps1).toContain("taskkill.exe /PID $p.Id /T /F");
  });

  it("is served as text that no cache keeps", async () => {
    const { GET } = await import("./route");
    const response = GET();
    expect((await response.text()).startsWith("# flash-circle.ps1")).toBe(true);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
  });
});
