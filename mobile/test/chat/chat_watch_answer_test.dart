import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

/// Claude Code's own captures (cli/src/engines/claude/__fixtures__/README.md), drawn as a keyframe draws a screen.
String _capture(String name) =>
    '\x1b[H\x1b[2J${File('../cli/src/engines/claude/__fixtures__/$name.txt').readAsStringSync().replaceAll('\n', '\r\n')}';

/// One question, one tab (`Ask · Drink`): Tea, Coffee, and the editor's row.
final _drink = _capture('ask-one-2.1.357-80x24');

/// The second of two questions, its tabs drawn (`Ask  Drink ✔   With   Submit`).
final _second = _capture('ask-second-2.1.357-80x24');

/// A question that takes several answers, each row a box.
final _caches = _capture('question-multi-2.1.337-60x28');

/// A question of the model's that answers yes or no, as `question_in_chat_test.dart` draws it.
final _cache =
    '\x1b[H\x1b[2J${'─' * 40}\r\n ☐ Cache\r\n\r\n Use the cache?\r\n\r\n'
    ' ❯ 1. Yes\r\n   2. No\r\n\r\n Enter to select · Esc to cancel';

/// Claude Code at work, its question gone.
const _working = '\x1b[H\x1b[2J✻ Working… (esc to interrupt)';

/// Claude Code with an MCP server's form, which says [words], as `question_in_chat_test.dart` draws it.
String _form(String words) =>
    '\x1b[H\x1b[2J${'─' * 40}\r\n  MCP server “db” requests your input\r\n'
    '  $words\r\n\r\n  ❯ Accept    Decline\r\n\r\n'
    '  Esc to cancel · ↑/↓ to navigate';

/// `commander_question` as the computer announces what is asked under [id], one question a row of [asked].
Map<String, dynamic> _asks(
  String id,
  List<(String, List<String>)> asked, {
  bool multi = false,
}) => {
  'requestId': id,
  'questions': [
    for (final (words, options) in asked)
      {'key': words, 'q': words, 'options': options, 'multi': multi},
  ],
};

final _drinkAsked = _asks('q_drink', [
  ('Tea or coffee?', ['Tea', 'Coffee']),
]);
final _cacheAsked = _asks('q_cache', [
  ('Use the cache?', ['Yes', 'No']),
]);

/// The computer's card of a command it waits on (#6150), as `command_card_test.dart` has it.
final _permission = {
  'requestId': 'q_run',
  'questions': [
    {
      'key': 'Approve Bash',
      'q': 'Approve Bash: rm -rf build',
      'options': ['Yes', "Yes, and don't ask again for rm commands", 'No'],
      'multi': false,
    },
  ],
  'notification': 'Approve Bash',
  'permission': {
    'dialog': 'permission',
    'resolution': 'desktop',
    'command': 'rm -rf build',
    'whole': true,
  },
};

/// The computer's card of a command it waits on, whose answers read as [_cache]'s do.
final _yesOrNoRun = {
  'requestId': 'q_run',
  'questions': [
    {
      'key': 'Approve Bash',
      'q': 'Approve Bash: rm -rf build',
      'options': ['Yes', 'No'],
      'multi': false,
    },
  ],
  'notification': 'Approve Bash',
  'permission': {
    'dialog': 'permission',
    'resolution': 'desktop',
    'command': 'rm -rf build',
    'whole': true,
  },
};

/// A question of the model's drawn at 28 columns, its words wrapped.
final _keep =
    '\x1b[H\x1b[2J${'─' * 28}\r\n ☐ Cache\r\n\r\n'
    ' Should the session store\r\n keep its cache between\r\n runs?\r\n\r\n'
    ' ❯ 1. Yes, keep it\r\n   2. No\r\n\r\n'
    ' Enter to select · Esc to\r\n cancel';
final _keepAsked = _asks('q_keep', [
  (
    'Should the session store keep its cache between runs?',
    ['Yes, keep it', 'No'],
  ),
]);

/// Two rows of one answer at 42 columns, nothing under it (`ask-tworow-nodesc-2.1.358-42x39`): the phone can't say
/// whether the second row is its words or its description.
final _tomatoes = _capture('ask-tworow-nodesc-2.1.358-42x39');

/// [name] of Codex's real captures (`test/fixtures/engine-widths`), drawn as a keyframe draws a screen.
String _codexCapture(String name) =>
    '\x1b[H\x1b[2J${File('test/fixtures/engine-widths/$name').readAsStringSync().trimRight().replaceAll('\n', '\r\n')}';

/// A question of a Codex form, as the real one is drawn at a phone's width (0.180.0).
String _codexForm(String name) =>
    '\x1b[H\x1b[2J${File('../cli/src/engines/codex/__fixtures__/form-$name-0.180.0-46x30.txt').readAsStringSync().trimRight().replaceAll('\n', '\r\n')}';
const _beds = ['Greenhouse', 'South wall', 'None of the above'];
const _water = ['Daily', 'Weekly', 'None of the above'];

/// A [WatchComputer] whose terminal shows [shows] at each open, that records the keys it is sent among its opens, in
/// order, and answers `question_response` as `cli/src/core/questions.ts` does: `{ok: true}`, the refusal it [refuses]
/// with, or nothing at all while its reply is [lost].
class _Computer extends WatchComputer {
  _Computer(
    Map<String, Map<String, dynamic>> answers,
    Map<String, dynamic>? Function(String, Map<String, dynamic>) respond, {
    required this.shows,
    required super.cols,
    required super.rows,
  }) : super(answers: answers, respond: respond);

  String shows;

  @override
  String get screen => shows;

  /// What the agent draws for the keys it is sent, and from then on at each open; null draws nothing.
  String? Function(String keys) redraw = (_) => null;

  String? refuses;
  bool lost = false;

  /// Set, an open goes unanswered: the stream is on its way, and nothing comes.
  bool holdsOpens = false;

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (holdsOpens && type == 'terminal_open') {
      this.frames.add((type, payload));
      return true;
    }
    return super.sendTerminalFrame(type, payload);
  }

  final Map<String, int> _seq = {};

  /// The takes, the keys and the watch opens, in order, a run of keys as one.
  List<String> get steps {
    final steps = <String>[];
    for (final (type, payload) in this.frames) {
      final step = switch (type) {
        'terminal_open' => payload['watch'] == true ? 'watch' : 'take',
        'input' => 'keys',
        _ => null,
      };
      if (step == null || (step == 'keys' && steps.lastOrNull == 'keys')) {
        continue;
      }
      steps.add(step);
    }
    return steps;
  }

  String get keys => [
    for (final (type, payload) in this.frames)
      if (type == 'input') payload['text'] as String,
  ].join();

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    final frame = decodeTerminalLocal(bytes);
    if (frame == null || frame.kind != TerminalBinaryKind.input) return true;
    final text = utf8.decode(frame.bytes);
    this.frames.add(('input', {'text': text}));
    if (redraw(text) case final drawn?) {
      shows = drawn;
      unawaited(_draw(frame.streamId, drawn));
    }
    return true;
  }

  Future<void> _draw(String stream, String text) async {
    await Future<void>.delayed(Duration.zero);
    final seq = _seq[stream] = (_seq[stream] ?? 0) + 1;
    await app.handleTerminalBinaryForTest(
      'm',
      encodeTerminalLocal(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.output,
          streamId: stream,
          seq: seq,
          bytes: Uint8List.fromList(utf8.encode(text)),
          compressed: false,
        ),
      )!,
    );
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final answer = await super.request(
      type,
      payload: payload,
      timeout: timeout,
    );
    if (type != 'question_response') return answer;
    if (lost) {
      await Future<void>.delayed(timeout);
      throw WsRequestTimeout(type);
    }
    if (refuses case final detail?) {
      throw WsRequestFailure(
        responseType: 'question_response_result',
        code: 'STALE_QUESTION',
        detail: detail,
      );
    }
    return {'ok': true};
  }
}

/// Agent `a`'s chat, opened by the app itself on a computer that lets a chat only watch, its terminal showing [screen],
/// with a microphone the test talks into.
class _Phone {
  _Phone(
    this.tester,
    String screen, {
    int cols = 80,
    int rows = 24,
    String engine = 'claude',
  }) : chat = ChatPhone(
         tester,
         line: (answers, respond) => _Computer(
           {
             ...answers,
             'agents_list': {
               'agents': [
                 agentJson('a', engine: engine, sessionId: 'session-a'),
               ],
             },
           },
           respond,
           shows: screen,
           cols: cols,
           rows: rows,
         ),
       );

  final WidgetTester tester;
  final ChatPhone chat;
  final ({
    VoiceInputController voice,
    FakeVoiceRecorder recorder,
    FakeTranscriber stt,
  })
  rig = edgeVoice();

  _Computer get computer => chat.conn as _Computer;
  TerminalSession get session => chat.app.paneOfAgent('m', 'a')!.session!;

  Future<void> open() async {
    await chat.readsComputer();
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          key: const ValueKey('a'),
          notifier: chat.app,
          machineId: 'm',
          agentId: 'a',
          voice: rig.voice,
        ),
      ),
    );
    await frames(tester);
    unawaited(chat.app.selectAgent('m', 'a'));
    await tester.pump();
    chat.session = session;
    // The open waits for the panel's measure, and falls back when the chat shows none.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(computer.steps, ['watch'], reason: 'the chat watches');
  }

  /// The computer says what the agent asks.
  Future<void> asks(Map<String, dynamic> payload) async {
    await chat.hear('commander_question', payload);
    await frames(tester);
  }

  Future<void> tap(String answer) async {
    await tester.tap(find.widgetWithText(OutlinedButton, answer).hitTestable());
    await tester.pump();
  }

  Future<void> speak(String words) async {
    rig.stt.replies.add(words);
    await tester.tap(find.byType(ChatMicButton));
    await tester.pump();
    expect(rig.voice.status, VoiceInputStatus.listening);
    await tester.tap(find.byType(ChatMicButton));
    await frames(tester);
  }

  /// Time goes on, until [done] or [limit] tenths of a second: what the test expects then says which.
  Future<void> until(bool Function() done, {int limit = 100}) async {
    for (var i = 0; i < limit && !done(); i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// The one answer the computer was sent, under its question's id, and nothing taken for it.
  void answeredOnce(String id, Map<String, String> answers) {
    expect(computer.answered, [
      {'agentId': 'a', 'answers': answers, 'requestId': id},
    ]);
    expect(computer.keys, isEmpty, reason: 'no key of the phone');
    computer.expectLeftAlone();
    expect(computer.steps, ['watch']);
  }

  /// The press went in a take of its own, let go after: the terminal is watched again.
  void tookForThePress(String keys) {
    expect(computer.steps, ['watch', 'take', 'keys', 'watch']);
    expect(computer.keys, keys);
    expect(computer.answered, isEmpty, reason: 'no question_response');
    expect(computer.takeovers, hasLength(1));
    expect(session.watchOnly, isTrue);
  }

  Future<void> close() => chat.close();
}

/// A chat that only watches the computer's terminal answers a question as the computer's own `question_response`, under
/// the id of the question it was asked (#6210): the computer types it into that question alone, or says why not. Where
/// one tap is not the whole answer, the press takes the terminal for itself alone, looks again, and lets go.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  testWidgets('a tapped answer goes as question_response under its question\'s '
      'id', (tester) async {
    final phone = _Phone(tester, _drink);
    await phone.open();
    await phone.asks(_drinkAsked);

    await phone.tap('2. Coffee');
    await frames(tester);

    phone.answeredOnce('q_drink', {'Tea or coffee?': 'Coffee'});
    await phone.close();
  });

  testWidgets('a spoken answer goes the same way', (tester) async {
    final phone = _Phone(tester, _cache);
    await phone.open();
    await phone.asks(_cacheAsked);

    await phone.speak('yes');

    phone.answeredOnce('q_cache', {'Use the cache?': 'Yes'});
    await phone.close();
  });

  testWidgets('an answer to a question answered on the computer meanwhile is '
      'refused and says so', (tester) async {
    final phone = _Phone(tester, _drink);
    await phone.open();
    await phone.asks(_drinkAsked);
    phone.computer.refuses = 'That question is no longer open.';

    await phone.tap('2. Coffee');
    await frames(tester);

    expect(find.text('That question is no longer open.'), findsOneWidget);
    phone.answeredOnce('q_drink', {'Tea or coffee?': 'Coffee'});
    await phone.close();
  });

  testWidgets('an answer whose reply is lost is not sent again', (
    tester,
  ) async {
    final phone = _Phone(tester, _drink);
    await phone.open();
    await phone.asks(_drinkAsked);
    phone.computer.lost = true;

    await phone.tap('2. Coffee');
    await tester.pump(const Duration(seconds: 1));
    await phone.tap('2. Coffee');
    await tester.pump(const Duration(seconds: 1));
    expect(phone.computer.answered, hasLength(1));

    await tester.pump(const Duration(seconds: 19));
    await tester.pump();
    expect(
      find.text('Could not confirm the answer. Check the terminal.'),
      findsOneWidget,
    );
    phone.answeredOnce('q_drink', {'Tea or coffee?': 'Coffee'});
    await phone.close();
  });

  testWidgets('a question the computer can\'t take an answer to takes the '
      'terminal for that press and lets go', (tester) async {
    // An MCP server's: the computer announces no question for it.
    final phone = _Phone(tester, _form('Drop the table users?'));
    await phone.open();

    await phone.tap('1. Accept');
    await phone.until(() => phone.computer.steps.length >= 4);
    await frames(tester);

    phone.tookForThePress('\r');
    await phone.close();
  });

  // A number answers in a Codex form and goes on to the next question: an Enter after it would answer that one (#6262).
  for (final (name, words, options, pick) in [
    ('1-of-2', 'Where should the tomatoes go?', _beds, '2. South wall'),
    ('2-of-2', 'How often to water?', _water, '2. Weekly'),
  ]) {
    testWidgets(
      'question $name of a Codex form goes by the computer, no key of '
      'the phone',
      (tester) async {
        final phone = _Phone(
          tester,
          _codexForm(name),
          cols: 46,
          rows: 30,
          engine: 'codex',
        );
        await phone.open();
        await phone.asks(_asks('q_form', [(words, options)]));

        await phone.tap(pick);
        await frames(tester);

        phone.answeredOnce('q_form', {words: pick.substring(3)});
        await phone.close();
      },
    );

    testWidgets('question $name of a Codex form the computer did not announce '
        'takes for its number alone', (tester) async {
      final phone = _Phone(
        tester,
        _codexForm(name),
        cols: 46,
        rows: 30,
        engine: 'codex',
      );
      await phone.open();

      await phone.tap(pick);
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      phone.tookForThePress('2');
      await phone.close();
    });
  }

  testWidgets('a question replaced during the take gets no press', (
    tester,
  ) async {
    final phone = _Phone(tester, _form('Drop the table users?'));
    await phone.open();
    // The screen the take is handed asks another.
    phone.computer.shows = _form('Drop every table?');

    await phone.tap('1. Accept');
    await phone.until(() => phone.computer.steps.length >= 3);
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'watch']);
    expect(phone.computer.keys, isEmpty);
    expect(phone.session.watchOnly, isTrue);
    await phone.close();
  });

  testWidgets('a question with several tabs takes for the press and lets go', (
    tester,
  ) async {
    final phone = _Phone(tester, _second);
    await phone.open();
    await phone.asks(
      _asks('q_drinks', [
        ('Tea or coffee?', ['Tea', 'Coffee']),
        ('Milk or lemon?', ['Milk', 'Lemon']),
      ]),
    );

    await phone.tap('2. Lemon');
    await phone.until(() => phone.computer.steps.length >= 4);
    await frames(tester);

    phone.tookForThePress('2');
    await phone.close();
  });

  // Its rows are boxes to tick and a Submit: no tap or word is its whole answer, so the phone presses none of it, takes
  // nothing for it, and sends the computer no answer. It is answered in the terminal.
  testWidgets('a question that takes several answers is answered in the '
      'terminal, and nothing is taken for it', (tester) async {
    final phone = _Phone(tester, _caches, cols: 60, rows: 28);
    await phone.open();
    await phone.asks(
      _asks('q_caches', [
        (
          'Which caches should the session store try?',
          ['Redis', 'Postgres', 'In-process', 'Measure first'],
        ),
      ], multi: true),
    );
    expect(find.text('Answer in terminal'), findsOneWidget);

    await phone.speak('one');
    await tester.pump(const Duration(seconds: 2));

    expect(phone.computer.steps, ['watch']);
    expect(phone.computer.keys, isEmpty);
    expect(phone.computer.answered, isEmpty);
    phone.computer.expectLeftAlone();
    await phone.close();
  });

  // The screen reads as one choice, and the computer says it takes several: one tap is not its whole answer, and the
  // computer never gets it as one.
  testWidgets('a question the computer announced as taking several answers is '
      'pressed in a take of its own, never sent as one', (tester) async {
    final phone = _Phone(tester, _drink);
    await phone.open();
    await phone.asks(
      _asks('q_drink', [
        ('Tea or coffee?', ['Tea', 'Coffee']),
      ], multi: true),
    );

    await phone.tap('2. Coffee');
    await phone.until(() => phone.computer.steps.length >= 4);
    await frames(tester);

    phone.tookForThePress('2');
    await phone.close();
  });

  testWidgets('an answer in words of one\'s own takes for the press, lets go, '
      'and its words go once the question has closed', (tester) async {
    final phone = _Phone(tester, _cache);
    await phone.open();
    await phone.asks(_cacheAsked);
    phone.computer.redraw = (keys) => keys == '2' ? _working : null;

    await phone.speak('no, use dist/ instead');
    await phone.until(() => phone.computer.messages.isNotEmpty);
    await frames(tester);

    phone.tookForThePress('2');
    expect(phone.computer.messages.single['content'], 'use dist instead');
    await phone.close();
  });

  // An answer goes by the computer when its question is the one on the screen.
  group('the question announced and the one on the screen', () {
    testWidgets('another question with the same answers gets no tap', (
      tester,
    ) async {
      final phone = _Phone(tester, _drink);
      await phone.open();
      await phone.asks(
        _asks('q_later', [
          ('Tea or coffee later?', ['Tea', 'Coffee']),
        ]),
      );

      await phone.tap('2. Coffee');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('2');
      await phone.close();
    });

    testWidgets("a command's card with the same answers gets no tap", (
      tester,
    ) async {
      final phone = _Phone(tester, _cache);
      await phone.open();
      // Announced while the chat still draws the screen's question.
      await phone.chat.told('commander_question', _yesOrNoRun);

      await phone.tap('1. Yes');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('1');
      await phone.close();
    });

    testWidgets(
      'the same question wrapped at 28 columns goes by the computer',
      (tester) async {
        final phone = _Phone(tester, _keep, cols: 28, rows: 24);
        await phone.open();
        await phone.asks(_keepAsked);

        await phone.tap('1. Yes, keep it');
        await frames(tester);

        phone.answeredOnce('q_keep', {
          'Should the session store keep its cache between runs?':
              'Yes, keep it',
        });
        await phone.close();
      },
    );

    testWidgets("Codex's question with its answers wrapped at 28 columns goes "
        'by the computer', (tester) async {
      final phone = _Phone(
        tester,
        _codexCapture('codex-G28-question.txt'),
        cols: 28,
        rows: 57,
        engine: 'codex',
      );
      await phone.open();
      await phone.asks(
        _asks('q_colour', [
          (
            'Which colour should the page header have from now on?',
            [
              'Keep the one we have now',
              'A dark blue, as in the logo of the page',
              'No colour at all',
              'None of the above',
            ],
          ),
        ]),
      );

      await phone.tap('2. A dark blue, as in the logo of the page');
      await frames(tester);

      phone.answeredOnce('q_colour', {
        'Which colour should the page header have from now on?':
            'A dark blue, as in the logo of the page',
      });
      await phone.close();
    });

    testWidgets('another question with the same answers gets no spoken one', (
      tester,
    ) async {
      final phone = _Phone(tester, _cache);
      await phone.open();
      await phone.asks(
        _asks('q_clear', [
          ('Clear the cache?', ['Yes', 'No']),
        ]),
      );

      await phone.speak('yes');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('1');
      await phone.close();
    });

    testWidgets("a command's card with the same answers gets no spoken one", (
      tester,
    ) async {
      final phone = _Phone(tester, _cache);
      await phone.open();
      await phone.asks(_yesOrNoRun);

      await phone.speak('yes');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('1');
      await phone.close();
    });

    testWidgets('the same question wrapped at 28 columns goes by the computer '
        'when spoken', (tester) async {
      final phone = _Phone(tester, _keep, cols: 28, rows: 24);
      await phone.open();
      await phone.asks(_keepAsked);

      await phone.speak('yes');

      phone.answeredOnce('q_keep', {
        'Should the session store keep its cache between runs?': 'Yes, keep it',
      });
      await phone.close();
    });

    // As a computer that sends no card of a command announces it.
    testWidgets('an approval in other words gets no tap by the computer', (
      tester,
    ) async {
      final phone = _Phone(
        tester,
        _codexCapture('codex-G220-permission.txt'),
        cols: 220,
        rows: 37,
        engine: 'codex',
      );
      await phone.open();
      await phone.asks(
        _asks('q_touch', [
          (
            'Approve Shell command: touch a-made-up-file-with-a-long-name.txt',
            [
              'Yes, proceed (y)',
              "Yes, and don't ask again for commands that start with "
                  '`touch a-made-up-file-with-a-long-name.txt` (p)',
              'No, and tell Codex what to do differently (esc)',
            ],
          ),
        ]),
      );

      await phone.tap('1. Yes, proceed (y)');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('1');
      await phone.close();
    });

    testWidgets('fewer answers announced than on the screen get no tap by the '
        'computer', (tester) async {
      final phone = _Phone(tester, _drink);
      await phone.open();
      await phone.asks(
        _asks('q_drink', [
          ('Tea or coffee?', ['Coffee']),
        ]),
      );

      await phone.tap('2. Coffee');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('2');
      await phone.close();
    });

    testWidgets('an answer told cut goes by a take', (tester) async {
      final phone = _Phone(tester, _tomatoes, cols: 42, rows: 39);
      await phone.open();
      await phone.asks(
        _asks('q_beds', [
          (
            'Where should the tomatoes go this spring?',
            [
              'In the greenhouse',
              'Plant the tomatoes along the',
              'In pots by the door',
            ],
          ),
        ]),
      );

      await phone.tap('2. Plant the tomatoes along the…');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(
        phone.computer.answered,
        isEmpty,
        reason: 'the question announced',
      );
      phone.tookForThePress('2');
      await phone.close();
    });

    testWidgets('a watch on its way again sends no answer by the computer', (
      tester,
    ) async {
      final phone = _Phone(tester, _drink);
      await phone.open();
      await phone.asks(_drinkAsked);
      phone.computer.holdsOpens = true;
      await phone.computer.lapses();
      await frames(tester);
      expect(phone.computer.opened.last['watch'], isTrue);

      await phone.tap('2. Coffee');
      await phone.until(
        () =>
            phone.computer.answered.isNotEmpty ||
            phone.computer.takeovers.isNotEmpty,
      );

      expect(phone.computer.answered, isEmpty);
      expect(phone.computer.keys, isEmpty);
      await phone.close();
    });

    testWidgets('a dead watch sends no answer by the computer', (tester) async {
      final phone = _Phone(tester, _drink);
      await phone.open();
      await phone.asks(_drinkAsked);
      phone.computer.holdsOpens = true;
      phone.session.transportLost('gone');
      await frames(tester);

      await phone.tap('2. Coffee');
      await phone.until(
        () =>
            phone.computer.answered.isNotEmpty ||
            phone.computer.takeovers.isNotEmpty,
      );

      expect(phone.computer.answered, isEmpty);
      expect(phone.computer.keys, isEmpty);
      await phone.close();
    });
  });

  testWidgets('a command card still answers as before', (tester) async {
    final phone = _Phone(tester, '❯ ');
    await phone.open();
    await phone.asks(_permission);

    await phone.tap('1. Yes');
    await frames(tester);

    expect(phone.computer.answered, [
      {
        'agentId': 'a',
        'answers': {'Approve Bash': 'Yes'},
        'expectedQuestions': [(_permission['questions']! as List).single],
        'selectedLabels': {
          'Approve Bash': ['Yes'],
        },
        'requestId': 'q_run',
      },
    ]);
    expect(phone.computer.keys, isEmpty);
    phone.computer.expectLeftAlone();
    await phone.close();
  });
}
