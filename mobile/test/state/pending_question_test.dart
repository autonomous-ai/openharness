// The phone shaping a `commander_question` frame: an ordinary question keeps
// its words, and an engine's own dialog is a wait with no words that shows the
// line its daemon sent (#5694).
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

import '../support/cli_dialog_lines.dart';

PendingQuestion? shape(Map<String, dynamic> payload) =>
    PendingQuestion.fromPayload(
      machineId: 'm1',
      agentId: 'a1',
      payload: payload,
      now: DateTime(2026),
    );

Map<String, dynamic> dialogFrame(String kind, [Object? line = _noLine]) => {
  'requestId': 'd_$kind',
  'questions': <dynamic>[],
  'dialog': kind,
  if (!identical(line, _noLine)) 'line': line,
};

const _noLine = Object();

void main() {
  group('a command\'s card (#6150)', () {
    test(
      'keeps whether the computer holds it whole, and the question as sent',
      () {
        final asked = shape(permissionFrame(_approve))!;
        expect(asked.card!.whole, isTrue);
        expect(asked.card!.asked, _approve);
        expect(
          shape(permissionFrame(_approve, whole: false))!.card!.whole,
          isFalse,
        );
      },
    );

    test('a computer before 0.7.91, a permission with no command and a question have none', () {
      expect(
        shape(permissionFrame(_approve, command: null, whole: null))!.card,
        isNull,
      );
      expect(shape(permissionFrame(_approve, whole: null))!.card, isNull);
      expect(
        shape({
          'requestId': 'q_2',
          'questions': [_approve],
        })!.card,
        isNull,
      );
    });

    test('a row the computer keeps for itself is not answered here', () {
      expect(CommandCard.answersHere('No'), isTrue);
      expect(CommandCard.answersHere('Yes (answer on the computer)'), isFalse);
    });

    test('a reconnect\'s re-announce keeps it', () {
      final asked = shape(permissionFrame(_approve, whole: false))!;
      expect(asked.withSince(DateTime(2027)).card, same(asked.card));
    });
  });

  group('a question is the same one by its id and what it asks', () {
    test('said again as it was, or later, it is the same', () {
      final asked = shape(permissionFrame(_approve))!;
      expect(shape(permissionFrame(_approve))!.fingerprint, asked.fingerprint);
      expect(asked.withSince(DateTime(2027)).fingerprint, asked.fingerprint);
    });

    test('under the same id, other words for an answer make it another', () {
      final asked = shape(permissionFrame(_approve))!;
      final reworded = shape(
        permissionFrame({
          ..._approve,
          'options': ['Yes', 'Yes, and always allow access to build/', 'No'],
        }),
      )!;
      expect(reworded.requestId, asked.requestId);
      expect(reworded.fingerprint, isNot(asked.fingerprint));
    });

    test('under the same id, its words, its card or what its answer names '
        'make it another', () {
      final asked = shape(permissionFrame(_approve))!;
      for (final (why, frame) in [
        ('words', permissionFrame({..._approve, 'q': 'Approve Bash: rm -rf'})),
        (
          'answers in another order',
          permissionFrame({
            ..._approve,
            'options': [...(_approve['options'] as List).reversed],
          }),
        ),
        ('whole', permissionFrame(_approve, whole: false)),
        (
          'what the answer names back',
          permissionFrame({..._approve, 'description': 'Deletes build'}),
        ),
        ('id', {...permissionFrame(_approve), 'requestId': 'q_2'}),
      ]) {
        expect(
          shape(frame)!.fingerprint,
          isNot(asked.fingerprint),
          reason: why,
        );
      }
    });
  });

  test('each kind shows the line its daemon sent (#5694)', () {
    final lines = cliDialogLines();
    expect(lines, hasLength(23));
    for (final MapEntry(key: kind, value: line) in lines.entries) {
      final dialog = shape(dialogFrame(kind, line))!;
      expect(dialog.dialog, kind);
      expect(dialog.line, line, reason: kind);
      // A reconnect's re-announce keeps the clock, the kind and the line.
      expect(dialog.withSince(DateTime(2027)).line, line, reason: kind);
    }
  });

  test('a daemon from before #5694 sends no line: Needs you', () {
    for (final kind in cliDialogLines().keys) {
      expect(shape(dialogFrame(kind))!.line, 'Needs you', reason: kind);
    }
  });

  test('the line sent wins, for a kind this window knows or not', () {
    expect(shape(dialogFrame('trust', 'Trust it?'))!.line, 'Trust it?');
    // A kind a newer daemon knows and this phone does not: its line, no release.
    expect(
      shape(dialogFrame('later', 'Do the new thing?'))!.line,
      'Do the new thing?',
    );
  });

  test('a line is kept only as 1 to 80 characters of a string, trimmed', () {
    expect(shape(dialogFrame('sign_in', '  Sign in  '))!.line, 'Sign in');
    expect(shape(dialogFrame('sign_in', 'x' * 80))!.line, 'x' * 80);
    // Counted by code point: 80 emoji are 160 UTF-16 units and still fit.
    expect(shape(dialogFrame('sign_in', '😀' * 80))!.line, '😀' * 80);
    for (final bad in <Object?>[
      '',
      '   ',
      'x' * 81,
      42,
      null,
      ['Sign in'],
    ]) {
      expect(
        shape(dialogFrame('sign_in', bad))!.line,
        'Needs you',
        reason: '$bad',
      );
    }
  });

  test('a dialog is a wait with no words', () {
    final dialog = shape(dialogFrame('account', 'Choose a Claude account'))!;
    expect(dialog.prompt, '');
    expect(dialog.answerKey, '');
    expect(dialog.options, isEmpty);
    expect(dialog.multi, isFalse);
  });

  test('a dialog code the daemon would never send is no wait', () {
    for (final payload in <Map<String, dynamic>>[
      {'questions': <dynamic>[], 'dialog': 'account'},
      {'requestId': 'd_1', 'questions': <dynamic>[], 'dialog': ''},
      {'requestId': 'd_1', 'questions': <dynamic>[], 'dialog': 'Not a code'},
      {'requestId': 'd_1', 'questions': <dynamic>[], 'dialog': 'a' * 33},
      {'requestId': 'd_1', 'questions': <dynamic>[]},
    ]) {
      expect(shape(payload), isNull, reason: '$payload');
    }
  });

  test('a question is unchanged', () {
    final question = shape({
      'requestId': 'q_1',
      'questions': [
        {
          'q': 'Which colour theme do you want?',
          'options': ['Blue', 'Red'],
        },
      ],
    })!;
    expect(question.dialog, isNull);
    expect(question.prompt, 'Which colour theme do you want?');
    expect(question.line, question.prompt);
    expect(question.options, ['Blue', 'Red']);
  });

  // An answer goes by the computer when its question is the one on the screen.
  group('a tap answers by the computer', () {
    PendingQuestion asked(String words) => shape({
      'requestId': 'q_cache',
      'questions': [
        {
          'key': words,
          'q': words,
          'options': ['Yes', 'No'],
          'multi': false,
        },
      ],
    })!;
    QuestionPaneView read(String words) => QuestionPaneView(
      question: words,
      rows: const [
        QuestionPaneRow(number: '1', label: 'Yes', checked: false),
        QuestionPaneRow(number: '2', label: 'No', checked: false),
      ],
      multi: false,
      enterSubmits: false,
      partial: false,
    );

    test('the same words and answers', () {
      expect(
        asked('Use the cache?').isAnsweredBy(read('Use the cache?')),
        isTrue,
      );
    });

    test('not by the answers alone, with no words read off the screen', () {
      expect(asked('Use the cache?').isAnsweredBy(read('')), isFalse);
      expect(asked('Use the cache?').isAnsweredBy(read('  ')), isFalse);
    });
  });
}

final _approve = <String, dynamic>{
  'key': 'Approve Bash: rm -rf build',
  'q': 'Approve Bash: rm -rf build',
  'options': ['Yes', "Yes, and don't ask again for rm commands", 'No'],
  'multi': false,
};

Map<String, dynamic> permissionFrame(
  Map<String, dynamic> asked, {
  Object? command = 'rm -rf build',
  Object? whole = true,
}) => {
  'requestId': 'q_1',
  'questions': [asked],
  'permission': {
    'dialog': 'Bash command',
    'resolution': 'desktop',
    'command': ?command,
    'whole': ?whole,
  },
};
