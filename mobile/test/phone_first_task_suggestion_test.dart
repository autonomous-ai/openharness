import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart'
    show Buffer, Terminal, TerminalKey, TerminalView;
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/first_task_suggestion.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/widgets/terminal_panel.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

void main() {
  late AppNotifier app;
  late TerminalSession session;
  late VoiceInputController voice;
  late ValueNotifier<String> language;
  late FakeTranscriber transcriber;
  late FakeVoiceRecorder recorder;
  late List<(String, Object)> sent;

  setUp(() {
    sent = [];
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a',
            agentName: 'Agent',
            engineId: 'opencode',
            send: (type, payload) async {
              sent.add((type, payload));
              return true;
            },
            sendBinary: (frame) async {
              sent.add(('keys', String.fromCharCodes(frame.bytes)));
              return true;
            },
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream';
    app.adoptSessionForTest(session);
    language = ValueNotifier('en');
    transcriber = FakeTranscriber();
    recorder = FakeVoiceRecorder();
    voice = VoiceInputController(
      transcriber: transcriber.call,
      recorder: recorder,
      language: language,
    );
  });
  tearDown(() {
    voice.dispose();
    language.dispose();
    app.dispose();
  });

  Future<void> open(
    WidgetTester tester, {
    String? line,
    String agent = 'a',
    String page = 'a',
  }) async {
    if (line != null) {
      app.firstSessionLine = (machineId: 'm', agentId: agent, text: line);
    }
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: page,
          voice: voice,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// Takes the page away and lets the pane settle: the first session raises the keyboard, and the
  /// key bar rising resizes the terminal behind a short debounce.
  Future<void> leave(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(milliseconds: 100));
  }

  final keyBar = find.byKey(const ValueKey('terminal-key-esc'));

  const typed = "make a small web page that shows today's date";
  const ideas = [
    'Explain this project to me',
    'Find a bug and fix it',
    'Run the tests',
  ];
  final sendButton = find.byKey(FirstSessionSuggestion.sendKey);

  List<Object?> messages() => [
    for (final (type, payload) in sent)
      if (type == 'message') (payload as Map)['content'],
  ];

  /// The keys typed before the first message.
  String keysBeforeMessage() => sent
      .takeWhile((e) => e.$1 != 'message')
      .where((e) => e.$1 == 'keys')
      .map((e) => e.$2)
      .join();

  /// Lets the send's awaited steps (clear, flush, message frame) run.
  Future<void> settleSend(WidgetTester tester) async {
    await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    await tester.pump();
    await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    await tester.pump();
  }

  /// Lets the send finish without drawing a frame.
  Future<void> settleSendWithoutFrame(WidgetTester tester) async {
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
    }
  }

  /// OpenCode's box with the starter Desktop typed into it, at phone width.
  void typeStarter() {
    session.terminal.resize(88, 30);
    session.terminal.write(
      '       ┃\r\n       ┃  $typed\r\n       ┃\r\n       ┃  Build · Claude\x1b[2;54H',
    );
  }

  /// OpenCode answering a send: its box emptied, the cursor where the placeholder starts — written
  /// after the tick, as the session writes output.
  void emptyBox() {
    session.outputTicks.value++;
    session.terminal.write('\x1b[2;1H\x1b[2K       ┃  \x1b[2;11H');
  }

  /// A spoken message through the real mic button and controller; only the recognizer is a fake.
  Future<void> speak(WidgetTester tester, String words) async {
    transcriber.replies.add(words);
    await tester.tap(find.byType(VoiceMicButton));
    await settleSend(tester);
    expect(voice.status, VoiceInputStatus.listening);
    await tester.tap(find.byType(VoiceMicButton));
    for (var i = 0; i < 4; i++) {
      await settleSend(tester);
    }
  }

  testWidgets(
    'the first session offers one suggestion with a Send, not three chips',
    (tester) async {
      await open(tester, line: OnboardingCopy.micSayWhat);
      expect(find.text('Say what to build, or send this:'), findsOneWidget);
      expect(find.text(ideas.first), findsOneWidget);
      expect(sendButton, findsOneWidget);
      expect(find.text('Send'), findsOneWidget);
      for (final other in ideas.skip(1)) {
        expect(find.text(other), findsNothing);
      }
      // The mic stays as the other way in.
      expect(find.byType(VoiceMicButton), findsOneWidget);
      expect(
        tester
            .widget<FirstSessionSuggestion>(find.byType(FirstSessionSuggestion))
            .onSend,
        isNotNull,
      );
    },
  );

  testWidgets(
    'Send sends exactly the suggestion once, then the suggestion goes',
    (tester) async {
      await open(tester, line: OnboardingCopy.micSayWhat);
      // A second tap while the first is on its way sends nothing more.
      await tester.tap(sendButton);
      await tester.tap(sendButton, warnIfMissed: false);
      await settleSend(tester);
      expect(messages(), [ideas.first]);
      expect(app.firstSessionLine, isNull);
      expect(sendButton, findsNothing);
      expect(find.text(ideas.first), findsNothing);
      expect(
        tester.widget<VoiceMicButton>(find.byType(VoiceMicButton)).face,
        VoiceMicFace.sent,
      );
      await tester.pump(const Duration(seconds: 1));
      // Said once: coming back to the session shows nothing.
      await tester.pumpWidget(const SizedBox());
      await open(tester);
      expect(find.text(ideas.first), findsNothing);
      expect(sendButton, findsNothing);
      expect(messages(), [ideas.first]);
    },
  );

  testWidgets(
    'a second tap in the frame after the send landed sends nothing more',
    (tester) async {
      await open(tester, line: OnboardingCopy.micSayWhat);
      await tester.tap(sendButton);
      // The send is over and the line spent, but the page has not drawn that yet: the button is still
      // there under the finger. (Seen on the iPhone: the transport answered inside one frame.)
      await settleSendWithoutFrame(tester);
      expect(app.firstSessionLine, isNull);
      await tester.tap(sendButton, warnIfMissed: false);
      await settleSendWithoutFrame(tester);
      expect(messages(), [ideas.first]);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    },
  );

  testWidgets(
    'Send is disabled while the session does not take input, and wakes with it',
    (tester) async {
      session.status = TerminalSessionStatus.opening;
      await open(tester, line: OnboardingCopy.micSayWhat);
      expect(sendButton, findsOneWidget);
      expect(
        tester
            .widget<FirstSessionSuggestion>(find.byType(FirstSessionSuggestion))
            .onSend,
        isNull,
      );
      await tester.tap(sendButton, warnIfMissed: false);
      await settleSend(tester);
      expect(messages(), isEmpty);
      expect(app.firstSessionLine, isNotNull);
      session.status = TerminalSessionStatus.controlling;
      session.notifyListeners();
      await tester.pump();
      expect(
        tester
            .widget<FirstSessionSuggestion>(find.byType(FirstSessionSuggestion))
            .onSend,
        isNotNull,
      );
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), [ideas.first]);
    },
  );

  for (final line in [null, OnboardingCopy.micTalk, OnboardingCopy.micPickUp]) {
    testWidgets('no suggestion outside the fresh hand-over: $line', (
      tester,
    ) async {
      await open(tester, line: line);
      expect(sendButton, findsNothing);
      expect(find.text(ideas.first), findsNothing);
    });
  }

  testWidgets('another session does not inherit the suggestion', (
    tester,
  ) async {
    await open(tester, line: OnboardingCopy.micSayWhat, agent: 'other');
    expect(sendButton, findsNothing);
  });

  testWidgets('a pane of an engine that cannot be cleared offers no Send', (
    tester,
  ) async {
    final other =
        TerminalSession(
            machineId: 'm',
            agentId: 'g',
            agentName: 'Agent',
            engineId: 'gemini',
            send: (type, payload) async => true,
            sendBinary: (frame) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream';
    app.adoptSessionForTest(other);
    app.firstSessionLine = (
      machineId: 'm',
      agentId: 'g',
      text: OnboardingCopy.micSayWhat,
    );
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'g',
          voice: voice,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(sendButton, findsNothing);
    expect(find.text('Say what to build, or send this:'), findsOneWidget);
  });

  testWidgets('a new OpenCode, its box empty, offers the first task, and still '
      'does once words typed there are taken out again', (tester) async {
    void drawBox(String words) => session.terminal.write(
      '\x1b[H\x1b[2J       ┃\r\n       ┃  $words\r\n       ┃'
      '\x1b[2;${11 + words.length}H',
    );
    session.terminal.resize(88, 30);
    drawBox('');
    await open(tester, line: OnboardingCopy.micSendIt);
    expect(find.text(ideas.first), findsOneWidget);
    expect(sendButton, findsOneWidget);

    for (final words in ['ma', '']) {
      drawBox(words);
      session.notifyListeners();
      await tester.pump();
    }
    await tester.tap(sendButton);
    await settleSend(tester);
    expect(messages(), [ideas.first]);
    await tester.pump(const Duration(seconds: 1));
    await leave(tester);
  });

  group('a starter Desktop typed into OpenCode', () {
    testWidgets(
      'is the one suggestion, and Send clears the box before sending it',
      (tester) async {
        typeStarter();
        await open(tester, line: OnboardingCopy.micSendIt);
        expect(find.text(typed), findsOneWidget);
        expect(find.text(ideas.first), findsNothing);
        await tester.tap(sendButton);
        await settleSend(tester);
        final message = sent.indexWhere((e) => e.$1 == 'message');
        expect(message, greaterThan(0));
        expect(
          sent
              .take(message)
              .where((e) => e.$1 == 'keys')
              .map((e) => e.$2)
              .join(),
          contains('\x15'),
        );
        expect(messages(), [typed]);
        expect(app.firstSessionLine, isNull);
        expect(sendButton, findsNothing);
        await tester.pump(const Duration(seconds: 1));
        await leave(tester);
      },
    );

    testWidgets('a box emptied on the keyboard still sends Desktop\'s starter, '
        'never a task the screen did not show', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      session.terminal.write('\x1b[2;1H\x1b[2K       ┃  \x1b[2;11H');
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), [typed]);
      await leave(tester);
    });

    testWidgets(
      'a paste the box shows as a marker goes by Return as it stands',
      (tester) async {
        typeStarter();
        await open(tester, line: OnboardingCopy.micSendIt);
        session.outputTicks.value++;
        session.terminal.write(
          '\x1b[2;1H\x1b[2K       ┃  read [Pasted text #1 +12 lines]\x1b[2;43H',
        );
        await settleSend(tester);
        await tester.tap(sendButton);
        await settleSend(tester);
        expect(messages(), isEmpty);
        final keys = sent.where((e) => e.$1 == 'keys').map((e) => e.$2).join();
        expect(keys, contains('\r'));
        expect(
          keys,
          isNot(contains('\x15')),
          reason: 'the paste is not cleared',
        );
        await leave(tester);
      },
    );

    testWidgets('Send sends the box as it was last changed', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      session.outputTicks.value++;
      session.terminal.write(
        '\x1b[2;1H\x1b[2K       ┃  make a clock\x1b[2;23H',
      );
      await settleSend(tester);
      expect(find.text('make a clock'), findsOneWidget);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), ['make a clock']);
      await leave(tester);
    });

    testWidgets('a take replaces it with what was said, whatever the box holds '
        'by then', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      transcriber.replies.add('add a login page');
      await tester.tap(find.byType(VoiceMicButton));
      await settleSend(tester);
      expect(voice.status, VoiceInputStatus.listening);
      session.terminal.write(
        '\x1b[2;1H\x1b[2K       ┃  make a clock\x1b[2;23H',
      );
      await tester.tap(find.byType(VoiceMicButton));
      for (var i = 0; i < 4; i++) {
        await settleSend(tester);
      }
      expect(messages(), ['add a login page']);
      expect(keysBeforeMessage(), contains('\x15'));
      expect(sendButton, findsNothing);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });
  });

  group('the keyboard', () {
    testWidgets('is up as the first session opens over its task, and put '
        'away, stays away', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      await tester.pump();
      expect(tester.testTextInput.isVisible, isTrue);
      // The keyboard arrives: its key bar comes with it.
      tester.view.viewInsets = const FakeViewPadding(bottom: 900);
      addTearDown(tester.view.resetViewInsets);
      await tester.pump(const Duration(seconds: 1));
      expect(keyBar, findsOneWidget);

      await tester.tap(
        find.byKey(const ValueKey('terminal-key-Hide keyboard')),
      );
      tester.view.viewInsets = FakeViewPadding.zero;
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 1));
      expect(tester.testTextInput.isVisible, isFalse);
      expect(keyBar, findsNothing);
      // Send and the mic are there instead.
      expect(sendButton, findsOneWidget);
      expect(find.byType(VoiceMicButton), findsOneWidget);
      await leave(tester);
    });

    testWidgets('goes once Return sends the task, and stays up for the next '
        'Return', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      await tester.pump();
      expect(tester.testTextInput.isVisible, isTrue);

      session.terminal.keyInput(TerminalKey.enter);
      await settleSend(tester);
      expect(app.firstSessionLine, isNull);
      // Up until the harness has taken the task: its box empties.
      expect(tester.testTextInput.isVisible, isTrue);
      emptyBox();
      await settleSend(tester);
      await tester.pump(const Duration(seconds: 1));
      expect(tester.testTextInput.isVisible, isFalse);

      // Raised again by hand, a tap on the prompt: Return in a session at work keeps it up.
      final terminal = tester.getRect(find.byType(TerminalView));
      final screen =
          tester.view.physicalSize.height / tester.view.devicePixelRatio;
      final bottom = terminal.bottom < screen ? terminal.bottom : screen - 40;
      await tester.tapAt(Offset(terminal.left + 30, bottom - 8));
      await settleSend(tester);
      await tester.pump(const Duration(seconds: 1));
      expect(tester.testTextInput.isVisible, isTrue);
      session.terminal.keyInput(TerminalKey.enter);
      await settleSend(tester);
      await tester.pump(const Duration(seconds: 1));
      expect(tester.testTextInput.isVisible, isTrue);
      await leave(tester);
    });

    testWidgets('stays down while it slides away, through a keyframe that '
        'lands meanwhile', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      await tester.pump();
      tester.view.viewInsets = const FakeViewPadding(bottom: 900);
      addTearDown(tester.view.resetViewInsets);
      await tester.pump(const Duration(seconds: 1));
      expect(tester.testTextInput.isVisible, isTrue);

      session.terminal.keyInput(TerminalKey.enter);
      await settleSend(tester);
      // Still sliding down — the inset is not gone yet — when the harness redraws in a keyframe.
      tester.view.viewInsets = const FakeViewPadding(bottom: 500);
      await tester.pump(const Duration(milliseconds: 50));
      unawaited(
        session.handleBinary(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.keyframe,
            streamId: 'stream',
            seq: 0,
            bytes: Uint8List.fromList(
              utf8.encode('       ┃\r\n       ┃  \r\n       ┃\x1b[2;11H'),
            ),
            compressed: false,
            cols: 88,
            rows: 30,
          ),
        ),
      );
      await settleSend(tester);
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));
      expect(session.terminal.buffer.lines[1].getText(), contains('┃'));
      expect(tester.testTextInput.isVisible, isFalse);

      tester.view.viewInsets = FakeViewPadding.zero;
      // Past the wait the keyframe started for the pane's own resize.
      await tester.pump(const Duration(seconds: 2));
      expect(tester.testTextInput.isVisible, isFalse);
      await leave(tester);
    });

    testWidgets('goes once Send sends the task', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      await tester.pump();
      expect(tester.testTextInput.isVisible, isTrue);

      await tester.tap(sendButton);
      await settleSend(tester);
      emptyBox();
      await settleSend(tester);
      await tester.pump(const Duration(seconds: 1));
      expect(messages(), [typed]);
      expect(tester.testTextInput.isVisible, isFalse);
      await leave(tester);
    });

    testWidgets('stays up after a Return that sent nothing: the prompt still '
        'holds its text', (tester) async {
      typeStarter();
      await open(tester, line: OnboardingCopy.micSendIt);
      await tester.pump();

      // A file picked from a menu, say: the box redraws with its text still in it.
      session.terminal.keyInput(TerminalKey.enter);
      await settleSend(tester);
      session.outputTicks.value++;
      session.terminal.write('\x1b[2;1H\x1b[2K       ┃  $typed\x1b[2;54H');
      await settleSend(tester);
      await tester.pump(const Duration(seconds: 4));
      expect(tester.testTextInput.isVisible, isTrue);
      await leave(tester);
    });

    for (final line in [
      null,
      OnboardingCopy.micTalk,
      OnboardingCopy.micPickUp,
    ]) {
      testWidgets('is not raised outside the fresh hand-over: $line', (
        tester,
      ) async {
        await open(tester, line: line);
        await tester.pump();
        expect(tester.testTextInput.isVisible, isFalse);
        await leave(tester);
      });
    }
  });

  group('a fresh Claude Code', () {
    late TerminalSession claude;

    setUp(() {
      claude =
          TerminalSession(
              machineId: 'm',
              agentId: 'c',
              agentName: 'Agent',
              engineId: 'claude',
              send: (type, payload) async {
                sent.add((type, payload));
                return true;
              },
              sendBinary: (frame) async {
                sent.add(('keys', String.fromCharCodes(frame.bytes)));
                return true;
              },
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId = 'stream';
      app.adoptSessionForTest(claude);
    });

    String keys() => sent.where((e) => e.$1 == 'keys').map((e) => e.$2).join();

    /// Its computer lists it: a new session, which names no conversation.
    void listIt() {
      const machine = Machine(
        machineId: 'm',
        authMode: MachineAuthMode.remote,
        name: 'studio',
      );
      app.machineStates['m'] = MachineState(machine)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agents = [
          const Agent(
            id: 'c',
            name: 'c',
            engine: 'claude',
            terminalAvailable: true,
          ),
        ];
    }

    /// Claude Code's prompt between its rules, with [typed] in it and the cursor after it — written
    /// as the session writes output: the tick first, then the text. Its glyph is followed by a
    /// no-break space, as Claude Code draws it.
    void drawPrompt([String typed = '']) {
      claude.terminal.resize(60, 20);
      claude.outputTicks.value++;
      claude.terminal.write(
        '\x1b[H\x1b[2J${'─' * 60}\r\n❯\u00a0$typed\r\n${'─' * 60}'
        '\x1b[2;${3 + typed.length}H',
      );
    }

    /// Claude Code asking first, its cursor on the answer: a dialog where the prompt will be.
    void drawQuestion() {
      claude.terminal.resize(60, 20);
      claude.outputTicks.value++;
      claude.terminal.write(
        '\x1b[H\x1b[2J${'─' * 60}\r\n Do you want to proceed?\r\n'
        '❯ 1. Yes\r\n  2. No\r\n\r\n Esc to cancel · Enter to select'
        '\x1b[3;3H',
      );
    }

    testWidgets('a prompt that arrives in a keyframe gets the idea too', (
      tester,
    ) async {
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(keys(), isNot(contains(ideas.first)));

      // A keyframe swaps the screen and notifies the session; no output tick.
      claude.terminal.resize(60, 20);
      claude.terminal.write('${'─' * 60}\r\n❯\u00a0\r\n${'─' * 60}\x1b[2;3H');
      claude.notifyListeners();
      await settleSend(tester);
      expect(keys(), contains(ideas.first));
      expect(tester.testTextInput.isVisible, isTrue);
      await leave(tester);
    });

    testWidgets('a question first: no keyboard over it, the mic records an '
        'answer, and the prompt after it gets the idea', (tester) async {
      drawQuestion();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      await tester.pump(const Duration(milliseconds: 300));
      expect(tester.testTextInput.isVisible, isFalse);
      expect(keys(), isNot(contains(ideas.first)));

      await tester.tap(find.byType(VoiceMicButton));
      await settleSend(tester);
      expect(voice.status, VoiceInputStatus.listening);
      expect(recorder.starts, 1, reason: 'an answer is spoken');
      voice.clear();
      await settleSend(tester);

      // Answered on the computer: the prompt is drawn.
      drawPrompt();
      await settleSend(tester);
      await tester.pump(const Duration(milliseconds: 300));
      expect(keys(), contains(ideas.first));
      expect(tester.testTextInput.isVisible, isTrue);
      await leave(tester);
    });

    testWidgets('a question drawn as Send is tapped gets neither the task nor '
        'the keys that clear a prompt', (tester) async {
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      // Not drawn on the page yet: Send is still under the finger.
      drawQuestion();
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), isEmpty);
      expect(keys(), isEmpty);
      expect(app.firstSessionLine, isNotNull);
      await tester.pump(const Duration(milliseconds: 300));
      await leave(tester);
    });

    testWidgets('gets the first idea typed into its prompt, unsent, once the '
        'prompt is drawn', (tester) async {
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(keys(), isNot(contains(ideas.first)), reason: 'nothing drawn yet');

      drawPrompt();
      await settleSend(tester);
      expect(keys(), contains(ideas.first));
      expect(keys(), isNot(contains('\r')));
      expect(messages(), isEmpty);
      expect(tester.testTextInput.isVisible, isTrue);
      await leave(tester);
    });

    testWidgets('a prompt somebody typed into first is left alone', (
      tester,
    ) async {
      drawPrompt('my own words');
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(keys(), isNot(contains(ideas.first)));
      await leave(tester);
    });

    testWidgets('Send sends its prompt as last changed', (tester) async {
      drawPrompt();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      // Claude Code echoes the idea, and it is changed on the keyboard.
      drawPrompt('Explain this repo');
      await settleSend(tester);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), ['Explain this repo']);
      await leave(tester);
    });

    testWidgets('the offer reads what the prompt holds as it changes, whoever '
        'types, and Send sends that', (tester) async {
      drawPrompt();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      drawPrompt(ideas.first);
      await settleSend(tester);
      final offer = find.byType(FirstSessionSuggestion);
      final page = tester.widget(find.byType(TerminalPanel));

      // Someone at the computer: only the terminal's text changes.
      drawPrompt('Fix the footer');
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsOneWidget);
      expect(find.text(ideas.first), findsNothing);
      expect(
        tester.widget(find.byType(TerminalPanel)),
        same(page),
        reason: "only the offer's row is drawn again",
      );

      // Output that leaves the prompt as it is.
      final drawn = tester.widget(offer);
      for (final tip in ['one', 'two']) {
        claude.outputTicks.value++;
        claude.terminal.write('\x1b7\x1b[8;1H\x1b[2K$tip\x1b8');
        await settleSend(tester);
      }
      expect(tester.widget(offer), same(drawn));

      // The screen cleared, its prompt still on the way: what is offered stands.
      claude.outputTicks.value++;
      claude.terminal.write('\x1b[H\x1b[2J');
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsOneWidget);

      drawPrompt();
      await settleSend(tester);
      expect(find.text(ideas.first), findsOneWidget);

      drawPrompt('Fix the footer');
      await settleSend(tester);
      // Changed since the last frame: what goes is what the offer shows.
      drawPrompt('Fix the footer and');
      await tester.tap(sendButton);
      for (var i = 0; i < 4; i++) {
        await settleSend(tester);
      }
      expect(messages(), ['Fix the footer']);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });

    testWidgets('a screen half drawn is not read: the offer stands until its '
        'frame is whole', (tester) async {
      drawPrompt('Fix the footer');
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsOneWidget);

      claude.outputTicks.value++;
      claude.terminal.write('\x1b[?2026h\x1b[2;1H\x1b[2K❯\u00a0');
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsOneWidget);

      claude.outputTicks.value++;
      claude.terminal.write('Fix the header\x1b[?2026l');
      await settleSend(tester);
      expect(find.text('Fix the header'), findsOneWidget);
      await leave(tester);
    });

    testWidgets('output that comes many times a frame is read once a frame', (
      tester,
    ) async {
      final terminal = claude.terminal = _ReadCounter();
      drawPrompt('Fix the footer');
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);

      for (var i = 0; i < 20; i++) {
        drawPrompt('Fix the header $i');
        terminal.reads = 0;
        await tester.runAsync(() => Future<void>.delayed(Duration.zero));
        expect(terminal.reads, 0, reason: 'nothing is drawn yet');
      }
      await tester.pump();
      expect(terminal.reads, greaterThan(0));
      expect(find.text('Fix the header 19'), findsOneWidget);
      await leave(tester);
    });

    testWidgets('a paste goes by Return only while the prompt still holds it, '
        'never into what is drawn over it', (tester) async {
      const paste = 'read [Pasted text #1 +12 lines]';
      drawPrompt(paste);
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(find.text(paste), findsOneWidget);

      // A menu opened at the computer: Return there would pick what it points at.
      claude.outputTicks.value++;
      claude.terminal.write('\x1b[H\x1b[2J Select model\r\n  Opus\r\n  Haiku');
      await settleSend(tester);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(keys(), isEmpty);
      expect(messages(), isEmpty);

      drawPrompt(paste);
      await settleSend(tester);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(keys(), '\r');
      expect(messages(), isEmpty);
      await tester.pump(const Duration(seconds: 4));
      await leave(tester);
    });

    testWidgets("another terminal in the page's place: its own prompt is "
        "offered, never the last one's", (tester) async {
      drawPrompt('Fix the footer');
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsOneWidget);

      app.panes.removeWhere((pane) => pane.agentId == 'c');
      claude =
          TerminalSession(
              machineId: 'm',
              agentId: 'c',
              agentName: 'Agent',
              engineId: 'claude',
              send: (type, payload) async => true,
              sendBinary: (frame) async => true,
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId = 'stream';
      app.adoptSessionForTest(claude);
      claude.notifyListeners();
      await settleSend(tester);
      expect(find.text('Fix the footer'), findsNothing);
      expect(find.text(ideas.first), findsOneWidget);

      drawPrompt('Fix the header');
      await settleSend(tester);
      expect(find.text('Fix the header'), findsOneWidget);
      await leave(tester);
    });

    testWidgets('what is said replaces the task typed there', (tester) async {
      drawPrompt();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      drawPrompt(ideas.first);
      await speak(tester, 'add a login page');
      expect(messages(), ['add a login page']);
      // The task, typed as the page opened, is cleared before the words go.
      expect(
        keysBeforeMessage(),
        matches(RegExp('^${ideas.first}\x0b+\x15+\$')),
      );
      expect(app.firstSessionLine, isNull);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });

    testWidgets('its page gone before the words are heard out, they still '
        'replace the task left there', (tester) async {
      listIt();
      app.stateOf('m')!.messageOutcomeAvailable = true;
      drawPrompt();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      drawPrompt(ideas.first);
      final words = transcriber.pending = Completer<String>();
      await tester.tap(find.byType(VoiceMicButton));
      await settleSend(tester);
      await tester.tap(find.byType(VoiceMicButton));
      await settleSend(tester);
      expect(voice.status, VoiceInputStatus.transcribing);
      await leave(tester);

      words.complete('add a login page');
      for (var i = 0; i < 4; i++) {
        await settleSend(tester);
      }
      expect(messages(), ['add a login page']);
      expect(keysBeforeMessage(), contains('\x15'));
      app.sentMessages.clear();
    });

    for (final left in [ideas.first, 'in the web folder,']) {
      testWidgets('left and come back to with "$left" in its prompt: what is '
          'said replaces the task alone', (tester) async {
        drawPrompt();
        await open(
          tester,
          line: OnboardingCopy.micSayWhat,
          agent: 'c',
          page: 'c',
        );
        await settleSend(tester);
        drawPrompt(left);
        await leave(tester);
        sent.clear();

        await open(tester, page: 'c');
        expect(app.firstSessionLine, isNull);
        await speak(tester, 'add a login page');
        expect(messages(), ['add a login page']);
        expect(
          keysBeforeMessage(),
          left == ideas.first ? contains('\x15') : isEmpty,
        );
        await tester.pump(const Duration(seconds: 1));
        await leave(tester);
      });
    }

    testWidgets('words said on top of an answer replace the task that came as '
        'the question went', (tester) async {
      listIt();
      drawQuestion();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      await tester.pump(const Duration(milliseconds: 300));
      await speak(tester, 'yes and build a login page');
      expect(keys(), '1');

      drawPrompt();
      await settleSend(tester);
      await tester.pump(const Duration(milliseconds: 300));
      expect(keys(), '1${ideas.first}');
      drawPrompt(ideas.first);
      await tester.pump(const Duration(seconds: 1));
      await settleSend(tester);
      expect(messages(), ['build a login page']);
      expect(keysBeforeMessage(), contains('\x15'));
      expect(app.firstSessionLine, isNull);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });

    testWidgets('the microphone refused: its task stands, with its Send, and '
        'typing goes on', (tester) async {
      recorder.permitted = false;
      drawPrompt();
      await open(
        tester,
        line: OnboardingCopy.micSayWhat,
        agent: 'c',
        page: 'c',
      );
      await settleSend(tester);
      drawPrompt(ideas.first);
      await tester.tap(find.byType(VoiceMicButton));
      await settleSend(tester);
      // As anywhere the microphone is refused, and for as long.
      await tester.pump(const Duration(seconds: 10));
      expect(find.text('no mic access · allow it in settings'), findsOneWidget);
      expect(find.text(ideas.first), findsOneWidget);
      expect(keys(), ideas.first, reason: 'nothing cleared');
      expect(messages(), isEmpty);

      claude.terminal.textInput(' now');
      drawPrompt('${ideas.first} now');
      await settleSend(tester);
      expect(find.text('${ideas.first} now'), findsOneWidget);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), ['${ideas.first} now']);
      expect(app.firstSessionLine, isNull);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });
  });

  group('the mic stays the other way in', () {
    testWidgets(
      'it listens: what is said goes, once, in place of the task, and '
      'the suggestion goes',
      (tester) async {
        await open(tester, line: OnboardingCopy.micSayWhat);
        await tester.pump(const Duration(seconds: 5));
        expect(
          recorder.asks,
          0,
          reason: 'the microphone is asked for at a tap',
        );
        await speak(tester, 'add a login page');
        expect(recorder.asks, 1);
        expect(messages(), ['add a login page']);
        expect(app.firstSessionLine, isNull);
        expect(sendButton, findsNothing);
        expect(find.text(ideas.first), findsNothing);
        await tester.pump(const Duration(seconds: 3));

        await speak(tester, 'now add a test');
        expect(messages(), ['add a login page', 'now add a test']);
        await tester.pump(const Duration(seconds: 1));
        await leave(tester);
      },
    );

    testWidgets('no words heard: the task stands as it was', (tester) async {
      await open(tester, line: OnboardingCopy.micSayWhat);
      await speak(tester, '');
      expect(recorder.starts, 1);
      expect(messages(), isEmpty);
      expect(find.text('no words heard'), findsOneWidget);
      expect(find.text(ideas.first), findsOneWidget);
      expect(sendButton, findsOneWidget);
      await tester.pump(VoiceInputController.noticeLinger);
      await tester.pump();
      expect(find.text(OnboardingCopy.micSayWhat), findsOneWidget);
      await tester.tap(sendButton);
      await settleSend(tester);
      expect(messages(), [ideas.first]);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });

    testWidgets('a take whose words cannot be had is kept, as in any session, '
        'and a tap sends it', (tester) async {
      await open(tester, line: OnboardingCopy.micSayWhat);
      transcriber.fails = true;
      await speak(tester, 'add a login page');
      expect(messages(), isEmpty);
      expect(find.text('audio is kept · tap the mic to send'), findsOneWidget);
      transcriber.fails = false;
      await tester.tap(find.byType(VoiceMicButton));
      for (var i = 0; i < 4; i++) {
        await settleSend(tester);
      }
      expect(messages(), ['add a login page']);
      await tester.pump(const Duration(seconds: 1));
      await leave(tester);
    });

    for (final starter in [false, true]) {
      testWidgets('while a take is on, the suggestion and its line step aside, and are back when the take is dropped'
          '${starter ? ' (a starter Desktop typed)' : ''}', (tester) async {
        final line = starter
            ? OnboardingCopy.micSendIt
            : OnboardingCopy.micSayWhat;
        if (starter) typeStarter();
        await open(tester, line: line);
        expect(find.text(line), findsOneWidget);
        expect(sendButton, findsOneWidget);
        await tester.tap(find.byType(VoiceMicButton));
        await settleSend(tester);
        expect(voice.status, VoiceInputStatus.listening);
        // The line is not left standing over an empty row.
        expect(sendButton, findsNothing);
        expect(find.text(line), findsNothing);
        expect(find.byKey(const ValueKey('first-session-line')), findsNothing);
        // The take is thrown away, nothing was said: both are the way to start again.
        voice.clear();
        await tester.pump(const Duration(seconds: 3));
        await settleSend(tester);
        expect(sendButton, findsOneWidget);
        expect(find.text(line), findsOneWidget);
        expect(app.firstSessionLine, isNotNull);
        await leave(tester);
      });
    }
  });
}

/// Counts the reads of its screen.
class _ReadCounter extends Terminal {
  int reads = 0;

  @override
  Buffer get buffer {
    reads++;
    return super.buffer;
  }
}
