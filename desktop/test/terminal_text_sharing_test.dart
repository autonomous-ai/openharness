import 'dart:ui';

import 'package:flutter/painting.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/src/ui/painter.dart';
import 'package:xterm/xterm.dart';

/// A text scaler that counts how often a font size is asked for: laying a piece
/// of text out asks for it, drawing it again does not. That shows, from outside
/// the painter, whether a pane laid its text out or found it laid out already.
class _CountingScaler extends TextScaler {
  const _CountingScaler([this.factor = 1]);

  final double factor;
  static int asked = 0;

  @override
  double scale(double fontSize) {
    asked++;
    return fontSize * factor;
  }

  @override
  double get textScaleFactor => factor;

  @override
  bool operator ==(Object other) =>
      other is _CountingScaler && other.factor == factor;

  @override
  int get hashCode => factor.hashCode;
}

const _symbols = 'Symbols Nerd Font Mono';

// Not const: every pane that builds a style of its own must still share.
TerminalStyle _style({
  double size = 13,
  double height = 1.2,
  String family = 'Roboto Mono',
  List<String> fallback = const ['Menlo'],
  String? symbols = _symbols,
}) => TerminalStyle(
  fontSize: size,
  height: height,
  fontFamily: family,
  fontFamilyFallback: [...fallback],
  symbolFontFamily: symbols,
);

TerminalPainter _painter() => TerminalPainter(
  theme: TerminalThemes.defaultTheme,
  textStyle: _style(),
  textScaler: const _CountingScaler(),
);

BufferLine _line(String text) {
  final terminal = Terminal(maxLines: 50)..resize(60, 2);
  terminal.write(text);
  return terminal.buffer.lines[0];
}

/// Runs of ASCII, single cells, an icon and a separator drawn from the face.
const _sample = 'Some text \x1b[31mred\x1b[0m é ñ \uf07b \ue0b1';

/// Draws [line] and returns how often a font size was asked for meanwhile, not
/// counting what a painter measures once for itself.
int _layouts(TerminalPainter painter, BufferLine line) {
  void draw(BufferLine line) {
    final recorder = PictureRecorder();
    painter.paintLine(Canvas(recorder), Offset.zero, line);
    recorder.endRecording().dispose();
  }

  draw(
    _line(
      'zz \x1b[1mzz\x1b[0m \x1b[3mzz\x1b[0m \x1b[1;3mzz\x1b[0m \uf001 \ue0b3',
    ),
  );
  _CountingScaler.asked = 0;
  draw(line);
  return _CountingScaler.asked;
}

/// One size for every pane, so pixels compare whatever the cell measures.
Future<List<int>> _pixels(TerminalPainter painter, BufferLine line) async {
  const ratio = 2.0;
  final recorder = PictureRecorder();
  final canvas = Canvas(recorder)..scale(ratio);
  painter.paintLine(canvas, Offset.zero, line);
  final picture = recorder.endRecording();
  final image = await picture.toImage(900, 60);
  picture.dispose();
  final bytes = await image.toByteData(format: ImageByteFormat.rawRgba);
  image.dispose();
  return bytes!.buffer.asUint8List();
}

/// What a pane draws when no text laid out before it is left.
Future<List<int>> _pixelsFromNothing(
  void Function(TerminalPainter painter) change,
  BufferLine line,
) async {
  final painter = _painter();
  change(painter);
  painter.clearFontCache();
  return _pixels(painter, line);
}

Future<void> _loadFonts() async {
  Future<void> load(String family, String asset) =>
      (FontLoader(family)..addFont(rootBundle.load(asset))).load();
  const fonts = 'assets/fonts';
  await load('Roboto Mono', '$fonts/roboto-mono/RobotoMono.ttf');
  await load('Other Mono', '$fonts/roboto-mono/RobotoMono-Italic.ttf');
  for (final family in [_symbols, 'Other Symbols']) {
    await load(
      family,
      '$fonts/symbols-nerd-font-mono/SymbolsNerdFontMono-Regular.ttf',
    );
  }
}

void main() {
  setUpAll(_loadFonts);
  setUp(() => _painter().clearFontCache());

  test('two panes that show the same text share one layout', () {
    final line = _line(_sample);
    expect(_layouts(_painter(), line), greaterThan(0));
    expect(
      _layouts(_painter(), line),
      0,
      reason: 'the second pane laid the same text out again',
    );
  });

  test("a new pane's first icon leaves the text of the others", () {
    final text = _line('Some text, laid out once é');
    _layouts(_painter(), text);
    final opened = _painter();
    final recorder = PictureRecorder();
    opened.paintLine(Canvas(recorder), Offset.zero, _line('\uf07b'));
    recorder.endRecording().dispose();
    expect(
      _layouts(_painter(), text),
      0,
      reason: 'the text was laid out again after a pane opened with an icon',
    );
  });

  group('text is laid out for exactly', () {
    final changes = <String, void Function(TerminalPainter painter)>{
      'the font family': (p) => p.textStyle = _style(family: 'Other Mono'),
      'the font size': (p) => p.textStyle = _style(size: 15),
      'the line height': (p) => p.textStyle = _style(height: 1.6),
      'the icon face': (p) => p.textStyle = _style(symbols: null),
      'the text scale': (p) => p.textScaler = const _CountingScaler(1.3),
      'the theme': (p) => p.theme = _otherTheme,
      // The text keeps its size; the separator is as tall as the cell, which
      // is a whole number of device pixels.
      'the pixel ratio': (p) => p.devicePixelRatio = 1.1,
    };
    for (final MapEntry(key: name, value: change) in changes.entries) {
      test(name, () async {
        final line = _line(_sample);
        final before = await _pixelsFromNothing((_) {}, line);
        final after = await _pixelsFromNothing(change, line);
        expect(after, isNot(before));

        final painter = _painter()..clearFontCache();
        expect(await _pixels(painter, line), before);
        change(painter);
        expect(_layouts(painter, line), greaterThan(0));
        expect(await _pixels(painter, line), after);

        painter
          ..textStyle = _style()
          ..textScaler = const _CountingScaler()
          ..theme = TerminalThemes.defaultTheme
          ..devicePixelRatio = 1;
        expect(
          _layouts(painter, line),
          0,
          reason: 'back on what it had, the pane laid its text out again',
        );
        expect(await _pixels(painter, line), before);
      });
    }

    test('the theme, from the first cell drawn in it', () async {
      final line = _line('word');
      void change(TerminalPainter painter) => painter.theme = _otherTheme;
      final after = await _pixelsFromNothing(change, line);
      final painter = _painter();
      expect(await _pixels(painter, line), isNot(after));
      change(painter);
      expect(await _pixels(painter, line), after);
    });

    // These may draw the same pixels, but nothing says they must.
    final families = {
      'the fallback families': _style(fallback: ['Monaco']),
      'the icon family': _style(symbols: 'Other Symbols'),
    };
    for (final MapEntry(key: name, value: other) in families.entries) {
      test(name, () {
        // An icon face's first icon forgets everything: not what is tested.
        _layouts(_painter()..textStyle = other, _line(''));
        final line = _line(_sample);
        _layouts(_painter(), line);
        final painter = _painter()..textStyle = other;
        expect(_layouts(painter, line), greaterThan(0));
        painter.textStyle = _style();
        expect(_layouts(painter, line), 0);
      });
    }

    // A run, then one cell on its own, in each attribute.
    const attributes = {
      'bold': 1,
      'faint': 2,
      'italic': 3,
      'underline': 4,
      'inverse': 7,
    };
    for (final MapEntry(key: name, value: sgr) in attributes.entries) {
      test(name, () async {
        BufferLine line(String sgr) =>
            _line('\x1b[31;42${sgr}mword é \x1b[0m éé');
        final plain = line(''), styled = line(';$sgr');
        final before = await _pixelsFromNothing((_) {}, plain);
        final after = await _pixelsFromNothing((_) {}, styled);
        expect(after, isNot(before));

        _painter().clearFontCache();
        expect(await _pixels(_painter(), plain), before);
        expect(_layouts(_painter(), styled), greaterThan(0));
        expect(await _pixels(_painter(), styled), after);
        expect(
          _layouts(_painter(), plain),
          0,
          reason: 'the plain text was laid out again',
        );
        expect(await _pixels(_painter(), plain), before);
      });
    }
  });

  test('two cells whose hashes are the same are not mixed up', () async {
    CellData cell(String char, int colour) => CellData(
      foreground: CellColor.rgb | colour,
      background: 0,
      flags: 0,
      content: char.codeUnitAt(0) | (1 << CellContent.widthShift),
    );
    // Upstream's key for a cell, a hash, was 440748728 for both.
    final first = cell('A', 0x470fd2), second = cell('B', 0x4042a5);
    Future<List<int>> draw(TerminalPainter painter, CellData cell) async {
      final recorder = PictureRecorder();
      painter.paintCellForeground(Canvas(recorder), Offset.zero, cell);
      final image = await recorder.endRecording().toImage(20, 20);
      final bytes = await image.toByteData();
      image.dispose();
      return bytes!.buffer.asUint8List();
    }

    final expected = await draw(_painter()..clearFontCache(), second);
    final painter = _painter()..clearFontCache();
    expect(await draw(painter, first), isNot(expected));
    expect(
      await draw(painter, second),
      expected,
      reason: 'the second cell was drawn as the first',
    );
  });
}

final _otherTheme = TerminalTheme(
  cursor: const Color(0xFF000000),
  selection: const Color(0xFF808080),
  foreground: const Color(0xFF2040A0),
  background: const Color(0xFFFFFFFF),
  black: const Color(0xFF000000),
  red: const Color(0xFFFF00AA),
  green: const Color(0xFF00FF00),
  yellow: const Color(0xFFFFFF00),
  blue: const Color(0xFF0000FF),
  magenta: const Color(0xFFFF00FF),
  cyan: const Color(0xFF00FFFF),
  white: const Color(0xFFFFFFFF),
  brightBlack: const Color(0xFF808080),
  brightRed: const Color(0xFFFF0000),
  brightGreen: const Color(0xFF00FF00),
  brightYellow: const Color(0xFFFFFF00),
  brightBlue: const Color(0xFF0000FF),
  brightMagenta: const Color(0xFFFF00FF),
  brightCyan: const Color(0xFF00FFFF),
  brightWhite: const Color(0xFFFFFFFF),
  searchHitBackground: const Color(0xFFFFFF00),
  searchHitBackgroundCurrent: const Color(0xFFFF0000),
  searchHitForeground: const Color(0xFF000000),
);
