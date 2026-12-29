import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

const _text = 'fix the footer';

/// Where the app looks for a message the agent has not read, as far as it heard (#6149): the agent ended, so what is in none
/// of its conversations goes back to the person.
void main() {
  /// The computer's answer: a row for each ask, asked now.
  Map<String, dynamic> tail(List<(int, String)> asks, {bool hasMore = false}) {
    final now = DateTime.now().millisecondsSinceEpoch;
    return {
      'rows': [
        for (final (turn, ask) in asks) {'turn': turn, 'at': now, 'ask': ask},
      ],
      'hasMore': hasMore,
      'now': now,
    };
  }

  /// The app, its agent `a` at work in the conversation [session]. [answer] is the computer's to each read of one.
  Future<ViewerRig> atWork({
    String? session = 'one',
    required Map<String, dynamic> Function(Map<String, dynamic> asked) answer,
  }) async {
    final rig = viewerApp();
    addTearDown(rig.app.dispose);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.conn('m').answers.addAll({
      'agents_list': (_) => {
        'agents': [agentJson('a', sessionId: session)],
      },
      'terminal_capabilities': (_) => capabilities(),
      'session_tail': answer,
    });
    await rig.app.bootstrap();
    await settle();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await settle();
    rig.app.stateOf('m')!.messageOutcomeAvailable = true;
    await push(rig, 'm', 'turn_started', {
      'agentId': 'a',
      'userMessage': 'fix the page',
    });
    return rig;
  }

  /// [_text] sent to it in the conversation [sentIn]; then its engine ends, in [endsIn].
  Future<ViewerRig> look({
    String? sentIn = 'one',
    String? endsIn = 'one',
    required Map<String, dynamic> Function(Map<String, dynamic> asked) answer,
  }) async {
    final rig = await atWork(session: sentIn, answer: answer);
    final sent = rig.app.sentMessages;
    final id = sent.begin('m', 'a', _text);
    await push(rig, 'm', 'message_outcome', {'messageId': id, 'state': 'sent'});
    expect(sent.rows('m', 'a').single.text, _text);
    expect(rig.conn('m').payloadsOf('session_tail'), isEmpty);
    await push(rig, 'm', 'agent_synced', {
      'agent': agentJson(
        'a',
        sessionId: endsIn,
        status: 'stopped',
        terminal: false,
      ),
    });
    await settle();
    return rig;
  }

  /// The conversations read, and the turn each page was to end before.
  List<(Object?, Object?)> reads(ViewerRig rig) => [
    for (final asked in rig.conn('m').payloadsOf('session_tail'))
      (asked['sessionId'], asked['beforeTurn']),
  ];

  void isRead(ViewerRig rig) {
    expect(rig.app.sentMessages.rows('m', 'a'), isEmpty);
    expect(rig.app.sentMessages.box('m', 'a'), isEmpty);
    expect(rig.app.sentMessages.line('m', 'a'), isNull);
  }

  void isBack(ViewerRig rig) {
    expect(rig.app.sentMessages.rows('m', 'a'), isEmpty);
    expect(rig.app.sentMessages.box('m', 'a'), _text);
  }

  test('read, and much said since: its page is looked for', () async {
    final rig = await look(
      answer: (asked) => asked['beforeTurn'] == null
          ? tail([(9, 'and then the header')], hasMore: true)
          : tail([(1, _text)]),
    );
    expect(reads(rig), [('one', null), ('one', 9)]);
    isRead(rig);
  });

  test('read, and /clear since: it is in the conversation before', () async {
    final rig = await look(
      endsIn: 'two',
      answer: (asked) => asked['sessionId'] == 'one'
          ? tail([(1, _text)])
          : throw refusal('NOT_INDEXED'),
    );
    expect(reads(rig), unorderedEquals([('one', null), ('two', null)]));
    isRead(rig);
  });

  test('read since a /clear, the chat from before it still held here and gone '
      'from the computer: no row', () async {
    final rig = await atWork(answer: (_) => tail([(1, _text)]));
    final chats = rig.app.chatConversations, conn = rig.conn('m');
    Map<String, dynamic> page(_) => {'events': <Object>[], 'hasMore': false};
    conn.answers['session_get'] = page;
    chats.open('m', 'a', 'one');
    await settle();
    conn.answers['session_get'] = (asked) =>
        asked['sessionId'] == 'one' ? throw refusal('NOT_FOUND') : page(asked);
    await push(rig, 'm', 'agent_synced', {
      'agent': agentJson('a', sessionId: 'two'),
    });
    chats.open('m', 'a', 'two');
    await push(rig, 'm', 'turn_started', {
      'agentId': 'a',
      'userMessage': 'fix the page',
    });
    final sent = rig.app.sentMessages;
    await push(rig, 'm', 'message_outcome', {
      'messageId': sent.begin('m', 'a', _text),
      'state': 'sent',
    });
    expect(sent.rows('m', 'a').single.text, _text);
    await push(rig, 'm', 'agent_synced', {
      'agent': agentJson(
        'a',
        sessionId: 'two',
        status: 'stopped',
        terminal: false,
      ),
    });
    await settle();
    expect(reads(rig), [('two', null)]);
    isRead(rig);
  });

  test('in no conversation: back', () async {
    final rig = await look(
      endsIn: 'two',
      answer: (_) => tail([(1, 'fix the page')]),
    );
    expect(reads(rig), unorderedEquals([('one', null), ('two', null)]));
    isBack(rig);
  });

  test('nobody ever asked anything in it: back', () async {
    isBack(await look(answer: (_) => throw refusal('NOT_INDEXED')));
  });

  test(
    'the agent has no conversation at all: back, with nothing read',
    () async {
      final rig = await look(
        sentIn: null,
        endsIn: null,
        answer: (_) => throw StateError('read'),
      );
      expect(reads(rig), isEmpty);
      isBack(rig);
    },
  );

  for (final (what, answer) in <(String, Map<String, dynamic> Function())>[
    ('times out', () => throw const WsRequestTimeout('session_tail')),
    ('is refused', () => throw refusal('SERVICE_UNAVAILABLE')),
  ]) {
    test('a read that $what proves nothing: it waits on', () async {
      final rig = await look(answer: (_) => answer());
      expect(rig.app.sentMessages.rows('m', 'a').single.text, _text);
      expect(rig.app.sentMessages.box('m', 'a'), isEmpty);
    });
  }

  for (final (type, says) in [
    ('user_message', 'content'),
    ('turn_started', 'userMessage'),
  ]) {
    test('its line said again by a computer that had not watched, in a '
        '$type: looked for', () async {
      final rig = await atWork(answer: (_) => tail([(1, _text)]));
      final sent = rig.app.sentMessages;
      await push(rig, 'm', 'message_outcome', {
        'messageId': sent.begin('m', 'a', _text),
        'state': 'sent',
      });
      expect(sent.rows('m', 'a').single.text, _text);
      await push(
        rig,
        'm',
        type,
        {'agentId': 'a', says: _text},
        {'replay': true},
      );
      await settle();
      expect(reads(rig), [('one', null)]);
      isRead(rig);
    });
  }

  test(
    'sent while the terminals close at a sign-out: nothing of it is left',
    () async {
      final rig = await atWork(answer: (_) => tail([]));
      final sent = rig.app.sentMessages;
      var last = false;
      // It lets go of the messages first, and has not come to its next step.
      sent.addListener(() {
        if (last) return;
        last = true;
        scheduleMicrotask(() => sent.begin('m', 'a', _text));
      });
      await rig.app.logout();
      expect(last, isTrue);
      expect(sent.rows('m', 'a'), isEmpty);
    },
  );
}
