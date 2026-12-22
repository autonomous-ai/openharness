import 'dart:io';

import 'package:collection/collection.dart';
import 'package:harness/core/home_dir.dart';
import 'package:path/path.dart' as p;

/// The variables a home folder is found by.
const _homeFolders = [
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'CODEX_HOME',
  'APPDATA',
  'LOCALAPPDATA',
];

/// [environment] with its home moved to [home] (#5923), and every folder it names by
/// [_homeFolders] moved into [home] too: one in the real home to the same place in [home], one
/// kept elsewhere (an `XDG_DATA_HOME` off the home holds Harness's state) to [home]'s folder of
/// its name. `flutter_test_config.dart` gives it to each test file; a test that passes its own
/// environment map still gets exactly that.
///
/// It answers as the process's own does, which the code reads in its place: unmodifiable, and on
/// Windows by a name in any case (`PATH` is `Path` there).
Map<String, String> testHomeEnvironment(
  String home,
  Map<String, String> environment, {
  bool? isWindows,
}) {
  final real = homeDir(environment: environment, isWindows: isWindows);
  final moved = {
    ...environment,
    'HOME': home,
    'USERPROFILE': home,
    for (final name in _homeFolders)
      if (environment[name] case final folder? when folder.isNotEmpty)
        name: p.join(
          home,
          p.isWithin(real, folder) ? p.relative(folder, from: real) : name,
        ),
  };
  return UnmodifiableMapView(
    isWindows ?? Platform.isWindows
        ? CanonicalizedMap<String, String, String>.from(
            moved,
            (name) => name.toUpperCase(),
          )
        : moved,
  );
}
