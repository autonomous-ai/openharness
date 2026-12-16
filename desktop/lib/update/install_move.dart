import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;

import '../core/app_version.dart';
import '../core/runtime_platform.dart';
import '../core/snapshot_store.dart';
import '../core/test_run.dart';
import '../logging/app_log.dart';
import 'desktop_updater.dart' show currentBundlePath;
import 'helper_script.dart';

/// An install from before the app was Tim moves to Tim's name in place
/// (#5407): `Harness.app` becomes `Tim.app` in the same folder, and a
/// `Harness*.AppImage` becomes `Tim*.AppImage`. Windows moves in its launcher
/// (pty/src/desktop/legacy.rs), handed over by `windows_self_install.dart`.
///
/// The old updaters cannot rename anything: they put the new version where
/// the old one was, still Harness-named, relaunch it and check, a few seconds
/// later, that it runs from that path (desktop_updater.dart's helper), keeping
/// a `<path>.prev` backup until then. So this version, started from the old
/// name, waits for that backup to go, renames itself, and quits; a helper
/// opens the renamed copy once this process has gone, and renames it back and
/// opens it where it was if it does not start. A rename keeps the bundle and
/// its id, so the Dock item, a login item and the macOS permissions follow.
///
/// One attempt per version and install ([MoveRecord]): a move that fails
/// leaves the app running where it is, says why in the log, and is tried
/// again by the next version.
const legacyMacBundle = 'Harness.app';
const timMacBundle = 'Tim.app';
const _legacyPrefix = 'Harness';
const _timPrefix = 'Tim';

/// How long a start waits for the old updater's helper to remove its backup.
/// It does so about 3 s after it relaunched this app.
const previousBackupWait = Duration(seconds: 20);

/// A backup younger than this is the one the update that started this app
/// made; an older one, a failed update's leftover, is not waited for. By the
/// next start a backup is this old, so a wait is never repeated.
const freshBackup = Duration(minutes: 2);

/// What the move found wrong; its message goes to the log.
class MoveFailed implements Exception {
  const MoveFailed(this.message);
  final String message;
  @override
  String toString() => message;
}

/// A macOS bundle's identifier and its version, `<short>+<build>`.
@immutable
class BundleFacts {
  const BundleFacts(this.id, this.version);
  final String id;
  final String version;
}

/// What the move asks of the computer.
abstract interface class MoveHost {
  bool exists(String path);

  /// Whether this app can create and rename entries in [folder].
  bool canWriteIn(String folder);

  /// Null when [app] has no readable Info.plist.
  Future<BundleFacts?> bundle(String app);

  /// How long ago [path] last changed (a rename counts); null when it is not
  /// there.
  Duration? age(String path);

  /// True once [path] is gone, within [limit].
  Future<bool> waitGone(String path, Duration limit);

  /// Throws [MoveFailed].
  void rename(String from, String to);

  /// Throws [MoveFailed].
  Future<void> trash(String path);

  /// Runs [script] with `/bin/sh`, outliving this app. Throws [MoveFailed].
  Future<void> startHelper(String script);

  /// The bundles of the other apps open with this app's identifier, whatever
  /// their name: never this process. macOS.
  Future<List<String>> othersOpen();

  /// Asks the app open from [app] to quit, as its Quit menu item does: it may
  /// ask the person first, and it is never forced. macOS.
  Future<void> quit(String app);

  /// Completes once no app is open from [app]. macOS.
  Future<void> waitQuit(String app);
}

/// A Harness.app from before the app was Tim, open when Tim started (#5407).
/// Until it quits, the daemon, the terminals and the tabs are its own.
class LegacyAppOpen {
  const LegacyAppOpen({required this.quit, required this.gone});

  /// Asks it to quit; it may ask the person first.
  final Future<void> Function() quit;

  /// Completes once it has quit and the move that waited for it is done;
  /// never with an error.
  final Future<void> gone;
}

/// The last install and version a move was tried for: one attempt each.
class MoveRecord {
  MoveRecord(this._store);
  final SnapshotStore _store;

  Future<bool> tried(String from, String version) async {
    try {
      final json = jsonDecode(await _store.read() ?? 'null');
      return json is Map && json['from'] == from && json['version'] == version;
    } on FormatException {
      return false;
    }
  }

  /// Records the attempt, and reads it back: a store that could not write it
  /// says nothing, and an attempt nobody remembers would repeat at every
  /// start. False then, and the move is not made.
  Future<bool> remember(String from, String version) async {
    await _store.write(jsonEncode({'from': from, 'version': version}));
    return tried(from, version);
  }
}

/// `1.2.59+412` against `1.2.60+1`: their numbers in order, a longer one
/// after its prefix.
int compareBundleVersions(String a, String b) {
  List<int> numbers(String version) =>
      RegExp(r'\d+')
          .allMatches(version)
          .map((match) => int.parse(match[0]!))
          .toList();
  final x = numbers(a);
  final y = numbers(b);
  for (var i = 0; i < x.length && i < y.length; i++) {
    if (x[i] != y[i]) return x[i].compareTo(y[i]);
  }
  return x.length.compareTo(y.length);
}

class InstallMove {
  InstallMove({
    required this.host,
    required SnapshotStore record,
    required this.pid,
    required this.log,
    this.settleSeconds = 3,
  }) : _record = MoveRecord(record);

  final MoveHost host;
  final MoveRecord _record;
  final int pid;

  /// How long after opening the renamed copy the helper checks it still runs.
  final int settleSeconds;

  /// One line per outcome. Never a folder: it can hold the person's name.
  final void Function(String line) log;

  /// From [running] (a bundle's path): true when this app must quit now,
  /// for the helper to open Tim from its new place.
  Future<bool> mac({required String running, required String version}) async {
    final folder = _posix.dirname(running);
    final name = _posix.basename(running);
    if (name == timMacBundle) {
      await _trashLegacyBeside(running);
      return false;
    }
    if (name != legacyMacBundle) return false;
    final target = _posix.join(folder, timMacBundle);
    // Not while another copy of ours is open: an open Tim.app would go to the
    // Trash, or a Tim would open beside an app still at work (#5407). Before
    // the attempt is recorded, so the next start tries again.
    if ((await host.othersOpen()).isNotEmpty) {
      log('another copy is open; staying');
      return false;
    }
    if (!await _ready(running, version)) return false;
    if (host.exists(target)) {
      final theirs = await host.bundle(target);
      final ours = await host.bundle(running);
      if (theirs == null || ours == null || theirs.id != ours.id) {
        log('another app is called $timMacBundle here; staying');
        return false;
      }
      if (compareBundleVersions(theirs.version, ours.version) >= 0) {
        // That Tim takes this copy to the Trash once it runs from there.
        if (!await _helped(
          _macHelper(open: target, rollback: _open(running)),
        )) {
          return false;
        }
        log('opening the $timMacBundle beside this older $legacyMacBundle');
        return true;
      }
      try {
        await host.trash(target);
      } on MoveFailed catch (error) {
        log('could not move the older $timMacBundle to the Trash: $error');
        return false;
      }
      log('moved the older $timMacBundle to the Trash');
    }
    if (!_renamed(running, target)) return false;
    final helper = _macHelper(
      open: target,
      rollback:
          "/bin/mv ${_quote(target)} ${_quote(running)} && "
          '${_open(running)}',
      after: '$_lsregister -u ${_quote(running)} >/dev/null 2>&1',
    );
    if (!await _helped(helper, renamed: (running, target))) return false;
    log('moving $legacyMacBundle to $timMacBundle');
    return true;
  }

  /// From Tim.app [running]: every Harness.app still open, wherever it is,
  /// or null when none is (#5407). Tim opened beside an open Harness took
  /// over its daemon and sent it to the Trash, and every agent's terminal
  /// ended a minute later: one app owns the state at a time. Once they have
  /// quit, the move beside Tim goes on as at any start.
  Future<LegacyAppOpen?> legacyOpen({
    required String running,
    required String version,
  }) async {
    if (_posix.basename(running) != timMacBundle) return null;
    final open = [
      for (final app in await host.othersOpen())
        if (_posix.basename(app) == legacyMacBundle) app,
    ];
    if (open.isEmpty) return null;
    log('$legacyMacBundle is open; waiting for it to quit');
    Future<void> gone() async {
      try {
        for (final app in open) {
          await host.waitQuit(app);
        }
        log('$legacyMacBundle quit');
        await mac(running: running, version: version);
      } catch (error) {
        // The launch goes on: a move is never worth failing a start over.
        log('the wait for $legacyMacBundle failed: ${error.runtimeType}');
      }
    }

    return LegacyAppOpen(
      quit: () async {
        for (final app in open) {
          await host.quit(app);
        }
      },
      gone: gone(),
    );
  }

  /// From [appImage] (`$APPIMAGE`): true when this app must quit now.
  Future<bool> linux({
    required String appImage,
    required String version,
  }) async {
    final name = _posix.basename(appImage);
    if (!name.startsWith(_legacyPrefix) || !name.endsWith('.AppImage')) {
      return false;
    }
    final newName = '$_timPrefix${name.substring(_legacyPrefix.length)}';
    final target = _posix.join(_posix.dirname(appImage), newName);
    if (!await _ready(appImage, version)) return false;
    if (host.exists(target)) {
      log('$newName is already there; staying');
      return false;
    }
    if (!_renamed(appImage, target)) return false;
    String start(String path) => 'nohup ${_quote(path)} >/dev/null 2>&1 &';
    final helper = [
      'while kill -0 $pid 2>/dev/null; do sleep 0.2; done',
      start(target),
      ..._untilRunning(
        'pgrep -f ${_quote(_pattern(target))}',
        'mv ${_quote(target)} ${_quote(appImage)} && ${start(appImage)}',
        sleep: 'sleep',
      ),
    ].join('\n');
    if (!await _helped(helper, renamed: (appImage, target))) return false;
    log('moving $name to $newName');
    return true;
  }

  /// The checks before a move from [from]: this version not tried yet, the
  /// old updater done with a backup it has just made, and the attempt
  /// recorded, with a folder this app can write.
  Future<bool> _ready(String from, String version) async {
    if (await _record.tried(from, version)) {
      log('already tried moving for $version; staying');
      return false;
    }
    // Only a backup this update made: one a failed update left long ago is
    // never removed, and waiting for it would hold every start.
    final backup = '$from.prev';
    final age = host.age(backup);
    if (age != null &&
        age < freshBackup &&
        !await host.waitGone(backup, previousBackupWait)) {
      log("the update's backup is still there; moving on a later start");
      return false;
    }
    if (!await _record.remember(from, version)) {
      log('could not record the attempt; staying');
      return false;
    }
    if (!host.canWriteIn(_posix.dirname(from))) {
      log('cannot write in its folder; staying');
      return false;
    }
    return true;
  }

  /// Whether the helper that opens the moved copy started. When it did not,
  /// the rename it was to follow is undone: the app goes on running from
  /// where it was, never from a renamed copy nothing will relaunch.
  Future<bool> _helped(String helper, {(String, String)? renamed}) async {
    try {
      await host.startHelper(helper);
      return true;
    } on MoveFailed catch (error) {
      log('could not start the helper: $error; staying');
      if (renamed case (final from, final to)) {
        try {
          host.rename(to, from);
        } on MoveFailed catch (error) {
          log('could not undo the rename: $error');
        }
      }
      return false;
    }
  }

  bool _renamed(String from, String to) {
    try {
      host.rename(from, to);
      return true;
    } on MoveFailed catch (error) {
      log('could not rename ${_posix.basename(from)}: $error; staying');
      return false;
    }
  }

  /// A Harness.app beside this Tim.app that a move left, ours, not newer and
  /// not open: an open one is moved out from under its own process (#5407).
  Future<void> _trashLegacyBeside(String running) async {
    final legacy = _posix.join(_posix.dirname(running), legacyMacBundle);
    if (!host.exists(legacy)) return;
    if ((await host.othersOpen()).contains(legacy)) {
      log('$legacyMacBundle is open; keeping it');
      return;
    }
    final theirs = await host.bundle(legacy);
    final ours = await host.bundle(running);
    if (theirs == null ||
        ours == null ||
        theirs.id != ours.id ||
        compareBundleVersions(theirs.version, ours.version) > 0) {
      return;
    }
    try {
      await host.trash(legacy);
      log('moved $legacyMacBundle beside $timMacBundle to the Trash');
    } on MoveFailed catch (error) {
      log('could not move $legacyMacBundle to the Trash: $error');
    }
  }

  String _macHelper({
    required String open,
    required String rollback,
    String? after,
  }) => [
    'while /bin/kill -0 $pid 2>/dev/null; do /bin/sleep 0.2; done',
    '$_lsregister -f ${_quote(open)} >/dev/null 2>&1',
    _open(open),
    ..._untilRunning(
      '/usr/bin/pgrep -f ${_quote('${_pattern(open)}/Contents/MacOS/')}',
      rollback,
      sleep: '/bin/sleep',
    ),
    ?after,
  ].join('\n');

  /// [rollback] unless [check] still finds the new copy running
  /// [settleSeconds] after it was opened: one that ends at once, or crashes
  /// while starting, is not running then. The old updater's helper judges a
  /// relaunch the same way.
  List<String> _untilRunning(
    String check,
    String rollback, {
    required String sleep,
  }) => [
    '$sleep $settleSeconds',
    'if ! $check >/dev/null; then',
    '  $rollback',
    '  exit 0',
    'fi',
  ];
}

/// macOS and Linux paths, whichever host the tests run on.
final _posix = p.posix;

const _lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/'
    'LaunchServices.framework/Support/lsregister';

String _open(String app) => '/usr/bin/open -n ${_quote(app)}';

String _quote(String value) => "'${value.replaceAll("'", "'\\''")}'";

/// [path] as an extended regular expression matching itself (pgrep -f).
String _pattern(String path) =>
    path.replaceAllMapped(RegExp(r'[\\^$.|?*+()\[\]{}]'), (m) => '\\${m[0]}');

/// This computer.
class IoMoveHost implements MoveHost {
  static const _channel = MethodChannel('harness/install_move');

  @override
  bool exists(String path) =>
      FileSystemEntity.typeSync(path, followLinks: false) !=
      FileSystemEntityType.notFound;

  @override
  bool canWriteIn(String folder) {
    try {
      Directory(folder).createTempSync('.tim-move-').deleteSync();
      return true;
    } on FileSystemException {
      return false;
    }
  }

  @override
  Future<BundleFacts?> bundle(String app) async {
    Future<String?> read(String key) async {
      final result = await Process.run('/usr/bin/plutil', [
        '-extract',
        key,
        'raw',
        p.join(app, 'Contents', 'Info.plist'),
      ]);
      return result.exitCode == 0 ? (result.stdout as String).trim() : null;
    }

    final id = await read('CFBundleIdentifier');
    final short = await read('CFBundleShortVersionString');
    if (id == null || short == null) return null;
    return BundleFacts(id, '$short+${await read('CFBundleVersion') ?? '0'}');
  }

  @override
  Future<bool> waitGone(String path, Duration limit) async {
    if (!exists(path)) return true;
    final gone = Completer<bool>();
    // The folder's events, not a poll: the backup's removal is one of them.
    final watch = Directory(p.dirname(path)).watch().listen((_) {
      if (!exists(path) && !gone.isCompleted) gone.complete(true);
    }, onError: (_) {});
    try {
      if (!exists(path)) return true;
      return await gone.future.timeout(limit, onTimeout: () => !exists(path));
    } finally {
      await watch.cancel();
    }
  }

  @override
  void rename(String from, String to) {
    try {
      if (FileSystemEntity.isDirectorySync(from)) {
        Directory(from).renameSync(to);
      } else {
        File(from).renameSync(to);
      }
    } on FileSystemException catch (error) {
      throw MoveFailed(error.osError?.message ?? error.message);
    }
  }

  @override
  Future<void> trash(String path) async {
    try {
      await _channel.invokeMethod<void>('trash', path);
    } on PlatformException catch (error) {
      throw MoveFailed(error.message ?? error.code);
    }
  }

  @override
  Future<List<String>> othersOpen() async => [
    for (final app
        in await _channel.invokeListMethod<String>('othersOpen') ?? const [])
      p.posix.normalize(app),
  ];

  @override
  Future<void> quit(String app) => _channel.invokeMethod<void>('quit', app);

  @override
  Future<void> waitQuit(String app) =>
      _channel.invokeMethod<void>('waitQuit', app);

  @override
  Duration? age(String path) {
    final stat = FileStat.statSync(path);
    if (stat.type == FileSystemEntityType.notFound) return null;
    // `changed` is the inode's change time, which a rename sets (APFS and
    // Linux's file systems alike): when the updater made the backup.
    return DateTime.now().difference(stat.changed);
  }

  @override
  Future<void> startHelper(String script) async {
    try {
      final command = helperCommand(script);
      await Process.start(
        command.first,
        command.sublist(1),
        mode: ProcessStartMode.detached,
      );
    } on FileSystemException catch (error) {
      throw MoveFailed(error.osError?.message ?? error.message);
    } on ProcessException catch (error) {
      throw MoveFailed(error.message);
    }
  }

  /// The command that runs [script] (helper_script.dart).
  @visibleForTesting
  static List<String> helperCommand(String script) =>
      helperScriptCommand(script);
}

/// Before the first frame of a release build on macOS or Linux: moves an
/// install from before the app was Tim, and quits this process when it does.
/// A Harness.app still open is returned instead, for the launch to wait on.
Future<LegacyAppOpen?> moveInstallBeforeFirstFrame() async {
  if (kIsWeb || !kReleaseMode || kUnderTest) return null;
  if (!RuntimePlatform.isMacOS && !RuntimePlatform.isLinux) return null;
  try {
    final move = InstallMove(
      host: IoMoveHost(),
      record: FileSnapshotStore('install-move'),
      pid: pid,
      log: (line) => appLog.info('update', 'install move: $line'),
    );
    final version = await runningAppVersion();
    final bool quitting;
    if (RuntimePlatform.isMacOS) {
      final running = currentBundlePath(isLinux: false, isWindows: false);
      if (running == null) return null;
      final open = await move.legacyOpen(running: running, version: version);
      if (open != null) return open;
      quitting = await move.mac(running: running, version: version);
    } else {
      final appImage = RuntimePlatform.environment['APPIMAGE'];
      quitting =
          appImage != null &&
          appImage.isNotEmpty &&
          await move.linux(appImage: appImage, version: version);
    }
    if (quitting) {
      flushAppLog(durable: true);
      exit(0);
    }
  } catch (error) {
    // A move is never worth failing a start over.
    appLog.warn('update', 'install move failed: ${error.runtimeType}');
  }
  return null;
}
