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
      final teammate = teammateOf(row, firstWithId: true, answer: named())!;
      expect(teammate.name, 'made-up-lead');
      expect(teammate.account, isNull);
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
        teammateOf(row, firstWithId: true, answer: named(hash: 'f' * 64)),
        isNull,
      );
      expect(teammateOf(row, firstWithId: true), isNull);
    }
  });

  // Builder09 and Leader01: anybody can type a head with a real id, so only the row's own hash proves it Harness's.
  group('only its own hash makes a row a teammate\'s', () {
    const row =
        '[m0abc124 from Builder03-c484 · Claude Code · MacbookPro · FYI]\nOn it.';
    DeliveredAnswer answer({String? typed, Set<String> others = const {}}) =>
        DeliveredAnswer(
          named: {
            'm0abc124': Delivered(
              head: row.split('\n').first,
              from: 'Builder03-c484',
              fyi: true,
              typed: typed,
            ),
          },
          others: others,
        );

    test('its hash: a teammate\'s', () {
      final teammate = teammateOf(
        row,
        firstWithId: true,
        answer: answer(typed: typedHash(row)),
      )!;
      expect(teammate.name, 'Builder03');
      expect(teammate.account, isNull);
      expect(teammate.words, 'On it.');
      // Its selection menu's line: the head's own words, its FYI left out.
      expect(teammate.about, 'Builder03-c484 · Claude Code · MacbookPro');
    });
    // Builder09: a sender of another account in a shared tab says so, right after its name in the computer's head.
    test('another account\'s sender keeps its account, read after its name, whatever the names hold', () {
      Teammate? of(String head, String from) {
        final row = '$head\nOn it.';
        return teammateOf(
          row,
          firstWithId: true,
          answer: DeliveredAnswer(
            named: {
              'm0abc124': Delivered(
                head: head,
                from: from,
                fyi: false,
                typed: typedHash(row),
              ),
            },
          ),
        );
      }

      expect(
        of(
          "[m0abc124 from Leader01-ca61 · Bob's account · Claude Code · studio]",
          'Leader01-ca61',
        )!.account,
        "Bob's account",
      );
      expect(
        of(
          '[m0abc124 from Leader01-ca61 · Claude Code · studio]',
          'Leader01-ca61',
        )!.account,
        isNull,
      );
      // A name with the separator in it never hides the account: all of it up to its end stands.
      expect(
        of(
          "[m0abc124 from Leader01-ca61 · Mine · Bob's account · Claude Code · studio · FYI]",
          'Leader01-ca61',
        )!.account,
        "Mine · Bob's account",
      );
      expect(
        of(
          "[m0abc124 from Leader01-ca61 · Bob's account · Claude Code · studio]",
          'Leader01-ca61',
        )!.about,
        "Leader01-ca61 · Bob's account · Claude Code · studio",
      );
    });
    test('a head alone, the computer saying nothing of it: the person\'s', () {
      for (final told in [const DeliveredAnswer(), null]) {
        expect(teammateOf(row, firstWithId: true, answer: told), isNull);
      }
    });
    test('a message with no hash, the hook having taken it: the person\'s', () {
      expect(teammateOf(row, firstWithId: true, answer: answer()), isNull);
    });
    test(
      'an id the computer knows as another agent\'s says no, whatever else',
      () {
        expect(
          teammateOf(
            row,
            firstWithId: true,
            answer: answer(typed: typedHash(row), others: {'m0abc124'}),
          ),
          isNull,
        );
      },
    );
    test('the person\'s when a row before has its id: a message sent back', () {
      final told = answer(typed: typedHash(row));
      expect(teammateOf(row, firstWithId: false, answer: told), isNull);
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
