import 'dart:math';
import 'dart:ui';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/src/ui/painter.dart';
import 'package:xterm/src/ui/terminal_text_cache.dart';
import 'package:xterm/xterm.dart';

const _style = TerminalStyle();
final _face = TerminalTextFace(_style, TextScaler.noScaling);

TerminalPainter _painter(TerminalTextCache cache) => TerminalPainter(
  theme: TerminalThemes.defaultTheme,
  textStyle: _style,
  textScaler: TextScaler.noScaling,
  textCache: cache,
);

TerminalTextKey _key(Object text, {int color = 0xFFFFFFFF}) =>
    TerminalTextKey(_face)..set(_style.fontSize, color, 0, text);

Paragraph _paragraph(Object text) =>
    (ParagraphBuilder(ParagraphStyle())
          ..addText(text is int ? String.fromCharCode(text) : text as String))
        .build()
      ..layout(const ParagraphConstraints(width: double.infinity));

/// Has [cache] hold [text], laid out if need be.
TerminalText _hold(TerminalTextCache cache, Object text) =>
    cache.hold(_key(text)) ?? cache.add(_key(text), _paragraph(text));

/// Room in the cache for [count] pieces of text of one letter.
int _roomFor(int count) {
  final cache = TerminalTextCache();
  _hold(cache, 'a').release();
  return cache.unheldBytes * count;
}

BufferLine _line(String text, {int columns = 80}) {
  final line = BufferLine(columns);
  final style = CursorStyle();
  for (var i = 0; i < text.length; i++) {
    line.setCell(i, text.codeUnitAt(i), 1, style);
  }
  return line;
}

/// One frame of [lines], every row at [phase] of a device pixel.
void _frame(
  TerminalPainter painter,
  List<BufferLine> lines, [
  double phase = 0,
]) {
  final recorder = PictureRecorder();
  final canvas = Canvas(recorder);
  painter.beginFrame();
  for (var row = 0; row < lines.length; row++) {
    painter.paintLineCached(
      canvas,
      Offset(0, row * painter.cellSize.height + phase),
      lines[row],
    );
  }
  painter.endFrame();
  recorder.endRecording().dispose();
}

Future<List<int>> _pixels(Picture picture) async {
  final image = await picture.toImage(400, 40);
  final bytes = await image.toByteData();
  image.dispose();
  return bytes!.buffer.asUint8List();
}

void main() {
  group('unheld text', () {
    test('stays under the bound, the longest unused going first', () {
      final cache = TerminalTextCache(minUnheldLimit: _roomFor(3));
      final texts = [for (final c in 'abc'.split('')) _hold(cache, c)];
      for (final text in texts) {
        text.release();
      }
      expect(cache.length, 3);

      // 'a' is used again, so 'b' is now the longest unused.
      _hold(cache, 'a').release();
      _hold(cache, 'd').release();
      expect(texts[1].paragraph.debugDisposed, isTrue);
      expect(texts[0].paragraph.debugDisposed, isFalse);
      expect(cache.hold(_key('b')), isNull);

      for (var i = 0; i < 200; i++) {
        _hold(cache, 'line $i').release();
        expect(cache.unheldBytes, lessThanOrEqualTo(cache.minUnheldLimit));
      }
      expect(texts.map((t) => t.paragraph.debugDisposed), everyElement(isTrue));
    });

    test('may take twice as much as the held text, and shrinks with it', () {
      final cache = TerminalTextCache(minUnheldLimit: _roomFor(1));
      final held = [for (final c in 'ab'.split('')) _hold(cache, c)];
      final unheld = [for (final c in 'cdef'.split('')) _hold(cache, c)];
      for (final text in unheld) {
        text.release();
      }
      expect(cache.length, 6);
      _hold(cache, 'g').release();
      expect(unheld.map((t) => t.paragraph.debugDisposed), [
        true,
        false,
        false,
        false,
      ]);

      // Room for two is left: 'g', and the text just let go.
      held.first.release();
      expect(
        unheld.map((t) => t.paragraph.debugDisposed),
        everyElement(isTrue),
      );
      expect(held.first.paragraph.debugDisposed, isFalse);
      expect(cache.length, 3);
    });

    test('is measured, so long text leaves room for less of it', () {
      final short = TerminalTextCache(), long = TerminalTextCache();
      _hold(short, 'a').release();
      _hold(long, 'a' * 200).release();
      expect(long.unheldBytes, greaterThan(short.unheldBytes * 2));
    });
  });

  test('held text is never dropped, and is let go by its last holder', () {
    final cache = TerminalTextCache(minUnheldLimit: 0);
    final first = _hold(cache, 'on two screens');
    expect(cache.hold(_key('on two screens')), same(first));
    for (var i = 0; i < 50; i++) {
      _hold(cache, 'line $i').release();
    }
    expect(cache.length, 3, reason: 'two unheld for the one held');

    first.release();
    expect(first.paragraph.debugDisposed, isFalse);
    first.release();
    expect(first.paragraph.debugDisposed, isTrue);
    expect(cache.length, 0);
    expect(cache.unheldBytes, 0);
  });

  test('a line whose drawing fails leaves nothing held', () {
    final cache = TerminalTextCache();
    final painter = _painter(cache);
    // A run and a single cell, each drawn to a canvas that refuses it.
    for (final text in ['a run', 'é']) {
      expect(
        () => painter.paintLine(_FailingCanvas(), Offset.zero, _line(text)),
        throwsStateError,
      );
      expect(cache.debugHeld, 0, reason: text);
    }
    // Text, then a cell that is no character at all.
    final line = _line('a run é ')
      ..setCell(8, CellContent.codepointMask, 1, CursorStyle());
    expect(() => _frame(painter, [line]), throwsRangeError);
    expect(cache.length, greaterThan(0));
    expect(cache.debugHeld, 0);
  });

  test('clear forgets everything, and disposes held text once let go', () {
    final cache = TerminalTextCache();
    final held = _hold(cache, 'held'), unheld = _hold(cache, 'unheld');
    unheld.release();
    cache.clear();
    expect(unheld.paragraph.debugDisposed, isTrue);
    expect(held.paragraph.debugDisposed, isFalse);
    expect(cache.unheldBytes, 0);

    // The same text is laid out anew, and the old one's end leaves it be.
    expect(cache.hold(_key('held')), isNull);
    final anew = _hold(cache, 'held');
    expect(anew, isNot(same(held)));
    cache.clear();
    held.release();
    expect(held.paragraph.debugDisposed, isTrue);
    expect(anew.paragraph.debugDisposed, isFalse);
    anew.release();
    expect(anew.paragraph.debugDisposed, isTrue);
    expect(cache.length, 0);
    expect(cache.unheldBytes, 0);
  });

  test('a line drawn after the fonts changed gets no old layout', () {
    final cache = TerminalTextCache();
    final showing = _painter(cache), other = _painter(cache);
    final line = _line('on both screens é');
    _frame(showing, [line]);
    _frame(other, [line]);
    final layouts = cache.debugLayouts;

    // One pane hears of the change first; the other still shows old text.
    showing.clearFontCache();
    _frame(showing, [line]);
    expect(cache.debugLayouts, layouts * 2);
    other.clearFontCache();
    _frame(other, [line]);
    showing.clearLineCache();
    other.clearLineCache();
    expect(cache.debugHeld, 0);
  });

  test('texts whose hashes are the same are not mixed up', () {
    final byHash = <int, TerminalTextKey>{};
    late TerminalTextKey first, second;
    for (var i = 0; ; i++) {
      final key = _key('text $i');
      final match = byHash[key.hashCode];
      if (match != null) {
        (first, second) = (match, key);
        break;
      }
      byHash[key.hashCode] = key;
    }
    final cache = TerminalTextCache();
    final text = cache.add(first, _paragraph('first'));
    expect(cache.hold(second), isNull);
    final other = cache.add(second, _paragraph('second'));
    expect(cache.hold(first), same(text));
    expect(cache.hold(second), same(other));
  });

  test('a cell and a run of the same letter are two texts', () {
    expect(_key(0x61), isNot(_key('a')));
    expect(_key('a'), _key('a'));
  });

  test(
    'a drawing keeps its pixels after its text was dropped and disposed',
    () async {
      final cache = TerminalTextCache(minUnheldLimit: _roomFor(4));
      final recorder = PictureRecorder();
      _painter(cache)
          .paintLine(Canvas(recorder), Offset.zero, _line('a run of text é'));
      final picture = recorder.endRecording();
      final before = await _pixels(picture);
      expect(before.any((byte) => byte != 0), isTrue);

      final color = TerminalThemes.defaultTheme.foreground.toARGB32();
      final run = cache.hold(_key('a run of text ', color: color))!;
      run.release();
      for (var i = 0; i < 10; i++) {
        _hold(cache, 'line $i').release();
      }
      expect(run.paragraph.debugDisposed, isTrue);
      expect(await _pixels(picture), before);
      picture.dispose();
    },
  );

  group('text on screen is not laid out again', () {
    const rows = 60;
    // A text of its own for every row of every pane.
    String text(int pane, int row, String name, int width) =>
        '$name $pane $row ${'some output ' * 20}'.substring(0, width);

    // How wide each row is on the screens A and B of a pane.
    final random = Random(1);
    final widths = <String, int Function(String name, int row, int columns)>{
      'of one size': (_, _, columns) => columns,
      'one longer by two characters': (name, row, columns) =>
          name == 'A' && row == 0 ? columns : columns - 2,
      'of random widths': (_, _, columns) => 20 + random.nextInt(columns - 19),
      'one twice as wide': (name, _, columns) =>
          name == 'A' ? columns : columns ~/ 2,
    };

    for (final panes in [24, 48]) {
      for (final columns in [80, 200]) {
        test('$panes panes of $columns columns, far over the bound', () {
          final cache = TerminalTextCache(minUnheldLimit: 1);
          final painters = [for (var i = 0; i < panes; i++) _painter(cache)];
          final screens = [
            for (var i = 0; i < panes; i++)
              [
                for (var row = 0; row < rows; row++)
                  _line(
                    '${text(i, row, 'still', columns - 1)}é',
                    columns: columns,
                  ),
              ],
          ];
          for (var i = 0; i < panes; i++) {
            _frame(painters[i], screens[i]);
          }
          final layouts = cache.debugLayouts;
          expect(layouts, greaterThanOrEqualTo(panes * rows));
          // Every line is recorded again, at another part of a pixel.
          for (final phase in [0.5, 0.0, 0.25]) {
            for (var i = 0; i < panes; i++) {
              _frame(painters[i], screens[i], phase);
            }
          }
          expect(cache.debugLayouts, layouts);

          for (final painter in painters) {
            painter.clearLineCache();
          }
          expect(cache.debugHeld, 0);
          expect(cache.unheldBytes, lessThanOrEqualTo(1));
        });

        for (final MapEntry(key: sizes, value: width) in widths.entries) {
          test('$panes panes of $columns columns, two screens alternating, '
              '$sizes', () {
            final cache = TerminalTextCache();
            final painters = [for (var i = 0; i < panes; i++) _painter(cache)];
            final shown = [
              for (var i = 0; i < panes; i++)
                [for (var row = 0; row < rows; row++) BufferLine(columns)],
            ];
            // No text is on both: it would stay held, and leave room.
            final screens = [
              for (final name in ['A', 'B'])
                [
                  for (var i = 0; i < panes; i++)
                    [
                      for (var row = 0; row < rows; row++)
                        _line(
                          text(i, row, name, width(name, row, columns)),
                          columns: columns,
                        ),
                    ],
                ],
            ];
            final order = [for (var i = 0; i < panes; i++) i];
            // The program writes over the rows it has.
            void show(int which) {
              for (final i in order) {
                for (var row = 0; row < rows; row++) {
                  shown[i][row].copyFrom(screens[which][i][row], 0, 0, columns);
                }
                _frame(painters[i], shown[i]);
              }
            }

            show(0);
            show(1);
            final layouts = cache.debugLayouts;
            expect(layouts, greaterThanOrEqualTo(2 * panes * rows));
            for (var i = 0; i < 6; i++) {
              show(i % 2);
            }
            // Nor when the panes paint in another order each time.
            for (var i = 0; i < 6; i++) {
              order.shuffle(random);
              show(i % 2);
            }
            expect(cache.debugLayouts, layouts);

            for (final painter in painters) {
              painter.clearLineCache();
            }
            expect(cache.debugHeld, 0);
            expect(cache.unheldBytes, lessThanOrEqualTo(64 * 1024 * 1024));
          });
        }
      }
    }
  });

  group('a terminal on screen', () {
    Future<void> show(WidgetTester tester, List<bool> panes) =>
        tester.pumpWidget(
          MaterialApp(
            home: Column(
              children: [
                for (final (i, shown) in panes.indexed)
                  Expanded(
                    child: TerminalView(
                      _terminals[i],
                      key: ValueKey(i),
                      renderingEnabled: shown,
                    ),
                  ),
              ],
            ),
          ),
        );

    testWidgets('holds its text until it is hidden or gone', (tester) async {
      final cache = TerminalTextCache.shared;
      await show(tester, [true, true]);
      final both = cache.debugHeld;
      expect(both, greaterThan(0));
      await show(tester, [true, false]);
      expect(cache.debugHeld, both, reason: 'the other pane shows the same');
      await show(tester, [false, false]);
      expect(cache.debugHeld, 0);

      await show(tester, [true, true]);
      expect(cache.debugHeld, both);
      await tester.pumpWidget(const SizedBox());
      expect(cache.debugHeld, 0);
    });

    testWidgets('no longer there, its text still goes when fonts change', (
      tester,
    ) async {
      final cache = TerminalTextCache.shared;
      await show(tester, [true]);
      await tester.pumpWidget(const SizedBox());
      expect(cache.length, greaterThan(0));
      await tester.binding.handleSystemMessage({'type': 'fontsChange'});
      expect(cache.length, 0);
    });
  });
}

final _terminals = [
  for (var i = 0; i < 2; i++) Terminal()..write('the same text é'),
];

class _FailingCanvas extends Fake implements Canvas {
  @override
  void drawParagraph(Paragraph paragraph, Offset offset) =>
      throw StateError('no drawing');
}
