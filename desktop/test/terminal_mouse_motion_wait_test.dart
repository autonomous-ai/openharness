import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart';

/// On a slow connection the motion reports of a drag stay bounded (#6037): at
/// most one waits to be sent, and a newer one takes its place. A press, a
/// release and a key are never dropped and never overtaken.
void main() {
  const left = TerminalMouseButton.left;
  const down = TerminalMouseButtonState.down, up = TerminalMouseButtonState.up;

  /// A live pane whose program asked for drags. Each frame it sends is kept
  /// in [frames], and is under way until [arrive] is called for it.
  (TerminalSession, List<TerminalBinaryFrame>, void Function() arrive) pane({
    required bool slow,
  }) {
    final frames = <TerminalBinaryFrame>[];
    final under = <Completer<bool>>[];
    final session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a0',
            agentName: 'a0',
            engineId: 'terminal',
            send: (_, _) async => true,
            sendBinary: (frame) {
              frames.add(frame);
              if (!slow) return Future.value(true);
              under.add(Completer<bool>());
              return under.last.future;
            },
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-a0';
    addTearDown(session.dispose);
    session.terminal.write('\x1b[?1002h\x1b[?1006h');
    return (
      session,
      frames,
      () {
        for (final each in under.where((each) => !each.isCompleted)) {
          each.complete(true);
        }
      },
    );
  }

  String input(List<TerminalBinaryFrame> frames) => utf8.decode([
    for (final frame in frames)
      if (frame.kind == TerminalBinaryKind.input) ...frame.bytes,
  ]);
  Future<void> soon() => Future<void>.delayed(const Duration(milliseconds: 20));
  String motion(int x) => '\x1b[<32;${x + 1};1M';

  test('while a send is under way one motion waits, the newest; the press '
      'and the release are whole and in order', () async {
    final (session, frames, arrive) = pane(slow: true);
    final terminal = session.terminal;
    terminal.mouseInput(left, down, const CellOffset(0, 0));
    await soon();
    for (var x = 1; x <= 50; x++) {
      terminal.mouseInput(left, down, CellOffset(x, 0), motion: true);
    }
    await soon();
    // Nothing more left the pane while the first frame was under way.
    expect(input(frames), '\x1b[<0;1;1M');
    terminal.mouseInput(left, up, const CellOffset(50, 0));
    arrive();
    await soon();
    arrive();
    await soon();
    expect(input(frames), '\x1b[<0;1;1M${motion(50)}\x1b[<0;51;1m');
  });

  test('a motion that waits goes out by itself once the send before it has '
      'arrived', () async {
    final (session, frames, arrive) = pane(slow: true);
    final terminal = session.terminal;
    terminal.mouseInput(left, down, const CellOffset(0, 0));
    await soon();
    terminal.mouseInput(left, down, const CellOffset(1, 0), motion: true);
    terminal.mouseInput(left, down, const CellOffset(2, 0), motion: true);
    arrive();
    await soon();
    expect(input(frames), '\x1b[<0;1;1M${motion(2)}');
  });

  test(
    'a key typed while a motion waits goes after it, and is not dropped',
    () async {
      final (session, frames, arrive) = pane(slow: true);
      final terminal = session.terminal;
      terminal.mouseInput(left, down, const CellOffset(0, 0));
      await soon();
      terminal.mouseInput(left, down, const CellOffset(1, 0), motion: true);
      terminal.mouseInput(left, down, const CellOffset(2, 0), motion: true);
      terminal.textInput('x');
      terminal.mouseInput(left, down, const CellOffset(3, 0), motion: true);
      terminal.mouseInput(left, down, const CellOffset(4, 0), motion: true);
      arrive();
      await soon();
      arrive();
      await soon();
      arrive();
      await soon();
      expect(input(frames), '\x1b[<0;1;1M${motion(2)}x${motion(4)}');
    },
  );

  test('with nothing under way every motion is sent', () async {
    final (session, frames, _) = pane(slow: false);
    final terminal = session.terminal;
    terminal.mouseInput(left, down, const CellOffset(0, 0));
    for (var x = 1; x <= 5; x++) {
      await soon();
      terminal.mouseInput(left, down, CellOffset(x, 0), motion: true);
    }
    await soon();
    expect(
      input(frames),
      '\x1b[<0;1;1M${[for (var x = 1; x <= 5; x++) motion(x)].join()}',
    );
  });
}
