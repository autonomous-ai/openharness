import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

/// The xterm fork's word boundary (#6035, point 1): a double-click takes a
/// whole path, link or `file:line`.
void main() {
  /// The word at [cell] of a terminal [width] wide holding [output].
  String? wordAt(String output, CellOffset cell, {int width = 80}) {
    final terminal = Terminal()..resize(width, 5);
    terminal.write(output);
    final buffer = terminal.buffer;
    final range = buffer.getWordBoundary(cell);
    return range == null ? null : buffer.getText(range);
  }

  /// The word around the first [at] in a one-row [output].
  String? wordIn(String output, String at) =>
      wordAt(output, CellOffset(output.indexOf(at), 0));

  test('a path, a link and a file:line are one word', () {
    expect(wordIn('open src/app/main.ts now', 'app'), 'src/app/main.ts');
    expect(
      wordIn('see https://example.com/a-b/c?d=1 ok', 'example'),
      'https://example.com/a-b/c?d=1',
    );
    expect(wordIn('at lib/x.dart:12:5 here', 'dart'), 'lib/x.dart:12:5');
    expect(wordIn(r'C:\Users\me\a.txt', 'me'), r'C:\Users\me\a.txt');
  });

  test('words part at spaces, brackets, quotes and box-drawing lines', () {
    for (final (output, word) in [
      ('x (a.ts) y', 'a.ts'),
      ('x [b] y', 'b'),
      ('x {c} y', 'c'),
      ('x <d> y', 'd'),
      ("x 'e' y", 'e'),
      ('x "f" y', 'f'),
      ('x `g` y', 'g'),
      ('x ‘h’ y', 'h'),
      ('x “i” y', 'i'),
      ('x │j│ y', 'j'),
      ('x ─k┤ y', 'k'),
      ('x\u00a0l\u00a0y', 'l'),
    ]) {
      expect(wordIn(output, word), word, reason: output);
    }
  });

  test('a full stop, comma or colon at the end is left out', () {
    expect(wordIn('see src/a.ts. next', 'src'), 'src/a.ts');
    expect(wordIn('x.ts, y', 'x'), 'x.ts');
    expect(wordIn('see: it', 'see'), 'see');
    expect(wordIn('at a.ts:12: no', 'a.ts'), 'a.ts:12');
    expect(wordIn('x.ts.,: y', 'x'), 'x.ts');
    expect(wordIn('so ... then', '...'), '...');
  });

  test('a word that wraps onto the next row is one word', () {
    // Width 10: `ab /very/l` | `ong/path/x` | `.ts`, the last two marked as
    // wrapped by the emulator.
    const output = 'ab /very/long/path/x.ts';
    for (final cell in const [
      CellOffset(5, 0),
      CellOffset(9, 0),
      CellOffset(0, 1),
      CellOffset(4, 1),
      CellOffset(9, 1),
      CellOffset(1, 2),
    ]) {
      expect(
        wordAt(output, cell, width: 10),
        '/very/long/path/x.ts',
        reason: '$cell',
      );
    }
  });

  test('a full stop at the end of a wrapped word is left out across rows', () {
    // Width 10: `see /a/b/c` | `.` — the stop alone on the next row.
    expect(
      wordAt('see /a/b/c. ok', const CellOffset(5, 0), width: 10),
      '/a/b/c',
    );
  });

  test('a word at the last column of a row that did not wrap stops there', () {
    const output = 'abcdefghij\r\nklm';
    expect(wordAt(output, const CellOffset(9, 0), width: 10), 'abcdefghij');
    expect(wordAt(output, const CellOffset(0, 1), width: 10), 'klm');
  });

  test('a wide character is part of its word', () {
    // Cells: `/Users/` 0-6, 名 7-8, 前 9-10, `/a.ts` 11-15.
    const output = 'x /Users/名前/a.ts y';
    for (final x in [3, 9, 10, 11, 15]) {
      expect(
        wordAt(output, CellOffset(x, 0)),
        '/Users/名前/a.ts',
        reason: 'cell $x',
      );
    }
  });

  test('a separator selects nothing', () {
    expect(wordIn('hello world', ' '), isNull);
    expect(wordAt('hello', const CellOffset(20, 0)), isNull);
  });

  test('separators given to the terminal replace the default set', () {
    final terminal = Terminal(wordSeparators: {'/'.codeUnitAt(0)})
      ..resize(40, 5);
    terminal.write('open src/app');
    final buffer = terminal.buffer;
    expect(
      buffer.getText(buffer.getWordBoundary(const CellOffset(10, 0))!),
      'app',
    );
    expect(
      buffer.getText(buffer.getWordBoundary(const CellOffset(1, 0))!),
      'open src',
    );
  });
}
