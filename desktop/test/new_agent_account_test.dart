/// Which account a new agent starts on (#5661): the one in use on its computer, unless one was picked for it. The
/// computer's lists say where that account is; without them the agent starts as it always has, and isn't held for them.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/codex_profiles.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/github_repository.dart';
import 'package:harness/core/launch_setup.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/project_folder.dart';
import 'package:harness/settings/sections/accounts/accounts_section.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_placement.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/widgets/codex_profile_field.dart';
import 'package:harness/widgets/engine_identity.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_screen_test.dart' show mount, terminal;

typedef _Json = Map<String, dynamic>;

const _home = '/made/up/accounts';

_Json _account(String id, {String state = 'in'}) => {
  'id': id,
  'key': id,
  'number': id == 'default' ? null : 1,
  'name': id == 'default' ? null : 'Work',
  'state': state,
};

class _Daemon extends WsConn {
  _Daemon(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// Each engine's account for new agents.
  final inUse = {'claude': 'work', 'codex': 'codex-work'};

  /// What its profile lists have. The first is the default.
  final profiles = <String, List<_Json>>{
    'claude': [
      {
        'id': 'default',
        'path': '/made/up',
        'label': 'Default',
        'default': true,
      },
      {
        'id': 'work',
        'path': '$_home/claude',
        'label': 'Work',
        'default': false,
      },
    ],
    'codex': [
      {
        'id': 'codex-default',
        'path': '/made/up/.codex',
        'label': 'Default',
        'default': true,
      },
      {
        'id': 'codex-work',
        'path': '$_home/codex',
        'label': 'Work',
        'default': false,
      },
    ],
  };

  /// What a request answers in place of its own answer.
  final answers = <String, Future<_Json> Function()>{};
  final asked = <(String, _Json)>[];

  Iterable<_Json> all(String type) => [
    for (final (each, payload) in asked)
      if (each == type) payload,
  ];
  _Json get created => all('agent_create').single;

  /// What it was asked to find an account, and the starts.
  List<String> get asks => [
    for (final (type, _) in asked)
      if (type.startsWith('accounts_') ||
          type.endsWith('_profiles_list') ||
          type.startsWith('agent_create'))
        type,
  ];

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    asked.add((type, {...payload}));
    if (answers[type] case final answer?) return answer();
    switch (type) {
      case 'accounts_list':
        return {
          'engines': [
            for (final MapEntry(key: engine, value: id) in inUse.entries)
              {
                'engine': engine,
                'accounts': [
                  for (final each in [
                    if (engine == 'claude') 'default' else 'codex-default',
                    if (engine == 'claude') 'work' else 'codex-work',
                  ])
                    {..._account(each), 'inUse': each == id},
                ],
                'newAgents': id,
              },
          ],
        };
      case 'claude_profiles_list' || 'codex_profiles_list':
        return {'profiles': profiles[type.split('_').first]};
      case 'engines_probe':
        return {
          'engines': [
            for (final engine in ['claude', 'codex'])
              {'engine': engine, 'installed': true, 'supportsCodexHome': true},
          ],
        };
      case 'agent_create':
        return {
          'creationId': payload['creationId'],
          'state': 'created',
          'agent': {
            'id': 'made',
            'name': 'Made',
            'engine': payload['engine'],
            'terminalAvailable': true,
          },
        };
      case 'dsh_list':
        return {'dsh': <Object?>[]};
      case 'fs_list_dir':
        return {'path': '/made/up', 'entries': <Object?>[]};
    }
    return const {};
  }
}

class _Fixture {
  _Fixture({bool shared = false}) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => daemon,
    )..hasNavigationRail = false;
    app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
    final machine = Machine(
      machineId: 'm',
      name: 'Studio',
      authMode: MachineAuthMode.remote,
      status: 'online',
      machineShare: shared
          ? const MachineShare(
              ownerName: 'Grace',
              ownerEmail: 'grace@example.invalid',
              via: 'email',
              added: true,
            )
          : null,
    );
    app.machines = [machine];
    app.machineStates['m'] = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = true
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..connectionStatus = ConnectionStatus.connected
      ..agents = [
        for (final (id, claude) in [('a0', '$_home/other'), ('a1', null)])
          Agent(
            id: id,
            name: id,
            engine: 'claude',
            claudeHome: claude,
            terminalAvailable: true,
            closeSupported: true,
            project: const AgentProject(name: 'work', cwd: '/work'),
          ),
      ];
  }

  final daemon = _Daemon('m');
  late final AppNotifier app;

  Future<String?> create(
    String engine, {
    String? claudeHome,
    String? codexHome,
    AgentCreationAttempt? attempt,
    ProjectFolderRequest? project,
    String? swarmId,
  }) => app.createAgent(
    'm',
    engine: engine,
    folder: '/work',
    projectFolder: project,
    claudeHome: claudeHome,
    codexHome: codexHome,
    attempt: attempt,
    swarmId: swarmId,
    placement: HarnessPlacement.currentTab,
  );
}

void main() {
  late _Fixture f;
  setUp(() => f = _Fixture());
  tearDown(() => f.app.dispose());

  group('a new agent', () {
    for (final (engine, field) in [
      ('claude', 'claudeHome'),
      ('codex', 'codexHome'),
    ]) {
      test('of $engine starts in the folder of the account in use', () async {
        expect(await f.create(engine), isNull);
        expect(f.daemon.created, containsPair(field, '$_home/$engine'));
        expect(f.daemon.created['engine'], engine);
        // The list is known now: the next one asks for the folder alone.
        f.daemon.asked.clear();
        expect(await f.create(engine), isNull);
        expect(f.daemon.asks, ['${engine}_profiles_list', 'agent_create']);
      });

      test('of $engine carries none for System default', () async {
        f.daemon.inUse[engine] = engine == 'claude'
            ? 'default'
            : 'codex-default';
        expect(await f.create(engine), isNull);
        expect(f.daemon.created.keys, isNot(contains(field)));
        expect(f.daemon.all('${engine}_profiles_list'), isEmpty);
      });
    }

    test('takes a pick at once, before its computer has answered it', () async {
      f.daemon.inUse['claude'] = 'default';
      await f.app.accounts.refresh('m');
      final held = Completer<_Json>();
      f.daemon.answers['accounts_update'] = () => held.future;
      final claude = f.app.accounts.of('m').first;
      final picked = f.app.accounts.use('m', claude.accounts.last);
      expect(await f.create('claude'), isNull);
      expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));
      held.complete({'error': 'INTERNAL'});
      await picked;
    });

    test('keeps the account that was picked by hand', () async {
      await f.app.probeEngines('m');
      expect(await f.create('claude', claudeHome: '/made/up/mine'), isNull);
      expect(f.daemon.created, containsPair('claudeHome', '/made/up/mine'));
      f.daemon.asked.clear();
      expect(await f.create('codex', codexHome: '/made/up/mine'), isNull);
      expect(f.daemon.created, containsPair('codexHome', '/made/up/mine'));
      f.daemon.asked.clear();
      // System default is picked by hand too.
      expect(
        await f.create(
          'codex',
          attempt: AgentCreationAttempt()..accountPicked = true,
        ),
        isNull,
      );
      expect(f.daemon.asks, ['agent_create']);
      expect(f.daemon.created.keys, isNot(contains('codexHome')));
    });

    test('of another engine has no account, and nobody is asked', () async {
      for (final engine in [kTerminalEngine, 'opencode']) {
        f.daemon.asked.clear();
        expect(await f.create(engine), isNull);
        expect(f.daemon.asks, ['agent_create']);
      }
    });

    test('on a computer shared with the person has none', () async {
      f.app.dispose();
      f = _Fixture(shared: true);
      await f.create('claude');
      expect(f.daemon.all('accounts_list'), isEmpty);
      expect(f.daemon.created.keys, isNot(contains('claudeHome')));
    });

    test('starts without a folder where the lists do not say one', () async {
      Never refused(String code) =>
          throw WsRequestFailure(responseType: 'refused', code: code);
      final lists = <void Function()>[
        () =>
            f.daemon.answers['accounts_list'] = () async =>
                refused('UNSUPPORTED'),
        () =>
            f.daemon.answers['accounts_list'] = () async =>
                refused('SERVICE_UNAVAILABLE'),
        () =>
            f.daemon.answers['accounts_list'] = () async => {'engines': 'odd'},
        () =>
            f.daemon.answers['claude_profiles_list'] = () async =>
                throw StateError('gone'),
        () => f.daemon.answers['claude_profiles_list'] = () async => {
          'profiles': [
            null,
            7,
            {'id': 'work'},
            {'id': 'work', 'path': 7},
          ],
        },
        // Its folder is gone, or is the default's: that one needs none.
        () => f.daemon.profiles['claude']!.removeLast(),
        () => f.daemon.profiles['claude']!.last['default'] = true,
      ];
      for (final set in lists) {
        f.app.dispose();
        f = _Fixture();
        set();
        expect(await f.create('claude'), isNull);
        expect(f.daemon.created.keys, isNot(contains('claudeHome')));
      }
    });

    for (final slow in ['accounts_list', 'claude_profiles_list']) {
      test('is not held for a slow $slow', () {
        fakeAsync((time) {
          final app = f.app;
          f = _Fixture();
          app.dispose();
          f.daemon.answers[slow] = () => Completer<_Json>().future;
          String? outcome = 'waiting';
          unawaited(f.create('claude').then((error) => outcome = error));
          time.elapse(AccountsController.folderWait);
          expect(f.daemon.created.keys, isNot(contains('claudeHome')));
          expect(outcome, isNull);
        });
      });
    }

    test('is the same request when it is asked after', () async {
      final attempt = AgentCreationAttempt();
      f.daemon.answers['agent_create'] = () async => throw StateError('lost');
      expect(await f.create('claude', attempt: attempt), isNotNull);
      expect(attempt.awaitingConfirmation, isTrue);
      f.daemon.asked.clear();
      await f.create('claude', attempt: attempt);
      expect(f.daemon.asks, ['agent_create_status']);
    });

    test('refused for its folder has started nothing', () async {
      f.daemon.answers['agent_create'] = () async =>
          throw const WsRequestFailure(
            responseType: 'agent_create_result',
            code: 'INVALID_CLAUDE_HOME',
            detail: 'It went.',
          );
      final attempt = AgentCreationAttempt();
      expect(
        await f.create('claude', attempt: attempt),
        'Could not start harness: It went.',
      );
      expect(attempt.awaitingConfirmation, isFalse);
    });

    test('starts nowhere when its tab closed meanwhile', () async {
      f.app.newSwarm(name: 'Going');
      final tab = f.app.activeSwarmId;
      final held = Completer<_Json>();
      f.daemon.answers['claude_profiles_list'] = () => held.future;
      final creating = f.create('claude', swarmId: tab);
      await pumpEventQueue();
      f.app.closeSwarm(tab);
      held.complete({'profiles': f.daemon.profiles['claude']});
      expect(await creating, 'This tab was closed');
      expect(f.daemon.all('agent_create'), isEmpty);
    });

    test('of a repository takes its account at Start', () async {
      f.daemon.answers['agent_create'] = () => Completer<_Json>().future;
      expect(
        await f.create(
          'claude',
          project: ProjectFolderRequest.remote(
            GitHubRepository.parse('https://github.com/acme/repo')!,
          ),
        ),
        isNull,
      );
      final pane = f.app.panes.singleWhere((pane) => pane.clone != null);
      expect(pane.clone!.choices['claudeHome'], '$_home/claude');
    });
  });

  test('a copy of a harness keeps its account', () async {
    expect(await f.app.cloneAgent('m', 'a0'), isNull);
    expect(f.daemon.created, containsPair('claudeHome', '$_home/other'));
    f.daemon.asked.clear();
    // System default too.
    expect(await f.app.cloneAgent('m', 'a1'), isNull);
    expect(f.daemon.created.keys, isNot(contains('claudeHome')));
    expect(f.daemon.all('accounts_list'), isEmpty);
  });

  group('New Harness', () {
    Future<NewHarnessController> open(String engine) async {
      final box = NewHarnessController(
        f.app,
        machineId: 'm',
        folder: '/work',
        engine: engine,
      )..useDesktopChoices(true);
      addTearDown(box.dispose);
      await pumpEventQueue();
      return box;
    }

    test('names the account in use, and starts on it', () async {
      final box = await open('codex');
      expect(box.profileLabel, 'Work');
      expect(
        (await box.create(), box.error),
        (NewHarnessOutcome.created, null),
      );
      expect(f.daemon.created, containsPair('codexHome', '$_home/codex'));
    });

    test('follows a pick made while it is open', () async {
      final box = await open('codex');
      f.daemon.inUse['codex'] = 'codex-default';
      await f.app.accounts.refresh('m');
      expect(box.profileLabel, isNull);
      expect(
        (await box.create(), box.error),
        (NewHarnessOutcome.created, null),
      );
      expect(f.daemon.created.keys, isNot(contains('codexHome')));
    });

    test('keeps what is picked by hand, System default too', () async {
      final box = await open('codex');
      box.focusField(NewHarnessField.profile);
      await pumpEventQueue();
      // The one in use is the row that is marked.
      expect(box.options.where(box.isCurrent).map((each) => each.title), [
        'Work',
      ]);
      box.accept(
        box.options.singleWhere(
          (each) => each.id == NewHarnessController.defaultProfileId,
        ),
      );
      expect(box.profileLabel, 'Default account');
      expect(
        (await box.create(), box.error),
        (NewHarnessOutcome.created, null),
      );
      expect(f.daemon.created.keys, isNot(contains('codexHome')));
    });

    for (final (remembered, unsupported, label, home) in [
      (
        const LocalCodexProfile('/made/up/last', 'Last'),
        false,
        'Work',
        '$_home/codex',
      ),
      (null, false, 'Work', '$_home/codex'),
      (
        const LocalCodexProfile('$_home/codex', 'Last'),
        true,
        'Last',
        '$_home/codex',
      ),
    ]) {
      test('the account in use is before the last start\'s '
          '(${remembered?.label}, unsupported=$unsupported)', () async {
        if (unsupported) {
          f.daemon.answers['accounts_list'] = () async =>
              throw const WsRequestFailure(
                responseType: 'accounts_list_result',
                code: 'UNSUPPORTED',
              );
        }
        await f.app.agentPreference.remember(
          'codex',
          setup: LaunchSetup(
            engine: 'codex',
            profileMachineId: 'm',
            profile: remembered,
          ),
        );
        final box = NewHarnessController(f.app, machineId: 'm', folder: '/work')
          ..useDesktopChoices(true);
        addTearDown(box.dispose);
        await pumpEventQueue();
        expect(box.profileLabel, label);
        expect(
          (await box.create(), box.error),
          (NewHarnessOutcome.created, null),
        );
        expect(f.daemon.created, containsPair('codexHome', home));
      });
    }
  });

  testWidgets('the form names the account in use until one is picked', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: CodexProfileField(
            notifier: f.app,
            machineId: 'm',
            machineIsThisComputer: true,
            value: null,
            onChanged: (_) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Codex profile: Work'), findsOneWidget);
    await tester.tap(find.byKey(const Key('new-agent-codex-profile-field')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Default profile').last);
    await tester.pumpAndSettle();
    expect(find.text('Codex profile: Default'), findsOneWidget);
  });

  testWidgets(
    'Add Claude account… opens the accounts, on the computer it was picked for',
    (tester) async {
      f.app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, f.app);
      await tester.tap(find.byKey(const ValueKey('pane-agent-control')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const ValueKey('swarm-search-input')),
        '&add claude',
      );
      await tester.pumpAndSettle();
      expect(find.text('Add Claude account…'), findsWidgets);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(
        tester.widget<AccountsSection>(find.byType(AccountsSection)).opensOn,
        'm',
      );
      expect(f.daemon.all('agent_create'), isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
