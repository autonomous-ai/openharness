import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;

import '../core/runtime_platform.dart';
import '../core/snapshot_store.dart';
import '../logging/app_log.dart';
import '../update/install_move.dart' show MoveRecord;
import '../update/started_marker.dart' show startedMarkerName;
import '../update/windows_update_swap.dart';
import 'windows_user_program_files_native.dart'
    if (dart.library.js_interop) 'windows_user_program_files_web.dart'
    as known_folder;

/// The result of checking a packaged Windows app's launch folder.
sealed class SelfInstallOutcome {
  const SelfInstallOutcome();

  static const alreadyInstalled = AlreadyInstalled();
  static const relaunching = Relaunching();
  const factory SelfInstallOutcome.failed(String message) = SelfInstallFailed;
}

final class AlreadyInstalled extends SelfInstallOutcome {
  const AlreadyInstalled();
}

final class Relaunching extends SelfInstallOutcome {
  const Relaunching();
}

final class SelfInstallFailed extends SelfInstallOutcome {
  const SelfInstallFailed(this.message);
  final String message;
}

/// Hands a packaged copy opened from an extracted zip to its own launcher
/// (`Tim.exe`, or `Harness.exe` in a package from before the app was Tim).
/// The launcher waits for this app to exit before installing and opening the
/// installed copy. An installed copy schedules C4.5's conservative cleanup.
///
/// An install from before the app was Tim, `Programs\Harness`, hands itself
/// over the same way, once per version ([MoveRecord]): its launcher installs
/// it as `Programs\Tim` and removes it once Tim has started from there
/// (pty/src/desktop/legacy.rs). A move that failed leaves it running where it
/// is, and the next version tries again.
class WindowsSelfInstall {
  WindowsSelfInstall({
    bool? isWindows,
    bool? releaseMode,
    String? executablePath,
    String? installRoot,
    Map<String, String>? environment,
    int? pid,
    Future<void> Function(String executable, List<String> arguments)? start,
    Future<void> Function(String installRoot)? cleanUp,
    SnapshotStore? moves,
  }) : _movesStore = moves,
       _isWindows = isWindows ?? RuntimePlatform.isWindows,
       _releaseMode = releaseMode ?? kReleaseMode,
       // Keep the public fixture parameter names from the C4.6 contract.
       // ignore: prefer_initializing_formals
       _executablePath = executablePath,
       // ignore: prefer_initializing_formals
       _installRoot = installRoot,
       // ignore: prefer_initializing_formals
       _environment = environment,
       // ignore: prefer_initializing_formals
       _pid = pid,
       _start = start ?? _startDetached,
       _cleanUp = cleanUp ?? _cleanUpInBackground;

  final bool _isWindows;
  final bool _releaseMode;
  final String? _executablePath;
  final String? _installRoot;
  final Map<String, String>? _environment;
  final int? _pid;
  final Future<void> Function(String, List<String>) _start;
  final Future<void> Function(String) _cleanUp;
  final SnapshotStore? _movesStore;

  /// Read only by a legacy install: nothing else touches `~/.harness` here.
  late final _moves = MoveRecord(
    _movesStore ?? FileSnapshotStore('install-move'),
  );

  @visibleForTesting
  Future<void>? lastCleanUp;

  static Future<void> _startDetached(String executable, List<String> args) =>
      Process.start(
        executable,
        args,
        mode: ProcessStartMode.detached,
      ).then((_) {});

  // Constructing the swap takes a shallow snapshot synchronously. This call
  // happens before update polling can stage a new owned attempt.
  static Future<void> _cleanUpInBackground(String root) =>
      WindowsUpdateSwap(installRoot: root).cleanUp();

  /// Uses the launcher's override or FOLDERID_UserProgramFiles + Tim.
  String? installRoot() {
    if (_installRoot != null) {
      return _installRoot;
    }
    final override =
        (_environment ??
        RuntimePlatform.environment)['HARNESS_DESKTOP_INSTALL_ROOT'];
    if (override != null && override.isNotEmpty) {
      return override;
    }
    final programs = userProgramFilesFolder();
    return programs == null ? null : p.join(programs, windowsInstallFolder);
  }

  /// The install from before the app was Tim, beside a `Tim` install, as the
  /// launcher finds it (pty/src/desktop/mod.rs, `Paths::legacy`).
  String? legacyRoot() {
    final install = installRoot();
    if (install == null ||
        p.basename(install).toLowerCase() !=
            windowsInstallFolder.toLowerCase()) {
      return null;
    }
    return p.join(p.dirname(install), legacyWindowsInstallFolder);
  }

  Future<SelfInstallOutcome> ensureInstalled() async {
    if (!_isWindows || !_releaseMode) {
      return SelfInstallOutcome.alreadyInstalled;
    }
    try {
      final exe = _executablePath ?? RuntimePlatform.resolvedExecutable;
      final here = layoutRootOf(exe);
      if (here == null) {
        return SelfInstallOutcome.alreadyInstalled;
      }
      // The geometry identifies a packaged copy. Its pointer must also be
      // readable before asking the launcher to install it.
      if (readPointer(p.join(here, 'current')) == null) {
        return const SelfInstallOutcome.failed(
          'This copy of Tim has no readable current version, so it cannot install itself. Download Tim again.',
        );
      }
      final install = installRoot();
      if (install == null) {
        return const SelfInstallOutcome.failed(
          'Tim could not find where Windows keeps your programs, so it is running from this folder.',
        );
      }
      final names = windowsLauncherNamesIn(here);
      final launcher = p.join(here, names.launcher);
      if (!File(launcher).existsSync()) {
        return SelfInstallOutcome.failed(
          'This copy of Tim has no ${names.launcher} beside its app folder, so it cannot install itself. Download Tim again.',
        );
      }
      final legacy = legacyRoot();
      final moving = legacy != null && sameFolder(here, legacy);
      if (sameFolder(here, install) || (moving && !await _firstMoveOf(here))) {
        return _installedAt(here);
      }
      try {
        await _start(launcher, ['--install', '--wait-pid', '${_pid ?? pid}']);
        // A detached spawn proves only that the launcher started. Its later
        // install failures are explained by its own message box and log.
        return SelfInstallOutcome.relaunching;
      } catch (error) {
        if (moving) {
          // The legacy install still works, updates included: it stays.
          appLog.warn('setup', 'install move: its launcher did not start');
          return _installedAt(here);
        }
        return SelfInstallOutcome.failed(
          'Tim could not start its installer ($error), so it is running from this folder.',
        );
      }
    } catch (error) {
      return SelfInstallOutcome.failed(
        'Tim could not check this copy for installation ($error), so it is running from this folder.',
      );
    }
  }

  /// An installed copy at [here]: its update cleanup goes on in the
  /// background.
  SelfInstallOutcome _installedAt(String here) {
    try {
      lastCleanUp = _cleanUp(here).catchError((Object error) {
        debugPrint('WindowsSelfInstall: cleanup failed: $error');
      });
    } catch (error) {
      debugPrint('WindowsSelfInstall: cleanup failed: $error');
    }
    return SelfInstallOutcome.alreadyInstalled;
  }

  /// Once this copy, in the Tim install, has drawn its first window: a legacy
  /// install still beside it is finished with by the Tim launcher
  /// (`Tim.exe --finish-move`, pty/src/desktop/legacy.rs), which switches the
  /// Start Menu shortcut, `harness://` and Settings ▸ Apps to Tim and removes
  /// the legacy folder. Every start tries again while the folder is there.
  /// True when the launcher was started.
  Future<bool> finishMove() async {
    if (!_isWindows || !_releaseMode) return false;
    try {
      final exe = _executablePath ?? RuntimePlatform.resolvedExecutable;
      final here = layoutRootOf(exe);
      final install = installRoot();
      final legacy = legacyRoot();
      if (here == null ||
          install == null ||
          legacy == null ||
          !sameFolder(here, install)) {
        return false;
      }
      // A legacy install, or what is left of one whose removal began
      // (`legacy-removal`, legacy.rs): one stopped by a file still open is
      // tried again.
      final removing =
          File(p.join(here, legacyRemovalRecord)).existsSync() &&
          Directory(legacy).existsSync();
      if (!removing &&
          !File(p.join(legacy, legacyWindowsLauncher)).existsSync()) {
        return false;
      }
      final version = readPointer(p.join(here, 'current'));
      if (version == null ||
          !File(p.join(here, 'app', version, startedMarkerName)).existsSync()) {
        return false;
      }
      await _start(p.join(here, windowsLauncherNamesIn(here).launcher), [
        '--finish-move',
      ]);
      return true;
    } catch (error) {
      appLog.warn(
        'setup',
        'install move: could not finish (${error.runtimeType})',
      );
      return false;
    }
  }

  /// Whether the legacy install at [here] has not tried to move for its
  /// version yet; then it is recorded as tried. An attempt that cannot be
  /// recorded is not made: nothing would stop it repeating at every start.
  Future<bool> _firstMoveOf(String here) async {
    final version = readPointer(p.join(here, 'current'))!;
    if (await _moves.tried(here, version)) {
      appLog.info('setup', 'install move: already tried for $version; staying');
      return false;
    }
    if (!await _moves.remember(here, version)) {
      appLog.warn(
        'setup',
        'install move: could not record the attempt; staying',
      );
      return false;
    }
    appLog.info('setup', 'install move: handing over to its launcher');
    return true;
  }
}

/// The launcher of an install from before the app was Tim.
const legacyWindowsLauncher = 'Harness.exe';

/// What the Tim install holds while the legacy folder's removal is under way
/// (pty/src/desktop/legacy.rs, `REMOVING`).
const legacyRemovalRecord = 'legacy-removal';

/// The install folder under the user's programs, and the one an install from
/// before the app was Tim has (pty/src/desktop/mod.rs, `NAMES.folder` and
/// `LEGACY.folder`).
const windowsInstallFolder = 'Tim';
const legacyWindowsInstallFolder = 'Harness';

/// Root of an executable shaped like root/app/version/harness-desktop.exe.
/// A non-layout development build returns null; pointer validity is checked by
/// [WindowsSelfInstall.ensureInstalled] so a broken package reports a failure.
String? layoutRootOf(String executable) {
  if (p.basename(executable).toLowerCase() != WindowsUpdateSwap.appExe) {
    return null;
  }
  final app = p.dirname(p.dirname(executable));
  if (p.basename(app).toLowerCase() != 'app') {
    return null;
  }
  return p.dirname(app);
}

/// Compares existing paths by native identity, then Windows-style spelling.
bool sameFolder(String a, String b) {
  String plain(String path) {
    var resolved = path;
    try {
      resolved = Directory(path).resolveSymbolicLinksSync();
    } on FileSystemException {
      // A test override or not-yet-created install is compared as written.
    }
    const extendedPrefix = '\\\\?\\';
    if (resolved.startsWith(extendedPrefix)) {
      resolved = resolved.substring(extendedPrefix.length);
      if (resolved.toLowerCase().startsWith('unc\\')) {
        resolved = '\\\\${resolved.substring(4)}';
      }
    }
    final windows =
        RegExp(r'^[a-zA-Z]:[\\/]').hasMatch(resolved) ||
        resolved.startsWith('\\\\');
    final normalized = windows
        ? p.windows.normalize(resolved)
        : p.normalize(resolved);
    return normalized.replaceAll(RegExp(r'[\\/]+$'), '').toLowerCase();
  }

  return plain(a) == plain(b);
}

/// FOLDERID_UserProgramFiles, or null off Windows or if the shell cannot
/// resolve it. The lookup does not create a directory.
String? userProgramFilesFolder() =>
    RuntimePlatform.isWindows ? known_folder.userProgramFilesFolder() : null;
