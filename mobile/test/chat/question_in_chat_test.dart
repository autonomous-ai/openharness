import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../account_fixture.dart' show choiceState, limitMenuRows;
import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import '../viewer_app_fixture.dart' show agentJson;
import 'chat_fixture.dart';

/// Codex asking to run a command it left rows of out of its screen: its own capture's words.
const _cutCommand =
    '\x1b[H\x1b[2J  Would you like to run the following command?\r\n\r\n'
    '  Reason: Make three files\r\n\r\n'
    '  \$ set -e\r\n'
    '  [… 12 lines] ^a view all\r\n'
    '› 1. Yes, proceed (y)\r\n'
    '  2. No, and tell Codex what to do differently (esc)\r\n'
    '  Press enter to confirm or esc to cancel';

/// A question of its queue under [over], which tells whether it is whole.
String _queued(String over) =>
    '\x1b[H\x1b[2J$over\r\n\r\n  Go on?\r\n\r\n'
    '  › 1. Yes\r\n    2. No\r\n\r\n'
    '  enter submit   ⌃] skip   ⇧→ main prompt';
const _wholeQueue = '• Queued follow-up inputs';

/// The phone's page over the agent `a` of the computer `m`, as chat unless told.
class _Phone {
  _Phone(this.tester, this.engine);

  final WidgetTester tester;
  final String engine;
  late final conn = EdgeConn(
    {
      'agents_list': {
        'agents': [agentJson('a', engine: engine, sessionId: 'session-a')],
      },
    },
    (type, _) => type == 'session_get'
        ? {'events': chatRows(4), 'hasMore': false}
        : null,
  )..handshaken = true;
  late final AppNotifier app = edgeApp(
    agents: [edgeAgent('a', engine: engine)],
    conn: conn,
  );
  final mic = edgeVoice();
  final keys = StringBuffer();

  late final session = TerminalSession(
    machineId: 'm',
    agentId: 'a',
    agentName: 'a',
    engineId: engine,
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

  Iterable<Object?> get sent => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload['content'],
  ];

  Future<void> show({bool live = true}) async {
    app.adoptSessionForTest(session);
    if (live) await comesLive();
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: mic.voice,
        ),
      ),
    );
    await frames(tester);
  }

  /// Its terminal's first screen.
  Future<void> comesLive() async {
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
  }

  Future<void> _event(String type, Map<String, dynamic> payload) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': payload,
    });
    await tester.pump();
  }

  /// The computer says the agent asks [id], with [answers].
  Future<void> asks(
    String id,
    List<String> answers, {
    String words = 'Do you want to proceed?',
  }) => _event('commander_question', {
    'requestId': id,
    'questions': [
      {'q': words, 'options': answers},
    ],
  });

  /// The computer says [id] is gone.
  Future<void> gone(String id) =>
      _event('commander_question_close', {'requestId': id});

  /// "Needs you" at no moment of the next [length].
  Future<void> neverNeedsYou(Duration length) async {
    const step = Duration(milliseconds: 100);
    for (var at = Duration.zero; at <= length; at += step) {
      expect(_needsYou, findsNothing, reason: 'after $at');
      await tester.pump(step);
    }
  }

  Future<void> draws(String screen) async {
    session.terminal.write(screen);
    await frames(tester);
  }

  Future<void> speak(String words, Finder button) async {
    mic.stt.replies.add(words);
    await tester.tap(button);
    await tester.pump();
    await tester.tap(button);
    await frames(tester, count: 3, duration: const Duration(milliseconds: 20));
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

final _needsYou = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.text('Needs you'),
);
final _inTerminal = find.text('Answer in terminal');

void main() {
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
  });
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(WidgetTester tester, {String engine = 'codex'}) async {
    setPhone(tester, largePhone);
    final phone = _Phone(tester, engine);
    await phone.show();
    return phone;
  }

  group('a command that is not whole', () {
    testWidgets('is answered from its chat by no tap, voice or screen reader', (
      tester,
    ) async {
      final phone = await open(tester);
      final semantics = tester.ensureSemantics();
      await phone.draws(_cutCommand);
      expect(find.text('Not the whole command'), findsOneWidget);
      expect(find.textContaining(r'$ set -e'), findsOneWidget);
      expect(find.textContaining('Yes, proceed'), findsNothing);
      // The terminal under the chat offers a screen reader none of its answers either.
      expect(
        find.semantics.byLabel(RegExp('Yes, proceed')).evaluate(),
        isEmpty,
      );

      for (final words in ['yes', 'no, use dist instead', 'one']) {
        await phone.speak(words, find.byType(ChatMicButton).hitTestable());
        // The words are kept, as for any question that is answered on screen.
        expect(phone.mic.voice.transcript, words);
        phone.mic.voice.clear();
        await tester.pump(const Duration(seconds: 2));
      }
      expect(phone.keys.toString(), isEmpty);
      expect(phone.sent, isEmpty);

      await tester.tap(_inTerminal);
      await frames(tester);
      expect(find.byType(ChatTranscriptView), findsNothing);
      expect(phone.keys.toString(), isEmpty);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('takes no answer pressed while it was', (tester) async {
      final phone = await open(tester);
      await phone.draws(_queued(_wholeQueue));
      final finger = await tester.startGesture(
        tester.getCenter(find.text('1. Yes')),
      );
      await tester.pump(const Duration(seconds: 1));
      await phone.draws(_queued('• Working'));
      expect(find.text('Not the whole question'), findsOneWidget);
      await finger.up();
      await tester.pump();
      expect(phone.keys.toString(), isEmpty);

      // One pressed as another computer had the terminal, which comes back with less of it, then with all.
      for (final (over, pressed) in [('• Working', ''), (_wholeQueue, '1')]) {
        await phone.draws(_queued(_wholeQueue));
        phone.session.status = TerminalSessionStatus.takenOver;
        await tester.tap(find.text('1. Yes'));
        await tester.pump();
        expect(phone.app.paneOfAgent('m', 'a')!.session, same(phone.session));
        await goLive(phone.session);
        phone.session.terminal.write(_queued(over));
        phone.session.status = TerminalSessionStatus.controlling;
        await tester.pump(const Duration(milliseconds: 100));
        expect(phone.keys.toString(), pressed);
      }
      await phone.close();
    });

    testWidgets('is answered in the terminal as before, by a tap or by voice', (
      tester,
    ) async {
      await chatViewStore.setChatByDefault(false);
      final phone = await open(tester);
      await phone.draws(_cutCommand);
      expect(find.text('tap an answer · or say it'), findsOneWidget);
      final semantics = tester.ensureSemantics();
      await tester.pump();
      tester.semantics.tap(find.semantics.byLabel(RegExp('^Answer 1 Yes')));
      await tester.pump();
      expect(phone.keys.toString(), '1');
      semantics.dispose();
      await phone.speak('no', find.byType(VoiceMicCore));
      expect(phone.keys.toString(), '12');
      await phone.close();
    });
  });

  group('"Needs you"', () {
    /// Claude Code's permission prompt of today, which the phone doesn't read.
    final permission =
        '\x1b[H\x1b[2J${'─' * 40}\r\n Bash command\r\n\r\n   make deploy\r\n\r\n'
        ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n'
        ' Esc to cancel · Tab to amend';
    const answers = ['Yes', 'No'];

    /// A question of its own, which the phone reads.
    final cache =
        '\x1b[H\x1b[2J${'─' * 40}\r\n ☐ Cache\r\n\r\n Use the cache?\r\n\r\n'
        ' ❯ 1. Yes\r\n   2. No\r\n\r\n Enter to select · Esc to cancel';
    const working = '\x1b[H\x1b[2J✻ Working… (esc to interrupt)';

    testWidgets('stands where the phone has no card for what is asked, until '
        'the computer says it is gone', (tester) async {
      final phone = await open(tester, engine: 'claude');
      await phone.draws(working);
      await phone.neverNeedsYou(const Duration(seconds: 2));

      await phone.draws(permission);
      await phone.asks('q1', answers);
      await tester.pump(const Duration(seconds: 2));
      expect(_needsYou, findsOneWidget);
      expect(_inTerminal, findsOneWidget);
      expect(find.text('1. Yes'), findsNothing);

      await phone.gone('q1');
      expect(_needsYou, findsNothing);

      await phone.asks('q2', answers);
      await tester.pump(const Duration(seconds: 2));
      await tester.tap(_inTerminal);
      await frames(tester);
      expect(find.byType(ChatTranscriptView), findsNothing);
      expect(phone.keys.toString(), isEmpty);
      await phone.close();
    });

    testWidgets('comes at once for an engine the phone reads no dialog of', (
      tester,
    ) async {
      final phone = await open(tester, engine: 'opencode');
      await phone.asks('q1', answers);
      expect(_needsYou, findsOneWidget);
      await phone.gone('q1');
      expect(_needsYou, findsNothing);
      await phone.close();
    });

    testWidgets('never comes before the card of a question it reads', (
      tester,
    ) async {
      final phone = await open(tester, engine: 'claude');
      await phone.asks('q1', answers, words: 'Use the cache?');
      await phone.neverNeedsYou(const Duration(milliseconds: 500));
      phone.session.terminal.write(cache);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      expect(find.text('1. Yes'), findsOneWidget);
      await phone.close();
    });

    testWidgets('nor on a page opened onto one, its screen still on its way', (
      tester,
    ) async {
      setPhone(tester, largePhone);
      final phone = _Phone(tester, 'claude');
      await phone.show(live: false);
      await phone.asks('q1', answers, words: 'Use the cache?');
      await phone.neverNeedsYou(const Duration(seconds: 3));
      await phone.comesLive();
      phone.session.terminal.write(cache);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      expect(find.text('1. Yes'), findsOneWidget);
      await phone.close();
    });

    for (final (told, before, after) in [
      ('told before it', true, false),
      ('told after it', false, true),
    ]) {
      testWidgets('nor after an answer, the question $told and gone late', (
        tester,
      ) async {
        final phone = await open(tester, engine: 'claude');
        await phone.draws(cache);
        if (before) await phone.asks('q1', answers, words: 'Use the cache?');
        await tester.tap(find.text('1. Yes'));
        phone.session.terminal.write(working);
        await phone.neverNeedsYou(const Duration(milliseconds: 1500));
        expect(find.text('1. Yes'), findsNothing);
        if (after) await phone.asks('q1', answers, words: 'Use the cache?');
        await phone.neverNeedsYou(const Duration(seconds: 6));
        await phone.gone('q1');

        // The next one, right after, is one of its own.
        phone.session.terminal.write(permission);
        await phone.asks('q2', answers);
        await tester.pump(const Duration(seconds: 2));
        expect(_needsYou, findsOneWidget);
        await phone.close();
      });
    }

    testWidgets('not for a limit, which has a card of its own', (tester) async {
      final phone = await open(tester, engine: 'claude');
      await phone.draws(permission);
      await phone.asks('q1', limitMenuRows, words: 'What do you want to do?');
      await phone.neverNeedsYou(const Duration(seconds: 2));

      phone.app.stateOf('m')!.agents = [
        Agent.fromJson(
          agentJson(
            'a',
            sessionId: 'session-a',
            extra: {'accountState': choiceState},
          ),
        ),
      ];
      await phone.asks('q2', answers);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      await phone.close();
    });
  });
}
