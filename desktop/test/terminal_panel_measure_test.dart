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

void main() {
  testWidgets('a person types into a pane and scrolls it: one typing line and '
      'one scroll line', (tester) async {
    var now = 0;
    final lines = <String>[];
    final measure = TerminalMeasure(
      sink: lines.add,
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      afterNextFrame: (built) => built(1),
      attach: (_) {},
    );
    final sent = <TerminalBinaryFrame>[];
    final session = TerminalSession(
      machineId: 'local',
      agentId: 'claude',
      agentName: 'claude',
      engineId: 'claude',
      send: (_, _) async => true,
      sendBinary: (frame) async {
        sent.add(frame);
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
    await output(
      session,
      0,
      [for (var i = 0; i < 200; i++) 'line $i\r\n'].join(),
      keyframe: true,
    );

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
            ),
          ),
        ),
      ),
    );
    await tester.pump();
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
    expect(sent.where((frame) => frame.kind == TerminalBinaryKind.input), [
      isA<TerminalBinaryFrame>(),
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
}
