// Past 20 panes the pane area paints only what is in view (#5612). Main left
// draws no dividers there and its main pane stays while the right column
// scrolls. A tile scrolled out of view stays mounted with its session open,
// offstage with its tickers off, and comes back with no resize and with what it
// missed. Signed out, 64 panes at 1440×900, Main left.
import 'dart:convert';

import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:xterm/xterm.dart';

import 'support/focus_in.dart';
import 'swarm_interactions_test.dart' show chord;
import 'swarm_state_test.dart' show createApp;

/// A tab of [count] harnesses, Main left, each session recording the type of
/// every message it sends.
class _Tab {
  _Tab(int count, {int focus = 0, DateTime Function()? now}) {
    app.machineStates['m']!.nodeOnline = true;
    for (var i = 0; i < count; i++) {
      final types = <String>[];
      final session =
          TerminalSession(
              machineId: 'm',
              agentId: 'a$i',
              agentName: 'Session a$i',
              engineId: 'codex',
              now: now,
              send: (type, data) async {
                if (type == 'terminal_resize') {
                  final sizes = resizePayloads.putIfAbsent(i + 1, () => []);
                  sizes.add((
                    cols: data['cols'] as int,
                    rows: data['rows'] as int,
                  ));
                }
                types.add(type);
                return true;
              },
              sendBinary: (_) async => true,
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId = 'stream-a$i';
      final pane = app.adoptSessionForTest(session);
      panes.add(pane);
      sent[pane.id] = types;
    }
    app.setPreset(count, PanePreset.mainAndGrid);
    app.focusPane(panes[focus].id);
  }

  final AppNotifier app = createApp();
  final panes = <TerminalPane>[];
  final sent = <int, List<String>>{};
  final resizePayloads = <int, List<({int cols, int rows})>>{};

  int resizes(TerminalPane pane) =>
      sent[pane.id]!.where((type) => type == 'terminal_resize').length;
}

/// The window's first frame.
Future<void> _open(WidgetTester tester, AppNotifier app) async {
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
}

Future<void> _mount(WidgetTester tester, AppNotifier app) async {
  await _open(tester, app);
  await tester.pump(const Duration(milliseconds: 100));
}

Future<void> _close(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(const SizedBox());
  app.dispose();
}

Future<void> _output(TerminalSession session, int sequence, String text) =>
    session.handleBinary(
      TerminalBinaryFrame(
        kind: sequence == 0
            ? TerminalBinaryKind.keyframe
            : TerminalBinaryKind.output,
        streamId: session.streamId!,
        seq: sequence,
        compressed: false,
        bytes: utf8.encode(text),
        cols: sequence == 0 ? 80 : null,
        rows: sequence == 0 ? 24 : null,
      ),
    );

/// The pane's frame; painted only when found onstage.
Finder _frame(TerminalPane pane, {bool skipOffstage = true}) =>
    find.byKey(ValueKey('pane-frame:${pane.id}'), skipOffstage: skipOffstage);

bool _painted(TerminalPane pane) => _frame(pane).evaluate().isNotEmpty;

/// Where the pane is laid out, painted or not.
Rect _rect(WidgetTester tester, TerminalPane pane) =>
    tester.getRect(_frame(pane, skipOffstage: false));

/// The State of the layer the pane is drawn in, painted or not; null when it
/// is not mounted.
State? _layer(TerminalPane pane) {
  State? layer;
  pane.cellKey.currentContext?.visitAncestorElements((element) {
    if ('${element.widget.runtimeType}' != '_PaneLayer') return true;
    layer = (element as StatefulElement).state;
    return false;
  });
  return layer;
}

Rect _area(WidgetTester tester) => tester.getRect(find.byType(PaneGrid));

ScrollController _scroll(WidgetTester tester) => tester
    .widgetList<SingleChildScrollView>(
      find.descendant(
        of: find.byType(PaneGrid),
        matching: find.byType(SingleChildScrollView),
      ),
    )
    .firstWhere((view) => view.scrollDirection == Axis.vertical)
    .controller!;

/// One row of the right column: the step from one tile to the one below it.
double _row(WidgetTester tester, _Tab tab) =>
    _rect(tester, tab.panes[3]).top - _rect(tester, tab.panes[1]).top;

/// A mouse resting in the gap between the main pane and the right column,
/// where the wheel scrolls the area: over a terminal, it scrolls that
/// terminal's history first.
Future<TestPointer> _mouseOver(WidgetTester tester, _Tab tab) async {
  final mouse = TestPointer(1, PointerDeviceKind.mouse);
  final main = tester.getRect(_frame(tab.panes[0]));
  await tester.sendEventToBinding(
    mouse.hover(Offset(main.right + kPaneGap / 2, main.center.dy)),
  );
  await tester.pump();
  return mouse;
}

Future<void> _wheel(WidgetTester tester, TestPointer mouse, double dy) async {
  await tester.sendEventToBinding(mouse.scroll(Offset(0, dy)));
  await tester.pump();
}

/// The panes whose frame meets the pane area as it is drawn.
List<TerminalPane> _inView(WidgetTester tester, _Tab tab) => [
  for (final pane in tab.panes)
    if (_rect(tester, pane).overlaps(_area(tester))) pane,
];

// The pane cell's LayoutBuilder records its constraints once per layout.
class _MeasuredPane extends TerminalPane {
  _MeasuredPane(TerminalPane pane)
    : super(id: pane.id, machineId: pane.machineId, agentId: pane.agentId) {
    session = pane.session;
  }

  int layouts = 0;
  VoidCallback? onLayout;

  @override
  set lastViewSize(Size? size) {
    layouts++;
    onLayout?.call();
    super.lastViewSize = size;
  }
}

void main() {
  testWidgets('only onstage tiles lay out on each resize step', (tester) async {
    final tab = _Tab(48);
    final panes = <_MeasuredPane>[
      for (final pane in tab.panes) _MeasuredPane(pane),
    ];
    tab.app.panes.setAll(0, panes);
    tab.panes.setAll(0, panes);
    try {
      await _mount(tester, tab.app);
      for (final width in [1460.0, 1480.0, 1500.0]) {
        for (final pane in panes) {
          pane.layouts = 0;
        }
        tester.view.physicalSize = Size(width, 900);
        await tester.pump(const Duration(milliseconds: 16));
        final painted = panes.where(_painted).length;
        expect(painted, lessThan(panes.length));
        expect(panes.fold(0, (sum, p) => sum + p.layouts), painted);
        for (final pane in panes) {
          expect(
            pane.layouts,
            _painted(pane) ? 1 : 0,
            reason: 'pane ${pane.id}',
          );
        }
      }
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('a busy frame does not count as idle time during a drag', (
    tester,
  ) async {
    final tab = _Tab(48, now: tester.binding.clock.now);
    final panes = [for (final pane in tab.panes) _MeasuredPane(pane)];
    tab.app.panes.setAll(0, panes);
    tab.panes.setAll(0, panes);
    try {
      await _mount(tester, tab.app);
      for (final pane in panes) {
        pane.layouts = 0;
      }
      final binding = tester.binding as AutomatedTestWidgetsFlutterBinding;
      panes.first.onLayout = () {
        binding.elapseBlocking(const Duration(milliseconds: 300));
      };
      var expected = 0;
      for (var step = 1; step <= 20; step++) {
        tester.view.physicalSize = Size(1440 + 16.0 * step, 900);
        await tester.pump();
        expected += panes.where(_painted).length;
        // Let any overdue timer run before the next window event arrives.
        await tester.pump(const Duration(milliseconds: 16));
      }
      int layouts() => panes.fold(0, (sum, pane) => sum + pane.layouts);
      expect(layouts(), expected);
      // The last gap was 16 ms. Hold through 149 ms, settle at 150.
      await tester.pump(const Duration(milliseconds: 133));
      expect(layouts(), expected);
      await tester.pump(const Duration(milliseconds: 1));
      expect(layouts(), expected + panes.where((p) => !_painted(p)).length);
    } finally {
      await _close(tester, tab.app);
    }
  });

  for (final steps in [1, 6]) {
    testWidgets('$steps window changes settle each final remote size once', (
      tester,
    ) async {
      final tab = _Tab(48, now: tester.binding.clock.now);
      try {
        await _mount(tester, tab.app);
        final old = {for (final p in tab.panes) p.id: p.lastViewSize};
        tab.resizePayloads.clear();

        for (var step = 1; step <= steps; step++) {
          tester.view.physicalSize = Size.lerp(
            const Size(1440, 900),
            const Size(2400, 1350),
            step / steps,
          )!;
          await tester.pump(const Duration(milliseconds: 16));
        }
        final culled = tab.panes.where((p) => !_painted(p)).toList();
        expect(culled, isNotEmpty);
        for (final p in culled) {
          expect(p.lastViewSize, old[p.id]);
          expect(tab.resizePayloads[p.id], isNull);
        }

        await tester.pump(const Duration(milliseconds: 150));
        await tester.pump(const Duration(milliseconds: 50));
        for (final p in tab.panes) {
          expect(p.lastViewSize, isNot(old[p.id]));
          final terminal = tester
              .state<TerminalViewState>(
                find.descendant(
                  of: _frame(p, skipOffstage: false),
                  matching: find.byType(TerminalView, skipOffstage: false),
                ),
              )
              .renderTerminal;
          final cols = terminal.size.width ~/ terminal.cellSize.width;
          final rows = terminal.size.height ~/ terminal.cellSize.height;
          final finalSize = (
            cols: cols.clamp(TerminalSession.minCols, TerminalSession.maxCols),
            rows: rows.clamp(TerminalSession.minRows, TerminalSession.maxRows),
          );
          final sizes = tab.resizePayloads[p.id]!;
          expect(sizes.last, finalSize, reason: 'pane ${p.id}');
          expect(sizes.where((s) => s == finalSize), hasLength(1));
          if (steps == 1 || culled.contains(p)) expect(sizes, hasLength(1));
        }
      } finally {
        await _close(tester, tab.app);
      }
    });
  }

  testWidgets(
    'scroll brings a half-visible tile to its newest size in one frame',
    (tester) async {
      final tab = _Tab(48, now: tester.binding.clock.now);
      final far = tab.panes[21];
      try {
        await _mount(tester, tab.app);
        final mouse = await _mouseOver(tester, tab);
        final old = far.lastViewSize;
        final initial = _rect(tester, far);
        for (final width in [1480.0, 1520.0]) {
          tester.view.physicalSize = Size(width, 900);
          await tester.pump(const Duration(milliseconds: 16));
          expect(far.lastViewSize, old);
        }
        final latest = tab.panes[1].lastViewSize!;
        expect(latest, isNot(old));
        final area = _area(tester);
        final scroll = _scroll(tester);
        final target = initial.top - area.bottom + latest.height / 2;
        await _wheel(tester, mouse, target - scroll.offset);
        expect(_painted(far), isTrue);
        final frame = _rect(tester, far);
        expect(frame.width, closeTo(latest.width, 0.001));
        expect(frame.height, closeTo(latest.height, 0.001));
        expect(frame.intersect(area).height, closeTo(frame.height / 2, 1));

        // No new canvas build between scrolls. Each tile keeps the size it
        // took on screen, even if it goes offstage before the drag settles.
        final near = tab.panes[1];
        expect(_painted(near), isFalse);
        expect(near.lastViewSize, latest);
        await _wheel(tester, mouse, -scroll.offset);
        expect(_painted(far), isFalse);
        expect(far.lastViewSize, frame.size);
        await _wheel(tester, mouse, target);
        expect(_rect(tester, far), frame);
      } finally {
        await _close(tester, tab.app);
      }
    },
  );

  testWidgets('keyboard reveal during a resize lays out before painting', (
    tester,
  ) async {
    final tab = _Tab(48, focus: 1);
    final far = tab.panes[41];
    try {
      await _mount(tester, tab.app);
      tab.app.focusPane(far.id, reveal: true);
      await tester.pump();
      await tester.pump();
      await chord(tester, LogicalKeyboardKey.bracketLeft);
      expect(tab.app.focusedPaneId, tab.panes[1].id);
      final old = far.lastViewSize;
      tester.view.physicalSize = const Size(1520, 900);
      await tester.pump();
      expect(far.lastViewSize, old);
      final latest = tab.panes[1].lastViewSize;
      await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
      await tester.sendKeyEvent(LogicalKeyboardKey.bracketRight);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
      await tester.pump();
      expect(tab.app.focusedPaneId, far.id);
      expect(_painted(far), isTrue);
      expect(_rect(tester, far).width, closeTo(latest!.width, 0.001));
      expect(_rect(tester, far).height, closeTo(latest.height, 0.001));
      expect(
        focusIsIn(
          find.descendant(of: _frame(far), matching: find.byType(TerminalView)),
        ),
        isTrue,
      );
    } finally {
      await _close(tester, tab.app);
    }
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('a tab switch mid-drag never applies another tab’s geometry', (
    tester,
  ) async {
    final tab = _Tab(48);
    final far = tab.panes[21];
    try {
      await _mount(tester, tab.app);
      final first = tab.app.activeSwarmId;
      final old = far.lastViewSize;
      tester.view.physicalSize = const Size(1520, 900);
      await tester.pump();
      expect(far.lastViewSize, old);
      tab.app.newSwarm(name: 'Other');
      await tester.pump();
      tester.view.physicalSize = const Size(1600, 900);
      await tester.pump();
      expect(far.lastViewSize, old);
      tab.app.selectSwarm(first);
      await tester.pump();
      expect(_rect(tester, tab.panes.first).size, tab.panes.first.lastViewSize);
      await tester.pump(const Duration(milliseconds: 150));
      expect(
        far.lastViewSize!.width,
        closeTo(tab.panes[1].lastViewSize!.width, 0.001),
      );
      expect(
        far.lastViewSize!.height,
        closeTo(tab.panes[1].lastViewSize!.height, 0.001),
      );
      expect(far.lastViewSize, isNot(old));
      expect(_painted(far), isFalse);
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('Main left past 20 draws no dividers', (tester) async {
    final tab = _Tab(25);
    tab.app.setPreset(20, PanePreset.mainAndGrid);
    final dividers = find.byWidgetPredicate(
      (w) =>
          w.key is ValueKey<String> &&
          (w.key as ValueKey<String>).value.startsWith('resize:'),
      skipOffstage: false,
    );
    try {
      await _mount(tester, tab.app);
      expect(tab.app.presetFor(25), PanePreset.mainAndGrid);
      expect(dividers, findsNothing);

      // Back to 20, Main left as chosen there, with its dividers.
      for (final pane in tab.panes.sublist(20)) {
        await tab.app.closePane(pane.id);
      }
      await tester.pump();
      expect(tab.app.presetFor(20), PanePreset.mainAndGrid);
      expect(dividers, findsWidgets);
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('the main pane stays while the right column scrolls', (
    tester,
  ) async {
    final tab = _Tab(64);
    try {
      await _mount(tester, tab.app);
      final main = tester.getRect(_frame(tab.panes[0]));
      final right = _rect(tester, tab.panes[5]);
      final row = _row(tester, tab);
      final mouse = await _mouseOver(tester, tab);

      await _wheel(tester, mouse, 3 * row);

      final offset = _scroll(tester).offset;
      expect(offset, closeTo(3 * row, .01));
      expect(tester.getRect(_frame(tab.panes[0])), main);
      expect(_rect(tester, tab.panes[5]).top, closeTo(right.top - offset, .01));
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('a tile out of view is mounted, offstage and quiet', (
    tester,
  ) async {
    final tab = _Tab(64);
    // Ten rows below the top of the right column.
    final far = tab.panes[1 + 2 * 10];
    final session = far.session!;
    try {
      await _mount(tester, tab.app);
      final frame = _frame(far, skipOffstage: false);
      final layer = find.ancestor(
        of: frame,
        matching: find.byWidgetPredicate(
          (w) => '${w.runtimeType}' == '_PaneLayer',
          skipOffstage: false,
        ),
      );
      final state = tester.state(layer);
      expect(_painted(far), isFalse);
      expect(
        find.ancestor(
          of: frame,
          matching: find.byWidgetPredicate(
            (w) => w is Offstage && w.offstage,
            skipOffstage: false,
          ),
        ),
        findsOneWidget,
      );
      expect(TickerMode.valuesOf(tester.element(frame)).enabled, isFalse);
      // The row just below the area is drawn before it scrolls in.
      final below = tab.panes.firstWhere(
        (pane) => _rect(tester, pane).top >= _area(tester).bottom,
      );
      expect(_painted(below), isTrue);

      // Scrolled there and back, the same tile.
      final mouse = await _mouseOver(tester, tab);
      final top = _rect(tester, far).top - _area(tester).top;
      await _wheel(tester, mouse, top);
      expect(_painted(far), isTrue);
      expect(TickerMode.valuesOf(tester.element(frame)).enabled, isTrue);
      expect(tester.state(layer), same(state));
      await _wheel(tester, mouse, -top);
      expect(_painted(far), isFalse);
      expect(tester.state(layer), same(state));

      // Its session was never closed or let go.
      expect(far.session, same(session));
      expect(session.status, TerminalSessionStatus.controlling);
      expect(session.closedHere, isFalse);
      expect(tab.sent[far.id], isNot(contains('terminal_close')));
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets(
    'a culled tile shown again resizes nothing and shows its output',
    (tester) async {
      final tab = _Tab(64);
      final far = tab.panes[1 + 2 * 10];
      final session = far.session!;
      await _output(session, 0, 'first screen\r\n');
      try {
        await _mount(tester, tab.app);
        // Past the resize coalescing window, so every size it took is sent.
        await tester.pump(const Duration(milliseconds: 100));
        expect(_painted(far), isFalse);
        final resizes = tab.resizes(far);

        for (var i = 1; i <= 40; i++) {
          await _output(session, i, 'culled output $i\r\n');
        }
        await tester.pump();
        final mouse = await _mouseOver(tester, tab);
        await _wheel(tester, mouse, _rect(tester, far).top - _area(tester).top);
        await tester.pump(const Duration(milliseconds: 100));

        expect(_painted(far), isTrue);
        expect(tab.resizes(far), resizes);
        // Its last line is on its screen.
        final view = tester.state<TerminalViewState>(
          find.byWidgetPredicate(
            (w) => w is TerminalView && identical(w.terminal, session.terminal),
          ),
        );
        expect(view.widget.renderingEnabled, isTrue);
        final lines = session.terminal.buffer.lines;
        final last = [
          for (var i = 0; i < lines.length; i++)
            if (lines[i].getText().contains('culled output 40')) i,
        ].single;
        final render = view.renderTerminal;
        final at = render.getOffset(CellOffset(0, last)).dy;
        expect(at, greaterThanOrEqualTo(0));
        expect(at + render.lineHeight, lessThanOrEqualTo(render.size.height));
      } finally {
        await _close(tester, tab.app);
      }
    },
  );

  testWidgets('a scroll rebuilds no pane and no canvas, tiles flipped or not', (
    tester,
  ) async {
    final tab = _Tab(64);
    final previous = debugOnRebuildDirtyWidget;
    final rebuilt = <String>[];
    try {
      await _mount(tester, tab.app);
      final mouse = await _mouseOver(tester, tab);
      final row = _row(tester, tab);
      Set<int> painted() => {
        for (final pane in tab.panes)
          if (_painted(pane)) pane.id,
      };
      debugOnRebuildDirtyWidget = (element, _) {
        final type = '${element.widget.runtimeType}';
        if (const {
          '_SwarmCanvas',
          '_PaneCell',
          'TerminalPanel',
        }.contains(type)) {
          rebuilt.add(type);
        }
      };

      final before = painted();
      await _wheel(tester, mouse, 2);
      expect(painted(), before);
      expect(rebuilt, isEmpty);

      await _wheel(tester, mouse, row);
      final after = painted();
      final flipped = before.difference(after).union(after.difference(before));
      expect(flipped, isNotEmpty, reason: 'a row of tiles left or came');
      expect(rebuilt, isEmpty);
    } finally {
      debugOnRebuildDirtyWidget = previous;
      await _close(tester, tab.app);
    }
  });

  testWidgets('a reveal by correctPixels paints the tiles in view', (
    tester,
  ) async {
    // Opened with its focused pane far down: the first layout scrolls to it
    // once the area attaches, telling no listener. Its first frame.
    final opened = _Tab(64, focus: 41);
    try {
      await _open(tester, opened.app);
      expect(_scroll(tester).offset, greaterThan(0));
      final shown = _inView(tester, opened);
      expect(shown, isNotEmpty);
      expect([
        for (final pane in shown)
          if (!_painted(pane)) pane.id,
      ], isEmpty);
    } finally {
      await _close(tester, opened.app);
    }

    // Scrolled away from its focused pane, then the window made shorter: the
    // layout brings the focused pane back, telling no listener.
    final tab = _Tab(64, focus: 1);
    try {
      await _mount(tester, tab.app);
      final mouse = await _mouseOver(tester, tab);
      await _wheel(tester, mouse, 40 * _row(tester, tab));
      expect(_painted(tab.panes[3]), isFalse, reason: 'scrolled away');

      tester.view.physicalSize = const Size(1440, 760);
      await tester.pump();

      expect(_scroll(tester).offset, lessThan(_row(tester, tab)));
      final shown = _inView(tester, tab);
      expect(shown, contains(tab.panes[3]));
      expect([
        for (final pane in shown)
          if (!_painted(pane)) pane.id,
      ], isEmpty);
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('focus to a culled pane brings it into view with the keyboard', (
    tester,
  ) async {
    final tab = _Tab(64, focus: 1);
    final far = tab.panes[41];
    final terminal = find.descendant(
      of: _frame(far),
      matching: find.byType(TerminalView),
    );
    try {
      await _mount(tester, tab.app);
      expect(_painted(far), isFalse);

      // An attention jump.
      tab.app.focusPane(far.id, reveal: true);
      await tester.pump();
      await tester.pump();
      expect(_painted(far), isTrue);
      expect(_rect(tester, far).overlaps(_area(tester)), isTrue);
      expect(focusIsIn(terminal), isTrue);

      // Back to the first, then ⌘] forward to it again.
      await chord(tester, LogicalKeyboardKey.bracketLeft);
      expect(tab.app.focusedPaneId, tab.panes[1].id);
      expect(_painted(far), isFalse);
      await chord(tester, LogicalKeyboardKey.bracketRight);
      expect(tab.app.focusedPaneId, far.id);
      expect(_painted(far), isTrue);
      expect(_rect(tester, far).overlaps(_area(tester)), isTrue);
      expect(focusIsIn(terminal), isTrue);
    } finally {
      await _close(tester, tab.app);
    }
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('a tab switched away and back keeps every terminal mounted', (
    tester,
  ) async {
    final tab = _Tab(64);
    try {
      await _mount(tester, tab.app);
      // Past the resize coalescing window, so every size it took is sent.
      await tester.pump(const Duration(milliseconds: 100));
      final first = tab.app.activeSwarmId;
      final layers = {for (final pane in tab.panes) pane.id: _layer(pane)};
      expect(layers.values, everyElement(isNotNull));
      final resizes = {
        for (final pane in tab.panes) pane.id: tab.resizes(pane),
      };

      tab.app.newSwarm(name: 'Other');
      await tester.pump();
      expect({
        for (final pane in tab.panes)
          if (!identical(_layer(pane), layers[pane.id])) pane.id,
      }, isEmpty);

      tab.app.selectSwarm(first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect({
        for (final pane in tab.panes)
          if (!identical(_layer(pane), layers[pane.id])) pane.id,
      }, isEmpty);
      for (final pane in tab.panes) {
        expect(pane.session!.closedHere, isFalse);
        expect(tab.sent[pane.id], isNot(contains('terminal_close')));
        expect(tab.resizes(pane), resizes[pane.id], reason: 'pane ${pane.id}');
      }
    } finally {
      await _close(tester, tab.app);
    }
  });

  testWidgets('a scroll leaves the keyboard in the focused pane', (
    tester,
  ) async {
    final tab = _Tab(64, focus: 1);
    final focused = tab.panes[1];
    final terminal = find.descendant(
      of: _frame(focused),
      matching: find.byType(TerminalView),
    );
    try {
      await _mount(tester, tab.app);
      tab.app.focusPane(focused.id, reveal: true);
      await tester.pump();
      await tester.pump();
      expect(focusIsIn(terminal), isTrue);

      final mouse = await _mouseOver(tester, tab);
      await _wheel(tester, mouse, 40 * _row(tester, tab));
      await tester.pump();

      expect(_painted(tab.panes[3]), isFalse, reason: 'scrolled away');
      expect(_rect(tester, focused).overlaps(_area(tester)), isFalse);
      expect(focusIsIn(terminal), isTrue);
    } finally {
      await _close(tester, tab.app);
    }
  });
}
