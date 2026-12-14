// The List layout clicked through as a person does it (#5144), on each
// platform's own keys and a mouse: open the palette, choose List, click and
// step through the rows both ways, move one by key and one by its handle,
// see a question arrive without the list moving, and go back to a grid in
// the same order. And what a row shows (#5292): each pane's engine mark where
// the ring was, and its state word in the activity colour as the state moves.
// And an agent's Browser in List (#5308): right of its agent, as wide as its
// screen's shape, and where it was after a row switch; its divider dragged,
// stepped by key and reset.
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/shared/theme/appearance_prefs_store.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_theme_store.dart';
import 'package:harness/widgets/desktop_chrome.dart';
import 'package:harness/widgets/engine_identity.dart';
import 'package:harness/widgets/harness_activity_mark.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_list.dart';
import 'package:harness/widgets/terminal_composer.dart';

import 'pane_list_column_test.dart' show paneListActivityInk, paneListLineInks;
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

/// What Browser does not run on: Windows Desktop offers none (spec § Desktop).
final _windows = Platform.isWindows ? 'Browser does not run on Windows' : null;

/// [agentId]'s frame, as its machine sends it: its browser starting, on a
/// [screen] when given.
Future<void> _browserFrame(
  AppNotifier app,
  String agentId, {
  Map<String, int>? screen,
}) => app.handleEventForTest('m', {
  'type': 'agent_synced',
  'payload': {
    'agent': {
      'id': agentId,
      'name': 'Agent $agentId',
      'engine': 'codex',
      'status': 'active',
      'terminal': {
        'available': true,
        'runtimes': [
          {'backend': 'tmux', 'paneId': '%1'},
        ],
      },
      'browser': {'state': 'starting', 'screen': ?screen},
    },
  },
});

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
      expect(paneListLineInks(tester, asked).first, (
        'Needs your input',
        paneListActivityInk(HarnessActivity.needsInput),
      ));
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

  testWidgets(
    'List rows show each pane\'s engine mark, and the state word follows the '
    'state in its colour',
    (tester) async {
      final appearance = appearancePrefsStore.value;
      final scheme = terminalThemeStore.value;
      addTearDown(() {
        appearancePrefsStore.value = appearance;
        terminalThemeStore.value = scheme;
      });
      // The colour setting on, so every state has its own colour.
      appearancePrefsStore.value = appearance.copyWith(
        prompt: appearance.prompt.copyWith(color: true),
      );
      terminalThemeStore.value = TerminalThemeChoice.fallback;

      final app = createApp(connected: true);
      final machine = app.stateOf('m')!;
      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'a0'
              ? const Agent(
                  id: 'a0',
                  name: 'Agent 0',
                  engine: 'claude',
                  terminalAvailable: true,
                )
              : agent,
      ];
      final claude = app.adoptSessionForTest(terminal('a0', []));
      final codex = app.adoptSessionForTest(terminal('a1', []));
      // A pane nothing is known of: its row keeps the empty cell.
      final unknown = TerminalPane(id: 900, machineId: 'm', agentId: 'zz');
      app.activeSwarm.panes.add(unknown);
      await mount(tester, app);

      // The Layout key, then List, as a person chooses it.
      await _press(
        tester,
        _bound(ShortcutAction.showLayout, LogicalKeyboardKey.keyL),
      );
      await tester.pumpAndSettle();
      final cards = PanePreset.paletteFor(3);
      await tester.tap(
        find.descendant(
          of: find.byKey(ValueKey('layout-choice-${cards.length}')),
          matching: find.text('List'),
        ),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pumpAndSettle();
      expect(_column, findsOneWidget);

      // Each row its engine's mark, and no ring anywhere in the column.
      Finder markIn(TerminalPane pane, String engine) => find.descendant(
        of: _row(pane),
        matching: find.byKey(ValueKey('engine-icon-$engine')),
      );
      expect(markIn(claude, 'claude'), findsOneWidget);
      expect(markIn(codex, 'codex'), findsOneWidget);
      expect(
        find.descendant(of: _row(unknown), matching: find.byType(EngineMark)),
        findsNothing,
      );
      expect(
        find.descendant(of: _column, matching: find.byType(ActivityMark)),
        findsNothing,
      );

      // The names start at one x, mark or no mark.
      double nameX(TerminalPane pane, String name) => tester
          .getTopLeft(
            find.descendant(of: _row(pane), matching: find.text(name)),
          )
          .dx;
      expect(nameX(claude, 'Session a0'), nameX(unknown, 'zz'));
      expect(nameX(codex, 'Session a1'), nameX(unknown, 'zz'));

      // Idle, then working, then unavailable: the state word in its colour,
      // the rest in metadata ink.
      final ink = DesktopChrome.metadata().color;
      expect(
        paneListActivityInk(HarnessActivity.working),
        isNot(paneListActivityInk(HarnessActivity.idle)),
      );
      expect(paneListLineInks(tester, codex), [
        ('Idle', paneListActivityInk(HarnessActivity.idle)),
        (' · Test host', ink),
      ]);

      await tester.tap(
        find.descendant(of: _row(codex), matching: find.text('Session a1')),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      await app.handleMachineEventForTest('m', {
        'type': 'turn_started',
        'payload': {'agentId': 'a1'},
      });
      await tester.pump();
      final working = paneListLineInks(tester, codex);
      expect(working.first, (
        'Working',
        paneListActivityInk(HarnessActivity.working),
      ));
      expect(working.skip(1).map((run) => run.$2), everyElement(ink));

      await app.handleMachineEventForTest('m', {
        'type': 'agent_activity',
        'payload': {
          'agentId': 'a1',
          'activity': {
            'state': 'unknown',
            'epoch': 'daemon',
            'revision': 1,
            'validForMs': 0,
          },
        },
      });
      await tester.pump();
      expect(paneListLineInks(tester, codex).first, (
        'Status unavailable',
        paneListActivityInk(HarnessActivity.unknown),
      ));
      // The Claude row did not move with it.
      expect(paneListLineInks(tester, claude).first, (
        'Idle',
        paneListActivityInk(HarnessActivity.idle),
      ));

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

  testWidgets(
    'List with a Browser, clicked through',
    (tester) async {
      final app = createApp(connected: true);
      final p = [
        for (var i = 0; i < 2; i++)
          app.adoptSessionForTest(terminal('a$i', [])),
      ];
      await mount(tester, app);
      // Wide and tall enough that the agent keeps its 40 columns beside a
      // Browser at 70%, and a portrait Browser is wider than its minimum.
      tester.view.physicalSize = const Size(2400, 1400);
      await tester.pump();

      // 1. The Browser button in a0's header opens its Browser; it starts.
      await tester.tap(
        find.descendant(
          of: _frame(p[0]),
          matching: find.byKey(const ValueKey('swarm-browser-button')),
        ),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      await _browserFrame(app, 'a0');
      await tester.pump();
      final browser = app.panes.singleWhere((pane) => pane.isBrowser);
      final tile = _frame(browser);
      expect(tile, findsOneWidget);

      // 2. The Layout key, then List, as a person chooses it. A starting
      // browser's spinner never settles: past the palette's transitions.
      Future<void> settle() async {
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));
      }

      await _press(
        tester,
        _bound(ShortcutAction.showLayout, LogicalKeyboardKey.keyL),
      );
      await settle();
      final cards = PanePreset.paletteFor(3);
      await tester.tap(
        find.descendant(
          of: find.byKey(ValueKey('layout-choice-${cards.length}')),
          matching: find.text('List'),
        ),
        kind: PointerDeviceKind.mouse,
      );
      await settle();
      expect(_column, findsOneWidget);
      Future<void> click(TerminalPane row) async {
        await tester.tap(_row(row), kind: PointerDeviceKind.mouse);
        await tester.pump();
        await tester.pump();
      }

      await click(p[0]);
      expect(app.paneListSelected, p[0]);
      expect(_frames(), findsNWidgets(2), reason: 'a0 and its Browser');

      // 3. The column, then a0, then its Browser.
      final column = tester.getRect(_column);
      final agent = tester.getRect(_frame(p[0]));
      expect(column.right, lessThanOrEqualTo(agent.left));
      expect(agent.right, lessThanOrEqualTo(tester.getRect(tile).left));

      // 4. The Browser's screen area has the browser's own 1080x1920 shape.
      Rect area() {
        final panel = find.byKey(const ValueKey('swarm-browser-panel'));
        final rule = tester.getRect(
          find.descendant(of: panel, matching: find.byType(Divider)).first,
        );
        final rect = tester.getRect(panel);
        return Rect.fromLTRB(rect.left, rule.bottom, rect.right, rect.bottom);
      }

      expect(
        area().width,
        moreOrLessEquals(area().height * 1080 / 1920, epsilon: 1),
      );

      // 5. A landscape screen widens the tile to the 70% block.
      await _browserFrame(app, 'a0', screen: {'width': 1920, 'height': 1080});
      await tester.pump();
      final grid = tester.getRect(find.byType(PaneGrid));
      final side = grid.width - kPaneListWidth - kPaneGap;
      expect(
        tester.getRect(tile).width,
        moreOrLessEquals(.7 * (side + kPaneGap) - kPaneGap),
      );
      expect(tester.getRect(tile).right, grid.right);

      // 6. a1's row and back: both tiles where they were.
      final shown = (tester.getRect(_frame(p[0])), tester.getRect(tile));
      await click(p[1]);
      _shows(tester, app, p[1]);
      await click(p[0]);
      expect((tester.getRect(_frame(p[0])), tester.getRect(tile)), shown);

      // 7. Back on the browser's own 1080x1920 screen, its divider: hovered,
      // it says what it does.
      await _browserFrame(app, 'a0');
      await tester.pump();
      final portrait = tester.getRect(tile).width;
      final divider = find.byKey(ValueKey('pane-list-divider:${p[0].id}'));
      // The mouse the clicks above brought in, moved over it.
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.moveTo(tester.getCenter(divider));
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      expect(
        find.text('Drag to resize panes · Double-click to reset'),
        findsOneWidget,
      );
      await mouse.moveTo(tester.getCenter(_column));
      await tester.pump(const Duration(seconds: 1));

      // 8. Dragged 120 to the left, the Browser is 120 wider.
      final drag = await tester.startGesture(
        tester.getCenter(divider),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump();
      for (var i = 0; i < 6; i++) {
        await drag.moveBy(const Offset(-20, 0));
        await tester.pump();
      }
      await drag.up();
      await tester.pump();
      final dragged = tester.getRect(tile).width;
      expect(dragged, moreOrLessEquals(portrait + 120, epsilon: 1));
      final stored = app.paneListWidths.of('m', 'a0');
      expect(stored, isNotNull);

      // 9. a1's row and back: the dragged width stays.
      await click(p[1]);
      await click(p[0]);
      expect(tester.getRect(tile).width, dragged);

      // 10. Focused, as Tab reaches it, → moves the cut 2% to the right and
      // keeps it.
      tester
          .widget<Focus>(
            find.descendant(
              of: divider,
              matching: find.byWidgetPredicate(
                (w) => w is Focus && w.focusNode?.debugLabel == 'Resize panes',
              ),
            ),
          )
          .focusNode!
          .requestFocus();
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
      await tester.pump();
      expect(
        tester.getRect(tile).width,
        moreOrLessEquals(dragged - .02 * (side + kPaneGap)),
      );
      expect(app.paneListWidths.of('m', 'a0'), moreOrLessEquals(stored! - .02));

      // 11. A double-click: the screen's shape again, and nothing kept.
      await tester.tap(divider, kind: PointerDeviceKind.mouse);
      await tester.pump(const Duration(milliseconds: 50));
      await tester.tap(divider, kind: PointerDeviceKind.mouse);
      await settle();
      expect(tester.getRect(tile).width, moreOrLessEquals(portrait));
      expect(
        area().width,
        moreOrLessEquals(area().height * 1080 / 1920, epsilon: 1),
      );
      expect(app.paneListWidths.of('m', 'a0'), isNull);

      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.linux,
      TargetPlatform.windows,
    }),
    skip: _windows != null,
  );
}
