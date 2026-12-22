import 'dart:io';

import 'package:path/path.dart' as p;

/// Refuses to make a [File], [Directory] or [Link] in the real home of whoever runs the tests:
/// it holds their sign-in and keys (`~/.harness/desktop-app-v2/state.json`), which a test once
/// overwrote (#5923). `flutter_test_config.dart` installs it for every test file as
/// [IOOverrides.global]; a test's own [IOOverrides] subclass extends it to keep it.
///
/// It sees only this isolate: an isolate a test starts has no overrides of its own.
base class RealHomeGuard extends IOOverrides {
  /// Read from this process's environment, which a test home never changes.
  final List<String> _homes = [
    for (final name in const ['HOME', 'USERPROFILE'])
      if (Platform.environment[name] case final home?
          when home.isNotEmpty && p.isAbsolute(home))
        p.normalize(home),
  ];

  /// What the test process needs that may lie in the home.
  final List<String> _allowed = [
    // The checkout the tests run from (`desktop/`'s parent): sources and fixtures.
    p.dirname(Directory.current.path),
    // Every test's scratch; inside the home on Windows.
    Directory.systemTemp.path,
    ?_flutterRoot(),
    ?_pubCache(),
  ];

  @override
  File createFile(String path) => super.createFile(_checked(path));

  @override
  Directory createDirectory(String path) =>
      super.createDirectory(_checked(path));

  @override
  Link createLink(String path) => super.createLink(_checked(path));

  String _checked(String path) {
    final full = p.normalize(p.absolute(path));
    bool inside(String root) => p.equals(root, full) || p.isWithin(root, full);
    if (_homes.any(inside) && !_allowed.any(inside)) {
      throw StateError(
        'A test reached the real home: $full. '
        "Use the test's own home or a temp folder, or inject a store.",
      );
    }
    return path;
  }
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
