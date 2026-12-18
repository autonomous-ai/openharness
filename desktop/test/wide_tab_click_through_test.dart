// A tab past 20 panes clicked through as a person does it (#5612), on each
// platform's own keys and a mouse, in a window joined to the desk at
// 1440×900. A tab of 20 in a shape chosen from the palette takes a 21st from
// the picker and shows Main left with no dividers; the palette then offers
// Main left and List only; the wheel moves the right column under a still
// main pane and tiles out of view go offstage; one harness closed, the tab is
// back in the shape chosen for 20 (Q1). A 21st again, List reaches every row
// to the last, Main left again, and one closed: List is the tab's mode
// (#5144), so leaving it left 20 at its default shape.
// `HARNESS_WIDE_TAB_CAPTURE_DIR` writes the pull request's pictures from the
// macOS run.
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/widgets/layout_palette.dart';
import 'package:harness/widgets/pane_grid.dart';

import 'support/capture.dart';
import 'support/desk_api.dart';
import 'support/resource_picker.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

final _captureDir = Platform.environment['HARNESS_WIDE_TAB_CAPTURE_DIR'];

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

const _digits = [
  LogicalKeyboardKey.digit1,
  LogicalKeyboardKey.digit2,
  LogicalKeyboardKey.digit3,
  LogicalKeyboardKey.digit4,
  LogicalKeyboardKey.digit5,
  LogicalKeyboardKey.digit6,
  LogicalKeyboardKey.digit7,
];

/// The pane's frame; found only while it is painted, unless [skipOffstage]
/// is false.
Finder _frame(TerminalPane pane, {bool skipOffstage = true}) =>
    find.byKey(ValueKey('pane-frame:${pane.id}'), skipOffstage: skipOffstage);

bool _painted(TerminalPane pane) => _frame(pane).evaluate().isNotEmpty;

/// Where the pane is laid out, painted or not.
Rect _rect(WidgetTester tester, TerminalPane pane) =>
    tester.getRect(_frame(pane, skipOffstage: false));

Rect _area(WidgetTester tester) => tester.getRect(find.byType(PaneGrid));

final _dividers = find.byWidgetPredicate(
  (w) =>
      w.key is ValueKey<String> &&
      (w.key as ValueKey<String>).value.startsWith('resize:'),
  skipOffstage: false,
);
final _column = find.byKey(const ValueKey('pane-list'));
Finder _row(TerminalPane pane) =>
    find.byKey(ValueKey('pane-list-row:${pane.id}'));
Finder _card(int index) => find.byKey(ValueKey('layout-choice-$index'));

Future<void> _capture(WidgetTester tester, String name) async {
  // One set of pictures: the Mac's keys and faces.
  if (defaultTargetPlatform != TargetPlatform.macOS) return;
  await captureWindow(tester, _captureDir, name);
}

void main() {
  setUpAll(() => loadCaptureFonts(_captureDir));

  testWidgets(
    'a tab past 20 panes clicked through on this platform\'s keys',
    (tester) async {
      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      final layout = _bound(ShortcutAction.showLayout, LogicalKeyboardKey.keyL);
      final open = _bound(ShortcutAction.addAgent, LogicalKeyboardKey.keyO);
      final close = _bound(ShortcutAction.closePane, LogicalKeyboardKey.keyW);
      final next = _bound(
        ShortcutAction.focusPaneBelow,
        LogicalKeyboardKey.arrowDown,
      );
      // ⇧⌘L on a Mac; Alt+Shift+L on Linux and Windows, as the design doc
      // names it.
      expect(layout.meta, mac, reason: describeShortcut(layout));
      expect(layout.alt, !mac, reason: describeShortcut(layout));
      expect(layout.shift, isTrue, reason: describeShortcut(layout));
      expect(layout.control, isFalse, reason: describeShortcut(layout));

      // A window joined to the desk, with a tab of 20 harnesses on it.
      final api = DeskApi();
      final app = createApp(connected: true)..api = api;
      final p = [
        for (var i = 0; i < deskMaxArrangedTiles; i++)
          app.adoptSessionForTest(terminal('a$i', [])),
      ];
      final tab = app.activeSwarm;
      await app.deskStartForTest();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1440, 900);
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: SwarmScreen(notifier: app, projectStore: SwarmProjectStore()),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
      expect(api.tab(tab.id)!.panes, hasLength(deskMaxArrangedTiles));

      Future<void> synced() async {
        await tester.pump();
        await app.deskFlushForTest();
        await tester.pump();
      }

      // 1. The tab of 20 in a shape chosen from the palette: the Layout key,
      // then its digit.
      const chosen = PanePreset.balanced4;
      final twenty = PanePreset.paletteFor(deskMaxArrangedTiles);
      expect(twenty, contains(chosen));
      expect(PanePreset.defaultFor(deskMaxArrangedTiles), isNot(chosen));
      await _press(tester, layout);
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(_digits[twenty.indexOf(chosen)]);
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(app.presetFor(deskMaxArrangedTiles), chosen);
      expect(_dividers, findsWidgets, reason: 'sized by hand up to 20');
      await synced();
      expect(
        api.tab(tab.id)!.layout!.presets['$deskMaxArrangedTiles'],
        'balanced4',
      );

      // A harness added from the picker, as a person adds one.
      Future<TerminalPane> add(String agentId, String name) async {
        await _press(tester, open);
        await tester.pump(const Duration(milliseconds: 100));
        // The picker may open on its project scope; Backspace leaves it.
        if (resourceScope('#').evaluate().isNotEmpty &&
            resourceSearch(tester).matchQuery.isEmpty) {
          await tester.sendKeyEvent(LogicalKeyboardKey.backspace);
          await tester.pump();
        }
        await tester.enterText(resourceField, name);
        await tester.pump();
        expect(resourceSearch(tester).selected?.agentId, agentId);
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        await synced();
        return tab.panes.singleWhere((pane) => pane.agentId == agentId);
      }

      // One harness closed with the close key: the focused one.
      Future<void> closeOne() async {
        final closed = app.focusedPane!;
        await _press(tester, close);
        await tester.pumpAndSettle();
        await synced();
        expect(tab.panes, hasLength(deskMaxArrangedTiles));
        expect(tab.panes, isNot(contains(closed)));
        expect(api.tab(tab.id)!.panes, hasLength(deskMaxArrangedTiles));
      }

      // 2. A 21st harness: Main left, the first pane the left half and
      // area-tall, the rest two columns, no divider. The desk holds all 21
      // and stores no shape for 21.
      final added = await add('a20', 'Agent 20');
      final all = [...p, added];
      expect(tab.panes, all);
      expect(api.tab(tab.id)!.panes, hasLength(deskMaxArrangedTiles + 1));
      expect(app.presetFor(all.length), PanePreset.mainAndGrid);
      expect(
        api.tab(tab.id)!.layout!.presets.containsKey('${all.length}'),
        isFalse,
      );
      expect(_dividers, findsNothing);

      final area = _area(tester);
      final main = tester.getRect(_frame(p[0]));
      final right = all.skip(1).toList();
      expect(main.left, moreOrLessEquals(area.left, epsilon: kPaneGap));
      expect(main.top, moreOrLessEquals(area.top, epsilon: kPaneGap));
      expect(main.bottom, moreOrLessEquals(area.bottom, epsilon: kPaneGap));
      expect(
        main.width,
        moreOrLessEquals(area.width / 2, epsilon: kPaneGap),
        reason: 'the left half',
      );
      final columns = {for (final pane in right) _rect(tester, pane).left};
      expect(columns, hasLength(2));
      expect(columns.every((left) => left >= main.right), isTrue);
      // The new harness has the keys, so the column scrolled to show it at
      // the bottom; the column's top is above the area, laid out offstage.
      expect(app.focusedPane, added);
      expect(_painted(added), isTrue);
      expect(_rect(tester, added).bottom, lessThanOrEqualTo(area.bottom + .5));
      expect(_rect(tester, right.first).bottom, lessThan(area.top));
      expect(_painted(right.first), isFalse, reason: 'out of view, offstage');
      expect(_frame(right.first, skipOffstage: false), findsOneWidget);
      await _capture(tester, 'wide-tab-main-left');

      // 3. The Layout key: exactly two cards, Main left then List.
      await _press(tester, layout);
      await tester.pumpAndSettle();
      expect(
        tester
            .widgetList<LayoutChoiceCard>(find.byType(LayoutChoiceCard))
            .map((card) => card.preset),
        [PanePreset.mainAndGrid, PanePreset.list],
      );
      expect(
        find.descendant(of: _card(1), matching: find.text('Main left')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: _card(2), matching: find.text('List')),
        findsOneWidget,
      );
      expect(_card(3), findsNothing);
      await _capture(tester, 'wide-tab-palette');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);

      // 4. The wheel over the right column, up three rows: the main pane
      // stays, the column moves, and the row it left goes offstage, still
      // mounted.
      final step = _rect(tester, right[2]).top - _rect(tester, right[0]).top;
      final bottom = _rect(tester, added);
      final mouse = TestPointer(1, PointerDeviceKind.mouse);
      final between = Offset(
        (_rect(tester, right[0]).right + _rect(tester, right[1]).left) / 2,
        area.center.dy,
      );
      await tester.sendEventToBinding(mouse.hover(between));
      await tester.pump();
      await tester.sendEventToBinding(mouse.scroll(Offset(0, -3 * step)));
      await tester.pump();
      expect(tester.getRect(_frame(p[0])), main);
      expect(_painted(p[0]), isTrue);
      expect(
        _rect(tester, added).top - bottom.top,
        moreOrLessEquals(3 * step, epsilon: 1),
      );
      expect(_rect(tester, added).left, bottom.left);
      // The bottom row went out of view: its other tile is offstage, still
      // mounted; the new harness, which has the keys, stays painted.
      final beside = right[right.length - 2];
      expect(_rect(tester, beside).top, _rect(tester, added).top);
      expect(_rect(tester, beside).top, greaterThan(area.bottom));
      expect(_painted(beside), isFalse, reason: 'scrolled out of view');
      expect(_frame(beside, skipOffstage: false), findsOneWidget);
      expect(_painted(added), isTrue, reason: 'the focused pane');
      for (final pane in all) {
        if (_rect(tester, pane).overlaps(area)) {
          expect(_painted(pane), isTrue, reason: '${pane.agentId} in view');
        }
      }
      await _capture(tester, 'wide-tab-scrolled');

      // 5. One harness closed: 20 panes, back in the shape chosen for 20
      // (Q1), its dividers back, the desk the same.
      await closeOne();
      expect(app.presetFor(deskMaxArrangedTiles), chosen);
      expect(
        {for (final pane in tab.panes) _rect(tester, pane).left},
        hasLength(4),
        reason: '4 columns',
      );
      expect(_dividers, findsWidgets);
      expect(
        api.tab(tab.id)!.layout?.presets['$deskMaxArrangedTiles'],
        chosen.id,
      );
      await _capture(tester, 'wide-tab-back-to-20');

      // 6. A 21st again: Main left again, the same main pane.
      final again = await add('a21', 'Agent 21');
      expect(tab.panes, hasLength(deskMaxArrangedTiles + 1));
      expect(tab.panes.last, again);
      expect(app.presetFor(tab.panes.length), PanePreset.mainAndGrid);
      expect(_dividers, findsNothing);
      expect(tester.getRect(_frame(p[0])), main);
      expect(app.focusedPane, again);
      expect(_painted(again), isTrue);

      // 7. List from the palette (its digit 2): its column shows the last
      // row, and every row is reached and selected.
      await _press(tester, layout);
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.digit2);
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(_column, findsOneWidget);
      expect(app.presetFor(tab.panes.length), PanePreset.list);
      final rows = [...tab.panes];
      expect(rows, hasLength(deskMaxArrangedTiles + 1));
      final list = tester.getRect(_column);
      bool whole(TerminalPane row) {
        final found = _row(row);
        if (found.evaluate().isEmpty) return false;
        final at = tester.getRect(found);
        return at.top >= list.top - .5 && at.bottom <= list.bottom + .5;
      }

      Future<void> click(TerminalPane row) async {
        await tester.tap(_row(row), kind: PointerDeviceKind.mouse);
        await tester.pump();
        await tester.pump();
        expect(app.paneListSelected, row);
        expect(_frame(row), findsOneWidget);
      }

      // It opens on the selected row, the new harness, at the column's end;
      // the first row is out of view.
      expect(rows.last, again);
      expect(app.paneListSelected, again);
      expect(whole(rows.last), isTrue);
      expect(whole(rows.first), isFalse);
      // The wheel over the column takes it to the top and back to the end,
      // a click selecting the row at each.
      final height = rows.length * tester.getSize(_row(rows.last)).height;
      await tester.sendEventToBinding(mouse.hover(list.center));
      await tester.pump();
      await tester.sendEventToBinding(mouse.scroll(Offset(0, -height)));
      await tester.pump();
      expect(whole(rows.first), isTrue);
      expect(whole(rows.last), isFalse);
      await click(rows.first);
      await tester.sendEventToBinding(mouse.scroll(Offset(0, height)));
      await tester.pump();
      expect(whole(rows.last), isTrue);
      expect(whole(rows.first), isFalse);
      await click(rows.last);
      await _capture(tester, 'wide-tab-list-end');
      // The next-row key wraps to the top and walks every row back down,
      // each shown whole in the column and selected.
      for (final row in rows) {
        await _press(tester, next);
        await tester.pump();
        expect(app.paneListSelected, row);
        expect(_frame(row), findsOneWidget);
        expect(whole(row), isTrue);
        expect(tester.getSemantics(_row(row)), isSemantics(isSelected: true));
      }
      await synced();
      // List is the tab's mode, written for 2 to 20 as every Desktop
      // writes it.
      expect(api.tab(tab.id)!.layout!.presets, {
        for (var n = 2; n <= deskMaxArrangedTiles; n++)
          '$n': PanePreset.list.id,
      });

      // 8. Main left again, its card clicked in the palette.
      await _press(tester, layout);
      await tester.pumpAndSettle();
      await tester.tap(
        find.descendant(of: _card(1), matching: find.text('Main left')),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pumpAndSettle();
      expect(find.byType(Dialog), findsNothing);
      expect(_column, findsNothing);
      expect(app.presetFor(tab.panes.length), PanePreset.mainAndGrid);
      expect(_dividers, findsNothing);
      final left = tester.getRect(_frame(tab.panes.first));
      expect(left.width, moreOrLessEquals(main.width, epsilon: 1));
      expect(left.height, moreOrLessEquals(main.height, epsilon: 1));

      // 9. List is the tab's mode (#5144): leaving it left every count at
      // its default, so one harness closed gives 20 panes in the default
      // shape for 20, not the one chosen at the start.
      await closeOne();
      final standard = PanePreset.defaultFor(deskMaxArrangedTiles)!;
      expect(app.presetFor(deskMaxArrangedTiles), standard);
      expect(_column, findsNothing);
      expect(api.tab(tab.id)!.layout?.presets['$deskMaxArrangedTiles'], isNull);
      expect(_dividers, findsWidgets, reason: 'a grid of 20 again');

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
