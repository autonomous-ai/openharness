import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/first_task.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/first_task_suggestion.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/terminal_title.dart';
import 'package:harness_mobile/phone/tty_controls.dart' show TtyFieldMic;
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';

const _text = 'also update the changelog';

/// Harness's own words, as the core says them (cli/src/lib/messageHolds.ts, sessionInput.ts).
const _refused =
    'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send '
    'the message again.';
const _waits =
    'Claude Code asked for permission just as your message was typed. Answer it, and your message is '
    'sent.';
const _notConfirmed =
    'The message delivery could not be confirmed. Check the agent before trying again.';

const _inPrompt =
    'Not sent: Claude Code asked you a question first. Answer it, then press Enter in its terminal to '
    'send your message, or clear it there.';

/// The longest refusal of a message from here, for Claude Code.
const _longestRefusal =
    'Claude Code is searching its prompt history (ctrl+r), where Enter would send an earlier prompt. '
    'Close it with ctrl+c in its terminal, then send the message again.';

/// The app's own.
const _waiting = 'Waiting';
const _mayNotBeSent = 'This may not have been sent. Check the agent first.';
const _pictureLeft =
    "The picture may still be in the agent's prompt. Check before adding it again.";
const _fileLeft =
    "The file may still be in the agent's prompt. Check before adding it again.";

/// Ids this phone gave no message.
const _anotherId = '0b9d6a52-3f0e-4c1b-9a55-6c2f1d7e8a01';
const _otherAgentsId = '5e1f7c34-8a2d-4b6f-8c19-2d3e4f5a6b7c';

final _uuid = matches(
  RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  ),
);

/// The first iPhone SE.
const Phone _smallest = (
  size: Size(320, 568),
  top: 20,
  bottom: 0,
  keyboard: 253,
);

final _box = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(TextField),
);
final _mic = find.byType(VoiceMicButton);

class _Conn extends EdgeConn {
  _Conn(super.answers, super.respond);

  /// While set, the list of agents is still on its way.
  Completer<void>? listing;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') await listing?.future;
    return super.request(type, payload: payload, timeout: timeout);
  }
}

/// The phone's agent page over agents `a` and `b` of the computer `m`, every message it sends
/// recorded, and what the computer then says of one.
class _Phone {
  _Phone(
    this.tester, {
    required bool outcomes,
    this.firstTask = false,
    this.textScale = 1,
  }) {
    conn = _Conn({
      'agents_list': {
        'agents': [
          for (final id in ['a', 'b'])
            agentJson(
              id,
              sessionId: firstTask && id == 'a' ? null : 'session-$id',
            ),
        ],
      },
      'session_get': {
        'events': [
          {
            'type': 'user_message',
            'payload': {'content': 'Fix the header'},
          },
          {
            'type': 'text_delta',
            'payload': {'content': 'Fixed.'},
          },
        ],
        'hasMore': false,
      },
    }, (type, _) => type == 'session_tail' ? _tail() : null)..handshaken = true;
    if (outcomes) {
      (conn.capabilities['features']! as Map)['messageOutcome'] = true;
    }
    app = edgeApp(
      agents: [
        // A new session has no conversation yet.
        edgeAgent('a', conversation: !firstTask),
        edgeAgent('b'),
      ],
      conn: conn,
    );
    app.stateOf('m')!.messageOutcomeAvailable = outcomes;
    // Its 2 s run on the test's clock.
    app.syncClock = tester.binding.clock.now;
    if (firstTask) {
      app.firstSessionLine = (
        machineId: 'm',
        agentId: 'a',
        text: OnboardingCopy.micSayWhat,
      );
    }
  }

  final WidgetTester tester;

  /// `a` is the onboarding's first session, its task not sent yet.
  final bool firstTask;
  final double textScale;
  late final _Conn conn;

  /// While set, a message is still on its way out.
  Completer<bool>? leaving;

  late final AppNotifier app;
  final ({
    VoiceInputController voice,
    FakeVoiceRecorder recorder,
    FakeTranscriber stt,
  })
  _voice = edgeVoice();

  /// What was typed in the terminals, a string for each time keys went.
  final List<String> keys = [];

  /// What the conversation's end holds when it is read, and how long before that it was asked.
  final List<({String ask, Duration ago})> conversation = [];

  Map<String, dynamic> _tail() {
    final now = DateTime.now().millisecondsSinceEpoch;
    return {
      'rows': [
        for (final (turn, row) in conversation.indexed)
          {
            'turn': turn,
            'at': now - row.ago.inMilliseconds,
            'ask': row.ask,
            'answer': '',
            'tools': '',
          },
      ],
      'hasMore': false,
      'total': conversation.length,
      'now': now,
    };
  }

  int get reads => conn.requests.where((type) => type == 'session_tail').length;

  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload,
  ];

  List<Object?> get sentTexts => [for (final m in messages) m['content']];

  TerminalSession get session => app.paneOfAgent('m', 'a')!.session!;

  TextEditingController get _field =>
      tester.widget<TextField>(_box).controller!;

  String get boxText => _field.text;

  VoiceMicFace get micFace => tester.widget<VoiceMicButton>(_mic).face;

  static final _live = find.byWidgetPredicate(
    (widget) => widget is Semantics && widget.properties.liveRegion == true,
  );

  /// What the page says, and a screen reader hears: the text of its live regions.
  List<String> get said => [
    for (final element
        in find
            .descendant(of: _live, matching: find.byType(RichText))
            .evaluate())
      (element.widget as RichText).text.toPlainText(),
  ];

  Future<void> openTerminal(String agentId) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: agentId,
      agentName: agentId,
      engineId: 'claude',
      send: (type, payload) async {
        conn.frames.add((type, payload));
        return type != 'message' || (await leaving?.future ?? true);
      },
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.add(utf8.decode(frame.bytes));
        }
        return true;
      },
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
  }

  Future<void> show(String agentId) async {
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          key: ValueKey(agentId),
          notifier: app,
          machineId: 'm',
          agentId: agentId,
          voice: _voice.voice,
        ),
        textScale: textScale,
      ),
    );
    await frames(tester);
  }

  Future<void> type(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
  }

  /// The keyboard's caret.
  Future<void> caretAt(int offset) async {
    tester.testTextInput.updateEditingValue(
      TextEditingValue(
        text: boxText,
        selection: TextSelection.collapsed(offset: offset),
      ),
    );
    await tester.pump();
  }

  int get caret => _field.selection.extentOffset;

  /// [label] tapped in the agent's menu.
  Future<void> inMenu(String label) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
    await tester.tap(find.text(label));
    await frames(tester);
  }

  Future<void> tapSend() async {
    final before = messages.length;
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump();
    expect(messages, hasLength(before + 1), reason: 'the message left');
    expect(boxText, isEmpty, reason: 'the box clears as it leaves');
  }

  Future<void> send(String text) async {
    await type(text);
    await tapSend();
    expect(messages.last['content'], text);
  }

  Future<void> speak(String words) async {
    _voice.stt.replies.add(words);
    await tester.tap(_mic);
    await tester.pump();
    expect(_voice.voice.status, VoiceInputStatus.listening);
    await tester.tap(_mic);
    await frames(tester);
    expect(messages.last['content'], words);
  }

  /// The computer says what became of the [message]th message sent, or of the one with [id].
  Future<void> outcome(
    String state, {
    int message = 0,
    String? id,
    String? words,
    String agentId = 'a',
  }) => _event(agentId, 'message_outcome', {
    'messageId': id ?? messages[message]['messageId'],
    'state': state,
    'message': ?words,
  });

  Future<void> _event(
    String agentId,
    String type,
    Map<String, dynamic> payload, {
    bool replay = false,
  }) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      if (replay) 'replay': true,
      'agentId': agentId,
      'dbSessionId': 'session-$agentId',
      'payload': payload,
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// The `error` a turn, or a message from an older app, ends with.
  Future<void> error(String words) => _event('a', 'error', {'message': words});

  Future<void> turnStarts([String text = _text]) =>
      _event('a', 'turn_started', {'userMessage': text});

  /// [replay]: read again from the agent's history.
  Future<void> turnEnds({bool replay = false}) =>
      _event('a', 'turn_ended', const {}, replay: replay);

  /// The agent asks the person something, in the middle of its turn.
  Future<void> asks([String id = 'q1']) => _event('a', 'commander_question', {
    'requestId': id,
    'questions': [
      {
        'key': 'k',
        'q': 'Which changelog?',
        'options': ['The app', 'The CLI'],
      },
    ],
  });

  Future<void> answered([String id = 'q1']) =>
      _event('a', 'commander_question_close', {'requestId': id});

  /// What the computer says as an app connects: every question still open on it.
  Future<void> stillOpen(List<String> ids) =>
      _event('a', 'commander_questions_open', {'requestIds': ids});

  /// The last message is refused while a question was open: [question] is what the computer says of it.
  Future<void> refusedFor(Object? question) => _event('a', 'message_outcome', {
    'messageId': messages.last['messageId'],
    'state': 'refused',
    'message': _refused,
    'question': question,
  });

  Future<void> showsChat(bool chat) async {
    await chatViewStore.setShowsChat('m', 'a', chat);
    await frames(tester);
  }

  /// The keyboard comes up over the terminal, [press] is Enter there, and it goes down: over the mic, which it hides, is
  /// the line. [bytes] went.
  Future<void> inTerminal(
    Future<void> Function() press, [
    String bytes = '\r',
  ]) async {
    await tester.tapAt(
      tester.getTopLeft(find.byType(TerminalView)) + const Offset(40, 60),
    );
    await frames(tester);
    raiseKeyboard(tester);
    await frames(tester);
    keys.clear();
    await press();
    await tester.pump(const Duration(milliseconds: 50));
    expect(keys, [bytes]);
    await barKey('▾');
    lowerKeyboard(tester);
    await frames(tester);
  }

  /// The keyboard's own Return.
  Future<void> keyboardReturn() =>
      tester.testTextInput.receiveAction(TextInputAction.newline);

  /// [label] on the bar over the keyboard.
  Future<void> barKey(String label) async {
    await tester.ensureVisible(find.text(label));
    await tester.pump();
    await tester.tap(find.text(label));
  }

  /// The phone's line to the computer goes, and comes back with its terminal.
  Future<void> dropAndReconnect() async {
    await drop();
    await reconnect();
  }

  Future<void> drop() async {
    app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    await tester.pump(const Duration(milliseconds: 100));
  }

  Future<void> reconnect() async {
    app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await frames(tester);
  }

  /// A picture, or the file [name], put in the agent's prompt as `+` does.
  Future<void> attach({String? name}) async {
    final bytes = Uint8List(8);
    final pasting = name == null
        ? session.pasteImage(bytes)
        : session.pasteFile(name, bytes);
    await tester.pump();
    await session.handleFrame('terminal_chunked_upload_begin_result', {
      'streamId': session.streamId,
      'accepted': true,
    });
    await tester.pump();
    await session.handleFrame(
      name == null
          ? 'terminal_paste_image_result'
          : 'terminal_paste_file_result',
      {'streamId': session.streamId},
    );
    expect(
      await pasting,
      UploadEnd.pasted,
      reason: 'the attachment is in the prompt',
    );
    await tester.pump();
  }

  /// Takes the page down and runs its clocks out.
  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

/// A message sent from the phone, and what the person sees of what became of it.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(
    WidgetTester tester, {
    bool chat = true,
    bool outcomes = true,
    bool firstTask = false,
    Phone size = largePhone,
    double textScale = 1,
  }) async {
    setPhone(tester, size);
    await chatViewStore.setChatByDefault(chat);
    final phone = _Phone(
      tester,
      outcomes: outcomes,
      firstTask: firstTask,
      textScale: textScale,
    );
    for (final id in ['b', 'a']) {
      await phone.openTerminal(id);
    }
    await phone.show('a');
    if (chat) {
      expect(find.text('Fix the header'), findsOneWidget);
      expect(phone.said, isEmpty);
    }
    return phone;
  }

  group('whether the computer says what became of a message', () {
    /// `m`'s terminal answer read by the app, [known] being what the app held before it.
    Future<bool> read({
      required bool known,
      Map<String, Object?> says = const {},
      bool fails = false,
    }) async {
      final conn = EdgeConn(
        {
          'agents_list': {
            'agents': [agentJson('a')],
          },
        },
        (type, _) => fails && type == 'terminal_capabilities'
            ? throw const WsRequestTimeout('terminal_capabilities')
            : null,
      )..handshaken = true;
      conn.capabilities['features'] = says;
      final app = edgeApp(conn: conn);
      addTearDown(app.dispose);
      app.stateOf('m')!.messageOutcomeAvailable = known;
      await app.reloadMachineData('m');
      expect(conn.requests, contains('terminal_capabilities'));
      return app.stateOf('m')!.messageOutcomeAvailable;
    }

    test('one that says it', () async {
      expect(await read(known: false, says: {'messageOutcome': true}), isTrue);
    });

    test('one from before it', () async {
      expect(await read(known: true), isFalse);
    });

    test('one that does not answer', () async {
      expect(await read(known: true, fails: true), isFalse);
    });
  });

  group('in Chat', () {
    testWidgets(
      'a refused message: its words over the box, its text back in it',
      (tester) async {
        final phone = await open(tester);
        await phone.send(_text);

        await phone.outcome('refused', words: _refused);
        expect(phone.said, [_refused]);
        expect(
          tester.getRect(find.text(_refused)).bottom,
          lessThanOrEqualTo(tester.getRect(_box).top),
        );
        expect(phone.boxText, _text);

        await phone.type('');
        expect(phone.said, isEmpty);
        expect(phone.messages.single['messageId'], _uuid);
        await phone.close();
      },
    );

    testWidgets('text typed since stays under it, and the caret where it was', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.send(_text);
      await phone.type('next');
      phone._field.selection = const TextSelection.collapsed(offset: 2);
      await tester.pump();

      await phone.outcome('refused', words: _refused);
      expect(phone.boxText, '$_text\n\nnext');
      expect(
        phone._field.selection,
        const TextSelection.collapsed(offset: '$_text\n\n'.length + 2),
      );
      await phone.close();
    });

    testWidgets('several come back in the order they were sent', (
      tester,
    ) async {
      final phone = await open(tester);
      for (final text in ['one', 'two', 'three']) {
        await phone.send(text);
      }
      for (final message in [2, 0, 1]) {
        await phone.outcome('refused', message: message, words: _refused);
      }
      expect(phone.boxText, 'one\n\ntwo\n\nthree');
      expect(phone.said, [_refused]);
      await phone.close();
    });

    testWidgets(
      "another message's outcome, another agent's, and a turn's error show nothing",
      (tester) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.outcome('refused', id: _anotherId, words: _inPrompt);
        await phone.outcome(
          'refused',
          id: _otherAgentsId,
          agentId: 'b',
          words: _inPrompt,
        );
        await phone.error('The turn failed.');
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);

        // Its own still shows.
        await phone.outcome('refused', words: _refused);
        expect(phone.said, [_refused]);
        expect(phone.boxText, _text);
        await phone.close();
      },
    );

    group('what just came back is not sent by the same press', () {
      /// Send, now that the person has had time to see it: [text] goes.
      Future<void> goesByChoice(
        WidgetTester tester,
        _Phone phone,
        String text,
      ) async {
        expect(phone.messages, hasLength(1));
        expect(phone.boxText, text);
        await tester.pump(const Duration(milliseconds: 600));
        await phone.tapSend();
        expect(phone.messages.last['content'], text);
        await phone.close();
      }

      for (final (how, left) in [
        ('refused', true),
        ('that never left', false),
      ]) {
        testWidgets('Send tapped twice, on one $how', (tester) async {
          final phone = await open(tester);
          await phone.type(_text);
          phone.leaving = Completer()..complete(left);
          await tester.tap(find.byTooltip('Send'));
          await tester.pump();
          if (left) await phone.outcome('refused', words: _refused);
          phone.leaving = null;
          await tester.pump(const Duration(milliseconds: 240));
          expect(phone.boxText, _text);
          await tester.tap(find.byTooltip('Send'));
          await tester.pump();
          await goesByChoice(tester, phone, _text);
        });
      }

      testWidgets('Send for the next message, as one comes back over it', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.type('next');
        await phone.outcome('refused', words: _refused);
        await tester.tap(find.byTooltip('Send'));
        await tester.pump();
        await goesByChoice(tester, phone, '$_text\n\nnext');
      });

      testWidgets('Send for the next message, typed onto one just back', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.outcome('refused', words: _refused);
        await phone.type('${_text}y');
        await tester.tap(find.byTooltip('Send'));
        await tester.pump();
        await goesByChoice(tester, phone, '${_text}y');
      });

      testWidgets("Send later goes, the phone's clock set back meanwhile", (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.outcome('refused', words: _refused);
        phone.app.syncClock = () =>
            tester.binding.clock.now().subtract(const Duration(hours: 1));
        await goesByChoice(tester, phone, _text);
      });

      testWidgets("the keyboard's Return sends nothing", (tester) async {
        final phone = await open(tester);
        await phone.send(_text);
        await tester.showKeyboard(_box);
        await phone.outcome('refused', words: _refused);
        await phone.keyboardReturn();
        await tester.pump();
        await goesByChoice(tester, phone, _text);
      });

      testWidgets('Send again while the refused one is still on its way out', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.type(_text);
        final leaving = phone.leaving = Completer();
        await phone.tapSend();
        await phone.outcome('refused', words: _refused);
        await tester.pump(const Duration(milliseconds: 600));
        await tester.tap(find.byTooltip('Send'));
        await tester.pump();
        leaving.complete(true);
        await tester.pump();
        await goesByChoice(tester, phone, _text);
      });
    });

    testWidgets('one that waits says so after 2 s', (tester) async {
      final phone = await open(tester);
      await phone.send(_text);
      await tester.pump(const Duration(milliseconds: 1900));
      expect(phone.said, isEmpty);
      await tester.pump(const Duration(milliseconds: 200));
      expect(phone.said, [_waiting]);
      expect(phone.boxText, isEmpty);
      await phone.outcome('waiting', words: _waits);
      expect(phone.said, [_waits]);
      // The agent has it, and has not read it.
      await phone.outcome('sent');
      expect(phone.said, [_waiting]);
      expect(phone.boxText, isEmpty);
      await phone.turnStarts();
      expect(phone.said, isEmpty);
      await phone.turnEnds();

      for (final text in ['one', 'two', 'three']) {
        await phone.send(text);
      }
      await tester.pump(const Duration(milliseconds: 2100));
      expect(phone.said, [_waiting, _waiting, _waiting]);
      for (final message in [1, 2, 3]) {
        await phone.outcome('sent', message: message);
      }
      expect(phone.said, [_waiting, _waiting, _waiting]);
      for (final text in ['one', 'two', 'three']) {
        await phone.turnStarts(text);
      }
      expect(phone.said, isEmpty);
      await phone.turnEnds();

      // One read at once never says it.
      await phone.send('four');
      await phone.turnStarts('four');
      await phone.outcome('sent', message: 4);
      await tester.pump(const Duration(seconds: 3));
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets("left in the agent's prompt: the words, and the box as it is", (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.send(_text);
      await phone.type('next');
      await phone.outcome('in_prompt', words: _inPrompt);
      expect(phone.said, [_inPrompt]);
      expect(phone.boxText, 'next');

      await phone.turnStarts();
      expect(phone.said, isEmpty);
      expect(phone.boxText, 'next');
      await phone.close();
    });

    for (final (name, press) in [
      ("the keyboard's Return", (_Phone phone) => phone.keyboardReturn()),
      ("the bar's Enter", (_Phone phone) => phone.barKey('⏎')),
    ]) {
      testWidgets(
        "left in the agent's prompt by a question mid-turn: $name in its terminal takes the line, not the one that answers",
        (tester) async {
          final phone = await open(tester);
          await phone.turnStarts();
          await phone.send(_text);
          await phone.asks();
          await phone.outcome('in_prompt', words: _inPrompt);
          expect(phone.said, [_inPrompt]);

          await phone.showsChat(false);
          await phone.inTerminal(() => press(phone));
          expect(find.text(_inPrompt), findsOneWidget);
          await phone.answered();
          await phone.inTerminal(() => phone.barKey('↵'), '\x1b\r');
          expect(find.text(_inPrompt), findsOneWidget);

          // It joins the turn that runs: none starts, and the computer says nothing more.
          await phone.inTerminal(() => press(phone));
          expect(find.text(_inPrompt), findsNothing);
          await phone.showsChat(true);
          expect(phone.said, isEmpty);
          expect(phone.boxText, isEmpty);
          expect(phone.reads, 0);
          await phone.close();
        },
      );
    }

    testWidgets(
      "left in the agent's prompt, and Enter pressed at another computer: the turn's end looks for it once",
      (tester) async {
        final phone = await open(tester);
        await phone.turnStarts();
        await phone.send(_text);
        await phone.asks();
        await phone.outcome('in_prompt', words: _inPrompt);
        await phone.answered();
        final before = phone.reads;

        await phone.turnEnds();
        expect(phone.reads - before, 1);
        expect(phone.said, [_inPrompt]);
        expect(phone.boxText, isEmpty);

        phone.conversation.add((ask: _text, ago: Duration.zero));
        await phone.turnEnds();
        expect(phone.reads - before, 2);
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);

        await phone.turnEnds();
        expect(phone.reads - before, 2);
        await phone.close();
      },
    );

    testWidgets(
      "a refused message's line that names no question stays through Enter, an answer and a turn's end",
      (tester) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.outcome('refused', words: _refused);
        await phone.showsChat(false);
        await phone.inTerminal(phone.keyboardReturn);
        await phone.asks();
        await phone.answered();
        await phone.stillOpen([]);
        await phone.turnEnds();
        await phone.showsChat(true);
        expect(phone.said, [_refused]);
        expect(phone.boxText, _text);
        expect(phone.reads, 0);
        await phone.close();
      },
    );

    group('refused for an open question', () {
      /// No line, and the text still in the box, not sent: Send sends it, once.
      Future<void> onlyTheLineWent(
        WidgetTester tester,
        _Phone phone, {
        int sent = 1,
      }) async {
        expect(phone.said, isEmpty);
        expect(phone.boxText, _text);
        expect(phone.messages, hasLength(sent));

        await tester.pump(const Duration(milliseconds: 600));
        await phone.tapSend();
        expect(phone.messages.last['content'], _text);
        await phone.outcome('sent', message: sent);
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);
      }

      testWidgets("its line goes with that one's answer, no other's", (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});
        await phone.answered('q0');
        expect(phone.said, [_refused]);
        expect(phone.boxText, _text);

        // Said again, it is still that one.
        await phone.asks();
        expect(phone.said, [_refused]);
        await phone.answered();
        await onlyTheLineWent(tester, phone);
        await phone.close();
      });

      testWidgets(
        "its line doesn't speak for the question that takes its place",
        (tester) async {
          final phone = await open(tester);
          await phone.asks();
          await phone.send('one');
          await phone.refusedFor({'id': 'q1'});
          // The computer says no close between the two.
          await phone.asks('q2');
          expect(phone.said, isEmpty);
          expect(phone.boxText, 'one');

          await tester.pump(const Duration(milliseconds: 600));
          await phone.send('two');
          await phone.refusedFor({'id': 'q2'});
          expect(phone.said, [_refused]);
          await phone.answered('q2');
          expect(phone.said, isEmpty);
          expect(phone.boxText, 'two');
          expect(phone.messages, hasLength(2));
          await phone.close();
        },
      );

      testWidgets("its line goes at the turn's end too", (tester) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});
        expect(phone.said, [_refused]);
        await phone.turnEnds();
        await onlyTheLineWent(tester, phone);
        await phone.close();
      });

      testWidgets("one with no id: its line goes at the turn's end", (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor(const {});
        await phone.answered();
        await phone.stillOpen([]);
        // An earlier turn's, read again.
        await phone.turnEnds(replay: true);
        expect(phone.said, [_refused]);
        await phone.turnEnds();
        await onlyTheLineWent(tester, phone);
        await phone.close();
      });

      for (final said in const [
        null,
        'q1',
        ['q1'],
        {'id': 1},
        {'id': ''},
      ]) {
        testWidgets('one said as $said is none: its line stays', (
          tester,
        ) async {
          final phone = await open(tester);
          await phone.asks();
          await phone.send(_text);
          await phone.refusedFor(said);
          await phone.answered();
          await phone.turnEnds();
          expect(phone.said, [_refused]);
          expect(phone.boxText, _text);
          await phone.close();
        });
      }

      testWidgets('answered while the phone was away', (tester) async {
        final phone = await open(tester);
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});
        await tester.pump(const Duration(seconds: 1));
        // Losing the computer answers nothing: the chat goes on saying that a question is asked, too.
        // The question in the computer's words (#6254).
        const both = ['Which changelog?', _refused];
        expect(phone.said, both);
        await phone.drop();
        expect(phone.said, both);
        await phone.reconnect();
        expect(phone.said, both);
        await phone.asks();
        await phone.stillOpen(['q0', 'q1']);
        expect(phone.said, both);
        expect(phone.boxText, _text);

        await phone.dropAndReconnect();
        await phone.asks('q2');
        await phone.stillOpen(['q2']);
        await onlyTheLineWent(tester, phone);
        await phone.close();
      });

      testWidgets('asked again and still open past the turn: its line stands', (
        tester,
      ) async {
        final phone = await open(tester);
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});
        await phone.answered();
        expect(phone.said, isEmpty);

        // The same words have the same id, as the menu at a usage limit does each time.
        await phone.asks();
        await phone.turnEnds();
        await tester.pump(const Duration(milliseconds: 600));
        await phone.tapSend();
        await phone.refusedFor({'id': 'q1'});
        expect(phone.said, [_refused]);
        expect(phone.boxText, _text);
        await phone.answered();
        await onlyTheLineWent(tester, phone, sent: 2);
        await phone.close();
      });

      testWidgets("sent again and it can't go: the line is back only while the "
          'question is open', (tester) async {
        final phone = await open(tester);
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});

        // Its terminal shows no question, so once the phone had time to read it the chat says that one is asked
        // (#6101), beside what became of the words in the box, and until it is answered.
        const asked = 'Which changelog?';
        await tester.pump(const Duration(seconds: 1));
        expect(phone.said, [asked, _refused]);

        Future<void> cannotGo({
          required List<String> beside,
          bool answered = false,
        }) async {
          await tester.pump(const Duration(milliseconds: 600));
          final leaving = phone.leaving = Completer();
          await phone.tapSend();
          expect(phone.said, beside);
          if (answered) await phone.answered();
          phone.leaving = null;
          leaving.complete(false);
          await frames(tester);
          expect(phone.boxText, _text);
        }

        await cannotGo(beside: [asked]);
        expect(phone.said, [asked, _refused]);
        await cannotGo(beside: [asked], answered: true);
        expect(phone.said, isEmpty);
        await cannotGo(beside: []);
        await onlyTheLineWent(tester, phone, sent: 4);
        await phone.close();
      });
    });

    testWidgets('stopped by the person: nothing', (tester) async {
      final phone = await open(tester);
      await phone.send(_text);
      await tester.pump(const Duration(milliseconds: 2100));
      expect(phone.said, [_waiting]);

      await phone.outcome('cancelled');
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets('not known: the conversation is read once', (tester) async {
      final phone = await open(tester);
      // Asked with the same words an hour ago: not this message.
      phone.conversation.add((ask: _text, ago: const Duration(hours: 1)));
      await phone.send(_text);
      await phone.outcome('unknown');
      expect(phone.said, [_mayNotBeSent]);
      expect(phone.boxText, _text);
      expect(phone.reads, 1);

      // Harness's own words, when it has some.
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('one');
      await phone.outcome('unknown', message: 1, words: _notConfirmed);
      expect(phone.said, [_notConfirmed]);
      expect(phone.boxText, 'one');
      expect(phone.reads, 2);

      // There since the send: it was sent.
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('two');
      phone.conversation.add((ask: 'two', ago: Duration.zero));
      await phone.outcome('unknown', message: 2, words: _notConfirmed);
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);
      expect(phone.reads, 3);
      await phone.close();
    });

    testWidgets(
      'a lost connection with no outcome: read once when the computer is back',
      (tester) async {
        final phone = await open(tester);
        await phone.send(_text);
        await phone.dropAndReconnect();
        expect(phone.said, [_mayNotBeSent]);
        expect(phone.boxText, _text);
        expect(phone.reads, 1);

        // Its outcome comes after all.
        await phone.outcome('sent');
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);

        // Not out from under the person's own change.
        await phone.send('one');
        await phone.dropAndReconnect();
        expect(phone.boxText, 'one');
        await phone.type('one more');
        await phone.outcome('sent', message: 1);
        expect(phone.boxText, 'one more');
        await phone.close();
      },
    );

    testWidgets(
      'sent once the computer is back, before its agents are listed: only the one from before is looked for',
      (tester) async {
        final phone = await open(tester);
        await phone.send('first');
        await phone.drop();
        final listing = phone.conn.listing = Completer();
        await phone.reconnect();
        await phone.send('second');
        phone.conn.listing = null;
        listing.complete();
        await frames(tester);
        expect(phone.reads, 1);
        expect(phone.said, [_mayNotBeSent]);
        expect(phone.boxText, 'first');

        // It still waits, for the turn to end say.
        await phone.type('');
        await tester.pump(const Duration(seconds: 2));
        await tester.pump();
        expect(phone.said, [_waiting]);
        await phone.outcome('sent', message: 1);
        await phone.turnStarts('second');
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);
        await phone.close();
      },
    );

    testWidgets('one sent on a connection that is lost too is looked for', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.drop();
      final listing = phone.conn.listing = Completer();
      await phone.reconnect();
      await phone.send(_text);
      await phone.drop();
      phone.conn.listing = null;
      listing.completeError(StateError('closed'));
      await tester.pump();
      await phone.reconnect();
      expect(phone.reads, 1);
      expect(phone.said, [_mayNotBeSent]);
      expect(phone.boxText, _text);
      await phone.close();
    });

    testWidgets(
      'sent again unedited keeps its id; edited, or once its outcome was heard, it gets a new one',
      (tester) async {
        final phone = await open(tester);
        Object? id(int message) => phone.messages[message]['messageId'];
        await phone.send(_text);
        await phone.dropAndReconnect();
        expect(phone.boxText, _text);
        await phone.tapSend();
        expect(id(0), _uuid);
        expect(id(1), id(0));

        await phone.dropAndReconnect();
        expect(phone.boxText, _text);
        await phone.send('$_text, please');
        expect(id(2), _uuid);
        expect(id(2), isNot(id(0)));

        await phone.outcome('refused', message: 2, words: _refused);
        expect(phone.boxText, '$_text, please');
        await tester.pump(const Duration(milliseconds: 600));
        await phone.tapSend();
        expect(id(3), _uuid);
        expect(id(3), isNot(id(2)));
        await phone.close();
      },
    );

    testWidgets('typed words and their caret stay through Show terminal, and '
        'through the list', (tester) async {
      addTearDown(() => chatViewStore.setShowsChat('m', 'a', true));
      final phone = await open(tester);
      await phone.type('half a thought');
      await phone.caretAt(6);
      await phone.inMenu('Show terminal');
      expect(_box, findsNothing);
      await phone.inMenu('Show chat');
      expect(phone.boxText, 'half a thought');
      expect(phone.caret, 6);

      await tester.pumpWidget(const SizedBox());
      await phone.show('b');
      expect(phone.boxText, isEmpty);
      await phone.show('a');
      expect(phone.boxText, 'half a thought');
      expect(phone.caret, 6);

      // Sent, nothing of it is left to come back to.
      await phone.tapSend();
      await phone.inMenu('Show terminal');
      await phone.inMenu('Show chat');
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets('a person who looked at another agent finds it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.send(_text);
      await phone.show('b');
      await phone.outcome('refused', words: _refused);
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);

      await phone.show('a');
      expect(phone.said, [_refused]);
      expect(phone.boxText, _text);

      await phone.show('b');
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    for (final (name, size, textScale, keyboard) in [
      ('a small phone', _smallest, 1.0, false),
      ('a small phone, the keyboard up', _smallest, 1.0, true),
      ('the largest text, the keyboard up', smallPhone, 19 / 14, true),
    ]) {
      testWidgets(
        'the longest words are not cut, and Send stays in reach: $name',
        (tester) async {
          const words = '$_longestRefusal $_pictureLeft';
          final phone = await open(tester, size: size, textScale: textScale);
          await phone.attach();
          await phone.send(_text);
          await phone.type('one\ntwo\nthree\nfour\nfive\nsix\nseven');
          if (keyboard) {
            raiseKeyboard(tester);
            await frames(tester);
          }
          await phone.outcome('refused', words: _longestRefusal);
          expect(phone.said, [words]);

          final line = find.text(words);
          final screen =
              size.size.height - (keyboard ? size.keyboard : size.bottom);
          expect(
            tester.getRect(find.byTooltip('Send')).bottom,
            lessThan(screen),
          );
          // What to do comes last, so its end is in sight; its start is a swipe away.
          expect(
            tester.getRect(line).bottom,
            lessThanOrEqualTo(tester.getRect(_box).top),
          );
          expect(tester.getRect(line).left, greaterThanOrEqualTo(0));
          expect(
            tester.getRect(line).right,
            lessThanOrEqualTo(size.size.width),
          );
          await tester.dragFrom(
            tester.getRect(line).bottomCenter - const Offset(0, 8),
            const Offset(0, 400),
          );
          await frames(tester);
          // The title ends in a fade 12 px high.
          expect(
            tester.getRect(line).top,
            greaterThanOrEqualTo(
              tester.getRect(find.byType(TerminalTitle)).bottom - 12,
            ),
          );
          await phone.close();
        },
      );
    }

    testWidgets('an older computer does as today', (tester) async {
      final phone = await open(tester, outcomes: false);
      await phone.send(_text);
      expect(phone.messages.single, isNot(contains('messageId')));
      await phone.error(_refused);
      await tester.pump(const Duration(seconds: 3));
      expect(phone.said, isEmpty);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets("a picture that doesn't come back is said", (tester) async {
      final phone = await open(tester);
      await phone.attach();
      await phone.send(_text);
      await phone.outcome('refused', words: _refused);
      expect(phone.said.join(' '), '$_refused $_pictureLeft');
      expect(phone.boxText, _text);

      // Said once: the next message left nothing behind.
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('one');
      await phone.outcome('refused', message: 1, words: _refused);
      expect(phone.said, [_refused]);

      await phone.attach(name: 'notes.md');
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('two');
      await phone.outcome('refused', message: 2, words: _refused);
      expect(phone.said.join(' '), '$_refused $_fileLeft');

      // In the prompt beside its text, it is where it should be.
      await phone.attach();
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('three');
      await phone.outcome('in_prompt', message: 3, words: _inPrompt);
      expect(phone.said, [_inPrompt]);
      await phone.close();
    });

    group('refused for an open question with something attached: once that is over only what stayed in the prompt is '
        'said', () {
      /// [note] alone, and the text still in the box: Send sends it, once, and [note] goes.
      Future<void> onlyTheNoteStays(
        WidgetTester tester,
        _Phone phone,
        String note, {
        int sent = 1,
      }) async {
        expect(phone.said, [note]);
        expect(phone.boxText, _text);
        expect(phone.messages, hasLength(sent));

        await tester.pump(const Duration(milliseconds: 600));
        await phone.tapSend();
        expect(phone.messages.last['content'], _text);
        expect(phone.said, isEmpty);
        await phone.outcome('sent', message: sent);
        expect(phone.said, isEmpty);
        expect(phone.boxText, isEmpty);
      }

      testWidgets('a picture, and the question is answered', (tester) async {
        final phone = await open(tester);
        await phone.attach();
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});
        expect(phone.said.join(' '), '$_refused $_pictureLeft');
        await phone.answered();
        expect(phone.said, [_pictureLeft]);

        // Nothing that ends later takes it, only the text.
        await phone.stillOpen([]);
        await phone.turnEnds();
        await onlyTheNoteStays(tester, phone, _pictureLeft);
        await phone.close();
      });

      testWidgets('a file, and the turn ends', (tester) async {
        final phone = await open(tester);
        await phone.attach(name: 'notes.md');
        await phone.send(_text);
        await phone.refusedFor(const {});
        expect(phone.said.join(' '), '$_refused $_fileLeft');
        await phone.turnEnds();
        expect(phone.said, [_fileLeft]);
        await phone.type('');
        expect(phone.said, isEmpty);
        await phone.close();
      });

      testWidgets("sent again and it can't go", (tester) async {
        final phone = await open(tester);
        await phone.attach();
        await phone.asks();
        await phone.send(_text);
        await phone.refusedFor({'id': 'q1'});

        // Answered while it is on its way out, then before.
        for (final answered in [false, true]) {
          await tester.pump(const Duration(milliseconds: 600));
          final leaving = phone.leaving = Completer();
          await phone.tapSend();
          if (!answered) await phone.answered();
          expect(phone.said, isEmpty);
          phone.leaving = null;
          leaving.complete(false);
          await frames(tester);
          expect(phone.said, [_pictureLeft]);
          expect(phone.boxText, _text);
        }
        await onlyTheNoteStays(tester, phone, _pictureLeft, sent: 3);
        await phone.close();
      });
    });

    testWidgets('a picture goes with the message that takes it', (
      tester,
    ) async {
      final phone = await open(tester);
      const left = '$_refused $_pictureLeft';

      // It lands while another message is on its way out.
      var leaving = phone.leaving = Completer();
      await phone.send('one');
      await phone.attach();
      phone.leaving = null;
      leaving.complete(true);
      await frames(tester);
      await phone.outcome('sent');
      await phone.turnStarts('one');
      await phone.turnEnds();
      await phone.send(_text);
      await phone.outcome('refused', message: 1, words: _refused);
      expect(phone.said.join(' '), left);

      // The message that took it didn't go.
      await phone.attach();
      leaving = phone.leaving = Completer();
      await tester.pump(const Duration(milliseconds: 600));
      await phone.send('two');
      phone.leaving = null;
      leaving.complete(false);
      await frames(tester);
      expect(phone.boxText, 'two');
      await tester.pump(const Duration(milliseconds: 600));
      await phone.tapSend();
      await phone.outcome('refused', message: 3, words: _refused);
      expect(phone.said.join(' '), left);
      await phone.close();
    });
  });

  group('in the terminal view', () {
    /// The first message, [text], is refused: its words over the mic, and the mic sends it again, or
    /// deletes it.
    Future<void> goesAgainFromTheMic(
      WidgetTester tester,
      _Phone phone,
      String text,
    ) async {
      await phone.outcome('refused', words: _refused);
      expect(phone.said, [_refused]);
      expect(
        tester.getRect(find.text(_refused)).bottom,
        lessThanOrEqualTo(tester.getRect(_mic).top),
      );
      expect(phone.micFace, VoiceMicFace.retry);

      await tester.pump(const Duration(milliseconds: 600));
      await tester.tap(_mic);
      await frames(tester);
      expect(phone.sentTexts, [text, text]);
      await phone.outcome('sent', message: 1);
      await tester.pump(const Duration(seconds: 1));
      expect(phone.said, isEmpty);
      expect(phone.micFace, VoiceMicFace.talk);

      // A swipe down deletes it.
      await phone.speak(_text);
      await phone.outcome('refused', message: 2, words: _refused);
      expect(phone.micFace, VoiceMicFace.retry);
      await tester.drag(_mic, const Offset(0, 60));
      await tester.pump(const Duration(seconds: 1));
      expect(phone.said, isEmpty);
      expect(phone.micFace, VoiceMicFace.talk);
      expect(phone.messages, hasLength(3));
    }

    testWidgets(
      'a spoken message refused: its words over the mic, and a tap sends it again',
      (tester) async {
        final phone = await open(tester, chat: false);
        await phone.speak(_text);
        await goesAgainFromTheMic(tester, phone, _text);
        await phone.close();
      },
    );

    testWidgets('a second tap of the mic does not send what just came back', (
      tester,
    ) async {
      final phone = await open(tester, chat: false);
      await phone.speak(_text);
      for (final sends in [1, 2]) {
        await phone.outcome('refused', message: sends - 1, words: _refused);
        await tester.pump(const Duration(milliseconds: 240));
        await tester.tap(_mic);
        await tester.pump();
        expect(phone.messages, hasLength(sends));
        expect(phone.said, [_refused]);
        expect(phone.micFace, VoiceMicFace.retry);

        await tester.pump(const Duration(milliseconds: 600));
        await tester.tap(_mic);
        await tester.pump();
        expect(phone.messages, hasLength(sends + 1));
        expect(phone.messages.last['content'], _text);
      }
      await phone.close();
    });

    testWidgets(
      'refused while the next is spoken: its line stays, and the mic still has it',
      (tester) async {
        final phone = await open(tester, chat: false);
        await phone.speak('one');
        await tester.pump(const Duration(seconds: 1));
        phone._voice.stt.replies.add('two');
        await tester.tap(_mic);
        await tester.pump();
        await phone.outcome('refused', words: _refused);
        await tester.tap(_mic);
        await frames(tester);
        expect(phone.sentTexts, ['one', 'two']);
        expect(phone.said, [_refused]);
        expect(phone.micFace, VoiceMicFace.retry);
        await phone.close();
      },
    );

    testWidgets('a first task refused', (tester) async {
      final phone = await open(tester, chat: false, firstTask: true);
      await tester.tap(find.byKey(FirstSessionSuggestion.sendKey));
      await frames(tester);
      expect(phone.sentTexts, [firstTaskIdeas.first]);
      await goesAgainFromTheMic(tester, phone, firstTaskIdeas.first);
      await phone.close();
    });

    testWidgets('a first task held as its agent ends is still meant for it', (
      tester,
    ) async {
      final phone = await open(tester, chat: false, firstTask: true);
      phone.leaving = Completer()..complete(false);
      await tester.tap(find.byKey(FirstSessionSuggestion.sendKey));
      await frames(tester);
      expect(phone.micFace, VoiceMicFace.retry);

      phone.leaving = null;
      phone.session.setEngineId('terminal');
      await frames(tester);
      await tester.tap(_mic);
      await frames(tester);
      expect(phone.messages.last['content'], firstTaskIdeas.first);
      expect(phone.messages.last['engine'], 'claude');
      await phone.close();
    });

    testWidgets('a take kept in Find is for what runs here at the tap', (
      tester,
    ) async {
      final phone = await open(tester, chat: false);
      await phone.speak(_text);
      await phone.outcome('sent');
      await tester.pump(const Duration(seconds: 1));

      final centre = tester.getCenter(find.byType(TerminalPage));
      await tester.dragFrom(
        centre - const Offset(120, 0),
        const Offset(300, 0),
      );
      await frames(tester);
      phone._voice.stt.fails = true;
      await tester.tap(find.byType(TtyFieldMic));
      await tester.pump();
      await tester.tap(find.byType(TtyFieldMic));
      await frames(tester);
      expect(phone._voice.voice.kept, isNotNull);
      await tester.fling(
        find.byType(TerminalSearchOverlay),
        const Offset(-300, 0),
        1500,
      );
      await frames(tester);

      phone._voice.stt
        ..fails = false
        ..replies.add('ls');
      phone.session.setEngineId('terminal');
      await tester.pump();
      await tester.tap(_mic);
      await frames(tester);
      expect(phone.sentTexts, [_text, 'ls']);
      expect(phone.messages.last['engine'], 'terminal');
      await phone.close();
    });

    testWidgets('opened as chat, the text is in its box', (tester) async {
      final phone = await open(tester, chat: false);
      await phone.speak(_text);
      await phone.outcome('refused', words: _refused);

      await chatViewStore.setShowsChat('m', 'a', true);
      await frames(tester);
      expect(phone.boxText, _text);
      expect(phone.said, [_refused]);
      // Only there: Chat's mic is not holding it too.
      expect(find.byIcon(LucideIcons.rotateCcw), findsNothing);
      await phone.close();
    });
  });
}
