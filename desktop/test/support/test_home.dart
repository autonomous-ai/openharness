import 'dart:io';

import 'package:collection/collection.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/home_dir.dart';
import 'package:harness/core/runtime_platform.dart';
import 'package:harness/core/test_run.dart';
import 'package:path/path.dart' as p;

import 'real_home_guard.dart';

/// Gives the test file a home of its own, removed when the file ends, and guards the real one
/// ([RealHomeGuard]): it holds the person's sign-in and keys (#5923). Each test config calls it
/// before the file's tests. The guard is [IOOverrides.global], not a zone around them: the binding
/// runs test bodies, timers and callbacks in zones of its own that do not descend from it.
void useTestHome() {
  final home = Directory.systemTemp.createTempSync('desktop-test-home-');
  RuntimePlatform.environmentOverride = testHomeEnvironment(
    home.path,
    Platform.environment,
  );
  IOOverrides.global = RealHomeGuard();
  // A refusal the code caught fails the test all the same; one after the last test, the file.
  tearDown(expectNothingRefused);
  tearDownAll(expectNothingRefused);
  tearDownAll(() => home.delete(recursive: true));
}

/// [environment] with its home moved to [home] (#5923), and every folder or file it names by
/// [personalFolderVariables] or [personalFileVariables] moved into [home] too: one in the real home
/// to the same place in [home], one kept elsewhere (an `XDG_DATA_HOME` off the home holds Harness's
/// state) to [home]'s entry of its name, and without what points git elsewhere
/// ([_pointsGitElsewhere]). [useTestHome] gives it to each test file; a test that passes its own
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
  final windows = isWindows ?? Platform.isWindows;
  final moved = {
    for (final MapEntry(:key, :value) in environment.entries)
      if (!_pointsGitElsewhere(windows ? key.toUpperCase() : key)) key: value,
    'HOME': home,
    'USERPROFILE': home,
    for (final name in [...personalFolderVariables, ...personalFileVariables])
      if (environment[name] case final path? when path.isNotEmpty)
        name: p.join(
          home,
          p.isWithin(real, path) ? p.relative(path, from: real) : name,
        ),
  };
  return UnmodifiableMapView(
    windows
        ? CanonicalizedMap<String, String, String>.from(
            moved,
            (name) => name.toUpperCase(),
          )
        : moved,
  );
}

/// Whether git reads [name] as another config or repository than a test's git child is given:
/// config passed through the environment (`GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`) or a run
/// from a git hook (`GIT_DIR`, `GIT_INDEX_FILE`) would bring the person's own (#5923).
/// `GIT_CONFIG_GLOBAL` is moved into the test home instead, as a personal file.
bool _pointsGitElsewhere(String name) =>
    name.startsWith('GIT_CONFIG') ||
    const {
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_OBJECT_DIRECTORY',
      'GIT_COMMON_DIR',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    }.contains(name);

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
