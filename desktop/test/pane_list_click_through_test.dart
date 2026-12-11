// The List layout clicked through as a person does it (#5144), on each
// platform's own keys and a mouse: open the palette, choose List, click and
// step through the rows both ways, move one by key and one by its handle,
// see a question arrive without the list moving, and go back to a grid in
// the same order.
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/harness_activity_mark.dart';
import 'package:harness/widgets/terminal_composer.dart';

import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

/// The chord [appShortcuts] binds on this platform for [action] on [trigger].
SingleActivator _bound(ShortcutAction action, LogicalKeyboardKey trigger) =>
    appShortcuts()
        .singleWhere(
          (shortcut) =>
              shortcut.action == action &&
              shortcut.activator.trigger == trigger,
        )
        .activator;

/// Presses [chord] with its modifiers held, then lets the keys land.
Future<void> _press(WidgetTester tester, SingleActivator chord) async {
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
  // Focus follows a switch on the frame after it.
  await tester.pump();
  await tester.pump();
}

Finder _row(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-row:${pane.id}'));
Finder _handle(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-handle:${pane.id}'));
Finder _frame(TerminalPane pane) =>
    find.byKey(ValueKey('pane-frame:${pane.id}'));
Finder _frames() => find.byWidgetPredicate(
  (w) =>
      w.key is ValueKey<String> &&
      (w.key as ValueKey<String>).value.startsWith('pane-frame:'),
);
final _column = find.byKey(const ValueKey('pane-list'));

/// The rows as the column draws them, top to bottom.
List<TerminalPane> _rows(WidgetTester tester, List<TerminalPane> panes) =>
    [...panes.where((pane) => _row(pane).evaluate().isNotEmpty)]..sort(
      (a, b) => tester
          .getTopLeft(_row(a))
          .dy
          .compareTo(tester.getTopLeft(_row(b)).dy),
    );

/// Exactly [pane]'s frame is drawn, and its row is the selected one.
void _shows(WidgetTester tester, AppNotifier app, TerminalPane pane) {
  expect(_frames(), findsOneWidget);
  expect(_frame(pane), findsOneWidget);
  expect(app.paneListSelected, pane);
  expect(tester.getSemantics(_row(pane)), isSemantics(isSelected: true));
}

void main() {
  testWidgets(
    'List clicked through on this platform\'s keys',
    (tester) async {
      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      final windows = defaultTargetPlatform == TargetPlatform.windows;
      final layout = _bound(ShortcutAction.showLayout, LogicalKeyboardKey.keyL);
      final next = _bound(
        ShortcutAction.focusPaneBelow,
        LogicalKeyboardKey.arrowDown,
      );
      final previous = _bound(
        ShortcutAction.focusPaneAbove,
        LogicalKeyboardKey.arrowUp,
      );
      final nextJ = _bound(
        ShortcutAction.focusPaneBelow,
        LogicalKeyboardKey.keyJ,
      );
      final previousK = _bound(
        ShortcutAction.focusPaneAbove,
        LogicalKeyboardKey.keyK,
      );
      final moveDown = _bound(
        ShortcutAction.movePaneDown,
        LogicalKeyboardKey.arrowDown,
      );
      final moveUp = _bound(
        ShortcutAction.movePaneUp,
        LogicalKeyboardKey.arrowUp,
      );
      // ⌘ on a Mac; Alt on Linux and Windows, as the design doc names them.
      for (final chord in [layout, next, previous, moveDown, moveUp]) {
        expect(chord.meta, mac, reason: describeShortcut(chord));
        expect(chord.alt, !mac, reason: describeShortcut(chord));
        expect(chord.control, isFalse, reason: describeShortcut(chord));
      }
      // ⌘K/⌘J: Alt+K/J on Linux, Ctrl+Shift+K/J on Windows.
      for (final chord in [nextJ, previousK]) {
        expect(chord.meta, mac, reason: describeShortcut(chord));
        expect(chord.alt, !mac && !windows, reason: describeShortcut(chord));
        expect(chord.control, windows, reason: describeShortcut(chord));
        expect(chord.shift, windows, reason: describeShortcut(chord));
      }

      final app = createApp(connected: true);
      final p = [
        for (var i = 0; i < 4; i++)
          app.adoptSessionForTest(terminal('a$i', [])),
      ];
      await mount(tester, app);
      expect(_frames(), findsNWidgets(4), reason: 'a grid to start from');

      // 1. The Layout key opens the palette; List is its last card.
      await _press(tester, layout);
      await tester.pumpAndSettle();
      final cards = PanePreset.paletteFor(4);
      expect(cards.last, PanePreset.list);
      final listCard = find.byKey(ValueKey('layout-choice-${cards.length}'));
      await tester.tap(
        find.descendant(of: listCard, matching: find.text('List')),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(_column, findsOneWidget);
      expect(_rows(tester, p), p);
      expect(_frames(), findsOneWidget);

      // 2. A click on row 3 shows its pane.
      await tester.tap(
        find.descendant(of: _row(p[2]), matching: find.text('Session a2')),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      await tester.pump();
      _shows(tester, app, p[2]);

      // 3. The next-row key walks down, and wraps to the top; the
      // previous-row key wraps back up. K and J walk as the arrows do.
      await _press(tester, next);
      _shows(tester, app, p[3]);
      await _press(tester, next);
      _shows(tester, app, p[0]);
      await _press(tester, previous);
      _shows(tester, app, p[3]);
      await _press(tester, previousK);
      _shows(tester, app, p[2]);
      await _press(tester, nextJ);
      _shows(tester, app, p[3]);
      await _press(tester, nextJ);
      _shows(tester, app, p[0]);

      // 4. The move keys take the selected row one place, and stop at the
      // top.
      await _press(tester, moveDown);
      expect(_rows(tester, p), [p[1], p[0], p[2], p[3]]);
      expect(app.panes, _rows(tester, p));
      _shows(tester, app, p[0]);
      await _press(tester, moveUp);
      expect(_rows(tester, p), p);
      await _press(tester, moveUp);
      expect(_rows(tester, p), p, reason: 'the top row stays at the top');
      expect(app.panes, p);
      _shows(tester, app, p[0]);
      await _press(tester, moveDown);
      expect(_rows(tester, p), [p[1], p[0], p[2], p[3]]);
      expect(app.panes, _rows(tester, p));
      _shows(tester, app, p[0]);

      // 5. Row 4 dragged by its handle to the top: a move, not a swap.
      final handle = tester.getCenter(_handle(p[3]));
      final top = tester.getTopLeft(_row(p[1])).dy;
      final gesture = await tester.startGesture(
        handle,
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      for (var i = 0; i < 12; i++) {
        await gesture.moveBy(Offset(0, (top - handle.dy - 4) / 12));
        await tester.pump();
      }
      await gesture.up();
      await tester.pumpAndSettle();
      final order = [p[3], p[1], p[0], p[2]];
      expect(_rows(tester, p), order);
      expect(app.panes, order);
      _shows(tester, app, p[0]);

      // 6. A Mac text field keeps ⌘↓ (the end of its text). Linux and
      // Windows fields keep no Alt chord, so there is nothing to give back.
      if (mac) {
        app.toggleComposer(p[0].id);
        await tester.pump();
        final composer = find.descendant(
          of: find.byType(TerminalComposer),
          matching: find.byType(TextField),
        );
        await tester.enterText(composer, 'one\ntwo');
        final field = tester.widget<TextField>(composer);
        field.controller!.selection = const TextSelection.collapsed(offset: 0);
        await tester.pump();
        expect(field.focusNode!.hasFocus, isTrue);
        await _press(tester, next);
        expect(field.controller!.selection.baseOffset, 'one\ntwo'.length);
        _shows(tester, app, p[0]);
        expect(app.panes, order);
      }

      // 7. A question for row 2's agent: its mark and alert, and nothing moves.
      final asked = order[1];
      final before = {
        for (final pane in p) pane.id: tester.getTopLeft(_row(pane)),
      };
      await app.handleMachineEventForTest('m', {
        'type': 'commander_question',
        'agentId': asked.agentId,
        'payload': {
          'requestId': 'q-${asked.agentId}',
          'questions': [
            {
              'key': 'Continue?',
              'q': 'Continue?',
              'options': ['Yes', 'No'],
              'multi': false,
            },
          ],
        },
      });
      await tester.pump();
      expect(
        tester
            .widget<ActivityMark>(
              find.descendant(
                of: _row(asked),
                matching: find.byType(ActivityMark),
              ),
            )
            .activity,
        HarnessActivity.needsInput,
      );
      expect(
        find.byKey(ValueKey('pane-list-alert:${asked.id}')),
        findsOneWidget,
      );
      expect({
        for (final pane in p) pane.id: tester.getTopLeft(_row(pane)),
      }, before);
      expect(app.panes, order);
      _shows(tester, app, p[0]);

      // 8. Back to the first grid card: every pane, in the list's order.
      await _press(tester, layout);
      await tester.pumpAndSettle();
      await tester.tap(
        find.byKey(const ValueKey('layout-choice-1')),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(app.presetFor(4), cards.first);
      expect(_column, findsNothing);
      expect(_frames(), findsNWidgets(4));
      expect(app.panes, order);
      final reading = [...order]
        ..sort((a, b) {
          final ra = tester.getTopLeft(_frame(a));
          final rb = tester.getTopLeft(_frame(b));
          final dy = ra.dy.compareTo(rb.dy);
          return dy != 0 ? dy : ra.dx.compareTo(rb.dx);
        });
      expect(reading, order, reason: 'the grid reads the list\'s order');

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
