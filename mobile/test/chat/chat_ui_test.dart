import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_attach_sheet.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';

Map<String, dynamic> _event(String type, Map<String, dynamic> payload) => {
  'type': type,
  'payload': payload,
};

/// Chat UI as somebody uses it: turned on in Settings, read, answered and written to.
void main() {
  setUpAll(
    () => PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    ),
  );
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  testWidgets('Settings ▸ Chat UI opens every agent as chat', (tester) async {
    setPhone(tester, largePhone);
    final app = edgeApp();
    app.currentUser = const CurrentUserProfile(
      id: 'u',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    );
    await tester.pumpWidget(phoneApp(SettingsPage(notifier: app, large: true)));
    await frames(tester);
    expect(chatViewStore.showsChat('m', 'a'), isFalse);

    await tapInView(tester, find.text('Open agents in Chat UI'));
    await frames(tester);

    expect(chatViewStore.chatByDefault, isTrue);
    expect(chatViewStore.showsChat('m', 'a'), isTrue);
    expect(tester.widget<Switch>(find.byType(Switch).last).value, isTrue);

    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  });

  testWidgets(
    'the conversation reads as chat, and a dialog is answered with a tap',
    (tester) async {
      setPhone(tester, largePhone);
      final conversation = ChatConversation(
        read: (_) async => (
          events: [
            _event('user_message', {'content': 'Deploy it'}),
            _event('text_delta', {'content': 'Deploying **now**.'}),
            _event('tool_start', {
              'id': 't1',
              'tool': 'Bash',
              'input': {'command': 'make deploy'},
            }),
          ],
          hasMore: false,
          oldestCursor: null,
        ),
      );
      await conversation.open();
      const question = QuestionPaneView(
        question: 'Do you want to proceed?',
        rows: [
          QuestionPaneRow(number: '1', label: 'Yes', checked: false),
          QuestionPaneRow(number: '2', label: 'No', checked: false),
        ],
        multi: false,
        enterSubmits: false,
        partial: false,
      );
      String? pressed;
      await tester.pumpWidget(
        phoneApp(
          ChatTranscriptView(
            conversation: conversation,
            question: question,
            onAnswer: (view, number) => pressed = number,
          ),
        ),
      );
      await frames(tester);

      expect(find.text('Deploy it'), findsOneWidget);
      expect(
        find.textContaining('Deploying', findRichText: true),
        findsOneWidget,
      );
      expect(find.text('Bash'), findsOneWidget);
      expect(find.text('make deploy'), findsOneWidget);
      expect(find.text('Do you want to proceed?'), findsOneWidget);

      await tester.tap(find.text('1. Yes'));
      expect(pressed, '1');
      expect(find.byType(TypingDots), findsNothing);

      conversation.ingest('turn_started', {'userMessage': 'Deploy it'});
      await tester.pump();
      expect(find.textContaining('Working'), findsOneWidget);
      expect(find.byType(TypingDots), findsOneWidget);

      conversation.ingest('turn_ended', {});
      await tester.pump();
      expect(find.byType(TypingDots), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'the composer sends what is typed, and Stop shows while the agent works',
    (tester) async {
      setPhone(tester, largePhone);
      final sent = <String>[];
      var stopped = 0, attached = 0, models = 0;
      Widget composer({required bool working}) => phoneApp(
        Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: ChatComposer(
              working: working,
              onSend: (text) async {
                sent.add(text);
                return true;
              },
              onStop: () => stopped++,
              onAttach: () => attached++,
              onModel: () => models++,
              model: 'Claude Opus 5.5 · Medium',
            ),
          ),
        ),
      );
      await tester.pumpWidget(composer(working: false));
      // The card's controls: attach, and the agent's model, which opens its Model sheet.
      await tester.tap(find.byTooltip('Attach'));
      await tester.tap(find.text('Claude Opus 5.5 · Medium'));
      expect((attached, models), (1, 1));
      // The chip is as wide as its words and starts at the row's left, beside `+`: never centred in the row.
      final chip = tester.getRect(
        find
            .ancestor(
              of: find.text('Claude Opus 5.5 · Medium'),
              matching: find.byType(InkWell),
            )
            .first,
      );
      final attach = tester.getRect(find.byTooltip('Attach'));
      expect(chip.left - attach.right, lessThan(20));
      expect(
        chip.width,
        closeTo(
          tester.getSize(find.text('Claude Opus 5.5 · Medium')).width + 24,
          1,
        ),
      );

      await tester.enterText(find.byType(TextField), 'run the tests');
      await tester.pump();
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();

      expect(sent, ['run the tests']);
      expect(
        find.text('run the tests'),
        findsNothing,
        reason: 'cleared once sent',
      );

      await tester.pumpWidget(composer(working: true));
      await tester.tap(find.byTooltip('Stop'));
      expect(stopped, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a composer with no Stop keeps Send in its place while the agent works',
    (tester) async {
      setPhone(tester, largePhone);
      final sent = <String>[];
      await tester.pumpWidget(
        phoneApp(
          Scaffold(
            body: Align(
              alignment: Alignment.bottomCenter,
              child: ChatComposer(
                working: true,
                onSend: (text) async {
                  sent.add(text);
                  return true;
                },
              ),
            ),
          ),
        ),
      );

      expect(find.byTooltip('Stop'), findsNothing);
      expect(find.byTooltip('Send'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'look at the logs');
      await tester.pump();
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();
      expect(sent, ['look at the logs']);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a read-only question shows the question and Answer in terminal, never its answers',
    (tester) async {
      setPhone(tester, largePhone);
      final conversation = ChatConversation(
        read: (_) async => (
          events: const <Map<String, dynamic>>[],
          hasMore: false,
          oldestCursor: null,
        ),
      );
      await conversation.open();
      const question = QuestionPaneView(
        question: 'Do you want to proceed?',
        rows: [
          QuestionPaneRow(number: '1', label: 'Yes', checked: false),
          QuestionPaneRow(number: '2', label: 'No', checked: false),
        ],
        multi: false,
        enterSubmits: false,
        partial: false,
      );
      var inTerminal = 0;
      await tester.pumpWidget(
        phoneApp(
          ChatTranscriptView(
            conversation: conversation,
            question: question,
            questionReadOnly: true,
            onAnswer: (_, _) => fail('a read-only question is never answered'),
            onAnswerInTerminal: () => inTerminal++,
          ),
        ),
      );
      await frames(tester);

      expect(find.text('Do you want to proceed?'), findsOneWidget);
      expect(find.text('1. Yes'), findsNothing);
      expect(find.text('2. No'), findsNothing);
      await tester.tap(find.text('Answer in terminal'));
      expect(inTerminal, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    "a chat the owner's Harness cannot give says to update it, with no Retry",
    (tester) async {
      setPhone(tester, largePhone);
      var reads = 0;
      final conversation = ChatConversation(
        read: (_) async {
          reads++;
          throw const ChatUnavailable();
        },
      );
      await conversation.open();
      expect(conversation.load, ChatLoad.unavailable);
      await tester.pumpWidget(
        phoneApp(ChatTranscriptView(conversation: conversation)),
      );
      await frames(tester);

      expect(
        find.text("Update Harness on the owner's computer"),
        findsOneWidget,
      );
      expect(find.byType(ChatNotice), findsOneWidget);
      expect(find.text('Retry'), findsNothing);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(reads, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('+ offers the ways in on one card, and a pick closes it first', (
    tester,
  ) async {
    setPhone(tester, largePhone);
    final picked = <String>[];
    await tester.pumpWidget(
      phoneApp(
        Builder(
          builder: (context) => TextButton(
            onPressed: () => showChatAttachSheet(context, [
              (
                icon: Icons.image,
                title: 'Photos',
                detail: null,
                onTap: () => picked.add('photos'),
              ),
              (
                icon: Icons.attach_file,
                title: 'Files',
                detail: 'PDF, text, code…',
                onTap: () => picked.add('files'),
              ),
            ]),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await frames(tester);
    expect(find.text('Photos'), findsOneWidget);
    expect(find.text('PDF, text, code…'), findsOneWidget);

    await tester.tap(find.text('Files'));
    await frames(tester);
    expect(picked, ['files']);
    expect(find.text('Photos'), findsNothing, reason: 'the sheet went first');
  });
}
