// Delete Harness as a person uses it: open the dialog, press Delete, read what
// the daemon kept, press Close.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/delete_harness_dialog.dart';

import 'agent_purge_state_test.dart' show PurgeConnection;
import 'keymap_host_test.dart' show key;
import 'swarm_interactions_test.dart' show chord;
import 'swarm_screen_test.dart' show mount;
import 'swarm_state_test.dart' show createApp;

const _kept =
    "OpenCode's conversation is kept: other OpenCode data refers to it. Delete it in OpenCode.";

Future<AppNotifier> _open(
  WidgetTester tester,
  PurgeConnection connection,
) async {
  final app = createApp(connectionForTest: (_) => connection);
  addTearDown(app.dispose);
  app.stateOf('m')!.agents = [
    Agent(
      id: 'a0',
      name: 'OpenCode',
      engine: 'opencode',
      sessionId: 's0',
      createdAt: DateTime.utc(2026, 10, 14),
      status: 'stopped',
    ),
  ];
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () =>
                confirmDeleteHarness(context, app, 'm', 'a0', 'OpenCode'),
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  expect(find.text('Delete Harness'), findsOneWidget);
  return app;
}

void main() {
  testWidgets(
    'a delete that kept the conversation says what stayed, and Close closes',
    (tester) async {
      final connection = PurgeConnection()
        ..deleteReply = {
          'deleted': true,
          'sessionDeleted': true,
          'kept': [
            {'what': 'engine-store', 'reason': _kept},
          ],
        };
      final app = await _open(tester, connection);

      await tester.tap(find.byKey(const Key('agent-delete-confirm')));
      await tester.pumpAndSettle();

      expect(find.text('Deleted. $_kept'), findsOneWidget);
      expect(find.byKey(const Key('agent-delete-confirm')), findsNothing);
      expect(app.stateOf('m')!.agents.any((a) => a.id == 'a0'), isFalse);
      expect(
        Focus.of(tester.element(find.text('Close'))).hasPrimaryFocus,
        isTrue,
      );

      await tester.tap(find.text('Close'));
      await tester.pumpAndSettle();
      expect(find.text('Delete Harness'), findsNothing);
    },
  );

  testWidgets('a delete that kept nothing closes the dialog', (tester) async {
    final app = await _open(tester, PurgeConnection());

    await tester.tap(find.byKey(const Key('agent-delete-confirm')));
    await tester.pumpAndSettle();

    expect(find.text('Delete Harness'), findsNothing);
    expect(app.stateOf('m')!.agents.any((a) => a.id == 'a0'), isFalse);
  });

  // A Terminal keeps no conversation, so Stop is all a running one needs; a
  // stopped one has only Harness's record left, and Delete takes it out of
  // Open Harness like any stopped harness.
  Future<(AppNotifier, PurgeConnection)> openTerminalRow(
    WidgetTester tester, {
    required bool stopped,
  }) async {
    final connection = PurgeConnection();
    final app = createApp(
      connectionForTest: (_) => connection,
      connected: true,
    );
    addTearDown(app.dispose);
    final terminal = Agent(
      id: 't0',
      name: 'Old shell',
      engine: 'terminal',
      createdAt: DateTime.utc(2026, 9, 20),
      status: stopped ? 'stopped' : 'active',
      terminalAvailable: !stopped,
    );
    app.stateOf('m')!.agents.add(terminal);
    await mount(tester, app);
    await chord(tester, LogicalKeyboardKey.keyP);
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      'Old shell',
    );
    await tester.pump();
    await key(tester, LogicalKeyboardKey.backspace, cmd: true, shift: true);
    await tester.pumpAndSettle();
    return (app, connection);
  }

  testWidgets('a stopped Terminal is deleted from Open Harness', (
    tester,
  ) async {
    final (app, connection) = await openTerminalRow(tester, stopped: true);

    expect(find.text('Delete Harness'), findsOneWidget);
    // It has no conversation, and it is already stopped.
    expect(
      find.text(
        'Delete this terminal? It cannot be opened again. Project files are kept.',
      ),
      findsOneWidget,
    );
    expect(find.textContaining('conversation'), findsNothing);
    await tester.tap(find.byKey(const Key('agent-delete-confirm')));
    await tester.pumpAndSettle();

    expect(connection.purges.map((purge) => purge['mode']), [
      'inspect',
      'delete',
    ]);
    expect(connection.purges.first['agentId'], 't0');
    expect(find.text('Delete Harness'), findsNothing);
    expect(app.stateOf('m')!.agents.any((a) => a.id == 't0'), isFalse);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a running Terminal is not deleted: Stop it instead', (
    tester,
  ) async {
    final (app, connection) = await openTerminalRow(tester, stopped: false);

    expect(
      find.text('A terminal keeps no conversation. Stop it instead.'),
      findsOneWidget,
    );
    expect(find.text('Delete Harness'), findsNothing);
    expect(connection.purges, isEmpty);
    expect(app.stateOf('m')!.agents.any((a) => a.id == 't0'), isTrue);
    await tester.pumpWidget(const SizedBox());
  });
}
