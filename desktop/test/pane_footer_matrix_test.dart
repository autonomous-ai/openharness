// The pane area under the native footer, over every layout (#4864): no pane is
// taller than the area, the focused pane shows its header and its bottom, and
// whatever lies below the area is reached by a scrollbar that is shown.
//
// A table: add a layout to [_layouts], a way of reaching it to [_Reached], a
// window to [_heights] or a footer to [_footers].
import 'package:flutter/gestures.dart'
    show PointerDeviceKind, kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shared/theme/appearance_prefs_store.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/terminal/terminal_font_store.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/widgets/pane_resize_handle.dart';
import 'package:xterm/xterm.dart';

import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

/// The #4864 screenshot's window: 1883 x 1059 pt, the native toolbar 37.6 pt
/// above the area, the area's own 9.5 inset at its top and sides, the footer
/// strip below it.
const _width = 1883.0;
const _toolbar = 37.6;
const _inset = 9.5;
const _heights = {'tall': 1300.0, 'screenshot': 1059.0, 'short': 640.0};

/// max(28, the bar's cell) + 9.5: the default bar font, and a larger one.
const _footers = {'footer 37.5': 37.5, 'footer 49': 49.0};

class _Layout {
  const _Layout(this.name, this.count, this.arrange, {this.focus});
  final String name;
  final int count;
  final void Function(AppNotifier app) arrange;

  /// Pane indexes focused in turn; the first and the last when null.
  final List<int>? focus;

  List<int> get focused => focus ?? {0, count - 1}.toList();
}

void _byHand(AppNotifier app, int count, List<Rect> tiles) =>
    app.activeSwarm.savePaneSizes('$count:manual', PaneArrangement(tiles));

final _layouts = <_Layout>[
  _Layout('1 pane', 1, (_) {}),
  _Layout('2 stacked', 2, (a) => a.setPreset(2, PanePreset.rows)),
  _Layout('2 side by side', 2, (a) => a.setPreset(2, PanePreset.columns)),
  _Layout('2x2', 4, (a) => a.setPreset(4, PanePreset.quad)),
  _Layout('2x3', 6, (a) => a.setPreset(6, PanePreset.balanced2)),
  _Layout('3x2', 6, (a) => a.setPreset(6, PanePreset.balanced3)),
  _Layout('3x3', 9, (a) => a.setPreset(9, PanePreset.balanced3)),
  _Layout(
    'mainAndGrid 8',
    8,
    (a) => a.setPreset(8, PanePreset.mainAndGrid),
    focus: [0, 1, 7],
  ),
  _Layout(
    'grid + wide pane below',
    7,
    (a) => a.setPreset(7, PanePreset.balanced2),
  ),
  _Layout(
    'wide pane on top + grid',
    7,
    (a) => a.setPreset(7, PanePreset.mainOverGrid),
  ),
  _Layout('zoomed', 4, (a) {
    a.setPreset(4, PanePreset.quad);
    a.toggleZoomPane();
  }, focus: [3]),
  _Layout(
    'hand-sized heights',
    4,
    (a) => _byHand(a, 4, const [
      Rect.fromLTRB(0, 0, 1, .1),
      Rect.fromLTRB(0, .1, 1, .3),
      Rect.fromLTRB(0, .3, 1, .6),
      Rect.fromLTRB(0, .6, 1, 1),
    ]),
  ),
  _Layout(
    'hand-sized widths',
    3,
    (a) => _byHand(a, 3, const [
      Rect.fromLTRB(0, 0, .1, 1),
      Rect.fromLTRB(.1, 0, .4, 1),
      Rect.fromLTRB(.4, 0, 1, 1),
    ]),
  ),
  _Layout(
    'hand-sized tall + grid',
    8,
    (a) => _byHand(a, 8, PanePreset.mainAndGrid.tilesFor(8)),
    focus: [0, 1, 7],
  ),
  _Layout('pinned-width tall + grid', 8, (a) {
    a.setPreset(8, PanePreset.mainAndGrid);
    a.panes.first.fixedWidth = 420;
  }, focus: [0, 7]),
];

/// How the person arrives at the layout.
enum _Reached {
  mount,
  windowResize,
  newTab,
  tabShownAgain,

  /// The focused pane zoomed, then zoomed back.
  zoomedAndBack,

  /// The layout picked with the area already drawn.
  layoutPicked,

  /// The last pane opened with the area already drawn.
  paneAdded,

  /// A pane after the last closed with the area already drawn.
  paneClosed,
}

const _eps = .01;

void main() {
  for (final layout in _layouts) {
    for (final reached in _Reached.values) {
      testWidgets('${layout.name}, reached by ${reached.name}', (tester) async {
        final broken = <String>[];
        for (final MapEntry(key: window, value: height) in _heights.entries) {
          for (final MapEntry(key: bar, value: footer) in _footers.entries) {
            for (final focus in layout.focused) {
              final area = await _show(
                tester,
                layout,
                reached,
                height: height,
                footer: footer,
                focus: focus,
              );
              for (final problem in area.problems()) {
                broken.add('$window, $bar, focus $focus: $problem');
              }
              await area.close();
            }
          }
        }
        expect(broken, isEmpty, reason: broken.join('\n'));
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
    }
  }

  testWidgets('mainAndGrid scrolled to the end keeps the left pane whole', (
    tester,
  ) async {
    for (final MapEntry(key: window, value: height) in _heights.entries) {
      final area = await _show(
        tester,
        _layouts.firstWhere((l) => l.name == 'mainAndGrid 8'),
        _Reached.mount,
        height: height,
        footer: 37.5,
        focus: 7,
      );
      final scroll = area.scroll;
      await area.dragThumb(area.grid.height);
      expect(scroll.offset, scroll.position.maxScrollExtent, reason: window);
      final left = area.frameOf(0)!;
      expect(
        left.top >= area.grid.top - _eps &&
            left.bottom <= area.grid.bottom + _eps,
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
    final area = await _show(
      tester,
      _layouts.firstWhere((l) => l.name == 'mainAndGrid 8'),
      _Reached.mount,
      height: _heights['short']!,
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

  // Scrolling is a hot path: a tall pane follows the offset at paint, as its
  // own layer, so the canvas under it is not painted again on every frame.
  testWidgets('scrolling past a tall pane repaints only that pane', (
    tester,
  ) async {
    final area = await _show(
      tester,
      _layouts.firstWhere((l) => l.name == 'mainAndGrid 8'),
      _Reached.mount,
      height: _heights['short']!,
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
    expect(left.top, closeTo(area.grid.top, _eps));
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
    tester.view.physicalSize = Size(_width * 2, _heights['tall']! * 2);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(home: PaneGrid(notifier: app, swarmMode: true)),
    );
    await tester.pump();
    final size = pane.lastViewSize!;
    app.selectSwarm(shown);
    await tester.pump();
    tester.view.physicalSize = Size(_width * 2, _heights['short']! * 2);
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
    final area = await _show(
      tester,
      _layouts.firstWhere((l) => l.name == 'mainAndGrid 8'),
      _Reached.newTab,
      height: _heights['short']!,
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
        final area = await _show(
          tester,
          _layouts.firstWhere((l) => l.name == 'mainAndGrid 8'),
          _Reached.mount,
          height: _heights[window]!,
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
      final area = await _show(
        tester,
        _layouts.firstWhere((l) => l.name == 'hand-sized widths'),
        _Reached.mount,
        height: _heights['screenshot']!,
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
          final area = await _show(
            tester,
            _layouts.firstWhere((l) => l.name == layout),
            _Reached.mount,
            height: _heights['short']!,
            footer: 37.5,
            focus: index,
          );
          final screen = area.screenOf(index);
          final (room, cells) = axis == Axis.vertical
              ? (screen.drawn.height / screen.cell.height, 12)
              : (screen.drawn.width / screen.cell.width, 40);
          expect(
            room,
            closeTo(cells, _eps),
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

/// One drawn pane area and what the rule reads from it.
class _Area {
  _Area(this.tester, this.app, this.focusedId);
  final WidgetTester tester;
  final AppNotifier app;
  final int focusedId;

  Rect get grid => tester.getRect(find.byType(PaneGrid));

  ScrollController get scroll => tester
      .widgetList<SingleChildScrollView>(find.byType(SingleChildScrollView))
      .firstWhere((view) => view.scrollDirection == Axis.vertical)
      .controller!;

  bool get thumbShown => tester
      .widgetList<RawScrollbar>(
        find.byWidgetPredicate((w) => w is RawScrollbar),
      )
      .any(
        (bar) =>
            identical(bar.controller, scroll) && bar.thumbVisibility == true,
      );

  /// Drags the vertical thumb [dy] down, as a person scrolls the area.
  Future<void> dragThumb(double dy) async {
    final area = grid;
    await tester.dragFrom(
      Offset(area.right - 4, area.top + 20),
      Offset(0, dy),
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump();
  }

  /// The pane's frame as drawn, or null when it is not drawn.
  Rect? frameOf(int index) {
    final pane = app.panes[index];
    if (app.zoomedPaneId != null && pane.id != app.zoomedPaneId) return null;
    final frame = find.byKey(ValueKey('pane-frame:${pane.id}'));
    return frame.evaluate().isEmpty ? null : tester.getRect(frame);
  }

  /// The pane's terminal as the renderer lays it out, inside the view's own
  /// padding: its size is what the terminal reports.
  ({Rect drawn, Size cell, int rows, int columns}) screenOf(int index) {
    final terminal = app.panes[index].session!.terminal;
    final view = find.byWidgetPredicate(
      (w) => w is TerminalView && identical(w.terminal, terminal),
    );
    final screen = tester.state<TerminalViewState>(view).renderTerminal;
    return (
      drawn: screen.localToGlobal(Offset.zero) & screen.size,
      cell: screen.cellSize,
      rows: screen.size.height ~/ screen.cellSize.height,
      columns: screen.size.width ~/ screen.cellSize.width,
    );
  }

  List<String> problems() {
    final area = grid;
    final problems = <String>[];
    final below = <int>[];
    Rect? focused;
    for (var i = 0; i < app.panes.length; i++) {
      final frame = frameOf(i);
      if (frame == null) continue;
      if (app.panes[i].id == focusedId) focused = frame;
      // (a) No pane is taller than the area.
      if (frame.height > area.height + _eps) {
        problems.add(
          'pane $i is ${frame.height.toStringAsFixed(1)} tall in a '
          '${area.height.toStringAsFixed(1)} area',
        );
      }
      if (frame.bottom > area.bottom + _eps) below.add(i);
    }
    // (b) The focused pane shows its header and its bottom.
    if (focused == null) {
      problems.add('the focused pane is not drawn');
    } else if (focused.top < area.top - _eps ||
        focused.bottom > area.bottom + _eps) {
      problems.add(
        'the focused pane spans ${focused.top.toStringAsFixed(1)}..'
        '${focused.bottom.toStringAsFixed(1)} in an area '
        '${area.top.toStringAsFixed(1)}..${area.bottom.toStringAsFixed(1)}',
      );
    }
    // (c) A pane below the area is reached by a scrollbar that is shown.
    if (below.isNotEmpty &&
        (scroll.position.maxScrollExtent <= 0 || !thumbShown)) {
      problems.add('panes $below are below the area with no scrollbar shown');
    }
    return problems;
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    tester.view.reset();
    app.dispose();
  }
}

Future<_Area> _show(
  WidgetTester tester,
  _Layout layout,
  _Reached reached, {
  required double height,
  required double footer,
  required int focus,
  double ratio = 2,
}) async {
  final app = createApp();
  app.machineStates['m']!.nodeOnline = true;
  String? other;
  if (reached == _Reached.newTab || reached == _Reached.tabShownAgain) {
    app.adoptSessionForTest(terminal('other', []));
    other = app.activeSwarmId;
    app.newSwarm();
  }
  final count = switch (reached) {
    _Reached.paneAdded => layout.count - 1,
    _Reached.paneClosed => layout.count + 1,
    _ => layout.count,
  };
  for (var i = 0; i < count; i++) {
    app.adoptSessionForTest(terminal('a$i', []));
  }
  final tab = app.activeSwarmId;
  if (focus < count) app.focusPane(app.panes[focus].id);
  if (reached != _Reached.layoutPicked) layout.arrange(app);

  final host = MaterialApp(
    home: Column(
      children: [
        const SizedBox(height: _toolbar),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(_inset, _inset, _inset, 0),
            child: PaneGrid(notifier: app, swarmMode: true),
          ),
        ),
        SizedBox(height: footer),
      ],
    ),
  );

  tester.view.devicePixelRatio = ratio;
  void window(double h) =>
      tester.view.physicalSize = Size(_width * ratio, h * ratio);
  switch (reached) {
    case _Reached.mount:
      window(height);
      await tester.pumpWidget(host);
    case _Reached.windowResize:
      window(1500);
      await tester.pumpWidget(host);
      await tester.pump();
      window(height);
    case _Reached.newTab:
      app.selectSwarm(other!);
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      app.selectSwarm(tab);
    case _Reached.tabShownAgain:
      window(1500);
      await tester.pumpWidget(host);
      await tester.pump();
      app.selectSwarm(other!);
      await tester.pump();
      window(height);
      await tester.pump();
      app.selectSwarm(tab);
    case _Reached.zoomedAndBack:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      app.toggleZoomPane();
      await tester.pump();
      app.toggleZoomPane();
    case _Reached.layoutPicked:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      layout.arrange(app);
    case _Reached.paneAdded:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      // The seam adds quietly: the new session's first news draws it. The
      // focus moves without a reveal of its own; the arrangement's is tested.
      app
          .adoptSessionForTest(terminal('a$count', []))
          .session!
          .renameAgent('a$count');
      app.focusPane(app.panes[focus].id);
    case _Reached.paneClosed:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      await app.closePane(app.panes.last.id);
  }
  await tester.pump();
  return _Area(tester, app, app.panes[focus].id);
}
