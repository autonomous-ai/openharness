// A relayed machine the relay parked (`MACHINE_OFFLINE`) comes back by push, not by a backend read
// (#5298 T10). The backend's safety net reads the machine list every 15 minutes now, and since #5297
// neither the list nor that read brings a parked machine online: `node_status` does, or its socket's
// own recheck connecting. These run the real WsConn, whose sockets the test opens (`openSocket`).
import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

/// How long the fake daemon takes to answer a frame or open a socket.
const _latency = Duration(milliseconds: 50);

const _machine = Machine(
  machineId: 'm',
  authMode: MachineAuthMode.remote,
  name: 'MacBook Pro',
  status: 'offline',
);

/// The account's machine list, which says the machine is off throughout: only a push brings it back.
class _Api extends ApiClient {
  _Api() : super(config: AppConfig.dev, session: AuthSession());
  int reads = 0;

  @override
  Future<Map<String, dynamic>?> me() async => null;
  @override
  Future<Map<String, dynamic>?> desk() async => null;
  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;
  @override
  Future<List<Machine>> machines() async {
    reads++;
    return const [_machine];
  }
}

/// No daemon on this computer: `m` is the only machine.
class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  @override
  Future<String?> computerId() async => 'aabbccddeeff0011';
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      null;
}

/// A socket to this computer's daemon. Its relay refuses the select as `MACHINE_OFFLINE`, or, when
/// [accepted], selects the machine, stays up and answers every request.
class _Socket implements WebSocketChannel {
  _Socket({required this.accepted});

  final bool accepted;
  final _down = StreamController<dynamic>();
  late final _sink = _Sink(this);
  int? _closeCode;
  String? _closeReason;

  @override
  Future<void> get ready => Future<void>.delayed(_latency);
  @override
  Stream<dynamic> get stream => _down.stream;
  @override
  WebSocketSink get sink => _sink;
  @override
  int? get closeCode => _closeCode;
  @override
  String? get closeReason => _closeReason;

  void _frame(Map<String, dynamic> frame) {
    final type = frame['type'] as String;
    final payload = frame['payload'] as Map<String, dynamic>? ?? const {};
    if (type == 'machine_select') {
      Timer(_latency, () {
        if (!accepted) return _drop(1011, 'MACHINE_OFFLINE');
        _send({
          'type': 'connected',
          'payload': {'machineId': payload['machineId']},
        });
      });
      return;
    }
    final requestId = payload['requestId'];
    if (requestId is! String) return;
    Timer(
      _latency,
      () => _send({
        'type': '${type}_result',
        'payload': {..._answer(type), 'requestId': requestId},
      }),
    );
  }

  static Map<String, dynamic> _answer(String type) => switch (type) {
    'agents_list' => {
      'agents': [
        {
          'id': 'a',
          'name': 'a',
          'engine': 'codex',
          'terminal': {'available': true},
        },
      ],
    },
    'terminal_capabilities' => {
      'protocolVersion': TerminalSession.protocolVersion,
      'backend': 'tmux',
      'available': true,
    },
    _ => <String, dynamic>{},
  };

  void _send(Map<String, dynamic> frame) {
    if (!_down.isClosed) _down.add(jsonEncode(frame));
  }

  void _drop(int code, [String? reason]) {
    if (_down.isClosed) return;
    _closeCode = code;
    _closeReason = reason;
    unawaited(_down.close());
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Sink implements WebSocketSink {
  _Sink(this._socket);
  final _Socket _socket;

  @override
  void add(dynamic data) {
    // Terminal bytes ride binary frames; the fake daemon answers only JSON ones.
    if (data is! String) return;
    _socket._frame(jsonDecode(data) as Map<String, dynamic>);
  }

  @override
  Future<void> close([int? closeCode, String? closeReason]) async =>
      _socket._drop(closeCode ?? 1000);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Signed in, with `m`'s socket the rig's.
class _App extends AppNotifier {
  _App(_Api api, WsConn Function() connection)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        localCliDiscovery: _Discovery(),
        connectionForTest: (_) => connection(),
      ) {
    this.api = api;
  }
  @override
  Future<void> ensureCliDaemonReady() async {}
}

class _Rig {
  _Rig(this.async, {bool tile = true}) {
    app = _App(api, () => conn)
      ..status = AppStatus.authenticated
      ..redialClock = (() => async.elapsed);
    conn = WsConn(
      wsBaseUrl: 'wss://unused.test',
      autonomousEnv: 'prod',
      machineId: 'm',
      accessTokenProvider: (_, _) async => 'unused',
      onAuthFailure: (_) {},
      onEvent: (event) => app.handleEventForTest('m', event),
      onStatus: (status) => app.connectionStatusForTest('m', status),
      transportKind: WsTransportKind.localPlaintext,
      localWsUri: Uri.parse('ws://127.0.0.1:1/api/local-ws'),
      allowLocalTcpFixture: true,
      openSocket: (uri, protocols) {
        dialedAt.add(async.elapsed);
        return _Socket(accepted: accept);
      },
    );
    app.machines = const [_machine];
    machine = app.machineStates['m'] = MachineState(_machine)
      ..nodeOnline = true;
    if (tile) {
      app.adoptSessionForTest(
        TerminalSession(
          machineId: 'm',
          agentId: 'a',
          agentName: 'a',
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (_) async => true,
          // The fake daemon never answers an open; keep the open watchdog out of these timelines.
          resyncTimeout: const Duration(hours: 1),
        )..status = TerminalSessionStatus.controlling,
      );
    }
  }

  final FakeAsync async;
  final api = _Api();
  late final _App app;
  late final WsConn conn;
  late final MachineState machine;
  final dialedAt = <Duration>[];

  /// When the machine was called offline ([parkAndList]).
  Duration offlineAt = Duration.zero;

  /// The relay lets the next dial in.
  var accept = false;

  /// The relay refuses the first dial: once the drop has outlasted the hold, whose end reads the
  /// machine list, the machine is offline. Then a refresh, which says offline and arms the
  /// backend's safety net.
  void parkAndList() {
    unawaited(conn.connect());
    async.elapse(const Duration(seconds: 1));
    expect(conn.isParked, isTrue);
    expect(machine.nodeOnline, isTrue, reason: 'held');
    async.elapse(AppNotifier.reachHold);
    expect(machine.nodeOnline, isFalse);
    offlineAt = async.elapsed;
    expect(api.reads, 1, reason: 'the hold\'s end');
    unawaited(app.refreshMachines());
    async.flushMicrotasks();
    expect(api.reads, 2);
  }

  /// The gaps between consecutive dials, in whole seconds.
  List<int> get gaps => [
    for (var i = 1; i < dialedAt.length; i++)
      (dialedAt[i] - dialedAt[i - 1]).inSeconds,
  ];

  void dispose() {
    unawaited(conn.close());
    app.dispose();
    async.flushMicrotasks();
  }
}

void main() {
  test('a parked machine whose node_status goes online comes back with no backend tick', () {
    fakeAsync((async) {
      final rig = _Rig(async)..parkAndList();
      expect(rig.machine.pendingOfflineAgentId, 'a');
      final reads = rig.api.reads;
      final dials = rig.dialedAt.length;
      final pushedAt = async.elapsed;

      rig.accept = true;
      unawaited(
        rig.app.handleEventForTest('m', {
          'type': 'node_status',
          'payload': {'online': true},
        }),
      );
      async.elapse(const Duration(seconds: 1));

      // Before the offline poll's first 5 s step, and long before the safety net's 15 minutes.
      expect(
        async.elapsed - rig.offlineAt,
        lessThan(const Duration(seconds: 5)),
      );
      expect(pushedAt, lessThan(AppNotifier.machineListSafetyNetInterval));
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.conn.isParked, isFalse);
      expect(rig.conn.isReady, isTrue);
      expect(rig.dialedAt, hasLength(dials + 1), reason: 'woken once');
      expect(rig.machine.pendingOfflineAgentId, isNull, reason: 'its tile');
      expect(rig.api.reads, reads, reason: 'no /api/machines read');
      rig.dispose();
    });
  });

  // The safety net's read finds the machine still listed off and leaves its socket alone: no dial,
  // and the recheck's doubling waits run on through it. The recheck that finds the machine back
  // brings it online.
  test("the safety net leaves a parked socket's recheck alone, and the recheck brings it back", () {
    fakeAsync((async) {
      final rig = _Rig(async, tile: false)..parkAndList();
      rig.machine.agentLoadStatus = AgentLoadStatus.error;

      // Rechecks at 30, 90, 210 and 450 s; the safety net at 15 min; the next recheck at 930 s.
      async.elapse(
        AppNotifier.machineListSafetyNetInterval + const Duration(seconds: 20),
      );
      expect(rig.api.reads, 3, reason: 'the safety net read the list');
      expect(rig.gaps, [30, 60, 120, 240]);
      expect(rig.conn.isParked, isTrue);
      expect(rig.machine.nodeOnline, isFalse);

      rig.accept = true;
      async.elapse(const Duration(seconds: 20));
      expect(rig.gaps, [30, 60, 120, 240, 480]);
      expect(rig.conn.isReady, isTrue);
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.api.reads, 3);
      rig.dispose();
    });
  });
}
