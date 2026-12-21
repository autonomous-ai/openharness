import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

/// The screen rows of [terminal], trailing blanks dropped.
List<String> screen(Terminal terminal) {
  final lines = terminal.buffer.lines;
  final top = lines.length - terminal.viewHeight;
  return [
    for (var y = 0; y < terminal.viewHeight; y++)
      lines[top + y].getText().trimRight(),
  ];
}

Terminal terminalOf(int width, int height) =>
    Terminal(maxLines: 100)..resize(width, height);

/// A full 20x8 screen, rows `a` to `h`, with the cursor at row 4, column 6.
const fullRows = [
  'aaaaaaaaaaaaaaaaaaa',
  'bbbbbbbbbbbbbbbbbbb',
  'ccccccccccccccccccc',
  'ddddddddddddddddddd',
  'eeeeeeeeeeeeeeeeeee',
  'fffffffffffffffffff',
  'ggggggggggggggggggg',
  'hhhhhhhhhhhhhhhhhhh',
];
final fullScreen = '\x1b[H${fullRows.join('\r\n')}\x1b[4;6H';

/// Each input after [fullScreen], with the cursor (column, row) and the screen
/// tmux 3.7 shows for it. A null cursor is not compared (tmux keeps the column
/// on insert and delete lines, VT terminals move it to the first one); null
/// rows mean the screen is unchanged.
const tmuxCases = <(String, String, (int, int)?, List<String>?)>[
  ('ESC[3H: the cursor goes where tmux puts it', '\x1b[3H', (0, 2), null),
  ('ESC[;5H: the cursor goes where tmux puts it', '\x1b[;5H', (4, 0), null),
  (
    'ESC[3;5;7H: the cursor goes where tmux puts it',
    '\x1b[3;5;7H',
    (4, 2),
    null,
  ),
  ('ESC[3f: the cursor goes where tmux puts it', '\x1b[3f', (0, 2), null),
  ('ESC[;5f: the cursor goes where tmux puts it', '\x1b[;5f', (4, 0), null),
  (
    'ESC[3;5;7f: the cursor goes where tmux puts it',
    '\x1b[3;5;7f',
    (4, 2),
    null,
  ),
  ('ESC[;3d: the cursor goes to the row tmux picks', '\x1b[;3d', (5, 0), null),
  (
    'ESC[;3G: the cursor goes to the column tmux picks',
    '\x1b[;3G',
    (0, 3),
    null,
  ),
  ('ESC[`: the cursor goes to the column tmux picks', '\x1b[`', (0, 3), null),
  ('ESC[3`: the cursor goes to the column tmux picks', '\x1b[3`', (2, 3), null),
  ('ESC[0`: the cursor goes to the column tmux picks', '\x1b[0`', (0, 3), null),
  (
    'ESC[;3`: the cursor goes to the column tmux picks',
    '\x1b[;3`',
    (0, 3),
    null,
  ),
  (
    'ESC[99`: the cursor goes to the column tmux picks',
    '\x1b[99`',
    (19, 3),
    null,
  ),
  ('ESC[;2A: the cursor moves as far as in tmux', '\x1b[;2A', (5, 2), null),
  ('ESC[;2B: the cursor moves as far as in tmux', '\x1b[;2B', (5, 4), null),
  ('ESC[;2C: the cursor moves as far as in tmux', '\x1b[;2C', (6, 3), null),
  ('ESC[;2D: the cursor moves as far as in tmux', '\x1b[;2D', (4, 3), null),
  ('ESC[;2E: the cursor moves as far as in tmux', '\x1b[;2E', (0, 4), null),
  ('ESC[;2F: the cursor moves as far as in tmux', '\x1b[;2F', (0, 2), null),
  (
    'ESC[0L: as many lines are inserted as in tmux',
    '\x1b[0L',
    null,
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      '',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
    ],
  ),
  (
    'ESC[;2L: as many lines are inserted as in tmux',
    '\x1b[;2L',
    null,
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      '',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
    ],
  ),
  (
    'ESC[0M: as many lines are deleted as in tmux',
    '\x1b[0M',
    null,
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[;2M: as many lines are deleted as in tmux',
    '\x1b[;2M',
    null,
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[0P: as many characters are deleted as in tmux',
    '\x1b[0P',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'dddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;2P: as many characters are deleted as in tmux',
    '\x1b[;2P',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'dddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[0@: as many blanks are inserted as in tmux',
    '\x1b[0@',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd dddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;2@: as many blanks are inserted as in tmux',
    '\x1b[;2@',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd dddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[0X: as many characters are erased as in tmux',
    '\x1b[0X',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd ddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;2X: as many characters are erased as in tmux',
    '\x1b[;2X',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd ddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[0S: the screen scrolls up as far as in tmux',
    '\x1b[0S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[;2S: the screen scrolls up as far as in tmux',
    '\x1b[;2S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[0T: the screen scrolls down as far as in tmux',
    '\x1b[0T',
    (5, 3),
    [
      '',
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
    ],
  ),
  (
    'ESC[;2T: the screen scrolls down as far as in tmux',
    '\x1b[;2T',
    (5, 3),
    [
      '',
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
    ],
  ),
  (
    'ESC[;1J: the same part of the screen is erased as in tmux',
    '\x1b[;1J',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd',
      '',
      '',
      '',
      '',
    ],
  ),
  (
    'ESC[1;2J: the same part of the screen is erased as in tmux',
    '\x1b[1;2J',
    (5, 3),
    [
      '',
      '',
      '',
      '      ddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;1K: the same part of the line is erased as in tmux',
    '\x1b[;1K',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[1;2K: the same part of the line is erased as in tmux',
    '\x1b[1;2K',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      '      ddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ZESC[;3b: the character repeats as often as in tmux',
    'Z\x1b[;3b',
    (7, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'dddddZZdddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[r: the scroll region and cursor are set as in tmux',
    '\x1b[r\x1b[1S',
    (0, 0),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[3r: the scroll region and cursor are set as in tmux',
    '\x1b[3r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[3;6r: the scroll region and cursor are set as in tmux',
    '\x1b[3;6r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;6r: the scroll region and cursor are set as in tmux',
    '\x1b[;6r\x1b[1S',
    (0, 0),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[3;r: the scroll region and cursor are set as in tmux',
    '\x1b[3;r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[0r: the scroll region and cursor are set as in tmux',
    '\x1b[0r\x1b[1S',
    (0, 0),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[6;3r: the scroll region and cursor are set as in tmux',
    '\x1b[6;3r\x1b[1S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[1;8r: the scroll region and cursor are set as in tmux',
    '\x1b[1;8r\x1b[1S',
    (0, 0),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[3;6;7r: the scroll region and cursor are set as in tmux',
    '\x1b[3;6;7r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[;3g: the same tab stop is cleared as in tmux',
    '\x1b[4;9H\x1b[;3g\x1b[4;1H\t',
    (16, 3),
    null,
  ),
  (
    'ESC[3;0g: the same tab stop is cleared as in tmux',
    '\x1b[4;9H\x1b[3;0g\x1b[4;1H\t',
    (19, 3),
    null,
  ),
  (
    'ESC[8r: a region only the last row tall is ignored, as in tmux',
    '\x1b[8r\x1b[1S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[?1049r: a private marker leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[?1049r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[?2004r: a private marker leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[?2004r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[2;7\$r: an intermediate byte leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[2;7\$r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[2;7 r: an intermediate byte leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[2;7 r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[1;8\$r: an intermediate byte leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[1;8\$r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[1;8 r: an intermediate byte leaves the scroll region and cursor alone, as in tmux',
    '\x1b[3;6r\x1b[4;6H\x1b[1;8 r\x1b[1S',
    (5, 3),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[9;12r: a region below the screen is ignored, as in tmux',
    '\x1b[9;12r\x1b[1S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[8;12r: a region only the last row tall is ignored, as in tmux',
    '\x1b[8;12r\x1b[1S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[9r: a region below the screen is ignored, as in tmux',
    '\x1b[9r\x1b[1S',
    (5, 3),
    [
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
      '',
    ],
  ),
  (
    'ESC[2;5r in origin mode: the cursor goes to the top-left of the screen, as in tmux',
    '\x1b[3;6r\x1b[?6h\x1b[2;5rXY',
    (2, 0),
    [
      'XYaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ccccccccccccccccccc',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[3;CR6r: a control character inside still sets the region, as in tmux',
    '\x1b[3;\r6r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[3;LF6r: a control character inside still sets the region, as in tmux',
    '\x1b[3;\n6r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
  (
    'ESC[3;6BSr: a control character inside still sets the region, as in tmux',
    '\x1b[3;6\x08r\x1b[1S',
    (0, 0),
    [
      'aaaaaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbbbbb',
      'ddddddddddddddddddd',
      'eeeeeeeeeeeeeeeeeee',
      'fffffffffffffffffff',
      '',
      'ggggggggggggggggggg',
      'hhhhhhhhhhhhhhhhhhh',
    ],
  ),
];

void main() {
  test('a row-only cursor position puts the text on that row', () {
    final terminal = terminalOf(10, 4)..write('\x1b[Hxx\x1b[2Hab');

    expect(screen(terminal), ['xx', 'ab', '', '']);
  });

  test('a row-only position written with f puts the text on that row', () {
    final terminal = terminalOf(10, 4)..write('\x1b[fxx\x1b[3fab');

    expect(screen(terminal), ['xx', '', 'ab', '']);
  });

  test('a row and column position still puts the text at both', () {
    final terminal = terminalOf(10, 4)..write('\x1b[2;4Hab\x1b[3;2fcd');

    expect(screen(terminal), ['', '   ab', ' cd', '']);
    expect((terminal.buffer.cursorX, terminal.buffer.cursorY), (3, 2));
  });

  test('a frame drawn with row-only positions keeps every row in place', () {
    final terminal = terminalOf(10, 4)
      ..write('\x1b[H==========\x1b[2H> prompt\x1b[4Hstatus');

    expect(screen(terminal), ['==========', '> prompt', '', 'status']);
  });

  group('a leading ; in a colour or style resets it first, as in tmux', () {
    // Each starts underlined; tmux draws the X without the underline.
    for (final (input, attributes, foreground) in [
      ('\x1b[;1m', CellAttr.bold, 0),
      ('\x1b[;31m', 0, CellColor.named | 1),
      ('\x1b[;38;5;100m', 0, CellColor.palette | 100),
    ]) {
      test(input.replaceAll('\x1b', 'ESC'), () {
        final terminal = terminalOf(20, 8)..write('\x1b[4mU${input}X');
        final line = terminal.buffer.lines[0];

        expect(line.getAttributes(1), attributes);
        expect(line.getForeground(1), foreground);
      });
    }
  });

  group('each sequence leaves the screen and cursor as tmux does', () {
    for (final (name, input, cursor, rows) in tmuxCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write(fullScreen + input);

        expect(screen(terminal), rows ?? fullRows);
        if (cursor != null) {
          expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
        }
      });
    }
  });
}
