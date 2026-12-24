import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/teammate_message.dart';

/// #6168. `typed_rows.json` is the computer's recording (cli/src/messages/__fixtures__/typed-rows.json): one message
/// typed into Claude Code 2.1.358, Codex 0.180.0 and Pi 1.11.0, and the row each one's chat shows for it.
void main() {
  final recorded = jsonDecode(
    File('test/chat/typed_rows.json').readAsStringSync(),
  ) as Map<String, dynamic>;
  final typed = recorded['typed'] as String;
  final rows = {
    for (final MapEntry(:key, :value)
        in (recorded['rows'] as Map<String, dynamic>).entries)
      key: (value as Map<String, dynamic>)['content'] as String,
  };
  const head = '[m0abc123 from made-up-lead · Codex · studio]';
  // What the computer's typedHash gives (cli messages/model.ts), for the recording and for control characters.
  const typedOnComputer =
      '27e6673b2bff5399e213384075e4bbb674d1a448506358baf88ab8916079f645';
  const controlsOnComputer =
      '3b80e9db9f2153a7bc3fb2a41429864a500ea8feb3d6cc3baa657bafeb4cca30';
  DeliveredAnswer named({String? hash = typedOnComputer, bool fyi = false}) =>
      DeliveredAnswer(
        named: {
          'm0abc123': Delivered(
            head: head,
            from: 'made-up-lead',
            fyi: fyi,
            typed: hash,
          ),
        },
      );
  final words = typed.substring(typed.indexOf(head) + head.length + 1).trim();

  test('hashes as the computer does', () {
    expect(typedHash(typed), typedOnComputer);
    expect(typedHash('a\x1bb\r\nc\u0085d\x7f'), controlsOnComputer);
  });

  for (final MapEntry(key: engine, value: row) in rows.entries) {
    test('$engine: the hash finds the head under Harness\'s note', () {
      expect(headIdOf(row), 'm0abc123');
      final teammate = teammateOf(
        row,
        sentHere: false,
        firstWithId: true,
        answer: named(),
      )!;
      expect(teammate.name, 'made-up-lead');
      expect(teammate.about, 'Codex · studio');
      expect(teammate.fyi, isFalse);
      expect(
        teammate.words.replaceAll('    ', '\t'),
        words.replaceAll('    ', '\t'),
      );
      expect(teammate.words, isNot(contains('[Harness]')));
    });
  }

  test('a note above the head without the hash: the person\'s', () {
    for (final row in rows.values) {
      expect(
        teammateOf(
          row,
          sentHere: false,
          firstWithId: true,
          answer: named(hash: 'f' * 64),
        ),
        isNull,
      );
      expect(teammateOf(row, sentHere: false, firstWithId: true), isNull);
    }
  });

  group('a head at the very start, with no hash to confirm it', () {
    const row =
        '[m0abc124 from Builder03-c484 · Claude Code · MacbookPro · FYI]\nOn it.';
    test('a teammate, by its form alone', () {
      for (final answer in [null, const DeliveredAnswer()]) {
        final teammate = teammateOf(
          row,
          sentHere: false,
          firstWithId: true,
          answer: answer,
        )!;
        expect(teammate.name, 'Builder03');
        expect(teammate.about, 'Claude Code · MacbookPro');
        expect(teammate.fyi, isTrue);
        expect(teammate.words, 'On it.');
      }
    });
    test('the person\'s when this phone sent it, a later row has its id, it went to another agent, or the computer is older', () {
      expect(teammateOf(row, sentHere: true, firstWithId: true), isNull);
      expect(teammateOf(row, sentHere: false, firstWithId: false), isNull);
      expect(
        teammateOf(
          row,
          sentHere: false,
          firstWithId: true,
          answer: const DeliveredAnswer(others: {'m0abc124'}),
        ),
        isNull,
      );
      expect(
        teammateOf(row, sentHere: false, firstWithId: true, older: true),
        isNull,
      );
    });
    test('the person\'s when it is not exactly the form', () {
      for (final other in [
        'Look: [m0abc124 from Builder03 · Claude Code · MacbookPro]\nOn it.',
        '[m0abc124 from Builder03 · Claude Code]\nOn it.',
        '[m0abc124 from Builder03 · Claude Code · MacbookPro] and more\nOn it.',
        '[m0abc124 from Builder03 · Claude Code · MacbookPro]',
        '[m0abc124 from Builder03 · Claude Code · MacbookPro]\n   ',
      ]) {
        expect(
          teammateOf(other, sentHere: false, firstWithId: true),
          isNull,
          reason: other,
        );
      }
    });
  });

  test('reads what the computer answers, and nothing it does not', () {
    final answer = DeliveredAnswer.fromJson({
      'messages': [
        {
          'id': 'm0abc123',
          'head': head,
          'from': 'made-up-lead',
          'fyi': true,
          'typed': typedOnComputer,
        },
        {'id': 'm0abc125', 'head': head, 'from': 'made-up-lead', 'fyi': false},
        {'id': 'm0abc126', 'head': 7},
        'not a message',
      ],
      'others': ['m0abc127', 3],
    });
    expect(answer.named.keys, ['m0abc123', 'm0abc125']);
    expect(answer.named['m0abc123']!.fyi, isTrue);
    expect(answer.named['m0abc125']!.typed, isNull);
    expect(answer.others, {'m0abc127'});
  });
}
