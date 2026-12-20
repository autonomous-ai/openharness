/// Which account a new agent starts on (#5661): the one in use on its computer, unless one was picked for it. That
/// computer says which and where at each start, and one that doesn't is held: never on System default in silence.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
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

  /// The accounts whose folder is gone.
  final gone = <String>{};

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
      case 'accounts_list' when payload['newAgents'] == true:
        return {
          'engines': [
            for (final MapEntry(key: engine, value: id) in inUse.entries)
              {
                'engine': engine,
                'newAgents': id,
                if (gone.contains(id)) ...{
                  'missing': true,
                  'name': 'Work',
                  'number': 1,
                } else
                  'newAgentsHome': id.endsWith('default')
                      ? null
                      : '$_home/$engine',
              },
          ],
        };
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

class _App extends AppNotifier {
  _App(_Daemon daemon)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => daemon,
      );

  final prepared = <ProjectFolderRequest>[];

  @override
  Future<String> prepareLocalProjectFolder(
    ProjectFolderRequest request, {
    String label = 'harness',
  }) async {
    prepared.add(request);
    return '/made/up/project';
  }
}

class _Fixture {
  _Fixture({bool shared = false}) {
    app = _App(daemon)..hasNavigationRail = false;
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
  late final _App app;

  Future<String?> create(
    String engine, {
    String? claudeHome,
    String? codexHome,
    AgentCreationAttempt? attempt,
    ProjectFolderRequest? project,
    GridModel? model,
    String? swarmId,
  }) => app.createAgent(
    'm',
    engine: engine,
    folder: '/work',
    projectFolder: project,
    claudeHome: claudeHome,
    codexHome: codexHome,
    attempt: attempt,
    model: model,
    swarmId: swarmId,
    placement: HarnessPlacement.currentTab,
  );

  /// Nothing was started or made, and no pane was left.
  void startedNothing() {
    expect(daemon.all('agent_create'), isEmpty);
    expect(app.prepared, isEmpty);
    expect(app.allPanes, isEmpty);
  }
}

const _goneLine = "Work's folder is gone. Choose another account.";
const _unreadLine = "Couldn't read the accounts on Studio. Try again.";

Never _refused(String code) =>
    throw WsRequestFailure(responseType: 'accounts_list_result', code: code);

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
        // The next one asks again: another may have been picked since, on any computer.
        f.daemon.inUse[engine] = engine == 'claude'
            ? 'default'
            : 'codex-default';
        f.daemon.asked.clear();
        expect(await f.create(engine), isNull);
        expect(f.daemon.asks, ['accounts_list', 'agent_create']);
        expect(f.daemon.all('accounts_list').single, {'newAgents': true});
        expect(f.daemon.created.keys, isNot(contains(field)));
      });
    }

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

    test(
      'on an API or a local model has no account, and nobody is asked',
      () async {
        await f.create(
          'codex',
          model: const GridModel(id: 'm', node: '', grid: 'g'),
        );
        expect(f.daemon.all('accounts_list'), isEmpty);
      },
    );

    test('on a computer shared with the person has none', () async {
      f.app.dispose();
      f = _Fixture(shared: true);
      await f.create('claude');
      expect(f.daemon.all('accounts_list'), isEmpty);
      expect(f.daemon.created.keys, isNot(contains('claudeHome')));
    });

    test('is held while the folder of its account is gone, and starts once another is picked', () async {
      f.daemon.gone.add('work');
      final attempt = AgentCreationAttempt();
      expect(await f.create('claude', attempt: attempt), _goneLine);
      expect(attempt.awaitingConfirmation, isFalse);
      f.startedNothing();
      // It is asked once, as that is an answer. Asked to start again, it asks again.
      expect(f.daemon.asks, ['accounts_list']);
      expect(await f.create('claude'), _goneLine);
      expect(f.daemon.asks, ['accounts_list', 'accounts_list']);
      // The other engine's is there.
      expect(await f.create('codex'), isNull);
      f.daemon.asked.clear();
      f.daemon.inUse['claude'] = 'default';
      expect(await f.create('claude'), isNull);
      expect(f.daemon.created.keys, isNot(contains('claudeHome')));
    });

    test(
      'that is held has no project, worktree or clone made for it',
      () async {
        f.daemon.gone.add('work');
        for (final project in [
          ProjectFolderRequest.newProject(name: 'made-up'),
          ProjectFolderRequest.remote(
            GitHubRepository.parse('https://github.com/acme/repo')!,
          ),
        ]) {
          expect(await f.create('claude', project: project), _goneLine);
          f.startedNothing();
        }
        // The same project is made once its account is there.
        f.daemon.gone.clear();
        expect(
          await f.create(
            'claude',
            project: ProjectFolderRequest.newProject(name: 'made-up'),
          ),
          isNull,
        );
        expect(f.app.prepared, hasLength(1));
        expect(f.daemon.created, containsPair('cwd', '/made/up/project'));
        expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));
      },
    );

    for (final (what, answer) in <(String, Future<_Json> Function())>[
      ('is off', () async => _refused('SERVICE_UNAVAILABLE')),
      ("can't read them", () async => _refused('INTERNAL')),
      ('dropped the line', () async => throw StateError('gone')),
      ('never answers', () => Completer<_Json>().future),
      ('says nothing', () async => {}),
      ('says something odd', () async => {'engines': 'odd'}),
      (
        'says no account',
        () async => {
          'engines': [
            null,
            {'engine': 'codex', 'newAgents': 'x', 'newAgentsHome': null},
          ],
        },
      ),
      (
        'says a folder that is none',
        () async => {
          'engines': [
            {'engine': 'claude', 'newAgents': 'work', 'newAgentsHome': 7},
          ],
        },
      ),
      (
        'says no folder',
        () async => {
          'engines': [
            {'engine': 'claude', 'newAgents': 'work'},
          ],
        },
      ),
    ]) {
      test('is held where its computer $what, after a few tries in 10 s', () {
        f.app.dispose();
        fakeAsync((time) {
          f = _Fixture();
          f.daemon.answers['accounts_list'] = answer;
          Object? outcome = 'waiting';
          unawaited(f.create('claude').then((error) => outcome = error));
          time.elapse(const Duration(milliseconds: 900));
          expect(outcome, 'waiting');
          time.elapse(const Duration(seconds: 10));
          expect(outcome, _unreadLine);
          expect(f.daemon.all('accounts_list').length, inInclusiveRange(1, 4));
          f.startedNothing();
          // No more of them come later.
          f.daemon.asked.clear();
          time.elapse(const Duration(minutes: 1));
          expect(f.daemon.all('accounts_list'), isEmpty);
        });
      });
    }

    test('of a harness gets its tab once its account is known', () async {
      f.app.adoptSessionForTest(terminal('a0', []));
      final first = f.app.activeSwarmId;
      Future<String?> start() => f.app.createAgent(
        'm',
        engine: 'claude',
        folder: '/work',
        dsh: 'made-up/harness',
      );
      f.daemon.gone.add('work');
      for (var i = 0; i < 2; i++) {
        expect(await start(), _goneLine);
        expect(f.app.swarms, hasLength(1));
        expect(f.app.activeSwarmId, first);
      }
      f.daemon.gone.clear();
      expect(await start(), isNull);
      expect(f.app.swarms, hasLength(2));
      expect(f.app.activeSwarmId, isNot(first));
      expect(f.app.panes.single.agentId, 'made');
    });

    test(
      'waits while its computer reconnects, and starts as soon as it answers',
      () {
        f.app.dispose();
        fakeAsync((time) {
          f = _Fixture();
          f.app.stateOf('m')!.connectionStatus = ConnectionStatus.reconnecting;
          final back = Completer<_Json>();
          f.daemon.answers['accounts_list'] = () => back.future;
          Object? outcome = 'waiting';
          unawaited(f.create('claude').then((error) => outcome = error));
          time.elapse(const Duration(seconds: 9));
          expect(outcome, 'waiting');
          f.startedNothing();
          back.complete({
            'engines': [
              {'engine': 'claude', 'newAgents': 'work', 'newAgentsHome': '/w'},
            ],
          });
          time.flushMicrotasks();
          expect(outcome, isNull);
          expect(f.daemon.created, containsPair('claudeHome', '/w'));
        });
      },
    );

    // The second is what one answers a question it doesn't know that came through a Harness here of its own age. A
    // current one says it too when its line changed under the question, so it is asked once more.
    for (final (code, asks) in [('UNSUPPORTED', 1), ('E2EE_REQUIRED', 2)]) {
      test(
        'on a Harness from before accounts starts as it did ($code)',
        () async {
          f.daemon.answers['accounts_list'] = () async => _refused(code);
          expect(await f.create('claude'), isNull);
          expect(f.daemon.asks, [
            for (var i = 0; i < asks; i++) 'accounts_list',
            'agent_create',
          ]);
          expect(f.daemon.created.keys, isNot(contains('claudeHome')));
        },
      );
    }

    test('whose question lost its line starts on the account in use', () async {
      f.daemon.answers['accounts_list'] = () async {
        f.daemon.answers.remove('accounts_list');
        return _refused('E2EE_REQUIRED');
      };
      expect(await f.create('claude'), isNull);
      expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));
    });

    test(
      'whose new project takes another name keeps the folder of its first try',
      () async {
        f.app.stateOf('m')!.localOnly = false;
        final folders = <Object?>[];
        f.daemon.answers['agent_create'] = () async {
          folders.add(f.daemon.all('agent_create').last['claudeHome']);
          if (folders.length == 2) {
            return {
              'creationId': f.daemon.all('agent_create').last['creationId'],
              'state': 'created',
              'agent': {'id': 'made', 'name': 'Made', 'engine': 'claude'},
            };
          }
          f.daemon.inUse['claude'] = 'default';
          return _refused('PROJECT_EXISTS');
        };
        expect(
          await f.create(
            'claude',
            project: ProjectFolderRequest.generated(
              label: 'made-up',
              at: DateTime(2026),
            ),
          ),
          isNull,
        );
        expect(folders, ['$_home/claude', '$_home/claude']);
        expect(f.daemon.all('accounts_list'), hasLength(1));
      },
    );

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
      f.daemon.answers['accounts_list'] = () => held.future;
      final creating = f.create('claude', swarmId: tab);
      await pumpEventQueue();
      f.app.closeSwarm(tab);
      held.complete({
        'engines': [
          {'engine': 'claude', 'newAgents': 'default', 'newAgentsHome': null},
        ],
      });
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

  group('Retry on a clone tile', () {
    /// Starts a clone there, which fails.
    Future<void> clone({String engine = 'claude', String? codexHome}) async {
      await f.app.probeEngines('m');
      f.daemon.answers['agent_create'] = () async =>
          _refused('CLONE_UNREACHABLE');
      expect(
        await f.create(
          engine,
          codexHome: codexHome,
          project: ProjectFolderRequest.remote(
            GitHubRepository.parse('https://github.com/acme/repo')!,
          ),
        ),
        isNull,
      );
    }

    final retry = find.byKey(const Key('clone-pane-retry'));
    Future<void> press(WidgetTester tester) async {
      await tester.tap(retry);
      await tester.pump();
      await tester.pump();
    }

    testWidgets(
      'starts on the account in use by then, and not while it is held',
      (tester) async {
        f.app.adoptSessionForTest(terminal('a0', []));
        await mount(tester, f.app);
        await clone();
        await tester.pump();
        expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));

        f.daemon
          ..asked.clear()
          ..gone.add('work');
        await press(tester);
        expect(find.text(_goneLine), findsOneWidget);
        expect(f.daemon.all('accounts_list').first, {'newAgents': true});
        expect(f.daemon.all('agent_create'), isEmpty);

        f.daemon.inUse['claude'] = 'default';
        await press(tester);
        expect(find.text(_goneLine), findsNothing);
        expect(f.daemon.created.keys, isNot(contains('claudeHome')));
        expect(
          f.daemon.created,
          containsPair('repositoryUrl', 'https://github.com/acme/repo.git'),
        );

        f.daemon
          ..asked.clear()
          ..gone.clear()
          ..inUse['claude'] = 'work';
        await press(tester);
        expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('closed while it asks for the account starts nothing', (
      tester,
    ) async {
      f.app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, f.app);
      await clone();
      await tester.pump();
      f.daemon.asked.clear();
      final account = Completer<_Json>();
      f.daemon.answers['accounts_list'] = () => account.future;
      await press(tester);
      expect(retry, findsNothing);
      final tile = f.app.panes.singleWhere((pane) => pane.clone != null);
      await f.app.requestClosePane(tile.id);
      expect(f.app.panes, isNot(contains(tile)));
      account.complete({
        'engines': [
          {'engine': 'claude', 'newAgents': 'default', 'newAgentsHome': null},
        ],
      });
      await tester.pump();
      expect(f.daemon.asks.toSet(), {'accounts_list'});
      await tester.pumpWidget(const SizedBox());
      // The pane that is left took the room, and tells its terminal so a moment later when the two sizes came close together.
      await tester.pump(const Duration(milliseconds: 50));
    });

    test('keeps a profile that was picked by hand', () async {
      await clone(engine: 'codex', codexHome: '/made/up/mine');
      await pumpEventQueue();
      f.daemon.asked.clear();
      f.app.retryClonePane(
        f.app.panes.singleWhere((pane) => pane.clone != null).id,
      );
      await pumpEventQueue();
      expect(f.daemon.all('accounts_list'), isEmpty);
      expect(f.daemon.created, containsPair('codexHome', '/made/up/mine'));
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

    test(
      'that is held stays open with everything in it, and starts once it can',
      () async {
        final box = await open('claude');
        box.task = 'Fix the made-up bug';
        f.daemon.gone.add('work');
        expect(
          (await box.create(), box.error, box.busy),
          (NewHarnessOutcome.failed, _goneLine, false),
        );
        f.startedNothing();
        expect(
          (box.task, box.draft.task),
          ('Fix the made-up bug', 'Fix the made-up bug'),
        );
        f.daemon.gone.clear();
        expect(
          (await box.create(), box.error),
          (NewHarnessOutcome.created, null),
        );
        expect(f.daemon.created, containsPair('claudeHome', '$_home/claude'));
        expect(f.daemon.created, containsPair('prompt', 'Fix the made-up bug'));
      },
    );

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

    for (final (how, breaks, mends)
        in <(String, void Function(_Fixture), void Function(_Fixture))>[
          (
            'could not be read',
            (f) =>
                f.daemon.answers['accounts_list'] = () async =>
                    _refused('INTERNAL'),
            (f) => f.daemon.answers.clear(),
          ),
          (
            'was away',
            (f) => f.app.stateOf('m')!.connectionStatus =
                ConnectionStatus.disconnected,
            (f) => f.app.stateOf('m')!.connectionStatus =
                ConnectionStatus.connected,
          ),
        ]) {
      test("whose computer $how doesn't take the last start's", () async {
        await f.app.agentPreference.remember(
          'codex',
          setup: const LaunchSetup(
            engine: 'codex',
            profileMachineId: 'm',
            profile: LocalCodexProfile('/made/up/last', 'Last'),
          ),
        );
        breaks(f);
        final before = await open('codex');
        mends(f);
        final after = await open('codex');
        breaks(f);
        await f.app.accounts.refresh('m');
        f.app.accounts.machineGone('m');
        expect(after.profileLabel, isNot('Last'));
        mends(f);
        await f.app.accounts.refresh('m');
        for (final box in [before, after]) {
          expect(box.profileLabel, 'Work');
        }
        expect(
          (await before.create(), before.error),
          (NewHarnessOutcome.created, null),
        );
        expect(f.daemon.created, containsPair('codexHome', '$_home/codex'));
      });
    }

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
