import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

/// Claude Code's own captures, made at the widths the phones' terminals take: 42 columns on a 6.1 inch phone, 48 on a
/// 6.9 (#6254).
const _captures = '../cli/src/engines/claude/__fixtures__';

/// Colour, cursor and link escapes: the phone reads the text.
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

QuestionPaneView? _read(String name, int columns) => parseQuestionLines(
  [
    for (final line in File(
      '$_captures/$name.txt',
    ).readAsStringSync().replaceAll(_escapes, '').split('\n'))
      line.trimRight(),
  ],
  QuestionEngine.claude,
  columns: columns,
);

void main() {
  for (final (name, columns, second) in [
    ('ask-tworow-2.1.358-42x39', 42, 'Plant the tomatoes along the'),
    ('ask-tworow-2.1.358-48x45', 48, 'Plant the tomatoes along the south'),
    ('ask-tworow-nodesc-2.1.358-42x39', 42, 'Plant the tomatoes along the'),
  ]) {
    test('$name: an answer of two rows is told cut, the others whole', () {
      final view = _read(name, columns)!;
      expect(
        [for (final row in view.rows) (row.number, row.label, row.cut)],
        [
          ('1', 'In the greenhouse', false),
          ('2', second, true),
          ('3', 'In pots by the door', false),
        ],
      );
    });
  }

  test('without the pane\'s width no answer is told cut', () {
    final view = parseQuestionLines([
      for (final line in File(
        '$_captures/ask-tworow-2.1.358-42x39.txt',
      ).readAsStringSync().replaceAll(_escapes, '').split('\n'))
        line.trimRight(),
    ], QuestionEngine.claude)!;
    expect(view.rows.any((row) => row.cut), isFalse);
  });

  for (final (name, columns) in [
    ('ticks-asked-2.1.358-42x39', 42),
    ('ticks-asked-2.1.358-48x45', 48),
  ]) {
    test('$name: a question with boxes to tick is read, its words whole', () {
      final view = _read(name, columns)!;
      expect(view.multi, isTrue);
      expect(view.question, 'Which toppings should the pizza page offer?');
      expect(
        [for (final row in view.rows) row.label],
        ['Mushrooms', 'Olives', 'Peppers', 'Onions'],
      );
      expect(view.rows.any((row) => row.cut), isFalse);
    });
  }
}
