import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/teammate_message.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

/// #6168. The chat asks the agent's computer which heads in its rows name messages Harness typed into it
/// (`agent_messages { action: 'delivered' }`). Only the owner's computer can say; one that can't leaves every row the
/// person's, as before.
void main() {
  late _Log log;
  late AppLog before;

  setUp(() {
    before = appLog;
    appLog = log = _Log();
  });
  tearDown(() => appLog = before);

  Future<ViewerRig> rig() async {
    final rig = viewerApp();
    rig.api.onMachines = () async => [remoteMachine('m', name: 'MacBook')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('lead', name: 'Builder08')],
    };
    await rig.app.bootstrap();
    await settle();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await settle();
    addTearDown(rig.app.dispose);
    return rig;
  }

  test(
    'asks for the ids once each, at most 50, and reads the answer',
    () async {
      final app = await rig();
      final conn = app.conn('m');
      conn.answers['agent_messages'] = (_) => {
        'messages': [
          {
            'id': 'm0000001',
            'head': '[m0000001 from Lead · Codex · studio]',
            'from': 'Lead',
            'fyi': false,
          },
        ],
        'others': ['m0000002'],
      };
      final ids = [for (var i = 0; i < 60; i++) 'm${'$i'.padLeft(7, '0')}'];

      final answer = await app.app.deliveredIn('m', 'lead', [...ids, ...ids]);

      expect(conn.payloadsOf('agent_messages'), [
        {
          'action': 'delivered',
          'agentId': 'lead',
          'ids': ids.take(50).toList(),
        },
      ]);
      expect(answer.named.keys, ['m0000001']);
      expect(answer.others, {'m0000002'});
      expect(log.lines, isEmpty);
    },
  );

  test('no ids: no ask', () async {
    final app = await rig();
    final answer = await app.app.deliveredIn('m', 'lead', const []);
    expect(answer.named, isEmpty);
    expect(app.conn('m').payloadsOf('agent_messages'), isEmpty);
  });

  test(
    'a computer that can\'t say knows nothing, logged by how it failed',
    () async {
      final app = await rig();
      final conn = app.conn('m');
      // An older computer's no, or one not the owner's, is its answer; a timeout or a lost line is none, asked again.
      Future<void> knowsNothing({bool answered = true}) async {
        final answer = await app.app.deliveredIn('m', 'lead', ['m0000001']);
        expect(answer.named, isEmpty);
        expect(answer.others, isEmpty);
        expect(answer.answered, answered);
      }

      for (final code in [
        'UNKNOWN_ACTION',
        'OWNER_REQUIRED',
        'GUEST_NOT_ALLOWED',
      ]) {
        conn.answers['agent_messages'] = (_) => throw refusal(code);
        await knowsNothing();
      }
      conn.answers['agent_messages'] = (_) =>
          throw const WsRequestTimeout('agent_messages');
      await knowsNothing(answered: false);
      conn.answers['agent_messages'] = (_) => throw StateError('line lost');
      await knowsNothing(answered: false);
      conn.answers['agent_messages'] = (_) => {'messages': 'not a list'};
      await knowsNothing(answered: false);
      expect(log.lines, [
        'warn messages delivered ask: old',
        'warn messages delivered ask: not owner',
        'warn messages delivered ask: not owner',
        'warn messages delivered ask: timeout',
        'warn messages delivered ask: error',
        'warn messages delivered ask: error',
      ]);
    },
  );

  // #6179: its rows wait on for the next line.
  test(
    'an ask whose line went is logged as that, and is no word on the computer',
    () async {
      final app = await rig();
      final conn = app.conn('m');
      conn.answers['agent_messages'] = (_) {
        app.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        throw const WsRequestTimeout('agent_messages');
      };
      final answer = await app.app.deliveredIn('m', 'lead', ['m0000001']);
      expect(answer.answered, isFalse);
      expect(log.lines, ['warn messages delivered ask: line lost']);
      expect(app.app.chatConversations.whoseSaid!('m'), isTrue);
    },
  );

  // Each way that `line_lost_test.dart` has: what is said of the line's end before the ask fails, and after.
  for (final (how, before, after) in <(String, _Said, _Said)>[
    (
      'its socket closed',
      (app) =>
          app.app.connectionStatusForTest('m', ConnectionStatus.reconnecting),
      (app) {},
    ),
    (
      // `WsConn.close` fails what was asked first, and says that it ended only once its channel is closed.
      'the app closed it, to unlink the computer',
      (app) => app.conn('m').ready = false,
      (app) =>
          app.app.connectionStatusForTest('m', ConnectionStatus.disconnected),
    ),
    (
      'another was taken in its place',
      (app) =>
          app.app.connectionStatusForTest('m', ConnectionStatus.connecting),
      (app) {},
    ),
    (
      'another is up in its place, and nobody said that it ended',
      (app) => app.app.connectionStatusForTest('m', ConnectionStatus.connected),
      (app) {},
    ),
    (
      'a select was refused, and then its socket closed',
      (app) =>
          push(app, 'm', 'machine_select_error', const {'error': 'NOT_FOUND'}),
      (app) =>
          app.app.connectionStatusForTest('m', ConnectionStatus.reconnecting),
    ),
  ]) {
    test('$how under the ask: the row waits on all along, and the next line is '
        'asked once', () async {
      final app = await rig();
      final conn = app.conn('m');
      const row =
          '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\nRead it.';
      conn.answers['session_get'] = (_) => {
        'events': [
          {
            'type': 'user_message',
            'payload': {'content': row},
          },
        ],
        'hasMore': false,
      };
      final answer = Completer<Map<String, dynamic>>();
      conn.answers['agent_messages'] = (_) => answer.future;
      final chat = app.app.chatConversations.open('m', 'lead', 's1');
      await settle();
      expect(chat.items.single.awaitsWhose, isTrue);
      var right = 0;
      chat.addListener(() {
        final item = chat.items.single;
        if (!item.awaitsWhose && item.teammate == null) right++;
      });
      conn.answers['agent_messages'] = (_) => {
        'messages': [
          {
            'id': 'm4fbfmpz',
            'head': row.split('\n').first,
            'from': 'Builder03-c484',
            'fyi': false,
            'typed': typedHash(row),
          },
        ],
      };

      before(app);
      answer.completeError(Exception('WS closed'));
      await settle();
      after(app);
      await settle();
      expect(log.lines, ['warn messages delivered ask: line lost']);
      expect(
        conn.payloadsOf('agent_messages'),
        hasLength(app.app.lineProved('m') ? 2 : 1),
      );

      conn.ready = true;
      app.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      expect(chat.items.single.teammate?.name, 'Builder03');
      expect(right, 0);
      expect(conn.payloadsOf('agent_messages'), hasLength(2));
    });
  }

  test('one\'s own chat asks again what got no answer once its computer\'s line is up again', () async {
    final app = await rig();
    final conn = app.conn('m');
    const row =
        '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\nRead it.';
    conn.answers['session_get'] = (_) => {
      'events': [
        {
          'type': 'user_message',
          'payload': {'content': row},
        },
      ],
      'hasMore': false,
    };
    conn.answers['agent_messages'] = (_) =>
        throw const WsRequestTimeout('agent_messages');
    app.app.chatConversations.open('m', 'lead', 's1');
    await settle();
    expect(conn.payloadsOf('agent_messages'), hasLength(1));
    app.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
    await settle();
    expect(conn.payloadsOf('agent_messages'), hasLength(1));
    app.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await settle();
    expect(conn.payloadsOf('agent_messages'), hasLength(2));
  });

  // A computer that can't say, or doesn't in time, is kept so for as long as its line stays up, so that
  // its rows stand as the person's from their first frame, and none of them moves.
  test('one that can\'t say, or doesn\'t in time, is asked nothing more on that line; a new line asks again', () async {
    final app = await rig();
    final conn = app.conn('m');
    const row =
        '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\nRead it.';
    conn.answers['session_get'] = (_) => {
      'events': [
        {
          'type': 'user_message',
          'payload': {'content': row},
        },
      ],
      'hasMore': false,
    };
    for (final fails in <Object>[
      refusal('UNKNOWN_ACTION'),
      refusal('OWNER_REQUIRED'),
      const WsRequestTimeout('agent_messages'),
    ]) {
      conn.answers['agent_messages'] = (_) => throw fails;
      final asked = conn.payloadsOf('agent_messages').length;
      final first = app.app.chatConversations.open('m', 'lead', 's$asked');
      await settle();
      expect(conn.payloadsOf('agent_messages'), hasLength(asked + 1));
      expect(conn.timeouts['agent_messages'], deliveredWait);
      expect(first.items.single.awaitsWhose, isFalse);
      final next = app.app.chatConversations.open('m', 'lead', 'n$asked');
      expect(next.items, isEmpty);
      await settle();
      expect(next.items.single.awaitsWhose, isFalse, reason: '$fails');
      expect(conn.payloadsOf('agent_messages'), hasLength(asked + 1));
      // On the new line it answers; what got none is asked again there.
      conn.answers['agent_messages'] = (_) => {'messages': <Object>[]};
      app.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      await settle();
      app.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
    }
    // A lost line or an answer that can't be read is no word on the computer: the next chat asks.
    conn.answers['agent_messages'] = (_) => throw StateError('line lost');
    app.app.chatConversations.open('m', 'lead', 'lost');
    await settle();
    final asked = conn.payloadsOf('agent_messages').length;
    app.app.chatConversations.open('m', 'lead', 'after');
    await settle();
    expect(conn.payloadsOf('agent_messages'), hasLength(asked + 1));
  });
}

typedef _Said = void Function(ViewerRig app);

/// The `messages` lines only: the app's start logs its own.
class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) {
    if (category == 'messages') lines.add('${level.name} $category $message');
  }
}
