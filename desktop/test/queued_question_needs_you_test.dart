// A Codex question queued under its working line while it works reaches the
// window as a question frame flagged queued (#5520). The window needs nothing
// new for it: clicked through as a person does it, in List, the pane's line
// and alert, the tab, that looking at the pane is not answering it, and that
// the agent's next queued question takes the first one's place.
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

/// The daemon's frame for a queued question [id] on [agentId].
Map<String, dynamic> _queued(
  String? agentId,
  String id,
  String question,
  List<String> options,
) => {
  'type': 'commander_question',
  'agentId': agentId,
  'payload': {
    'requestId': id,
    'questions': [
      {'key': question, 'q': question, 'options': options, 'multi': false},
    ],
    'notification': {'id': id, 'kind': 'needsYou'},
    'queued': true,
  },
};

void main() {
  testWidgets(
    'a question an agent queued while it works shows Needs you on its pane '
    'and tab, and a click opens its terminal (#5520)',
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

      // 1. The daemon announces p[1]'s agent's oldest queued question.
      await app.handleMachineEventForTest(
        'm',
        _queued(p[1].agentId, 'qu_x', 'Which database should I use?', [
          'Postgres',
          'SQLite',
          'MySQL',
        ]),
      );
      await tester.pump();
      expect(paneListLineInks(tester, p[1]).first, (
        'Needs your input',
        paneListActivityInk(HarnessActivity.needsInput),
      ));
      expect(_alert(p[1]), findsOneWidget);
      expect(tabActivity(app, app.activeSwarm), HarnessActivity.needsInput);

      // 2. The person clicks its row: its terminal shows, and it still needs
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

      // 3. The agent's next queued question comes in place, with no close
      // between: still one alert mark, still the needs-you kind. Whether the
      // window alerts again for it is its own choice (plan Q1 (a)).
      await app.handleMachineEventForTest(
        'm',
        _queued(p[1].agentId, 'qu_y', 'Ship it today?', ['Yes', 'No']),
      );
      await tester.pump();
      expect(_alert(p[1]), findsOneWidget);
      expect(app.agentUnread.kindFor('m', p[1].agentId!), AlertKind.needsYou);
      expect(paneListLineInks(tester, p[1]).first.$1, 'Needs your input');

      // 4. The last question is answered: nothing of it stays.
      await app.handleMachineEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': p[1].agentId,
        'payload': {'requestId': 'qu_y'},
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
