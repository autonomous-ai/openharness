import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

import 'chat_fixture.dart';

/// Claude Code's question card as a person meets it since 2.1.339 (#6161), read off #6158's real screens.
QuestionPaneView _screen(String name) => parseQuestionLines([
  for (final line
      in File('../cli/src/engines/claude/__fixtures__/$name.txt')
          .readAsStringSync()
          .replaceAll(
            RegExp(
              '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
            ),
            '',
          )
          .split('\n'))
    line.trimRight(),
], QuestionEngine.claude)!;

void main() {
  testWidgets('a question\'s card is its words and answers, no tab names', (
    tester,
  ) async {
    await openChat(
      tester,
      events: const [],
      question: _screen('ask-second-2.1.357-80x24'),
    );
    expect(find.text('Milk or lemon?'), findsOneWidget);
    expect(find.textContaining('Ask'), findsNothing);
    expect(find.textContaining('Submit'), findsNothing);
    await tester.tap(find.text('2. Lemon'));
    expect(tester.state<ChatPageState>(find.byType(ChatPage)).pressed, ['2']);
  });

  testWidgets('the Submit tab\'s card, every question answered, sends them', (
    tester,
  ) async {
    await openChat(
      tester,
      events: const [],
      question: _screen('ask-submit-2.1.357-80x24'),
    );
    expect(find.textContaining('Drink:'), findsOneWidget);
    expect(find.text('Answer in terminal'), findsNothing);
    await tester.tap(find.text('1. Submit answers'));
    expect(tester.state<ChatPageState>(find.byType(ChatPage)).pressed, ['1']);
  });

  testWidgets(
    'the Submit tab\'s card, a question unanswered, is answered in the terminal',
    (tester) async {
      await openChat(
        tester,
        events: const [],
        question: _screen('gap-at-submit-2.1.357-80x24'),
      );
      expect(find.text('Not the whole question'), findsOneWidget);
      expect(find.text('1. Submit answers'), findsNothing);
      await tester.tap(find.text('Answer in terminal'));
      expect(tester.state<ChatPageState>(find.byType(ChatPage)).inTerminal, 1);
    },
  );
}
