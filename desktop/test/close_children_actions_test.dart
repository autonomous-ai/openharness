// Stop Harness, Delete and Pause as a person meets them when the harness
// started others: the warning first, then the close (#5704).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/delete_agent_dialog.dart';
import 'package:harness/widgets/delete_harness_dialog.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/workspace_tools.dart';
import 'support/resource_picker.dart';
import 'support/restart_connection.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

/// This computer's daemon: every request in [order], `agent_messages`
/// answered by [children] and [keep], Delete's review and delete answered at
/// once, Stop held in `stopReplies`.
class _Daemon extends RestartConnection {
  final order = <String>[];
  final purges = <Map<String, dynamic>>[];
  Future<Map<String, dynamic>> Function() children = () async => _counted(1);
  Map<String, dynamic> keep = {'notKept': <Object>[]};

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (type == 'agent_messages') {
      final action = payload['action'] as String;
      order.add(payload['keep'] == false ? '$action:drop' : action);
      return action == 'children' ? children() : Future.value(keep);
    }
    if (type == 'agent_delete' || type == 'agent_purge') order.add(type);
    if (type == 'agent_purge') {
      purges.add(payload);
      return Future.value(
        payload['mode'] == 'inspect'
            ? {'reviewId': 'review-1'}
            : {'deleted': true, 'sessionDeleted': true},
      );
    }
    return super.request(type, payload: payload, timeout: timeout);
  }
}

Map<String, dynamic> _counted(int here) => {
  'here': here,
  'away': <Object>[],
  'notAsked': <Object>[],
};

const _studio = {'machineId': 'm2', 'name': 'Mac Studio', 'count': 1};

final _builder08 = Agent(
  id: 'b8',
  name: 'Builder08',
  engine: 'claude',
  sessionId: 'conversation',
  createdAt: DateTime.utc(2026, 12, 18),
  terminalAvailable: true,
);

const _notKept = 'Mac Studio did not keep them: they close with Builder08.';

/// Machine `m`, with Builder08 running on it; [here]: it is this computer,
/// which the warning calls "here".
AppNotifier _app(_Daemon daemon, {Agent? agent, bool here = true}) {
  final app = createApp(connectionForTest: (_) => daemon);
  addTearDown(app.dispose);
  app.stateOf('m')!
    ..localOnly = here
    ..nodeOnline = true
    ..agents = [agent ?? _builder08];
  return app;
}

/// A button that opens [open], as a pane's menu or a command does.
Future<void> _host(
  WidgetTester tester,
  Future<void> Function(BuildContext context) open,
) => tester.pumpWidget(
  MaterialApp(
    home: Scaffold(
      body: Builder(
        builder: (context) => TextButton(
          onPressed: () => open(context),
          child: const Text('open'),
        ),
      ),
    ),
  ),
);

Future<void> _tap(WidgetTester tester, String label) async {
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'Stop Harness: the warning first; Only keeps before agent_delete; Cancel stops nothing',
    (tester) async {
      final daemon = _Daemon()
        ..children = (() async => {
          ..._counted(2),
          'away': [_studio],
        })
        ..keep = {
          'notKept': [_studio],
        };
      final app = _app(daemon);
      await _host(
        tester,
        (context) => confirmDeleteAgent(context, app, 'm', 'b8', 'Builder08'),
      );

      await _tap(tester, 'open');
      expect(find.text('Close Builder08?'), findsOneWidget);
      expect(
        find.text('It started 3 harnesses: 2 here, 1 on Mac Studio.'),
        findsOneWidget,
      );
      expect(find.text('Stop Harness'), findsNothing);
      await _tap(tester, 'Cancel');
      expect(find.text('Close Builder08?'), findsNothing);
      expect(find.text('Stop Harness'), findsNothing);
      expect(daemon.order, ['children']);

      await _tap(tester, 'open');
      await _tap(tester, 'Only Builder08');
      // The choice stands for Stop's confirmation: it is already stopping.
      expect(find.text('Stop Harness'), findsOneWidget);
      expect(find.text('Stopping…'), findsOneWidget);
      expect(daemon.order, [
        'children',
        'children',
        'keep_children',
        'agent_delete',
      ]);
      expect(daemon.stops, ['b8']);

      daemon.stopReplies.single.complete({'deleted': true});
      await tester.pumpAndSettle();
      // Said after the close, where the Stop prompt says its own.
      expect(find.text(_notKept), findsOneWidget);
      await _tap(tester, 'Close');
      expect(find.text('Stop Harness'), findsNothing);
    },
  );

  testWidgets(
    'Delete: the warning, then the Delete prompt; Cancel deletes nothing',
    (tester) async {
      final daemon = _Daemon()
        ..keep = {
          'notKept': [_studio],
        };
      final app = _app(daemon, here: false);
      await _host(
        tester,
        (context) => confirmDeleteHarness(context, app, 'm', 'b8', 'Builder08'),
      );

      await _tap(tester, 'open');
      expect(find.text('Close Builder08?'), findsOneWidget);
      expect(find.textContaining('It started 1 harness on '), findsOneWidget);
      expect(find.text('Delete Harness'), findsNothing);
      await _tap(tester, 'Cancel');
      expect(find.text('Delete Harness'), findsNothing);
      expect(daemon.purges, isEmpty);

      await _tap(tester, 'open');
      await _tap(tester, 'Only Builder08');
      // Delete erases the conversation, so its own prompt follows.
      expect(find.text('Delete Harness'), findsOneWidget);
      expect(daemon.purges, isEmpty);
      await tester.tap(find.byKey(const Key('agent-delete-confirm')));
      await tester.pumpAndSettle();
      expect(daemon.order, [
        'children',
        'children',
        'keep_children',
        'agent_purge',
        'agent_purge',
      ]);
      expect(find.text('Deleted. $_notKept'), findsOneWidget);
    },
  );

  group('Pause', () {
    Future<_Daemon> openPicker(WidgetTester tester) async {
      final daemon = _Daemon();
      final app = _app(daemon, here: false);
      app.stateOf('m')!.connectionStatus = ConnectionStatus.connected;
      app.rememberOpenedHarness('m', 'b8');
      app.adoptSessionForTest(terminal('a0', []));
      await mount(tester, app);
      await openWorkspaceTool(tester, 'harnesses');
      await tester.pump();
      await selectResource(tester, 'b8');
      return daemon;
    }

    // The selected row's Stop, which pauses a harness that can open again.
    Future<void> pause(WidgetTester tester) async {
      await tester.tap(
        find.byKey(const ValueKey('resource-action:picker.resource_toggle')),
      );
      await tester.pumpAndSettle();
    }

    testWidgets(
      'Pause: the warning first; Close all pauses it; Cancel leaves it running',
      (tester) async {
        final daemon = await openPicker(tester);

        await pause(tester);
        expect(find.text('Close Builder08?'), findsOneWidget);
        await _tap(tester, 'Cancel');
        expect(find.text('Close Builder08?'), findsNothing);
        expect(daemon.stops, isEmpty);

        await pause(tester);
        daemon.inventory = Completer<Map<String, dynamic>>();
        await _tap(tester, 'Close all');
        expect(daemon.order, [
          'children',
          'children',
          'keep_children:drop',
          'agent_delete',
        ]);
        expect(daemon.stops, ['b8']);
        daemon.stopReplies.single.complete({'deleted': true});
        daemon.inventory!.complete({'agents': <Object>[]});
        await tester.pumpAndSettle();
        await tester.pumpWidget(const SizedBox());
      },
    );

    testWidgets('Pause after Only says a computer that did not keep them', (
      tester,
    ) async {
      final daemon = await openPicker(tester)
        ..keep = {
          'notKept': [_studio],
        };

      await pause(tester);
      daemon.inventory = Completer<Map<String, dynamic>>();
      await _tap(tester, 'Only Builder08');
      expect(daemon.stops, ['b8']);
      daemon.stopReplies.single.complete({'deleted': true});
      daemon.inventory!.complete({
        'agents': [
          {
            'id': 'b8',
            'name': 'Builder08',
            'engine': 'claude',
            'sessionId': 'conversation',
            'status': 'stopped',
          },
        ],
      });
      await tester.pumpAndSettle();
      expect(find.textContaining(_notKept), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  });

  testWidgets(
    'Stop Harness when the ask fails: the warning with no count; Cancel stops nothing',
    (tester) async {
      final daemon = _Daemon()
        ..children = () => Future.error(
          const WsRequestFailure(
            responseType: 'agent_messages_result',
            code: 'MESSAGES_UNAVAILABLE',
          ),
        );
      final app = _app(daemon);
      await _host(
        tester,
        (context) => confirmDeleteAgent(context, app, 'm', 'b8', 'Builder08'),
      );

      await _tap(tester, 'open');
      expect(find.text('Close Builder08?'), findsOneWidget);
      expect(find.text('Could not check what it started.'), findsOneWidget);
      // No count: no number stands alone, only Builder08's own digits.
      expect(find.textContaining(RegExp(r'\b\d')), findsNothing);
      expect(find.text('Close all'), findsOneWidget);
      expect(find.text('Only Builder08'), findsOneWidget);
      await _tap(tester, 'Cancel');
      expect(find.text('Stop Harness'), findsNothing);
      expect(daemon.stops, isEmpty);
      expect(daemon.order, ['children']);
    },
  );

  testWidgets("a stopped harness's Delete asks nothing", (tester) async {
    final daemon = _Daemon();
    final app = _app(
      daemon,
      agent: Agent(
        id: 'b8',
        name: 'Builder08',
        engine: 'claude',
        sessionId: 'conversation',
        createdAt: DateTime.utc(2026, 12, 18),
        status: 'stopped',
      ),
    );
    await _host(
      tester,
      (context) => confirmDeleteHarness(context, app, 'm', 'b8', 'Builder08'),
    );

    await _tap(tester, 'open');
    expect(find.text('Close Builder08?'), findsNothing);
    expect(find.text('Delete Harness'), findsOneWidget);
    expect(daemon.order, isEmpty);
  });
}
