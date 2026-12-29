import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/test_run.dart';
import 'package:path/path.dart' as p;

/// Refuses to make a [File], [Directory] or [Link] in the real home of whoever runs the tests, or
/// in another folder of theirs ([personalFolders]: one kept off the home holds as much), or one of
/// their files kept off the home ([personalFiles]: a credential, a store) with its siblings named
/// after it (a journal, a temp file): it holds their sign-in and keys
/// (`~/.harness/desktop-app-v2/state.json`), which a test once overwrote (#5923). `useTestHome`
/// (`test_home.dart`) installs it for every test file as [IOOverrides.global]; a test's own
/// [IOOverrides] subclass extends it to keep it.
///
/// It sees where this isolate makes one, as written, and no more:
/// * not another isolate, which loses the test home as well: [IOOverrides.global] and
///   `RuntimePlatform.environmentOverride` are this isolate's, so `homeDir()` there is the real
///   home. Work a path out before `Isolate.run` and hand it in;
/// * not a child process, whose home is the test's only where the code hands it
///   `RuntimePlatform.environment`;
/// * not one made by `fromRawPath`, nor one `Directory.list` or `listSync` returns: dart:io makes
///   those without asking [IOOverrides] (a TODO in the SDK);
/// * not a Unix socket bound in the home;
/// * not a link's target. A path is known by its resolved spelling as well as by its own (#6047):
///   through links, on Windows by its long name (a runner's TEMP is `C:\Users\RUNNER~1`), on a Mac
///   in the folders' own case;
/// * and a rename or copy into the home only once it is done, by the [File] it returns.
base class RealHomeGuard extends IOOverrides {
  /// [environment] names the person's folders: this process's own by default, which a test home
  /// never changes. A test hands in stand-ins.
  RealHomeGuard({Map<String, String>? environment})
    : _namedFolders = personalFolders(environment ?? Platform.environment),
      _namedFiles = personalFiles(environment ?? Platform.environment);

  final List<String> _namedFolders;
  final List<String> _namedFiles;

  /// What the test process needs that may lie in one of [_folders]. Each counts only inside the
  /// folder: one that is the folder or holds it (a HOME under TMPDIR) would let all of it through.
  final List<String> _namedNeeded = [
    // The checkout the tests run from (`desktop/`'s parent): sources and fixtures.
    p.dirname(Directory.current.path),
    // Every test's scratch; inside the home on Windows, where a runner's TEMP spells it short.
    Directory.systemTemp.path,
    ?_flutterRoot(),
    ?_pubCache(),
  ];

  // Each by both spellings, worked out at the first check.
  late final List<String> _folders = _bothSpellings(_namedFolders);
  late final List<String> _files = _bothSpellings(_namedFiles);
  late final List<String> _needed = _bothSpellings(_namedNeeded);

  @override
  File createFile(String path) => super.createFile(_checked(path));

  @override
  Directory createDirectory(String path) =>
      super.createDirectory(_checked(path));

  @override
  Link createLink(String path) => super.createLink(_checked(path));

  String _checked(String path) {
    final written = p.normalize(p.absolute(path));
    // By its resolved spelling too: a short name or a link reaches the same folder (#6047).
    final resolved = _resolved(written);
    if (_reaches(written) || (resolved != written && _reaches(resolved))) {
      // Kept as well as thrown: code may catch it (a read that falls back to nothing), and the test
      // must fail all the same.
      final path = resolved == written ? written : '$written ($resolved)';
      _refused.add(path);
      throw StateError(
        'A test reached the real home: $path. '
        "Use the test's own home or a temp folder, or inject a store.",
      );
    }
    return path;
  }

  bool _reaches(String full) {
    bool inside(String root) => p.equals(root, full) || p.isWithin(root, full);
    // A file with its siblings named after it: SQLite's `-wal`, `-shm` and `-journal`, an atomic
    // write's temp file, hidden or not (HarnessFileStore's `.<name>.<pid>_<time>.tmp`). Windows
    // names a file in any case.
    String named(String path) =>
        Platform.isWindows ? p.basename(path).toLowerCase() : p.basename(path);
    // Folder by folder, so what one needs never lets another through.
    return _files.any(
          (file) =>
              p.equals(p.dirname(file), p.dirname(full)) &&
              (named(full).startsWith(named(file)) ||
                  named(full).startsWith('.${named(file)}')),
        ) ||
        _folders.any(
          (folder) =>
              inside(folder) &&
              !_needed.any((root) => p.isWithin(folder, root) && inside(root)),
        );
  }

  /// Each of [paths] as written, and as resolved where that spells it otherwise.
  List<String> _bothSpellings(List<String> paths) => {
    for (final path in paths) ...[path, _resolved(path)],
  }.toList();

  /// [full] as the file system spells it: through links, and on Windows by its long name. What isn't
  /// there yet keeps its spelling, under the deepest folder that is. Read through the plain
  /// [IOOverrides], so the guard never checks itself.
  String _resolved(String full) {
    var at = full;
    final rest = <String>[];
    while (true) {
      // A folder that refuses to be resolved is passed like one that isn't there.
      if (super.fseGetTypeSync(at, true) != FileSystemEntityType.notFound) {
        try {
          return p.joinAll([
            super.createDirectory(at).resolveSymbolicLinksSync(),
            ...rest.reversed,
          ]);
        } on FileSystemException {
          /* Up a folder. */
        }
      }
      final parent = p.dirname(at);
      if (parent == at) return full;
      rest.add(p.basename(at));
      at = parent;
    }
  }
}

/// Each path a [RealHomeGuard] refused since [expectNothingRefused] last looked.
final List<String> _refused = [];

/// Fails the running test when a [RealHomeGuard] refused a path since it last looked, naming each,
/// and forgets them, so the next test starts with none. `useTestHome` runs it after every test:
/// the refusal only throws, and a `catch (_)` on its way drops it.
void expectNothingRefused() {
  if (_refused.isEmpty) return;
  final paths = _refused.toSet().join(', ');
  _refused.clear();
  fail(
    'A test reached the real home, and the code caught the refusal: $paths. '
    "Use the test's own home or a temp folder, or inject a store.",
  );
}

/// The Flutter SDK the tester runs from (`<root>/bin/cache/…/flutter_tester`): its fonts and
/// artifacts.
String? _flutterRoot() {
  final parts = p.split(Platform.resolvedExecutable);
  for (var i = 0; i + 1 < parts.length; i++) {
    if (parts[i] == 'bin' && parts[i + 1] == 'cache') {
      return p.joinAll(parts.take(i));
    }
  }
  return null;
}

/// The pub cache: the packages' own files.
String? _pubCache() {
  final environment = Platform.environment;
  String? named(String key) => switch (environment[key]) {
    final value? when value.isNotEmpty => value,
    _ => null,
  };
  if (named('PUB_CACHE') case final cache?) return cache;
  if (Platform.isWindows) {
    final local = named('LOCALAPPDATA');
    return local == null ? null : p.join(local, 'Pub', 'Cache');
  }
  final home = named('HOME');
  return home == null ? null : p.join(home, '.pub-cache');
}
