// The tmux server holding every agent ended (#5407). The agents survived, but
// the daemon said each was deleted, and the window closed every tab's panes and
// queued `pane.remove` and `tab.close` on the desk. Now it says each is saved
// (`agent_synced`, status stopped): every pane stays where it was, says Stopped
// with Open, and Open resumes the agent into that same pane.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/terminal_pane.dart';

import 'support/desk_api.dart';
import 'support/restart_connection.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

/// What the daemon sends for an agent whose terminal server ended: the saved
/// harness's frame (backendSocket.ts `publishStoppedAgent`).
Map<String, dynamic> savedFrame(String id) => {
  'type': 'agent_synced',
  'payload': {
    'agent': {
      'id': id,
      'name': 'Agent $id',
      'engine': 'codex',
      'sessionId': 'conversation-$id',
      'status': 'stopped',
      'tmuxPane': null,
      'terminal': {'available': false, 'primary': '', 'runtimes': []},
    },
  },
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'a vanished terminal server keeps every agent in its tab and pane, and Open puts each back there',
    (tester) async {
      final connection = RestartConnection();
      final app = createApp(
        connectionForTest: (_) => connection,
        connected: true,
      );
      addTearDown(app.dispose);
      final ids = ['a0', 'a1', 'a2', 'a3', 'a4'];
      app.stateOf('m')!.agents = [
        for (final id in ids)
          Agent(
            id: id,
            name: 'Agent $id',
            engine: 'codex',
            sessionId: 'conversation-$id',
            terminalAvailable: true,
          ),
      ];
      // Two tabs: three agents in the first, two in the second.
      app.renameSwarm(app.activeSwarmId, 'Build');
      for (final id in ids.take(3)) {
        app.adoptSessionForTest(terminal(id, []));
      }
      app.newSwarm(name: 'Review');
      for (final id in ids.skip(3)) {
        app.adoptSessionForTest(terminal(id, []));
      }
      final api = DeskApi();
      app.api = api;
      await app.deskStartForTest();
      await app.deskFlushForTest();

      // Each tab's id, name, pane objects and their agents, in order.
      List<List<Object?>> layout() => [
        for (final tab in app.swarms)
          [
            tab.id,
            tab.name,
            tab.panes.toList(),
            tab.panes.map((p) => p.agentId).toList(),
          ],
      ];
      final before = layout();
      final deskBefore = api.doc.tabs.map((t) => t.toJson()).toList();
      expect(before.map((t) => t[3]), [
        ids.take(3).toList(),
        ids.skip(3).toList(),
      ]);
      expect(api.doc.tabs.expand((t) => t.panes), hasLength(5));
      api.batches.clear();

      // The server ends: every agent on it arrives saved.
      for (final id in ids) {
        await app.handleEventForTest('m', savedFrame(id));
      }
      await app.deskFlushForTest();

      // A full reread of the machine lists them saved too: it sweeps none away.
      connection.inventory = Completer<Map<String, dynamic>>()
        ..complete({
          'agents': [
            for (final id in ids)
              (savedFrame(id)['payload'] as Map<String, dynamic>)['agent'],
          ],
        });
      await app.reloadMachineData('m');
      await app.deskFlushForTest();

      final queued = api.batches.expand((batch) => batch).toList();
      expect(
        queued.where(
          (op) => op['op'] == 'pane.remove' || op['op'] == 'tab.close',
        ),
        isEmpty,
      );
      expect(app.deskSyncForTest.pending, isEmpty);
      expect(layout(), before);
      expect(api.doc.tabs.map((t) => t.toJson()).toList(), deskBefore);
      for (final id in ids) {
        expect(
          app.stateOf('m')!.agents.firstWhere((a) => a.id == id).isStopped,
          isTrue,
        );
      }

      // Each pane says Stopped with Open; Open resumes its agent into it.
      await mount(tester, app);
      final opened = <String>[];
      for (final tab in before) {
        final panes = tab[2] as List<TerminalPane>;
        app.selectSwarm(tab[0] as String);
        await tester.pump(const Duration(milliseconds: 500));
        expect(
          find.text(
            'This harness is stopped. Open it to continue your saved conversation.',
          ),
          findsNWidgets(panes.length),
        );
        final open = find.widgetWithText(TextButton, 'Open');
        expect(open, findsNWidgets(panes.length));
        for (var n = 0; n < panes.length; n++) {
          // A pane laid out past the window's edge is opened the way its
          // button does it.
          final onScreen = open.hitTestable();
          if (onScreen.evaluate().isNotEmpty) {
            await tester.tap(onScreen.first);
          } else {
            final stopped = panes.firstWhere(
              (pane) => !connection.requests.any(
                (request) => request['agentId'] == pane.agentId,
              ),
            );
            app.openSavedPane(stopped.id).ignore();
          }
          await tester.pump();
          final request = connection.requests.last;
          final agentId = request['agentId'] as String;
          opened.add(agentId);
          connection.restartReplies.last.complete(
            restartReceipt(
              request['creationId'] as String,
              agentId: agentId,
              sessionId: 'conversation-$agentId',
            ),
          );
          await tester.pump();
          await tester.pump();
        }
        expect(find.widgetWithText(TextButton, 'Open'), findsNothing);
      }
      expect(connection.types, everyElement('agent_resume'));
      expect(opened.toSet(), ids.toSet());
      for (final id in ids) {
        final agent = app.stateOf('m')!.agents.firstWhere((a) => a.id == id);
        expect(agent.isStopped, isFalse);
        expect(agent.terminalAvailable, isTrue);
      }
      // Every tab exactly as before: the same panes, in the same order.
      expect(layout(), before);
      await app.deskFlushForTest();
      expect(api.doc.tabs.map((t) => t.toJson()).toList(), deskBefore);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
