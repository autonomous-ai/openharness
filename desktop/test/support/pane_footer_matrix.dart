// The pane area under the native footer, over every layout (#4864): no pane is
// taller than the area, the focused pane shows its header and its bottom, and
// whatever lies below the area is reached by a scrollbar that is shown.
//
// A table: add a layout to [_layouts], a way of reaching it to [Reached], a
// window to [windowHeights] or a footer to [_footers]. The matrix is split over
// the pane_footer_matrix_*_test.dart files, each naming its layouts to
// [footerMatrix], so no one file outgrows a CI shard's time limit.
import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_arrangement.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:xterm/xterm.dart';

import '../swarm_screen_test.dart' show terminal;
import '../swarm_state_test.dart' show createApp;

/// The #4864 screenshot's window: 1883 x 1059 pt, the native toolbar 37.6 pt
/// above the area, the area's own 9.5 inset at its top and sides, the footer
/// strip below it.
const windowWidth = 1883.0;
const _toolbar = 37.6;
const _inset = 9.5;
const windowHeights = {'tall': 1300.0, 'screenshot': 1059.0, 'short': 640.0};

/// max(28, the bar's cell) + 9.5: the default bar font, and a larger one.
const _footers = {'footer 37.5': 37.5, 'footer 49': 49.0};

class MatrixLayout {
  const MatrixLayout(this.name, this.count, this.arrange, {this.focus});
  final String name;
  final int count;
  final void Function(AppNotifier app) arrange;

  /// Pane indexes focused in turn; the first and the last when null.
  final List<int>? focus;

  List<int> get focused => focus ?? {0, count - 1}.toList();
}

void _byHand(AppNotifier app, int count, List<Rect> tiles) =>
    app.activeSwarm.savePaneSizes('$count:manual', PaneArrangement(tiles));

final _layouts = <MatrixLayout>[
  MatrixLayout('1 pane', 1, (_) {}),
  MatrixLayout('2 stacked', 2, (a) => a.setPreset(2, PanePreset.rows)),
  MatrixLayout('2 side by side', 2, (a) => a.setPreset(2, PanePreset.columns)),
  MatrixLayout('2x2', 4, (a) => a.setPreset(4, PanePreset.quad)),
  MatrixLayout('2x3', 6, (a) => a.setPreset(6, PanePreset.balanced2)),
  MatrixLayout('3x2', 6, (a) => a.setPreset(6, PanePreset.balanced3)),
  MatrixLayout('3x3', 9, (a) => a.setPreset(9, PanePreset.balanced3)),
  MatrixLayout(
    'mainAndGrid 8',
    8,
    (a) => a.setPreset(8, PanePreset.mainAndGrid),
    focus: [0, 1, 7],
  ),
  MatrixLayout(
    'grid + wide pane below',
    7,
    (a) => a.setPreset(7, PanePreset.balanced2),
  ),
  MatrixLayout(
    'wide pane on top + grid',
    7,
    (a) => a.setPreset(7, PanePreset.mainOverGrid),
  ),
  MatrixLayout('zoomed', 4, (a) {
    a.setPreset(4, PanePreset.quad);
    a.toggleZoomPane();
  }, focus: [3]),
  MatrixLayout(
    'hand-sized heights',
    4,
    (a) => _byHand(a, 4, const [
      Rect.fromLTRB(0, 0, 1, .1),
      Rect.fromLTRB(0, .1, 1, .3),
      Rect.fromLTRB(0, .3, 1, .6),
      Rect.fromLTRB(0, .6, 1, 1),
    ]),
  ),
  MatrixLayout(
    'hand-sized widths',
    3,
    (a) => _byHand(a, 3, const [
      Rect.fromLTRB(0, 0, .1, 1),
      Rect.fromLTRB(.1, 0, .4, 1),
      Rect.fromLTRB(.4, 0, 1, 1),
    ]),
  ),
  MatrixLayout(
    'hand-sized tall + grid',
    8,
    (a) => _byHand(a, 8, PanePreset.mainAndGrid.tilesFor(8)),
    focus: [0, 1, 7],
  ),
  MatrixLayout('pinned-width tall + grid', 8, (a) {
    a.setPreset(8, PanePreset.mainAndGrid);
    a.panes.first.fixedWidth = 420;
  }, focus: [0, 7]),
];

/// How the person arrives at the layout.
enum Reached {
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

const eps = .01;

/// The layout named [name] in the table.
MatrixLayout layoutNamed(String name) =>
    _layouts.firstWhere((l) => l.name == name);

/// The matrix's tests for the [layouts] named: every way of reaching each.
void footerMatrix(List<String> layouts) {
  for (final layout in layouts.map(layoutNamed)) {
    for (final reached in Reached.values) {
      testWidgets('${layout.name}, reached by ${reached.name}', (tester) async {
        final broken = <String>[];
        for (final MapEntry(key: window, value: height)
            in windowHeights.entries) {
          for (final MapEntry(key: bar, value: footer) in _footers.entries) {
            for (final focus in layout.focused) {
              final area = await showArea(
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
}

/// One drawn pane area and what the rule reads from it.
class PaneArea {
  PaneArea(this.tester, this.app, this.focusedId);
  final WidgetTester tester;
  final AppNotifier app;
  final int focusedId;

  Rect get grid => tester.getRect(find.byType(PaneGrid));

  ScrollController get scroll => _scrollAlong(Axis.vertical);

  ScrollController get sideways => _scrollAlong(Axis.horizontal);

  ScrollController _scrollAlong(Axis axis) => tester
      .widgetList<SingleChildScrollView>(find.byType(SingleChildScrollView))
      .firstWhere((view) => view.scrollDirection == axis)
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
      if (frame.height > area.height + eps) {
        problems.add(
          'pane $i is ${frame.height.toStringAsFixed(1)} tall in a '
          '${area.height.toStringAsFixed(1)} area',
        );
      }
      if (frame.bottom > area.bottom + eps) below.add(i);
    }
    // (b) The focused pane shows its header and its bottom.
    if (focused == null) {
      problems.add('the focused pane is not drawn');
    } else if (focused.top < area.top - eps ||
        focused.bottom > area.bottom + eps) {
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

Future<PaneArea> showArea(
  WidgetTester tester,
  MatrixLayout layout,
  Reached reached, {
  required double height,
  required double footer,
  required int focus,
  double ratio = 2,
}) async {
  final app = createApp();
  app.machineStates['m']!.nodeOnline = true;
  String? other;
  if (reached == Reached.newTab || reached == Reached.tabShownAgain) {
    app.adoptSessionForTest(terminal('other', []));
    other = app.activeSwarmId;
    app.newSwarm();
  }
  final count = switch (reached) {
    Reached.paneAdded => layout.count - 1,
    Reached.paneClosed => layout.count + 1,
    _ => layout.count,
  };
  for (var i = 0; i < count; i++) {
    app.adoptSessionForTest(terminal('a$i', []));
  }
  final tab = app.activeSwarmId;
  if (focus < count) app.focusPane(app.panes[focus].id);
  if (reached != Reached.layoutPicked) layout.arrange(app);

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
      tester.view.physicalSize = Size(windowWidth * ratio, h * ratio);
  switch (reached) {
    case Reached.mount:
      window(height);
      await tester.pumpWidget(host);
    case Reached.windowResize:
      window(1500);
      await tester.pumpWidget(host);
      await tester.pump();
      window(height);
    case Reached.newTab:
      app.selectSwarm(other!);
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      app.selectSwarm(tab);
    case Reached.tabShownAgain:
      window(1500);
      await tester.pumpWidget(host);
      await tester.pump();
      app.selectSwarm(other!);
      await tester.pump();
      window(height);
      await tester.pump();
      app.selectSwarm(tab);
    case Reached.zoomedAndBack:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      app.toggleZoomPane();
      await tester.pump();
      app.toggleZoomPane();
    case Reached.layoutPicked:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      layout.arrange(app);
    case Reached.paneAdded:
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
    case Reached.paneClosed:
      window(height);
      await tester.pumpWidget(host);
      await tester.pump();
      await app.closePane(app.panes.last.id);
  }
  await tester.pump();
  return PaneArea(tester, app, app.panes[focus].id);
}
