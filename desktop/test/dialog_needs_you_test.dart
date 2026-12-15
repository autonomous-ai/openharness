// An engine waiting on one of its own dialogs (an account to choose, a folder
// to trust) reaches the window as a question with no words (#5479): the
// daemon sends a code, never the screen's text. Clicked through as a person
// does it, in List: the pane's line and alert, the tab, and that looking at
// the pane is not answering it.
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';

import 'pane_list_column_test.dart' show paneListActivityInk, paneListLineInks;
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

/// The Layout chord on this platform, pressed with its modifiers held.
Future<void> _pressLayout(WidgetTester tester) async {
  final chord = appShortcuts()
      .singleWhere(
        (shortcut) =>
            shortcut.action == ShortcutAction.showLayout &&
            shortcut.activator.trigger == LogicalKeyboardKey.keyL,
      )
      .activator;
  final modifiers = [
    if (chord.meta) LogicalKeyboardKey.metaLeft,
    if (chord.control) LogicalKeyboardKey.controlLeft,
    if (chord.alt) LogicalKeyboardKey.altLeft,
    if (chord.shift) LogicalKeyboardKey.shiftLeft,
  ];
  for (final modifier in modifiers) {
    await tester.sendKeyDownEvent(modifier);
  }
  await tester.sendKeyEvent(chord.trigger);
  for (final modifier in modifiers.reversed) {
    await tester.sendKeyUpEvent(modifier);
  }
  await tester.pumpAndSettle();
}

Finder _alert(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-alert:${pane.id}'));

void main() {
  testWidgets(
    'a dialog in an agent\'s terminal shows Needs you on its pane and tab '
    'until it leaves (#5479)',
    (tester) async {
      final app = createApp(connected: true);
      final p = [
        for (var i = 0; i < 2; i++)
          app.adoptSessionForTest(terminal('a$i', [])),
      ];
      await mount(tester, app);

      // The Layout key, then List, as a person chooses it.
      await _pressLayout(tester);
      final cards = PanePreset.paletteFor(2);
      await tester.tap(
        find.descendant(
          of: find.byKey(ValueKey('layout-choice-${cards.length}')),
          matching: find.text('List'),
        ),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('pane-list')), findsOneWidget);
      expect(_alert(p[1]), findsNothing);

      // 1. The daemon announces the account dialog on p[1]'s agent.
      final announce = {
        'type': 'commander_question',
        'agentId': p[1].agentId,
        'payload': {
          'requestId': 'd_x',
          'questions': <dynamic>[],
          'dialog': 'account',
          'notification': {'id': 'd_x', 'kind': 'needsYou'},
        },
      };
      await app.handleMachineEventForTest('m', announce);
      await tester.pump();
      expect(paneListLineInks(tester, p[1]).first, (
        'Needs your input',
        paneListActivityInk(HarnessActivity.needsInput),
      ));
      expect(_alert(p[1]), findsOneWidget);
      expect(tabActivity(app, app.activeSwarm), HarnessActivity.needsInput);

      // 2. The person clicks its row: its frame shows, and it still needs
      // them. Looking is not answering.
      await tester.tap(
        find.descendant(
          of: find.byKey(ValueKey('pane-list-row:${p[1].id}')),
          matching: find.text('Session a1'),
        ),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      await tester.pump();
      expect(find.byKey(ValueKey('pane-frame:${p[1].id}')), findsOneWidget);
      expect(app.paneListSelected, p[1]);
      expect(paneListLineInks(tester, p[1]).first.$1, 'Needs your input');
      expect(_alert(p[1]), findsOneWidget);

      // 3. The same frame again (a reconnect's re-announce) is the same wait:
      // one alert, still the needs-you kind.
      await app.handleMachineEventForTest('m', announce);
      await tester.pump();
      expect(_alert(p[1]), findsOneWidget);
      expect(app.agentUnread.kindFor('m', p[1].agentId!), AlertKind.needsYou);

      // 4. The dialog leaves the screen: nothing of it stays.
      await app.handleMachineEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': p[1].agentId,
        'payload': {'requestId': 'd_x'},
      });
      await tester.pump();
      expect(paneListLineInks(tester, p[1]).first, (
        'Idle',
        paneListActivityInk(HarnessActivity.idle),
      ));
      expect(_alert(p[1]), findsNothing);
      expect(
        tabActivity(app, app.activeSwarm),
        isNot(HarnessActivity.needsInput),
      );

      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.linux,
      TargetPlatform.windows,
    }),
  );
}
