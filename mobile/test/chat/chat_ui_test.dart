import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_attach_sheet.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/widgets/terminal_panel.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_fixture.dart';

Map<String, dynamic> _event(String type, Map<String, dynamic> payload) => {
  'type': type,
  'payload': payload,
};

const _refused =
    'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send '
    'the message again.';

/// The longest line over the mic: a refusal's words (`messageHoldText`, cli/src/lib/messageHolds.ts), then the picture's.
const _longest =
    'Claude Code is searching its prompt history (ctrl+r), where Enter would send an earlier prompt. '
    'Close it with ctrl+c in its terminal, then send the message again. '
    "The picture may still be in the agent's prompt. Check before adding it again.";

/// A computer whose line stays up while its Harness stops and starts.
class _Conn extends EdgeConn {
  _Conn()
    : super({
        'agents_list': {
          'agents': [agentJson('a', sessionId: 'session-a')],
        },
        'session_get': {'events': <Object>[], 'hasMore': false},
      }) {
    (capabilities['features']! as Map)['messageOutcome'] = true;
  }

  @override
  bool get isReady => true;

  /// Set, the agent list is answered once it completes.
  Completer<void>? listHeld;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') await listHeld?.future;
    return super.request(type, payload: payload, timeout: timeout);
  }
}

/// The page of agent `a`, whose computer says what became of each message sent from it. The clicks through each ending
/// are in message_outcome_click_through_test.dart.
class _Sending {
  _Sending(this.tester);

  final WidgetTester tester;
  final conn = _Conn();
  final _voice = edgeVoice().voice;
  late final TerminalSession session;

  /// A message can't even be handed to the computer's line.
  bool sendThrows = false;
  late final AppNotifier app = edgeApp(agents: [edgeAgent('a')], conn: conn)
    ..stateOf('m')!.messageOutcomeAvailable = true
    ..syncClock = tester.binding.clock.now;

  final _box = find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(TextField),
  );
  final mic = find.byType(VoiceMicButton);

  String get boxText => tester.widget<TextField>(_box).controller!.text;
  VoiceMicFace get micFace => tester.widget<VoiceMicButton>(mic).face;
  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload,
  ];

  Future<void> open() async {
    setPhone(tester, largePhone);
    await chatViewStore.setChatByDefault(true);
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'claude',
      send: (type, payload) async {
        if (type == 'message' && sendThrows) throw StateError('fixture');
        conn.frames.add((type, payload));
        return true;
      },
      sendBinary: (_) async => true,
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await show();
  }

  Future<void> show() async {
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: _voice,
        ),
        brightness: AppTheme.brightness.value,
      ),
    );
    await frames(tester);
  }

  Future<void> leave() => tester.pumpWidget(const SizedBox());

  Future<void> showsChat(bool chat) async {
    await chatViewStore.setShowsChat('m', 'a', chat);
    await frames(tester);
  }

  Future<void> type(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
  }

  Future<void> send(String text) async {
    await type(text);
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump();
  }

  /// `a`'s last message is refused.
  Future<void> refuse([String words = _refused]) => event('message_outcome', {
    'messageId': messages.last['messageId'],
    'state': 'refused',
    'message': words,
  });

  Future<void> event(String type, Map<String, dynamic> payload) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'payload': payload,
    });
    await frames(tester);
  }

  /// The computer says [engine] runs in `a`'s pane now.
  Future<void> runs(String engine) =>
      event('agent_synced', {'agent': agentJson('a', engine: engine)});

  Future<void> line(ConnectionStatus status) async {
    app.connectionStatusForTest('m', status);
    await frames(tester);
  }

  Future<void> close() async {
    await leave();
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

typedef _Step = Future<void> Function(_Sending sending);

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
      final agent = composerAgent();
      Widget composer({required bool working}) => phoneApp(
        Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: ChatComposer(
              agent: agent,
              working: working,
              onSend: (text) async {
                sent.add(text);
                agent.sent.took('m', 'a', text);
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
                agent: composerAgent(),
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

  testWidgets(
    'a tool spins only while it runs, and is marked by what is known of its end',
    (tester) async {
      Map<String, dynamic> start(String id) =>
          _event('tool_start', {'id': id, 'tool': 'Bash', 'input': 'make $id'});
      final chat = await openChat(
        tester,
        events: [
          _event('user_message', {'content': 'Build it'}),
          start('a'),
        ],
        question: questionOf('Do you want to proceed?'),
      );
      Finder drawn(Finder what) =>
          find.descendant(of: chat.list, matching: what);
      void marks({int runs = 0, int over = 0, int done = 0, int failed = 0}) {
        expect(
          [
            find.byType(CircularProgressIndicator),
            find.byIcon(LucideIcons.dot),
            find.byIcon(LucideIcons.check),
            find.byIcon(LucideIcons.x),
          ].map((mark) => drawn(mark).evaluate().length),
          [runs, over, done, failed],
          reason: 'running, over, done, failed',
        );
      }

      Future<void> hear(List<Map<String, dynamic>> events) async {
        chat.hear(events);
        await frames(tester);
      }

      // Its permission is still asked for.
      expect(find.text('Do you want to proceed?'), findsOneWidget);
      marks(runs: 1);

      await hear([answer('Building.')]);
      marks(over: 1);
      final dot = tester.widget<Icon>(drawn(find.byIcon(LucideIcons.dot)));
      expect((dot.size, dot.color), (14, AppPalette.textSecondary));

      await hear([start('b')]);
      marks(runs: 1, over: 1);
      await hear([start('c')]);
      // The two are one row, which has their marks once it is open.
      await tester.tap(find.text('Ran 2 commands'));
      await frames(tester);
      marks(runs: 1, over: 2);
      await hear([_event('turn_ended', {})]);
      marks(over: 3);

      await hear([
        _event('tool_end', {'id': 'b', 'isError': false}),
        _event('tool_end', {'id': 'c', 'isError': true}),
      ]);
      marks(over: 1, done: 1, failed: 1);
      await chat.close();
    },
  );

  for (final brightness in Brightness.values) {
    testWidgets('a tool says what the agent says of it, on '
        '${brightness.name}', (tester) async {
      setLook(brightness);
      Map<String, dynamic> run(String id, Map<String, dynamic> input) =>
          _event('tool_start', {'id': id, 'tool': 'Bash', 'input': input});
      final chat = await openChat(
        tester,
        events: [
          run('a', {'command': 'ls -la', 'description': 'List it'}),
        ],
        brightness: brightness,
      );
      final says = find.text('List it');
      expect(says, findsOneWidget);
      expect(find.text('Bash'), findsNothing);
      expect(find.text('ls -la'), findsNothing);
      expect(
        tester.widget<Text>(says).style,
        AppType.caption(color: AppPalette.textSecondary),
      );
      await expectReadable(tester, says);

      chat.hear([
        run('b', {'command': 'make'}),
      ]);
      await frames(tester);
      await tester.tap(find.text('Ran 2 commands'));
      await frames(tester);
      expect(find.text('Bash'), findsOneWidget);
      expect(find.text('make'), findsOneWidget);
      await chat.close();
    });
  }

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

  group('a message that waits', () {
    const footer = (id: '1', text: 'Fix the footer', says: true);
    const header = (id: '2', text: 'Fix the header', says: true);
    final waiting = find.text('Waiting');

    /// The agent at work on a first message, with [messages] waiting.
    Future<OpenChat> open(
      WidgetTester tester,
      List<({String id, String text, bool says})> messages, {
      Phone phone = largePhone,
      double textScale = 1,
      Brightness brightness = Brightness.dark,
    }) async {
      final chat = await openChat(
        tester,
        events: [
          _event('user_message', {'content': 'Fix the page'}),
        ],
        phone: phone,
        textScale: textScale,
        brightness: brightness,
      );
      chat.hear([_event('turn_started', {})]);
      chat.page.change(() => chat.page.waiting = messages);
      await frames(tester);
      return chat;
    }

    RenderParagraph drawn(WidgetTester tester, Finder words) =>
        tester.renderObject(
          find.descendant(of: words, matching: find.byType(RichText)),
        );

    testWidgets('stands under Working… in the order sent, each with Waiting, '
        'and over it once read', (tester) async {
      final chat = await open(tester, [footer, header]);
      final working = find.textContaining('Working…');
      double top(Finder of) => tester.getTopLeft(of).dy;
      expect(waiting, findsNWidgets(2));
      final tops = [
        for (final row in [
          find.text('Fix the page'),
          working,
          find.text(footer.text),
          waiting.at(0),
          find.text(header.text),
          waiting.at(1),
        ])
          top(row),
      ];
      expect(tops, [...tops]..sort());
      expect(tester.getRect(waiting.at(1)).bottom, lessThan(chat.end));

      // Under the bubble's right edge.
      final bubble = tester.getRect(
        find
            .ancestor(
              of: find.text(footer.text),
              matching: find.byType(DecoratedBox),
            )
            .first,
      );
      final says = drawn(tester, waiting.at(0));
      final letters = says.getBoxesForSelection(
        const TextSelection(baseOffset: 0, extentOffset: 7),
      );
      expect(
        says.localToGlobal(Offset(letters.last.right, 0)).dx,
        closeTo(bubble.right, 1),
      );
      expect(says.text.style!.fontSize, 13);
      expect(says.text.style!.color, AppPalette.textSecondary);

      chat.hear([
        _event('user_message', {'content': footer.text}),
      ]);
      chat.page.change(() => chat.page.waiting = [header]);
      await frames(tester);
      expect(find.text(footer.text), findsOneWidget);
      expect(top(find.text(footer.text)), lessThan(top(working)));
      expect(waiting, findsOneWidget);
      expect(top(waiting), greaterThan(top(find.text(header.text))));
      await chat.close();
    });

    testWidgets('is one item to a screen reader, told as it comes', (
      tester,
    ) async {
      final semantics = tester.ensureSemantics();
      final chat = await open(tester, [footer, header]);
      for (final (i, message) in [footer, header].indexed) {
        final item = tester.getSemantics(waiting.at(i));
        expect(
          item,
          isSemantics(
            label: 'Waiting',
            value: message.text,
            isLiveRegion: true,
          ),
        );
        expect(tester.getSemantics(find.text(message.text)).id, item.id);
      }
      semantics.dispose();
      await chat.close();
    });

    testWidgets('is whole at text size 3 on the smallest phone', (
      tester,
    ) async {
      const long = (
        id: '1',
        text: 'Fix the footer on the settings page',
        says: true,
      );
      final chat = await open(
        tester,
        [long],
        phone: smallestPhone,
        textScale: 3,
      );
      expect(tester.takeException(), isNull);
      final says = drawn(tester, waiting);
      expect(says.didExceedMaxLines, isFalse);
      for (final part in [
        waiting,
        find
            .ancestor(
              of: find.text(long.text),
              matching: find.byType(DecoratedBox),
            )
            .first,
      ]) {
        final rect = tester.getRect(part);
        expect(rect.left, greaterThanOrEqualTo(0));
        expect(rect.right, lessThanOrEqualTo(smallestPhone.size.width));
        expect(rect.bottom, lessThanOrEqualTo(chat.end));
      }
      await chat.close();
    });

    testWidgets('leaves out how long a stopped turn took, and no other', (
      tester,
    ) async {
      final stopped = find.textContaining('Stopped after');
      final chat = await open(tester, [footer]);
      chat.hear([
        _event('turn_ended', {'aborted': true}),
      ]);
      await frames(tester);
      expect(stopped, findsNothing);
      expect(waiting, findsOneWidget);

      chat.page.change(() => chat.page.waiting = const []);
      await frames(tester);
      expect(stopped, findsOneWidget);

      chat.hear([_event('turn_started', {}), _event('turn_ended', {})]);
      chat.page.change(() => chat.page.waiting = [footer]);
      await frames(tester);
      expect(find.textContaining('Worked for'), findsOneWidget);
      await chat.close();
    });

    testWidgets('has no Waiting while its reason is over the box', (
      tester,
    ) async {
      final chat = await open(tester, [
        (id: footer.id, text: footer.text, says: false),
        header,
      ]);
      expect(find.text(footer.text), findsOneWidget);
      expect(waiting, findsOneWidget);

      chat.page.change(() => chat.page.waiting = [footer, header]);
      await frames(tester);
      expect(waiting, findsNWidgets(2));
      await chat.close();
    });

    for (final brightness in Brightness.values) {
      testWidgets('can be read on ${brightness.name}', (tester) async {
        setLook(brightness);
        final chat = await open(tester, [footer], brightness: brightness);
        await expectReadable(tester, waiting);
        await expectReadable(tester, find.text(footer.text));
        await chat.close();
      });

      testWidgets('and the line on the turn over it has its color on '
          '${brightness.name}', (tester) async {
        setLook(brightness);
        final chat = await open(tester, [footer], brightness: brightness);
        Future<void> says(String words) async {
          await frames(tester);
          final line = find.textContaining(words);
          expect(
            tester.widget<Text>(line).style!.color,
            AppPalette.textSecondary,
          );
          await expectReadable(tester, line);
        }

        await says('Working…');
        expect(
          tester.widget<Text>(waiting).style!.color,
          AppPalette.textSecondary,
        );
        chat.hear([_event('turn_ended', {})]);
        await says('Worked for');
        chat.page.change(() => chat.page.waiting = const []);
        chat.hear([
          _event('turn_started', {}),
          _event('turn_ended', {'aborted': true}),
        ]);
        await says('Stopped after');
        await chat.close();
      });
    }
  });

  group("a long message of the person's", () {
    final more = find.text('Show more'), less = find.text('Show less');
    final long = [for (var i = 0; i < 40; i++) 'line $i of mine'].join('\n');

    RenderEditable drawn(WidgetTester tester, String text) =>
        tester.state<EditableTextState>(find.text(text)).renderEditable;

    /// How many lines of [text] are in sight, a part of one counted.
    double lines(WidgetTester tester, String text) {
      final words = drawn(tester, text);
      return words.size.height / words.preferredLineHeight;
    }

    Map<String, dynamic> said(String text) =>
        _event('user_message', {'content': text});

    for (final (phone, scale) in [
      for (final phone in [smallestPhone, largePhone])
        for (final scale in [1.0, 2.0]) (phone, scale),
      // A letter is 17 wide here: at one of these a line ends within the 3 points a selectable text keeps free.
      for (var width = 360.0; width < 377; width += 2)
        (
          (size: Size(width, 700), top: 20.0, bottom: 0.0, keyboard: 260.0),
          1.0,
        ),
    ]) {
      testWidgets('of 9 lines shows 8 and Show more, of 8 all of them, '
          '${phone.size.width} wide at text size $scale', (tester) async {
        final chat = await openChat(
          tester,
          events: const [],
          phone: phone,
          textScale: scale,
        );
        // Longer by a word each time: its lines break at the bubble's edge.
        const words = ['so', 'the', 'page', 'is', 'a', 'mess', 'fix', 'it'];
        var text = 'Now', before = 0.0;
        chat.hear([said(text)]);
        await tester.pump();
        while (more.evaluate().isEmpty) {
          before = lines(tester, text);
          expect(before, lessThan(8.5), reason: 'it never folds');
          text += ' ${words[text.length % words.length]}';
          chat.hear([said(text)]);
          await tester.pump();
        }
        expect(before, moreOrLessEquals(8, epsilon: .01));
        expect(lines(tester, text), moreOrLessEquals(8, epsilon: .01));
        await tester.tap(more);
        await frames(tester);
        expect(lines(tester, text), moreOrLessEquals(9, epsilon: .01));
        await chat.close();
      });
    }

    group("with the phone's Bold Text on,", () {
      const family = 'A sans and its bold';
      setUpAll(() => loadSansWithBold(family));

      testWidgets('of 9 lines shows 8, as its bold letters break them', (
        tester,
      ) async {
        tester.platformDispatcher.accessibilityFeaturesTestValue =
            const FakeAccessibilityFeatures(boldText: true);
        addTearDown(
          tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
        );
        AppFont.apply(
          uiFamily: family,
          codeFamily: null,
          uiScale: 1,
          codeSize: 12.5,
        );
        addTearDown(AppFont.reset);
        final chat = await openChat(tester, events: const []);
        var text = 'Now', most = 0.0;
        while (more.evaluate().isEmpty) {
          text += ' fix the mess on the page';
          chat.hear([said(text)]);
          await tester.pump();
          expect(drawn(tester, text).text!.style!.fontWeight, FontWeight.bold);
          most = math.max(most, lines(tester, text));
          expect(most, lessThan(8.5), reason: 'it never folds');
        }
        expect(most, moreOrLessEquals(8, epsilon: .01));
        await chat.close();
      });
    });

    for (final brightness in Brightness.values) {
      testWidgets('opens and folds by its button, on ${brightness.name}', (
        tester,
      ) async {
        setLook(brightness);
        final chat = await openChat(
          tester,
          events: [said(long), answer('Read.')],
          brightness: brightness,
        );
        expect(lines(tester, long), moreOrLessEquals(8, epsilon: .01));
        expect(less, findsNothing);
        await expectReadable(tester, more);
        expect(
          tester
              .getSize(
                find.ancestor(of: more, matching: find.byType(TextButton)),
              )
              .height,
          greaterThanOrEqualTo(44),
        );

        await tester.tap(more);
        await frames(tester);
        expect(lines(tester, long), moreOrLessEquals(40, epsilon: .01));
        expect(more, findsNothing);
        await chat.down();
        await expectReadable(tester, less);

        await tester.tap(less);
        await frames(tester);
        expect(lines(tester, long), moreOrLessEquals(8, epsilon: .01));
        expect(more, findsOneWidget);
        await chat.close();
      });
    }

    for (final waits in [false, true]) {
      for (final scale in [1.0, 2.0]) {
        testWidgets('its button stands in line with the words and at the '
            "bubble's foot, ${waits ? 'waiting' : 'read'}, at text size "
            '$scale', (tester) async {
          const short = 'Fix it';
          final chat = await openChat(
            tester,
            events: [said(short), if (!waits) said(long)],
            textScale: scale,
          );
          if (waits) {
            chat.page.change(
              () => chat.page.waiting = [(id: '1', text: long, says: true)],
            );
            await frames(tester);
          }
          Rect bubble(String text) => tester.getRect(
            find
                .ancestor(
                  of: find.text(text),
                  matching: find.byType(DecoratedBox),
                )
                .first,
          );
          final room =
              bubble(short).bottom - tester.getRect(find.text(short)).bottom;
          // One with no button keeps its size.
          expect(
            bubble(short),
            const EdgeInsets.symmetric(
              horizontal: 14,
              vertical: 10,
            ).inflateRect(tester.getRect(find.text(short))),
          );

          Rect stands(Finder says) {
            final words = tester.getRect(find.text(long));
            final label = tester.getRect(says);
            expect(label.left, moreOrLessEquals(words.left, epsilon: .01));
            expect(
              bubble(long).bottom - label.bottom,
              inInclusiveRange(room, room + 4),
            );
            final button = tester.getRect(
              find.ancestor(of: says, matching: find.byType(TextButton)),
            );
            expect(button.height, greaterThanOrEqualTo(44));
            expect(button.top, greaterThanOrEqualTo(words.bottom - .01));
            expect(bubble(long).expandToInclude(button), bubble(long));
            return button;
          }

          // A finger over it, or under the bubble, is not on it.
          final button = stands(more);
          await tester.tapAt(button.topLeft + const Offset(20, -2));
          await frames(tester);
          await tester.tapAt(bubble(long).bottomLeft + const Offset(20, 1));
          await frames(tester);
          expect(more, findsOneWidget);

          await tester.tapAt(button.topLeft + const Offset(20, 1));
          await frames(tester);
          await chat.down();
          await tester.tapAt(stands(less).bottomLeft + const Offset(20, -1));
          await frames(tester);
          expect(more, findsOneWidget);
          await chat.close();
        });
      }
    }

    testWidgets('opened, it stays open as the page is read again', (
      tester,
    ) async {
      final chat = await openChat(
        tester,
        events: [said(long), answer('Read.')],
      );
      await tester.tap(more);
      await frames(tester);
      await chat.conversation.readAgain();
      await frames(tester);
      expect(lines(tester, long), moreOrLessEquals(40, epsilon: .01));
      await chat.close();
    });

    testWidgets('a paste of 5,000 letters in one line folds', (tester) async {
      final paste = 'log ' * 1250;
      final chat = await openChat(tester, events: [said(paste)]);
      expect(lines(tester, paste.trim()), moreOrLessEquals(8, epsilon: .01));
      expect(more, findsOneWidget);
      await chat.close();
    });

    testWidgets('folded, a finger on it moves the chat', (tester) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(30), said(long), answer('Read.')],
      );
      expect(more, findsOneWidget);
      await tester.drag(find.text(long), const Offset(0, 120));
      await frames(tester);
      expect(chat.offset, greaterThan(90));
      expect(drawn(tester, long).offset.pixels, 0);
      await chat.close();
    });

    // The last of the words is far under the bubble, or just under its last line.
    for (final count in [40, 9]) {
      testWidgets('Select all, then Copy, gives all of it, and moves nothing: '
          '$count lines', (tester) async {
        String? copied;
        final messenger = tester.binding.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(SystemChannels.platform, (
          call,
        ) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return call.method == 'Clipboard.hasStrings'
              ? {'value': false}
              : null;
        });
        addTearDown(
          () =>
              messenger.setMockMethodCallHandler(SystemChannels.platform, null),
        );
        final text = long.split('\n').take(count).join('\n');
        final chat = await openChat(
          tester,
          events: [
            ...chatRows(30),
            said(text),
            for (var i = 0; i < 4; i++) said('ask $i'),
          ],
        );
        expect(more, findsOneWidget);
        // Its last line in sight stands on the screen's foot.
        await chat.up(
          chat.offset + chat.end - 4 - tester.getRect(find.text(text)).bottom,
        );
        final top = tester.getTopLeft(find.text(text)), offset = chat.offset;

        await tester.longPressAt(top + const Offset(20, 60));
        await frames(tester);
        if (defaultTargetPlatform == TargetPlatform.android) {
          await tester.tap(find.text('Select all'));
        } else {
          // Not offered on an iPhone once a word is selected; a keyboard's ⌘A selects all there.
          tester
              .state<EditableTextState>(find.text(text))
              .selectAll(SelectionChangedCause.toolbar);
        }
        await frames(tester);
        await tester.tap(find.text('Copy'));
        await frames(tester);

        expect(copied, text);
        expect(tester.getTopLeft(find.text(text)), top);
        expect(chat.offset, offset);
        expect(drawn(tester, text).offset.pixels, 0);
        expect(lines(tester, text), moreOrLessEquals(8, epsilon: .01));
        await chat.close();
      }, variant: phoneSystems);
    }

    testWidgets('one that waits folds too, and is folded once it is read', (
      tester,
    ) async {
      final chat = await openChat(tester, events: [said('Fix the page')]);
      chat.hear([_event('turn_started', {})]);
      chat.page.change(
        () => chat.page.waiting = [(id: '1', text: long, says: true)],
      );
      await frames(tester);
      expect(lines(tester, long), moreOrLessEquals(8, epsilon: .01));
      await tester.tap(more);
      await frames(tester);
      expect(lines(tester, long), moreOrLessEquals(40, epsilon: .01));

      chat.hear([said(long)]);
      chat.page.change(() => chat.page.waiting = const []);
      await frames(tester);
      expect(lines(tester, long), moreOrLessEquals(8, epsilon: .01));
      expect(more, findsOneWidget);
      await chat.close();
    });

    testWidgets('an answer never folds', (tester) async {
      final chat = await openChat(
        tester,
        events: [answer(paragraphs('said', 40))],
      );
      expect(find.textContaining('said.39', findRichText: true), findsWidgets);
      expect(more, findsNothing);
      await chat.close();
    });

    for (final reader in [false, true]) {
      testWidgets('its button closes the keyboard, by '
          '${reader ? 'a screen reader' : 'a finger'}', (tester) async {
        final sending = _Sending(tester);
        sending.conn.answers['session_get'] = {
          'events': [said(long)],
          'hasMore': false,
        };
        await sending.open();
        await sending.type('half a tho');
        expect(tester.testTextInput.isVisible, isTrue);
        if (reader) {
          tester.semantics.tap(find.semantics.byLabel('Show more'));
        } else {
          await tester.tap(more);
        }
        await frames(tester);
        expect(less, findsOneWidget);
        expect(tester.testTextInput.isVisible, isFalse);
        expect(sending.boxText, 'half a tho');
        await sending.close();
      });
    }
  });

  group('what became of a message', () {
    for (final palette in [HarnessPalette.graphite, HarnessPalette.paper]) {
      testWidgets('why it did not go is easy to read on ${palette.name}', (
        tester,
      ) async {
        final paletteWas = AppTheme.palette.value;
        AppTheme.palette.value = palette;
        addTearDown(() => AppTheme.palette.value = paletteWas);
        setBrightness(palette.isDark ? Brightness.dark : Brightness.light);
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await sending.refuse();

        final ink = tester
            .widget<Text>(find.text(_refused))
            .style!
            .color!
            .computeLuminance();
        final ground = AppPalette.windowBg.computeLuminance();
        final contrast =
            (math.max(ink, ground) + .05) / (math.min(ink, ground) + .05);
        expect(contrast, greaterThanOrEqualTo(4.5));
        await sending.close();
      });
    }

    testWidgets(
      'one that waits says so over the mic, and the longest words are whole',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await sending.showsChat(false);
        await tester.pump(const Duration(seconds: 2));
        expect(find.text('Waiting to send'), findsOneWidget);
        expect(sending.micFace, VoiceMicFace.talk);

        const words = _longest;
        await sending.refuse(words);
        expect(find.text('Waiting to send'), findsNothing);
        final said = tester.renderObject<RenderParagraph>(
          find.descendant(
            of: find.text(words),
            matching: find.byType(RichText),
          ),
        );
        expect(said.didExceedMaxLines, isFalse);
        expect(
          tester.getRect(find.text(words)).bottom,
          lessThanOrEqualTo(tester.getRect(sending.mic).top),
        );
        await sending.close();
      },
    );

    testWidgets('its words over the mic leave the open question in sight', (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.showsChat(false);
      sending.session.terminal.write(permissionDialog);
      await frames(tester);
      double terminal() => tester.getRect(find.byType(TerminalPanel)).top;
      double line(String words) => tester.getRect(find.text(words)).top;
      final terminalWas = terminal();
      final lineWas = line('tap an answer · or say it');

      const words = _longest;
      await sending.refuse(words);
      expect(line(words), lessThan(lineWas - 40));
      expect(
        terminal() - terminalWas,
        lessThanOrEqualTo(line(words) - lineWas + 1),
        reason: 'the terminal goes up as far as the words do',
      );
      await sending.close();
    });

    testWidgets("a swipe down on the mic leaves the person's draft", (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.refuse();
      expect(sending.boxText, 'one');
      await sending.type('one\n\nnext');

      await sending.showsChat(false);
      expect(sending.micFace, VoiceMicFace.retry);
      await tester.drag(sending.mic, const Offset(0, 60));
      await tester.pump(const Duration(seconds: 1));
      expect(sending.micFace, VoiceMicFace.talk);
      expect(find.text(_refused), findsNothing);

      await sending.showsChat(true);
      expect(sending.boxText, 'next');
      expect(find.text(_refused), findsNothing);
      await sending.close();
    });

    testWidgets('nor what they typed between two that came back', (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.send('two');
      for (final message in sending.messages.toList()) {
        await sending.event('message_outcome', {
          'messageId': message['messageId'],
          'state': 'refused',
          'message': _refused,
        });
      }
      expect(sending.boxText, 'one\n\ntwo');
      await sending.type('one\n\nnext\n\ntwo');

      await sending.showsChat(false);
      await tester.drag(sending.mic, const Offset(0, 60));
      await tester.pump(const Duration(seconds: 1));
      expect(sending.micFace, VoiceMicFace.talk);
      await sending.showsChat(true);
      expect(sending.boxText, 'next');
      await sending.close();
    });

    testWidgets(
      'the mic sends nothing into a terminal that takes no input, then or later',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await sending.refuse();
        await sending.showsChat(false);
        expect(sending.micFace, VoiceMicFace.retry);
        // Another app has just taken it; the mic has not heard yet.
        sending.session.status = TerminalSessionStatus.takenOver;
        await tester.tap(sending.mic);
        await frames(tester);

        await goLive(sending.session);
        sending.session.status = TerminalSessionStatus.controlling;
        await frames(tester);
        expect(sending.messages, hasLength(1));
        expect(sending.micFace, VoiceMicFace.retry);
        expect(find.text(_refused), findsOneWidget);

        // Tapped twice, it goes once.
        await tester.tap(sending.mic);
        await tester.tap(sending.mic);
        await frames(tester);
        expect(sending.messages, hasLength(2));
        await sending.showsChat(true);
        expect(sending.boxText, '');
        await sending.close();
      },
    );

    testWidgets(
      'a send that throws leaves the text in its box, to send again',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        sending.sendThrows = true;
        Object? thrown;
        await runZonedGuarded(
          () => sending.send('one'),
          (error, _) => thrown = error,
        );
        expect(thrown, isStateError);
        expect(sending.messages, isEmpty);
        expect(sending.boxText, 'one');

        sending.sendThrows = false;
        await tester.pump(const Duration(milliseconds: 600));
        await tester.tap(find.byTooltip('Send'));
        await frames(tester);
        expect(sending.messages.single['content'], 'one');
        await sending.event('message_outcome', {
          'messageId': sending.messages.single['messageId'],
          'state': 'sent',
        });
        await tester.pump(const Duration(seconds: 3));
        expect(find.text('Waiting to send'), findsNothing);
        expect(sending.boxText, '');
        await sending.close();
      },
    );

    testWidgets(
      'Send takes the terminal back first; what came back meanwhile and starts with the same words stays whole',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('yes please');
        await sending.type('yes');
        sending.session.status = TerminalSessionStatus.takenOver;
        await tester.tap(find.byTooltip('Send'));
        await tester.pump();
        await sending.refuse();
        expect(sending.boxText, 'yes please\n\nyes');

        await goLive(sending.session);
        sending.session.status = TerminalSessionStatus.controlling;
        await frames(tester);
        expect(sending.messages.last['content'], 'yes');
        expect(sending.boxText, 'yes please');
        expect(find.text(_refused), findsOneWidget);
        await sending.close();
      },
    );

    for (final (meanwhile, box, act, sends, left)
        in <(String, String, _Step, List<String>, String)>[
          (
            'the next typed under it stays',
            'one',
            (sending) => sending.type('one\n\nnext'),
            ['one'],
            'next',
          ),
          (
            'in the terminal view by then: all of the box goes',
            'one\n\nnext',
            (sending) => sending.showsChat(false),
            ['one\n\nnext'],
            '',
          ),
          (
            'its first copy had gone: it is not sent again',
            'one',
            (sending) => sending.event('message_outcome', {
              'messageId': sending.messages.single['messageId'],
              'state': 'sent',
            }),
            [],
            '',
          ),
          (
            'what it was changed from had gone: it goes',
            'one more',
            (sending) => sending.event('message_outcome', {
              'messageId': sending.messages.single['messageId'],
              'state': 'sent',
            }),
            ['one more'],
            '',
          ),
          (
            'its first copy waits: it is not sent again',
            'one\n\nnext',
            (sending) => sending.event('message_outcome', {
              'messageId': sending.messages.single['messageId'],
              'state': 'waiting',
              'message': _refused,
            }),
            [],
            'next',
          ),
        ]) {
      testWidgets('Send takes the terminal back first; $meanwhile', (
        tester,
      ) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await sending.event('node_status', {'online': false});
        await sending.event('node_status', {'online': true});
        expect(sending.boxText, 'one');
        await sending.type(box);

        sending.session.status = TerminalSessionStatus.takenOver;
        await tester.tap(find.byTooltip('Send'));
        await tester.pump();
        expect(sending.boxText, box, reason: 'it has not gone yet');
        await act(sending);
        expect(sending.messages, hasLength(1));

        await goLive(sending.session);
        sending.session.status = TerminalSessionStatus.controlling;
        await frames(tester);
        expect([
          for (final message in sending.messages.skip(1)) message['content'],
        ], sends);
        expect(find.text('✗ not sent'), findsNothing);
        await sending.showsChat(true);
        expect(sending.boxText, left);
        await sending.close();
      });
    }

    testWidgets(
      'a terminal that does not come back leaves the text in its box, out of sight or not',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        sending.session.status = TerminalSessionStatus.takenOver;
        await sending.send('one');
        await sending.showsChat(false);
        await tester.pump(const Duration(seconds: 3));
        // Back in Chat, a second tap in that wait sends nothing more.
        await sending.showsChat(true);
        expect(sending.boxText, 'one');
        await tester.tap(find.byTooltip('Send'));
        for (var i = 0; i < 40; i++) {
          await tester.pump(const Duration(milliseconds: 100));
        }
        expect(sending.messages, isEmpty);
        expect(sending.boxText, 'one');

        await goLive(sending.session);
        sending.session.status = TerminalSessionStatus.controlling;
        await frames(tester);
        expect(sending.messages, isEmpty);
        await sending.close();
      },
    );

    // What waits before it goes is still meant for the agent: its pane is a terminal once that ends, which would run it
    // (#6067).
    for (final (what, send) in <(String, _Step)>[
      ('a message', (sending) => sending.send('fix it')),
      (
        'a take',
        (sending) async => unawaited(sending.session.voiceDeliver!('fix it')),
      ),
    ]) {
      testWidgets('$what whose agent ends as the terminal comes back', (
        tester,
      ) async {
        final sending = _Sending(tester);
        await sending.open();
        sending.session.status = TerminalSessionStatus.takenOver;
        await send(sending);
        await sending.runs('terminal');
        await goLive(sending.session);
        sending.session.status = TerminalSessionStatus.controlling;
        await frames(tester);
        expect(sending.messages.single['content'], 'fix it');
        expect(sending.messages.single['engine'], 'claude');
        await sending.close();
      });
    }

    testWidgets('the rest of a spoken answer whose agent ends before it goes', (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.showsChat(false);
      sending.session.terminal.write(permissionDialog);
      await frames(tester);
      unawaited(sending.session.voiceDeliver!('No, use dist instead'));
      await tester.pump();
      sending.session.terminal.write('\x1b[2J\x1b[H');
      await sending.runs('terminal');
      await tester.pump(const Duration(seconds: 1));
      expect(sending.messages.single['content'], 'use dist instead');
      expect(sending.messages.single['engine'], 'claude');
      await sending.close();
    });

    testWidgets('what came back and answers the open question goes with it', (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('yes');
      await sending.refuse();
      await sending.showsChat(false);
      sending.session.terminal.write(permissionDialog);
      await frames(tester);
      expect(sending.micFace, VoiceMicFace.retry);

      await tester.tap(sending.mic);
      await frames(tester);
      expect(sending.messages, hasLength(1));
      expect(sending.micFace, VoiceMicFace.talk);
      expect(find.text(_refused), findsNothing);
      await sending.close();
    });

    testWidgets(
      'a message its page was left before it could send is back in its box',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        // Another app holds the terminal: the send takes it back first.
        sending.session.status = TerminalSessionStatus.takenOver;
        await sending.send('one');
        expect(sending.messages, isEmpty);
        await sending.leave();
        await frames(tester);

        await sending.show();
        expect(sending.boxText, 'one');
        await sending.close();
      },
    );

    testWidgets('a stopped agent keeps its text, a deleted one takes it', (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.refuse();
      await sending.leave();
      await sending.event('agent_deleted', {'retained': true});
      await sending.show();
      expect(sending.boxText, 'one');

      await sending.leave();
      await sending.event('agent_deleted', {});
      await sending.app.reloadMachineData('m');
      await sending.show();
      expect(sending.boxText, isEmpty);
      await sending.close();
    });

    testWidgets("an agent off its computer's list takes its text", (
      tester,
    ) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.refuse();
      expect(sending.boxText, 'one');
      await sending.leave();
      final listed = sending.conn.answers['agents_list']!['agents'] as List;
      final agent = listed.removeLast();
      await sending.app.reloadMachineData('m');
      listed.add(agent);
      await sending.app.reloadMachineData('m');
      await sending.show();
      expect(sending.boxText, isEmpty);
      await sending.close();
    });

    testWidgets(
      'its Harness stopped and started again, the line still up: read once',
      (tester) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await sending.event('node_status', {'online': false});
        expect(sending.conn.requests, isNot(contains('session_tail')));
        await sending.event('node_status', {'online': true});
        expect(sending.conn.payloads['session_tail'], [
          {'sessionId': 'session-a', 'maxChars': 64000},
        ]);
        expect(sending.boxText, 'one');
        expect(
          find.text('This may not have been sent. Check the agent first.'),
          findsOneWidget,
        );
        await sending.close();
      },
    );

    for (final (way, away, back) in <(String, _Step, _Step)>[
      (
        'its Harness started again',
        (sending) => sending.event('node_status', {'online': false}),
        (sending) => sending.event('node_status', {'online': true}),
      ),
      (
        'a new line',
        (sending) => sending.line(ConnectionStatus.reconnecting),
        (sending) => sending.line(ConnectionStatus.connected),
      ),
    ]) {
      testWidgets('$way: it is looked for once the agent list is in', (
        tester,
      ) async {
        final sending = _Sending(tester);
        await sending.open();
        await sending.send('one');
        await away(sending);
        final held = sending.conn.listHeld = Completer<void>();
        sending.conn.answers['agents_list']!['agents'] = [
          agentJson('a', sessionId: 'session-b'),
        ];
        await back(sending);
        expect(sending.conn.requests, isNot(contains('session_tail')));
        expect(sending.boxText, isEmpty);

        held.complete();
        await frames(tester);
        expect(sending.conn.payloads['session_tail'], [
          {'sessionId': 'session-b', 'maxChars': 64000},
        ]);
        expect(sending.boxText, 'one');
        await sending.close();
      });
    }

    testWidgets('signed out, nothing of it is left', (tester) async {
      final sending = _Sending(tester);
      await sending.open();
      await sending.send('one');
      await sending.refuse();
      expect(sending.boxText, 'one');
      await sending.leave();
      final machine = sending.app.stateOf('m')!;
      sending.app.authFailureForTest('Signed out');
      sending.app.machineStates['m'] = machine;
      await sending.show();
      expect(sending.boxText, isEmpty);
      await sending.close();
    });
  });

  group('the place being read, on the whole page', () {
    /// The page over a conversation some screens long, read [up] points over its end.
    Future<(_Sending, ChatGlass)> reading(
      WidgetTester tester,
      double up,
    ) async {
      final sending = _Sending(tester);
      sending.conn.answers['session_get'] = {
        'events': chatRows(60),
        'hasMore': false,
      };
      await sending.open();
      final chat = ChatGlass(tester);
      await chat.up(up);
      return (sending, chat);
    }

    testWidgets('a message box that grows as it is typed in moves nothing', (
      tester,
    ) async {
      final (sending, chat) = await reading(tester, 600);
      final was = chat.lines, end = chat.end;
      await sending.type('one\ntwo\nthree\nfour');
      expect(chat.end, lessThan(end - 20));
      chat.still(was);
      await sending.close();
    });

    testWidgets('words that come back, with their line, move nothing', (
      tester,
    ) async {
      final (sending, chat) = await reading(tester, 0);
      await sending.send('one\ntwo\nthree\nfour');
      await chat.up(600);
      final was = chat.lines, end = chat.end;
      await sending.refuse();
      expect(find.text(_refused), findsOneWidget);
      expect(chat.end, lessThan(end - 60));
      chat.still(was);
      await sending.close();
    });

    testWidgets('a question opens under the lines, and its first tap answers', (
      tester,
    ) async {
      final (sending, chat) = await reading(tester, 600);
      final was = chat.lines, end = chat.end;
      sending.session.terminal.write(permissionDialog);
      await frames(tester);
      expect(chat.end, lessThan(end - 60));
      chat.still(was);

      final typed = <String>[];
      sending.session.terminal.onOutput = typed.add;
      await tester.tap(find.text('1. Yes'));
      expect(typed, ['1']);
      await sending.close();
    });

    for (final up in [0.0, 600.0]) {
      testWidgets(
        'the keyboard takes the lines with the message box, from $up',
        (tester) async {
          final (sending, chat) = await reading(tester, 0);
          // Under a line of its own the box is shorter with the keyboard up.
          await sending.send('one\ntwo\nthree\nfour');
          await sending.refuse();
          await chat.up(up);
          final was = chat.lines, end = chat.end;
          for (var inset = 60.0; inset <= 340; inset += 20) {
            await chat.keyboard(inset);
            chat.still(was, by: chat.end - end);
          }
          expect(chat.end, lessThan(end - 200));
          for (var inset = 340.0; inset >= 0; inset -= 20) {
            await chat.keyboard(inset);
            chat.still(was, by: chat.end - end, bottom: end - 320);
          }
          expect(chat.end, end);
          chat.still(was);
          await sending.close();
        },
      );
    }
  });
}
