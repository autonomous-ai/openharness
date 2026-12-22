import 'dart:io';

import 'package:collection/collection.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/home_dir.dart';
import 'package:harness/core/runtime_platform.dart';
import 'package:path/path.dart' as p;

/// The variables a home folder is found by, and those that point Harness at a folder of its own.
const _homeFolders = [
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'CODEX_HOME',
  'APPDATA',
  'LOCALAPPDATA',
  'ADAPTER_DATA_DIR',
  'HARNESS_DESKTOP_INSTALL_ROOT',
  'HARNESS_FLASHER_CACHE',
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

/// Has [RuntimePlatform.environment] answer [environment] for the rest of the running test, then
/// the test home's again. `FLUTTER_TEST` stays: `kUnderTest` reads it once, on first use.
void useEnvironment(Map<String, String> environment) {
  final before = RuntimePlatform.environmentOverride;
  RuntimePlatform.environmentOverride = {
    'FLUTTER_TEST': 'true',
    ...environment,
  };
  addTearDown(() => RuntimePlatform.environmentOverride = before);
}
