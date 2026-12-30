// The update an installed N-1 makes when a person presses Update (README.md):
// N-1's own DesktopUpdater, from N-1's own source, against the installed app
// and its running process. Each OS driver copies this file into N-1's
// checkout as update_pair/update_pair_drive_test.dart and runs it there with
// `flutter test`, so the code that runs is N-1's, whatever this branch's is.
//
// Beside test/, not in it: this changes the installed app, which is in the
// runner's real home on purpose, and the guard every file under test/ gets
// rightly refuses that (#6473). So no guard protects a home here. Instead the
// driver starts only in its own home, driver-home in the run's folder, which
// each OS driver gives to this process alone.
//
// Only the press is not the app's: a fresh runner never shows N-1's Update
// band (its first start installs the CLI, shows the tour and asks to sign
// in), so this calls what the band's Update calls
// (AppNotifier.installAvailableUpdate): check, downloadAndStage, applyStaged
// with the app's pid. The driver then ends the app, as that method's exit(0)
// does.
//
// UPDATE_PAIR_OUT            the run's folder: its driver-home must be this
//                            process's home (HOME, on Windows USERPROFILE too)
// UPDATE_PAIR_METADATA       the manifest, http://127.0.0.1:<port>/metadata.json
// UPDATE_PAIR_RUNNING        N-1's version
// UPDATE_PAIR_EXPECTED       N's version, which the manifest must offer
// UPDATE_PAIR_ARCH           x64 or arm64
// UPDATE_PAIR_PID            the running N-1 app's pid
// UPDATE_PAIR_INSTALL        Tim.app, Tim.AppImage or Programs\Tim
// UPDATE_PAIR_RUNNING_EXE    Windows: the running harness-desktop.exe
// UPDATE_PAIR_TAURI_KEY      Linux: this run's public key, in Tauri's form
// UPDATE_PAIR_ENVIRONMENT    a file of NAME=value entries, each ended by NUL:
//                            the environment the driver started N-1 with
//
// N-1's swap starts its helper (macOS, Linux) or its launcher (Windows) as
// its own defaults do, but with that environment instead of this test's:
// `flutter test` sets FLUTTER_TEST, and an app that inherits it takes itself
// for a test (kUnderTest).
//
// The signature checks are N-1's own functions on the installed app: an
// unsigned app checks the sha256 alone (RELEASE.md, "How a running app
// self-updates"), and Linux checks the Tauri signature with this run's key
// in place of the pinned one.
//
// Its lines are the run's record, which the driver keeps with the logs.
// ignore_for_file: avoid_print
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/update/desktop_updater.dart';
import 'package:harness/update/tauri_signature.dart';
import 'package:harness/update/update_signature.dart';
import 'package:path/path.dart' as p;

String _env(String name) {
  final value = Platform.environment[name];
  if (value == null || value.isEmpty) {
    fail('update-pair: $name is not set');
  }
  return value;
}

Map<String, String> _appEnvironment() {
  final environment = <String, String>{};
  final text = File(_env('UPDATE_PAIR_ENVIRONMENT')).readAsStringSync();
  for (final entry in text.split('\u0000')) {
    final equals = entry.indexOf('=');
    if (equals > 0) {
      environment[entry.substring(0, equals)] = entry.substring(equals + 1);
    }
  }
  if (environment.containsKey('FLUTTER_TEST')) {
    fail('update-pair: UPDATE_PAIR_ENVIRONMENT holds FLUTTER_TEST');
  }
  return environment;
}

/// Refuses any home but the driver's own, driver-home in the run's folder: a
/// person's, were the driver started by hand. It names no path, as the log is
/// public.
void refuseUnlessHomeIsTheRuns(Map<String, String> environment) {
  // Both as the file system spells them: through links (a Mac's /var), and on
  // Windows by their long names.
  String folder(String name) {
    final value = environment[name];
    if (value == null || value.isEmpty) {
      fail('update-pair: $name is not set');
    }
    try {
      return Directory(value).resolveSymbolicLinksSync();
    } on FileSystemException {
      fail('update-pair: $name names no folder');
    }
  }

  // Not resolved itself: a driver-home that links to a person's home is theirs.
  final own = p.join(folder('UPDATE_PAIR_OUT'), 'driver-home');
  // What N-1's homeDir() reads first, and on Windows what it falls back to.
  for (final name in ['HOME', if (Platform.isWindows) 'USERPROFILE']) {
    if (!p.equals(own, folder(name))) {
      fail("update-pair: $name is not driver-home in the run's folder");
    }
  }
}

void main() {
  refuseUnlessHomeIsTheRuns(Platform.environment);
  test("N-1's updater installs N over the installed app", () async {
    final install = _env('UPDATE_PAIR_INSTALL');
    final running = _env('UPDATE_PAIR_RUNNING');
    final expected = _env('UPDATE_PAIR_EXPECTED');
    final pid = int.parse(_env('UPDATE_PAIR_PID'));
    final UpdateSignatureCheck? verify;
    if (Platform.isWindows) {
      final runningExe = _env('UPDATE_PAIR_RUNNING_EXE');
      verify = (staged, {launcher, required version}) => verifyWindowsUpdate(
        stagedFolder: staged,
        stagedLauncher: launcher!,
        runningExe: runningExe,
        version: version,
      );
    } else if (Platform.isMacOS) {
      verify = (staged, {launcher, required version}) =>
          verifyMacUpdate(stagedBundle: staged, runningBundle: install);
    } else {
      verify = null;
    }
    final environment = _appEnvironment();
    Future<void> start(String executable, List<String> arguments) =>
        Process.start(
          executable,
          arguments,
          mode: ProcessStartMode.detached,
          environment: environment,
          includeParentEnvironment: false,
        ).then((_) {});
    final updater = DesktopUpdater(
      metadataUrl: _env('UPDATE_PAIR_METADATA'),
      releaseMode: true,
      architecture: _env('UPDATE_PAIR_ARCH'),
      windowsInstallRoot: Platform.isWindows ? install : null,
      // N-1's _defaultLaunchDetached: a login shell, bash on Linux.
      launchDetached: (command) => start(
        Platform.isLinux ? '/bin/bash' : '/bin/zsh',
        ['-l', '-c', command],
      ),
      startDetached: start,
      verifySignature: verify,
      tauriPublicKey: Platform.isLinux
          ? _env('UPDATE_PAIR_TAURI_KEY')
          : tauriUpdatePublicKey,
    );

    final check = await updater.check(currentVersion: running);
    final offer = check.update;
    expect(
      offer?.version,
      expected,
      reason: 'update-pair: N-1 found ${check.status.name}, not $expected',
    );
    print('update-pair: N-1 ($running) found ${offer!.version}');

    final staged = await updater.downloadAndStage(offer);
    expect(
      staged,
      isNotNull,
      reason:
          'update-pair: N-1 could not download, verify and stage '
          '$expected (its lines above say why)',
    );
    print('update-pair: N-1 staged ${staged!.version}');

    final applied = await updater.applyStaged(
      staged,
      selfPid: pid,
      runningBundlePath: Platform.isWindows ? null : install,
    );
    expect(
      applied,
      isTrue,
      reason: 'update-pair: N-1 did not hand $expected to its swap',
    );
    print('update-pair: N-1 handed $expected to its swap; it waits for $pid');
  }, timeout: const Timeout(Duration(minutes: 5)));
}
