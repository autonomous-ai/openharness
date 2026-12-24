import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_copy_text.dart';
import 'package:xterm/xterm.dart';

void main() {
  /// A terminal holding [output], and the copy of everything from [from] to
  /// the end of its last written row.
  String copy(
    String output, {
    CellOffset from = const CellOffset(0, 0),
    bool dropMargin = true,
    int width = 40,
  }) {
    final terminal = Terminal()..resize(width, 10);
    terminal.write(output);
    final buffer = terminal.buffer;
    final range = BufferRangeLine(
      from,
      CellOffset(buffer.viewWidth, buffer.absoluteCursorY),
    );
    return terminalCopyText(buffer, range, dropMargin: dropMargin);
  }

  test('a plain terminal copies exactly as shown', () {
    final terminal = Terminal()..resize(40, 10);
    terminal.write('  - one\r\n    - two');
    final buffer = terminal.buffer;
    final range = BufferRangeLine(
      const CellOffset(0, 0),
      CellOffset(buffer.viewWidth, 1),
    );

    expect(
      terminalCopyText(buffer, range, dropMargin: false),
      buffer.getText(range),
    );
    expect(
      terminalCopyText(buffer, range, dropMargin: false),
      '  - one\n    - two',
    );
  });

  test('an agent pane drops the indent all chosen rows share', () {
    expect(copy('  - one\r\n    - two'), '- one\n  - two');
  });

  test('the first row counts from the column where the choice starts', () {
    expect(
      copy('⏺ Plan:\r\n  - one\r\n  - two', from: const CellOffset(2, 0)),
      'Plan:\n- one\n- two',
    );
  });

  test('a drag begun in the middle of a row', () {
    expect(
      copy('  first line words\r\n  second', from: const CellOffset(8, 0)),
      'line words\nsecond',
    );
  });

  test('blank rows do not count and stay blank', () {
    expect(copy('  a\r\n\r\n  b'), 'a\n\nb');
  });

  test('relative indents stay', () {
    expect(copy('    a\r\n  b\r\n      c'), '  a\nb\n    c');
  });

  test('a chosen marker in column 0 leaves nothing to drop', () {
    expect(copy('⏺ Plan:\r\n  - one'), '⏺ Plan:\n  - one');
  });

  test('a row in column 0 after indented rows leaves every row as shown', () {
    expect(copy('  a\r\n\r\nb\r\n    c'), '  a\n\nb\n    c');
  });

  test('cursor-positioned indent counts', () {
    expect(copy('\x1b[2Ca\r\n\x1b[2Cb'), 'a\nb');
  });

  test('a choice that starts on a wrapped row starts mid-row', () {
    // Width 10: `  abcdefgh` | `ijkl`, wrapped | `  next`. A drag begun at
    // the wrapped row's first column is a drag begun mid-row.
    expect(
      copy('  abcdefghijkl\r\n  next', from: const CellOffset(0, 1), width: 10),
      'ijkl\nnext',
    );
  });

  test('a soft-wrapped row is not a row of its own', () {
    // Width 10: `  abcdefghijkl` fills row 0 and wraps `kl` onto row 1 at
    // column 0, which must not count as a row with no indent.
    expect(copy('  abcdefghijkl\r\n  next', width: 10), 'abcdefghijkl\nnext');
  });
}
