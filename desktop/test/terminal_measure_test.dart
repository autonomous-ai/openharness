import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/measurement/terminal_measure.dart';

// #5138: where the typing lag of a 9-pane tab is read. The rig reads the same
// lines, so the golden file is shared with its Python parser.

/// The wall clock runs this far ahead of the monotonic one.
const _wall = 1000000000;

ui.FrameTiming _frame(int number, {required int rasterWall}) => ui.FrameTiming(
  vsyncStart: 0,
  buildStart: 0,
  buildFinish: 0,
  rasterStart: 0,
  rasterFinish: 0,
  rasterFinishWallTime: rasterWall,
  frameNumber: number,
);

/// A frame drawn while a pane scrolls, finished at [finishedWall].
ui.FrameTiming _drawn(
  int finishedWall, {
  int build = 1000,
  int raster = 1000,
  int total = 3000,
}) => ui.FrameTiming(
  vsyncStart: 0,
  buildStart: 0,
  buildFinish: build,
  rasterStart: total - raster,
  rasterFinish: total,
  rasterFinishWallTime: finishedWall,
);

const _goldenLines =
    'tool/native_benchmark/fixtures/terminal_measure_lines.txt';

Map<String, int> _fields(String line) => {
  for (final pair in line.split(' ').skip(1))
    pair.split('=').first: int.parse(pair.split('=').last),
};

class _Rig {
  _Rig({void Function(void Function(int frameNumber) built)? afterNextFrame}) {
    measure = TerminalMeasure(
      sink: lines.add,
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      afterNextFrame: afterNextFrame ?? ((built) => built(nextFrame)),
      attach: (_) => attached++,
    );
  }

  int now = 0;
  int nextFrame = 1;
  int attached = 0;
  final lines = <String>[];
  late final TerminalMeasure measure;

  void at(int micros, void Function() action) {
    now = micros;
    action();
  }

  void raster(int frame, int monotonic) =>
      measure.frameTimings([_frame(frame, rasterWall: monotonic + _wall)]);

  /// One key echoed from [start]: sent 100 µs later, answered at 1.1 ms,
  /// written at 1.2 ms, its frame rastered at 3 ms.
  void echo(TypingProbe probe, int start) {
    at(start, probe.key);
    at(start + 100, () => probe.framed()!.sent());
    at(start + 1100, probe.received);
    nextFrame++;
    at(start + 1200, probe.written);
    at(start + 3000, () => raster(nextFrame, start + 3000));
  }
}

void main() {
  late _Rig rig;

  setUp(() => rig = _Rig());

  test('two echoed keys and one unanswered give the golden typing line', () {
    final probe = rig.measure.typing();
    rig.at(0, probe.key);
    rig.at(1000, () => probe.framed()!.sent());
    rig.at(5000, probe.received);
    rig.nextFrame = 7;
    rig.at(5500, probe.written);
    rig.at(12000, () => rig.raster(7, 12000));

    rig.at(20000, probe.key);
    rig.at(20200, () => probe.framed()!.sent());
    rig.at(30200, probe.received);
    rig.nextFrame = 8;
    rig.at(30400, probe.written);
    rig.at(40000, () => rig.raster(8, 40000));

    rig.at(50000, probe.key);
    rig.at(50100, () => probe.framed()!.sent());
    rig.at(1100000, rig.measure.flush);

    const golden =
        'typing keys=2 unmatched=1 '
        'send_p50_us=200 send_p95_us=1000 send_max_us=1000 '
        'echo_p50_us=4000 echo_p95_us=10000 echo_max_us=10000 '
        'write_p50_us=200 write_p95_us=500 write_max_us=500 '
        'raster_p50_us=6500 raster_p95_us=9600 raster_max_us=9600 '
        'total_p50_us=12000 total_p95_us=20000 total_max_us=20000';
    expect(rig.lines, [golden]);
    final shared = File(_goldenLines).readAsLinesSync();
    expect(shared.first, golden);
  });

  test('an output frame answers every frame sent before it, not one sent '
      'after', () {
    final probe = rig.measure.typing();
    rig.at(0, probe.key);
    rig.at(100, () => probe.framed()!.sent());
    rig.at(200, probe.key);
    rig.at(300, () => probe.framed()!.sent());
    rig.at(400, probe.key);
    final afterOutput = probe.framed()!;
    rig.at(1000, probe.received);
    rig.at(1000, probe.written);
    rig.at(1200, afterOutput.sent);
    rig.at(1600, probe.received);
    rig.nextFrame = 2;
    rig.at(1700, probe.written);
    rig.at(1800, () => rig.raster(1, 1500));
    rig.at(2000, () => rig.raster(2, 2000));
    rig.at(2100, rig.measure.flush);

    final line = _fields(rig.lines.single);
    expect(line['keys'], 3);
    expect(line['unmatched'], 0);
    // Echo 900 and 700 for the two sent before the first output, 400 for the
    // one sent after it.
    expect(line['echo_p50_us'], 700);
    expect(line['echo_max_us'], 900);
    expect(line['send_max_us'], 800);
  });

  test('keys coalesced in one frame share echo, write and raster', () {
    final probe = rig.measure.typing();
    rig.at(0, probe.key);
    rig.at(100, probe.key);
    rig.at(200, () => probe.framed()!.sent());
    rig.at(1200, probe.received);
    rig.at(1500, probe.written);
    rig.at(3500, () => rig.raster(1, 3500));
    rig.at(3600, rig.measure.flush);

    final line = _fields(rig.lines.single);
    expect(line['keys'], 2);
    expect(line['send_p50_us'], 100);
    expect(line['send_max_us'], 200);
    for (final (stage, micros) in [
      ('echo', 1000),
      ('write', 300),
      ('raster', 2000),
    ]) {
      expect(line['${stage}_p50_us'], micros, reason: stage);
      expect(line['${stage}_max_us'], micros, reason: stage);
    }
    expect(line['total_p50_us'], 3400);
    expect(line['total_max_us'], 3500);
  });

  test('a key unanswered after one second is unmatched at the next call', () {
    final probe = rig.measure.typing();
    rig.at(0, probe.key);
    rig.at(10, () => probe.framed()!.sent());
    // The next key, a second on: the first gives up here, so the output that
    // follows answers only the second.
    rig.at(1000000, probe.key);
    rig.at(1000010, () => probe.framed()!.sent());
    rig.at(1000500, probe.received);
    rig.at(1000600, probe.written);
    rig.at(1001000, () => rig.raster(1, 1001000));
    rig.at(1001100, rig.measure.flush);

    final line = _fields(rig.lines.single);
    expect(line['keys'], 1);
    expect(line['unmatched'], 1);
    expect(line['echo_max_us'], 490);
  });

  test('the window closes at thirty seconds, at a thousand keys, and on '
      'flush; an empty window writes nothing', () {
    rig.measure.flush();
    expect(rig.lines, isEmpty);

    final probe = rig.measure.typing();
    rig.echo(probe, 0);
    rig.echo(probe, 29000000);
    expect(rig.lines, isEmpty);
    // Its sample comes 30 s after the window's first: the window closes
    // before it, and it opens the next.
    rig.echo(probe, 30000000);
    expect(rig.lines, hasLength(1));
    expect(_fields(rig.lines.single)['keys'], 2);
    rig.at(30010000, rig.measure.flush);
    expect(rig.lines, hasLength(2));
    expect(_fields(rig.lines.last)['keys'], 1);
    rig.measure.flush();
    expect(rig.lines, hasLength(2));

    final many = _Rig();
    final typed = many.measure.typing();
    for (var i = 0; i < TerminalMeasure.windowMostKeys; i++) {
      many.echo(typed, i * 10000);
    }
    expect(many.lines, hasLength(1));
    expect(_fields(many.lines.single)['keys'], TerminalMeasure.windowMostKeys);
    many.measure.flush();
    expect(many.lines, hasLength(1));
  });

  test('a line carries only the fixed vocabulary', () {
    final probe = rig.measure.typing();
    rig.echo(probe, 0);
    rig.at(5000, rig.measure.flush);
    rig.at(6000, probe.key);
    // A keyframe or a lost connection drops the keys in flight.
    rig.at(7000, probe.reset);
    rig.at(8000, rig.measure.flush);

    expect(rig.lines, hasLength(2));
    expect(rig.lines.last, 'typing keys=0 unmatched=1');
    for (final line in rig.lines) {
      expect(line, matches(RegExp(r'^typing( [a-z0-9_]+=\d+)+$')));
    }
  });

  test('a sink that throws, a frame number of -1 and a raster before the '
      'write never reach the caller', () {
    var now = 0;
    final broken = TerminalMeasure(
      sink: (_) => throw StateError('disk full'),
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      afterNextFrame: (_) => throw StateError('no binding'),
      attach: (_) => throw StateError('no binding'),
    );
    final probe = broken.typing();
    expect(() {
      probe.key();
      now = 100;
      probe.framed()?.sent();
      now = 200;
      probe.received();
      probe.written();
      broken.frameTimings([_frame(1, rasterWall: _wall + 300)]);
      probe.key();
      probe.reset();
      broken.scrollInput();
      broken.scrollMoved();
      broken.frameTimings([_drawn(_wall + 2000)]);
      now = 2000000;
      broken.flush();
    }, returnsNormally);

    final noFrame = rig.measure.typing();
    rig.nextFrame = -1;
    rig.at(0, noFrame.key);
    rig.at(100, () => noFrame.framed()!.sent());
    rig.at(1100, noFrame.received);
    rig.at(1200, noFrame.written);
    rig.at(3000, () => rig.raster(-1, 3000));
    rig.at(3100, rig.measure.flush);
    expect(rig.lines, ['typing keys=0 unmatched=1']);

    final early = _Rig();
    final probeEarly = early.measure.typing();
    early.at(0, probeEarly.key);
    early.at(100, () => probeEarly.framed()!.sent());
    early.at(1100, probeEarly.received);
    early.at(1200, probeEarly.written);
    early.at(3000, () => early.raster(1, 1000));
    early.at(3100, early.measure.flush);
    expect(early.lines, ['typing keys=0 unmatched=1']);
  });

  test('pending keys and frame joins stay within pendingMost', () {
    const most = TerminalMeasure.pendingMost;
    const over = 44;

    // Keys typed while nothing is sent: the newest past the bound give up at
    // once; the rest are still in flight at the flush, and give up there.
    final quiet = rig.measure.typing();
    for (var i = 0; i < most + over; i++) {
      rig.at(i, quiet.key);
    }
    rig.at(most + over, rig.measure.flush);
    expect(rig.lines, ['typing keys=0 unmatched=${most + over}']);

    // Keys written while their frame is not built yet: one request for all.
    final held = <void Function(int frameNumber)>[];
    final unbuilt = _Rig(afterNextFrame: held.add);
    final waiting = unbuilt.measure.typing();
    for (var i = 0; i < most + over; i++) {
      unbuilt.at(i * 10, waiting.key);
      unbuilt.at(i * 10 + 1, () => waiting.framed()!.sent());
      unbuilt.at(i * 10 + 2, waiting.received);
      unbuilt.at(i * 10 + 3, waiting.written);
    }
    expect(held, hasLength(1));
    held.single(1);
    unbuilt.at(5000, () => unbuilt.raster(1, 5000));
    unbuilt.at(5100, unbuilt.measure.flush);
    expect(_fields(unbuilt.lines.single)['keys'], most);
    expect(_fields(unbuilt.lines.single)['unmatched'], over);

    // Keys built into a frame whose timing has not come yet.
    final unrastered = _Rig();
    final built = unrastered.measure.typing();
    for (var i = 0; i < most + over; i++) {
      unrastered.at(i * 10, built.key);
      unrastered.at(i * 10 + 1, () => built.framed()!.sent());
      unrastered.at(i * 10 + 2, built.received);
      unrastered.at(i * 10 + 3, built.written);
    }
    unrastered.at(5000, () => unrastered.raster(1, 5000));
    unrastered.at(5100, unrastered.measure.flush);
    expect(_fields(unrastered.lines.single)['keys'], most);
    expect(_fields(unrastered.lines.single)['unmatched'], over);
  });

  test('a flush counts a key still waiting for its echo as unmatched', () {
    final probe = rig.measure.typing();
    rig.at(0, probe.key);
    rig.at(100, () => probe.framed()!.sent());
    // Sent 100 ms before the flush, under the one second it may wait: the
    // run's last line still counts it.
    rig.at(100100, rig.measure.flush);
    expect(rig.lines, ['typing keys=0 unmatched=1']);

    // Its echo after the flush counts in no later window.
    rig.at(150000, probe.received);
    rig.at(150100, probe.written);
    rig.at(160000, () => rig.raster(1, 160000));
    rig.at(2000000, rig.measure.flush);
    expect(rig.lines, hasLength(1));
  });

  test('a flush carries a key drawn but waiting for its frame timing to the '
      'next batch', () {
    // Release delivers frame timings in batches, up to a second apart: a key
    // drawn just before the app hides gets its timing after the flush.
    final drawn = rig.measure.typing();
    rig.at(0, drawn.key);
    rig.at(100, () => drawn.framed()!.sent());
    rig.at(1100, drawn.received);
    rig.at(1200, drawn.written);
    // A key still waiting for its echo is unmatched at the flush, as ever.
    final waiting = rig.measure.typing();
    rig.at(1500, waiting.key);
    rig.at(1600, () => waiting.framed()!.sent());
    rig.at(2000, rig.measure.flush);
    expect(rig.lines, ['typing keys=0 unmatched=1']);

    rig.at(500000, () => rig.raster(1, 3000));
    rig.at(600000, rig.measure.flush);
    expect(rig.lines, hasLength(2));
    final line = _fields(rig.lines.last);
    expect(line['keys'], 1);
    expect(line['unmatched'], 0);
    expect(line['total_max_us'], 3000);
  });

  testWidgets('a frame number that cannot be read reaches no error handler; '
      'its key is unmatched', (tester) async {
    final lines = <String>[];
    var now = 0;
    var reads = 0;
    final measure = TerminalMeasure(
      sink: lines.add,
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      frameNumber: () => ++reads == 1 ? throw StateError('no frame') : 5,
      attach: (_) {},
    );
    final probe = measure.typing();

    void echo(int start) {
      now = start;
      probe.key();
      now = start + 100;
      probe.framed()!.sent();
      now = start + 1000;
      probe.received();
      probe.written();
      // In the app the terminal's write asks for the frame.
      tester.binding.scheduleFrame();
    }

    echo(0);
    await tester.pump();
    expect(tester.takeException(), isNull);

    // The next write asks for a frame again, and its number joins it.
    echo(10000);
    await tester.pump();
    now = 13000;
    measure.frameTimings([_frame(5, rasterWall: _wall + 13000)]);
    measure.flush();
    expect(reads, 2);
    expect(lines, hasLength(1));
    expect(_fields(lines.single)['keys'], 1);
    expect(_fields(lines.single)['unmatched'], 1);
  });

  test('attach runs once, on the first key', () {
    final probe = rig.measure.typing();
    rig.measure.frameTimings(<ui.FrameTiming>[]);
    rig.measure.flush();
    expect(rig.attached, 0);

    rig.at(0, probe.key);
    rig.at(10, rig.measure.typing().key);
    rig.at(20, probe.key);
    expect(rig.attached, 1);
  });

  test('one gesture over three frames gives the golden scroll line', () {
    const start = 2000000000;
    rig.at(start - _wall, rig.measure.scrollInput);
    rig.measure.frameTimings([
      _drawn(start - 5000),
      _drawn(start + 10000, build: 4000, raster: 3000, total: 9000),
      _drawn(start + 20000, build: 9000, raster: 2000, total: 12000),
    ]);
    rig.measure.frameTimings([
      _drawn(start + 30000, build: 3000, raster: 18000, total: 22000),
      // Past its last activity and the quiet time: it closes the gesture and
      // is not one of its frames.
      _drawn(start + 300000, build: 30000, raster: 30000, total: 60000),
    ]);
    rig.at(start - _wall + 400000, rig.measure.flush);

    const golden =
        'scroll gestures=1 frames=3 over_8ms=2 over_16ms=1 '
        'frame_p50_us=12000 frame_p95_us=22000 frame_p99_us=22000 '
        'frame_max_us=22000 build_p95_us=9000 raster_p95_us=18000';
    expect(rig.lines, [golden]);
    expect(File(_goldenLines).readAsLinesSync()[1], golden);
  });

  test('scroll moves within 250 ms keep the gesture open; a move with no '
      'gesture opens none', () {
    // Output that keeps a pane at its tail moves its scroll offset too: with
    // no gesture open, that is not scrolling.
    rig.at(0, rig.measure.scrollMoved);
    rig.measure.frameTimings([_drawn(_wall + 1000)]);
    rig.at(2000, rig.measure.flush);
    expect(rig.lines, isEmpty);
    expect(rig.attached, 0);

    rig.at(1000000, rig.measure.scrollInput);
    expect(rig.attached, 1);
    // A fling: the pane goes on moving after the fingers leave.
    rig.at(1200000, rig.measure.scrollMoved);
    rig.at(1400000, rig.measure.scrollMoved);
    rig.measure.frameTimings([
      _drawn(_wall + 1600000),
      // Past the last move and the quiet time: the gesture is over.
      _drawn(_wall + 1700000),
    ]);
    rig.at(1800000, rig.measure.scrollMoved);
    rig.measure.frameTimings([_drawn(_wall + 1850000)]);
    // Input after a quiet time is a gesture of its own.
    rig.at(3000000, rig.measure.scrollInput);
    rig.at(3200000, rig.measure.scrollInput);
    rig.at(3500000, rig.measure.scrollInput);
    rig.at(4000000, rig.measure.flush);

    expect(rig.lines, hasLength(1));
    expect(rig.lines.single, matches(RegExp(r'^scroll( [a-z0-9_]+=\d+)+$')));
    final line = _fields(rig.lines.single);
    expect(line['gestures'], 3);
    expect(line['frames'], 1);
    expect(rig.attached, 1);
  });

  test('scrolling holds from a scroll input to 250 ms after its last input '
      'or move', () {
    // A move with no gesture open is output keeping a pane at its tail.
    rig.at(0, rig.measure.scrollMoved);
    expect(rig.measure.scrolling, isFalse);

    rig.at(1000000, rig.measure.scrollInput);
    expect(rig.measure.scrolling, isTrue);
    rig.at(1200000, rig.measure.scrollMoved);
    rig.now = 1449999;
    expect(rig.measure.scrolling, isTrue);
    rig.now = 1450000;
    expect(rig.measure.scrolling, isFalse);
    // Its frames still come: scrolling ends on the clock, not on a timing.
    rig.measure.frameTimings([_drawn(_wall + 1300000)]);
    expect(rig.measure.scrolling, isFalse);
  });

  test('the scroll window closes at a hundred gestures', () {
    for (var i = 0; i < TerminalMeasure.windowMostGestures; i++) {
      final start = i * 290000;
      rig.at(start, rig.measure.scrollInput);
      rig.measure.frameTimings([_drawn(_wall + start + 260000)]);
    }
    expect(rig.lines, [
      'scroll gestures=${TerminalMeasure.windowMostGestures} frames=0 '
          'over_8ms=0 over_16ms=0',
    ]);
    rig.measure.flush();
    expect(rig.lines, hasLength(1));
  });

  test('a scroll window closes at windowMostFrames frames', () {
    const most = TerminalMeasure.windowMostFrames;
    // At least 30 seconds of frames at 120 Hz.
    expect(most, greaterThanOrEqualTo(30 * 120));
    rig.at(0, rig.measure.scrollInput);
    rig.measure.frameTimings([
      for (var i = 0; i < most + 10; i++) _drawn(_wall + 1000),
    ]);
    expect(rig.lines, hasLength(1));
    expect(_fields(rig.lines.single)['frames'], most);
    expect(_fields(rig.lines.single)['gestures'], 0);

    rig.at(400000, rig.measure.flush);
    expect(rig.lines, hasLength(2));
    expect(_fields(rig.lines.last)['frames'], 10);
    expect(_fields(rig.lines.last)['gestures'], 1);
    for (final line in rig.lines) {
      expect(line, matches(RegExp(r'^scroll( [a-z0-9_]+=\d+)+$')));
    }
  });

  testWidgets('hiding the app flushes both windows', (tester) async {
    final lines = <String>[];
    var now = 0;
    final measure = TerminalMeasure(
      sink: lines.add,
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      afterNextFrame: (built) => built(1),
    );
    final binding = tester.binding;
    addTearDown(() => binding.removeTimingsCallback(measure.frameTimings));
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);

    final probe = measure.typing();
    probe.key();
    now = 100;
    probe.framed()!.sent();
    now = 1000;
    measure.scrollInput();
    expect(lines, isEmpty);

    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    final whileInactive = List.of(lines);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    final hidden = List.of(lines);
    // A hidden app draws no frames: show it again for the tests after this.
    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);

    expect(whileInactive, isEmpty);
    expect(hidden, [
      'typing keys=0 unmatched=1',
      'scroll gestures=1 frames=0 over_8ms=0 over_16ms=0',
    ]);
  });
}
