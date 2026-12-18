// The List layout's numbers (#5144): one tab of 20 harnesses with scrollback
// and output flowing to every pane, drawn as the grid or as List.
//
// Run explicitly, one process per layout so each first draw starts cold:
//   flutter test test/benchmarks/list_layout_benchmark.dart --reporter expanded --dart-define=LIST_BENCH_MODE=grid
//   flutter test test/benchmarks/list_layout_benchmark.dart --reporter expanded --dart-define=LIST_BENCH_MODE=list
// These are headless Debug timings: build, layout and paint on the test's
// CPU, with no raster and no display. The
// real-display figures come from integration_test/list_layout_native_test.dart,
// which runs this same tab.
//
// List is found by its stored id and its rows by their keys, so this file also
// runs on a build without List: the grid there is the "before".
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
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
import 'package:xterm/xterm.dart';

import '../keymap_host_test.dart' show key;
import '../swarm_state_test.dart' show createApp;
import 'swarm_benchmark.dart' show distribution;

/// The layout a run measures: `grid` or `list`.
const listBenchMode = String.fromEnvironment(
  'LIST_BENCH_MODE',
  defaultValue: 'list',
);

const listBenchPanes = 20;
const listBenchScrollback = 2000;
const listBenchBurstInterval = Duration(milliseconds: 50);

/// One frame's terminal work: how many terminals are mounted, and how many of
/// them were laid out and painted in it.
typedef TerminalWork = ({int mounted, int laidOut, int painted});

typedef FrameSample = ({int frameUs, int parseUs, int frameNumber});

typedef SwitchSample = ({
  String trigger,
  bool first,
  int us,
  int frames,
  int frameNumber,
  int resizes,
});

/// The tab, its traffic and what it measured.
class ListLayoutBench {
  ListLayoutBench(this.mode)
    : assert(mode == 'grid' || mode == 'list', 'LIST_BENCH_MODE: grid or list');

  final String mode;
  final AppNotifier app = createApp();
  final sessions = <TerminalSession>[];
  final _sequences = <int>[];
  var _bursts = 0;
  var resizesSent = 0;
  int bytesPerBurst = 0;

  late FrameSample firstDraw;
  TerminalWork? firstDrawWork;
  final output = <FrameSample>[];
  final outputWork = <TerminalWork>[];
  final switches = <SwitchSample>[];

  bool get inList => mode == 'list';

  /// 20 harnesses, each with [listBenchScrollback] lines already on screen,
  /// in [mode]'s layout.
  Future<void> prepare() async {
    app.machineStates['m']!.nodeOnline = true;
    for (var i = 0; i < listBenchPanes; i++) {
      final session =
          TerminalSession(
              machineId: 'm',
              agentId: 'a$i',
              agentName: 'Harness $i',
              engineId: 'codex',
              send: (type, _) async {
                if (type == 'terminal_resize') resizesSent++;
                return true;
              },
              sendBinary: (_) async => true,
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId =
                '00000000-0000-4000-8000-${(i + 1).toString().padLeft(12, '0')}';
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: session.streamId!,
          seq: 0,
          bytes: utf8.encode(
            List.generate(
              listBenchScrollback,
              (line) =>
                  '\x1b[32m●\x1b[0m Harness $i history $line: ${'h' * 72}',
            ).join('\r\n'),
          ),
          compressed: false,
          cols: 120,
          rows: 30,
        ),
      );
      sessions.add(session);
      _sequences.add(1);
      app.adoptSessionForTest(session);
    }
    if (inList) {
      final list = PanePreset.byId('list');
      if (list == null) {
        throw StateError(
          'This build has no List layout; run LIST_BENCH_MODE=grid',
        );
      }
      app.setPreset(listBenchPanes, list);
    }
  }

  /// The last line [burst] wrote to every pane.
  String get lastLine => 'burst $_bursts done';

  /// Four lines of agent output to every pane, through the app's terminal
  /// traffic path, ending on [lastLine].
  Future<void> burst() async {
    _bursts++;
    for (var i = 0; i < sessions.length; i++) {
      final bytes = utf8.encode(
        '\r\n${List.generate(3, (line) => '\x1b[36m●\x1b[0m Harness $i output $_bursts.$line: ${'x' * 64}').join('\r\n')}'
        '\r\n\x1b[1mHarness $i $lastLine\x1b[0m',
      );
      if (i == 0) bytesPerBurst = bytes.length * sessions.length;
      await app.handleTerminalBinaryForTest(
        'm',
        encodeTerminalLocal(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.output,
            streamId: sessions[i].streamId!,
            seq: _sequences[i]++,
            bytes: bytes,
            compressed: false,
          ),
        )!,
      );
    }
  }

  /// Draws the tab for the first time, timed.
  Future<void> mount(WidgetTester tester) async {
    final watch = Stopwatch()..start();
    final frame = _drawn(fresh: true);
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(notifier: app, projectStore: SwarmProjectStore()),
      ),
    );
    watch.stop();
    final drawn = await frame;
    firstDraw = (
      frameUs: watch.elapsedMicroseconds,
      parseUs: 0,
      frameNumber: drawn.number,
    );
    firstDrawWork = drawn.work;
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// [samples] timed frames, each after a burst to every pane.
  Future<void> measureOutput(WidgetTester tester, {int samples = 200}) async {
    for (var i = 0; i < 20; i++) {
      await burst();
      await tester.pump(listBenchBurstInterval);
    }
    for (var i = 0; i < samples; i++) {
      final parse = Stopwatch()..start();
      await burst();
      parse.stop();
      // The interval passes untimed: on the real display a pump given a
      // duration waits it out in real time before its frame.
      await tester.binding.delayed(listBenchBurstInterval);
      final frame = _drawn();
      final watch = Stopwatch()..start();
      await tester.pump();
      watch.stop();
      final drawn = await frame;
      output.add((
        frameUs: watch.elapsedMicroseconds,
        parseUs: parse.elapsedMicroseconds,
        frameNumber: drawn.number,
      ));
    }
  }

  /// [frames] more frames under output in which the terminals' layouts and
  /// paints are counted (Debug only); untimed, because counting slows every
  /// render object.
  Future<void> countOutput(WidgetTester tester, {int frames = 20}) async {
    if (!kDebugMode) return;
    for (var i = 0; i < frames; i++) {
      await burst();
      outputWork.add(await _counted(() => tester.pump(listBenchBurstInterval)));
    }
  }

  /// [steps] switches, each after a burst: in List alternately ⌘↓ (the next
  /// row) and a click on the row after that, so both triggers meet panes shown
  /// for the first time and again. In the grid, ⌘↓ moves the focus, which is
  /// that layout's nearest step.
  Future<void> measureSwitches(WidgetTester tester, {int steps = 60}) async {
    final shown = <int>{if (inList) _shownPane(tester).id};
    for (var step = 0; step < steps; step++) {
      await burst();
      await tester.pump(listBenchBurstInterval);
      final byKey = !inList || step.isEven;
      // The grid paints every terminal already, so it has no pane to wait on.
      TerminalPane? target;
      if (inList) {
        final at = app.panes.indexOf(_shownPane(tester));
        target = app.panes[(at + (byKey ? 1 : 2)) % app.panes.length];
        if (!byKey) await _revealRow(tester, target);
      }
      final resizes = resizesSent;
      final watch = Stopwatch()..start();
      var frame = _drawn();
      if (byKey) {
        // key() pumps the frame after the key.
        await key(tester, LogicalKeyboardKey.arrowDown, cmd: true);
      } else {
        await tester.tap(_row(target!));
        await tester.pump();
      }
      watch.stop();
      var frames = 1;
      // The switch ends on the frame that paints the selected terminal with
      // the burst's last line; the frames after the first count toward it.
      while (target != null && !_painted(tester, target)) {
        if (frames == 5) {
          throw StateError('${target.agentId} was not painted after 5 frames');
        }
        frame = _drawn();
        watch.start();
        await tester.pump();
        watch.stop();
        frames++;
      }
      switches.add((
        trigger: byKey ? 'cmdDown' : 'rowClick',
        first: target != null && shown.add(target.id),
        us: watch.elapsedMicroseconds,
        frames: frames,
        frameNumber: (await frame).number,
        resizes: resizesSent - resizes,
      ));
    }
  }

  Map<String, Object?> summary(String kind, Size viewport) => {
    'kind': kind,
    'mode': mode,
    'panes': listBenchPanes,
    'scrollbackLinesPerPane': listBenchScrollback,
    'viewport': '${viewport.width.round()}x${viewport.height.round()}',
    'simulatedBurstIntervalMs': listBenchBurstInterval.inMilliseconds,
    'bytesPerBurst': bytesPerBurst,
    'firstDraw': {
      'frameMs': firstDraw.frameUs / 1000,
      'terminals': _workJson(firstDrawWork),
    },
    'output': {
      'frame': distribution([for (final s in output) s.frameUs]),
      'parseBurst': distribution([for (final s in output) s.parseUs]),
      'terminalsPerFrame': _workSummary(outputWork),
    },
    'switch': {
      for (final MapEntry(key: name, value: samples) in switchGroups.entries)
        name: {
          ...distribution([for (final s in samples) s.us]),
          'maxFrames': samples.map((s) => s.frames).reduce(_max),
          'terminalResizesSent': samples.fold(
            0,
            (total, s) => total + s.resizes,
          ),
        },
    },
  };

  /// The switches by trigger, and in List by whether the pane was shown
  /// before; the grid's ⌘↓ only moves the focus.
  Map<String, List<SwitchSample>> get switchGroups => {
    for (final trigger in ['rowClick', 'cmdDown'])
      for (final first in [true, false])
        if (switches
                .where((s) => s.trigger == trigger && s.first == first)
                .toList()
            case final samples when samples.isNotEmpty)
          '$trigger${inList ? (first ? 'First' : 'Later') : 'FocusInGrid'}':
              samples,
  };

  Future<void> dispose(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  /// The pane List shows: the one terminal frame onstage.
  TerminalPane _shownPane(WidgetTester tester) => app.panes.singleWhere(
    (pane) =>
        find.byKey(ValueKey('pane-frame:${pane.id}')).evaluate().isNotEmpty,
  );

  Finder _row(TerminalPane pane) =>
      find.byKey(ValueKey('pane-list-row:${pane.id}'));

  /// Scrolls the column, untimed, so [pane]'s row can be clicked.
  Future<void> _revealRow(WidgetTester tester, TerminalPane pane) async {
    final column = find.descendant(
      of: find.byKey(const ValueKey('pane-list')),
      matching: find.byType(Scrollable),
    );
    final position = tester.state<ScrollableState>(column.first).position;
    // Rows are one height; the first one built gives it.
    final row = tester
        .getSize(
          find
              .byWidgetPredicate(
                (w) =>
                    w.key is ValueKey<String> &&
                    (w.key as ValueKey<String>).value.startsWith(
                      'pane-list-row:',
                    ),
              )
              .first,
        )
        .height;
    final at = app.panes.indexOf(pane) * row - position.viewportDimension / 2;
    position.jumpTo(at.clamp(0, position.maxScrollExtent));
    await tester.pump();
  }

  /// Whether [pane]'s terminal is onstage, laid out, painted and scrolled to
  /// the bottom, with the burst's last line on its cursor row.
  bool _painted(WidgetTester tester, TerminalPane pane) {
    if (find.byKey(ValueKey('pane-frame:${pane.id}')).evaluate().isEmpty) {
      return false;
    }
    final view = find.byWidgetPredicate(
      (w) => w is TerminalView && w.terminal == pane.session!.terminal,
    );
    final state = tester.state<TerminalViewState>(view);
    if (kDebugMode &&
        (state.renderTerminal.debugNeedsLayout ||
            state.renderTerminal.debugNeedsPaint)) {
      return false;
    }
    final scroll = tester.widget<TerminalView>(view).scrollController!.position;
    final buffer = pane.session!.terminal.buffer;
    return scroll.pixels == scroll.maxScrollExtent &&
        buffer.currentLine.toString().contains(lastLine);
  }

  /// The next frame drawn: its number, which the native fixture matches to
  /// its raster timing, and with [fresh] the work of a frame whose terminals
  /// are all new. Read in a post-frame callback added before the frame's own,
  /// so a terminal the panel resizes after the frame still counts as painted.
  /// A read that throws fails the frame's future, so the bench stops on the
  /// error rather than waiting for a frame that never answers.
  Future<({int number, TerminalWork? work})> _drawn({bool fresh = false}) {
    final drawn = Completer<({int number, TerminalWork? work})>();
    SchedulerBinding.instance.addPostFrameCallback((_) {
      try {
        drawn.complete((
          number: PlatformDispatcher.instance.frameData.frameNumber,
          work: fresh ? _fresh() : null,
        ));
      } catch (error, stack) {
        drawn.completeError(error, stack);
      }
    });
    return drawn.future;
  }

  /// The mounted terminals, read from the element tree rather than through
  /// the tester: on a live binding the frame, and so [_drawn]'s callback, runs
  /// while the tester's pump is still open, and its guarded reads throw then.
  List<TerminalViewState> _views() => [
    for (final element
        in find.byType(TerminalView, skipOffstage: false).evaluate())
      (element as StatefulElement).state as TerminalViewState,
  ];

  /// A new terminal starts dirty, so after its first frame it was laid out if
  /// it is clean, and painted if it needs no paint: a terminal is a repaint
  /// boundary, which is never painted offstage. A hidden terminal's layout
  /// only takes its size, so only terminals that draw count as laid out.
  /// Debug only: the flags are assertions.
  TerminalWork? _fresh() {
    if (!kDebugMode) return null;
    final views = _views();
    return (
      mounted: views.length,
      laidOut: views
          .where(
            (view) =>
                view.widget.renderingEnabled &&
                !view.renderTerminal.debugNeedsLayout,
          )
          .length,
      painted: views
          .where((view) => !view.renderTerminal.debugNeedsPaint)
          .length,
    );
  }

  /// The terminal layouts and paints of the frames [frame] draws, counted by
  /// the framework's own debug hooks: a layout line for every layout,
  /// relayout boundaries included, and a timeline block for every paint.
  Future<TerminalWork> _counted(Future<void> Function() frame) async {
    final print = debugPrint;
    var laidOut = 0;
    debugPrint = (message, {wrapWidth}) {
      if (message != null && message.startsWith('Laying out')) {
        if (message.contains('RenderTerminal')) laidOut++;
        return;
      }
      print(message, wrapWidth: wrapWidth);
    };
    debugPrintLayouts = true;
    debugProfilePaintsEnabled = true;
    FlutterTimeline.debugCollectionEnabled = true;
    try {
      await frame();
      return (
        mounted: _views().length,
        laidOut: laidOut,
        painted: FlutterTimeline.debugCollect()
            .getAggregated('RenderTerminal')
            .count,
      );
    } finally {
      FlutterTimeline.debugCollectionEnabled = false;
      debugProfilePaintsEnabled = false;
      debugPrintLayouts = false;
      debugPrint = print;
    }
  }
}

int _max(int a, int b) => a > b ? a : b;

Map<String, int>? _workJson(TerminalWork? work) => work == null
    ? null
    : {
        'mounted': work.mounted,
        'laidOut': work.laidOut,
        'painted': work.painted,
      };

Map<String, Object>? _workSummary(List<TerminalWork> work) {
  if (work.isEmpty) return null;
  Map<String, int> spread(int Function(TerminalWork) read) {
    final values = work.map(read).toList()..sort();
    return {'median': values[values.length ~/ 2], 'max': values.last};
  }

  return {
    'mounted': work.first.mounted,
    'laidOut': spread((w) => w.laidOut),
    'painted': spread((w) => w.painted),
  };
}

void main() {
  testWidgets(
    '$listBenchMode: 20 panes with scrollback under output, and switches',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      final bench = ListLayoutBench(listBenchMode);
      await bench.prepare();
      await bench.mount(tester);
      expect(
        find.byKey(const ValueKey('pane-list')),
        bench.inList ? findsOneWidget : findsNothing,
      );
      await bench.measureOutput(tester);
      await bench.countOutput(tester);
      await bench.measureSwitches(tester);
      expect(tester.takeException(), isNull);
      debugPrint(
        'LIST_LAYOUT_BENCH ${jsonEncode(bench.summary('headless_debug', tester.view.physicalSize))}',
      );
      await bench.dispose(tester);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );
}
