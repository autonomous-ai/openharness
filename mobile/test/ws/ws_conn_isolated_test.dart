import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/e2ee/envelope.dart' show isWrapped;
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/e2ee/relay_session_crypto.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/viewer/e2ee_relay_codec.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../e2ee/machine_session.dart' show machineId;
import 'fake_relay.dart';
import 'memory_web_socket.dart';

/// A connection of its own to one of the account's computers, for another account's harness
/// (`sharing/shared_window.dart`): the relay sends it only what is addressed to it, refuses an
/// offline computer at once, and the share it opens leaves sealed and stays off the log.
void main() {
  /// The first frame a connection sends: its select.
  Future<Map<String, dynamic>> selectOf({required bool isolated}) {
    final selected = Completer<Map<String, dynamic>>();
    final conn = WsConn(
      wsBaseUrl: 'ws://fixture.invalid',
      connectChannel: (_, {protocols}) {
        final (client, server) = MemoryWebSocket.pair();
        server.stream.listen((raw) {
          if (!selected.isCompleted) {
            selected.complete(
              jsonDecode(raw as String) as Map<String, dynamic>,
            );
          }
        });
        client.accept();
        return client;
      },
      autonomousEnv: 'test',
      machineId: 'm',
      accessTokenProvider: (_, _) async => 'token',
      onAuthFailure: (_) {},
      onEvent: (_) {},
      onStatus: (_) {},
      isolated: isolated,
    );
    addTearDown(conn.close);
    unawaited(conn.connect());
    return selected.future.timeout(const Duration(seconds: 5));
  }

  test('an isolated connection selects its machine as a background relay that refuses an offline machine', () async {
    expect(await selectOf(isolated: true), {
      'type': 'machine_select',
      'payload': {
        'machineId': 'm',
        'relayIsolation': true,
        'offline': 'refuse',
      },
    });
  });

  test('every other connection selects as before', () async {
    expect(await selectOf(isolated: false), {
      'type': 'machine_select',
      'payload': {'machineId': 'm'},
    });
  });

  test(
    'the share a window opens leaves sealed, and no log line names it',
    () async {
      const shareId = 'share-7f3a9c2e-secret';
      const owner = 'owner-machine-5d1e8b40';
      final lines = <String>[];
      final before = appLog;
      appLog = _Log(lines);
      addTearDown(() => appLog = before);

      final phone = await E2eeIdentity.generate();
      final machineIdentity = await E2eeIdentity.generate();
      final relay = await FakeRelay.start(machineIdentity);
      addTearDown(relay.stop);
      final conn = WsConn(
        wsBaseUrl: relay.url,
        connectChannel: relay.connect,
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => 'token',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
        relayCodecs: (machineId) async => E2eeRelayCodec(
          await RelaySessionCrypto.start(
            machineId: machineId,
            identity: phone,
            peerPub: machineIdentity.pub,
          ),
        ),
        isolated: true,
      );
      addTearDown(conn.close);
      final session = relay.nextSession();
      unawaited(conn.connect());
      final link = await session.timeout(const Duration(seconds: 5));
      await conn.waitUntilReady(timeout: const Duration(seconds: 5));

      final opened = Completer<Map<String, dynamic>>();
      relay.onFrame = (link, frame) {
        if (frame['type'] == 'shared_window_open' && !opened.isCompleted) {
          opened.complete(frame);
        }
      };
      final reply = conn.request(
        'shared_window_open',
        payload: {'machineId': owner, 'shareId': shareId},
      );
      final frame = await opened.future.timeout(const Duration(seconds: 5));
      // The relay can read neither which share nor whose machine.
      expect(isWrapped(frame['payload']), isTrue);
      expect(jsonEncode(frame), isNot(contains(shareId)));
      expect(jsonEncode(frame), isNot(contains(owner)));
      final asked = link.machine!.openDown(frame)!;
      expect((asked['machineId'], asked['shareId']), (owner, shareId));

      link.send(
        link.machine!.target('shared_window_open_result', {
          'requestId': asked['requestId'],
          'readOnly': false,
        }),
      );
      expect(
        await reply.timeout(const Duration(seconds: 5)),
        containsPair('readOnly', false),
      );
      expect(
        lines.where((line) => line.contains(shareId) || line.contains(owner)),
        isEmpty,
      );
    },
  );
}

class _Log implements AppLog {
  _Log(this.lines);
  final List<String> lines;

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category $message ${error ?? ''}');
}
