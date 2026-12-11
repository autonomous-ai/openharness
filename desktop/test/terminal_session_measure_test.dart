import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/measurement/terminal_measure.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart';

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

  TerminalSession build({bool disposeAfter = true, String engine = 'claude'}) {
    final built = TerminalSession(
      machineId: 'machine-1',
      agentId: 'agent-1',
      agentName: 'backend-api',
      engineId: engine,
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

  test('a urxvt mouse report is not a key', () {
    fakeAsync((async) {
      ready(async, session);
      session.handleBinary(
        _binary(TerminalBinaryKind.output, 1, '\x1b[?1000h\x1b[?1015h'),
      );
      async.flushMicrotasks();
      now = 1000;
      session.terminal.mouseInput(
        TerminalMouseButton.left,
        TerminalMouseButtonState.down,
        const CellOffset(4, 4),
      );
      async.elapse(const Duration(milliseconds: 5));
      expect(utf8.decode(inputs.last.bytes), '\x1b[32;5;5M');

      now = 2000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 2, 'x'));
      async.flushMicrotasks();
      session.measure.frameTimings([_frame(1, rasterWall: 2500 + _wall)]);
      now = 3000;
      session.measure.flush();

      expect(lines, isEmpty);
    });
  });

  test('arrow keys while a pane scrolls are scroll moves; an arrow typed '
      'after it is a key', () {
    fakeAsync((async) {
      ready(async, session);
      // A full-screen program without mouse mode (less, vim) gets each wheel
      // line as an arrow key, in either cursor key mode.
      session.handleBinary(
        _binary(TerminalBinaryKind.output, 1, '\x1b[?1049h'),
      );
      async.flushMicrotasks();
      now = 1000;
      measure.scrollInput();
      now = 200000;
      session.terminal.keyInput(TerminalKey.arrowDown);
      session.handleBinary(
        _binary(TerminalBinaryKind.output, 2, '\x1b[?1h\x1b='),
      );
      async.flushMicrotasks();
      now = 400000;
      session.terminal.keyInput(TerminalKey.arrowDown);
      now = 600000;
      session.terminal.keyInput(TerminalKey.arrowUp);
      async.elapse(const Duration(milliseconds: 5));
      expect(
        inputs.map((frame) => utf8.decode(frame.bytes)).join(),
        '\x1b[B\x1bOB\x1bOA',
      );
      // Each one keeps the gesture open: a frame 200 ms after the last
      // counts, one 300 ms after ends it.
      measure.frameTimings([
        _frame(0, rasterWall: 800000 + _wall),
        _frame(0, rasterWall: 900000 + _wall),
      ]);

      // Once the pane is still, an arrow is a person's key.
      now = 2000000;
      session.terminal.keyInput(TerminalKey.arrowUp);
      async.elapse(const Duration(milliseconds: 5));
      now = 2005000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 3, 'x'));
      async.flushMicrotasks();
      measure.frameTimings([_frame(1, rasterWall: 2006000 + _wall)]);
      now = 3000000;
      measure.flush();

      expect(lines, hasLength(2));
      expect(lines.first, startsWith('typing keys=1 unmatched=0 '));
      expect(lines.last, startsWith('scroll gestures=1 frames=1 '));
    });
  });

  test("while a pane scrolls, a person's arrow in the main screen and an M "
      'in mouse mode are keys', () {
    fakeAsync((async) {
      ready(async, session);
      // The main screen scrolls its own history: the wheel sends no arrows.
      session.handleBinary(
        _binary(TerminalBinaryKind.output, 1, '\x1b[?1000h\x1b[?1015h'),
      );
      async.flushMicrotasks();
      now = 1000;
      measure.scrollInput();
      now = 100000;
      session.terminal.keyInput(TerminalKey.arrowUp);
      async.elapse(const Duration(milliseconds: 5));
      now = 105000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 2, 'x'));
      async.flushMicrotasks();
      measure.frameTimings([_frame(1, rasterWall: 106000 + _wall)]);
      now = 200000;
      session.terminal.textInput('M');
      async.elapse(const Duration(milliseconds: 5));
      now = 205000;
      session.handleBinary(_binary(TerminalBinaryKind.output, 3, 'M'));
      async.flushMicrotasks();
      measure.frameTimings([_frame(1, rasterWall: 206000 + _wall)]);
      expect(inputs.map((frame) => utf8.decode(frame.bytes)).join(), '\x1b[AM');
      now = 3000000;
      measure.flush();

      expect(lines.first, startsWith('typing keys=2 unmatched=0 '));
    });
  });

  test('a wheel report and a tmux scroll keep an open gesture open', () {
    fakeAsync((async) {
      // Grok's pane scrolls through tmux copy mode.
      final grok = build(engine: 'grok');
      ready(async, grok);
      grok.handleBinary(
        _binary(TerminalBinaryKind.output, 1, '\x1b[?1000h\x1b[?1006h'),
      );
      async.flushMicrotasks();
      now = 1000;
      measure.scrollInput();
      // A fling goes on after the fingers lift, as wheel reports and
      // scroll commands only.
      now = 200000;
      grok.terminal.mouseInput(
        TerminalMouseButton.wheelDown,
        TerminalMouseButtonState.down,
        const CellOffset(0, 0),
      );
      now = 400000;
      grok.sendScrollCommand(false, 1);
      async.elapse(const Duration(milliseconds: 100));
      expect(utf8.decode(inputs.last.bytes), '\x1b[<65;1;1M');
      expect(sent.map((frame) => frame.type), contains('terminal_scroll'));
      measure.frameTimings([
        _frame(0, rasterWall: 600000 + _wall),
        _frame(0, rasterWall: 700000 + _wall),
      ]);
      now = 1000000;
      measure.flush();

      expect(lines, hasLength(1));
      expect(lines.single, startsWith('scroll gestures=1 frames=1 '));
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
