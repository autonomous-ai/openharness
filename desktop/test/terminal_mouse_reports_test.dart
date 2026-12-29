import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

/// The reports a program in a pane is sent for the mouse (#6037): a press,
/// one motion for a cell the pointer enters with the button down, and the
/// release, each with the keys held.
void main() {
  /// A terminal whose program has written [modes], and what it is sent.
  (Terminal, List<String>) terminal(String modes) {
    final sent = <String>[];
    final terminal = Terminal(onOutput: sent.add)..write(modes);
    return (terminal, sent);
  }

  const drags = '\x1b[?1002h', all = '\x1b[?1003h', sgr = '\x1b[?1006h';
  const at = CellOffset(3, 1);
  const down = TerminalMouseButtonState.down, up = TerminalMouseButtonState.up;
  const left = TerminalMouseButton.left;

  test('a program that asked for drags is sent the press, each motion and '
      'the release', () {
    for (final mode in [drags, all]) {
      final (it, sent) = terminal('$mode$sgr');
      expect(it.mouseMode.reportsDrags, isTrue);
      expect(it.mouseInput(left, down, const CellOffset(2, 1)), isTrue);
      expect(it.mouseInput(left, down, at, motion: true), isTrue);
      expect(it.mouseInput(left, up, at), isTrue);
      expect(sent, ['\x1b[<0;3;2M', '\x1b[<32;4;2M', '\x1b[<0;4;2m']);
    }
  });

  test('the keys held go with each report', () {
    final (it, sent) = terminal('$drags$sgr');
    it.mouseInput(left, down, at, shift: true);
    it.mouseInput(left, down, at, motion: true, shift: true);
    it.mouseInput(left, down, at, alt: true);
    it.mouseInput(left, down, at, ctrl: true);
    it.mouseInput(left, up, at, shift: true, alt: true, ctrl: true);
    it.mouseInput(TerminalMouseButton.right, down, at, motion: true);
    expect(sent, [
      '\x1b[<4;4;2M',
      '\x1b[<36;4;2M',
      '\x1b[<8;4;2M',
      '\x1b[<16;4;2M',
      '\x1b[<28;4;2m',
      '\x1b[<34;4;2M',
    ]);
  });

  test('a program that asked for presses alone, or for nothing, is sent no '
      'motion', () {
    for (final mode in ['\x1b[?1000h', '\x1b[?9h', '']) {
      final (it, sent) = terminal('$mode$sgr');
      expect(it.mouseMode.reportsDrags, isFalse);
      expect(it.mouseInput(left, down, at, motion: true), isFalse);
      expect(sent, isEmpty);
    }
  });

  test('the wheel is reported as before, and never as a motion', () {
    final (it, sent) = terminal('$drags$sgr');
    it.mouseInput(TerminalMouseButton.wheelUp, down, at);
    it.mouseInput(TerminalMouseButton.wheelDown, down, at, shift: true);
    expect(sent, ['\x1b[<64;4;2M', '\x1b[<69;4;2M']);
  });

  test('the older encodings carry a motion and the keys too', () {
    // No 1006: a byte for each of the button, the column and the row.
    final (plain, bytes) = terminal(drags);
    plain.mouseInput(left, down, at, motion: true);
    plain.mouseInput(left, up, at, shift: true);
    expect(bytes.map((report) => report.codeUnits), [
      [0x1b, 0x5b, 0x4d, 32 + 32, 32 + 4, 32 + 2],
      [0x1b, 0x5b, 0x4d, 32 + 3 + 4, 32 + 4, 32 + 2],
    ]);
    final (urxvt, numbers) = terminal('$drags\x1b[?1015h');
    urxvt.mouseInput(left, down, at, motion: true, ctrl: true);
    urxvt.mouseInput(left, up, at);
    expect(numbers, ['\x1b[80;4;2M', '\x1b[35;4;2M']);
  });
}
