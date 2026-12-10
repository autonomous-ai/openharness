import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/measurement/terminal_measure.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';

// #5138: each key typed into a session is timed from the key to its echo on
// screen, through the session's own input and output paths.

const _streamId = '00112233-4455-6677-8899-aabbccddeeff';

/// The wall clock runs this far ahead of the measure's monotonic one.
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

TerminalBinaryFrame _binary(
  TerminalBinaryKind kind,
  int seq, [
  String text = '',
]) {
  final keyframe = kind == TerminalBinaryKind.keyframe;
  return TerminalBinaryFrame(
    kind: kind,
    streamId: _streamId,
    seq: seq,
    bytes: Uint8List.fromList(utf8.encode(text)),
    compressed: false,
    cols: keyframe ? 100 : null,
    rows: keyframe ? 30 : null,
  );
}

Map<String, int> _fields(String line) => {
  for (final pair in line.split(' ').skip(1))
    pair.split('=').first: int.parse(pair.split('=').last),
};

void main() {
  // The session's clock stands still, so the 4 ms input window is the test's.
  final clock = DateTime(2026, 12, 10);
  late List<String> lines;
  late int now;
  late List<({String type, Map<String, dynamic> payload})> sent;
  late List<TerminalBinaryFrame> inputs;
  Completer<void>? hold;
  late TerminalMeasure measure;
  late TerminalSession session;

  TerminalSession build({bool disposeAfter = true}) {
    final built = TerminalSession(
      machineId: 'machine-1',
      agentId: 'agent-1',
      agentName: 'backend-api',
      engineId: 'claude',
      now: () => clock,
      send: (type, payload) async {
        sent.add((type: type, payload: Map<String, dynamic>.from(payload)));
        return true;
      },
      sendBinary: (frame) async {
        inputs.add(frame);
        final gate = hold;
        if (gate != null) await gate.future;
        return true;
      },
      measure: measure,
    );
    if (disposeAfter) addTearDown(built.dispose);
    return built;
  }

  setUp(() {
    lines = [];
    now = 0;
    sent = [];
    inputs = [];
    hold = null;
    measure = TerminalMeasure(
      sink: lines.add,
      monotonicMicros: () => now,
      wallMicros: () => now + _wall,
      afterNextFrame: (built) => built(1),
      attach: (_) {},
    );
    session = build();
  });

  /// Opens [pane] on a stream and shows its first screen.
  void ready(FakeAsync async, TerminalSession pane) {
    pane.open(initialCols: 100, initialRows: 30);
    async.flushMicrotasks();
    final requestId = sent
        .lastWhere((frame) => frame.type == 'terminal_open')
        .payload['requestId'];
    pane.handleFrame('terminal_ready', {
      'requestId': requestId,
      'protocolVersion': 3,
      'streamId': _streamId,
      'agentId': 'agent-1',
    });
    async.flushMicrotasks();
    pane.handleBinary(_binary(TerminalBinaryKind.keyframe, 0, 'prompt> '));
    async.flushMicrotasks();
    expect(pane.acceptsInput, isTrue);
  }

  test('a typed key, its sent frame and its output give one typing '
      'sample', () {
    fakeAsync((async) {
      ready(async, session);
      now = 1000;
      session.terminal.textInput('a');
      now = 1300;
      async.flushMicrotasks();
      expect(inputs.map((frame) => utf8.decode(frame.bytes)), ['a']);

      now = 5300;
      session.handleBinary(_binary(TerminalBinaryKind.output, 1, 'a'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 7300 + _wall)]);
      now = 8000;
      session.measure.flush();

      expect(lines, [
        'typing keys=1 unmatched=0 '
            'send_p50_us=300 send_p95_us=300 send_max_us=300 '
            'echo_p50_us=4000 echo_p95_us=4000 echo_max_us=4000 '
            'write_p50_us=0 write_p95_us=0 write_max_us=0 '
            'raster_p50_us=2000 raster_p95_us=2000 raster_max_us=2000 '
            'total_p50_us=6300 total_p95_us=6300 total_max_us=6300',
      ]);
    });
  });

  test('a keyframe drops keys in flight as unmatched', () {
    fakeAsync((async) {
      ready(async, session);
      now = 1000;
      session.terminal.textInput('a');
      async.flushMicrotasks();
      // A keyframe redraws the whole screen: it is no key's echo.
      now = 2000;
      session.handleBinary(_binary(TerminalBinaryKind.keyframe, 9, 'a'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 2500 + _wall)]);
      now = 3000;
      session.measure.flush();

      expect(lines, ['typing keys=0 unmatched=1']);
    });
  });

  test('a sync frame answers nothing', () {
    fakeAsync((async) {
      ready(async, session);
      now = 1000;
      session.terminal.textInput('a');
      now = 1100;
      async.flushMicrotasks();
      now = 2000;
      session.handleBinary(_binary(TerminalBinaryKind.sync, 1));
      async.flushMicrotasks();
      now = 6000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 2, 'a'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 6500 + _wall)]);
      now = 7000;
      session.measure.flush();

      final line = _fields(lines.single);
      expect(line['keys'], 1);
      // Answered by the output at 6 ms, not the sync at 2 ms.
      expect(line['echo_max_us'], 4900);
    });
  });

  test('a paste and a mouse report are not keys', () {
    fakeAsync((async) {
      ready(async, session);
      const notKeys = ['\x1b[200~x\x1b[201~', '\x1b[<0;1;1M', '\x1b[M !!'];
      now = 1000;
      for (final data in notKeys) {
        session.terminal.onOutput!(data);
      }
      async.elapse(const Duration(milliseconds: 5));
      // Forwarded as ever.
      expect(
        inputs.map((frame) => utf8.decode(frame.bytes)).join(),
        notKeys.join(),
      );

      now = 2000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 1, 'x'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 2500 + _wall)]);
      now = 3000;
      session.measure.flush();

      expect(lines, isEmpty);
    });
  });

  test("the terminal's reply to a program's query is not a key", () {
    fakeAsync((async) {
      ready(async, session);
      now = 1000;
      // The terminal answers this query (DA3) itself, while it draws.
      session.handleBinary(_binary(TerminalBinaryKind.output, 1, '\x1b[=c'));
      async.flushMicrotasks();
      async.elapse(const Duration(milliseconds: 5));
      expect(inputs, isNotEmpty);

      now = 2000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 2, 'x'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 2500 + _wall)]);
      now = 3000;
      session.measure.flush();

      expect(lines, isEmpty);
    });
  });

  test('a key typed while the frame before it is still being sent rides the '
      'next frame', () {
    fakeAsync((async) {
      ready(async, session);
      final gate = hold = Completer<void>();
      now = 1000;
      session.terminal.textInput('a');
      async.flushMicrotasks();
      // Inside the input window: it waits for the trailing flush, then for
      // the send before it.
      now = 2000;
      session.terminal.textInput('b');
      async.elapse(const Duration(milliseconds: 5));
      expect(inputs, hasLength(1));

      now = 3000;
      gate.complete();
      async.flushMicrotasks();
      expect(inputs.map((frame) => utf8.decode(frame.bytes)), ['a', 'b']);

      now = 4000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 1, 'ab'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 4500 + _wall)]);
      now = 5000;
      session.measure.flush();

      final line = _fields(lines.single);
      expect(line['keys'], 2);
      // a went out at once; b at 3 ms, when its own frame was sent.
      expect(line['send_p50_us'], 0);
      expect(line['send_max_us'], 1000);
      expect(line['echo_p50_us'], 1000);
      expect(line['echo_max_us'], 3000);
    });
  });

  test('disposing the session with keys in flight counts them unmatched and '
      'does not throw', () {
    fakeAsync((async) {
      final pane = build(disposeAfter: false);
      ready(async, pane);
      now = 1000;
      pane.terminal.textInput('a');
      async.flushMicrotasks();

      expect(pane.dispose, returnsNormally);
      now = 2000;
      measure.flush();

      expect(lines, ['typing keys=0 unmatched=1']);
    });
  });

  test('a lost connection, a failed stream and a closed session drop keys in '
      'flight as unmatched', () {
    fakeAsync((async) {
      final ends = <void Function(TerminalSession pane)>[
        (pane) => pane.transportLost(),
        (pane) => pane.handleFrame('terminal_output', {'streamId': _streamId}),
        (pane) => pane.close(),
      ];
      for (final end in ends) {
        final pane = build();
        ready(async, pane);
        now += 1000;
        pane.terminal.textInput('a');
        async.flushMicrotasks();
        end(pane);
        async.flushMicrotasks();
        expect(pane.acceptsInput, isFalse);
      }
      now += 1000;
      measure.flush();

      expect(lines, ['typing keys=0 unmatched=3']);
    });
  });
}
