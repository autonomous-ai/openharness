import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

/// Claude Code's `Ask` line over a question, since 2.1.339 (#6161): the names of its tabs, never part of the question.
/// Real captures, made-up content, shared with the computer's reader (cli/src/engines/claude/__fixtures__/README.md).
const _claudeCaptures = '../cli/src/engines/claude/__fixtures__';

/// Colour, cursor and link escapes: the phone reads the text.
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

String _text(String name) =>
    File('$_claudeCaptures/$name.txt')
        .readAsStringSync()
        .replaceAll(_escapes, '');

QuestionPaneView? _read(String text) => parseQuestionLines([
  for (final line in text.split('\n')) line.trimRight(),
], QuestionEngine.claude);

void main() {
  test('a question is read without the names of its tabs', () {
    for (final (name, question) in [
      ('ask-one-2.1.357-80x24', 'Tea or coffee?'),
      ('ask-one-2.1.357-43x24', 'Tea or coffee?'),
      ('ask-first-2.1.339-80x24', 'Tea or coffee?'),
      ('ask-first-2.1.339-43x24', 'Tea or coffee?'),
      ('ask-first-2.1.357-80x24', 'Tea or coffee?'),
      ('ask-first-again-2.1.357-80x24', 'Tea or coffee?'),
      ('ask-second-2.1.357-80x24', 'Milk or lemon?'),
      ('ask-second-2.1.357-60x24', 'Milk or lemon?'),
      ('ask-second-light-2.1.357-80x24', 'Milk or lemon?'),
      ('ask-three-second-2.1.357-80x24', 'Milk or lemon?'),
      ('ask-four-first-2.1.357-43x24', 'Which drink first?'),
      ('ask-four-second-2.1.357-43x24', 'What goes with it?'),
      ('ask-four-third-2.1.357-43x24', 'Where to sit?'),
      ('ask-four-fourth-2.1.357-43x24', 'When to leave?'),
      ('gap-asked-2.1.357-80x24', 'Tea or coffee?'),
      ('ask-many-on-submit-2.1.357-80x24', 'Which fruits go in?'),
    ]) {
      final view = _read(_text(name));
      expect((view?.question, view?.whole), (question, true), reason: name);
    }
  });

  // Every tab before Submit drawn ` ✔`: the answers over its rows, sent as they stand, as the person sees them.
  test('the Submit tab with every question answered is answered here', () {
    for (final name in [
      'ask-submit-2.1.339-80x24',
      'ask-submit-2.1.339-43x24',
      'ask-submit-2.1.357-80x24',
      'ask-submit-2.1.357-60x24',
      'ask-submit-2.1.357-43x24',
      'ask-submit-light-2.1.357-80x24',
      'ask-four-submit-2.1.357-43x24',
    ]) {
      final view = _read(_text(name));
      expect((view?.whole, view?.tappable), (true, true), reason: name);
      expect(view?.rows.map((row) => row.label), [
        'Submit answers',
        'Cancel',
      ], reason: name);
      expect(
        view?.question,
        startsWith(name.contains('four') ? 'Morning cups:' : 'Drink:'),
        reason: name,
      );
    }
  });

  // A tab without its ` ✔` is a question not answered: its rows `Submit answers` and `Cancel` (which plain text can't
  // tell from a question's own) would send the form with a gap. That one is answered in the terminal.
  test(
    'the Submit tab with a question unanswered is answered in the terminal',
    () {
      for (final name in [
        'gap-at-submit-2.1.357-80x24',
        'gap-none-at-submit-2.1.357-80x24',
        'gap-at-submit-2.1.339-80x24',
      ]) {
        final view = _read(_text(name));
        expect(view?.answerable, isTrue, reason: name);
        expect(view?.whole, isFalse, reason: name);
      }
    },
  );

  test('a question of its own words that begin with Ask keeps every word', () {
    // Under an older Claude Code's chip, where no `Ask` line is drawn.
    final older = _text('ask-first-2.1.337-80x24')
        .replaceFirst('Tea or coffee?', 'Ask  Drink   With   Submit');
    expect(_read(older)?.question, 'Ask  Drink   With   Submit');
    // Under the `Ask` line, its own words begin with one too.
    final newer = _text('ask-one-2.1.357-80x24')
        .replaceFirst('Tea or coffee?', 'Ask · Tea or coffee?');
    expect(_read(newer)?.question, 'Ask · Tea or coffee?');
    // A tab named Submit is a tab.
    final named = _text('ask-one-2.1.357-80x24')
        .replaceFirst('Ask · Drink', 'Ask · Submit');
    expect(_read(named)?.question, 'Tea or coffee?');
  });

  test('an older Claude Code reads as before', () {
    expect(_read(_text('ask-first-2.1.337-80x24'))?.question, 'Tea or coffee?');
    final review = _read(_text('ask-submit-2.1.326-80x24'));
    expect(
      (review?.question, review?.whole),
      ('Ready to submit your answers?', true),
    );
  });
}
