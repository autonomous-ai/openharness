import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/measurement/terminal_measure.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'terminal_find_test.dart' show output;

// #5138: a person types into a pane and scrolls it, and the measure writes
// what the native benchmark reads.

/// The wall clock runs this far ahead of the monotonic one.
const _wall = 1000000000;

ui.FrameTiming _frame(int finishedWall, {int number = -1}) => ui.FrameTiming(
  vsyncStart: 0,
  buildStart: 0,
  buildFinish: 2000,
  rasterStart: 2000,
  rasterFinish: 5000,
  rasterFinishWallTime: finishedWall,
  frameNumber: number,
);

/// A measure on the test's clock [now], writing to [lines].
TerminalMeasure _measure(List<String> lines, int Function() now) =>
    TerminalMeasure(
      sink: lines.add,
      monotonicMicros: now,
      wallMicros: () => now() + _wall,
      afterNextFrame: (built) => built(1),
      attach: (_) {},
    );

/// A pane over a session showing [screen]. Each input frame the session
/// sends lands in [sent] with the time [now] read then.
Future<TerminalSession> _pane(
  WidgetTester tester, {
  required TerminalMeasure measure,
  required String screen,
  required int Function() now,
  required List<(int, TerminalBinaryFrame)> sent,
  Duration? outputRepaintInterval,
}) async {
  final session = TerminalSession(
    machineId: 'local',
    agentId: 'claude',
    agentName: 'claude',
    engineId: 'claude',
    send: (_, _) async => true,
    sendBinary: (frame) async {
      sent.add((now(), frame));
      return true;
    },
    measure: measure,
  );
  session.status = TerminalSessionStatus.controlling;
  session.streamId = 'stream-claude';
  final notifier = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
  );
  addTearDown(() {
    session.dispose();
    notifier.dispose();
  });
  await output(session, 0, screen, keyframe: true);
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: SizedBox(
          width: 900,
          height: 320,
          child: TerminalPanel(
            notifier: notifier,
            session: session,
            focused: true,
            outputRepaintInterval: outputRepaintInterval,
          ),
        ),
      ),
    ),
  );
  await tester.pump();
  return session;
}

/// Flicks the trackpad down over [at], a move each 16 ms as a person does,
/// advancing the test's clock with [advance], and lifts the fingers.
Future<void> _flick(
  WidgetTester tester,
  Offset at,
  void Function(int micros) advance,
) async {
  final pad = await tester.startGesture(at, kind: PointerDeviceKind.trackpad);
  var stamp = Duration.zero;
  for (var i = 0; i < 6; i++) {
    advance(16000);
    stamp += const Duration(milliseconds: 16);
    await pad.moveBy(const Offset(0, 60), timeStamp: stamp);
    await tester.pump(const Duration(milliseconds: 16));
  }
  await pad.up(timeStamp: stamp + const Duration(milliseconds: 1));
}

int _frames(String line) =>
    int.parse(RegExp(r' frames=(\d+)').firstMatch(line)!.group(1)!);

void main() {
  testWidgets('a person types into a pane and scrolls it: one typing line and '
      'one scroll line', (tester) async {
    var now = 0;
    final lines = <String>[];
    final measure = _measure(lines, () => now);
    final sent = <(int, TerminalBinaryFrame)>[];
    final session = await _pane(
      tester,
      measure: measure,
      screen: [for (var i = 0; i < 200; i++) 'line $i\r\n'].join(),
      now: () => now,
      sent: sent,
    );
    final pane = find.byType(TerminalView);
    final center = tester.getCenter(pane);
    final scroll = tester.widget<TerminalView>(pane).scrollController!;
    final bottom = scroll.position.maxScrollExtent;
    expect(bottom, greaterThan(0));
    expect(scroll.offset, bottom);

    // Types a key, which the agent echoes.
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 400));
    now = 1000;
    tester.testTextInput.enterText('a');
    await tester.pump(const Duration(milliseconds: 20));
    expect(sent.where((input) => input.$2.kind == TerminalBinaryKind.input), [
      isA<(int, TerminalBinaryFrame)>(),
    ]);
    now = 2000;
    await output(session, 1, 'a');
    await tester.pump();
    measure.frameTimings([_frame(_wall + 3000, number: 1)]);

    // Flicks the trackpad down through the history, and the pane follows.
    now = 10000;
    final pad = await tester.startGesture(
      center,
      kind: PointerDeviceKind.trackpad,
    );
    for (var i = 0; i < 10; i++) {
      await pad.moveBy(const Offset(0, 30));
      await tester.pump(const Duration(milliseconds: 16));
    }
    await pad.up();
    await tester.pump(const Duration(seconds: 1));
    expect(scroll.offset, lessThan(bottom));
    measure.frameTimings([_frame(_wall + 20000)]);

    // A second later, one turn of a mouse wheel.
    now = 1000000;
    final moved = scroll.offset;
    await tester.sendEventToBinding(
      PointerScrollEvent(
        position: center,
        scrollDelta: const Offset(0, -120),
        kind: PointerDeviceKind.mouse,
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(scroll.offset, lessThan(moved));
    measure.frameTimings([_frame(_wall + 1010000)]);

    now = 2000000;
    measure.flush();
    expect(lines, hasLength(2));
    expect(lines.first, startsWith('typing keys=1 unmatched=0 '));
    expect(lines.last, startsWith('scroll gestures=2 frames=2 '));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a trackpad fling through the history counts its frames until '
      'the pane stops', (tester) async {
    var now = 0;
    final lines = <String>[];
    final measure = _measure(lines, () => now);
    await _pane(
      tester,
      measure: measure,
      screen: [for (var i = 0; i < 1000; i++) 'line $i\r\n'].join(),
      now: () => now,
      sent: [],
    );
    final pane = find.byType(TerminalView);
    final scroll = tester.widget<TerminalView>(pane).scrollController!;

    now = 10000;
    await _flick(tester, tester.getCenter(pane), (micros) => now += micros);
    final lifted = now;
    // The pane goes on moving after the fingers lift; each frame is timed.
    final frames = <int>[];
    var movedAt = lifted;
    for (var i = 0; i < 120; i++) {
      final before = scroll.offset;
      now += 16000;
      await tester.pump(const Duration(milliseconds: 16));
      if (scroll.offset != before) movedAt = now;
      frames.add(now);
      measure.frameTimings([_frame(_wall + now)]);
    }
    expect(movedAt, greaterThan(lifted + 250000));
    now += 1000000;
    measure.flush();

    // Every frame drawn while the pane moved is the gesture's.
    expect(lines, hasLength(1));
    final counted = _frames(lines.single);
    expect(
      counted,
      greaterThanOrEqualTo(frames.where((at) => at <= movedAt).length),
    );
    expect(counted, lessThan(frames.length));

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a trackpad fling over Claude Code counts its frames until its '
      'wheel reports stop', (tester) async {
    var now = 0;
    final lines = <String>[];
    final measure = _measure(lines, () => now);
    final sent = <(int, TerminalBinaryFrame)>[];
    // The alternate screen with SGR any-event mouse, as Claude Code draws.
    final session = await _pane(
      tester,
      measure: measure,
      screen: '\x1b[?1049h\x1b[?1003h\x1b[?1006hprompt> ',
      now: () => now,
      sent: sent,
    );
    expect(session.terminal.isUsingAltBuffer, isTrue);
    final pane = find.byType(TerminalView);

    now = 10000;
    await _flick(tester, tester.getCenter(pane), (micros) => now += micros);
    final lifted = now;
    // xterm's own scroll view runs the fling, as wheel reports only.
    final frames = <int>[];
    for (var i = 0; i < 150; i++) {
      now += 16000;
      await tester.pump(const Duration(milliseconds: 16));
      frames.add(now);
      measure.frameTimings([_frame(_wall + now)]);
    }
    expect(utf8.decode(sent.last.$2.bytes), startsWith('\x1b[<64;'));
    final reportedAt = sent.last.$1;
    expect(reportedAt, greaterThan(lifted + 250000));
    now += 1000000;
    measure.flush();

    expect(lines, hasLength(1));
    final counted = _frames(lines.single);
    expect(
      counted,
      greaterThanOrEqualTo(frames.where((at) => at <= reportedAt).length),
    );
    expect(counted, lessThan(frames.length));

    await tester.pumpWidget(const SizedBox());
  });

  for (final throttled in [false, true]) {
    testWidgets('output in a ${throttled ? 'background' : 'focused'} pane '
        "that follows its tail never holds a wheel notch's gesture open", (
      tester,
    ) async {
      var now = 0;
      final lines = <String>[];
      final measure = _measure(lines, () => now);
      final session = await _pane(
        tester,
        measure: measure,
        screen: [for (var i = 0; i < 200; i++) 'line $i\r\n'].join(),
        now: () => now,
        sent: [],
        outputRepaintInterval: throttled
            ? const Duration(milliseconds: 50)
            : null,
      );
      final pane = find.byType(TerminalView);
      final scroll = tester.widget<TerminalView>(pane).scrollController!;

      // One notch down at the tail opens a gesture and moves nothing.
      now = 1000;
      await tester.sendEventToBinding(
        PointerScrollEvent(
          position: tester.getCenter(pane),
          scrollDelta: const Offset(0, 120),
          kind: PointerDeviceKind.mouse,
        ),
      );
      await tester.pump();
      // The agent prints a line each 100 ms for ten seconds and the pane
      // follows it down, a frame each time. xterm keeps the tail in view by
      // correcting the offset, which tells no scroll listener: the gesture
      // ends 250 ms after the notch, with the two frames drawn by then.
      final quietUntil = now + TerminalMeasure.gestureQuiet.inMicroseconds;
      var owned = 0;
      for (var i = 0; i < 100; i++) {
        now += 100000;
        final before = scroll.offset;
        await output(session, i + 1, 'more $i\r\n');
        await tester.pump(const Duration(milliseconds: 100));
        expect(scroll.offset, greaterThan(before));
        if (now <= quietUntil) owned++;
        measure.frameTimings([_frame(_wall + now)]);
      }
      expect(measure.scrolling, isFalse);
      now += 1000000;
      measure.flush();

      expect(owned, 2);
      expect(lines, hasLength(1));
      expect(lines.single, startsWith('scroll gestures=1 frames=$owned '));

      await tester.pumpWidget(const SizedBox());
    });
  }

  testWidgets('in a full-screen program without mouse mode, a wheel notch and '
      'the Device dial are scrolling, not typing', (tester) async {
    var now = 0;
    final lines = <String>[];
    final measure = _measure(lines, () => now);
    final sent = <(int, TerminalBinaryFrame)>[];
    // less, man and htop: each wheel line reaches them as an arrow key.
    final session = await _pane(
      tester,
      measure: measure,
      screen: '\x1b[?1049hless> ',
      now: () => now,
      sent: sent,
    );
    final center = tester.getCenter(find.byType(TerminalView));

    now = 1000;
    await tester.sendEventToBinding(
      PointerScrollEvent(
        position: center,
        scrollDelta: const Offset(0, -120),
        kind: PointerDeviceKind.mouse,
      ),
    );
    await tester.pump(const Duration(milliseconds: 20));
    expect(sent, isNotEmpty);
    measure.frameTimings([_frame(_wall + 9000)]);

    now = 1000000;
    final wheeled = sent.length;
    session.scroll(0, 20, 0);
    session.scroll(2, 0, 0);
    await tester.pump(const Duration(milliseconds: 20));
    expect(sent.length, greaterThan(wheeled));
    expect(
      sent.map((input) => utf8.decode(input.$2.bytes)),
      everyElement(matches(RegExp(r'^(\x1b\[[AB])+$'))),
    );
    await output(session, 1, 'redraw');
    // Past the 16 ms ack window.
    await tester.pump(const Duration(milliseconds: 20));
    measure.frameTimings([_frame(_wall + 1100000, number: 1)]);

    now = 2000000;
    measure.flush();
    expect(lines, hasLength(1));
    expect(lines.single, startsWith('scroll gestures=2 frames=2 '));

    await tester.pumpWidget(const SizedBox());
  });
}
