// Closing a pane or a tab, and Change agent, as a person does: an agent that
// started harnesses warns first, Close all, Only or Cancel (#5704).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'keymap_host_test.dart' show key;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

/// A computer's daemon: `agent_messages` answered by [children] and [keep],
/// `agent_close` as a daemon closes an idle harness. Every request is kept.
class _Daemon extends WsConn {
  _Daemon(String machineId)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  late AppNotifier app;
  final sent = <(String, Map<String, dynamic>)>[];
  Future<Map<String, dynamic>> Function(
    Map<String, dynamic> payload,
    Duration timeout,
  )
  children = (_, _) async => _counted(0);
  Map<String, dynamic> keep = {'notKept': <Object>[]};

  /// What `agent_close`'s inspect says the harness is doing.
  String activity = 'idle';

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    sent.add((type, Map.of(payload)));
    if (type == 'agent_messages') {
      return payload['action'] == 'children'
          ? children(payload, timeout)
          : keep;
    }
    if (type != 'agent_close') return {};
    if (payload['mode'] == 'inspect') return {'activity': activity};
    await app.handleEventForTest(machineId, {
      'type': 'agent_deleted',
      'payload': {'agentId': payload['agentId']},
    });
    return {'closed': true};
  }

  /// Each Agent Messages request's payload, in order.
  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in sent)
      if (type == 'agent_messages') payload,
  ];

  /// The asks, keeps and closes sent, in order: Agent Messages by action
  /// (`:drop` for Close all's), `agent_close` by mode.
  List<String> get steps => [
    for (final (type, payload) in sent)
      if (type == 'agent_messages')
        '${payload['action']}${payload['keep'] == false ? ':drop' : ''}'
      else if (type == 'agent_close')
        'close:${payload['mode']}',
  ];
}

Map<String, dynamic> _counted(
  int here, {
  List<Map<String, Object?>> away = const [],
}) => {'here': here, 'away': away, 'notAsked': <Object>[]};

Agent _agent(String id) => Agent(
  id: id,
  name: 'Work $id',
  engine: 'codex',
  sessionId: 'conversation-$id',
  createdAt: DateTime.utc(2026, 12, 18, 12),
  closeSupported: true,
  terminalAvailable: true,
  resumeMode: 'conversation',
);

Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
);

void main() {
  late AppNotifier app;
  late _Daemon daemon;
  late _Daemon studio;
  setUp(() {
    daemon = _Daemon('m');
    studio = _Daemon('m2');
    app = createApp(
      connected: true,
      connectionForTest: (machineId) => machineId == 'm2' ? studio : daemon,
    );
    daemon.app = app;
    studio.app = app;
    app.stateOf('m')!
      ..localOnly = true
      ..agents = [_agent('a0'), _agent('a1')];
  });
  tearDown(() => app.dispose());

  bool running(String id, [String machineId = 'm']) => app
      .stateOf(machineId)!
      .agents
      .any((agent) => agent.id == id && !agent.isStopped);

  testWidgets(
    'closing a pane whose harness started none closes it as before, with no warning',
    (tester) async {
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pumpAndSettle();
      expect(find.text('Close Work a0?'), findsNothing);
      expect(daemon.steps, ['children', 'close:inspect', 'close:idle']);
      expect(app.allPanes, isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a parent on an older computer (UNKNOWN_ACTION): the pane closes as before, with no warning',
    (tester) async {
      daemon.children = (_, _) => Future.error(
        WsRequestFailure(
          responseType: 'agent_messages_result',
          code: 'UNKNOWN_ACTION',
        ),
      );
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pumpAndSettle();
      expect(find.text('Close Work a0?'), findsNothing);
      expect(daemon.steps, ['children', 'close:inspect', 'close:idle']);
      expect(app.allPanes, isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a guest on a shared computer (GUEST_NOT_ALLOWED): nothing to count, the pane closes as before',
    (tester) async {
      daemon.children = (_, _) => Future.error(
        WsRequestFailure(
          responseType: 'agent_messages_result',
          code: 'GUEST_NOT_ALLOWED',
        ),
      );
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pumpAndSettle();
      expect(find.text('Close Work a0?'), findsNothing);
      expect(daemon.steps, ['children', 'close:inspect', 'close:idle']);
      expect(app.allPanes, isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'any other refusal (OWNER_REQUIRED): the pane still warns, with no count',
    (tester) async {
      daemon.children = (_, _) => Future.error(
        WsRequestFailure(
          responseType: 'agent_messages_result',
          code: 'OWNER_REQUIRED',
        ),
      );
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pumpAndSettle();
      expect(find.text('Close Work a0?'), findsOneWidget);
      expect(find.text('Could not check what it started.'), findsOneWidget);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(daemon.steps, ['children']);
      expect(app.panes, [pane]);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'the ask fails (no answer in 15 s): the pane still warns, with no count; Cancel keeps it',
    (tester) async {
      Duration? waited;
      daemon.children = (_, timeout) async {
        waited = timeout;
        await Future<void>.delayed(timeout);
        throw const WsRequestTimeout('agent_messages');
      };
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pump();
      expect(find.text('Close Work a0?'), findsNothing);
      await tester.pump(const Duration(seconds: 15));
      await tester.pumpAndSettle();
      expect(waited, const Duration(seconds: 15));
      expect(find.text('Close Work a0?'), findsOneWidget);
      expect(find.text('Could not check what it started.'), findsOneWidget);
      for (final label in ['Close all', 'Only Work a0', 'Cancel']) {
        expect(_button(label), findsOneWidget);
      }
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(daemon.steps, ['children']);
      expect(app.panes, [pane]);
      expect(running('a0'), isTrue);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Close all: the warning, then the close', (tester) async {
    daemon.children = (_, _) async => _counted(2);
    final pane = app.adoptSessionForTest(terminal('a0', []));
    await mount(tester, app);
    unawaited(app.requestClosePane(pane.id));
    await tester.pumpAndSettle();
    expect(find.text('Close Work a0?'), findsOneWidget);
    expect(find.text('It started 2 harnesses here.'), findsOneWidget);
    expect(daemon.steps, ['children']);
    await tester.tap(_button('Close all'));
    await tester.pumpAndSettle();
    expect(daemon.steps, [
      'children',
      'keep_children:drop',
      'close:inspect',
      'close:idle',
    ]);
    expect(app.allPanes, isEmpty);
    expect(running('a0'), isFalse);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Only: keep_children before agent_close', (tester) async {
    daemon
      ..children = ((_, _) async => _counted(2))
      ..keep = {
        'notKept': [
          {'machineId': 'm2', 'name': 'Mac Studio'},
        ],
      };
    final pane = app.adoptSessionForTest(terminal('a0', []));
    await mount(tester, app);
    unawaited(app.requestClosePane(pane.id));
    await tester.pumpAndSettle();
    await tester.tap(_button('Only Work a0'));
    await tester.pumpAndSettle();
    expect(daemon.steps, [
      'children',
      'keep_children',
      'close:inspect',
      'close:idle',
    ]);
    expect(daemon.messages[1]['agentIds'], ['a0']);
    expect(app.allPanes, isEmpty);
    // A computer that did not keep them is said where the pane says its own.
    expect(
      find.text('Mac Studio did not keep them: they close with Work a0.'),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'Only, then a working session\'s Cancel: the pane stays, and no line says what closed',
    (tester) async {
      daemon
        ..activity = 'working'
        ..children = ((_, _) async => _counted(2))
        ..keep = {
          'notKept': [
            {'machineId': 'm2', 'name': 'Mac Studio'},
          ],
        };
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      unawaited(app.requestClosePane(pane.id));
      await tester.pumpAndSettle();
      await tester.tap(_button('Only Work a0'));
      await tester.pumpAndSettle();
      // The session close's own review: Cancel keeps it running.
      expect(_button('Stop'), findsOneWidget);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(app.panes, [pane]);
      expect(running('a0'), isTrue);
      expect(
        find.text('Mac Studio did not keep them: they close with Work a0.'),
        findsNothing,
      );
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Cancel: nothing closed, nothing kept, the pane stays', (
    tester,
  ) async {
    daemon.children = (_, _) async => _counted(2);
    final pane = app.adoptSessionForTest(terminal('a0', []));
    await mount(tester, app);
    unawaited(app.requestClosePane(pane.id));
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Close Work a0?'), findsNothing);
    expect(daemon.steps, ['children']);
    expect(app.panes, [pane]);
    expect(running('a0'), isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the other computers fill in: Counting… then 1 on Mac Studio', (
    tester,
  ) async {
    final second = Completer<Map<String, dynamic>>();
    daemon.children = (payload, _) async => payload['away'] == true
        ? second.future
        : _counted(
            0,
            away: [
              {'machineId': 'm2', 'name': 'Mac Studio', 'count': null},
            ],
          );
    final pane = app.adoptSessionForTest(terminal('a0', []));
    await mount(tester, app);
    unawaited(app.requestClosePane(pane.id));
    await tester.pumpAndSettle();
    expect(find.text('Counting on Mac Studio…'), findsOneWidget);
    second.complete(
      _counted(
        0,
        away: [
          {'machineId': 'm2', 'name': 'Mac Studio', 'count': 1},
        ],
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('It started 1 harness on Mac Studio.'), findsOneWidget);
    await tester.tap(_button('Cancel'));
    await tester.pumpAndSettle();
    expect(app.panes, [pane]);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a tab on two computers: one warning with the total, each computer asked once',
    (tester) async {
      const studioMachine = Machine(
        machineId: 'm2',
        authMode: MachineAuthMode.remote,
        name: 'Mac Studio',
      );
      app.machines = [...app.machines, studioMachine];
      app.machineStates['m2'] = MachineState(studioMachine)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..agents = [_agent('s0')];
      daemon.children = (_, _) async => _counted(2);
      studio.children = (_, _) async => _counted(1);
      app.adoptSessionForTest(terminal('a0', []));
      app.adoptSessionForTest(terminal('a1', []));
      app.adoptSessionForTest(
        TerminalSession(
            machineId: 'm2',
            agentId: 's0',
            agentName: 'Session s0',
            engineId: 'codex',
            send: (_, _) async => true,
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-s0',
      );
      final tab = app.activeSwarm;
      await mount(tester, app);
      unawaited(app.requestCloseSwarm(tab.id));
      await tester.pumpAndSettle();
      expect(find.text('Close 3 harnesses?'), findsOneWidget);
      expect(
        find.text('It started 3 harnesses: 2 here, 1 on Mac Studio.'),
        findsOneWidget,
      );
      expect(daemon.steps, ['children']);
      expect(daemon.messages.single['agentIds'], ['a0', 'a1']);
      expect(studio.steps, ['children']);
      expect(studio.messages.single['agentIds'], ['s0']);
      // Both computers hear the tab's every harness: none of them is counted
      // as a child left behind.
      for (final asked in [daemon, studio]) {
        expect(
          asked.messages.single['closing'],
          unorderedEquals(['a0', 'a1', 's0']),
        );
      }
      await tester.tap(_button('Close all'));
      await tester.pumpAndSettle();
      expect(daemon.steps.where((s) => s == 'children'), hasLength(1));
      expect(studio.steps.where((s) => s == 'children'), hasLength(1));
      expect(daemon.steps, contains('keep_children:drop'));
      expect(studio.steps, contains('keep_children:drop'));
      expect(app.swarms, isNot(contains(tab)));
      expect(running('a0') || running('a1') || running('s0', 'm2'), isFalse);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Change agent: the warning first; Cancel leaves it on its agent',
    (tester) async {
      daemon.children = (_, _) async => _counted(2);
      app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      await tester.tap(find.byKey(const ValueKey('pane-agent-control')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const ValueKey('swarm-search-input')),
        '& claude',
      );
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.text('Close Work a0?'), findsOneWidget);
      expect(find.text('It started 2 harnesses here.'), findsOneWidget);
      expect(daemon.steps, ['children']);
      await tester.tap(_button('Cancel'));
      await tester.pumpAndSettle();
      expect(daemon.steps, ['children']);
      expect(
        app.stateOf('m')!.agents.singleWhere((a) => a.id == 'a0').engine,
        'codex',
      );
      expect(running('a0'), isTrue);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Change agent to its current agent: no warning', (tester) async {
    daemon.children = (_, _) async => _counted(2);
    app.adoptSessionForTest(terminal('a0', []));
    await mount(tester, app);
    await tester.tap(find.byKey(const ValueKey('pane-agent-control')));
    await tester.pump();
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      '& codex',
    );
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    // Nothing switches, so nothing it started closes: nothing to ask.
    expect(find.text('Close Work a0?'), findsNothing);
    expect(daemon.steps, isEmpty);
    expect(running('a0'), isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  group('the terminal keeps its keys while the ask is out', () {
    // Made in the test's own zone, so its answer lands within a pump.
    late Completer<Map<String, dynamic>> asked;
    void holdAsk() {
      asked = Completer<Map<String, dynamic>>();
      daemon.children = (_, _) => asked.future;
    }

    bool typing(WidgetTester tester) => tester
        .widget<TerminalView>(find.byType(TerminalView))
        .focusNode!
        .hasFocus;

    testWidgets('closing a pane', (tester) async {
      holdAsk();
      final pane = app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      await tester.pumpAndSettle();
      expect(typing(tester), isTrue);
      unawaited(app.requestClosePane(pane.id));
      await tester.pump();
      await tester.pump();
      expect(daemon.steps, ['children']);
      expect(typing(tester), isTrue);
      // None: the close goes on, as before.
      asked.complete(_counted(0));
      await tester.pumpAndSettle();
      expect(daemon.steps, ['children', 'close:inspect', 'close:idle']);
      expect(app.allPanes, isEmpty);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets(
      'another dialog opened meanwhile: the warning cannot open, and says so',
      (tester) async {
        holdAsk();
        final pane = app.adoptSessionForTest(terminal('a0', []));
        await mount(tester, app);
        unawaited(app.requestClosePane(pane.id));
        await tester.pump();
        await key(tester, LogicalKeyboardKey.slash, cmd: true);
        await tester.pumpAndSettle();
        asked.complete(_counted(2));
        await tester.pumpAndSettle();
        expect(find.text('Close Work a0?'), findsNothing);
        expect(
          find.text('Another dialog is open. Nothing was closed.'),
          findsOneWidget,
        );
        expect(daemon.steps, ['children']);
        expect(app.panes, [pane]);
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('Stop Harness', (tester) async {
      holdAsk();
      app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      await key(tester, LogicalKeyboardKey.keyP, cmd: true, shift: true);
      await tester.enterText(
        find.byKey(const ValueKey('swarm-search-input')),
        '> stop',
      );
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pump();
      await tester.pump();
      expect(daemon.steps, ['children']);
      expect(typing(tester), isTrue);
      asked.complete(_counted(0));
      await tester.pumpAndSettle();
      expect(find.text('Stop Harness'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
    });
  });
}
