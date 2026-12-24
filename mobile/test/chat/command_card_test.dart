import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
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

  Future<void> gone(String id) =>
      _event('commander_question_close', {'requestId': id});

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }
}

final _inTerminal = find.text('Answer in terminal');
Finder _button(String label) =>
    find.widgetWithText(OutlinedButton, label).hitTestable();

void main() {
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

  testWidgets('answered in another app, its card goes', (tester) async {
    final phone = await open(tester);
    await phone.asks(_permission('rm -rf build'));
    expect(find.text('Approve Bash: rm -rf build'), findsOneWidget);
    await phone.gone('q_run');
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    expect(phone.answers, isEmpty);
    await phone.close();
  });

  testWidgets('after a dropped line, the card the computer says again is '
      'answered as before', (tester) async {
    final phone = await open(tester);
    await phone.asks(_permission('rm -rf build'));
    // The line drops: what the phone held of the computer goes with it.
    phone.app.stateOf('m')!.blockedAgents.clear();
    await phone._event('commander_questions_open', {'requestIds': <String>[]});
    expect(find.text('Approve Bash: rm -rf build'), findsNothing);
    // Back, the computer says what still waits.
    await phone.asks(_permission('rm -rf build'));
    await tester.tap(_button('3. No'));
    await frames(tester);
    expect(phone.answers.single['requestId'], 'q_run');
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
}
