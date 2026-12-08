import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/agent_messages/pane_message_mark.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

/// The pane header's Agent Messages mark (docs/design/2026-10-10-agent-messages.md,
/// "Panes"): `→ <recipient>` on the sender, `← <sender>` on the recipient, for a
/// few seconds or until that pane is focused, beside the activity mark.
Map<String, dynamic> _changed(String id, String from, String to) => {
  'type': 'messages_changed',
  'payload': {
    'tabId': 'tab',
    'messageId': id,
    'at': 1,
    'from': {'machineId': 'm', 'agentId': from},
    'to': [
      {'machineId': 'm', 'agentId': to, 'state': 'queued'},
    ],
  },
};

void main() {
  for (final brightness in Brightness.values) {
    testWidgets('a message marks its panes for five seconds '
        '(${brightness.name})', (tester) async {
      final app = createApp(connected: true);
      final sender = terminal('a0', []), recipient = terminal('a1', []);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: brightness),
          home: Scaffold(
            body: Column(
              children: [
                for (final session in [sender, recipient])
                  Expanded(
                    child: TerminalPanel(
                      key: ValueKey(session.agentId),
                      notifier: app,
                      session: session,
                      focused: false,
                      compactHeader: true,
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
      await tester.pump();
      final panel = tester.state(find.byKey(const ValueKey('a0')));
      final mark = find.byKey(const ValueKey('pane-message-mark'));
      expect(mark, findsNothing);
      expect(find.byType(PaneMessageMarkView), findsNWidgets(2));
      final title = tester.getRect(
        find.byKey(const ValueKey('terminal-pane-title')).first,
      );

      await app.handleEventForTest('m', _changed('m0000001', 'a0', 'a1'));
      await tester.pump();
      expect(find.text('→ Agent 1'), findsOneWidget);
      expect(find.text('← Agent 0'), findsOneWidget);
      expect(
        tester.getRect(find.text('→ Agent 1')).left,
        greaterThan(title.right),
        reason: 'after the title and its activity mark',
      );
      expect(
        tester.getRect(find.byKey(const ValueKey('terminal-pane-title')).first),
        title,
      );
      expect(
        tester.state(find.byKey(const ValueKey('a0'))),
        same(panel),
        reason: 'the cached header is not rebuilt',
      );
      await tester.pump(const Duration(seconds: 4));
      expect(mark, findsNWidgets(2));
      await tester.pump(const Duration(seconds: 1, milliseconds: 100));
      expect(mark, findsNothing);
      expect(tester.takeException(), isNull);

      await app.handleEventForTest('m', {
        'type': 'messages_changed',
        'payload': {
          'limited': {'machineId': 'm', 'agentId': 'a0'},
        },
      });
      await tester.pump();
      expect(find.text('→ rate limited'), findsOneWidget);
      await tester.pump(const Duration(seconds: 61));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      sender.dispose();
      recipient.dispose();
    });
  }

  for (final brightness in Brightness.values) {
    testWidgets('the leader\'s keys mark the teammate\'s header '
        '(${brightness.name})', (tester) async {
      final app = createApp(connected: true);
      final leader = terminal('a0', []), teammate = terminal('a1', []);
      final teammatePane = app.adoptSessionForTest(teammate);
      final leaderPane = app.adoptSessionForTest(leader);
      expect(app.focusedPaneId, leaderPane.id);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: brightness),
          home: Scaffold(
            body: Column(
              children: [
                for (final (session, pane) in [
                  (leader, leaderPane),
                  (teammate, teammatePane),
                ])
                  Expanded(
                    child: TerminalPanel(
                      key: ValueKey(session.agentId),
                      notifier: app,
                      session: session,
                      focused: app.isPaneFocused(pane.id),
                      compactHeader: true,
                      // As the grid wires it: a click into the terminal
                      // focuses its tile.
                      onRendererFocus: () => app.focusPaneFromRenderer(pane.id),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
      await tester.pump();
      final mark = find.byKey(const ValueKey('pane-message-mark'));
      Map<String, dynamic> keys(String id) => {
        'type': 'messages_changed',
        'payload': {
          'tabId': 'tab',
          'messageId': id,
          'at': 1,
          'from': {'machineId': 'm', 'agentId': 'a0'},
          'to': [
            {'machineId': 'm', 'agentId': 'a1', 'state': 'delivered'},
          ],
          'keys': ['2', 'Enter'],
        },
      };

      await app.handleEventForTest('m', keys('m0000101'));
      await tester.pump();
      expect(mark, findsOneWidget, reason: 'nothing on the leader\'s pane');
      final teammateHeader = find.byKey(const ValueKey('a1'));
      final label = find.descendant(
        of: teammateHeader,
        matching: find.text('Agent 0'),
      );
      expect(label, findsOneWidget);
      // The keyboard is the bundled icon, drawn the same on every platform:
      // a text ⌨ falls back to Windows' colour emoji font.
      final keyboard = find.descendant(
        of: teammateHeader,
        matching: find.byIcon(AppIcons.keyboard),
      );
      expect(keyboard, findsOneWidget);
      expect(find.textContaining('\u2328'), findsNothing);
      expect(
        tester.widget<Icon>(keyboard).color,
        tester.widget<Text>(label).style?.color,
        reason: 'in the mark\'s ink',
      );
      expect(
        tester.getRect(keyboard).right,
        lessThan(tester.getRect(label).left),
        reason: 'before the leader\'s name',
      );
      final title = find.descendant(
        of: teammateHeader,
        matching: find.byKey(const ValueKey('terminal-pane-title')),
      );
      expect(
        tester.getRect(keyboard).left,
        greaterThan(tester.getRect(title).right),
        reason: 'after the title and its activity mark',
      );

      // A screen reader hears the mark and its tooltip.
      final semantics = tester.ensureSemantics();
      expect(
        tester.getSemantics(label),
        isSemantics(label: 'Agent 0', tooltip: 'Keys from Agent 0: 2 Enter'),
      );
      semantics.dispose();

      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      addTearDown(mouse.removePointer);
      await mouse.addPointer(location: Offset.zero);
      await mouse.moveTo(tester.getCenter(label));
      // The theme's tooltips wait half a second.
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pumpAndSettle();
      expect(find.text('Keys from Agent 0: 2 Enter'), findsOneWidget);
      await mouse.moveTo(Offset.zero);
      await tester.pumpAndSettle();

      // The person clicks into the teammate's terminal: the mark has done
      // its job.
      await tester.tap(
        find.descendant(
          of: teammateHeader,
          matching: find.byType(TerminalView),
        ),
      );
      await tester.pump();
      expect(app.focusedPaneId, teammatePane.id);
      expect(mark, findsNothing);

      // Untouched, the next one is gone after five seconds.
      await app.handleEventForTest('m', keys('m0000102'));
      await tester.pump();
      expect(label, findsOneWidget);
      await tester.pump(const Duration(seconds: 4));
      expect(mark, findsOneWidget);
      await tester.pump(const Duration(seconds: 1, milliseconds: 100));
      expect(mark, findsNothing);
      expect(tester.takeException(), isNull);
      await tester.pump(const Duration(seconds: 61));
      await tester.pumpWidget(const SizedBox());
      // The app disposes the sessions it adopted.
      app.dispose();
    });
  }

  testWidgets('focusing the pane clears its mark', (tester) async {
    final app = createApp(connected: true);
    final session = terminal('a1', []);
    final pane = app.adoptSessionForTest(session);
    app.focusedPaneId = null;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalPanel(
            notifier: app,
            session: session,
            focused: false,
            compactHeader: true,
          ),
        ),
      ),
    );
    await app.handleEventForTest('m', _changed('m0000002', 'a0', 'a1'));
    await tester.pump();
    expect(find.text('← Agent 0'), findsOneWidget);
    app.focusPane(pane.id);
    await tester.pump();
    expect(find.text('← Agent 0'), findsNothing);
    await tester.pump(const Duration(seconds: 61));
    await tester.pumpWidget(const SizedBox());
    // The app disposes the session it adopted.
    app.dispose();
  });
}
