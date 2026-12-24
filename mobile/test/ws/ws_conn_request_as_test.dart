import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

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
}
