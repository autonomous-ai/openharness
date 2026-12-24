import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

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
      ),
    );
    await frames(tester);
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
}
