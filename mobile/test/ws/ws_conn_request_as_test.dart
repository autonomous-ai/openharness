import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/e2ee/relay_session_crypto.dart';
import 'package:harness_mobile/viewer/e2ee_relay_codec.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../e2ee/machine_session.dart' show machineId;
import 'fake_relay.dart';

/// What became of an answer sent under the question's id while [frame] came from the machine, sealed or not, and the
/// events the page heard.
Future<(String, List<String>)> _answerMeets(
  Map<String, dynamic> frame, {
  required bool seal,
}) async {
  final phone = await E2eeIdentity.generate();
  final relay = await FakeRelay.start(await E2eeIdentity.generate());
  addTearDown(relay.stop);
  final events = <String>[];
  final conn = WsConn(
    wsBaseUrl: relay.url,
    connectChannel: relay.connect,
    autonomousEnv: 'test',
    machineId: machineId,
    accessTokenProvider: (_, _) async => 'token',
    onAuthFailure: (_) {},
    onEvent: (event) => events.add('${event['type']}'),
    onStatus: (_) {},
    relayCodecs: (id) async => E2eeRelayCodec(
      await RelaySessionCrypto.start(
        machineId: id,
        identity: phone,
        peerPub: relay.machineIdentity.pub,
      ),
    ),
  );
  addTearDown(conn.close);
  final session = relay.nextSession();
  unawaited(conn.connect());
  final link = await session.timeout(const Duration(seconds: 5));
  await conn.waitUntilReady(timeout: const Duration(seconds: 5));
  final sent = Completer<void>();
  relay.onFrame = (_, f) {
    if (f['type'] == 'question_response' && !sent.isCompleted) sent.complete();
  };
  var said = 'waiting';
  unawaited(
    conn
        .requestAs(
          'q_1',
          'question_response',
          payload: {'agentId': 'a1'},
          timeout: const Duration(seconds: 3),
        )
        .then(
          (reply) => said = 'reply ${reply['ok'] ?? reply['questions']}',
          onError: (Object e) =>
              said = e is WsRequestFailure ? 'error ${e.code}' : 'error',
        ),
  );
  await sent.future.timeout(const Duration(seconds: 5));
  final type = frame['type'] as String;
  final payload = frame['payload'] as Map<String, dynamic>;
  link.send(
    seal
        ? {...link.machine!.group(type, payload), 'agentId': 'a1'}
        : {'type': type, 'agentId': 'a1', 'payload': payload},
  );
  await pumpEventQueue(times: 200);
  return (said, events);
}

void main() {
  // An answer goes under its question's id (#6150): a second under the same id while the first waits would take its
  // place and leave the first to its timeout's clock.
  test(
    'a request under an id still waiting for its reply is not sent again',
    () async {
      final conn = WsConn(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
      final first = conn.requestAs(
        'q_1',
        'question_response',
        timeout: const Duration(milliseconds: 50),
      );
      await expectLater(
        conn.requestAs('q_1', 'question_response'),
        throwsStateError,
      );
      await expectLater(first, throwsA(isA<WsRequestTimeout>()));
    },
    timeout: const Timeout(Duration(seconds: 5)),
  );

  // The question's id is the question's frames' too: only its result, sealed, is the answer's reply (Builder09's read).
  group('an answer under its question\'s id', () {
    test('lets the question\'s close by as the event it is', () async {
      final (said, events) = await _answerMeets({
        'type': 'commander_question_close',
        'payload': {'requestId': 'q_1'},
      }, seal: true);
      expect(said, 'waiting');
      expect(events, contains('commander_question_close'));
    });

    test('and the question said again', () async {
      final (said, events) = await _answerMeets({
        'type': 'commander_question',
        'payload': {'requestId': 'q_1', 'questions': <Object>[]},
      }, seal: true);
      expect(said, 'waiting');
      expect(events, contains('commander_question'));
    });

    test('takes no ok nobody sealed', () async {
      final (said, _) = await _answerMeets({
        'type': 'question_response_result',
        'payload': {'requestId': 'q_1', 'ok': true},
      }, seal: false);
      expect(said, 'waiting');
    });

    test('takes its sealed result, and an error in the clear', () async {
      expect(
        (await _answerMeets({
          'type': 'question_response_result',
          'payload': {'requestId': 'q_1', 'ok': true},
        }, seal: true)).$1,
        'reply true',
      );
      expect(
        (await _answerMeets({
          'type': 'question_response_result',
          'payload': {'requestId': 'q_1', 'error': 'STALE_QUESTION'},
        }, seal: false)).$1,
        'error STALE_QUESTION',
      );
    });
  });

  // A command's question and answer name it in their words and keys: the log says which and how many, never what.
  group('the log line of', () {
    const asked = 'Approve Bash: deploy --to staging made-up-secret';
    test('an answer names no words', () {
      final line = WsConn.summaryOf('question_response', {
        'agentId': 'a1',
        'requestId': 'q_1',
        'answers': {asked: 'Yes'},
        'expectedQuestions': [
          {'key': asked, 'q': asked},
        ],
        'selectedLabels': {
          asked: ['Yes'],
        },
      });
      expect(line, '{agentId: a1, requestId: q_1}');
    });

    test('a question names no words either', () {
      final line = WsConn.summaryOf('commander_question', {
        'agentId': 'a1',
        'requestId': 'q_1',
        'questions': [
          {
            'key': asked,
            'q': asked,
            'options': ['Yes', 'No'],
          },
        ],
        'notification': asked,
        'permission': {'command': 'deploy made-up-secret', 'whole': true},
      });
      expect(line, '{agentId: a1, requestId: q_1, options: 2, whole: true}');
    });
  });
}
