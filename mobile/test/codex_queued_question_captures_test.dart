import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/key_chord.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

/// Real Codex captures of a question queued while it works (#5520), shared
/// with the CLI's reader so the phone is held to the same panes.
const _fixtures = '../cli/src/engines/codex/__fixtures__';

/// The captures carry only colour escapes; the phone reads the text.
final _sgr = RegExp('\x1b\\[[0-9;]*m');

List<String> _lines(File capture) =>
    capture.readAsStringSync().replaceAll(_sgr, '').split('\n');

/// The capture's state: its name without the prefix, version, platform and
/// size.
String _state(File capture) => capture.uri.pathSegments.last
    .replaceFirst('async-question-', '')
    .replaceFirst(RegExp(r'-0\.\d+\.\d+(-windows)?-\d+x\d+\.txt$'), '');

/// What the phone should read, null for no queue, or absent when the plan
/// sets no expectation for the state.
({QueuedQuestions? queued})? _expected(String state) {
  final shiftLeft = KeyChord.parse('⇧←')!;
  // The first of two opened during the countdown and left: both still wait.
  if (state == 'back-to-queued-line-countdown-stopped') {
    return (queued: QueuedQuestions(count: 2, answerKey: shiftLeft));
  }
  // `queued-countdown-*`: the queued line with Codex's countdown after it
  // (`· 20s` to `· 1s`), and plain again once it ends; the question still
  // waits throughout.
  if (state == 'queued' ||
      state.startsWith('queued-countdown') ||
      state.startsWith('back-to-queued-line')) {
    return (queued: QueuedQuestions(count: 1, answerKey: shiftLeft));
  }
  if (state.startsWith('queued-two-in-one-call') ||
      state.startsWith('queued-two-calls')) {
    return (queued: QueuedQuestions(count: 2, answerKey: shiftLeft));
  }
  // The phone presses the hint's own key, so a remapped `⌥↑` is still a
  // queue here; the CLI's reader reads only the default key.
  if (state == 'remapped-queued') {
    return (
      queued: QueuedQuestions(count: 1, answerKey: KeyChord.parse('⌥↑')!),
    );
  }
  if (state.startsWith('opened') ||
      state.startsWith('answered') ||
      state.startsWith('queued-message') ||
      state.startsWith('turn-ended')) {
    return (queued: null);
  }
  return null;
}

void main() {
  final captures =
      Directory(_fixtures)
          .listSync()
          .whereType<File>()
          .where((f) => RegExp(r'async-question-.*\.txt$').hasMatch(f.path))
          .toList()
        ..sort((a, b) => a.path.compareTo(b.path));

  test('the captures are there, on each version, both sizes and Windows', () {
    final names = captures.map((f) => f.uri.pathSegments.last).toSet();
    for (final name in [
      'async-question-queued-0.175.0-100x30.txt',
      'async-question-queued-0.175.0-80x24.txt',
      'async-question-queued-0.174.0-100x30.txt',
      'async-question-queued-two-in-one-call-0.174.0-100x30.txt',
      'async-question-back-to-queued-line-0.174.0-100x30.txt',
      // ConPTY's: the hint spelled `shift+←`, and a working line that ends
      // `· Running hook`.
      'async-question-queued-0.175.0-windows-100x30.txt',
      'async-question-queued-0.174.0-windows-100x30.txt',
      'async-question-queued-two-in-one-call-0.175.0-windows-100x30.txt',
      'async-question-back-to-queued-line-0.175.0-windows-100x30.txt',
      // The countdown on the queued line, one question and two, with a
      // command running, and the line after it ends.
      'async-question-queued-countdown-20s-0.175.0-100x30.txt',
      'async-question-queued-countdown-1s-0.175.0-100x30.txt',
      'async-question-queued-countdown-9s-0.178.0-100x30.txt',
      'async-question-queued-countdown-ended-0.175.0-100x30.txt',
      'async-question-queued-two-in-one-call-countdown-0.175.0-100x30.txt',
      'async-question-queued-two-in-one-call-background-terminal-countdown-9s-0.178.0-80x24.txt',
    ]) {
      expect(names, contains(name));
    }
  });

  // A countdown in other words or units is not one the captures show, so the
  // line reads as none rather than as a guess.
  for (final countdown in ['· 9 s', '· 1m 9s']) {
    test('a countdown of `$countdown` reads no queue', () {
      final lines = _lines(
        File(
          '$_fixtures/async-question-queued-countdown-9s-0.175.0-100x30.txt',
        ),
      );
      final at = lines.indexWhere((l) => l.contains('? 1 question · 9s'));
      expect(at, isNot(-1));
      lines[at] = lines[at].replaceFirst('· 9s', countdown);
      expect(parseQueuedQuestions(lines), isNull);
    });
  }

  for (final capture in captures) {
    final expected = _expected(_state(capture));
    if (expected == null) continue;
    final name = capture.uri.pathSegments.last;
    final queued = expected.queued;
    test(
      queued == null
          ? '$name reads no queue'
          : '$name reads ${queued.count} queued',
      () => expect(parseQueuedQuestions(_lines(capture)), queued),
    );
  }
}
