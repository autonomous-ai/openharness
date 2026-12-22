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
/// state) to [home]'s entry of its name. [useTestHome] gives it to each test file; a test that passes its own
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
    for (final name in [...personalFolderVariables, ...personalFileVariables])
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
