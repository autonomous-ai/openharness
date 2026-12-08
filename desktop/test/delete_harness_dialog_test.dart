// Delete Harness as a person uses it: open the dialog, press Delete, read what
// the daemon kept, press Close.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/delete_harness_dialog.dart';

import 'agent_purge_state_test.dart' show PurgeConnection;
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
}
