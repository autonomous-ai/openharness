import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';

import '../phone_edge/edge_fixture.dart';
import 'chat_fixture.dart';

/// All that Markdown draws in a chat, and a tool.
final _events = [
  chatEvent('user_message', {'content': 'some words of mine'}),
  chatEvent('tool_start', {
    'id': 'tool',
    'tool': 'Bash',
    'input': {'command': 'run the tests'},
  }),
  chatEvent('tool_end', {'id': 'tool', 'result': 'ok'}),
  answer(
    '## A heading of it\n\n'
    'Some words of the answer\n\n'
    '[a link to it](https://example.com)\n\n'
    '~~some struck words~~\n\n'
    '> some quoted words\n\n'
    '- a point of it\n\n'
    '`some code in a line`\n\n'
    '```\nsome code of its own\n```\n\n'
    '| a head | b head |\n|---|---|\n| a cell | b cell |\n\n'
    '---',
  ),
];

/// The chat has the app's look on the terminal's page, whose own stays dark in a light app (#6151).
void main() {
  /// The conversation, a question under it and the message box, on the terminal's page.
  Future<void> open(WidgetTester tester, AppearancePrefs prefs) async {
    setPhone(tester, largePhone);
    final conversation = ChatConversation(
      read: (_) async => (events: _events, hasMore: false, oldestCursor: null),
    );
    await conversation.open();
    await tester.pumpWidget(
      lookApp(
        lookStore(prefs),
        TerminalLook(
          child: AppLook(
            applies: true,
            child: Scaffold(
              body: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(
                    child: ChatTranscriptView(
                      conversation: conversation,
                      question: questionOf('Do you want to go on?'),
                      onAnswer: (_, _) {},
                    ),
                  ),
                  ChatComposer(
                    onSend: (_) async => true,
                    working: false,
                    model: 'Claude Opus',
                    agent: composerAgent(),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    await frames(tester);
  }

  final box = find.byType(ChatComposer);
  final conversation = find.byType(ChatTranscriptView);
  final field = find.descendant(of: box, matching: find.byType(EditableText));

  for (final MapEntry(key: look, value: (prefs, phone)) in looks.entries) {
    testWidgets('$look: what is typed and what is said can be read, and the '
        "keyboard is the app's", (tester) async {
      tester.platformDispatcher.platformBrightnessTestValue = phone;
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      await open(tester, prefs);
      await tester.enterText(field, 'half a tho');
      await frames(tester);

      await expectReadable(tester, wordsIn(box));
      final said = wordsIn(conversation);
      expect(said.hitTestable(), findsNWidgets(said.evaluate().length));
      await expectReadable(tester, said);
      expect(
        tester.widget<EditableText>(field).keyboardAppearance,
        AppTheme.brightness.value,
      );
      // A sheet from the chat follows the app's theme from above the whole page.
      expect(
        TerminalLook.outside(tester.element(field)),
        tester.element(find.byType(TerminalLook)),
      );
    });
  }

  testWidgets('in a light app a quote, a table, a rule and the lines of a link '
      'and of struck words are as on the same palette from App colors', (
    tester,
  ) async {
    /// The line under or through [words], which is their own colour or one that comes with the page.
    Color? line(String words) => tester
        .widget<EditableText>(
          find.byWidgetPredicate(
            (widget) =>
                widget is EditableText && widget.controller.text == words,
          ),
        )
        .style
        .decorationColor;
    ({List<Decoration> grounds, TableBorder? table, Color? link, Color? struck})
    drawn() => (
      // The quote's, the code's and the rule's.
      grounds: [
        for (final box in tester.widgetList<DecoratedBox>(
          find.descendant(
            of: find.byType(MarkdownBody),
            matching: find.byType(DecoratedBox),
          ),
        ))
          box.decoration,
      ],
      table: tester.widget<Table>(find.byType(Table)).border,
      link: line('a link to it'),
      struck: line('some struck words'),
    );

    await open(tester, const AppearancePrefs(palette: HarnessPalette.paper));
    final paper = drawn();
    expect(paper.grounds, hasLength(greaterThanOrEqualTo(3)));
    await tester.pumpWidget(const SizedBox());

    await open(tester, themeLight);
    final light = drawn();
    expect(light.grounds, paper.grounds);
    expect(light.table, paper.table);
    expect(light.link, paper.link);
    expect(light.struck, paper.struck);
  });
}
