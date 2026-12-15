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

  /// True once [path] is gone, within [limit].
  Future<bool> waitGone(String path, Duration limit);

  /// Throws [MoveFailed].
  void rename(String from, String to);

  /// Throws [MoveFailed].
  Future<void> trash(String path);

  /// Runs [script] with `/bin/sh`, outliving this app.
  Future<void> startHelper(String script);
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

  Future<void> remember(String from, String version) =>
      _store.write(jsonEncode({'from': from, 'version': version}));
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
  }) : _record = MoveRecord(record);

  final MoveHost host;
  final MoveRecord _record;
  final int pid;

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
        await host.startHelper(
          _macHelper(open: target, rollback: _open(running)),
        );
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
    await host.startHelper(
      _macHelper(
        open: target,
        rollback:
            "/bin/mv ${_quote(target)} ${_quote(running)} && "
            '${_open(running)}',
        after: '$_lsregister -u ${_quote(running)} >/dev/null 2>&1',
      ),
    );
    log('moving $legacyMacBundle to $timMacBundle');
    return true;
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
    await host.startHelper(
      [
        'while kill -0 $pid 2>/dev/null; do sleep 0.2; done',
        start(target),
        ..._untilRunning(
          'pgrep -f ${_quote(_pattern(target))}',
          'mv ${_quote(target)} ${_quote(appImage)} && ${start(appImage)}',
          sleep: 'sleep',
        ),
      ].join('\n'),
    );
    log('moving $name to $newName');
    return true;
  }

  /// The checks before a move from [from]: the old updater done, and this
  /// version not tried yet (then recorded), with a folder this app can write.
  Future<bool> _ready(String from, String version) async {
    final backup = '$from.prev';
    if (host.exists(backup) &&
        !await host.waitGone(backup, previousBackupWait)) {
      log("the update's backup is still there; moving on a later start");
      return false;
    }
    if (await _record.tried(from, version)) {
      log('already tried moving for $version; staying');
      return false;
    }
    await _record.remember(from, version);
    if (!host.canWriteIn(_posix.dirname(from))) {
      log('cannot write in its folder; staying');
      return false;
    }
    return true;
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

  /// A Harness.app beside this Tim.app that a move left, ours and not newer.
  Future<void> _trashLegacyBeside(String running) async {
    final legacy = _posix.join(_posix.dirname(running), legacyMacBundle);
    if (!host.exists(legacy)) return;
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
}

/// macOS and Linux paths, whichever host the tests run on.
final _posix = p.posix;

const _lsregister =
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/'
    'LaunchServices.framework/Support/lsregister';

String _open(String app) => '/usr/bin/open -n ${_quote(app)}';

/// Waits up to 10 s for [check] to find the new copy running; [rollback]
/// otherwise.
List<String> _untilRunning(
  String check,
  String rollback, {
  required String sleep,
}) => [
  'tries=0',
  'until $check >/dev/null; do',
  r'  tries=$((tries + 1))',
  r'  if [ "$tries" -ge 50 ]; then',
  '    $rollback',
  '    exit 0',
  '  fi',
  '  $sleep 0.2',
  'done',
];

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
  Future<void> startHelper(String script) async {
    await Process.start('/bin/sh', [
      '-c',
      script,
    ], mode: ProcessStartMode.detached);
  }
}

/// Before the first frame of a release build on macOS or Linux: moves an
/// install from before the app was Tim, and quits this process when it does.
Future<void> moveInstallBeforeFirstFrame() async {
  if (kIsWeb || !kReleaseMode || kUnderTest) return;
  if (!RuntimePlatform.isMacOS && !RuntimePlatform.isLinux) return;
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
      quitting =
          running != null && await move.mac(running: running, version: version);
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
}
