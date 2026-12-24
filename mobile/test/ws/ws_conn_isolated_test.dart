import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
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

  /// An isolated connection through its E2EE handshake, the socket it rode in on, and the next
  /// `shared_window_open` it sends, as sent. [onEvent] and [onStatus] hear what it hands on; [via]
  /// is the relay, when the test plays it further.
  Future<(WsConn, RelayLink, Future<Map<String, dynamic>>)> sealed({
    void Function(Map<String, dynamic> event)? onEvent,
    void Function(ConnectionStatus status)? onStatus,
    FakeRelay? via,
  }) async {
    final phone = await E2eeIdentity.generate();
    final relay = via ?? await FakeRelay.start(await E2eeIdentity.generate());
    if (via == null) addTearDown(relay.stop);
    final machineIdentity = relay.machineIdentity;
    final conn = WsConn(
      wsBaseUrl: relay.url,
      connectChannel: relay.connect,
      autonomousEnv: 'test',
      machineId: machineId,
      accessTokenProvider: (_, _) async => 'token',
      onAuthFailure: (_) {},
      onEvent: onEvent ?? (_) {},
      onStatus: onStatus ?? (_) {},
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
    final open = opened.future.timeout(const Duration(seconds: 5));
    // A test that opens nothing leaves it unanswered.
    open.ignore();
    return (conn, link, open);
  }

  test(
    'the share a window opens leaves sealed, and no log line names it',
    () async {
      const shareId = 'share-7f3a9c2e-secret';
      const owner = 'owner-machine-5d1e8b40';
      final lines = <String>[];
      final before = appLog;
      appLog = _Log(lines);
      addTearDown(() => appLog = before);

      final (conn, link, opened) = await sealed();
      final reply = conn.request(
        'shared_window_open',
        payload: {'machineId': owner, 'shareId': shareId},
      );
      final frame = await opened;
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

  test(
    'a computer that cannot open it says so in the clear, and is heard',
    () async {
      final (conn, link, opened) = await sealed();
      final reply = conn.request(
        'shared_window_open',
        payload: {'machineId': 'om', 'shareId': 'g1'},
      );
      final asked = link.machine!.openDown(await opened)!;
      // A daemon from before share windows answers what it does not know in the clear.
      link.send({
        'type': 'shared_window_open_result',
        'payload': {'requestId': asked['requestId'], 'error': 'UNSUPPORTED'},
      });
      await expectLater(
        reply,
        throwsA(
          isA<WsRequestFailure>().having((e) => e.code, 'code', 'UNSUPPORTED'),
        ),
      );
    },
  );

  test('what another account\'s machine says is logged by its type alone, never what it names', () async {
    final lines = <String>[];
    final before = appLog;
    appLog = _Log(lines);
    addTearDown(() => appLog = before);
    final heard = StreamController<String>();
    addTearDown(() => unawaited(heard.close()));
    final (conn, link, _) = await sealed(
      onEvent: (event) => heard.add(event['type'] as String),
    );
    final types = StreamIterator(heard.stream);
    addTearDown(types.cancel);

    link.send(
      link.machine!.target('terminal_ready', {
        'requestId': 't',
        'streamId': 's',
        'heldBy': 'Owner Person',
      }),
    );
    link.send(
      link.machine!.target('terminal_closed', {
        'streamId': 's',
        'code': 'TAKEN',
        'takenBy': 'Another Guest',
      }),
    );
    for (final type in ['terminal_ready', 'terminal_closed']) {
      expect(
        await types.moveNext().timeout(const Duration(seconds: 5)),
        isTrue,
      );
      expect(types.current, type);
    }
    expect(lines.where((line) => line.contains('terminal_ready')), isNotEmpty);
    expect(lines.where((line) => line.contains('terminal_closed')), isNotEmpty);
    for (final said in ['Owner Person', 'Another Guest', 'TAKEN']) {
      expect(lines.where((line) => line.contains(said)), isEmpty);
    }
  });

  test('an answer in the clear that would open it is no answer', () async {
    final (conn, link, opened) = await sealed();
    final reply = conn.request(
      'shared_window_open',
      payload: {'machineId': 'om', 'shareId': 'g1'},
    );
    final asked = link.machine!.openDown(await opened)!;
    // Only the computer opens a share: the relay could have written this one.
    link.send({
      'type': 'shared_window_open_result',
      'payload': {'requestId': asked['requestId'], 'readOnly': false},
    });
    link.send(
      link.machine!.target('shared_window_open_result', {
        'requestId': asked['requestId'],
        'readOnly': true,
      }),
    );
    expect(
      await reply.timeout(const Duration(seconds: 5)),
      containsPair('readOnly', true),
    );
  });

  test(
    'a window closed in the clear is not heard: only the computer ends one',
    () async {
      final heard = StreamController<Map<String, dynamic>>();
      addTearDown(() => unawaited(heard.close()));
      final (_, link, _) = await sealed(onEvent: heard.add);
      final events = StreamIterator(heard.stream);
      addTearDown(events.cancel);

      // The relay could have written this one.
      link.send({
        'type': 'shared_window_closed',
        'payload': {'code': 'SHARING_ENDED'},
      });
      link.send(
        link.machine!.target('shared_window_closed', {'code': 'OWNER_OFFLINE'}),
      );
      expect(
        await events.moveNext().timeout(const Duration(seconds: 5)),
        isTrue,
      );
      expect(events.current['type'], 'shared_window_closed');
      expect(events.current['payload'], {'code': 'OWNER_OFFLINE'});
    },
  );

  test('what became of a message is heard only sealed', () async {
    final heard = StreamController<Map<String, dynamic>>();
    addTearDown(() => unawaited(heard.close()));
    final (_, link, _) = await sealed(onEvent: heard.add);
    final events = StreamIterator(heard.stream);
    addTearDown(events.cancel);

    link.send({
      'type': 'message_outcome',
      'payload': {'messageId': 'x', 'state': 'refused'},
    });
    link.send(
      link.machine!.target('message_outcome', {
        'messageId': 'x',
        'state': 'sent',
      }),
    );
    expect(await events.moveNext().timeout(const Duration(seconds: 5)), isTrue);
    expect(events.current['type'], 'message_outcome');
    expect(events.current['payload'], {'messageId': 'x', 'state': 'sent'});
  });

  test('what a window acts on is heard only sealed: the relay could have written it in the clear', () async {
    final heard = StreamController<Map<String, dynamic>>();
    addTearDown(() => unawaited(heard.close()));
    final (_, link, _) = await sealed(onEvent: heard.add);
    final events = StreamIterator(heard.stream);
    addTearDown(events.cancel);

    // What the window acts on itself (`sharing/shared_window.dart`): a shares read, typing
    // stopped, a terminal ended. The computer seals everything it passes on of a window.
    const acted = <(String, Map<String, dynamic>)>[
      ('observer_share_changed', {}),
      ('terminal_closed', {'streamId': 's', 'code': 'WRITE_REMOVED'}),
      ('terminal_error', {'requestId': 't', 'code': 'VIEW_ONLY'}),
    ];
    for (final (type, payload) in acted) {
      link.send({'type': type, 'payload': payload});
    }
    // The relay's own word stays in the clear.
    link.send({
      'type': 'node_status',
      'payload': {'online': true},
    });
    for (final (type, payload) in acted) {
      link.send(link.machine!.target(type, payload));
    }
    final got = <Map<String, dynamic>>[];
    for (var index = 0; index < 4; index++) {
      expect(
        await events.moveNext().timeout(const Duration(seconds: 5)),
        isTrue,
      );
      got.add(events.current);
    }
    expect(got.map((event) => event['type']), [
      'node_status',
      for (final (type, _) in acted) type,
    ]);
    expect(got.map((event) => event['payload']), [
      {'online': true},
      for (final (_, payload) in acted) payload,
    ]);
  });

  test('a shared agent\'s chat leaves sealed, is heard only sealed, and stays off the log: the relay could have written a page, a push, an answer or a gap', () async {
    final lines = <String>[];
    final before = appLog;
    appLog = _Log(lines);
    addTearDown(() => appLog = before);
    final relay = await FakeRelay.start(await E2eeIdentity.generate());
    addTearDown(relay.stop);
    final heard = StreamController<Map<String, dynamic>>();
    addTearDown(() => unawaited(heard.close()));
    final (conn, link, _) = await sealed(via: relay, onEvent: heard.add);
    final events = StreamIterator(heard.stream);
    addTearDown(events.cancel);
    final sent = {
      'observer_chat_read': Completer<Map<String, dynamic>>(),
      'observer_chat_send': Completer<Map<String, dynamic>>(),
    };
    relay.onFrame = (_, frame) {
      final waiting = sent[frame['type']];
      if (waiting != null && !waiting.isCompleted) waiting.complete(frame);
    };

    final page = conn.request('observer_chat_read', payload: {'agentId': 'x'});
    final reply = conn.request(
      'observer_chat_send',
      payload: {'agentId': 'x', 'content': 'ship it'},
    );
    final read = await sent['observer_chat_read']!.future.timeout(
      const Duration(seconds: 5),
    );
    final send = await sent['observer_chat_send']!.future.timeout(
      const Duration(seconds: 5),
    );
    // The relay reads neither which agent nor what the guest typed.
    expect(isWrapped(read['payload']), isTrue);
    expect(isWrapped(send['payload']), isTrue);
    expect(jsonEncode(send), isNot(contains('ship it')));
    final readId = link.machine!.openDown(read)!['requestId'];
    final sendId = link.machine!.openDown(send)!['requestId'];

    const forged = [
      {'type': 'text_delta', 'content': 'forged words'},
    ];
    const owners = [
      {'type': 'text_delta', 'content': 'Done.'},
    ];
    // In the clear, as the relay could write them: a page and a refusal for the read, a send
    // said to have gone, a push.
    link.send({
      'type': 'observer_chat_page',
      'payload': {'requestId': readId, 'events': forged, 'more': false},
    });
    link.send({
      'type': 'observer_chat_read_result',
      'payload': {'requestId': readId, 'error': 'UNSUPPORTED'},
    });
    link.send({
      'type': 'observer_chat_send_result',
      'payload': {'requestId': sendId, 'ok': true},
    });
    link.send({
      'type': 'observer_chat_events',
      'payload': {'agentId': 'x', 'events': forged},
    });
    // A gap would read the newest page again, each time the relay said so.
    link.send({
      'type': 'observer_chat_gap',
      'payload': {'agentId': 'x'},
    });
    // The relay's own word stays in the clear.
    link.send({
      'type': 'node_status',
      'payload': {'online': true},
    });
    link.send(
      link.machine!.target('observer_chat_events', {
        'agentId': 'x',
        'events': owners,
      }),
    );
    link.send(link.machine!.target('observer_chat_gap', {'agentId': 'x'}));
    link.send(
      link.machine!.target('observer_chat_page', {
        'requestId': readId,
        'events': owners,
        'more': false,
      }),
    );
    link.send(
      link.machine!.target('observer_chat_send_result', {
        'requestId': sendId,
        'error': 'VIEW_ONLY',
      }),
    );

    expect(await page.timeout(const Duration(seconds: 5)), {
      'requestId': readId,
      'events': owners,
      'more': false,
    });
    await expectLater(
      reply,
      throwsA(
        isA<WsRequestFailure>().having((e) => e.code, 'code', 'VIEW_ONLY'),
      ),
    );
    final got = <Map<String, dynamic>>[];
    for (var index = 0; index < 3; index++) {
      expect(
        await events.moveNext().timeout(const Duration(seconds: 5)),
        isTrue,
      );
      got.add(events.current);
    }
    expect(got.map((event) => event['type']), [
      'node_status',
      'observer_chat_events',
      'observer_chat_gap',
    ]);
    expect(got[1]['payload'], {'agentId': 'x', 'events': owners});
    expect(got.last['payload'], {'agentId': 'x'});
    for (final words in ['ship it', 'Done.', 'forged words']) {
      expect(lines.where((line) => line.contains(words)), isEmpty);
    }
  });

  test('no frame of a shared agent\'s chat is worth logging: the owner\'s transcript and the guest\'s words', () {
    for (final type in const [
      'observer_chat_read',
      'observer_chat_read_result',
      'observer_chat_page',
      'observer_chat_events',
      'observer_chat_send',
      'observer_chat_send_result',
      'observer_chat_gap',
    ]) {
      expect(WsConn.worthLogging(type), isFalse, reason: type);
    }
  });

  test('with no session to seal it, nothing only a computer says of a window is heard', () async {
    final heard = StreamController<Map<String, dynamic>>();
    addTearDown(() => unawaited(heard.close()));
    final server = Completer<MemoryWebSocket>();
    final conn = WsConn(
      wsBaseUrl: 'ws://fixture.invalid',
      connectChannel: (_, {protocols}) {
        final (client, end) = MemoryWebSocket.pair();
        client.accept();
        server.complete(end);
        return client;
      },
      autonomousEnv: 'test',
      machineId: 'm',
      accessTokenProvider: (_, _) async => 'token',
      onAuthFailure: (_) {},
      onEvent: heard.add,
      onStatus: (_) {},
      isolated: true,
    );
    addTearDown(conn.close);
    unawaited(conn.connect());
    final end = await server.future.timeout(const Duration(seconds: 5));
    final sent = StreamIterator(
      end.stream.map((raw) => jsonDecode(raw as String) as Map),
    );
    addTearDown(sent.cancel);
    expect(await sent.moveNext(), isTrue);
    expect(sent.current['type'], 'machine_select');
    end.sink.add(
      jsonEncode({
        'type': 'connected',
        'payload': {'machineId': 'm'},
      }),
    );
    await conn.waitUntilReady(timeout: const Duration(seconds: 5));

    final reply = conn.request(
      'shared_window_open',
      payload: {'machineId': 'om', 'shareId': 'g1'},
      timeout: const Duration(milliseconds: 300),
    );
    expect(await sent.moveNext(), isTrue);
    final requestId = (sent.current['payload'] as Map)['requestId'];
    end.sink.add(
      jsonEncode({
        'type': 'shared_window_open_result',
        'payload': {'requestId': requestId, 'readOnly': false},
      }),
    );
    end.sink.add(
      jsonEncode({
        'type': 'shared_window_closed',
        'payload': {'code': 'SHARING_ENDED'},
      }),
    );
    end.sink.add(
      jsonEncode({
        'type': 'node_status',
        'payload': {'online': true},
      }),
    );
    await expectLater(reply, throwsA(isA<WsRequestTimeout>()));
    final events = StreamIterator(heard.stream);
    addTearDown(events.cancel);
    expect(await events.moveNext().timeout(const Duration(seconds: 5)), isTrue);
    expect(events.current['type'], 'node_status');
  });

  // The computer holds at most 64 sessions (cli/src/lib/e2ee/manager.ts), and drops a phone's when
  // it is unpaired: then it detaches the window and says only this, in the clear, to whatever that
  // connection sends next. Nothing else would redial it, and keys would go nowhere.
  group('the computer no longer knows the session', () {
    late List<ConnectionStatus> statuses;
    late Completer<void> stopped;

    Future<(WsConn, RelayLink, FakeRelay)> told() async {
      final relay = await FakeRelay.start(await E2eeIdentity.generate());
      addTearDown(relay.stop);
      statuses = [];
      stopped = Completer<void>();
      final (conn, link, _) = await sealed(
        via: relay,
        onStatus: (status) {
          statuses.add(status);
          if (status == ConnectionStatus.disconnected && !stopped.isCompleted) {
            stopped.complete();
          }
        },
      );
      return (conn, link, relay);
    }

    void gone(RelayLink link) => link.send({
      'type': 'e2e_session_unknown',
      'payload': {
        'refused': {'type': 'shared_window_open', 'n': 0},
      },
    });

    test('dials a new one, and what waited on the old fails', () async {
      final (conn, link, relay) = await told();
      final reply = conn.request(
        'shared_window_open',
        payload: {'machineId': 'om', 'shareId': 'g1'},
      );
      final failed = expectLater(reply, throwsA(isA<Exception>()));
      final next = relay.nextSession();

      gone(link);

      final again = await next.timeout(const Duration(seconds: 5));
      expect(again, isNot(same(link)));
      await conn.waitUntilReady(timeout: const Duration(seconds: 5));
      await failed;
      expect(statuses, [
        ConnectionStatus.connecting,
        ConnectionStatus.connected,
        ConnectionStatus.connecting,
        ConnectionStatus.connected,
      ]);
    });

    test('unpaired, the new one is refused and the connection stops', () async {
      final (_, link, relay) = await told();
      relay.deny = true;

      gone(link);

      await stopped.future.timeout(const Duration(seconds: 5));
      expect(relay.links, hasLength(2));
      expect(relay.links.last.frames.map((frame) => frame['type']), [
        'machine_select',
        'e2e_hello',
      ]);
    });
  });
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
