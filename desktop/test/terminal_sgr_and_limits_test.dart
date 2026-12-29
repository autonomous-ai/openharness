import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

const none = 0;
int named(int index) => CellColor.named | index;
int palette(int index) => CellColor.palette | index;
int rgb(int r, int g, int b) => CellColor.rgb | r << 16 | g << 8 | b;

Terminal terminalOf(int width, int height) =>
    Terminal(maxLines: 100)..resize(width, height);

/// The colours and attributes of the cell at ([x], [y]).
(int, int, int) styleAt(Terminal terminal, int x, [int y = 0]) {
  final line = terminal.buffer.lines[y];
  return (line.getForeground(x), line.getBackground(x), line.getAttributes(x));
}

/// Each SGR sequence, written after a style (or none) and followed by `X`,
/// with the foreground, background and attributes tmux 3.7 draws `X` with.
/// tmux's curly, dotted and other underline styles are drawn as an underline.
final tmuxSgrCases = <(String, String, String, int, int, int)>[
  ('ESC[38;5m: default on default', '', '\x1b[38;5m', none, none, 0),
  (
    'ESC[38;5m after ESC[31;44;4m: default on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;5m',
    none,
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38;2m: default on default', '', '\x1b[38;2m', none, none, 0),
  (
    'ESC[38;2m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;2m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38;2;1m: default on default, bold',
    '',
    '\x1b[38;2;1m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38;2;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;2;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[38;2;1;2m: default on default, bold and faint',
    '',
    '\x1b[38;2;1;2m',
    none,
    none,
    CellAttr.bold | CellAttr.faint,
  ),
  (
    'ESC[38;2;1;2m after ESC[31;44;4m: red on blue, bold and faint and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;2;1;2m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.faint | CellAttr.underline,
  ),
  ('ESC[48;5m: default on default', '', '\x1b[48;5m', none, none, 0),
  (
    'ESC[48;5m after ESC[31;44;4m: red on default, underlined',
    '\x1b[31;44;4m',
    '\x1b[48;5m',
    named(1),
    none,
    CellAttr.underline,
  ),
  (
    'ESC[48;2;1;2m: default on default, bold and faint',
    '',
    '\x1b[48;2;1;2m',
    none,
    none,
    CellAttr.bold | CellAttr.faint,
  ),
  (
    'ESC[48;2;1;2m after ESC[31;44;4m: red on blue, bold and faint and underlined',
    '\x1b[31;44;4m',
    '\x1b[48;2;1;2m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.faint | CellAttr.underline,
  ),
  ('ESC[58;5m: default on default', '', '\x1b[58;5m', none, none, 0),
  (
    'ESC[58;5m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[58;5m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[58;2;1;2m: default on default, bold and faint',
    '',
    '\x1b[58;2;1;2m',
    none,
    none,
    CellAttr.bold | CellAttr.faint,
  ),
  (
    'ESC[58;2;1;2m after ESC[31;44;4m: red on blue, bold and faint and underlined',
    '\x1b[31;44;4m',
    '\x1b[58;2;1;2m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.faint | CellAttr.underline,
  ),
  ('ESC[38m: default on default', '', '\x1b[38m', none, none, 0),
  (
    'ESC[38m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[48m: default on default', '', '\x1b[48m', none, none, 0),
  (
    'ESC[48m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[48m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[58m: default on default', '', '\x1b[58m', none, none, 0),
  (
    'ESC[58m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[58m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38;m: default on default', '', '\x1b[38;m', none, none, 0),
  (
    'ESC[38;m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38;5;m: default on default', '', '\x1b[38;5;m', none, none, 0),
  (
    'ESC[38;5;m after ESC[31;44;4m: default on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;5;m',
    none,
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38;2;1;;3m: default on default, italic',
    '',
    '\x1b[38;2;1;;3m',
    none,
    none,
    CellAttr.italic,
  ),
  (
    'ESC[38;2;1;;3m after ESC[31;44;4m: default on default, italic',
    '\x1b[31;44;4m',
    '\x1b[38;2;1;;3m',
    none,
    none,
    CellAttr.italic,
  ),
  ('ESC[38;5;300m: default on default', '', '\x1b[38;5;300m', none, none, 0),
  (
    'ESC[38;5;300m after ESC[31;44;4m: default on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;5;300m',
    none,
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38;2;300;0;0m: default on default',
    '',
    '\x1b[38;2;300;0;0m',
    none,
    none,
    0,
  ),
  (
    'ESC[38;2;300;0;0m after ESC[31;44;4m: default on default',
    '\x1b[31;44;4m',
    '\x1b[38;2;300;0;0m',
    none,
    none,
    0,
  ),
  (
    'ESC[38;3;1m: default on default, bold',
    '',
    '\x1b[38;3;1m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38;3;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;3;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  ('ESC[;38m: default on default', '', '\x1b[;38m', none, none, 0),
  (
    'ESC[;38m after ESC[31;44;4m: default on default',
    '\x1b[31;44;4m',
    '\x1b[;38m',
    none,
    none,
    0,
  ),
  ('ESC[;38;5m: default on default', '', '\x1b[;38;5m', none, none, 0),
  (
    'ESC[;38;5m after ESC[31;44;4m: default on default',
    '\x1b[31;44;4m',
    '\x1b[;38;5m',
    none,
    none,
    0,
  ),
  ('ESC[;48;5;m: default on default', '', '\x1b[;48;5;m', none, none, 0),
  (
    'ESC[;48;5;m after ESC[31;44;4m: default on default',
    '\x1b[31;44;4m',
    '\x1b[;48;5;m',
    none,
    none,
    0,
  ),
  (
    'ESC[1;38;5m: default on default, bold',
    '',
    '\x1b[1;38;5m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[1;38;5m after ESC[31;44;4m: default on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[1;38;5m',
    none,
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[38;5;196;1m: colour 196 on default, bold',
    '',
    '\x1b[38;5;196;1m',
    palette(196),
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38;5;196;1m after ESC[31;44;4m: colour 196 on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;5;196;1m',
    palette(196),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[58;5;9;1m: default on default, bold',
    '',
    '\x1b[58;5;9;1m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[58;5;9;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[58;5;9;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[58;2;1;2;3;1m: default on default, bold',
    '',
    '\x1b[58;2;1;2;3;1m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[58;2;1;2;3;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[58;2;1;2;3;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[38;2;10;20;30;1m: rgb 10,20,30 on default, bold',
    '',
    '\x1b[38;2;10;20;30;1m',
    rgb(10, 20, 30),
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38;2;10;20;30;1m after ESC[31;44;4m: rgb 10,20,30 on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;2;10;20;30;1m',
    rgb(10, 20, 30),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[48;2;10;20;30m: default on rgb 10,20,30',
    '',
    '\x1b[48;2;10;20;30m',
    none,
    rgb(10, 20, 30),
    0,
  ),
  (
    'ESC[48;2;10;20;30m after ESC[31;44;4m: red on rgb 10,20,30, underlined',
    '\x1b[31;44;4m',
    '\x1b[48;2;10;20;30m',
    named(1),
    rgb(10, 20, 30),
    CellAttr.underline,
  ),
  (
    'ESC[4:3m: default on default, underlined',
    '',
    '\x1b[4:3m',
    none,
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:3m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:3m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[4:0m: default on default', '', '\x1b[4:0m', none, none, 0),
  (
    'ESC[4:0m after ESC[31;44;4m: red on blue',
    '\x1b[31;44;4m',
    '\x1b[4:0m',
    named(1),
    named(4),
    0,
  ),
  (
    'ESC[4:1m: default on default, underlined',
    '',
    '\x1b[4:1m',
    none,
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:1m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:1m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[4:2m: default on default, underlined',
    '',
    '\x1b[4:2m',
    none,
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:2m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:2m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[4:4m: default on default, underlined',
    '',
    '\x1b[4:4m',
    none,
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:4m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:4m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[4:5m: default on default, underlined',
    '',
    '\x1b[4:5m',
    none,
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:5m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:5m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[4:6m: default on default', '', '\x1b[4:6m', none, none, 0),
  (
    'ESC[4:6m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:6m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[4:m: default on default', '', '\x1b[4:m', none, none, 0),
  (
    'ESC[4:m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[4:3:1m: default on default', '', '\x1b[4:3:1m', none, none, 0),
  (
    'ESC[4:3:1m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:3:1m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[4:3;1m: default on default, bold and underlined',
    '',
    '\x1b[4:3;1m',
    none,
    none,
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[4:3;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[4:3;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[38:5:196m: colour 196 on default',
    '',
    '\x1b[38:5:196m',
    palette(196),
    none,
    0,
  ),
  (
    'ESC[38:5:196m after ESC[31;44;4m: colour 196 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:196m',
    palette(196),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[48:5:21m: default on colour 21',
    '',
    '\x1b[48:5:21m',
    none,
    palette(21),
    0,
  ),
  (
    'ESC[48:5:21m after ESC[31;44;4m: red on colour 21, underlined',
    '\x1b[31;44;4m',
    '\x1b[48:5:21m',
    named(1),
    palette(21),
    CellAttr.underline,
  ),
  (
    'ESC[38:2::10:20:30m: rgb 10,20,30 on default',
    '',
    '\x1b[38:2::10:20:30m',
    rgb(10, 20, 30),
    none,
    0,
  ),
  (
    'ESC[38:2::10:20:30m after ESC[31;44;4m: rgb 10,20,30 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:2::10:20:30m',
    rgb(10, 20, 30),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:2:10:20:30m: rgb 10,20,30 on default',
    '',
    '\x1b[38:2:10:20:30m',
    rgb(10, 20, 30),
    none,
    0,
  ),
  (
    'ESC[38:2:10:20:30m after ESC[31;44;4m: rgb 10,20,30 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:2:10:20:30m',
    rgb(10, 20, 30),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:2:1:10:20:30m: rgb 10,20,30 on default',
    '',
    '\x1b[38:2:1:10:20:30m',
    rgb(10, 20, 30),
    none,
    0,
  ),
  (
    'ESC[38:2:1:10:20:30m after ESC[31;44;4m: rgb 10,20,30 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:2:1:10:20:30m',
    rgb(10, 20, 30),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:2:1:10:20:30:40m: rgb 10,20,30 on default',
    '',
    '\x1b[38:2:1:10:20:30:40m',
    rgb(10, 20, 30),
    none,
    0,
  ),
  (
    'ESC[38:2:1:10:20:30:40m after ESC[31;44;4m: rgb 10,20,30 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:2:1:10:20:30:40m',
    rgb(10, 20, 30),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[48:2::1:2:3m: default on rgb 1,2,3',
    '',
    '\x1b[48:2::1:2:3m',
    none,
    rgb(1, 2, 3),
    0,
  ),
  (
    'ESC[48:2::1:2:3m after ESC[31;44;4m: red on rgb 1,2,3, underlined',
    '\x1b[31;44;4m',
    '\x1b[48:2::1:2:3m',
    named(1),
    rgb(1, 2, 3),
    CellAttr.underline,
  ),
  ('ESC[38:5m: default on default', '', '\x1b[38:5m', none, none, 0),
  (
    'ESC[38:5m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38:5:m: default on default', '', '\x1b[38:5:m', none, none, 0),
  (
    'ESC[38:5:m after ESC[31;44;4m: default on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:m',
    none,
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38:5:300m: default on default', '', '\x1b[38:5:300m', none, none, 0),
  (
    'ESC[38:5:300m after ESC[31;44;4m: default on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:300m',
    none,
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:2:10:20m: default on default',
    '',
    '\x1b[38:2:10:20m',
    none,
    none,
    0,
  ),
  (
    'ESC[38:2:10:20m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:2:10:20m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[58:5:9m: default on default', '', '\x1b[58:5:9m', none, none, 0),
  (
    'ESC[58:5:9m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[58:5:9m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[58:2::1:2:3m: default on default',
    '',
    '\x1b[58:2::1:2:3m',
    none,
    none,
    0,
  ),
  (
    'ESC[58:2::1:2:3m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[58:2::1:2:3m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[1:2m: default on default', '', '\x1b[1:2m', none, none, 0),
  (
    'ESC[1:2m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[1:2m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:5:1:2:3:4:5m: colour 1 on default',
    '',
    '\x1b[38:5:1:2:3:4:5m',
    palette(1),
    none,
    0,
  ),
  (
    'ESC[38:5:1:2:3:4:5m after ESC[31;44;4m: colour 1 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:1:2:3:4:5m',
    palette(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:5:1:2:3:4:5:6m: default on default',
    '',
    '\x1b[38:5:1:2:3:4:5:6m',
    none,
    none,
    0,
  ),
  (
    'ESC[38:5:1:2:3:4:5:6m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:1:2:3:4:5:6m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38:5:196;1m: colour 196 on default, bold',
    '',
    '\x1b[38:5:196;1m',
    palette(196),
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38:5:196;1m after ESC[31;44;4m: colour 196 on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38:5:196;1m',
    palette(196),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
  (
    'ESC[4:3;38:5:2m: colour 2 on default, underlined',
    '',
    '\x1b[4:3;38:5:2m',
    palette(2),
    none,
    CellAttr.underline,
  ),
  (
    'ESC[4:3;38:5:2m after ESC[31;44;4m: colour 2 on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[4:3;38:5:2m',
    palette(2),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[31;4:3;44m: red on blue, underlined',
    '',
    '\x1b[31;4:3;44m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[31;4:3;44m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[31;4:3;44m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  ('ESC[38;5:1m: default on default', '', '\x1b[38;5:1m', none, none, 0),
  (
    'ESC[38;5:1m after ESC[31;44;4m: red on blue, underlined',
    '\x1b[31;44;4m',
    '\x1b[38;5:1m',
    named(1),
    named(4),
    CellAttr.underline,
  ),
  (
    'ESC[38;2:1;1m: default on default, bold',
    '',
    '\x1b[38;2:1;1m',
    none,
    none,
    CellAttr.bold,
  ),
  (
    'ESC[38;2:1;1m after ESC[31;44;4m: red on blue, bold and underlined',
    '\x1b[31;44;4m',
    '\x1b[38;2:1;1m',
    named(1),
    named(4),
    CellAttr.bold | CellAttr.underline,
  ),
];

/// Eight rows of letters, each one along from the row above, with the cursor
/// on row 4, column 5.
String get filled {
  const letters = 'abcdefghijklmnopqrst';
  final rows = [for (var i = 0; i < 8; i++) (letters * 2).substring(i, i + 20)];
  return '\x1b[H${rows.join('\r\n')}\x1b[4;5H';
}

/// Each command with a number split by `:`, written after [filled] and
/// followed by text, with the screen and cursor tmux 3.7 gave: a command skips
/// its work only when a number it reads has a `:`.
final tmuxColonCommandCases = <(String, String, List<String>, (int, int))>[
  (
    'ESC[5;8:2;0F',
    '\x1b[5;8:2;0F',
    [
      'Xbcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 0),
  ),
  (
    'ESC[0;0:2K',
    '\x1b[0;0:2K',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[0;8:9;J',
    '\x1b[0;8:9;J',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgX',
      '',
      '',
      '',
      '',
    ],
    (5, 3),
  ),
  (
    'ESC[7;4:7;B',
    '\x1b[7;4:7;B',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijkXmnopqrstabcdefg',
    ],
    (5, 7),
  ),
  (
    'ESC[2;4;2:3`',
    '\x1b[2;4;2:3`',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'dXfghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (2, 3),
  ),
  (
    'ESC[;2;9:7E',
    '\x1b[;2;9:7E',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'Xfghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 4),
  ),
  (
    'ESC[2:3H',
    '\x1b[2:3H',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[3;2:3H',
    '\x1b[3;2:3H',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2:3;3H',
    '\x1b[2:3;3H',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2;3:1H',
    '\x1b[2;3:1H',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2:1A',
    '\x1b[2:1A',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[1;2:1A',
    '\x1b[1;2:1A',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefXhijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 2),
  ),
  (
    'ESC[2:1;5r',
    '\x1b[2:1;5r',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2;5:1r',
    '\x1b[2;5:1r',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2;5;1:1r',
    '\x1b[2;5;1:1r',
    [
      'Xbcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 0),
  ),
  (
    'ESC[0:1K',
    '\x1b[0:1K',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgXijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[1;2:1J',
    '\x1b[1;2:1J',
    [
      '',
      '',
      '',
      '    Xijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
];

/// Modes with a number split by `:`, with whether tmux 3.7 then wrapped text
/// at the edge and showed the cursor: it skips that mode and sets the others.
final tmuxColonModeCases = <(String, String, bool, bool)>[
  ('ESC[?7:1;7l', '\x1b[?7:1;7l', false, true),
  ('ESC[?7;7:1l', '\x1b[?7;7:1l', false, true),
  ('ESC[?7:1l', '\x1b[?7:1l', true, true),
  ('ESC[?25:1;7l', '\x1b[?25:1;7l', false, true),
  ('ESC[?25;7:1l', '\x1b[?25;7:1l', true, false),
];

/// The largest count tmux 3.7 reads.
const maxCount = 2147483647;

/// Each sequence with a count, most of them as large as tmux reads, followed
/// by text, with the screen and cursor tmux 3.7 gave (a cursor past the last
/// column, waiting to wrap, is read on it). REP repeats at most to the end of
/// the cursor's line, as in tmux.
final tmuxCountCases = <(String, String, List<String>, (int, int))>[
  (
    'a ESC[2147483647b Q',
    'a\x1b[${maxCount}bQ',
    ['aaaaaaaaaaaaaaaaaaaa', 'Q', '', '', '', '', '', ''],
    (1, 1),
  ),
  (
    'ESC[3;5Hz ESC[2147483647b Q',
    '\x1b[3;5Hz\x1b[${maxCount}bQ',
    ['', '', '    zzzzzzzzzzzzzzzz', 'Q', '', '', '', ''],
    (1, 3),
  ),
  (
    '中 ESC[2147483647b Q',
    '中\x1b[${maxCount}bQ',
    ['中中中中中中中中中中', '中中中中中中中中中Q', '', '', '', '', '', ''],
    (19, 1),
  ),
  (
    '20 a ESC[5b Q',
    'aaaaaaaaaaaaaaaaaaaa\x1b[5bQ',
    ['aaaaaaaaaaaaaaaaaaaa', 'Q', '', '', '', '', '', ''],
    (1, 1),
  ),
  (
    'ESC[1;18Ha ESC[5b Q',
    '\x1b[1;18Ha\x1b[5bQ',
    ['                 aaa', 'Q', '', '', '', '', '', ''],
    (1, 1),
  ),
  (
    'y ESC[2147483647b X on a filled screen',
    '${filled}y\x1b[${maxCount}bX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgyyyyyyyyyyyyyyyy',
      'Xfghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 4),
  ),
  (
    'ESC[2147483647b Q with nothing before',
    '\x1b[${maxCount}bQ',
    ['Q', '', '', '', '', '', '', ''],
    (1, 0),
  ),
  (
    '25 a ESC[2147483647b Q',
    'aaaaaaaaaaaaaaaaaaaaaaaaa\x1b[${maxCount}bQ',
    ['aaaaaaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaaaaaaa', 'Q', '', '', '', '', ''],
    (1, 2),
  ),
  (
    'ESC[2147483647P on a filled screen',
    '$filled\x1b[${maxCount}PX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2147483647X on a filled screen',
    '$filled\x1b[${maxCount}XX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defgX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 3),
  ),
  (
    'ESC[2147483647S on a filled screen',
    '$filled\x1b[${maxCount}SX',
    ['', '', '', '    X', '', '', '', ''],
    (5, 3),
  ),
  (
    'ESC[2147483647T on a filled screen',
    '$filled\x1b[${maxCount}TX',
    ['', '', '', '    X', '', '', '', ''],
    (5, 3),
  ),
  (
    'ESC[2147483647A on a filled screen',
    '$filled\x1b[${maxCount}AX',
    [
      'abcdXfghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (5, 0),
  ),
  (
    'ESC[2147483647B on a filled screen',
    '$filled\x1b[${maxCount}BX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijkXmnopqrstabcdefg',
    ],
    (5, 7),
  ),
  (
    'ESC[2147483647C on a filled screen',
    '$filled\x1b[${maxCount}CX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (19, 3),
  ),
  (
    'ESC[2147483647D on a filled screen',
    '$filled\x1b[${maxCount}DX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'Xefghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 3),
  ),
  (
    'ESC[2147483647E on a filled screen',
    '$filled\x1b[${maxCount}EX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'Xijklmnopqrstabcdefg',
    ],
    (1, 7),
  ),
  (
    'ESC[2147483647F on a filled screen',
    '$filled\x1b[${maxCount}FX',
    [
      'Xbcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (1, 0),
  ),
  (
    'ESC[2147483647G on a filled screen',
    '$filled\x1b[${maxCount}GX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (19, 3),
  ),
  (
    'ESC[2147483647` on a filled screen',
    '$filled\x1b[$maxCount`X',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabX',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijklmnopqrstabcdefg',
    ],
    (19, 3),
  ),
  (
    'ESC[2147483647d on a filled screen',
    '$filled\x1b[${maxCount}dX',
    [
      'abcdefghijklmnopqrst',
      'bcdefghijklmnopqrsta',
      'cdefghijklmnopqrstab',
      'defghijklmnopqrstabc',
      'efghijklmnopqrstabcd',
      'fghijklmnopqrstabcde',
      'ghijklmnopqrstabcdef',
      'hijkXmnopqrstabcdefg',
    ],
    (5, 7),
  ),
];

/// Text, a control character or sequence, then REP and `Q`, with the screen
/// and cursor tmux 3.7 gave. tmux repeats only a character printed since the
/// last control character or sequence it knows; one it does not know, or drops,
/// keeps it.
final tmuxRepeatCases = <(String, String, List<String>, (int, int))>[
  ('a ESC[5b Q', 'a\x1b[5bQ', ['aaaaaaQ', '', '', '', '', '', '', ''], (7, 0)),
  (
    'ab ESC[2b c ESC[2b Q',
    'ab\x1b[2bc\x1b[2bQ',
    ['abbbcccQ', '', '', '', '', '', '', ''],
    (8, 0),
  ),
  ('中 ESC[2b Q', '中\x1b[2bQ', ['中中中Q', '', '', '', '', '', '', ''], (7, 0)),
  ('é ESC[3b Q', 'é\x1b[3bQ', ['ééééQ', '', '', '', '', '', '', ''], (5, 0)),
  (
    'a ESC[m ESC[5b Q',
    'a\x1b[m\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[1;3H ESC[5b Q',
    'a\x1b[1;3H\x1b[5bQ',
    ['a Q', '', '', '', '', '', '', ''],
    (3, 0),
  ),
  ('a CR ESC[5b Q', 'a\r\x1b[5bQ', ['Q', '', '', '', '', '', '', ''], (1, 0)),
  (
    'a ESC[2b ESC[2b Q',
    'a\x1b[2b\x1b[2bQ',
    ['aaaQ', '', '', '', '', '', '', ''],
    (4, 0),
  ),
  (
    'a ESC]2;x BEL ESC[5b Q',
    'a\x1b]2;x\x07\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC]0;x ESC\\ ESC[3b Q',
    'a\x1b]0;x\x1b\\\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC7 ESC[5b Q',
    'a\x1b7\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC8 ESC[3b Q',
    'a\x1b8\x1b[3bQ',
    ['Q', '', '', '', '', '', '', ''],
    (1, 0),
  ),
  (
    'a ESC D ESC[3b Q',
    'a\x1bD\x1b[3bQ',
    ['a', ' Q', '', '', '', '', '', ''],
    (2, 1),
  ),
  (
    'a ESC E ESC[3b Q',
    'a\x1bE\x1b[3bQ',
    ['a', 'Q', '', '', '', '', '', ''],
    (1, 1),
  ),
  (
    'a ESC H ESC[3b Q',
    'a\x1bH\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC M ESC[3b Q',
    'a\x1bM\x1b[3bQ',
    [' Q', 'a', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC= ESC[3b Q',
    'a\x1b=\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC> ESC[3b Q',
    'a\x1b>\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC(B ESC[5b Q',
    'a\x1b(B\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC(0 ESC(B ESC[5b Q',
    'a\x1b(0\x1b(B\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC)0 ESC[3b Q',
    'a\x1b)0\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC\\ ESC[5b Q',
    'a\x1b\\\x1b[5bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC P x ESC\\ ESC[3b Q',
    'a\x1bPx\x1b\\\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC _ x ESC\\ ESC[3b Q',
    'a\x1b_x\x1b\\\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC ^ x ESC\\ ESC[3b Q',
    'a\x1b^x\x1b\\\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC X x ESC\\ ESC[3b Q',
    'a\x1bXx\x1b\\\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a NUL ESC[3b Q',
    'a\x00\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ENQ ESC[3b Q',
    'a\x05\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a BEL ESC[3b Q',
    'a\x07\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  ('a BS ESC[3b Q', 'a\x08\x1b[3bQ', ['Q', '', '', '', '', '', '', ''], (1, 0)),
  ('a LF ESC[3b Q', 'a\n\x1b[3bQ', ['a', ' Q', '', '', '', '', '', ''], (2, 1)),
  (
    'a SO SI ESC[3b Q',
    'a\x0e\x0f\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[2:1H ESC[3b Q',
    'a\x1b[2:1H\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[?25h ESC[3b Q',
    'a\x1b[?25h\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[3 q ESC[3b Q',
    'a\x1b[3 q\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[\$p ESC[3b Q',
    'a\x1b[\$p\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[?\$p ESC[3b Q',
    'a\x1b[?\$p\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[>4m ESC[3b Q',
    'a\x1b[>4m\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[?1n ESC[3b Q',
    'a\x1b[?1n\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC[s ESC[3b Q',
    'a\x1b[s\x1b[3bQ',
    ['aQ', '', '', '', '', '', '', ''],
    (2, 0),
  ),
  (
    'a ESC(A ESC[5b Q',
    'a\x1b(A\x1b[5bQ',
    ['aaaaaaQ', '', '', '', '', '', '', ''],
    (7, 0),
  ),
  (
    'a ESC)A ESC[3b Q',
    'a\x1b)A\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC Z ESC[3b Q',
    'a\x1bZ\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[5y ESC[3b Q',
    'a\x1b[5y\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[=c ESC[3b Q',
    'a\x1b[=c\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[!p ESC[3b Q',
    'a\x1b[!p\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[\$m ESC[3b Q',
    'a\x1b[\$m\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[?m ESC[3b Q',
    'a\x1b[?m\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[2147483648m ESC[3b Q',
    'a\x1b[2147483648m\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
  (
    'a ESC[1;…;24m ESC[3b Q',
    'a\x1b[${List.generate(24, (i) => i + 1).join(';')}m\x1b[3bQ',
    ['aaaaQ', '', '', '', '', '', '', ''],
    (5, 0),
  ),
];

/// Writes [data] one character at a time, as a program's output may arrive.
void writeByByte(Terminal terminal, String data) {
  for (final rune in data.runes) {
    terminal.write(String.fromCharCode(rune));
  }
}

List<String> screenOf(Terminal terminal) => [
  for (var y = 0; y < terminal.viewHeight; y++)
    terminal.buffer.lines[y].getText().trimRight(),
];

void main() {
  group('each colour and style is drawn as tmux draws it', () {
    for (final (name, before, input, foreground, background, attributes)
        in tmuxSgrCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write('$before${input}X');

        expect(styleAt(terminal, 0), (foreground, background, attributes));
      });
    }
  });

  group('a command is read as far as tmux reads it', () {
    test('23 numbers are all read', () {
      final terminal = terminalOf(20, 8)..write('\x1b[4m\x1b[${';' * 22}31mX');

      expect(styleAt(terminal, 0), (named(1), none, 0));
    });

    test('a 24th number drops the command, as in tmux', () {
      final terminal = terminalOf(20, 8)..write('\x1b[4m\x1b[${';' * 23}31mX');

      expect(styleAt(terminal, 0), (none, none, CellAttr.underline));
    });

    test('63 bytes of numbers are all read', () {
      final terminal = terminalOf(20, 8)..write('\x1b[${'0' * 61}31mX');

      expect(styleAt(terminal, 0), (named(1), none, 0));
    });

    test('a 64th byte of numbers drops the command, as in tmux', () {
      final terminal = terminalOf(20, 8)..write('\x1b[${'0' * 62}31mX');

      expect(styleAt(terminal, 0), (none, none, 0));
    });

    test('a number past 2147483647 drops the command, as in tmux', () {
      final terminal = terminalOf(20, 8)
        ..write('\x1b[2147483647;31mX\x1b[0m\x1b[2147483648;31mY');

      expect(styleAt(terminal, 0), (named(1), none, 0));
      expect(styleAt(terminal, 1), (none, none, 0));
    });

    test('a cursor move with a colon number leaves the cursor, as in tmux', () {
      final terminal = terminalOf(20, 8)..write('ab\r\ncd\x1b[1;2H\x1b[2:3HX');

      expect(terminal.buffer.lines[0].getText().trimRight(), 'aX');
      expect((terminal.buffer.cursorX, terminal.buffer.cursorY), (2, 0));
    });

    test('a command thousands of bytes long, written in small pieces, is read '
        'once and dropped, and the text after it draws', () {
      final terminal = terminalOf(20, 8);
      final parser = EscapeParser(terminal);
      var written = 0;
      var mostKept = 0;
      void write(String chunk) {
        parser.write(chunk);
        written += chunk.length;
        // What the parser has not read past is read again on the next
        // write: it must stay within one bounded command.
        final kept = written - parser.tokenEnd;
        if (kept > mostKept) mostKept = kept;
      }

      write('\x1b[4m\x1b[');
      for (var i = 0; i < 2000; i++) {
        write(';;;;;');
      }
      write('31mX');

      expect(mostKept, lessThanOrEqualTo(64));
      expect(styleAt(terminal, 0), (none, none, CellAttr.underline));
      expect(terminal.buffer.lines[0].getText().trimRight(), 'X');
    });
  });

  group('a command with a colon number does what tmux does', () {
    for (final (name, input, screen, cursor) in tmuxColonCommandCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write('$filled${input}X');

        expect(screenOf(terminal), screen);
        expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
      });
    }
    for (final (name, input, autoWrap, cursorVisible) in tmuxColonModeCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write(input);

        expect(
          (terminal.autoWrapMode, terminal.cursorVisibleMode),
          (autoWrap, cursorVisible),
        );
      });
    }
  });

  group('written one character at a time, each sequence draws the same', () {
    for (final (name, before, input, foreground, background, attributes)
        in tmuxSgrCases) {
      test(name, () {
        final terminal = terminalOf(20, 8);
        writeByByte(terminal, '$before${input}X');

        expect(styleAt(terminal, 0), (foreground, background, attributes));
      });
    }
    for (final (name, input, screen, cursor) in tmuxColonCommandCases) {
      test(name, () {
        final terminal = terminalOf(20, 8);
        writeByByte(terminal, '$filled${input}X');

        expect(screenOf(terminal), screen);
        expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
      });
    }
    for (final (name, input, screen, cursor) in tmuxRepeatCases) {
      test(name, () {
        final terminal = terminalOf(20, 8);
        writeByByte(terminal, input);

        expect(screenOf(terminal), screen);
        expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
      });
    }
    for (final (name, input, autoWrap, cursorVisible) in tmuxColonModeCases) {
      test(name, () {
        final terminal = terminalOf(20, 8);
        writeByByte(terminal, input);

        expect(
          (terminal.autoWrapMode, terminal.cursorVisibleMode),
          (autoWrap, cursorVisible),
        );
      });
    }
  });

  group('an OSC or DCS string is read once and bounded as in tmux', () {
    /// Writes [open], 2000 pieces of 10 bytes, then [close], and returns the
    /// most the parser left unread after a write: what it would read again.
    int mostUnread(Terminal terminal, String open, String close) {
      final parser = EscapeParser(terminal);
      var written = 0;
      var mostKept = 0;
      void write(String chunk) {
        parser.write(chunk);
        written += chunk.length;
        final kept = written - parser.tokenEnd;
        if (kept > mostKept) mostKept = kept;
      }

      write(open);
      for (var i = 0; i < 2000; i++) {
        write('abcdefghij');
      }
      write(close);
      return mostKept;
    }

    test('an OSC thousands of bytes long, written in small pieces, is read '
        'once and sets the title', () {
      String? title;
      final terminal = Terminal(
        maxLines: 100,
        onTitleChange: (value) => title = value,
      )..resize(20, 8);

      expect(mostUnread(terminal, '\x1b]2;', '\x07X'), lessThanOrEqualTo(1));
      expect(title, 'abcdefghij' * 2000);
      expect(screenOf(terminal)[0], 'X');
    });

    test('a DCS thousands of bytes long, written in small pieces, is read '
        'once, and the text after it draws', () {
      final terminal = terminalOf(20, 8);

      expect(mostUnread(terminal, '\x1bP', '\x1b\\X'), lessThanOrEqualTo(1));
      expect(screenOf(terminal)[0], 'X');
    });

    test('an OSC of 1048575 bytes is read, and a 1048576th byte drops it, '
        'as in tmux', () {
      final titles = <String>[];
      final terminal = Terminal(maxLines: 100, onTitleChange: titles.add)
        ..resize(20, 8);
      // The bytes after `ESC ]`, `2;` included, counted as UTF-8.
      terminal.write('\x1b]2;${'a' * 1048573}\x07X');
      terminal.write('\x1b]2;${'a' * 1048574}\x1b\\Y');
      terminal.write('\x1b]2;${'\u00e9' * 524286}a\x07');
      terminal.write('\x1b]2;${'\u00e9' * 524287}\x07Z');

      expect(titles.map((title) => title.length), [1048573, 524287]);
      expect(screenOf(terminal)[0], 'XYZ');
    });

    test('an OSC or DCS whose ST is cut between writes ends there', () {
      String? title;
      final terminal = Terminal(
        maxLines: 100,
        onTitleChange: (value) => title = value,
      )..resize(20, 8);
      terminal.write('\x1b]2;title\x1b');
      terminal.write('\\X\x1bPtmux;\x1b\x1b]11;?\x07\x1b');
      terminal.write('\\Y');

      expect(title, 'title');
      expect(screenOf(terminal)[0], 'XY');
    });

    group('a copy request wrapped for tmux is handed on, and says so', () {
      late List<String> got;
      late Terminal terminal;
      setUp(() {
        got = [];
        terminal = Terminal(
          maxLines: 100,
          onPrivateOSC: (code, args, {bool wrapped = false}) =>
              got.add('$code;${args.join(';')}${wrapped ? ' wrapped' : ''}'),
        )..resize(20, 8);
      });
      const request = '\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\';

      test('whole, however it is cut, ended by BEL or by ST', () {
        terminal.write('\x1b]52;c;aGk=\x07');
        terminal.write(request);
        for (final char in request.split('')) {
          terminal.write(char);
        }
        // tmux doubles the ESC of the inner ST.
        terminal.write('\x1bPtmux;\x1b\x1b]52;c;aGk=\x1b\x1b\\\x1b\\X');
        expect(got, [
          '52;c;aGk=',
          '52;c;aGk= wrapped',
          '52;c;aGk= wrapped',
          '52;c;aGk= wrapped',
        ]);
        expect(screenOf(terminal)[0], 'X');
      });

      test('anything else wrapped, or a copy left open, is swallowed', () {
        for (final other in [
          '\x1bPtmux;\x1b\x1b]11;?\x07\x1b\\',
          '\x1bPtmux;\x1b\x1b]2;title\x07\x1b\\',
          '\x1bPtmux;\x1b\x1b]520;c;aGk=\x07\x1b\\',
          '\x1bPtmux;\x1b\x1b]52;c;aGk=\x1b\\',
          '\x1bPtmux;\x1b\x1b]52;c;aGk=\x07more\x1b\\',
          '\x1bPtmux;]52;c;aGk=\x07\x1b\\',
          '\x1bP\x1b\x1b]52;c;aGk=\x07\x1b\\',
          '\x1b_tmux;\x1b\x1b]52;c;aGk=\x07\x1b\\',
        ]) {
          terminal.write(other);
        }
        terminal.write('X');
        expect(got, isEmpty);
        expect(screenOf(terminal)[0], 'X');
      });

      test('no more than a plain one is held, and each byte is read once', () {
        String wrap(int bytes) =>
            '\x1bPtmux;\x1b\x1b]52;c;${'a' * bytes}\x07\x1b\\';
        // `52;c;` and the text: 1048575 bytes at most, as for a plain OSC.
        terminal.write(wrap(1048570));
        terminal.write(wrap(1048571));
        expect(got.map((g) => g.length), ['52;c; wrapped'.length + 1048570]);
        expect(
          mostUnread(terminal, '\x1bPtmux;\x1b\x1b]52;c;', '\x07\x1b\\X'),
          lessThanOrEqualTo(1),
        );
        expect(got.last, '52;c;${'abcdefghij' * 2000} wrapped');
      });
    });
  });

  group('a count is capped at the screen, and does what tmux does', () {
    // The screen shows the count was capped: REP run in full would fill and
    // scroll the whole screen, and take half a minute.
    for (final (name, input, screen, cursor) in tmuxCountCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write(input);

        expect(screenOf(terminal), screen);
        expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
      });
    }

    test('ICH, IL and DL with the largest count do what a count of the '
        "screen's size does", () {
      for (final (command, size) in [('@', 20), ('L', 8), ('M', 8)]) {
        final capped = terminalOf(20, 8)..write('$filled\x1b[$size${command}X');
        final largest = terminalOf(20, 8)
          ..write('$filled\x1b[$maxCount${command}X');

        expect(screenOf(largest), screenOf(capped), reason: command);
      }
    });
  });

  group('REP repeats only a character printed since the last control '
      'character or sequence, as in tmux', () {
    for (final (name, input, screen, cursor) in tmuxRepeatCases) {
      test(name, () {
        final terminal = terminalOf(20, 8)..write(input);

        expect(screenOf(terminal), screen);
        expect((terminal.buffer.cursorX, terminal.buffer.cursorY), cursor);
      });
    }
  });

  group('a window size a program asks for is ignored, as in tmux', () {
    for (final (name, input) in [
      ('ESC[8;2147483647;20t', '\x1b[8;$maxCount;20t'),
      ('ESC[8;8;2147483647t', '\x1b[8;8;${maxCount}t'),
      ('ESC[8;10;30t', '\x1b[8;10;30t'),
    ]) {
      test(name, () {
        final sizes = <(int, int)>[];
        final terminal = terminalOf(20, 8)
          ..onResize = (width, height, pixelWidth, pixelHeight) =>
              sizes.add((width, height));
        terminal.write('$filled${input}X');

        expect(
          screenOf(terminal),
          screenOf(terminalOf(20, 8)..write('${filled}X')),
        );
        expect((terminal.viewWidth, terminal.viewHeight), (20, 8));
        expect(sizes, isEmpty);
      });
    }
  });
}
