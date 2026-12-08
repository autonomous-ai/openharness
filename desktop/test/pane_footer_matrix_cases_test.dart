// The pane area under the native footer (#4864), case by case: scrolling,
// dragging, hidden tabs and a tile at its floor. The layout matrix is in the
// other pane_footer_matrix_*_test.dart files.
import 'package:flutter/gestures.dart'
    show PointerDeviceKind, kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shared/theme/appearance_prefs_store.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/terminal/terminal_font_store.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_resize_handle.dart';
import 'package:xterm/xterm.dart';

import 'support/pane_footer_matrix.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

void main() {
  testWidgets('mainAndGrid scrolled to the end keeps the left pane whole', (
    tester,
  ) async {
    for (final MapEntry(key: window, value: height) in windowHeights.entries) {
      final area = await showArea(
        tester,
        layoutNamed('mainAndGrid 8'),
        Reached.mount,
        height: height,
        footer: 37.5,
        focus: 7,
      );
      final scroll = area.scroll;
      await area.dragThumb(area.grid.height);
      expect(scroll.offset, scroll.position.maxScrollExtent, reason: window);
      final left = area.frameOf(0)!;
      expect(
        left.top >= area.grid.top - eps &&
            left.bottom <= area.grid.bottom + eps,
        isTrue,
        reason:
            '$window: left pane $left, area ${area.grid}, '
            'offset ${scroll.offset} of ${scroll.position.maxScrollExtent}',
      );
      await area.close();
    }
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // A person dragging a divider keeps the area where it is under the pointer,
  // even with the focused pane out of view.
  testWidgets('dragging a divider does not scroll the area', (tester) async {
    final area = await showArea(
      tester,
      layoutNamed('mainAndGrid 8'),
      Reached.mount,
      height: windowHeights['short']!,
      footer: 37.5,
      focus: 7,
    );
    final scroll = area.scroll;
    scroll.jumpTo(0);
    await tester.pump();
    final before = area.frameOf(7)!;
    expect(before.bottom, greaterThan(area.grid.bottom));
    final divider = find.byWidgetPredicate(
      (w) => w is PaneResizeHandle && w.divider.axis == PaneResizeAxis.x,
    );
    final handle = tester.getRect(divider.first);
    final gesture = await tester.startGesture(
      Offset(handle.center.dx, area.grid.top + 40),
      kind: PointerDeviceKind.mouse,
    );
    for (var step = 0; step < 4; step++) {
      await gesture.moveBy(const Offset(-20, 0));
      await tester.pump();
      expect(scroll.offset, 0, reason: 'step $step');
    }
    await gesture.up();
    await tester.pump(kDoubleTapTimeout);
    expect(area.frameOf(7), isNot(before));
    expect(scroll.offset, 0);
    await area.close();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // The footer is below the area: a pane opened keeps the focused pane above
  // it, and never scrolls the area sideways (a viewer opened left of its
  // terminal stays in sight). Two panes fit the window; the third opens a
  // layout wider and taller than it, above the focused pane.
  testWidgets('a pane opened in a layout wider than the area does not scroll '
      'it sideways', (tester) async {
    final layout = MatrixLayout(
      'narrow column + two stacked',
      3,
      (app) => app.activeSwarm.savePaneSizes(
        '3:manual',
        PaneArrangement(const [
          Rect.fromLTRB(0, 0, .1, 1),
          Rect.fromLTRB(.1, .1, 1, 1),
          Rect.fromLTRB(.1, 0, 1, .1),
        ]),
      ),
    );
    for (final MapEntry(key: window, value: height) in windowHeights.entries) {
      final area = await showArea(
        tester,
        layout,
        Reached.paneAdded,
        height: height,
        footer: 37.5,
        focus: 1,
      );
      expect(area.sideways.position.maxScrollExtent, greaterThan(0));
      expect(area.scroll.offset, greaterThan(0), reason: window);
      expect(area.sideways.offset, 0, reason: window);
      expect(area.problems(), isEmpty, reason: window);
      await area.close();
    }
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // Scrolling is a hot path: a tall pane follows the offset at paint, as its
  // own layer, so the canvas under it is not painted again on every frame.
  testWidgets('scrolling past a tall pane repaints only that pane', (
    tester,
  ) async {
    final area = await showArea(
      tester,
      layoutNamed('mainAndGrid 8'),
      Reached.mount,
      height: windowHeights['short']!,
      footer: 37.5,
      focus: 1,
    );
    final canvas = tester.renderObject(
      find
          .descendant(
            of: find.byWidgetPredicate(
              (w) =>
                  w is SingleChildScrollView &&
                  w.scrollDirection == Axis.horizontal,
            ),
            matching: find.byType(Stack),
          )
          .first,
    );
    final scroll = area.scroll;
    scroll.jumpTo(scroll.position.maxScrollExtent / 2);
    expect(canvas.debugNeedsPaint, isFalse);
    await tester.pump();
    final left = area.frameOf(0)!;
    expect(left.top, closeTo(area.grid.top, eps));
    await area.close();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // A hidden view keeps its last size (_PaneLayer): a tab's pane hidden while
  // the window gets shorter is not drawn to the shorter area.
  testWidgets('a hidden tab keeps its pane at its size as the window shrinks', (
    tester,
  ) async {
    final app = createApp();
    app.machineStates['m']!.nodeOnline = true;
    app.adoptSessionForTest(terminal('hidden', []));
    final pane = app.panes.single;
    final hidden = app.activeSwarmId;
    app.newSwarm();
    app.adoptSessionForTest(terminal('shown', []));
    final shown = app.activeSwarmId;
    app.selectSwarm(hidden);
    tester.view.devicePixelRatio = 2;
    tester.view.physicalSize = Size(
      windowWidth * 2,
      windowHeights['tall']! * 2,
    );
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
    );
    await tester.pump();
    final size = pane.lastViewSize!;
    app.selectSwarm(shown);
    await tester.pump();
    tester.view.physicalSize = Size(
      windowWidth * 2,
      windowHeights['short']! * 2,
    );
    await tester.pump();
    expect(
      tester.getSize(
        find.byKey(ValueKey('pane-frame:${pane.id}'), skipOffstage: false),
      ),
      size,
    );
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // A tab's panes can move while another tab is shown (a larger font here, a
  // pane closed from a phone): shown again, its focused pane is in view.
  testWidgets('a tab whose panes moved while hidden shows its focused pane', (
    tester,
  ) async {
    final font = terminalFontStore.value;
    addTearDown(() => terminalFontStore.value = font);
    final area = await showArea(
      tester,
      layoutNamed('mainAndGrid 8'),
      Reached.newTab,
      height: windowHeights['short']!,
      footer: 37.5,
      focus: 7,
    );
    expect(area.problems(), isEmpty);
    final app = area.app;
    final tab = app.activeSwarmId;
    app.selectSwarm(app.swarms.firstWhere((s) => s.id != tab).id);
    await tester.pump();
    terminalFontStore.value = TerminalStyle(
      fontSize: font.fontSize + 4,
      fontFamily: font.fontFamily,
      fontFamilyFallback: font.fontFamilyFallback,
      symbolFontFamily: font.symbolFontFamily,
    );
    await tester.pump();
    app.selectSwarm(tab);
    await tester.pump();
    expect(area.problems(), isEmpty);
    await area.close();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  // The daemon keeps a terminal at 12 rows or more: a tile at its floor must
  // show all 12, or the last one (an agent's status line) is cut in the tile.
  // The renderer's row is a whole number of device pixels: at 150% and 175%
  // display scaling (Windows, Linux) that rounds a 14 pt row up. At 125% a
  // 15 pt row is 18.4 pt, which no binary fraction holds: twelve of them,
  // carried through the layout's fractions, came out a hair short of 12 rows.
  for (final (ratio, size, platform) in const [
    (2.0, 13.0, TargetPlatform.macOS),
    (2.0, 14.0, TargetPlatform.macOS),
    (1.5, 14.0, TargetPlatform.windows),
    (1.75, 14.0, TargetPlatform.windows),
    (1.25, 15.0, TargetPlatform.windows),
  ]) {
    testWidgets('a tile at its floor holds 12 terminal rows inside its frame, '
        '$size pt at ${ratio}x', (tester) async {
      final font = terminalFontStore.value;
      addTearDown(() => terminalFontStore.value = font);
      terminalFontStore.value = TerminalStyle(
        fontSize: size,
        fontFamily: font.fontFamily,
        fontFamilyFallback: font.fontFamilyFallback,
        symbolFontFamily: font.symbolFontFamily,
      );
      for (final window in ['screenshot', 'short']) {
        final area = await showArea(
          tester,
          layoutNamed('mainAndGrid 8'),
          Reached.mount,
          height: windowHeights[window]!,
          footer: 37.5,
          focus: 1,
          ratio: ratio,
        );
        expect(area.scroll.position.maxScrollExtent, greaterThan(0));
        final screen = area.screenOf(1);
        final frame = area.frameOf(1)!;
        final drawn = screen.drawn;
        expect(screen.rows, 12, reason: '$window: a ${frame.height} tall tile');
        expect(
          drawn.top >= frame.top && drawn.bottom <= frame.bottom,
          isTrue,
          reason: '$window: terminal $drawn in frame $frame',
        );
        await area.close();
      }
    }, variant: TargetPlatformVariant.only(platform));
  }

  // And at 40 columns or more: a narrower tile cuts its right-hand column.
  testWidgets(
    'a tile at its floor holds 40 terminal columns inside its frame',
    (tester) async {
      final area = await showArea(
        tester,
        layoutNamed('hand-sized widths'),
        Reached.mount,
        height: windowHeights['screenshot']!,
        footer: 37.5,
        focus: 0,
      );
      final screen = area.screenOf(0);
      final frame = area.frameOf(0)!;
      final drawn = screen.drawn;
      expect(screen.columns, 40, reason: 'a ${frame.width} wide tile');
      expect(
        drawn.left >= frame.left && drawn.right <= frame.right,
        isTrue,
        reason: 'terminal $drawn in frame $frame',
      );
      await area.close();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  // The floor counts the rim the frame draws: all round, or in the Compact
  // style only on the right and the bottom, where touching panes share it.
  for (final style in PaneStyle.values) {
    testWidgets(
      'a ${style.name} tile at its floor has room for 12 rows and 40 columns, '
      'no more',
      (tester) async {
        final prefs = appearancePrefsStore.value;
        addTearDown(() => appearancePrefsStore.value = prefs);
        appearancePrefsStore.value = prefs.copyWith(
          panes: prefs.panes.copyWith(style: style),
        );
        for (final (layout, index, axis) in const [
          ('mainAndGrid 8', 1, Axis.vertical),
          ('hand-sized widths', 0, Axis.horizontal),
        ]) {
          final area = await showArea(
            tester,
            layoutNamed(layout),
            Reached.mount,
            height: windowHeights['short']!,
            footer: 37.5,
            focus: index,
          );
          final screen = area.screenOf(index);
          final (room, cells) = axis == Axis.vertical
              ? (screen.drawn.height / screen.cell.height, 12)
              : (screen.drawn.width / screen.cell.width, 40);
          expect(
            room,
            closeTo(cells, eps),
            reason:
                '$layout: terminal ${screen.drawn.size}, cell ${screen.cell}',
          );
          await area.close();
        }
      },
      variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    );
  }
}
