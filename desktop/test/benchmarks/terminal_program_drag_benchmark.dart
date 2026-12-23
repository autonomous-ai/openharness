import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart';

import 'swarm_benchmark.dart' show distribution;

/// Terminal input while a drag goes to the program in the pane (#6037).
/// Headless debug timings on the event loop, for comparing one commit with
/// another on one machine; they are not native input latency. Before #6037 a
/// drag sent the program nothing, so its side of each case is the one with no
/// drag.
void main() {
  const left = TerminalMouseButton.left;
  const down = TerminalMouseButtonState.down, up = TerminalMouseButtonState.up;

  /// A live pane whose program asked for drags, each frame [sendMs] on its way.
  (TerminalSession, List<(TerminalBinaryFrame, int)>) pane(int sendMs) {
    final frames = <(TerminalBinaryFrame, int)>[];
    final clock = Stopwatch()..start();
    final session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a0',
            agentName: 'a0',
            engineId: 'terminal',
            send: (_, _) async => true,
            sendBinary: (frame) async {
              frames.add((frame, clock.elapsedMicroseconds));
              if (sendMs > 0) {
                await Future<void>.delayed(Duration(milliseconds: sendMs));
              }
              return true;
            },
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-a0';
    addTearDown(session.dispose);
    session.terminal.write('\x1b[?1002h\x1b[?1006h');
    return (session, frames);
  }

  String text(Iterable<(TerminalBinaryFrame, int)> frames) => utf8.decode([
    for (final (frame, _) in frames)
      if (frame.kind == TerminalBinaryKind.input) ...frame.bytes,
  ]);

  /// How long each of 200 keys takes from typed to handed to the connection,
  /// with a motion report every millisecond around it or none.
  Future<Map<String, num>> keys({required bool dragging}) async {
    final (session, frames) = pane(0);
    final terminal = session.terminal;
    final clock = Stopwatch()..start();
    final times = <int>[];
    if (dragging) terminal.mouseInput(left, down, const CellOffset(0, 0));
    for (var key = 0; key < 200; key++) {
      for (var step = 0; step < 5; step++) {
        if (dragging) {
          final cell = CellOffset((key * 5 + step) % 300, step);
          terminal.mouseInput(left, down, cell, motion: true);
        }
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
      final before = frames.length;
      final typed = clock.elapsedMicroseconds;
      terminal.textInput('k');
      while (!text(frames.skip(before)).contains('k')) {
        await Future<void>.delayed(Duration.zero);
      }
      times.add(clock.elapsedMicroseconds - typed);
    }
    return distribution(times);
  }

  test('a key typed while a drag is under way', () async {
    _report('keyToFrame', {'drag': 'none', ...await keys(dragging: false)});
    _report('keyToFrame', {'drag': 'yes', ...await keys(dragging: true)});
  });

  test(
    'a sweep of 300 cells in 300 ms, by how slow the connection is',
    () async {
      for (final sendMs in [0, 20, 100]) {
        final (session, frames) = pane(sendMs);
        final terminal = session.terminal;
        terminal.mouseInput(left, down, const CellOffset(0, 0));
        for (var x = 1; x <= 300; x++) {
          terminal.mouseInput(
            left,
            down,
            CellOffset(x % 300, x ~/ 100),
            motion: true,
          );
          await Future<void>.delayed(const Duration(milliseconds: 1));
        }
        terminal.mouseInput(left, up, const CellOffset(0, 3));
        await Future<void>.delayed(Duration(milliseconds: 2 * sendMs + 50));
        final all = text(frames);
        _report('sweep', {
          'sendMs': sendMs,
          'motionsAsked': 300,
          'motionsSent': RegExp(r'\x1b\[<32;').allMatches(all).length,
          'frames': frames.length,
          'bytes': all.length,
          'pressAndReleaseWhole':
              all.startsWith('\x1b[<0;1;1M') && all.endsWith('\x1b[<0;1;4m'),
        });
      }
    },
  );

  test('the cost of one motion report', () {
    final (session, _) = pane(0);
    final terminal = session.terminal;
    final times = <int>[];
    for (var i = 0; i < 10000; i++) {
      final watch = Stopwatch()..start();
      terminal.mouseInput(
        left,
        down,
        CellOffset(i % 300, i % 120),
        motion: true,
      );
      times.add(watch.elapsedMicroseconds);
    }
    _report('motionReport', distribution(times));
  });
}

void _report(String name, Map<String, Object> numbers) => debugPrint(
  'TERMINAL_PROGRAM_DRAG_BENCH ${jsonEncode({'kind': 'headless_debug_event_loop', 'case': name, ...numbers})}',
);
