import 'home_dir.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:path/path.dart' as p;

import 'harness_home.dart';
import 'host_platform.dart';
import 'posix_file_mode.dart';
import 'test_run.dart';
import 'viewer_mode.dart';
import 'local_key_value_store.dart';

/// Versioned Harness desktop state stored under the user's Harness home.
///
/// The file contains credentials and E2EE key material. Its parent directory
/// is private to the current user and every file created here is mode 0600 on
/// POSIX platforms. Values are never logged.
class HarnessFileStore implements BatchLocalKeyValueStore {
  static const schemaVersion = 1;
  // Separate from production; the CLI still owns shared authentication and links.
  //
  // A viewer build is a different product holding a different session — its own
  // SSO tokens and its own E2EE identity — so it lives BESIDE the desktop one
  // rather than in it. On a Mac, where the viewer path is developed with
  // `--dart-define=HARNESS_VIEWER_MODE=true`, the two would otherwise overwrite
  // each other's state.
  static final HarnessEntry _ownEntry = kViewerMode
      ? HarnessEntry.viewerApp
      : HarnessEntry.desktopApp;
  static const fileName = 'state.json';
  static const lockFileName = 'state.lock';

  static final HarnessFileStore shared = HarnessFileStore();
  static final Map<String, Future<void>> _pathTails = {};

  /// Starts `/bin/chmod` where libc's is not bound ([PosixFileMode.supported]
  /// is false). A test replaces it to prove macOS and Linux start none.
  @visibleForTesting
  static Future<ProcessResult> Function(String executable, List<String> args)
  runProcess = Process.run;

  /// What names the person's folders a store refuses under `flutter test`: this
  /// process's own environment, which a test home never changes. A test hands
  /// in stand-ins to prove the refusal.
  @visibleForTesting
  static Map<String, String> realEnvironment = Platform.environment;

  final Directory directory;

  HarnessFileStore({Directory? directory})
    : directory = directory ?? Directory(defaultDirectoryPath());

  /// [entry] names the sibling under `~/.harness`; it defaults to this store's own.
  /// [look] is for tests: Harness's folders are found by it, by this computer's
  /// look at [environment] by default.
  static String defaultDirectoryPath({
    Map<String, String>? environment,
    HarnessEntry? entry,
    HomeLook? look,
  }) {
    final home = maybeHomeDir(environment: environment);
    if (home == null) {
      throw StateError('Could not resolve the current user home directory');
    }
    return HarnessHome.of(
      home,
      join: _join,
      look: look ?? platformHomeLook(environment: environment),
    ).path(entry ?? _ownEntry);
  }

  File get stateFile => File(_join(directory.path, fileName));
  File get _lockFile => File(_join(directory.path, lockFileName));

  @override
  Future<String?> read(String key) =>
      _serialized(() async => (await _readDocument())[key]);

  /// One lock and document read for related preferences. The snapshot is scoped
  /// to this call: later reads still observe intervening writes, including
  /// writes from another store or process. Unrequested credentials never leave
  /// this operation.
  @override
  Future<Map<String, String?>> readMany(Iterable<String> keys) {
    final requested = keys.toSet();
    if (requested.isEmpty) return Future.value(const <String, String?>{});
    return _serialized(() async {
      final values = await _readDocument();
      return {for (final key in requested) key: values[key]};
    });
  }

  /// The keys the document holds, without their values.
  Future<Set<String>> keys() =>
      _serialized(() async => (await _readDocument()).keys.toSet());

  @override
  Future<void> write(String key, String value) => _serialized(() async {
    final values = await _readDocument();
    values[key] = value;
    await _writeDocument(values);
  });

  @override
  Future<void> delete(String key) => _serialized(() async {
    final values = await _readDocument();
    if (values.remove(key) == null) return;
    await _writeDocument(values);
  });

  /// Removes [keys] in one write, however many there are.
  Future<void> deleteAll(Iterable<String> keys) {
    final gone = keys.toSet();
    if (gone.isEmpty) return Future.value();
    return _serialized(() async {
      final values = await _readDocument();
      final before = values.length;
      values.removeWhere((key, _) => gone.contains(key));
      if (values.length == before) return;
      await _writeDocument(values);
    });
  }

  Future<T> _serialized<T>(Future<T> Function() operation) {
    final refused = _refusedUnderTest();
    if (refused != null) return Future.error(refused);
    final result = Completer<T>();
    final path = directory.absolute.path;
    final previous = _pathTails[path] ?? Future<void>.value();
    late final Future<void> queued;
    queued = previous.then((_) async {
      try {
        result.complete(await _withFileLock(operation));
      } catch (error, stack) {
        result.completeError(error, stack);
      }
    });
    _pathTails[path] = queued;
    unawaited(
      queued.whenComplete(() {
        if (identical(_pathTails[path], queued)) _pathTails.remove(path);
      }),
    );
    return result.future;
  }

  /// Under `flutter test` a store in the person's home, or another folder of
  /// theirs ([personalFolders]), would read and overwrite their sign-in and
  /// keys, so it refuses before touching anything (#5923). The system temp
  /// folder is a test's scratch where it lies in such a folder (the home, on
  /// Windows), never where it holds one (a HOME under TMPDIR).
  StateError? _refusedUnderTest() {
    if (!kUnderTest) return null;
    final path = p.absolute(directory.path);
    final temp = Directory.systemTemp.path;
    bool inside(String folder) =>
        p.equals(folder, path) || p.isWithin(folder, path);
    final reached = personalFolders(realEnvironment).any(
      (folder) =>
          inside(folder) &&
          !(p.isWithin(folder, temp) && p.isWithin(temp, path)),
    );
    if (!reached) return null;
    return StateError(
      'A test reached the real Harness state in $path: '
      "inject a store or use the test's own home",
    );
  }

  Future<T> _withFileLock<T>(Future<T> Function() operation) async {
    await _ensurePrivateDirectory();
    final lock = await _lockFile.open(mode: FileMode.append);
    try {
      await _makePrivateFile(_lockFile);
      await lock.lock(FileLock.exclusive);
      return await operation();
    } finally {
      try {
        await lock.unlock();
      } finally {
        await lock.close();
      }
    }
  }

  Future<Map<String, String>> _readDocument() async {
    final file = stateFile;
    if (!await file.exists()) return <String, String>{};
    try {
      final decoded = jsonDecode(await file.readAsString());
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('state root must be an object');
      }
      final version = decoded['version'];
      if (version is int && version > schemaVersion) {
        throw UnsupportedStateVersionException(version);
      }
      if (version != schemaVersion || decoded['values'] is! Map) {
        throw const FormatException('unsupported state document shape');
      }
      final values = <String, String>{};
      for (final entry in (decoded['values'] as Map).entries) {
        if (entry.key is! String || entry.value is! String) {
          throw const FormatException('state values must be strings');
        }
        values[entry.key as String] = entry.value as String;
      }
      return values;
    } on UnsupportedStateVersionException {
      rethrow;
    } on Object {
      await _quarantineCorruptState(file);
      return <String, String>{};
    }
  }

  Future<void> _writeDocument(Map<String, String> values) async {
    final suffix = '${pid}_${DateTime.now().microsecondsSinceEpoch}';
    final temporary = File(_join(directory.path, '.$fileName.$suffix.tmp'));
    try {
      // Created 0600 before anything is written to it, so no mode needs
      // changing afterwards. Created by `writeAsString` (0644), every write
      // started `/bin/chmod` on the UI isolate (see PosixFileMode).
      if (PosixFileMode.supported) {
        PosixFileMode.createExclusive(temporary.path, 0x180);
      }
      await temporary.writeAsString(
        '${const JsonEncoder.withIndent('  ').convert({'version': schemaVersion, 'values': values})}\n',
        flush: true,
      );
      await _makePrivateFile(temporary);
      await temporary.rename(stateFile.path);
      await _makePrivateFile(stateFile);
    } finally {
      if (await temporary.exists()) await temporary.delete();
    }
  }

  Future<void> _quarantineCorruptState(File file) async {
    final timestamp = DateTime.now().toUtc().toIso8601String().replaceAll(
      RegExp(r'[^0-9A-Za-z]'),
      '',
    );
    var backup = File(_join(directory.path, 'state.corrupt-$timestamp.json'));
    var duplicate = 0;
    while (await backup.exists()) {
      duplicate++;
      backup = File(
        _join(directory.path, 'state.corrupt-$timestamp-$duplicate.json'),
      );
    }
    await file.rename(backup.path);
    await _makePrivateFile(backup);
  }

  Future<void> _ensurePrivateDirectory() async {
    await directory.create(recursive: true);
    await _chmod(directory.path, '700');
  }

  Future<void> _makePrivateFile(File file) => _chmod(file.path, '600');

  /// Windows has no POSIX modes, and a phone neither needs one — the app's
  /// sandbox is already private to it — nor can spawn `/bin/chmod` at all.
  Future<void> _chmod(String path, String mode) async {
    if (Platform.isWindows || isMobileHost) return;
    // Reads must still repair permissions changed outside this instance, but
    // launching chmod for every already-private directory and lock dominates
    // startup. Check the live mode each time; do not cache it across operations.
    // Include special bits as well as rwx when deciding that no repair is needed.
    final expected = int.parse(mode, radix: 8);
    final actual = (await FileStat.stat(path)).mode;
    if ((actual & 0xfff) == expected) return;
    if (PosixFileMode.supported) {
      PosixFileMode.chmod(path, expected);
      return;
    }
    final result = await runProcess('/bin/chmod', [mode, path]);
    if (result.exitCode != 0) {
      throw FileSystemException('Could not set mode $mode', path);
    }
  }

  static String _join(String left, String right) {
    if (left.endsWith(Platform.pathSeparator)) return '$left$right';
    return '$left${Platform.pathSeparator}$right';
  }
}

class UnsupportedStateVersionException implements Exception {
  final int version;

  const UnsupportedStateVersionException(this.version);

  @override
  String toString() =>
      'Desktop state schema $version is newer than supported schema '
      '${HarnessFileStore.schemaVersion}; refusing to overwrite it';
}
