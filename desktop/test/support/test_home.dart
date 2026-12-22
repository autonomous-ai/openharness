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

/// [environment] with its home moved to [home] (#5923), and the folders it finds by
/// [_homeFolders] moved from the real home into [home]. `flutter_test_config.dart` gives it to
/// each test file; a test that passes its own environment map still gets exactly that.
Map<String, String> testHomeEnvironment(
  String home,
  Map<String, String> environment, {
  bool? isWindows,
}) {
  final real = homeDir(environment: environment, isWindows: isWindows);
  return {
    ...environment,
    'HOME': home,
    'USERPROFILE': home,
    for (final name in _homeFolders)
      if (environment[name] case final folder? when p.isWithin(real, folder))
        name: p.join(home, p.relative(folder, from: real)),
  };
}
