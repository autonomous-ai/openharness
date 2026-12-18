// A tab's numbers at 20 and 128 panes (#5612): harnesses with scrollback and
// output flowing to every pane, drawn in Main left or in List, then a sweep
// down the area.
//
// Run explicitly, one process per tab so each first draw starts cold:
//   flutter test test/benchmarks/wide_tab_benchmark.dart --reporter expanded --dart-define=WIDE_TAB_PANES=20 --dart-define=WIDE_TAB_LAYOUT=mainAndGrid
//   flutter test test/benchmarks/wide_tab_benchmark.dart --reporter expanded --dart-define=WIDE_TAB_PANES=128 --dart-define=WIDE_TAB_LAYOUT=mainAndGrid
//   flutter test test/benchmarks/wide_tab_benchmark.dart --reporter expanded --dart-define=WIDE_TAB_PANES=128 --dart-define=WIDE_TAB_LAYOUT=list
// These are headless Debug timings: build, layout and paint on the test's
// CPU, with no raster and no display. The real-display figures come from
// integration_test/wide_tab_native_test.dart, which runs this same tab.
//
// The tab is built directly, its harnesses adopted past the window's cap and
// its shape set on the swarm, so this file also runs on a build from before
// #5612: there it is the "before", every tile painted.
import 'dart:async';
import 'dart:convert';
import 'dart:io' show ProcessInfo;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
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

import '../swarm_state_test.dart' show createApp;

/// How many harnesses the tab holds: 20 or 128.
const wideTabPanes = int.fromEnvironment('WIDE_TAB_PANES', defaultValue: 128);

/// The tab's shape: `mainAndGrid` (Main left) or `list`.
const wideTabLayout = String.fromEnvironment(
  'WIDE_TAB_LAYOUT',
  defaultValue: 'mainAndGrid',
);

const wideTabScrollback = 2000;
const wideTabBurstInterval = Duration(milliseconds: 50);

/// The most frames a sweep down the area and back takes.
const _sweepMaxSteps = 200;

/// One frame's terminal work: how many terminals are mounted, and how many of
/// them were laid out and painted in it.
typedef TerminalWork = ({int mounted, int laidOut, int painted});

typedef FrameSample = ({int frameUs, int parseUs, int frameNumber});

/// The tab, its traffic and what it measured.
class WideTabBench {
  WideTabBench({this.count = wideTabPanes, this.layout = wideTabLayout})
    : assert(
        layout == 'mainAndGrid' || layout == 'list',
        'WIDE_TAB_LAYOUT: mainAndGrid or list',
      );

  final int count;
  final String layout;
  final AppNotifier app = createApp();
  final sessions = <TerminalSession>[];
  final panes = <TerminalPane>[];
  final _sequences = <int>[];
  var _bursts = 0;
  int bytesPerBurst = 0;

  late FrameSample firstDraw;
  TerminalWork? firstDrawWork;
  final output = <FrameSample>[];
  final outputWork = <TerminalWork>[];
  final sweep = <FrameSample>[];
  final sweepWork = <TerminalWork>[];
  double sweepExtent = 0;
  double sweepStep = 0;
  final rssBytes = <String, int>{};

  bool get inList => layout == 'list';

  /// [count] harnesses, each with [wideTabScrollback] lines already on
  /// screen, the first one focused, in [layout]'s shape.
  Future<void> prepare() async {
    app.machineStates['m']!
      ..nodeOnline = true
      ..agents = [
        for (var i = 0; i < count; i++)
          Agent(
            id: 'a$i',
            name: 'Harness $i',
            engine: 'codex',
            terminalAvailable: true,
          ),
      ];
    for (var i = 0; i < count; i++) {
      final session =
          TerminalSession(
              machineId: 'm',
              agentId: 'a$i',
              agentName: 'Harness $i',
              engineId: 'codex',
              send: (_, _) async => true,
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
              wideTabScrollback,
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
      panes.add(app.adoptSessionForTest(session));
    }
    app.setPreset(count, inList ? PanePreset.list : PanePreset.mainAndGrid);
    app.focusPane(panes.first.id);
    rssBytes['prepared'] = ProcessInfo.currentRss;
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
    rssBytes['mounted'] = ProcessInfo.currentRss;
  }

  /// [samples] timed frames, each after a burst to every pane.
  Future<void> measureOutput(WidgetTester tester, {int samples = 200}) async {
    for (var i = 0; i < 20; i++) {
      await burst();
      await tester.pump(wideTabBurstInterval);
    }
    for (var i = 0; i < samples; i++) {
      final parse = Stopwatch()..start();
      await burst();
      parse.stop();
      // The interval passes untimed: on the real display a pump given a
      // duration waits it out in real time before its frame.
      await tester.binding.delayed(wideTabBurstInterval);
      output.add(
        await _timed(() => tester.pump(), parseUs: parse.elapsedMicroseconds),
      );
    }
    rssBytes['afterOutput'] = ProcessInfo.currentRss;
  }

  /// [frames] more frames under output in which the terminals' layouts and
  /// paints are counted (Debug only); untimed, because counting slows every
  /// render object.
  Future<void> countOutput(WidgetTester tester, {int frames = 20}) async {
    if (!kDebugMode) return;
    for (var i = 0; i < frames; i++) {
      await burst();
      outputWork.add(await _counted(() => tester.pump(wideTabBurstInterval)));
    }
  }

  /// The area scrolled to its end and back, a frame for each step: Main
  /// left's right column, or List's rows. Each frame timed, then the way down
  /// again with the terminals' work counted (Debug only).
  Future<void> measureSweep(WidgetTester tester) async {
    final position = _areaScroll(tester);
    sweepExtent = position.maxScrollExtent;
    if (sweepExtent == 0) return;
    sweepStep = sweepExtent / (_sweepMaxSteps / 2).floorToDouble();
    final down = [
      for (var at = sweepStep; at < sweepExtent; at += sweepStep) at,
      sweepExtent,
    ];
    for (final at in [...down, ...down.reversed.skip(1), 0.0]) {
      position.jumpTo(at);
      sweep.add(await _timed(() => tester.pump()));
    }
    if (kDebugMode) {
      for (final at in down) {
        position.jumpTo(at);
        sweepWork.add(await _counted(() => tester.pump()));
      }
      position.jumpTo(0);
      await tester.pump();
    }
    rssBytes['afterSweep'] = ProcessInfo.currentRss;
  }

  /// The scroll the sweep moves: List's column, or the pane area's vertical
  /// scroll.
  ScrollPosition _areaScroll(WidgetTester tester) {
    if (inList) {
      return tester
          .state<ScrollableState>(
            find
                .descendant(
                  of: find.byKey(const ValueKey('pane-list')),
                  matching: find.byType(Scrollable),
                )
                .first,
          )
          .position;
    }
    return tester
        .widgetList<SingleChildScrollView>(
          find.descendant(
            of: find.byType(PaneGrid),
            matching: find.byType(SingleChildScrollView),
          ),
        )
        .firstWhere((view) => view.scrollDirection == Axis.vertical)
        .controller!
        .position;
  }

  Map<String, Object?> summary(String kind, Size viewport) => {
    'kind': kind,
    'layout': layout,
    'drawn': app.presetFor(count)?.id,
    'panes': count,
    'scrollbackLinesPerPane': wideTabScrollback,
    'viewport': '${viewport.width.round()}x${viewport.height.round()}',
    'simulatedBurstIntervalMs': wideTabBurstInterval.inMilliseconds,
    'bytesPerBurst': bytesPerBurst,
    'firstDraw': {
      'frameMs': firstDraw.frameUs / 1000,
      'terminals': _workJson(firstDrawWork),
    },
    'output': {
      'frame': spread([for (final s in output) s.frameUs]),
      'parseBurst': spread([for (final s in output) s.parseUs]),
      'terminalsPerFrame': _workSummary(outputWork),
    },
    'sweep': {
      'extentPx': sweepExtent.round(),
      'stepPx': sweepStep.round(),
      'frame': spread([for (final s in sweep) s.frameUs]),
      'terminalsPerFrame': _workSummary(sweepWork),
    },
    'rssMb': {
      for (final MapEntry(key: at, value: bytes) in rssBytes.entries)
        at: _mb(bytes),
      'max': _mb(ProcessInfo.maxRss),
    },
  };

  Future<void> dispose(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  /// One frame [frame] draws, timed, with its number.
  Future<FrameSample> _timed(
    Future<void> Function() frame, {
    int parseUs = 0,
  }) async {
    final drawn = _drawn();
    final watch = Stopwatch()..start();
    await frame();
    watch.stop();
    return (
      frameUs: watch.elapsedMicroseconds,
      parseUs: parseUs,
      frameNumber: (await drawn).number,
    );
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
  /// boundary, which is never painted offstage. A hidden or muted terminal's
  /// layout only takes its size, so only terminals that draw count as laid
  /// out: rendering on, as the view reads it, under its TickerMode.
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
                TickerMode.getValuesNotifier(view.context).value.enabled &&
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

/// p50, p95 and the slowest of [microseconds], in milliseconds; null with no
/// samples.
Map<String, num>? spread(List<int> microseconds) {
  if (microseconds.isEmpty) return null;
  final sorted = [...microseconds]..sort();
  return {
    'samples': sorted.length,
    'p50Ms': sorted[sorted.length ~/ 2] / 1000,
    'p95Ms': sorted[(sorted.length * 0.95).ceil() - 1] / 1000,
    'maxMs': sorted.last / 1000,
  };
}

double _mb(int bytes) => (bytes / (1024 * 1024) * 10).round() / 10;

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
    '$wideTabLayout: $wideTabPanes panes with scrollback under output, and a sweep',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1440, 900);
      addTearDown(tester.view.reset);
      final bench = WideTabBench();
      await bench.prepare();
      await bench.mount(tester);
      expect(
        find.byKey(const ValueKey('pane-list')),
        bench.inList ? findsOneWidget : findsNothing,
      );
      await bench.measureOutput(tester);
      await bench.countOutput(tester);
      await bench.measureSweep(tester);
      expect(tester.takeException(), isNull);
      debugPrint(
        'WIDE_TAB_BENCH ${jsonEncode(bench.summary('headless_debug', tester.view.physicalSize))}',
      );
      await bench.dispose(tester);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    // As a window draws with no screen reader: semantics would add 3 to 7 ms
    // to the frames that cull.
    semanticsEnabled: false,
    timeout: const Timeout(Duration(minutes: 20)),
  );
}
