import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view.dart' show ChatTranscriptView;
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import '../viewer_app_fixture.dart' show agentJson;
import 'chat_fixture.dart';
import '../support/real_fonts.dart';

/// Claude Code asking to run a command, as the computer sends it: its words, its rows, and whether it holds the whole
/// command (#6150).
Map<String, dynamic> _permission(
  String command, {
  bool? whole = true,
  String id = 'q_run',
}) {
  final cut = whole == false;
  return {
    'requestId': id,
    'questions': [
      {
        'key': 'Approve Bash',
        'q': '${cut ? 'Not the whole command: ' : ''}Approve Bash: $command',
        'options': [
          for (final row in ['Yes', "Yes, and don't ask again for rm commands"])
            cut ? '$row (answer on the computer)' : row,
          'No',
        ],
        'multi': false,
      },
    ],
    'notification': 'Approve Bash',
    'permission': {
      'dialog': 'permission',
      'resolution': 'desktop',
      'command': command,
      'whole': ?whole,
    },
  };
}

/// One of the many folders a long command names.
final _longCommand =
    'rm -rf ${[for (var i = 0; i < 60; i++) 'packages/part-$i/build'].join(' ')}';

/// A machine whose answer to an answer waits for [held], while the computer types it.
class _HeldConn extends EdgeConn {
  _HeldConn(super.answers, super.respond);

  Completer<Map<String, dynamic>>? held;

  @override
  Future<Map<String, dynamic>> requestAs(
    String id,
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final answer = super.requestAs(id, type, payload: payload);
    return held == null ? answer : held!.future;
  }
}

/// The phone's chat over Claude Code's agent `a` of the computer `m`.
class _Phone {
  _Phone(this.tester, {this.reply, this.textScale = 1});

  final WidgetTester tester;
  final double textScale;
  final Map<String, dynamic> Function(Map<String, dynamic> payload)? reply;
  late final conn = _HeldConn(
    {
      'agents_list': {
        'agents': [agentJson('a', engine: 'claude', sessionId: 'session-a')],
      },
    },
    (type, payload) => switch (type) {
      'session_get' => {'events': chatRows(4), 'hasMore': false},
      'question_response' => reply?.call(payload) ?? {'ok': true},
      _ => null,
    },
  )..handshaken = true;
  late final AppNotifier app = edgeApp(
    agents: [edgeAgent('a', engine: 'claude')],
    conn: conn,
  );
  final mic = edgeVoice();
  final keys = StringBuffer();

  late final session = TerminalSession(
    machineId: 'm',
    agentId: 'a',
    agentName: 'a',
    engineId: 'claude',
    send: (type, payload) async {
      conn.frames.add((type, payload));
      return true;
    },
    sendBinary: (frame) async {
      if (frame.kind == TerminalBinaryKind.input) {
        keys.write(utf8.decode(frame.bytes));
      }
      return true;
    },
  );

  /// The answers sent to the computer.
  List<Map<String, dynamic>> get answers =>
      conn.payloads['question_response'] ?? const [];

  Future<void> show() async {
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: mic.voice,
        ),
        textScale: textScale,
      ),
    );
    await frames(tester);
  }

  Future<void> _event(String type, Map<String, dynamic> payload) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': payload,
    });
    await frames(tester);
  }

  Future<void> asks(Map<String, dynamic> permission) =>
      _event('commander_question', permission);

  /// The card stands a while: whatever the page waits on of its own is over, so only what the computer says next draws it
  /// again.
  Future<void> stands() => tester.pump(const Duration(seconds: 15));

  Future<void> gone(String id) =>
      _event('commander_question_close', {'requestId': id});

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }
}

final _inTerminal = find.text('Answer in terminal');

/// iPhone 16 (6.1 inch) and iPhone 16 Pro Max (6.9 inch), the sizes #6249 is checked at.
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

/// The plain permission's three answers, as the card numbers them: the sample's, which the pictures show.
const _plainAnswers = [
  '1. Yes',
  "2. Yes, and don't ask again for psql commands in ~/code/api",
  '3. No, and tell Claude what to do differently (esc)',
];

/// Claude Code's plainest permission as the computer sends it: a one-line command, three answers.
Map<String, dynamic> _plain() => {
  'requestId': 'q_plain',
  'questions': [
    {
      'key': 'Approve Bash command',
      'q': 'Approve Bash command: psql "\$DATABASE_URL" -f db/migrations/0042_split_sessions.sql',
      'options': [for (final a in _plainAnswers) a.substring(3)],
      'multi': false,
    },
  ],
  'notification': 'Approve Bash command',
  'permission': {
    'dialog': 'permission',
    'resolution': 'desktop',
    'command': 'npm test',
    'whole': true,
  },
};

/// What says that the card goes on under its edge.
final _more = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byIcon(LucideIcons.chevronDown),
);

/// The card as it is drawn, round its words and answers.
final _cardBox = find
    .ancestor(of: _inTerminal, matching: find.byType(Container))
    .first;
final _cardScroll = find.descendant(
  of: _cardBox,
  matching: find.byType(SingleChildScrollView),
);

/// The card's scroll, where its answers are cut.
Rect _cardView(WidgetTester tester) => tester.getRect(_cardScroll);
Rect _card(WidgetTester tester) => tester.getRect(_cardBox);

/// The room under the title the card is a part of.
double _room(WidgetTester tester) {
  final chat = find.byType(ChatTranscriptView);
  return tester.getRect(chat).height -
      tester.widget<ChatTranscriptView>(chat).topInset;
}

/// The answers on the card, as they stand on the glass, top to foot.
List<Rect> _answers(WidgetTester tester) {
  final buttons = find.descendant(
    of: _cardScroll,
    matching: find.byType(OutlinedButton),
  );
  return [
    for (var i = 0; i < buttons.evaluate().length; i++)
      tester.getRect(buttons.at(i)),
  ];
}

/// The message box's field.
final _field = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(EditableText),
);

/// A small Android phone: 360 by 640, its status bar over the top.
const Phone _android = (
  size: Size(360, 640),
  top: 24,
  bottom: 0,
  keyboard: 280,
);

/// The strip at the card's foot that fades out while something is below.
final _fade = find.descendant(
  of: _cardBox,
  matching: find.byWidgetPredicate(
    (widget) => switch (widget) {
      DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient())) =>
        true,
      _ => false,
    },
  ),
);

/// A phone on its side: the iPhone 16's screen, wide.
const Phone _landscape = (
  size: Size(852, 393),
  top: 0,
  bottom: 21,
  keyboard: 200,
);

/// Claude Code asking to run [words] words of a command, with three answers of [long] letters or more.
Map<String, dynamic> _asking(int words, {String id = 'q', int long = 0}) {
  final command = [for (var i = 0; i < words; i++) 'step-$i'].join(' ');
  final pad = long == 0 ? '' : ' ${'x' * long}';
  return {
    ..._permission(command, id: id),
    'questions': [
      {
        'key': 'Approve Bash',
        'q': 'Approve Bash: $command',
        'options': ['Yes$pad', "Yes, and don't ask again$pad", 'No$pad'],
        'multi': false,
      },
    ],
  };
}

Finder _button(String label) =>
    find.widgetWithText(OutlinedButton, label).hitTestable();

/// [permission] with its second answer in [words]: the computer reads a question's answers again under the same id, and
/// one of them comes in its own words a moment after the first reading.
Map<String, dynamic> _secondSaid(
  Map<String, dynamic> permission,
  String words,
) {
  final asked = Map<String, dynamic>.of(
    (permission['questions'] as List).single as Map<String, dynamic>,
  );
  return {
    ...permission,
    'questions': [
      {
        ...asked,
        'options': [...asked['options'] as List]..[1] = words,
      },
    ],
  };
}

const _ownWords = 'Yes, and always allow access to build/ from this project';

void main() {
  setUpAll(loadRealFonts);
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
  });
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(
    WidgetTester tester, {
    Phone phone = largePhone,
    Map<String, dynamic> Function(Map<String, dynamic>)? reply,
    double textScale = 1,
  }) async {
    setPhone(tester, phone);
    final page = _Phone(tester, reply: reply, textScale: textScale);
    await page.show();
    return page;
  }

  testWidgets(
    'a command Claude Code asks to run has the computer\'s card, answered '
    'through the computer as it was drawn',
    (tester) async {
      final phone = await open(tester);
      await phone.asks(_permission('rm -rf build'));
      expect(find.text('Approve Bash: rm -rf build'), findsOneWidget);
      expect(find.text('Not the whole command'), findsNothing);
      expect(_inTerminal.hitTestable(), findsOneWidget);

      await tester.tap(_button('1. Yes'));
      await frames(tester);
      expect(phone.answers, [
        {
          'agentId': 'a',
          'requestId': 'q_run',
          'answers': {'Approve Bash': 'Yes'},
          'expectedQuestions': [
            (_permission('rm -rf build')['questions'] as List).single,
          ],
          'selectedLabels': {
            'Approve Bash': ['Yes'],
          },
        },
      ]);
      // The computer types it, into the dialog it checked: the phone types nothing.
      expect(phone.keys.toString(), isEmpty);
      await phone.close();
    },
    variant: phoneSystems,
  );

  testWidgets(
    'one the computer does not hold whole says so first and offers no Yes',
    (tester) async {
      final phone = await open(tester);
      await phone.asks(_permission('rm -rf build', whole: false));
      expect(find.text('Not the whole command'), findsOneWidget);
      expect(find.text('Approve Bash: rm -rf build'), findsOneWidget);
      expect(find.textContaining('Yes'), findsNothing);
      // No keeps its number on the dialog.
      await tester.tap(_button('3. No'));
      await frames(tester);
      expect(phone.answers.single['answers'], {'Approve Bash': 'No'});
      await phone.close();
    },
  );

  testWidgets('what the computer says of an answer it did not type stays on '
      'the card', (tester) async {
    final phone = await open(
      tester,
      reply: (_) => throw WsRequestFailure(
        responseType: 'question_response_result',
        code: 'STALE_QUESTION',
        detail: 'The question changed. Check the terminal.',
      ),
    );
    await phone.asks(_permission('rm -rf build'));
    await tester.tap(_button('3. No'));
    await frames(tester);
    expect(
      find.text('The question changed. Check the terminal.'),
      findsOneWidget,
    );
    expect(_inTerminal.hitTestable(), findsOneWidget);
    await phone.close();
  });

  for (final (answer, sent) in [
    ('1. Yes', 'Yes'),
    ('2. $_ownWords', _ownWords),
  ]) {
    testWidgets('the same question with other words for an answer is drawn '
        'again, and $answer answers it as it reads now', (tester) async {
      final phone = await open(tester);
      final first = _permission('rm -rf build');
      await phone.asks(first);
      expect(
        _button("2. Yes, and don't ask again for rm commands"),
        findsOneWidget,
      );

      await phone.stands();
      final now = _secondSaid(first, _ownWords);
      await phone.asks(now);
      expect(_button('2. $_ownWords'), findsOneWidget);
      expect(
        find.textContaining("don't ask again for rm commands"),
        findsNothing,
      );

      await tester.tap(_button(answer));
      await frames(tester);
      expect(phone.answers, [
        {
          'agentId': 'a',
          'requestId': 'q_run',
          'answers': {'Approve Bash': sent},
          'expectedQuestions': [(now['questions'] as List).single],
          'selectedLabels': {
            'Approve Bash': [sent],
          },
        },
      ]);
      await phone.close();
    });
  }

  testWidgets('what the computer said of an answer to the old words goes when '
      'they change', (tester) async {
    final phone = await open(
      tester,
      reply: (_) => throw WsRequestFailure(
        responseType: 'question_response_result',
        code: 'STALE_QUESTION',
        detail: 'That question changed before your answer arrived.',
      ),
    );
    final first = _permission('rm -rf build');
    await phone.asks(first);
    await tester.tap(_button('1. Yes'));
    await frames(tester);
    expect(
      find.text('That question changed before your answer arrived.'),
      findsOneWidget,
    );

    await phone.stands();
    await phone.asks(_secondSaid(first, _ownWords));
    expect(_button('2. $_ownWords'), findsOneWidget);
    expect(
      find.text('That question changed before your answer arrived.'),
      findsNothing,
    );
    await phone.close();
  });

  testWidgets('said again as it was, the card stays as it is and answers the '
      'same', (tester) async {
    final phone = await open(
      tester,
      reply: (_) => throw WsRequestFailure(
        responseType: 'question_response_result',
        code: 'STALE_QUESTION',
        detail: 'The question changed. Check the terminal.',
      ),
    );
    await phone.asks(_permission('rm -rf build'));
    await tester.tap(_button('1. Yes'));
    await frames(tester);
    await phone.stands();
    // A reconnect's re-announce: the card is not drawn anew, so what the computer said stays on it.
    await phone.asks(_permission('rm -rf build'));
    expect(
      find.text('The question changed. Check the terminal.'),
      findsOneWidget,
    );
    await tester.tap(_button('1. Yes'));
    await frames(tester);
    expect(phone.answers, hasLength(2));
    expect(phone.answers.last, phone.answers.first);
    await phone.close();
  });

  testWidgets('told again with only its dialog changed, the card keeps what '
      'the computer said, and the message box its words through both', (
    tester,
  ) async {
    final phone = await open(
      tester,
      reply: (_) => throw WsRequestFailure(
        responseType: 'question_response_result',
        code: 'STALE_QUESTION',
        detail: 'The question changed. Check the terminal.',
      ),
    );
    final first = _permission('rm -rf build');
    await phone.asks(first);
    await tester.enterText(_field, 'half a message');
    await frames(tester);
    await tester.tap(_button('1. Yes'));
    await frames(tester);

    await phone.stands();
    // Of its dialog alone: the kind of the computer's dialog, and an engine dialog's kind and line beside the question.
    await phone.asks({
      ...first,
      'dialog': 'trust',
      'line': 'Trust this folder',
      'permission': {
        ...first['permission'] as Map<String, dynamic>,
        'dialog': 'bash_permission',
      },
    });
    expect(
      find.text('The question changed. Check the terminal.'),
      findsOneWidget,
    );
    expect(find.text('half a message'), findsOneWidget);

    // Its answers in other words: the card starts afresh, and the message box keeps its words.
    await phone.stands();
    await phone.asks(_secondSaid(first, _ownWords));
    expect(_button('2. $_ownWords'), findsOneWidget);
    expect(
      find.text('The question changed. Check the terminal.'),
      findsNothing,
    );
    expect(find.text('half a message'), findsOneWidget);
    await phone.close();
  });

  testWidgets('a new question is a card of its own, answered by its id', (
    tester,
  ) async {
    final phone = await open(tester);
    await phone.asks(_permission('rm -rf build'));
    await phone.asks(_permission('rm -rf dist', id: 'q_next'));
    expect(find.text('Approve Bash: rm -rf dist'), findsOneWidget);
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    await tester.tap(_button('1. Yes'));
    await frames(tester);
    expect(phone.answers.single['requestId'], 'q_next');
    expect(phone.answers.single['expectedQuestions'], [
      (_permission('rm -rf dist')['questions'] as List).single,
    ]);
    await phone.close();
  });

  testWidgets('answered in another app, its card goes', (tester) async {
    final phone = await open(tester);
    await phone.asks(_permission('rm -rf build'));
    expect(find.text('Approve Bash: rm -rf build'), findsOneWidget);
    await phone.gone('q_run');
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    expect(phone.answers, isEmpty);
    await phone.close();
  });

  testWidgets('closed while its answer is on its way, its card goes', (
    tester,
  ) async {
    final phone = await open(tester);
    phone.conn.held = Completer();
    await phone.asks(_permission('rm -rf build'));
    await tester.tap(_button('1. Yes'));
    await frames(tester);
    await phone.gone('q_run');
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    phone.conn.held!.complete({'ok': true});
    await frames(tester);
    expect(find.textContaining('Could not confirm'), findsNothing);
    await phone.close();
  });

  testWidgets('a computer that does not say whether it holds the whole command '
      'gets no card of its own: the phone reads its screen as before', (
    tester,
  ) async {
    final phone = await open(tester);
    await phone.asks(_permission('rm -rf build', whole: null));
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    expect(_button('1. Yes'), findsNothing);
    await phone.close();
  });

  for (final (name, scale) in [
    ('on the smallest phone', 1.0),
    ('in the largest text', 2.0),
  ]) {
    testWidgets('a long command $name keeps Answer in terminal in sight', (
      tester,
    ) async {
      final phone = await open(tester, phone: smallestPhone, textScale: scale);
      await phone.asks(_permission(_longCommand));
      expect(_inTerminal.hitTestable(), findsOneWidget);
      await tester.tap(_inTerminal);
      await frames(tester);
      expect(phone.answers, isEmpty);
      await phone.close();
    });
  }

  // #6249: Claude Code's plainest permission didn't fit its card on the largest iPhone, so No was under the fold and a
  // tap on a Yes under the fade only scrolled it.
  for (final (name, size) in [('6.1', _phone61), ('6.9', _phone69)]) {
    testWidgets(
      'a plain permission shows every answer at once at $name inches, '
      'and one tap on Yes answers',
      (tester) async {
        final phone = await open(tester, phone: size);
        await phone.asks(_plain());
        final view = _cardView(tester);
        expect(_more, findsNothing, reason: 'nothing under the fold');
        for (final answer in _plainAnswers) {
          expect(_button(answer), findsOneWidget, reason: answer);
          expect(
            tester.getRect(_button(answer)).bottom,
            lessThanOrEqualTo(view.bottom),
            reason: answer,
          );
        }
        // The conversation's last lines stay in sight above it.
        expect(view.top, greaterThan(size.top + titleRoom + 40));

        await tester.tap(_button('1. Yes'));
        await frames(tester);
        expect(phone.answers.single['answers'], {
          'Approve Bash command': 'Yes',
        });
        await phone.close();
      },
      variant: phoneSystems,
    );
  }

  testWidgets('with the keyboard down the card takes up to two thirds of the '
      'room under the title, with it up half', (tester) async {
    final phone = await open(tester, phone: _phone61);
    await phone.asks(_permission(_longCommand));
    final down = _card(tester).height, roomDown = _room(tester);
    expect(down, lessThanOrEqualTo(roomDown * 2 / 3 + .5));
    expect(down, greaterThan(roomDown / 2 + 1));
    // The conversation's last lines stay in sight above it.
    expect(roomDown - down, greaterThan(100));

    raiseKeyboard(tester);
    await frames(tester);
    final up = _card(tester).height, roomUp = _room(tester);
    expect(up, lessThanOrEqualTo(roomUp / 2 + .5));
    expect(up, greaterThan(roomUp / 2 - 40));

    lowerKeyboard(tester);
    await frames(tester);
    expect(_card(tester).height, down);
    await phone.close();
  });

  // The smallest iPhone the app runs on, the iPhone SE and a small Android phone, at the text sizes Settings reaches.
  for (final (name, size) in [
    ('the smallest iPhone', smallestPhone),
    ('an iPhone SE', smallPhone),
    ('a small Android phone', _android),
  ]) {
    for (final scale in [1.0, 19 / 14, 1.5]) {
      testWidgets(
        'where they do not all fit on $name at ${scale.toStringAsFixed(2)}, '
        'the fold cuts through an answer, never between two',
        (tester) async {
          final phone = await open(tester, phone: size, textScale: scale);
          var cuts = 0;
          for (final long in [20, 45]) {
            for (var words = 1; words <= 40; words += 1) {
              await phone.asks(_asking(words, id: 'q$words', long: long));
              final fold = _cardView(tester).bottom;
              final answers = _answers(tester);
              if (answers.isNotEmpty &&
                  answers.last.bottom > fold + .01 &&
                  answers.first.top < fold) {
                cuts++;
                final reason =
                    '$words words, $long: the fold at $fold, $answers';
                final cut = answers.indexWhere(
                  (a) => a.top + 4 < fold && a.bottom - 4 > fold,
                );
                expect(cut, isNonNegative, reason: reason);
                // The one above it is clear of the fade: its first tap answers.
                if (cut > 0) {
                  final sent = phone.answers.length;
                  await tester.tapAt(answers[cut - 1].center);
                  await frames(tester);
                  expect(phone.answers, hasLength(sent + 1), reason: reason);
                }
              }
              await phone.gone('q$words');
            }
          }
          expect(cuts, greaterThan(10));
          await phone.close();
        },
      );
    }
  }

  for (final (raise, name) in [(true, 'rises'), (false, 'goes')]) {
    testWidgets('as the keyboard $name under a finger already down, the tap '
        'answers what was there, or nothing', (tester) async {
      // A keyboard without its suggestion strip, under which an answer stands clear of the fade.
      final phone = await open(
        tester,
        phone: (
          size: _phone69.size,
          top: _phone69.top,
          bottom: _phone69.bottom,
          keyboard: 260,
        ),
      );
      if (!raise) {
        raiseKeyboard(tester);
        await frames(tester);
      }
      await phone.asks(_permission('npm test'));
      // The lowest answer clear of the fade, which the card's move takes furthest.
      final view = _cardView(tester);
      final fade = _fade.evaluate().isEmpty
          ? view.bottom
          : tester.getRect(_fade.first).top;
      final clear = Rect.fromLTRB(view.left, view.top, view.right, fade);
      const labels = [
        '1. Yes',
        "2. Yes, and don't ask again for rm commands",
        '3. No',
      ];
      Rect seen(String answer, Rect within) => tester
          .getRect(find.widgetWithText(OutlinedButton, answer))
          .intersect(within);
      final whole = labels.where((answer) => seen(answer, clear).height >= 12);
      expect(whole, isNotEmpty, reason: 'an answer clear of the fade');
      final target = whole.last;
      final button = find.widgetWithText(OutlinedButton, target);
      final before = tester.getRect(button);
      final finger = await tester.startGesture(seen(target, clear).center);
      await tester.pump();
      raise ? raiseKeyboard(tester) : lowerKeyboard(tester);
      await frames(tester);
      expect(tester.getRect(button).top, isNot(before.top), reason: 'it moved');
      await finger.up();
      await frames(tester);
      // Growing, the card keeps the answer in sight: it answers. Shrinking, it may put it under the fade: then the tap
      // only scrolls the card on.
      final answered = [
        {'Approve Bash': target.substring(3)},
      ];
      expect([
        for (final a in phone.answers) a['answers'],
      ], raise ? anyOf(isEmpty, answered) : answered);
      await phone.close();
    });
  }

  testWidgets('a card shows at the height it keeps from its first frame, and '
      'as the keyboard moves', (tester) async {
    for (final (size, words) in [
      (_phone61, 40),
      (smallestPhone, 1),
      (smallestPhone, 40),
    ]) {
      final phone = await open(tester, phone: size);
      await phone.app.handleMachineEventForTest('m', {
        'type': 'commander_question',
        'agentId': 'a',
        'dbSessionId': 'session-a',
        'payload': _asking(words, id: 'q', long: 20),
      });
      await tester.pump();
      final first = _card(tester).height;
      await frames(tester);
      expect(_card(tester).height, first, reason: '$words words on $size');
      for (final move in [raiseKeyboard, lowerKeyboard]) {
        move(tester);
        await tester.pump();
        final now = _card(tester).height;
        await frames(tester);
        expect(_card(tester).height, now, reason: '$words words on $size');
      }
      await phone.close();
    }
  });

  for (final (name, size, scale) in [
    ('larger text', _phone61, 2.0),
    ('the smallest iPhone', smallestPhone, 1.0),
    ('the smallest iPhone with larger text', smallestPhone, 1.5),
    ('a small Android phone with larger text', _android, 1.5),
    ('a small Android phone with the largest text', _android, 2.0),
    ('a phone on its side', _landscape, 1.0),
    ('a phone on its side with larger text', _landscape, 1.5),
  ]) {
    testWidgets('$name: nothing overflows and the message box stays whole', (
      tester,
    ) async {
      final phone = await open(tester, phone: size, textScale: scale);
      for (final keyboard in [false, true]) {
        keyboard ? raiseKeyboard(tester) : lowerKeyboard(tester);
        await frames(tester);
        await phone.asks(_permission(_longCommand, id: 'q$keyboard'));
        expect(tester.takeException(), isNull);
        final box = tester.getRect(_field);
        final glass =
            size.size.height - (keyboard ? size.keyboard : size.bottom);
        expect(box.bottom, lessThanOrEqualTo(glass + .5));
        expect(box.top, greaterThanOrEqualTo(_card(tester).bottom - .5));
        await phone.gone('q$keyboard');
      }
      await phone.close();
    });
  }

  testWidgets('an answer of two lines keeps the room above and below it that '
      'one of a line has', (tester) async {
    const long =
        "Yes, and don't ask again for psql commands in ~/code/api and every folder under it";
    final phone = await open(tester, phone: _phone69);
    await phone.asks({
      ..._permission('psql -f db/migrations/0042_split_sessions.sql'),
      'questions': [
        {
          'key': 'Approve Bash',
          'q': 'Approve Bash: psql -f db/migrations/0042_split_sessions.sql',
          'options': ['Yes', long, 'No'],
          'multi': false,
        },
      ],
    });
    ({double above, double below, double words}) room(String answer) {
      final button = find.widgetWithText(OutlinedButton, answer);
      final drawn = tester.getRect(
        find.descendant(of: button, matching: find.byType(Material)).first,
      );
      final words = tester.getRect(find.text(answer));
      return (
        above: words.top - drawn.top,
        below: drawn.bottom - words.bottom,
        words: words.height,
      );
    }

    final one = room('1. Yes');
    final two = room('2. $long');
    expect(two.words, greaterThan(one.words * 1.5), reason: 'two lines');
    expect(one.above, greaterThan(4));
    expect(two.above, moreOrLessEquals(one.above, epsilon: .5));
    expect(two.below, moreOrLessEquals(one.below, epsilon: .5));

    // The same space between every two answers, after one of two lines too, where a wrong tap costs most.
    final drawn = _answers(tester);
    expect(drawn, hasLength(3));
    final first = drawn[1].top - drawn[0].bottom;
    expect(first, greaterThan(8));
    expect(
      drawn[2].top - drawn[1].bottom,
      moreOrLessEquals(first, epsilon: .5),
    );
    // And each is still pressed across a thumb's reach, by its edge.
    await tester.tapAt(drawn[2].bottomCenter + const Offset(0, 5));
    await frames(tester);
    expect(phone.answers.single['answers'], {'Approve Bash': 'No'});
    await phone.close();
  });
}
