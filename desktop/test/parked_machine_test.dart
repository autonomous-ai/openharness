// A machine whose socket the relay parked (`MACHINE_OFFLINE`) and that the machine list already calls
// online (#5297). The backend lists a waking machine about 34 s before the relay lets its socket in; trusting
// the list flipped its tiles every ~5.5 s for the whole wake. Online comes from the machine: its socket
// connecting, or `node_status`.
//
// Uses only API that is on main (e03f8ba34a) as well, so the numbers test below runs there for the "before".
import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

Machine _machine({required bool online}) => Machine(
  machineId: 'm',
  authMode: MachineAuthMode.remote,
  name: 'MacBook Pro',
  status: online ? 'online' : 'offline',
);

/// The account's machine list, as `/api/machines` answers it now, counted.
class _Api extends ApiClient {
  _Api() : super(config: AppConfig.dev, session: AuthSession());
  List<Machine> listed = [_machine(online: false)];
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
    return listed;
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

/// The machine's socket, parked by the relay until [back] or [connectNow].
class _Link extends WsConn {
  _Link(String machineId, this.app)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final AppNotifier app;
  bool parked = false;
  bool ready = false;

  /// The relay lets the next dial in.
  bool back = false;
  final wakes = <String>[];
  final requests = <String>[];
  int dials = 0;
  int forced = 0;
  int waits = 0;
  Timer? _dial;
  final _waiters = <Completer<void>>[];

  @override
  bool get isParked => parked;
  @override
  bool get isReady => ready;

  /// A dial the relay answers after 500 ms: parked again, or in when [back].
  void _startDial() {
    _dial?.cancel();
    dials++;
    app.connectionStatusForTest(machineId, ConnectionStatus.connecting);
    _dial = Timer(const Duration(milliseconds: 500), () {
      _dial = null;
      if (back) return connectNow();
      parked = true;
      app.connectionStatusForTest(machineId, ConnectionStatus.reconnecting);
    });
  }

  void connectNow() {
    _dial?.cancel();
    _dial = null;
    parked = false;
    ready = true;
    for (final waiter in _waiters) {
      waiter.complete();
    }
    _waiters.clear();
    app.connectionStatusForTest(machineId, ConnectionStatus.connected);
  }

  @override
  void wake(String reason) {
    wakes.add(reason);
    if (parked && _dial == null) _startDial();
  }

  @override
  Future<void> forceReconnect() async {
    forced++;
    ready = false;
    _startDial();
  }

  @override
  Future<void> waitUntilReady({required Duration timeout}) {
    waits++;
    if (ready) return Future<void>.value();
    final waiter = Completer<void>();
    _waiters.add(waiter);
    return waiter.future.timeout(
      timeout,
      onTimeout: () {
        _waiters.remove(waiter);
        throw const WsRequestTimeout('machine_select');
      },
    );
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    requests.add(type);
    return switch (type) {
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
  }

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async => true;
}

/// Signed in, with `m`'s socket faked, one [_Link] per machine id.
class _App extends AppNotifier {
  _App(_Api api, Map<String, _Link> links)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        localCliDiscovery: _Discovery(),
        connectionForTest: (id) => links[id]!,
      ) {
    this.api = api;
  }
  @override
  Future<void> ensureCliDaemonReady() async {}
}

const _offlineLine =
    'Harness is offline. Run harness start on that machine to reconnect.';

class _Rig {
  _Rig(this.async) {
    final previous = appLog;
    appLog = StreamAppLog(log);
    addTearDown(() => appLog = previous);
    app = _App(api, links)
      ..status = AppStatus.authenticated
      ..redialClock = (() => async.elapsed);
    link = links['m'] = _Link('m', app);
    app.machines = [_machine(online: false)];
    machine = app.machineStates['m'] = MachineState(_machine(online: false))
      ..nodeOnline = true;
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'codex',
      send: (_, _) async => true,
      sendBinary: (_) async => true,
      // The fake daemon never answers an open; keep the open watchdog out of these timelines.
      resyncTimeout: const Duration(hours: 1),
    )..status = TerminalSessionStatus.controlling;
    app.adoptSessionForTest(session);
  }

  final FakeAsync async;
  final log = LogStream();
  final api = _Api();
  final links = <String, _Link>{};
  late final _App app;
  late final _Link link;
  late final MachineState machine;
  late final TerminalSession session;

  /// The relay refuses the socket: once the drop has outlasted the hold, the tile goes offline
  /// (one WARN) and the offline poll starts. Times below count from here ([elapseTo]).
  void park() {
    link.parked = true;
    app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    async.elapse(AppNotifier.reachHold);
    parkedAt = async.elapsed;
    link.requests.clear();
  }

  Duration parkedAt = Duration.zero;

  void listOnline(bool online) => api.listed = [_machine(online: online)];

  void refresh() {
    unawaited(app.refreshMachines());
    async.flushMicrotasks();
  }

  void elapseTo(Duration at) => async.elapse(at + parkedAt - async.elapsed);

  int get warns => log.entries
      .where(
        (e) =>
            e.level == AppLogLevel.warn &&
            e.message.startsWith('transport lost'),
      )
      .length;

  void dispose() {
    app.dispose();
    async.flushMicrotasks();
  }
}

void main() {
  test(
    'a list that says online for a parked machine only wakes its socket',
    () {
      fakeAsync((async) {
        final rig = _Rig(async)..park();
        rig.listOnline(true);
        rig.refresh();
        expect(rig.machine.nodeOnline, isFalse);
        expect(rig.warns, 1);
        expect(rig.session.errorMessage, _offlineLine);
        expect(rig.link.wakes, ['listed online']);
        expect(rig.link.requests, isNot(contains('agents_list')));
        expect(rig.machine.pendingOfflineAgentId, 'a');

        // "Retry now" in the offline guide reads the list again: the socket is woken once more.
        unawaited(rig.app.retryOfflineMachine('m'));
        async.flushMicrotasks();
        expect(rig.link.wakes, hasLength(2));
        expect(rig.machine.nodeOnline, isFalse);
        expect(rig.warns, 1);
        rig.dispose();
      });
    },
  );

  test('the offline poll keeps its backoff while the list says online for a parked machine', () {
    fakeAsync((async) {
      final rig = _Rig(async)..park();
      // The hold's end read the list, the poll's first ask: from the drop, 5, 15, 35, 65, 95, 125.
      expect(rig.api.reads, 1);
      rig.listOnline(true);
      final seen = <int>[];
      for (var second = 1; second <= 120; second++) {
        final before = rig.api.reads;
        async.elapse(const Duration(seconds: 1));
        if (rig.api.reads > before) seen.add(second);
      }
      expect(seen, [10, 30, 60, 90, 120]);
      expect(rig.warns, 1);
      expect(rig.machine.nodeOnline, isFalse);
      rig.dispose();
    });
  });

  test('the safety net neither waits on nor redials a parked machine; a Reload still does', () {
    fakeAsync((async) {
      final rig = _Rig(async)..park();
      rig.machine.agentLoadStatus = AgentLoadStatus.error;
      rig.listOnline(false);
      rig.refresh();
      async.elapse(const Duration(seconds: 15));
      expect(rig.link.waits, 0);
      expect(rig.link.forced, 0);

      unawaited(rig.app.reloadMachineData('m'));
      async.elapse(const Duration(seconds: 15));
      expect(rig.link.waits, 1);
      expect(rig.link.forced, 1);
      rig.dispose();
    });
  });

  test('a parked machine whose socket connects goes online and its tile comes back', () {
    fakeAsync((async) {
      final rig = _Rig(async)..park();
      rig.listOnline(true);
      rig.refresh();
      // The list's wake is refused again before the machine is really back.
      async.elapse(const Duration(seconds: 1));
      rig.link.connectNow();
      async.elapse(const Duration(seconds: 2));
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.machine.pendingOfflineAgentId, isNull);
      // One line each way: offline, then the restore.
      expect(rig.warns, 2);
      rig.dispose();
    });
  });

  // A guard: node_status is the machine's own word, and stays believed.
  test('a parked machine that node_status says is online goes online and its tile comes back', () {
    fakeAsync((async) {
      final rig = _Rig(async)..park();
      rig.link.back = true;
      unawaited(
        rig.app.handleEventForTest('m', {
          'type': 'node_status',
          'payload': {'online': true},
        }),
      );
      async.elapse(const Duration(seconds: 2));
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.link.wakes, contains('online'));
      expect(rig.machine.pendingOfflineAgentId, isNull);
      rig.dispose();
    });
  });

  test(
    'numbers: one wake, the list online for 34 s before the socket connects',
    () {
      fakeAsync((async) {
        final rig = _Rig(async)..park();
        rig.listOnline(true);
        rig.elapseTo(const Duration(seconds: 1));
        // The backend's push.
        rig.refresh();
        rig.elapseTo(const Duration(seconds: 34));
        rig.link.connectNow();
        rig.elapseTo(const Duration(seconds: 60));
        final warns = rig.warns;
        final reads = rig.api.reads;
        // ignore: avoid_print
        print(
          'parked wake (1 tile): transport lost WARN=$warns, '
          '/api/machines reads=$reads, dials=${rig.link.dials}',
        );
        expect(warns, 2);
        // The hold's end, the push, then the offline poll at 10 and 30 s.
        expect(reads, 4);
        rig.dispose();
      });
    },
  );
}
