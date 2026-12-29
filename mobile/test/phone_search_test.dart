import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_destination.dart';
import 'package:harness_mobile/phone/phone_search_catalog.dart';
import 'package:harness_mobile/phone/phone_search_controller.dart';
import 'package:harness_mobile/phone/phone_search_groups.dart';
import 'package:harness_mobile/phone/phone_search_rank.dart';
import 'package:harness_mobile/phone/phone_search_results.dart';
import 'package:harness_mobile/phone/resume_agent.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty_controls.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

final _now = DateTime.now();

Agent _agent(
  String id, {
  String? title,
  String cwd = '/srv/work',
  int? minutesAgo,
  int? openedMinutesAgo,
  bool terminal = true,
  bool stopped = false,
  // Stopped work that a resume can reopen has a saved conversation; `resumable: false` is the
  // agent stopped before its engine ever saved one.
  bool resumable = true,
  String? resumeMode,
  String? gridModel,
  String? dshName,
}) => Agent(
  id: id,
  name: 'work · $id',
  title: title,
  sessionId: resumable ? 'session-$id' : null,
  resumeMode: resumeMode,
  status: stopped ? 'stopped' : 'active',
  engine: 'codex',
  gridModel: gridModel,
  dshName: dshName,
  project: AgentProject(name: 'work', cwd: cwd),
  updatedAt: minutesAgo == null
      ? null
      : _now.subtract(Duration(minutes: minutesAgo)),
  lastOpenedAt: openedMinutesAgo == null
      ? null
      : _now.subtract(Duration(minutes: openedMinutesAgo)),
  terminalAvailable: stopped ? false : terminal,
);

MachineState _machine(String id, List<Agent> agents) =>
    MachineState(
        Machine(machineId: id, authMode: MachineAuthMode.remote, name: id),
      )
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = agents;

void _markWaiting(MachineState machine, String agentId) =>
    machine.blockedAgents[agentId] = PendingQuestion(
      machineId: machine.machine.machineId,
      agentId: agentId,
      requestId: 'r',
      answerKey: 'q',
      prompt: 'q',
      options: const ['yes'],
      multi: false,
      since: _now,
    );

AppNotifier _app(
  List<MachineState> machines, {
  WsConn? conn,
  WsConn Function(String machineId)? connFor,
}) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    connectionForTest: connFor ?? (conn == null ? null : (_) => conn),
  );
  app.machines = [for (final state in machines) state.machine];
  for (final state in machines) {
    app.machineStates[state.machine.machineId] = state;
  }
  return app;
}

/// A machine whose session index found "dial" in a Claude Code conversation Harness did not start,
/// and that resumes it as a harness when asked.
class _ExternalConn extends WsConn {
  _ExternalConn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'box',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final created = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agent_create') {
      created.add(payload);
      return {
        'state': 'created',
        'creationId': payload['creationId'],
        'agent': {
          'id': 'resumed',
          'name': 'Fix the dial',
          'status': 'active',
          'engine': 'claude',
          'terminal': {'available': true},
        },
      };
    }
    if (type != 'session_search') return {};
    return {
      'hits': [
        if ((payload['query'] as String).startsWith('dial'))
          {
            'agentId': '',
            'sessionId': 'c0ffee',
            'engine': 'claude',
            'field': 'ask',
            'snippet': 'make the \u0002dial\u0003 scroll smoothly',
            'together': true,
            'score': 1,
            'external': {
              'cwd': '/home/u/code/dial',
              'title': 'Fix the dial',
              'origin': 'terminal',
              'open': false,
            },
          },
      ],
    };
  }
}

/// A machine whose session index heard "dial" in agent 2312's conversation.
class _SearchConn extends WsConn {
  _SearchConn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'box',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'session_search') return {};
    return {
      'hits': [
        if ((payload['query'] as String).startsWith('dial'))
          {
            'agentId': '2312',
            'sessionId': 'session-2312',
            'field': 'ask',
            'snippet': 'fix the \u0002dial\u0003 scroll',
            'together': true,
            'score': 1,
          },
      ],
    };
  }
}

/// A machine answering `agent_recent` with what was asked of each agent, and
/// `session_search` from the same words — its own index — and nothing else.
class _RecentConn extends WsConn {
  _RecentConn(this.asks)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'box',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// Agent id → the person's recent questions to it, newest first.
  final Map<String, List<String>> asks;
  final asked = <String>[];

  /// Already handshaken. The real wait is on a socket a fake has not got, so
  /// leaving it to time out costs every test the full inventory budget in real
  /// seconds — and leaves a pending timer behind when the tree is torn down.
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    // What Find searches what was said with, since it reads no previews of its
    // own (`PhoneSearchController.contentHitFor`).
    if (type == 'session_search') {
      final query = (payload['query'] as String).toLowerCase();
      return {
        'hits': [
          for (final MapEntry(key: agentId, value: said) in asks.entries)
            for (final ask in said)
              if (ask.toLowerCase().contains(query))
                {
                  'agentId': agentId,
                  'sessionId': 'session-$agentId',
                  'field': 'ask',
                  'snippet': ask,
                  'together': true,
                  'score': 1,
                },
        ],
      };
    }
    // ⚠️ A real [WsConn] completes an error reply as an error (`ws_conn.dart`),
    // never as a map. Returning one here let `agents_list` read `agents: null`
    // as "this machine has no agents" and wipe the list the test had set up.
    if (type != 'agent_recent') throw StateError('unexpected $type');
    final agentId = payload['agentId'] as String;
    asked.add(agentId);
    return {'agentId': agentId, 'events': const [], 'asks': asks[agentId]};
  }
}

/// A machine that records the PAYLOAD of every `agents_list`, and can bring a
/// stopped agent back.
class _StoppedConn extends WsConn {
  _StoppedConn(this.agents)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'box',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// What `agents_list` answers with; replaced by a resume.
  List<Map<String, dynamic>> agents;
  final payloads = <Map<String, dynamic>>[];
  final resumed = <String>[];

  /// Holds each resume reply until completed — a machine still bringing the agent back.
  Completer<void>? hold;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') {
      payloads.add(payload);
      return {'agents': agents};
    }
    // The daemon's receipt shape (`backendSocket.ts`): the id the phone sent, the outcome, and the
    // agent as it now is.
    if (type == 'agent_resume') {
      final id = payload['agentId'] as String;
      resumed.add(id);
      await hold?.future;
      final agent = {
        'id': id,
        'name': 'work · $id',
        'engine': 'claude',
        'sessionId': 'session-$id',
        'status': 'active',
        'terminal': {'available': true},
      };
      agents = [
        for (final row in agents)
          if (row['id'] == id) agent else row,
      ];
      return {
        'creationId': payload['creationId'],
        'state': 'created',
        'agent': agent,
        'resumed': true,
      };
    }
    throw StateError('unexpected $type');
  }
}

/// One machine that answers `agents_list`, and records that it was asked.
///
/// The fleet shares one [asked] list, so a test can say WHICH machines the
/// screen reached rather than only that something was sent.
class _FleetConn extends WsConn {
  _FleetConn(String machineId, this.agents, this.asked)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// The agent frames this machine hands back, as the daemon would send them.
  final List<Map<String, dynamic>> agents;

  final List<String> asked;

  /// Already handshaken. The real wait is on a socket a fake has not got, so
  /// leaving it to time out costs every test the full inventory budget in real
  /// seconds — and leaves a pending timer behind when the tree is torn down.
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'agents_list') throw StateError('unexpected $type');
    asked.add(machineId);
    return {'agents': agents};
  }
}

/// Lets every in-flight `agent_recent` reply land.
Future<void> _settle() async {
  for (var i = 0; i < 8; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

List<String> _agentIds(List<PhoneDestination> rows) => [
  for (final row in rows)
    if (row.entry != null) row.entry!.agent.id,
];

/// The agent rows of [app]'s catalog.
///
/// Through a [PhoneSearchCatalogCache], as the screens do: the cache is what
/// decides whether a row can move, so a test that skipped it would be testing a
/// path nothing runs. Pass one in to ask a second question of the SAME catalog.
List<PhoneDestination> _agentRows(
  AppNotifier app, [
  PhoneSearchCatalogCache? cache,
]) => [
  for (final row in (cache ?? PhoneSearchCatalogCache()).read(app))
    if (row.isAgent) row,
];

/// [query] over [app]'s agents, ranked as the box ranks them.
List<PhoneDestination> _rank(
  AppNotifier app,
  String query, {
  List<String> recent = const [],
  PhoneSearchCatalogCache? cache,
}) => rankPhoneDestinations(
  _agentRows(app, cache),
  query,
  recent: recent,
  previews: app.sessionPreviews,
);

/// Find as the terminal puts it up — the phone's one search — all the way open.
///
/// ⚠️ [AlwaysStoppedAnimation] stands at 1 but says it is still on its way
/// (`forward`), so the reach for the fleet that waits for the slide to finish
/// (`PhoneSearchResults._reachOnceOpen`) never starts. Pass
/// [kAlwaysCompleteAnimation] for a test that needs it.
Widget _findOver(
  AppNotifier app, {
  VoidCallback? onClose,
  Animation<double> animation = const AlwaysStoppedAnimation(1),
}) => MaterialApp(
  home: Scaffold(
    body: TerminalSearchOverlay(
      notifier: app,
      animation: animation,
      onClose: onClose ?? () {},
    ),
  ),
);

/// A Find row's name, or any other line Find draws as rich text.
Finder _row(String text) => find.text(text, findRichText: true);

/// A Find row's state word, at the end of its first line: alone, or ahead of
/// the row's age (`paused · 1m`).
Finder _state(String word) =>
    find.textContaining(RegExp('^${RegExp.escape(word)}( · |\$)'));

/// The state word of the Find row named [title]: null for a harness with
/// nothing to say — idle, whose first line ends in its age alone.
String? _stateOf(WidgetTester tester, String title) => tester
    .widget<FindRow>(
      find.byWidgetPredicate(
        (widget) => widget is FindRow && widget.title == title,
      ),
    )
    .state;

void main() {
  group('Agent.fromJson', () {
    test('reads the title and when the conversation last moved', () {
      final agent = Agent.fromJson({
        'id': 'a',
        'name': 'work · 3188',
        'title': 'Fix login redirect',
        'updatedAt': '2026-09-17T07:00:00.000Z',
      });
      expect(agent.title, 'Fix login redirect');
      expect(agent.updatedAt, DateTime.utc(2026, 9, 17, 7));
      expect(agent.copyWith(name: 'x').updatedAt, agent.updatedAt);
    });

    test('reads what it runs on and what it was made as', () {
      final agent = Agent.fromJson({
        'id': 'a',
        'grid': {'baseUrl': 'http://grid', 'model': 'llama-3.1-8b-q4'},
        'selectedModel': 'gpt-5-codex',
        'dshName': 'Model manager',
      });
      expect(agent.gridModel, 'llama-3.1-8b-q4');
      expect(agent.selectedModel, 'gpt-5-codex');
      expect(agent.dshName, 'Model manager');
      expect(agent.copyWith(name: 'x').gridModel, agent.gridModel);
      expect(Agent.fromJson({'id': 'a', 'grid': null}).gridModel, isNull);
    });

    test('an older daemon, or garbage, leaves both unknown', () {
      final agent = Agent.fromJson({
        'id': 'a',
        'title': null,
        'updatedAt': 'yesterday-ish',
      });
      expect(agent.title, isNull);
      expect(agent.updatedAt, isNull);
    });
  });

  test('recentAgents: waiting, working, openable, then newest first', () {
    final machine = _machine('m', [
      _agent('undated'),
      _agent('old', minutesAgo: 90),
      _agent('gone', minutesAgo: 1, terminal: false),
      _agent('fresh', minutesAgo: 2),
      _agent('busy', minutesAgo: 60),
      _agent('asking', minutesAgo: 30),
    ]);
    machine.processingAgentIds.add('busy');
    _markWaiting(machine, 'asking');
    final entries = [
      for (final agent in machine.agents)
        AgentEntry(machine: machine, agent: agent),
    ];
    expect(recentAgents(entries).map((entry) => entry.agent.id), [
      'asking',
      'busy',
      'fresh',
      'old',
      'undated',
      'gone',
    ]);
  });

  test('a turn seen on the socket puts its agent ahead of idle ones', () async {
    // The reported case: a reply had just landed on one agent, but the machine
    // had not re-sent it, so it kept its 35m age under agents listed as 1m.
    final machine = _machine('m', [
      _agent('idle', minutesAgo: 1),
      _agent('talked', minutesAgo: 35),
    ]);
    final app = _app([machine]);
    addTearDown(app.dispose);
    List<String> order() =>
        recentAgents(agentIndex(app)).map((entry) => entry.agent.id).toList();
    expect(order(), ['idle', 'talked']);

    await app.handleEventForTest('m', {
      'type': 'turn_ended',
      'agentId': 'talked',
      'payload': <String, dynamic>{},
    });
    expect(order(), ['talked', 'idle']);
    final talked = agentIndex(app).firstWhere((e) => e.agent.id == 'talked');
    expect(
      DateTime.now().difference(talked.lastActiveAt!),
      lessThan(const Duration(minutes: 1)),
    );
  });

  group('search', () {
    final app = _app([
      _machine('box', [
        _agent('3188', minutesAgo: 1),
        _agent('48e9', title: 'Review payment flow', minutesAgo: 20),
        _agent('2312', cwd: '/srv/node', minutesAgo: 5),
      ]),
    ]);
    tearDownAll(app.dispose);

    test('a title ranks like a name, ahead of a fresher metadata hit', () {
      final withFolderHit = _app([
        _machine('box', [
          _agent('f00d', cwd: '/srv/reviewer', minutesAgo: 0),
          ...app.machineStates['box']!.agents,
        ]),
      ]);
      addTearDown(withFolderHit.dispose);
      final ranked = _rank(withFolderHit, 'review');
      expect(_agentIds(ranked), ['48e9', 'f00d']);
      // The title earned the row its place, so the title is what is bolded —
      // and the detail line stays the desktop's: engine · project · machine.
      expect(ranked.first.detail, 'Codex · work · box');
    });

    test('the machine grouping keeps the order the ranking handed it', () {
      final groups = phoneMachineGroups(_agentRows(app));
      expect([for (final group in groups) group.machineName], ['box']);
      // Catalog order, which the grouping preserves rather than re-sorting.
      expect(_agentIds(phoneMachineGroupedRows(groups)), [
        '3188',
        '2312',
        '48e9',
      ]);
    });

    test('what it runs on finds it: a grid model, a harness name', () {
      final models = _app([
        _machine('box', [
          _agent('1111', minutesAgo: 1),
          _agent('2222', gridModel: 'llama-3.1-8b-q4', minutesAgo: 9),
          _agent('3333', dshName: 'Model manager', minutesAgo: 30),
        ]),
      ]);
      addTearDown(models.dispose);
      expect(_agentIds(_rank(models, 'llama')), ['2222']);
      expect(_agentIds(_rank(models, 'model manager')), ['3333']);
    });

    test('the best match heads the list', () {
      expect(_agentIds(_rank(app, '2312')).first, '2312');
    });
  });

  test(
    'a turn the phone slept through is re-read once its machine says so',
    () async {
      final conn = _RecentConn({
        'live': ['first question'],
      });
      final app = _app([
        _machine('box', [_agent('live', minutesAgo: 30)]),
      ], conn: conn);
      addTearDown(app.dispose);
      app.sessionPreviews.warm([
        app.previewKey('box', app.machineStates['box']!.agents.single),
      ]);
      await _settle();
      expect(_rank(app, 'deploy'), isEmpty);

      // The reply lands while the phone is away; on return the machine re-sends
      // the agent with a later `updatedAt`, well inside the store's freshFor.
      conn.asks['live'] = ['please deploy the llama build'];
      await app.handleEventForTest('box', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            'id': 'live',
            'name': 'work · live',
            'engine': 'codex',
            'updatedAt': DateTime.now().toUtc().toIso8601String(),
            'terminal': {'available': true},
          },
        },
      });
      await _settle();
      // Marked, not read: nothing reads previews in the background any more
      // (owner, 2026-10-01). The next screen that asks reads it again, though
      // well inside freshFor.
      expect(conn.asked, ['live']);
      app.sessionPreviews.warm([
        app.previewKey('box', app.machineStates['box']!.agents.single),
      ]);
      await _settle();
      expect(conn.asked, ['live', 'live']);
      expect(_agentIds(_rank(app, 'deploy')), ['live']);
    },
  );

  group('session content', () {
    test(
      'a word only in what an agent was asked finds it, after fields',
      () async {
        final conn = _RecentConn({
          'said': ['which llama.cpp build is running?'],
          'quiet': ['fix the login redirect'],
        });
        final app = _app([
          _machine('box', [
            _agent('said', minutesAgo: 1),
            _agent('quiet', minutesAgo: 2),
            _agent('named', gridModel: 'llama-3.1-8b', minutesAgo: 30),
          ]),
        ], conn: conn);
        addTearDown(app.dispose);
        expect(_agentIds(_rank(app, 'llama')), ['named']);

        app.sessionPreviews.warm([
          for (final agent in app.machineStates['box']!.agents)
            app.previewKey('box', agent),
        ]);
        await _settle();
        final ranked = _rank(app, 'llama');
        expect(_agentIds(ranked), ['named', 'said']);
        final previews = app.sessionPreviews;
        expect(phoneContentSnippet(ranked.first, ['llama'], previews), isNull);
        expect(
          phoneContentSnippet(ranked.last, ['llama'], previews),
          'which llama.cpp build is running?',
        );
      },
    );

    test('an answer streaming in is findable before its turn ends', () async {
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 30),
          _agent('other', minutesAgo: 1),
        ]),
      ]);
      addTearDown(app.dispose);
      Future<void> event(String type, Map<String, dynamic> payload) =>
          app.handleEventForTest('box', {
            'type': type,
            'agentId': 'live',
            'payload': payload,
          });
      await event('turn_started', {
        'userMessage': 'which llama.cpp build is running?',
      });
      await event('text_delta', {'content': 'It is llama.cpp b4521.'});

      final ranked = _rank(app, 'b4521');
      expect(_agentIds(ranked), ['live']);
      expect(
        phoneContentSnippet(ranked.single, ['b4521'], app.sessionPreviews),
        'It is llama.cpp b4521.',
      );
    });
  });

  // ── Find's modes ──────────────────────────────────────────────────────────────────────────────
  //
  // Driven through Find (`TerminalSearchOverlay`), the phone's one search. They were first
  // written against a pushed search page that nothing opened any more, and went with it; the
  // modes, the order and the scoping they check are the controller's and the results', which
  // Find runs.

  testWidgets(
    'before a word: the hint names the box, and the freshest harness leads',
    (tester) async {
      final app = _app([
        _machine('box', [
          _agent('3188', title: 'Fix login redirect', minutesAgo: 4),
          _agent('2312', cwd: '/srv/node', minutesAgo: 30),
          _agent('9999', minutesAgo: 90),
        ]),
      ]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      await tester.pump();

      // The empty box says what it searches.
      expect(find.text(kPhoneSearchHint), findsOneWidget);
      // One flat list: nothing is asking, so no `needs you` heading, and no folder headings.
      expect(find.widgetWithText(FindHeader, 'needs you'), findsNothing);
      // ⚠️ Agents only in a plain query — the desktop lists no machine or project
      // row either until `@` or `#` asks for one. A `Machine · …` line here would
      // be the phone inventing a row the desktop has never had.
      expect(
        find.textContaining('Machine · ', findRichText: true),
        findsNothing,
      );
      expect(
        find.textContaining('Project · ', findRichText: true),
        findsNothing,
      );
      // Each row says where it works, `machine:project` — the project as the desktop names it
      // ([AgentProject.label]): with no checkout root reported, the daemon's own name for it,
      // whatever the folder is called.
      expect(
        find.textContaining('box:work', findRichText: true),
        findsNWidgets(3),
      );

      double top(String name) => tester.getTopLeft(_row(name)).dy;
      // Nothing has been reached for yet, so the freshest conversation leads —
      // NOT the alphabet, which is what the desktop falls back to only because
      // its own visit history has already placed everything by then.
      expect(top('work · 3188'), lessThan(top('work · 2312')));
      expect(top('work · 2312'), lessThan(top('work · 9999')));

      await tester.enterText(find.byType(TextField), 'login');
      await tester.pump();
      // `login` is in the agent's own title, which ranks like its name.
      expect(_row('work · 3188'), findsOneWidget);
      expect(_row('work · 2312'), findsNothing);
    },
  );

  testWidgets('the modes: ? lists them, and each one takes you there', (
    tester,
  ) async {
    final app = _app([
      _machine('box', [_agent('3188', minutesAgo: 4)]),
    ]);
    addTearDown(app.dispose);
    await tester.pumpWidget(_findOver(app));
    await tester.pump();

    await tester.enterText(find.byType(TextField), '?');
    await tester.pump();
    expect(_row('>  Commands'), findsOneWidget);
    expect(_row('#  Projects'), findsOneWidget);
    expect(_row('@  Machines'), findsOneWidget);

    // A `?` row rewrites the query in place rather than opening anything.
    await tester.tap(_row('@  Machines'));
    await tester.pump();
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text.trim(),
      '@',
    );
    expect(_row('box'), findsOneWidget);
    // And the agent rows are gone: `@` lists machines, not their contents.
    expect(_row('work · 3188'), findsNothing);
  });

  testWidgets('choosing a machine narrows the search to its agents', (
    tester,
  ) async {
    final app = _app([
      _machine('box', [_agent('3188', minutesAgo: 4)]),
      _machine('lab', [_agent('7777', minutesAgo: 9)]),
    ]);
    addTearDown(app.dispose);
    var closed = 0;
    await tester.pumpWidget(_findOver(app, onClose: () => closed++));
    await tester.pump();

    await tester.enterText(find.byType(TextField), '@box');
    await tester.pump();
    await tester.tap(_row('box'));
    await tester.pump();

    // Scoped: its own harnesses, and the box says which machine they are in.
    expect(find.text('Search in box'), findsOneWidget);
    expect(_row('work · 3188'), findsOneWidget);
    expect(_row('work · 7777'), findsNothing);

    // Back leaves the machine before it leaves Find, and puts the query that
    // chose it back in the field.
    await tester.binding.handlePopRoute();
    await tester.pump();
    expect(closed, 0);
    expect(find.text('Search in box'), findsNothing);
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      '@box',
    );
  });

  testWidgets('# lists projects, and a machine row says what it holds', (
    tester,
  ) async {
    final app = _app([
      _machine('box', [
        _agent('3188', minutesAgo: 4),
        _agent('2312', minutesAgo: 9),
      ]),
    ]);
    addTearDown(app.dispose);
    await tester.pumpWidget(_findOver(app));
    await tester.pump();

    await tester.enterText(find.byType(TextField), '#');
    await tester.pump();
    expect(_row('work'), findsOneWidget);
    expect(_row('Project · 2 harnesses'), findsOneWidget);

    await tester.enterText(find.byType(TextField), '@');
    await tester.pump();
    // The machine's state is the word at the row's right edge; the line under
    // its name says what it holds.
    expect(_row('2 harnesses'), findsOneWidget);
    expect(_state('ready'), findsOneWidget);
  });

  testWidgets('> runs a command by name', (tester) async {
    final app = _app([
      _machine('box', [_agent('3188', minutesAgo: 4)]),
    ]);
    addTearDown(app.dispose);
    var closed = 0;
    await tester.pumpWidget(_findOver(app, onClose: () => closed++));
    await tester.pump();

    await tester.enterText(find.byType(TextField), '> all harnesses');
    await tester.pump();
    expect(_row('All harnesses'), findsOneWidget);
    // An agent is not a command: `>` searches one list only.
    expect(_row('work · 3188'), findsNothing);

    // Running it puts Find away and opens what it names.
    await tester.tap(_row('All harnesses'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(closed, 1);
    expect(find.byType(AgentsListPage), findsOneWidget);
  });

  group('stopped work', () {
    test('every agents_list asks for it', () async {
      final conn = _StoppedConn([
        {
          'id': 'live',
          'name': 'work · live',
          'terminal': {'available': true},
        },
      ]);
      final app = _app([_machine('box', [])], conn: conn);
      addTearDown(app.dispose);
      await app.reachAllMachines();
      await _settle();

      // ⚠️ Without this the daemon answers `registry.advertised()` — live
      // agents only — and the phone silently shows a smaller fleet than the
      // desktop on the same account. See `cli/src/backendSocket.ts`.
      expect(conn.payloads, isNotEmpty);
      for (final payload in conn.payloads) {
        expect(payload['includeStopped'], isTrue);
      }
    });

    test('a stopped agent is listed, and a tap can land on it', () {
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 30),
          _agent('saved', minutesAgo: 1, stopped: true),
        ]),
      ]);
      addTearDown(app.dispose);
      final rows = _agentRows(app);
      expect(_agentIds(rows), contains('saved'));

      // It has no terminal and never will until something restarts it, so the
      // bare `terminalAvailable` test would have buried it AND made it dead.
      final saved = rows.firstWhere((row) => row.entry!.agent.id == 'saved');
      expect(saved.entry!.agent.terminalAvailable, isFalse);
      expect(saved.entry!.isOpenable, isTrue);

      final search = PhoneSearchController(notifier: app);
      addTearDown(search.dispose);
      expect(search.canSubmit(saved), isTrue);
      // And it is not sorted below the live agent for lacking a terminal.
      expect(_agentIds(_rank(app, '')).first, 'saved');
    });

    test('opening it resumes it, and waits for the terminal', () async {
      final conn = _StoppedConn([
        {
          'id': 'saved',
          'name': 'work · saved',
          'engine': 'claude',
          'sessionId': 'session-saved',
          'status': 'stopped',
          'terminal': {'available': false},
        },
      ]);
      final app = _app([
        _machine('box', [_agent('saved', minutesAgo: 1, stopped: true)]),
      ], conn: conn);
      addTearDown(app.dispose);
      final entry = agentIndex(app).single;
      expect(entry.agent.terminalAvailable, isFalse);

      expect(await resumeAgentForOpen(app, entry), isNull);
      expect(conn.resumed, ['saved']);
      // ⚠️ The point of the wait: it returns only once there is a terminal to
      // open. The pager filters its pages to agents that have one, so handing
      // it an agent still without would have opened a different agent than the
      // row that was tapped.
      expect(app.stateOf('box')!.agents.single.terminalAvailable, isTrue);
    });

    test('a resume that fails is reported, not opened past', () async {
      final app = _app([
        _machine('box', [_agent('gone', minutesAgo: 1)]),
      ]);
      addTearDown(app.dispose);
      // Not stopped and with no terminal: nothing to resume, and nothing that
      // pretending otherwise would achieve.
      final entry = agentIndex(app).single;
      app.machineStates['box']!.agents = [
        _agent('gone', minutesAgo: 1, terminal: false),
      ];
      expect(await resumeAgentForOpen(app, entry), isNotNull);
    });

    testWidgets('a resume in flight does not relabel the other rows', (
      tester,
    ) async {
      final conn = _StoppedConn([
        {
          'id': 'live',
          'name': 'work · live',
          'terminal': {'available': true},
        },
        {
          'id': 'saved',
          'name': 'work · saved',
          'engine': 'claude',
          'sessionId': 'session-saved',
          'status': 'stopped',
          'terminal': {'available': false},
        },
      ])..hold = Completer<void>();
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 30),
          _agent('saved', minutesAgo: 1, stopped: true),
        ]),
      ], conn: conn);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      await tester.pump();

      await tester.tap(_row('work · saved'));
      await tester.pump();

      // Taps wait for the resume, but the live agent still HAS its terminal — `exited` over it
      // would be a claim about the agent that the in-flight resume had nothing to do with. Idle,
      // it has no word at all (owner, 2026-09-30).
      expect(conn.resumed, ['saved']);
      expect(_state('resuming'), findsOneWidget);
      expect(_state('exited'), findsNothing);
      expect(_stateOf(tester, 'work · live'), isNull);
      // The list's own notify debounce, so no timer outlives the test.
      await tester.pump(const Duration(milliseconds: 100));
    });

    testWidgets('with no saved conversation it says so, and takes no tap', (
      tester,
    ) async {
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 30),
          _agent('blank', minutesAgo: 1, stopped: true, resumable: false),
        ]),
      ]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      await tester.pump();

      // One word, resumable or not (#6169): the row takes no tap.
      expect(_state('stopped'), findsOneWidget);
      final blank = _agentRows(app)
          .firstWhere((row) => row.entry!.agent.id == 'blank');
      expect(blank.entry!.isOpenable, isFalse);
      await tester.pump(const Duration(milliseconds: 100));
    });

    testWidgets('its machine saying it resumes wins over the old rule', (
      tester,
    ) async {
      final app = _app([
        _machine('box', [
          _agent(
            'blank',
            minutesAgo: 1,
            stopped: true,
            resumable: false,
            resumeMode: 'conversation',
          ),
        ]),
      ]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      await tester.pump();

      // The desktop's `canPauseAndResume`: a current daemon resumes every engine, some as a new
      // conversation, so the row is stopped work a tap brings back.
      expect(_state('stopped'), findsOneWidget);
      expect(_agentRows(app).single.entry!.isOpenable, isTrue);
      await tester.pump(const Duration(milliseconds: 100));
    });

    testWidgets('it is drawn as saved work, not as a dead row', (tester) async {
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 30),
          _agent('saved', minutesAgo: 1, stopped: true),
        ]),
      ]);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      await tester.pump();

      // `stopped` is saved work a tap brings back; `exited` would say a tap does
      // nothing. The two must not be confused for each other.
      expect(_state('stopped'), findsOneWidget);
      expect(_state('exited'), findsNothing);
    });
  });

  group('the order is decided, not observed', () {
    // ⚠️ This group replaces the old `PhoneSearchOrder` freeze, and the class
    // with it. That freeze existed because the list was ordered by
    // `lastActiveAt`, which MOVES: a turn event stamped an agent and its row
    // jumped to the top, out from under a finger already reaching for it, and
    // the only fix available was to pin the rows where they were first drawn.
    //
    // The desktop never needed one, because its empty-query order is the visit
    // history plus the name — neither of which a daemon can change. Ranking the
    // phone the same way makes the jump impossible rather than merely pinned,
    // so a row that arrives mid-search now lands where it belongs instead of
    // being parked at the bottom for ever.
    test('a turn event does not move a row', () {
      final machine = _machine('box', [
        _agent('first', minutesAgo: 1),
        _agent('second', minutesAgo: 2),
        _agent('third', minutesAgo: 3),
      ]);
      final app = _app([machine]);
      addTearDown(app.dispose);
      final cache = PhoneSearchCatalogCache();
      expect(_agentIds(_rank(app, '', cache: cache)), [
        'first',
        'second',
        'third',
      ]);

      // What a turn event does: the oldest agent is suddenly the most recently
      // active. The catalog is keyed on the SHAPE of the fleet, which a turn
      // does not change — so the list it is sitting in never hears about it.
      machine.agentActivityAt['third'] = DateTime.now();
      expect(_agentIds(_rank(app, '', cache: cache)), [
        'first',
        'second',
        'third',
      ]);
    });

    test('a computer that is off and then said to be removed is not asked to be started', () {
      final machine = _machine('box', [])
        ..nodeOnline = false
        ..needsLink = true;
      final app = _app([machine]);
      addTearDown(app.dispose);
      final cache = PhoneSearchCatalogCache();
      String said() => cache
          .read(app)
          .singleWhere((r) => r.kind == PhoneDestinationKind.machine)
          .detail;
      expect(said(), 'Tim isn’t running there');

      machine.linkAsk = LinkAsk.removed;
      expect(said(), 'Tap to see why');
    });

    test('an agent that starts working stays where it is', () {
      final machine = _machine('box', [
        _agent('idle', minutesAgo: 1),
        _agent('busy', minutesAgo: 90),
      ]);
      final app = _app([machine]);
      addTearDown(app.dispose);
      final cache = PhoneSearchCatalogCache();
      expect(_agentIds(_rank(app, '', cache: cache)), ['idle', 'busy']);

      machine.processingAgentIds.add('busy');
      expect(_agentIds(_rank(app, '', cache: cache)), ['idle', 'busy']);
    });

    test('with nothing typed, last use leads — on any app — and visits only break ties', () {
      final app = _app([
        _machine('box', [
          _agent('alpha', minutesAgo: 90),
          _agent('bravo', minutesAgo: 60),
          _agent('delta', minutesAgo: 1),
        ]),
      ]);
      addTearDown(app.dispose);
      // The freshest conversation leads, as it does in the desktop's ⌘P.
      expect(_agentIds(_rank(app, '')), ['delta', 'bravo', 'alpha']);

      // ⚠️ **This phone's own visits do not reorder the list.** Last use is
      // the account's: the desktop's ⌘P reads the same order, and a visit here
      // reaches it through the daemon's `lastOpenedAt`, not this history.
      expect(
        _agentIds(
          _rank(
            app,
            '',
            recent: ['agent:box\u0000alpha', 'agent:box\u0000bravo'],
          ),
        ),
        ['delta', 'bravo', 'alpha'],
      );
    });

    test('opening a harness on another app does not move it: the conversation that moved last leads', () {
      // The owner: "use conversation last move, not last open — that's the true timestamp".
      final app = _app([
        _machine('box', [
          _agent('alpha', minutesAgo: 90, openedMinutesAgo: 0),
          _agent('delta', minutesAgo: 1),
        ]),
      ]);
      addTearDown(app.dispose);
      expect(_agentIds(_rank(app, '')), ['delta', 'alpha']);
    });

    test('paused work keeps its place by when it last moved', () {
      final app = _app([
        _machine('box', [
          _agent('live', minutesAgo: 60),
          _agent('paused', minutesAgo: 1, stopped: true),
          _agent('blank', minutesAgo: 5, stopped: true, resumable: false),
        ]),
      ]);
      addTearDown(app.dispose);
      final search = PhoneSearchController(notifier: app);
      addTearDown(search.dispose);

      // `blank` cannot be opened, and still sits where the monitor has it.
      expect(_agentIds(search.rows), ['paused', 'blank', 'live']);

      // Typing filters the same order, the desktop ⌘P's rule: every row here
      // matches, and what a tap cannot open stays where it is, dimmed, rather
      // than sinking.
      search.setQuery('work');
      expect(_agentIds(search.rows), ['paused', 'blank', 'live']);
    });

    test('an agent is named as the desktop names it, and found by either', () {
      final app = _app([
        _machine('box', [
          Agent(
            id: 'titled',
            name: 'Claude harness 9-23 13:52',
            title: 'Logo update',
            engine: 'claude',
            updatedAt: _now,
            terminalAvailable: true,
          ),
          Agent(
            id: 'bare',
            name: 'Terminal harness 9-23 11:35',
            engine: 'terminal',
            updatedAt: _now.subtract(const Duration(minutes: 5)),
            terminalAvailable: true,
          ),
          Agent(
            id: 'chosen',
            name: 'api-server',
            engine: 'codex',
            updatedAt: _now.subtract(const Duration(minutes: 9)),
            terminalAvailable: true,
          ),
        ]),
      ]);
      addTearDown(app.dispose);

      expect(
        [for (final row in _rank(app, '')) row.title],
        ['Logo update', kUntitledPane, 'api-server'],
      );
      // The CLI's name is what the terminal's title bar shows, so it still
      // finds the row.
      expect(_agentIds(_rank(app, 'Terminal harness')).first, 'bare');
    });

    test('the agent the search was opened from is not buried', () {
      // ⚠️ Regression. The desktop demotes the pane it has focused, and porting
      // that rule literally inverted it: the desktop's box always targets a new
      // tab, so it almost never fires there (the agent you came from sat 2nd of
      // 16 in a live window), while a phone's search is always opened FROM a
      // terminal, so it fired every time and sent that agent to the bottom.
      final app = _app([
        _machine('box', [
          _agent('here', minutesAgo: 1),
          _agent('older', minutesAgo: 60),
        ]),
      ]);
      addTearDown(app.dispose);
      // `here` is the agent the terminal behind the search is showing, and it
      // leads because it is the freshest — nothing demotes it for being open.
      expect(_agentIds(_rank(app, '')), ['here', 'older']);
    });

    test('a machine redialling gives its rows back where they were', () {
      final box = _machine('box', [_agent('a', minutesAgo: 5)]);
      final lab = _machine('lab', [_agent('b', minutesAgo: 50)]);
      final app = _app([box, lab]);
      addTearDown(app.dispose);
      expect(_agentIds(_rank(app, '')), ['a', 'b']);

      // Backgrounding the app drops every socket; `box` is the one that has not
      // answered yet on the way back.
      box
        ..connectionStatus = ConnectionStatus.connecting
        ..agentLoadStatus = AgentLoadStatus.loading;
      expect(_agentIds(_rank(app, '')), ['b']);

      box
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded;
      expect(_agentIds(_rank(app, '')), ['a', 'b']);
    });
  });

  testWidgets('opening search reaches machines that never answered at launch', (
    tester,
  ) async {
    final asked = <String>[];
    final conns = {
      'box': _FleetConn('box', [
        {'id': 'known', 'name': 'work · known'},
      ], asked),
      // The machine the account reported down at launch, so it was never
      // dialled — and whose agents the search therefore could not offer.
      'lab': _FleetConn('lab', [
        {'id': 'unseen', 'name': 'work · unseen'},
      ], asked),
    };
    final box = _machine('box', [_agent('known', minutesAgo: 5)]);
    final lab = _machine('lab', [])
      ..nodeOnline = false
      ..connectionStatus = ConnectionStatus.disconnected
      ..agentLoadStatus = AgentLoadStatus.loading;
    final app = _app([box, lab], connFor: (machineId) => conns[machineId]!);
    addTearDown(app.dispose);

    // All the way up: the reach waits for Find's slide to finish.
    await tester.pumpWidget(
      _findOver(app, animation: kAlwaysCompleteAnimation),
    );
    await tester.pump(const Duration(milliseconds: 100));

    // Opening the search asked BOTH — the whole point. Before this it asked
    // only the machines that happened to answer at launch, and `lab` was not
    // even dialled.
    expect(asked, containsAll(<String>['box', 'lab']));
    // Its list is in, but the account's stale word for it still hides it.
    expect(lab.agents.map((agent) => agent.id), ['unseen']);
    expect(_row('work · known'), findsOneWidget);
    expect(_row('work · unseen'), findsNothing);

    // What a successful dial does to that stale word: `_onConnectionStatus`
    // routes a connect through `_applyNodeStatus(machine, true)`. There is no
    // pool behind a fake connection to fire it, so the test says it instead.
    lab.nodeOnline = true;
    app.notifyListeners();
    await tester.pump();

    expect(_row('work · unseen'), findsOneWidget);
    // And it arrives at the END, not on top: the row somebody was already
    // reaching for does not move to make room for it.
    expect(
      tester.getTopLeft(_row('work · known')).dy,
      lessThan(tester.getTopLeft(_row('work · unseen')).dy),
    );
  });

  testWidgets('the list does not reshuffle under a finger', (tester) async {
    final machine = _machine('box', [
      _agent('3188', minutesAgo: 4),
      _agent('2312', minutesAgo: 30),
      _agent('9999', minutesAgo: 90),
    ]);
    final app = _app([machine]);
    addTearDown(app.dispose);
    await tester.pumpWidget(_findOver(app));
    await tester.pump();
    double top(String name) => tester.getTopLeft(_row(name)).dy;
    final was = top('work · 9999');
    expect(top('work · 3188'), lessThan(top('work · 2312')));

    // The reported case: a heartbeat lands on the bottom row while somebody is
    // reaching for it. Before this, the row jumped to the top and the tap
    // landed on whatever had taken its place.
    machine.agentActivityAt['9999'] = DateTime.now();
    app.notifyListeners();
    await tester.pump();

    expect(top('work · 9999'), was);
    expect(top('work · 3188'), lessThan(top('work · 2312')));
    expect(top('work · 2312'), lessThan(top('work · 9999')));
  });

  test('typing a name puts the harness named for it first, over newer ones whose path spells it', () {
    // Main's Cmd-P fix, on the phone: `hn` was 6th of 166 — every newer harness under
    // `.../harnesses/worktrees/autonomous-harness/...` matched its scattered letters, and a typed
    // list sorted by last use alone.
    Agent worktree(int i) => Agent(
      id: 'w$i',
      name: 'Claude harness $i',
      status: 'active',
      engine: 'claude',
      project: AgentProject(
        name: 'autonomous-harness',
        cwd: '/home/u/harnesses/worktrees/autonomous-harness/w$i',
      ),
      updatedAt: _now.subtract(Duration(minutes: i)),
      terminalAvailable: true,
    );
    final machine = _machine('box', [
      for (var i = 0; i < 5; i++) worktree(i),
      Agent(
        id: 'hn',
        name: 'hn',
        status: 'active',
        engine: 'claude',
        project: const AgentProject(
          name: 'autonomous-harness',
          cwd: '/home/u/code/autonomous-harness',
        ),
        updatedAt: _now.subtract(const Duration(hours: 3)),
        terminalAvailable: true,
      ),
    ]);
    final app = _app([machine]);
    addTearDown(app.dispose);
    final search = PhoneSearchController(notifier: app, modes: false);
    addTearDown(search.dispose);

    search.setQuery('hn');
    expect(search.rows.first.title, 'hn');
    // Two letters count only as initials: not every harness whose path holds an h and an n.
    expect(search.rows, hasLength(1));
  });

  testWidgets(
    'a word said in a conversation finds its harness, and the row shows where it was said',
    (tester) async {
      final machine = _machine('box', [
        _agent('3188', minutesAgo: 4),
        _agent('2312', minutesAgo: 30),
      ]);
      final app = _app([machine], conn: _SearchConn());
      addTearDown(app.dispose);
      final search = PhoneSearchController(notifier: app, modes: false);
      addTearDown(search.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PhoneSearchResults(notifier: app, controller: search),
          ),
        ),
      );
      await tester.pump();

      // Neither name holds "dial": only what was said in 2312 does.
      search.setQuery('dial');
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump();

      expect(search.rows.map((row) => row.title), ['work · 2312']);
      expect(
        find.textContaining('> fix the dial scroll', findRichText: true),
        findsOneWidget,
      );
      // Opening search reaches the machines (see `reachAllMachines`): let its timers run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    },
  );

  testWidgets(
    'a conversation Harness did not start is found by what was said, and a tap resumes it',
    (tester) async {
      final machine = _machine('box', [_agent('3188', minutesAgo: 4)]);
      final conn = _ExternalConn();
      final app = _app([machine], conn: conn);
      addTearDown(app.dispose);
      final search = PhoneSearchController(notifier: app, modes: false);
      addTearDown(search.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PhoneSearchResults(notifier: app, controller: search),
          ),
        ),
      );
      await tester.pump();

      search.setQuery('dial');
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump();

      // Only a search shows it — the desktop Cmd-P's rule — with where it was said, and `resume`.
      expect(find.text('Fix the dial', findRichText: true), findsOneWidget);
      expect(find.text('resume'), findsOneWidget);
      expect(
        find.textContaining('> make the dial scroll', findRichText: true),
        findsOneWidget,
      );

      await tester.tap(find.text('Fix the dial', findRichText: true));
      await tester.pump(const Duration(milliseconds: 300));
      expect(conn.created.single['resumeSessionId'], 'c0ffee');
      expect(conn.created.single['cwd'], '/home/u/code/dial');
      expect(conn.created.single['engine'], 'claude');
      expect(
        machine.agents.map((agent) => agent.id),
        contains('resumed'),
        reason: 'the new harness joins its machine',
      );

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    },
  );

  testWidgets(
    'Find holds the order it opened with: a harness that asks stays put',
    (tester) async {
      final machine = _machine('box', [
        _agent('3188', minutesAgo: 4),
        _agent('2312', minutesAgo: 30),
        _agent('9999', minutesAgo: 90),
      ]);
      final app = _app([machine]);
      addTearDown(app.dispose);
      final search = PhoneSearchController(notifier: app);
      addTearDown(search.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PhoneSearchResults(notifier: app, controller: search),
          ),
        ),
      );
      await tester.pump();
      double top(String name) => tester.getTopLeft(find.text(name)).dy;
      final was = {
        for (final id in ['3188', '2312', '9999']) id: top('work · $id'),
      };
      expect(find.widgetWithText(FindHeader, 'needs you'), findsNothing);

      // The bottom one starts asking, and another one does something new, while Find is open.
      _markWaiting(machine, '9999');
      machine.agentActivityAt['2312'] = DateTime.now();
      app.notifyListeners();
      await tester.pump();

      // Nothing moved: no `needs you` pushed in above, and every row is where it was.
      expect(find.widgetWithText(FindHeader, 'needs you'), findsNothing);
      for (final MapEntry(key: id, value: dy) in was.entries) {
        expect(top('work · $id'), dy, reason: id);
      }
    },
  );

  testWidgets(
    'opening search reads no previews, and what was asked still finds a harness',
    (tester) async {
      final conn = _RecentConn({
        '3188': ['which llama.cpp build is running?'],
      });
      final app = _app([
        _machine('box', [
          _agent('3188', minutesAgo: 4),
          _agent('2312', minutesAgo: 30),
        ]),
      ], conn: conn);
      addTearDown(app.dispose);
      await tester.pumpWidget(_findOver(app));
      // The store publishes on an 80 ms beat, as on the desktop.
      await tester.pump(const Duration(milliseconds: 100));
      // ⚠️ No `agent_recent` reads from Find, on opening or per row (owner,
      // 2026-10-01): they queued on the relay ahead of the terminal being
      // attached.
      expect(conn.asked, isEmpty);

      // What was asked of 3188 is what finds it — through its machine's own
      // index (`session_search`): neither name says `llama`.
      await tester.enterText(find.byType(TextField), 'llama');
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump();
      expect(_row('work · 3188'), findsOneWidget);
      expect(_row('work · 2312'), findsNothing);
      expect(conn.asked, isEmpty);
      // Typing asks the machines: let their timers run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    },
  );

  group('the query field lets the keyboard compose', () {
    final fields = <String, Widget Function(AppNotifier)>{
      'terminal search': (app) => Scaffold(
        body: TerminalSearchOverlay(
          notifier: app,
          animation: const AlwaysStoppedAnimation(1),
          onClose: () {},
        ),
      ),
    };

    Future<Map<String, dynamic>> attachedConfig(
      WidgetTester tester,
      Widget Function(AppNotifier) field,
    ) async {
      final app = _app([
        _machine('box', [_agent('3188', minutesAgo: 4)]),
      ]);
      addTearDown(app.dispose);
      await tester.pumpWidget(MaterialApp(home: field(app)));
      await tester.pump();
      // The terminal's sheet opens on its tabs, and a tap on the field is what
      // brings the keyboard there — so the field is tapped on both.
      await tester.tap(find.byType(TextField));
      await tester.pump();
      return tester.testTextInput.setClientArgs!;
    }

    for (final MapEntry(key: name, value: field) in fields.entries) {
      testWidgets(
        '$name: iOS keeps the autocorrection its Telex conversion rides on',
        (tester) async {
          final config = await attachedConfig(tester, field);
          expect(config['autocorrect'], isTrue);
          expect(config['enableSuggestions'], isTrue);
          expect(
            config['smartQuotesType'],
            SmartQuotesType.disabled.index.toString(),
          );
        },
        variant: TargetPlatformVariant.only(TargetPlatform.iOS),
      );

      testWidgets(
        '$name: Android composes with suggestions and corrects nothing',
        (tester) async {
          final config = await attachedConfig(tester, field);
          expect(config['enableSuggestions'], isTrue);
          expect(config['autocorrect'], isFalse);
        },
        variant: TargetPlatformVariant.only(TargetPlatform.android),
      );
    }
  });

  // ⚠️ **The sheet's own bar, not the page's.** No chevron in it: Cancel ends
  // the SEARCH and leaves the sheet up on its tabs, and Back steps out of the
  // search first and closes the sheet only after — never leaves the agent.
  testWidgets('Find: Back ends the search, then Find — no Cancel to find', (
    tester,
  ) async {
    final app = _app([
      _machine('box', [_agent('3188', minutesAgo: 4)]),
    ]);
    addTearDown(app.dispose);
    var closed = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalSearchOverlay(
            notifier: app,
            animation: const AlwaysStoppedAnimation(1),
            onClose: () => closed++,
          ),
        ),
      ),
    );
    await tester.pump();
    // The field at the top, and no Cancel: a swipe or Back is the way out.
    expect(find.byType(TtyField), findsOneWidget);

    Future<void> search() async {
      await tester.tap(find.byType(TextField));
      await tester.pump();
      await tester.enterText(find.byType(TextField), '31');
      await tester.pump();
    }

    Future<void> back() async {
      await tester.binding.handlePopRoute();
      await tester.pump();
    }

    expect(find.text('Cancel'), findsNothing);
    // Back ends the search and leaves Find up, then closes it.
    await search();
    await back();
    expect(closed, 0);
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      '',
    );
    await back();
    expect(closed, 1);
  });
}
