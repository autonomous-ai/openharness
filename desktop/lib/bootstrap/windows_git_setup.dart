import 'dart:io';

import 'package:path/path.dart' as p;

import '../core/harness_home.dart';
import '../core/hidden_process.dart';
import '../core/home_dir.dart';
import '../core/program_path.dart';
import '../core/runtime_platform.dart';
import '../core/test_run.dart';

/// Git for Windows, put in place beside setup so nobody has to know they need
/// it: agents' git and setup scripts all run in its bash. For this user
/// alone, so Windows asks nothing, and hidden. Tried once: without it Harness
/// still works, and whatever needs it says so.
class WindowsGitSetup {
  WindowsGitSetup({
    Map<String, String>? environment,
    bool Function(String path)? isFile,
    Future<int> Function(String executable, List<String> arguments)? run,
    bool? isWindows,
    void Function(String line)? log,
  }) : _environment = environment ?? RuntimePlatform.environment,
       // Unfollowed: winget.exe in WindowsApps is an App Execution Alias, a
       // link the file system cannot follow, which Windows runs.
       _isFile =
           isFile ??
           ((path) =>
               FileSystemEntity.typeSync(path, followLinks: false) !=
               FileSystemEntityType.notFound),
       _run = run ?? _runWinget,
       _isWindows = isWindows ?? (RuntimePlatform.isWindows && !kUnderTest),
       _log = log ?? ((_) {});

  final Map<String, String> _environment;
  final bool Function(String path) _isFile;
  final Future<int> Function(String executable, List<String> arguments) _run;
  final bool _isWindows;
  final void Function(String line) _log;

  static const arguments = [
    'install',
    '--id',
    'Git.Git',
    '-e',
    '--silent',
    '--scope',
    'user',
    '--accept-source-agreements',
    '--accept-package-agreements',
    '--disable-interactivity',
  ];

  static Future<int> _runWinget(
    String executable,
    List<String> arguments,
  ) async {
    final result = await runHidden(executable, arguments);
    return result.exitCode;
  }

  /// Where the CLI looks (cli lib/windows/gitBash.ts): the git Desktop runs
  /// ([ProgramPath.git], which never takes one by a relative PATH entry), then
  /// Git for Windows' bash where its installer puts it.
  bool get gitIsThere {
    try {
      ProgramPath.git(
        environment: _environment,
        isWindows: true,
        isProgram: _isFile,
      ).resolve();
      return true;
    } on ProcessException {
      return gitForWindowsRoots(_environment)
          .any((root) => _isFile(p.windows.join(root, 'bin', 'bash.exe')));
    }
  }

  String? get _marker {
    final home = maybeHomeDir(environment: _environment, isWindows: true);
    if (home == null) return null;
    // A Windows profile, so the Linux rule never runs for it, whatever the host.
    final run = HarnessHome.at(
      p.windows.join(home, harnessHomeName),
      join: p.windows.join,
    ).path(HarnessEntry.run);
    return p.windows.join(run, 'git-install-tried');
  }

  /// Never throws, and nothing waits for it.
  Future<void> start() async {
    if (!_isWindows || gitIsThere) return;
    final marker = _marker;
    if (marker == null || _isFile(marker)) return;
    try {
      await File(marker).create(recursive: true);
      final winget = ProgramPath.winget(
        environment: _environment,
        isWindows: true,
        isProgram: _isFile,
      ).resolve();
      final code = await _run(winget, arguments);
      _log(
        code == 0
            ? 'Git for Windows installed'
            : 'Git for Windows was not installed: winget exited $code',
      );
    } catch (error) {
      _log('Git for Windows was not installed: $error');
    }
  }
}
