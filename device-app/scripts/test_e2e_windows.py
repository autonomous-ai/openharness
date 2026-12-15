"""e2e/windows.ps1's clean-up order, read from its text: the script itself installs the app and changes the machine,
and runs only on a Windows runner."""
from pathlib import Path
import re
import unittest

WINDOWS_PS1 = Path(__file__).resolve().parent / "e2e" / "windows.ps1"


def function(name):
    """The body of the PowerShell function `name` in windows.ps1."""
    found = re.search(rf"(?ms)^function {name}(?:\([^\n]*\))? \{{\n(.*?)^\}}", WINDOWS_PS1.read_text())
    if found is None:
        raise AssertionError(f"windows.ps1 has no {name} function")
    return found.group(1)


class CleanUpTests(unittest.TestCase):
    def test_the_evidence_is_saved_before_the_slow_clean_up(self):
        # A step timed out stops the driver within seconds: its evidence goes to -Out first, after only the machine-wide
        # entry is taken away, so a stop during the rest of its clean-up still leaves the upload something (#5278).
        save = function("Save-Out")
        self.assertIn("Copy-Item -Path (Join-Path $evidence '*') -Destination $Out", save)
        self.assertNotIn("Remove-Item", save)
        clean_up = function("Clean-Up")
        kept = clean_up.index("Save-Out")
        self.assertLess(clean_up.index("Remove-ItemProperty -LiteralPath $ifeoKey"), kept)
        for slow in ("Restore-ConsoleHost", "Stop-Process", "Stop-Ping", "Url-Processes"):
            with self.subTest(step=slow):
                self.assertLess(kept, clean_up.index(slow))

    def test_a_refused_exe_is_allowed_again_before_the_uninstall(self):
        # The update check denies deleting and writing harness-device.exe (#5444): a run that fails under the deny
        # leaves it for the clean-up, whose uninstall could remove neither the file nor its folder. The deny is marked
        # before icacls runs, so one that went half way is taken away too.
        refuse = function("Refuse-Exe")
        self.assertLess(refuse.index("$script:refused = $true"), refuse.index("& $icacls"))
        clean_up = function("Clean-Up")
        self.assertLess(clean_up.index("Refuse-Exe $false"), clean_up.index("'uninstall.exe'"))

    def test_every_installer_the_test_runs_is_one_the_clean_up_ends(self):
        # A run that times out leaves what it started to Clean-Up: an installer it does not know keeps running, and
        # holds its install folder, or the full disk's, so the virtual disk's detach fails (#5444). So every installer
        # run is listed in $started before it is waited on.
        text = WINDOWS_PS1.read_text()
        runs = list(re.finditer(r"\$(\w+) = Start-Process -FilePath \$(?:Installer|updated) ", text))
        self.assertEqual(len(runs), 3)
        for run in runs:
            name = run.group(1)
            waited = text.index(f"${name}.WaitForExit(", run.end())
            with self.subTest(line=text.count("\n", 0, run.start()) + 1):
                self.assertIn(f"$started.Add(${name})", text[run.end() : waited])
        self.assertIn("foreach ($process in $started)", function("Clean-Up"))


class UpdateReadsTests(unittest.TestCase):
    def test_the_exe_is_read_only_once_no_updater_installer_runs(self):
        # Reading harness-device.exe's version maps the file: polled while an installer runs, the test's own read was
        # the hold that failed the installer's copy (#5444). So every read waits for the installers first, and none is
        # polled.
        read = function("Installed-Version")
        self.assertLess(read.index("(Installers).Count -eq 0"), read.index("Get-Item -LiteralPath $file"))
        self.assertIsNone(re.search(r"Wait-For \{[^}]*Installed-Version", WINDOWS_PS1.read_text()))

    def test_a_failure_names_the_holders_of_the_exe_first(self):
        # Each failed update run says which processes held harness-device.exe as it failed, by image name only.
        diagnosis = function("Show-Diagnosis")
        self.assertIn("[E2E.Native]::Holders($exe, [ref]$holders)", diagnosis)
        self.assertLess(diagnosis.index("--- holders of harness-device.exe"), diagnosis.index("--- the app's log"))

    def test_holders_restart_manager_cannot_list_are_one_plain_line(self):
        # Restart Manager answers access denied (5) on a file whose ACL denies Everyone deleting it (Refused-Checks):
        # its error is one plain line with the code, never an exception's text.
        text = WINDOWS_PS1.read_text()
        holders = text[text.index("public static int Holders(string path, out int[] ids) {") :]
        holders = holders[: holders.index("\n    }\n")]
        self.assertNotIn("throw", holders)
        self.assertIn('Write-Host "holders: unknown (error $rmError)"', function("Show-Diagnosis"))


class WaitForScopeTests(unittest.TestCase):
    def test_no_caller_reads_a_name_wait_for_holds(self):
        # PowerShell finds a variable through the scopes that called it: a scriptblock Wait-For runs reads Wait-For's
        # own parameter or local before its caller's of the same name. Hold-Exe's `$ready`, read in its block, was
        # Wait-For's scriptblock, so its hold never counted as started (#5444). So Wait-For's names are its alone.
        text = WINDOWS_PS1.read_text()
        found = re.search(r"(?ms)^function Wait-For\((.*?)\) \{\n(.*?)^\}\n", text)
        self.assertIsNotNone(found)
        params, body = found.groups()
        # Its typed parameters, and the locals its body sets.
        names = set(re.findall(r"\]\$(\w+)", params)) | set(re.findall(r"\$(\w+)\s*=", body))
        self.assertTrue(names)
        rest = (text[: found.start()] + text[found.end() :]).lower()
        for name in sorted(names):
            with self.subTest(name=name):
                self.assertIsNone(re.search(rf"\${name.lower()}\b|-{name.lower()}\b", rest))


class RelaunchTests(unittest.TestCase):
    def test_every_relaunch_with_update_held_expects_the_hooks_start_line_once(self):
        # The hook logs whether it started the old app (HARNESS_START_HELD): a relaunch that never ran left no trace
        # before (#5444). So each check of a relaunch with --update-held expects its line, once.
        text = WINDOWS_PS1.read_text()
        # Every function of more than one line.
        names = re.findall(r"(?m)^function ([\w-]+)(?:\([^\n]*\))? \{\n", text)
        checked = [name for name in names if "-cnotmatch '\\s--update-held=" in function(name)]
        self.assertEqual(
            sorted(checked), ["Full-Disk-Checks", "Held-Again-Checks", "Put-Back-Checks", "Refused-Checks", "Update-Checks"]
        )
        for name in checked:
            with self.subTest(function=name):
                self.assertIn("if ((Times-Logged $STARTED_LINE) -ne 1) {", function(name))

    def test_a_refused_relaunch_that_fails_says_whether_the_hook_started_it(self):
        # No 0.0.1 after the refused update could be a start that failed, or one that died at once: the failure names
        # the hook's start line and every harness-device process.
        refused = function("Refused-Checks")
        wait = refused.index("if (-not (Wait-For { (Our-Apps).Count -gt 0 })) {")
        failed = refused[wait : refused.index("}\n", refused.index("Fail ", wait))]
        self.assertIn("$(Start-Lines)", failed)
        self.assertIn("$(Device-Processes)", failed)


class QuietInstallTests(unittest.TestCase):
    def test_every_installer_run_as_the_updater_runs_it_is_quiet(self):
        # The updater runs its installer quiet (/S, tauri.conf.json): a passive one (/P) shows NSIS's boxes, which wait
        # on a person (#5444). So the test runs it as the updater does.
        calls = re.findall(r"Run-Updated '([^']*)'", WINDOWS_PS1.read_text())
        self.assertTrue(calls)
        for arguments in calls:
            with self.subTest(arguments=arguments):
                self.assertEqual(arguments.split()[0], "/S")
                self.assertNotIn("/P", arguments.upper().split())


if __name__ == "__main__":
    unittest.main()
