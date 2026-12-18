import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/phone/agent_tile.dart';
import 'package:harness_mobile/phone/agents_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

/// Stop and Delete of a harness that started harnesses warn first, on a sheet: how many it started
/// and where, then Close all, `Only <name>` or Cancel. Children never close without a warning: only a
/// computer too old for the ask closes as before.
void main() {
  late _Log log;
  late AppLog before;

  setUp(() {
    before = appLog;
    appLog = log = _Log();
  });
  tearDown(() => appLog = before);

  /// The harness list of a computer named Test host, one harness on it: Builder08. [overHome]: the
  /// list is a page over another, so it can go.
  Future<(AppNotifier, ScriptedConn)> pump(
    WidgetTester tester, {
    bool stopped = false,
    bool overHome = false,
    String name = 'Builder08',
    String? title,
  }) async {
    final conn = ScriptedConn();
    conn.answers['agent_purge'] = (payload) => payload['mode'] == 'inspect'
        ? {'reviewId': 'review-1'}
        : {'deleted': true};
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => conn,
    );
    addTearDown(app.dispose);
    const machine = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'Test host',
    );
    app.machines = [machine];
    app.machineStates['m'] = MachineState(machine)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = [
        Agent(
          id: 'lead',
          name: name,
          title: title,
          engine: 'claude',
          sessionId: 's0',
          status: stopped ? 'stopped' : 'active',
          terminalAvailable: !stopped,
          createdAt: DateTime.utc(2026, 12, 18, 1),
        ),
      ];
    final page = AgentsPage(notifier: app, machineId: 'm');
    await tester.pumpWidget(
      overHome
          ? MaterialApp(
              routes: {'/': (_) => const SizedBox(), '/list': (_) => page},
              initialRoute: '/list',
            )
          : MaterialApp(home: page),
    );
    await tester.pumpAndSettle();
    return (app, conn);
  }

  Future<void> hold(WidgetTester tester, String action) async {
    await tester.longPress(find.byType(AgentTile).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text(action));
    await tester.pumpAndSettle();
  }

  Map<String, dynamic> counted(int here, [List<Object> away = const []]) => {
    'here': here,
    'away': away,
    'notAsked': <Object>[],
  };

  Map<String, dynamic> computer(String id, String name, [int? count]) => {
    'machineId': id,
    'name': name,
    'count': count,
  };

  List<Map<String, dynamic>> asks(ScriptedConn conn) =>
      conn.payloadsOf('agent_messages');

  testWidgets('Stop of a harness that started none, on an older computer, or '
      'by a guest (GUEST_NOT_ALLOWED): the Stop confirmation as before', (
    tester,
  ) async {
    for (final answer in <Map<String, dynamic> Function(Object?)>[
      (_) => counted(0),
      (_) => throw refusal('UNKNOWN_ACTION'),
      (_) => throw refusal('GUEST_NOT_ALLOWED'),
    ]) {
      final (app, conn) = await pump(tester);
      conn.answers['agent_messages'] = answer;

      await hold(tester, 'Stop Harness…');

      expect(asks(conn), [
        {
          'action': 'children',
          'agentIds': ['lead'],
          'closing': ['lead'],
        },
      ]);
      expect(find.text('Close Builder08?'), findsNothing);
      expect(find.text('Stop Builder08?'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'Stop'));
      await tester.pumpAndSettle();
      expect(conn.payloadsOf('agent_delete'), [
        {'agentId': 'lead'},
      ]);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('Stop of a stopped harness asks nothing: it stops nothing, so '
      'it closes nothing', (tester) async {
    final (_, conn) = await pump(tester, stopped: true);
    conn.answers['agent_messages'] = (_) => counted(2);

    await hold(tester, 'Stop Harness…');

    expect(asks(conn), isEmpty);
    expect(find.text('Close Builder08?'), findsNothing);
    expect(find.text('Stop Builder08?'), findsOneWidget);
  });

  testWidgets('Close all drops any keep, then stops it; Only keeps first, then '
      'stops it; Cancel sends nothing', (tester) async {
    var (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : {'notKept': <Object>[]};
    await hold(tester, 'Stop Harness…');
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(find.text('It started 2 harnesses on Test host.'), findsOneWidget);
    await tester.tap(find.text('Close all'));
    await tester.pumpAndSettle();
    // The choice stands for Stop's confirmation.
    expect(find.text('Stop Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages', 'agent_messages', 'agent_delete']);
    expect(asks(conn).last, {
      'action': 'keep_children',
      'agentIds': ['lead'],
      'keep': false,
    });
    await tester.pumpWidget(const SizedBox());

    (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children'
        ? counted(2)
        : {
            'notKept': [
              {'machineId': 'm2', 'name': 'Mac Studio'},
              {'machineId': 'm3', 'name': 'Linux box'},
            ],
          };
    await hold(tester, 'Stop Harness…');
    await tester.tap(find.text('Only Builder08'));
    await tester.pumpAndSettle();
    expect(conn.asked, ['agent_messages', 'agent_messages', 'agent_delete']);
    expect(asks(conn).last, {
      'action': 'keep_children',
      'agentIds': ['lead'],
    });
    // One line a computer, once the close went.
    expect(
      find.text(
        'Mac Studio did not keep them: they close with Builder08.\n'
        'Linux box did not keep them: they close with Builder08.',
      ),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());

    // Only whose keep fails closes nothing, and says so.
    (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children'
        ? counted(2)
        : throw refusal('MESSAGES_UNAVAILABLE');
    await hold(tester, 'Stop Harness…');
    await tester.tap(find.text('Only Builder08'));
    await tester.pumpAndSettle();
    expect(conn.asked, ['agent_messages', 'agent_messages']);
    // On the sheet, which stays for another choice.
    expect(
      find.descendant(
        of: find.byType(BottomSheet),
        matching: find.text(
          'Could not keep its harnesses. Nothing was closed.',
        ),
      ),
      findsOneWidget,
    );
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages', 'agent_messages']);
    await tester.pumpWidget(const SizedBox());

    (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (_) => counted(2);
    await hold(tester, 'Stop Harness…');
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(conn.asked, ['agent_messages']);
    expect(find.text('Stop Builder08?'), findsNothing);
  });

  testWidgets('while Only keeps them, the sheet stays and takes no other '
      'tap', (tester) async {
    final (_, conn) = await pump(tester);
    final kept = Completer<Map<String, dynamic>>();
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : kept.future;
    await hold(tester, 'Stop Harness…');

    await tester.tap(find.text('Only Builder08'));
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsOneWidget);
    for (final other in ['Only Builder08', 'Close all', 'Cancel']) {
      await tester.tap(find.text(other));
      await tester.pumpAndSettle();
    }
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(conn.asked, ['agent_messages', 'agent_messages']);

    kept.complete({'notKept': <Object>[]});
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages', 'agent_messages', 'agent_delete']);
  });

  testWidgets('while Only keeps them, a tap outside, Back or a drag down '
      'waits too', (tester) async {
    final (_, conn) = await pump(tester);
    final kept = Completer<Map<String, dynamic>>();
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : kept.future;
    await hold(tester, 'Stop Harness…');

    await tester.tap(find.text('Only Builder08'));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsOneWidget);
    await tester.drag(find.text('Close Builder08?'), const Offset(0, 600));
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsOneWidget);

    kept.complete({'notKept': <Object>[]});
    await tester.pumpAndSettle();
    expect(find.text('Close Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages', 'agent_messages', 'agent_delete']);
  });

  testWidgets('names an auto-named harness as its row does, by its title', (
    tester,
  ) async {
    final (_, conn) = await pump(tester, name: 'harness-3', title: 'Fix login');
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : {'notKept': <Object>[]};
    await hold(tester, 'Stop Harness…');

    expect(find.text('Close Fix login?'), findsOneWidget);
    expect(find.text('Only Fix login'), findsOneWidget);
  });

  testWidgets('a long name is cut with an ellipsis, so Only stays one line', (
    tester,
  ) async {
    const long =
        'a-harness-whose-name-runs-on-far-past-the-edge-of-any-phone-held-in-a-hand';
    final (_, conn) = await pump(tester, name: long);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : {'notKept': <Object>[]};
    await hold(tester, 'Stop Harness…');

    final only = tester.renderObject<RenderParagraph>(find.text('Only $long'));
    expect(only.maxLines, 1);
    expect(only.didExceedMaxLines, isTrue);
    expect(only.overflow, TextOverflow.ellipsis);
  });

  testWidgets('the page that opened it goes: the sheet goes with it, and '
      'nothing closes', (tester) async {
    final (_, conn) = await pump(tester, overHome: true);
    conn.answers['agent_messages'] = (_) => counted(2);
    final page = ModalRoute.of(tester.element(find.byType(AgentsPage)))!;
    await hold(tester, 'Stop Harness…');
    expect(find.text('Close Builder08?'), findsOneWidget);

    page.navigator!.removeRoute(page);
    await tester.pumpAndSettle();

    expect(find.byType(AgentsPage), findsNothing);
    expect(find.text('Close Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages']);
    expect(log.lines, ['info close children: cancel']);
  });

  testWidgets('the ask failed: the sheet with no count, and the three '
      'choices', (tester) async {
    final (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (_) =>
        throw refusal('MESSAGES_UNAVAILABLE');

    await hold(tester, 'Stop Harness…');

    final sheet = find.byType(BottomSheet);
    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(find.text('Could not check what it started.'), findsOneWidget);
    expect(
      find.descendant(
        of: sheet,
        // No count anywhere; the name's own digits are not one.
        matching: find.byWidgetPredicate(
          (widget) =>
              widget is Text &&
              RegExp(r'\d')
                  .hasMatch((widget.data ?? '').replaceAll('Builder08', '')),
        ),
      ),
      findsNothing,
    );
    expect(find.text('Close all'), findsOneWidget);
    expect(find.text('Only Builder08'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(conn.asked, isNot(contains('agent_delete')));
    expect(conn.asked, isNot(contains('agent_close')));
  });

  testWidgets('any other refusal (OWNER_REQUIRED): the sheet with no count', (
    tester,
  ) async {
    final (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (_) => throw refusal('OWNER_REQUIRED');

    await hold(tester, 'Stop Harness…');

    expect(find.text('Close Builder08?'), findsOneWidget);
    expect(find.text('Could not check what it started.'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(conn.asked, ['agent_messages']);
  });

  testWidgets('each other computer\'s count fills in', (tester) async {
    var (_, conn) = await pump(tester);
    var later = Completer<Map<String, dynamic>>();
    conn.answers['agent_messages'] = (payload) => payload['away'] == true
        ? later.future
        : {
            'here': 1,
            'away': [computer('m2', 'Mac Studio')],
            'notAsked': [
              {'machineId': 'm3', 'name': 'Linux box'},
            ],
          };
    await hold(tester, 'Stop Harness…');
    expect(
      find.text('It started 1 harness on Test host. Counting on Mac Studio…'),
      findsOneWidget,
    );
    expect(
      find.text(
        'Linux box did not answer: its harnesses close when it is back, '
        'unless you keep them there.',
      ),
      findsOneWidget,
    );
    later.complete({
      'here': 1,
      'away': [computer('m2', 'Mac Studio', 2)],
      'notAsked': [
        {'machineId': 'm3', 'name': 'Linux box'},
      ],
    });
    await tester.pumpAndSettle();
    expect(
      find.text('It started 3 harnesses: 1 on Test host, 2 on Mac Studio.'),
      findsOneWidget,
    );
    expect(asks(conn), [
      {
        'action': 'children',
        'agentIds': ['lead'],
        'closing': ['lead'],
      },
      {
        'action': 'children',
        'agentIds': ['lead'],
        'closing': ['lead'],
        'away': true,
      },
    ]);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    await tester.pumpWidget(const SizedBox());

    // A failed second answer: each computer still counting did not answer.
    (_, conn) = await pump(tester);
    later = Completer<Map<String, dynamic>>();
    conn.answers['agent_messages'] = (payload) => payload['away'] == true
        ? later.future
        : counted(1, [computer('m2', 'Mac Studio')]);
    await hold(tester, 'Stop Harness…');
    later.completeError(const WsRequestTimeout('agent_messages'));
    await tester.pumpAndSettle();
    expect(find.text('It started 1 harness on Test host.'), findsOneWidget);
    expect(
      find.text(
        'Mac Studio did not answer: its harnesses close when it is back, '
        'unless you keep them there.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('Delete of a running harness with children warns first', (
    tester,
  ) async {
    var (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children' ? counted(2) : {'notKept': <Object>[]};
    await hold(tester, 'Delete Harness…');
    expect(find.text('Close Builder08?'), findsOneWidget);
    await tester.tap(find.text('Close all'));
    await tester.pumpAndSettle();
    // Delete erases the conversation, so its own prompt follows.
    expect(find.text('Delete Builder08?'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, 'Delete'));
    await tester.pumpAndSettle();
    expect(
      [for (final payload in conn.payloadsOf('agent_purge')) payload['mode']],
      ['inspect', 'delete'],
    );
    await tester.pumpWidget(const SizedBox());

    // Only, then Cancel on Delete's prompt: nothing closed, so no computer's line.
    (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (payload) =>
        payload['action'] == 'children'
        ? counted(2)
        : {
            'notKept': [
              {'machineId': 'm2', 'name': 'Mac Studio'},
            ],
          };
    await hold(tester, 'Delete Harness…');
    await tester.tap(find.text('Only Builder08'));
    await tester.pumpAndSettle();
    expect(find.text('Delete Builder08?'), findsOneWidget);
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(conn.payloadsOf('agent_purge'), isEmpty);
    expect(find.textContaining('did not keep them'), findsNothing);
    await tester.pumpWidget(const SizedBox());

    (_, conn) = await pump(tester);
    conn.answers['agent_messages'] = (_) => counted(2);
    await hold(tester, 'Delete Harness…');
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(find.text('Delete Builder08?'), findsNothing);
    expect(conn.asked, ['agent_messages']);
    await tester.pumpWidget(const SizedBox());

    // A stopped harness's children closed with it: its Delete asks nothing.
    (_, conn) = await pump(tester, stopped: true);
    conn.answers['agent_messages'] = (_) => counted(2);
    await hold(tester, 'Delete Harness…');
    expect(find.text('Delete Builder08?'), findsOneWidget);
    expect(conn.asked, isNot(contains('agent_messages')));
  });

  testWidgets('each choice is logged once by kind, with no name', (
    tester,
  ) async {
    for (final button in ['Close all', 'Only Builder08', 'Cancel']) {
      final (_, conn) = await pump(tester);
      conn.answers['agent_messages'] = (payload) =>
          payload['action'] == 'children'
          ? counted(2)
          : {'notKept': <Object>[]};
      await hold(tester, 'Stop Harness…');
      await tester.tap(find.text(button));
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox());
    }
    expect(log.lines, [
      'info close children: all',
      'info close children: only',
      'info close children: cancel',
    ]);
  });
}

/// The `close` lines only.
class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) {
    if (category == 'close') lines.add('${level.name} $category $message');
  }
}
