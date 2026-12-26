import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import 'chat_fixture.dart';

/// Claude Code's own captures at the widths the phones' terminals take (#6254).
const _captures = '../cli/src/engines/claude/__fixtures__';
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

QuestionPaneView _read(String name, int columns) => parseQuestionLines(
  [
    for (final line in File(
      '$_captures/$name.txt',
    ).readAsStringSync().replaceAll(_escapes, '').split('\n'))
      line.trimRight(),
  ],
  QuestionEngine.claude,
  columns: columns,
)!;

/// iPhone 16 (6.1 inch), whose terminal takes 42 columns, and iPhone 16 Pro Max (6.9 inch), 48.
const Phone _phone61 = (
  size: Size(393, 852),
  top: 59,
  bottom: 34,
  keyboard: 336,
);
const Phone _phone69 = (
  size: Size(440, 956),
  top: 62,
  bottom: 34,
  keyboard: 346,
);

const _second = 'Plant the tomatoes along the south wall, next to the old shed';
const _answers = ['In the greenhouse', _second, 'In pots by the door'];

/// The computer's word of the question, as Claude Code's hook gives it.
PendingQuestion _asked(
  List<String> options, {
  String prompt = 'Where should the tomatoes go this spring?',
}) => PendingQuestion(
  machineId: 'm',
  agentId: 'a',
  requestId: 'q',
  answerKey: 'Beds',
  prompt: prompt,
  options: options,
  multi: false,
  since: DateTime(2026, 12, 25),
);

Finder _answer(String label) =>
    find.widgetWithText(OutlinedButton, label).hitTestable();

void main() {
  setUpAll(loadRealFonts);

  for (final (name, columns, phone, cut) in [
    ('ask-tworow-2.1.358-42x39', 42, _phone61, 'Plant the tomatoes along the'),
    (
      'ask-tworow-2.1.358-48x45',
      48,
      _phone69,
      'Plant the tomatoes along the south',
    ),
    (
      'ask-tworow-nodesc-2.1.358-42x39',
      42,
      _phone61,
      'Plant the tomatoes along the',
    ),
  ]) {
    group(name, () {
      testWidgets('the computer\'s words show an answer of two rows whole', (
        tester,
      ) async {
        final chat = await openChat(
          tester,
          question: _read(name, columns),
          asked: _asked(_answers),
          phone: phone,
        );
        expect(_answer('2. $_second'), findsOneWidget);
        expect(find.textContaining('…'), findsNothing);
        await tester.tap(_answer('2. $_second'));
        expect(chat.page.pressed, ['2']);
        await chat.close();
      });

      for (final (without, asked) in [
        ('no words of the computer', null),
        ('the words of another question', _asked(['Yes', 'No', 'Maybe'])),
        (
          'words that differ',
          _asked([
            'In the greenhouse',
            'Plant the beans along the south wall',
            'In pots by the door',
          ]),
        ),
        // The computer's own read of the screen, where the hook's words aren't matched to it, is cut as the screen's.
        (
          'words cut as the screen\'s',
          _asked(['In the greenhouse', cut, 'In pots by the door']),
        ),
        // A question asked after it, still on the computer's word a moment after the screen moved on.
        (
          'the words of the question before',
          _asked([
            'In the greenhouse',
            '$cut north fence',
            'In pots by the door',
          ], prompt: 'Where should the beans go?'),
        ),
      ]) {
        testWidgets('with $without, the screen\'s cut answer ends in "…", and '
            'is pressed by its number', (tester) async {
          final chat = await openChat(
            tester,
            question: _read(name, columns),
            asked: asked,
            phone: phone,
          );
          expect(_answer('1. In the greenhouse'), findsOneWidget);
          expect(_answer('2. $cut…'), findsOneWidget);
          expect(_answer('3. In pots by the door'), findsOneWidget);
          await tester.tap(_answer('2. $cut…'));
          expect(chat.page.pressed, ['2']);
          await chat.close();
        });
      }
    });
  }

  for (final (words, asked) in [
    ('without the computer\'s words', null),
    (
      'with the computer\'s words cut the same',
      _asked(['Plant along the', 'Plant along the'], prompt: 'Which one?'),
    ),
  ]) {
    testWidgets('two cut answers that read alike are answered in the terminal, '
        '$words', (tester) async {
      final chat = await openChat(
        tester,
        question: QuestionPaneView(
          question: 'Which one?',
          rows: const [
            QuestionPaneRow(
              number: '1',
              label: 'Plant along the',
              checked: false,
              cut: true,
            ),
            QuestionPaneRow(
              number: '2',
              label: 'Plant along the',
              checked: false,
              cut: true,
            ),
          ],
          multi: false,
          enterSubmits: false,
          partial: false,
        ),
        asked: asked,
        phone: _phone61,
      );
      expect(find.byType(OutlinedButton), findsNothing);
      expect(find.text('Answer in terminal'), findsOneWidget);
      expect(find.text('Which one?'), findsOneWidget);
      await chat.close();
    });
  }

  for (final (name, columns, phone) in [
    ('ticks-asked-2.1.358-42x39', 42, _phone61),
    ('ticks-asked-2.1.358-48x45', 48, _phone69),
  ]) {
    testWidgets('$name: a question with boxes to tick shows its words, and '
        'Answer in terminal', (tester) async {
      final chat = await openChat(
        tester,
        question: _read(name, columns),
        phone: phone,
      );
      expect(
        find.text('Which toppings should the pizza page offer?'),
        findsOneWidget,
      );
      expect(find.text('Needs you'), findsNothing);
      expect(find.text('Answer in terminal'), findsOneWidget);
      expect(find.byType(OutlinedButton), findsNothing);
      await chat.close();
    });
  }

  testWidgets('where the screen can\'t be read, the card says the computer\'s '
      'question', (tester) async {
    final chat = await openChat(
      tester,
      asked: _asked(_answers),
      needsYou: true,
      phone: _phone61,
    );
    expect(
      find.text('Where should the tomatoes go this spring?'),
      findsOneWidget,
    );
    expect(find.text('Needs you'), findsNothing);
    expect(find.text('Answer in terminal'), findsOneWidget);
    await chat.close();
  });

  testWidgets('where the computer has only its own line, no question, the '
      'card says Needs you', (tester) async {
    final chat = await openChat(
      tester,
      asked: PendingQuestion(
        machineId: 'm',
        agentId: 'a',
        requestId: 'q',
        answerKey: '',
        prompt: '',
        options: const [],
        multi: false,
        since: DateTime(2026, 12, 25),
        dialog: 'cut',
        dialogLine: 'Answer on the computer',
      ),
      needsYou: true,
      phone: _phone61,
    );
    expect(find.text('Needs you'), findsOneWidget);
    expect(find.text('Answer on the computer'), findsNothing);
    expect(find.text('Answer in terminal'), findsOneWidget);
    await chat.close();
  });

  testWidgets('a question whose last answer is "No, …" takes no other '
      'question\'s words', (tester) async {
    final chat = await openChat(
      tester,
      question: QuestionPaneView(
        question: 'Which database for the old tests?',
        rows: const [
          QuestionPaneRow(
            number: '1',
            label: 'Yes, use the staging database for the',
            checked: false,
            cut: true,
          ),
          QuestionPaneRow(
            number: '2',
            label: 'No, keep the old one',
            checked: false,
          ),
        ],
        multi: false,
        enterSubmits: false,
        partial: false,
      ),
      asked: _asked([
        'Yes, use the staging database for the integration tests',
        'No, keep the old one',
      ], prompt: 'Which database for the new tests?'),
      phone: _phone61,
    );
    expect(
      _answer('1. Yes, use the staging database for the…'),
      findsOneWidget,
    );
    expect(find.textContaining('integration'), findsNothing);
    await chat.close();
  });
}
