import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/harness_file_store.dart';
import 'package:harness/core/home_dir.dart';
import 'package:harness/core/test_run.dart';
import 'package:path/path.dart' as p;

import 'support/real_home_guard.dart';
import 'support/test_home.dart';

/// The home of whoever runs the tests: the process's own, not the one each test file gets.
final String _realHome = homeDir(environment: Platform.environment);

/// A store's folder that answers nothing but its path: were the store to touch it, the test
/// fails on the touch instead of the person's state being read or written (#5923).
final class _Untouchable implements Directory {
  @override
  final String path;

  _Untouchable(this.path);

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      throw UnimplementedError('touched ${invocation.memberName}');
}

void main() {
  test(
    'a test file has a home of its own, and the shared store lives in it',
    () {
      expect(p.equals(homeDir(), _realHome), isFalse);
      expect(
        p.isWithin(homeDir(), HarnessFileStore.shared.directory.path),
        isTrue,
      );
    },
  );

  test('nothing in the real home can be made', () {
    final state = p.join(_realHome, '.harness', 'desktop-app-v2', 'state.json');
    final refused = throwsA(
      isA<StateError>().having((e) => e.message, 'message', contains(state)),
    );
    expect(() => File(state), refused);
    expect(() => Directory(state), refused);
    expect(() => Link(state), refused);
    expect(expectNothingRefused, throwsA(isA<TestFailure>()));
  });

  test('a refusal the code catches fails the test all the same', () {
    final id = p.join(_realHome, '.harness', 'computer-id');
    try {
      File(id);
    } on StateError {
      // What a read that falls back to nothing does with it.
    }
    expect(
      expectNothingRefused,
      throwsA(
        isA<TestFailure>().having((e) => e.message, 'message', contains(id)),
      ),
    );
    // Told once: the next test starts with nothing refused.
    expect(expectNothingRefused, returnsNormally);
  });

  test('a store in the real home refuses under flutter test', () async {
    final store = HarnessFileStore(
      directory: _Untouchable(p.join(_realHome, '.harness', 'desktop-app-v2')),
    );
    await expectLater(() => store.read('k'), throwsA(isA<StateError>()));
  });

  group('a temp folder that holds the real home lets none of it through', () {
    final state = p.join(_realHome, '.harness', 'desktop-app-v2');

    /// [body] where the temp folder is the real home's parent, as with a HOME under TMPDIR.
    Future<void> homeInTemp(Future<void> Function() body) =>
        IOOverrides.runZoned(
          body,
          getSystemTempDirectory: () => _Untouchable(p.dirname(_realHome)),
        );

    test(
      'to the guard',
      () => homeInTemp(() async {
        expect(() => RealHomeGuard().createFile(state), throwsStateError);
        expect(expectNothingRefused, throwsA(isA<TestFailure>()));
      }),
    );

    test(
      'to a store',
      () => homeInTemp(() async {
        final store = HarnessFileStore(directory: _Untouchable(state));
        await expectLater(() => store.read('k'), throwsStateError);
      }),
    );
  });

  group('a folder of the person\'s kept off the home is guarded too', () {
    // Stand-ins for the person's folders: only their paths are used, nothing is made in them.
    final person = p.join(Directory.systemTemp.path, 'person');
    final environment = {
      'HOME': p.join(person, 'home'),
      'USERPROFILE': p.join(person, 'home'),
      // Where Harness keeps the sign-in and keys on Linux once its data root is set elsewhere.
      'XDG_DATA_HOME': p.join(person, 'data'),
    };
    final state = p.join(person, 'data', 'harness', 'desktop-app-v2');

    test('by the guard', () {
      final guard = RealHomeGuard(environment: environment);
      expect(
        () => guard.createFile(p.join(state, 'state.json')),
        throwsStateError,
      );
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });

    test('by a store', () async {
      final before = HarnessFileStore.realEnvironment;
      HarnessFileStore.realEnvironment = environment;
      addTearDown(() => HarnessFileStore.realEnvironment = before);
      final store = HarnessFileStore(directory: _Untouchable(state));
      await expectLater(() => store.read('k'), throwsStateError);
    });

    test('every file a test home moves, by the guard, and only that file', () {
      for (final name in personalFileVariables) {
        final file = p.join(person, 'srv', name);
        final guard = RealHomeGuard(environment: {name: file});
        expect(() => guard.createFile(file), throwsStateError, reason: name);
        final beside = p.join(person, 'srv', 'beside-$name');
        expect(guard.createFile(beside).path, beside);
      }
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });

    test('a file\'s sidecars and temp siblings, by the guard', () {
      // SQLite writes its journal beside the store (OPENCODE_DB), and an atomic write makes its
      // temp file beside the one it replaces, hidden or not (HarnessFileStore's
      // `.<name>.<pid>_<time>.tmp`): each holds the file's content.
      final file = p.join(person, 'srv', 'opencode.db');
      final guard = RealHomeGuard(environment: {'OPENCODE_DB': file});
      for (final sibling in [
        '$file-wal',
        '$file-shm',
        '$file-journal',
        '$file.tmp.4821',
        p.join(p.dirname(file), '.opencode.db.4821_1766400000000000.tmp'),
        if (Platform.isWindows) ...[
          '${p.dirname(file)}/OPENCODE.DB-wal',
          '${p.dirname(file)}\\Opencode.db.tmp',
        ],
      ]) {
        expect(
          () => guard.createFile(sibling),
          throwsStateError,
          reason: sibling,
        );
      }
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });

    test('every folder a test home moves, by the guard', () {
      for (final name in personalFolderVariables) {
        final folder = p.join(person, name);
        expect(
          () =>
              RealHomeGuard(environment: {name: folder})
                  .createFile(p.join(folder, 'f')),
          throwsStateError,
          reason: name,
        );
      }
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });
  });

  // Windows spells a folder two ways: by its short name (`C:\\Users\\RUNNER~1`, which a runner's TEMP holds) and by its
  // long one, which a resolved path gives. A link here spells it twice too (#6047).
  group('a folder spelled another way', () {
    late String root, home, temp, shortHome, shortTemp;
    setUp(() {
      root = Directory.systemTemp
          .createTempSync('guard-spelling-')
          .resolveSymbolicLinksSync();
      // A stand-in home, with the temp folder in it as on Windows; only their paths reach the guard.
      home = p.join(root, 'person', 'home');
      temp = p.join(home, 'AppData', 'Local', 'Temp');
      Directory(temp).createSync(recursive: true);
      shortHome = p.join(root, 'HOME~1');
      shortTemp = p.join(root, 'TEMP~1');
      Link(shortHome).createSync(home);
      Link(shortTemp).createSync(temp);
    });
    tearDown(() => Directory(root).deleteSync(recursive: true));

    /// A guard for the stand-in home, made where the temp folder is spelled short, as a runner's TEMP is.
    RealHomeGuard guard() => IOOverrides.runZoned(
      () => RealHomeGuard(environment: {'HOME': home, 'USERPROFILE': home}),
      getSystemTempDirectory: () => _Untouchable(shortTemp),
    );

    test('the temp folder is a test\'s own by either name', () {
      final guarded = guard();
      for (final name in [shortTemp, temp]) {
        final scratch = p.join(name, 'harness-test-1', 'a.txt');
        expect(guarded.createFile(scratch).path, scratch);
      }
      expect(expectNothingRefused, returnsNormally);
    });

    test('the real home is refused by either name, and nothing else is let through', () {
      final guarded = guard();
      for (final path in [
        p.join(home, '.harness', 'desktop-app-v2', 'state.json'),
        p.join(shortHome, '.harness', 'desktop-app-v2', 'state.json'),
        // Beside the temp folder, in the home: not the temp folder by any name.
        p.join(home, 'AppData', 'Local', 'Harness', 'state.json'),
        p.join(shortHome, 'AppData', 'Local', 'Harness', 'state.json'),
      ]) {
        expect(() => guarded.createFile(path), throwsStateError, reason: path);
      }
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });
  });

  group('the test home environment', () {
    final root = p.rootPrefix(p.current);
    final person = p.join(root, 'home', 'a');
    final home = p.join(root, 'tmp', 'test-home');

    test('moves every home folder into the test home, wherever it was', () {
      final environment = testHomeEnvironment(home, {
        'HOME': person,
        'USERPROFILE': person,
        'XDG_CONFIG_HOME': p.join(person, '.config'),
        // A data root kept off the home: Harness's state lives there once the CLI moved it.
        'XDG_DATA_HOME': p.join(root, 'data', 'a'),
      });
      expect(environment['HOME'], home);
      expect(environment['XDG_CONFIG_HOME'], p.join(home, '.config'));
      expect(p.isWithin(home, environment['XDG_DATA_HOME']!), isTrue);
      expect(environment.containsKey('CODEX_HOME'), isFalse);
    });

    test('moves every folder of Harness\'s own that the environment names', () {
      final environment = testHomeEnvironment(home, {
        'HOME': person,
        // A daemon of the person's own, kept off the home: its token and sockets.
        'ADAPTER_DATA_DIR': p.join(root, 'srv', 'harness'),
        'HARNESS_DESKTOP_INSTALL_ROOT': p.join(person, 'Programs', 'Harness'),
        'HARNESS_FLASHER_CACHE': p.join(root, 'cache', 'flasher'),
      });
      for (final name in const [
        'ADAPTER_DATA_DIR',
        'HARNESS_DESKTOP_INSTALL_ROOT',
        'HARNESS_FLASHER_CACHE',
      ]) {
        expect(p.isWithin(home, environment[name]!), isTrue, reason: name);
      }
    });

    test('moves every folder the CLI and its agents are pointed at', () {
      const names = [
        'HARNESS_AUTH_DIR',
        'ADAPTER_RUNTIME_DIR',
        'ADAPTER_CLI_DIR',
        'HARNESS_BIN_DIR',
        'CLAUDE_CONFIG_DIR',
        'CLAUDE_PROJECTS_DIR',
        'XDG_RUNTIME_DIR',
        'CURSOR_HOME',
        'HERMES_HOME',
        'GROK_HOME',
        'COMMANDCODE_HOME',
        'PI_HOME',
        'OPENCLAW_HOME',
        'HARNESS_SKILLS_DIR',
        'TMUX_PASTE_DIR',
        'AGY_HOME',
        'AGY_CONFIG_DIR',
        'COPILOT_HOME',
        'OPENCLAW_STATE_DIR',
        'OPENCODE_DATA_DIR',
        'OPENCODE_PLUGIN_DIR',
        'KILO_DATA_DIR',
        'KILO_PLUGIN_DIR',
        'DEVIN_HOME',
        'MUSE_HOME',
        'MUSE_CONFIG_DIR',
        'AMP_PLUGIN_DIR',
        'AMP_SESSIONS_DIR',
        'AMP_STATE_DIR',
        'CURSOR_CONFIG_DIR',
        'CURSOR_DATA_DIR',
        'HARNESS_LOGS_DIR',
        'HARNESS_PTY_DIR',
        'HARNESS_DEVICES_DIR',
        'HARNESS_HOOK_ROUTES_DIR',
        'HARNESS_AGENT_MESSAGES_DIR',
        'HARNESS_CONNECTIONS_DIR',
        'HARNESS_APPLICATIONS_DIR',
        'DSH_DIR',
        'PI_CODING_AGENT_DIR',
        'PI_CODING_AGENT_SESSION_DIR',
        'OPENCODE_CONFIG_DIR',
        'HARNESS_DESKTOP_PROGRAMS_DIR',
      ];
      final environment = testHomeEnvironment(home, {
        'HOME': person,
        for (final name in names) name: p.join(root, 'srv', name),
      });
      for (final name in names) {
        expect(p.isWithin(home, environment[name]!), isTrue, reason: name);
      }
    });

    test('moves every file the CLI is pointed at', () {
      final environment = testHomeEnvironment(home, {
        'HOME': person,
        for (final name in personalFileVariables)
          name: p.join(root, 'srv', name, 'file'),
      });
      for (final name in [
        'ADAPTER_COMPUTER_ID_FILE',
        'OPENCODE_DB',
        'ORI_CREDENTIALS_PATH',
        ...personalFileVariables,
      ]) {
        expect(p.isWithin(home, environment[name]!), isTrue, reason: name);
      }
    });

    test('moves the git config the person points git at', () {
      // git reads its global config there instead of the home's: a test's git child (a project
      // preview, a worktree) would run the filters it names (#5923).
      final config = p.join(root, 'srv', 'gitconfig');
      final environment = testHomeEnvironment(home, {
        'HOME': person,
        'GIT_CONFIG_GLOBAL': config,
      });
      expect(p.isWithin(home, environment['GIT_CONFIG_GLOBAL']!), isTrue);
      expect(
        () =>
            RealHomeGuard(environment: {'GIT_CONFIG_GLOBAL': config})
                .createFile(config),
        throwsStateError,
      );
      expect(expectNothingRefused, throwsA(isA<TestFailure>()));
    });

    test('drops what points git at another config or repository', () {
      // Config passed through the environment, or a run from a git hook (GIT_DIR, GIT_INDEX_FILE):
      // a test's git child would read the person's own instead of the test's (#5923).
      const names = [
        'GIT_CONFIG',
        'GIT_CONFIG_COUNT',
        'GIT_CONFIG_KEY_0',
        'GIT_CONFIG_VALUE_0',
        'GIT_CONFIG_PARAMETERS',
        'GIT_CONFIG_SYSTEM',
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_OBJECT_DIRECTORY',
        'GIT_COMMON_DIR',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      ];
      final parent = {
        'HOME': person,
        'GIT_CONFIG_GLOBAL': p.join(root, 'srv', 'gitconfig'),
        'GIT_TERMINAL_PROMPT': '0',
        for (final name in names) name: p.join(root, 'srv', name),
      };
      final environment = testHomeEnvironment(home, parent);
      for (final name in names) {
        expect(environment.containsKey(name), isFalse, reason: name);
      }
      expect(p.isWithin(home, environment['GIT_CONFIG_GLOBAL']!), isTrue);
      expect(environment['GIT_TERMINAL_PROMPT'], '0');
      // Windows names a variable in any case.
      final windows = testHomeEnvironment(home, {
        'USERPROFILE': person,
        'Git_Dir': p.join(root, 'srv', 'repo'),
        'git_config_parameters': "'core.pager=less'",
      }, isWindows: true);
      expect(windows.containsKey('GIT_DIR'), isFalse);
      expect(windows.containsKey('GIT_CONFIG_PARAMETERS'), isFalse);
    });

    test('answers as the process environment does', () {
      final windows = testHomeEnvironment(home, {
        'USERPROFILE': person,
        'Path': 'tools',
      }, isWindows: true);
      // Windows names a variable in any case: `PATH` is its `Path`.
      expect(windows['PATH'], 'tools');
      expect(windows['userprofile'], home);
      final here = testHomeEnvironment(home, {'HOME': person});
      expect(() => here['HOME'] = person, throwsUnsupportedError);
    });
  });
}
