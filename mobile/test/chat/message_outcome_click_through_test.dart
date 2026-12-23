import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;

/// A message sent from the phone, and what the person sees of what became of it.
void main() {
  group('whether the computer says what became of a message', () {
    /// `m`'s terminal answer read by the app, [known] being what the app held before it.
    Future<bool> read({
      required bool known,
      Map<String, Object?> says = const {},
      bool fails = false,
    }) async {
      final conn =
          EdgeConn(
              {
                'agents_list': {
                  'agents': [agentJson('a')],
                },
              },
              (type, _) => fails && type == 'terminal_capabilities'
                  ? throw const WsRequestTimeout('terminal_capabilities')
                  : null,
            )
            ..handshaken = true;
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
}
