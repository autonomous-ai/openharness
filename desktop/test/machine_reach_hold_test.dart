// When another computer's tiles read offline, and how often it is asked about meanwhile (#6188).
//
// A socket that drops is held for the first retry (5 s) before its computer is called offline, and
// this computer's own link is read once from its daemon before a cause is named, so a drop here
// never reads as the other computer being off. One agent list that times out is asked again first.
// While this computer's own link is down nothing asks the backend about the others.
import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/machine_reach.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

Machine _machine({required bool online, String id = 'm'}) => Machine(
  machineId: id,
  authMode: MachineAuthMode.remote,
  name: id == 'm' ? 'MacBook Pro' : 'Mac $id',
  status: online ? 'online' : 'offline',
);

/// `/api/machines`, counted, answering after [latency].
class _Api extends ApiClient {
  _Api([this.clock]) : super(config: AppConfig.dev, session: AuthSession());
  final Duration Function()? clock;
  List<Machine> listed = [_machine(online: false)];
  Duration latency = Duration.zero;
  int reads = 0;
  final readAt = <Duration>[];

  @override
  Future<Map<String, dynamic>?> me() async => null;
  @override
  Future<Map<String, dynamic>?> desk() async => null;
  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;
  @override
  Future<List<Machine>> machines() async {
    reads++;
    if (clock case final clock?) readAt.add(clock());
    if (latency > Duration.zero) await Future<void>.delayed(latency);
    return listed;
  }
}

/// This computer's daemon: `/api/status` says whether its own link is up, counted.
class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  bool linkUp = true;
  int statusReads = 0;

  /// The next read answers once this completes.
  Completer<void>? gate;
  @override
  Future<String?> computerId() async => 'aabbccddeeff0011';
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async {
    statusReads++;
    final wait = gate;
    gate = null;
    if (wait != null) await wait.future;
    return LocalCliEndpoint(
      computerId: 'aabbccddeeff0011',
      wsUri: Uri.parse('ws://127.0.0.1/api/local-ws'),
      protocolVersion: localWsProtocolVersion,
      terminalProtocolVersion: localTerminalProtocolVersion,
      backendOnline: linkUp,
    );
  }
}

/// The other computer's socket.
class _Link extends WsConn {
  _Link(String machineId)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  bool ready = true;

  /// Agent lists still to time out.
  int timeouts = 0;
  int lists = 0;

  @override
  bool get isReady => ready;

  @override
  void wake(String reason) {}

  @override
  Future<void> forceReconnect() async {}

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') {
      lists++;
      if (timeouts > 0) {
        timeouts--;
        throw const WsRequestTimeout('agents_list');
      }
      return {
        'agents': [
          {
            'id': 'a',
            'name': 'a',
            'engine': 'codex',
            'terminal': {'available': true},
          },
        ],
      };
    }
    if (type == 'terminal_capabilities') {
      return {
        'protocolVersion': TerminalSession.protocolVersion,
        'backend': 'tmux',
        'available': true,
      };
    }
    return <String, dynamic>{};
  }

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async => true;
}

class _App extends AppNotifier {
  _App(_Api api, _Discovery discovery, WsConn Function(String) connection)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        localCliDiscovery: discovery,
        connectionForTest: connection,
      ) {
    this.api = api;
  }
  @override
  Future<void> ensureCliDaemonReady() async {}
}

class _Rig {
  /// Signed in, with the other computers [ids] connected; `m` has a tile.
  _Rig(this.async, {List<String> ids = const ['m']}) {
    app =
        _App(
            api,
            discovery,
            (id) => id == 'm' ? link : links.putIfAbsent(id, () => _Link(id)),
          )
          ..status = AppStatus.authenticated
          ..redialClock = (() => async.elapsed);
    app.machines = [for (final id in ids) _machine(online: true, id: id)];
    for (final id in ids) {
      app.machineStates[id] = MachineState(_machine(online: true, id: id))
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected;
    }
    machine = app.machineStates['m']!;
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'codex',
      send: (_, _) async => true,
      sendBinary: (_) async => true,
      resyncTimeout: const Duration(hours: 1),
    )..status = TerminalSessionStatus.controlling;
    app.adoptSessionForTest(session);
    // This computer's daemon has answered, its link up.
    app.noteBackendOnlineForTest(true);
  }

  final FakeAsync async;
  final api = _Api();
  final discovery = _Discovery();
  final link = _Link('m');
  final links = <String, _Link>{};
  late final _App app;
  late final MachineState machine;
  late final TerminalSession session;

  void status(ConnectionStatus status, {String id = 'm'}) {
    app.connectionStatusForTest(id, status);
    async.flushMicrotasks();
  }

  MachineReach? get reach => machineReach(app, app.machineStates['m']!);

  void at(Duration time) => async.elapse(time - async.elapsed);

  /// The seconds, from now, at which the backend was asked for the machine list.
  List<int> readsOver(int seconds) {
    final start = async.elapsed.inSeconds;
    final seen = <int>[];
    for (var second = 1; second <= seconds; second++) {
      final before = api.reads;
      async.elapse(const Duration(seconds: 1));
      if (api.reads > before) seen.add(async.elapsed.inSeconds - start);
    }
    return seen;
  }

  void dispose() {
    app.dispose();
    async.flushMicrotasks();
  }
}

const _hold = Duration(seconds: 5);

void main() {
  test('the hold is the first retry of the offline poll', () {
    expect(AppNotifier.remoteOfflineRetryDelays.first, _hold);
  });

  test('a drop shorter than the hold changes nothing', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      rig.at(const Duration(seconds: 4));
      expect(rig.machine.nodeOnline, isTrue);
      rig.status(ConnectionStatus.connected);
      rig.at(const Duration(seconds: 30));
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.session.errorMessage, isNot(contains('offline')));
      expect(rig.api.reads, 0);
      rig.dispose();
    });
  });

  test('a drop that outlasts the hold is offline once it ends, after one read of this computer\'s status', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      rig.at(const Duration(milliseconds: 4900));
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.discovery.statusReads, 0);
      rig.at(const Duration(milliseconds: 5100));
      expect(rig.machine.nodeOnline, isFalse);
      expect(rig.discovery.statusReads, 1);
      expect(rig.app.backendOnline, isTrue);
      rig.dispose();
    });
  });

  test('a drop here: the other computer is not called offline before this one has been offline the hold', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.discovery.linkUp = false;
      rig.status(ConnectionStatus.reconnecting);
      // The hold ends; this computer's own status says its link is down.
      rig.at(const Duration(milliseconds: 5100));
      expect(rig.app.backendOnline, isFalse);
      expect(rig.machine.nodeOnline, isTrue);
      rig.at(const Duration(milliseconds: 9900));
      expect(rig.machine.nodeOnline, isTrue);
      rig.at(const Duration(milliseconds: 10100));
      expect(rig.machine.nodeOnline, isFalse);
      rig.dispose();
    });
  });

  test('this computer offline: no machine-list read for the others; they resume once it is back', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.discovery.linkUp = false;
      rig.status(ConnectionStatus.reconnecting);
      expect(rig.readsOver(125), isEmpty);
      expect(rig.machine.nodeOnline, isFalse);

      rig.discovery.linkUp = true;
      rig.app.noteBackendOnlineForTest(true);
      async.flushMicrotasks();
      // Coming back reads the list once by itself ([AppNotifier] `_noteBackendOnline`); the
      // offline poll starts over from its first wait.
      final back = rig.api.reads;
      expect(back, 1);
      expect(rig.readsOver(15), [5, 15]);
      rig.dispose();
    });
  });

  test('requests: the other computer away for 125 s', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      final seen = rig.readsOver(125);
      // ignore: avoid_print
      print(
        'other computer away 125 s: /api/machines reads=${seen.length} at $seen',
      );
      // Before the hold: offline at the drop, then 5, 15, 35, 65, 95, 125 — 6 reads. Now the
      // hold's end reads the list first, and that read is the poll's first ask.
      expect(seen, [5, 15, 35, 65, 95, 125]);
      rig.dispose();
    });
  });

  test('one agent list that times out is asked again after the hold, and is not offline', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.link.timeouts = 1;
      unawaited(rig.app.reloadMachineData('m'));
      async.flushMicrotasks();
      expect(rig.link.lists, 1);
      expect(rig.machine.nodeOnline, isTrue);
      rig.at(const Duration(milliseconds: 4900));
      expect(rig.link.lists, 1);
      rig.at(const Duration(milliseconds: 5100));
      expect(rig.link.lists, 2);
      expect(rig.machine.nodeOnline, isTrue);
      expect(rig.machine.agentLoadStatus, AgentLoadStatus.loaded);
      rig.dispose();
    });
  });

  test('two agent lists that time out in a row: offline', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.link.timeouts = 2;
      unawaited(rig.app.reloadMachineData('m'));
      async.flushMicrotasks();
      expect(rig.machine.nodeOnline, isTrue);
      rig.at(const Duration(milliseconds: 5100));
      expect(rig.link.lists, 2);
      expect(rig.machine.nodeOnline, isFalse);
      // Its words are the tile's (machine_reach.dart), not a cause it can't know.
      expect(rig.machine.agentsLoadError, 'MacBook Pro is offline.');
      rig.dispose();
    });
  });

  test(
    'Retry now during the 30 s wait asks once, and the waits go on from it',
    () {
      fakeAsync((async) {
        final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
        // Asked at 5 s, the hold's end, and offline; then at 15, 35 and 65; the 30 s wait to 95 runs.
        expect(rig.readsOver(80), [5, 15, 35, 65]);
        final before = rig.api.reads;
        // Pressed twice while the first ask is still out.
        unawaited(rig.app.retryOfflineMachine('m'));
        unawaited(rig.app.retryOfflineMachine('m'));
        async.flushMicrotasks();
        expect(rig.api.reads, before + 1);
        // The 30 s wait that ran is gone; the next is 30 s from the press.
        expect(rig.readsOver(35), [30]);
        rig.dispose();
      });
    },
  );

  test('the hold\'s end reads the list once for every computer whose hold ends with it', () {
    fakeAsync((async) {
      final rig = _Rig(async, ids: const ['m', 'm2', 'm3']);
      rig.api
        ..listed = [
          for (final id in const ['m', 'm2', 'm3'])
            _machine(online: false, id: id),
        ]
        ..latency = const Duration(milliseconds: 100);
      for (final id in const ['m', 'm2', 'm3']) {
        rig.status(ConnectionStatus.reconnecting, id: id);
      }
      rig.at(const Duration(seconds: 6));
      expect(rig.api.reads, 1);
      for (final id in const ['m', 'm2', 'm3']) {
        expect(rig.app.machineStates[id]!.nodeOnline, isFalse, reason: id);
      }
      rig.dispose();
    });
  });

  test('a drop while this computer\'s link is down, the link back within its hold: the hold starts over from the return', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.discovery.linkUp = false;
      rig.app.noteBackendOnlineForTest(false);
      rig.status(ConnectionStatus.reconnecting);
      rig.at(const Duration(milliseconds: 4500));
      rig.discovery.linkUp = true;
      rig.api.listed = [_machine(online: true)];
      rig.app.noteBackendOnlineForTest(true);
      async.flushMicrotasks();
      // Its socket is back 5.5 s after the link.
      for (var ms = 4600; ms <= 10000; ms += 100) {
        rig.at(Duration(milliseconds: ms));
        expect(rig.machine.nodeOnline, isTrue, reason: 'at $ms ms');
      }
      rig.status(ConnectionStatus.connected);
      rig.at(const Duration(seconds: 30));
      expect(rig.machine.nodeOnline, isTrue);
      rig.dispose();
    });
  });

  test('this computer\'s link back 2 s, then down again: the tiles it left read this computer offline throughout', () {
    fakeAsync((async) {
      final rig = _Rig(async);
      rig.discovery.linkUp = false;
      rig.app.noteBackendOnlineForTest(false);
      rig.at(const Duration(seconds: 1));
      rig.status(ConnectionStatus.reconnecting);
      rig.at(const Duration(seconds: 7));
      expect(rig.machine.nodeOnline, isFalse);
      expect(rig.reach, MachineReach.thisComputerOffline);
      void link(bool up) {
        rig.discovery.linkUp = up;
        rig.app.noteBackendOnlineForTest(up);
        async.flushMicrotasks();
      }

      // Back at 20 s, down at 22, back at 24, down at 26 till 33: back for good at 33 s.
      const flips = {20: true, 22: false, 24: true, 26: false, 33: true};
      for (var ms = 7000; ms < 38000; ms += 250) {
        rig.at(Duration(milliseconds: ms));
        if (ms % 1000 == 0) {
          if (flips[ms ~/ 1000] case final up?) link(up);
        }
        expect(
          rig.reach,
          MachineReach.thisComputerOffline,
          reason: 'at $ms ms',
        );
      }
      rig.at(const Duration(milliseconds: 38100));
      expect(rig.reach, MachineReach.computerOffline);
      rig.dispose();
    });
  });

  test('a row gone from the list and listed again is held on its own next drop', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      rig.api.listed = [];
      unawaited(rig.app.retryMachines());
      async.flushMicrotasks();
      expect(rig.app.machineStates['m'], isNull);
      rig.at(const Duration(seconds: 1));
      rig.api.listed = [_machine(online: true)];
      unawaited(rig.app.retryMachines());
      async.flushMicrotasks();
      final row = rig.app.machineStates['m']!;
      expect(identical(row, rig.machine), isFalse);
      // Its new socket fails its first dial, the old row's hold still running.
      rig.at(const Duration(seconds: 2));
      expect(row.nodeOnline, isTrue);
      rig.status(ConnectionStatus.reconnecting);
      rig.api.listed = [_machine(online: false)];
      rig.at(const Duration(milliseconds: 6900));
      expect(row.nodeOnline, isTrue);
      rig.at(const Duration(milliseconds: 7100));
      expect(row.nodeOnline, isFalse);
      rig.dispose();
    });
  });

  test('signed out while the hold\'s end reads this computer\'s link: its answer changes nothing', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      final gate = rig.discovery.gate = Completer<void>();
      rig.at(const Duration(milliseconds: 5100));
      expect(rig.discovery.statusReads, 1);
      rig.app.expireSessionForTest('Signed out.');
      async.flushMicrotasks();
      rig.discovery.linkUp = false;
      gate.complete();
      async.flushMicrotasks();
      expect(rig.app.backendOnline, isNot(isFalse));
      rig.at(const Duration(seconds: 12));
      expect(rig.app.ownLinkDown, isFalse);
      rig.dispose();
    });
  });

  // The app's half alone: the relay here lets the woken socket in as soon as the daemon is back. This computer's own
  // daemon also waits 30 s after one MACHINE_OFFLINE before it dials again; that half is the daemon's (#6196), and
  // until it is in, a real 3 s blink may still leave a dark tile.
  group('a real socket, its computer\'s daemon restarting (the app\'s half; the daemon lets the dial through)', () {
    for (var i = 0; i < 10; i++) {
      final offset = Duration(milliseconds: 600 * i);
      test(
        'back in 3 s, ${offset.inMilliseconds} ms into the second: its tile never says it was away',
        () {
          fakeAsync((async) {
            final run = _Blink(async, offset);
            run.drop(back: const Duration(seconds: 3));
            for (var t = 0; t < 120; t++) {
              async.elapse(const Duration(milliseconds: 250));
              expect(run.away, isNull, reason: 'at ${run.since}');
            }
            expect(run.connected, isTrue);
            run.dispose();
          });
        },
      );
    }

    // #6196: the daemon holds the select a moment instead of refusing it. The tile goes by the
    // hold above while it waits, and is back at the ask that finds the computer back, not after
    // the 30 s park a refusal brings.
    for (final back in [2, 4, 8, 10]) {
      test(
        'held: back in $back s, its tile says what the hold above says and is back by the next ask',
        () {
          fakeAsync((async) {
            final run = _Blink(async, Duration.zero, holds: true);
            run.drop(back: Duration(seconds: back));
            Duration? awayFrom, backAt;
            var changes = 0;
            MachineReach? said;
            for (var t = 0; t < 240 && backAt == null; t++) {
              async.elapse(const Duration(milliseconds: 50));
              final now = run.away;
              if (now != said) changes++;
              said = now;
              if (now != null) awayFrom ??= run.since;
              if (run.connected && run.since > Duration(seconds: back)) {
                backAt = run.since;
              }
            }
            expect(backAt, isNotNull);
            // The select is asked again 1 s after it reaches the daemon, then every 2 s.
            expect(backAt!, lessThan(Duration(seconds: back + 3)));
            if (back < 5) {
              expect(awayFrom, isNull);
            } else {
              expect(awayFrom, isNotNull);
              expect(
                awayFrom!,
                greaterThanOrEqualTo(const Duration(seconds: 5)),
              );
              expect(awayFrom, lessThanOrEqualTo(const Duration(seconds: 6)));
              // Said once, gone once: no flip while the select is held.
              async.elapse(const Duration(seconds: 1));
              expect(run.away, isNull);
              expect(changes, 2);
            }
            run.dispose();
          });
        },
      );
    }

    test('held and not back in 13 s: refused, and parked as before', () {
      fakeAsync((async) {
        final run = _Blink(async, Duration.zero, holds: true);
        run.drop(back: const Duration(seconds: 20));
        async.elapse(const Duration(seconds: 6));
        // From the hold's end on it reads offline, and goes back to no wrong word while the select
        // is held or after it is refused.
        for (var t = 0; t < 52; t++) {
          expect(
            run.away,
            MachineReach.computerOffline,
            reason: 'at ${run.since}',
          );
          async.elapse(const Duration(milliseconds: 250));
        }
        expect(run.connected, isFalse);
        run.dispose();
      });
    });

    test('gone: its tile names it 5 to 6 s after the drop', () {
      fakeAsync((async) {
        final run = _Blink(async, Duration.zero);
        run.drop(back: null);
        Duration? named;
        for (var t = 0; t < 120 && named == null; t++) {
          async.elapse(const Duration(milliseconds: 50));
          if (run.away != null) named = run.since;
        }
        expect(named, isNotNull);
        expect(named!, greaterThanOrEqualTo(const Duration(seconds: 5)));
        expect(named, lessThanOrEqualTo(const Duration(seconds: 6)));
        expect(run.away, MachineReach.computerOffline);
        run.dispose();
      });
    });

    // A slow backend: the list is waited on for the hold's length at most, then the tile names the
    // computer as when the list fails. The late list still wakes the socket, and the tile is back.
    for (final (answer, back) in const [(20, 3), (40, 35)]) {
      test(
        'the list answering after $answer s: named by 10 s, back once the late list wakes the socket',
        () {
          fakeAsync((async) {
            final run = _Blink(async, Duration.zero);
            run.api.latency = Duration(seconds: answer);
            run.drop(back: Duration(seconds: back));
            Duration? named, cameBack;
            for (var t = 0; t < 60 * 20 && cameBack == null; t++) {
              async.elapse(const Duration(milliseconds: 50));
              if (named == null && run.away != null) named = run.since;
              if (named != null && run.away == null) cameBack = run.since;
            }
            expect(named, isNotNull);
            expect(named!, lessThanOrEqualTo(const Duration(seconds: 10)));
            expect(cameBack, isNotNull);
            expect(
              cameBack!,
              greaterThanOrEqualTo(Duration(seconds: 5 + answer)),
            );
            expect(cameBack, lessThan(Duration(seconds: 6 + answer)));
            expect(run.connected, isTrue);
            expect(run.api.reads, 1, reason: 'one list read, shared');
            run.dispose();
          });
        },
      );
    }
  });

  test('this computer\'s link down while the hold\'s list read is out: the tile says so once it has been down the hold', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      rig.api.latency = const Duration(seconds: 60);
      rig.at(const Duration(seconds: 6));
      expect(rig.api.reads, 1);
      rig.discovery.linkUp = false;
      rig.app.noteBackendOnlineForTest(false);
      rig.at(const Duration(milliseconds: 10900));
      expect(rig.reach, isNull);
      rig.at(const Duration(milliseconds: 11100));
      expect(rig.app.ownLinkDown, isTrue);
      expect(rig.reach, MachineReach.thisComputerOffline);
      rig.dispose();
    });
  });
}

/// How long the fake daemon takes to answer a frame or open a socket.
const _latency = Duration(milliseconds: 50);

/// Signed in, `m` connected through the real [WsConn] over sockets the test opens: its daemon
/// refuses the select as `MACHINE_OFFLINE` while it is down, and the list says so.
class _Blink {
  _Blink(this.async, Duration offset, {this.holds = false}) {
    api.listed = [_machine(online: true)];
    app = _App(api, _Discovery(), (_) => conn)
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
      openSocket: (uri, protocols) => _socket = _Socket(
        accepted: _up,
        holdsUntil: holds ? () => _up : null,
      ),
    );
    app.machines = [_machine(online: true)];
    machine = app.machineStates['m'] = MachineState(_machine(online: true))
      ..nodeOnline = true;
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'codex',
      send: (_, _) async => true,
      sendBinary: (_) async => true,
      resyncTimeout: const Duration(hours: 1),
    )..status = TerminalSessionStatus.controlling;
    app.adoptSessionForTest(session);
    unawaited(conn.connect());
    async.elapse(const Duration(seconds: 2) + offset);
  }

  final FakeAsync async;

  /// Its daemon holds a select of a computer it had a session with a moment ago, as #6196 has it.
  final bool holds;
  late final _Api api = _Api(() => async.elapsed);
  late final _App app;
  late final WsConn conn;
  late final MachineState machine;
  late final TerminalSession session;
  late _Socket _socket;
  bool _up = true;
  Duration _droppedAt = Duration.zero;

  /// Time since [drop].
  Duration get since => async.elapsed - _droppedAt;

  bool get connected => machine.connectionStatus == ConnectionStatus.connected;

  /// What its tile says of it, if it says it is away.
  MachineReach? get away {
    final reach = machineReach(app, machine);
    if (reach != null) return reach;
    if (session.errorMessage?.contains('offline') ?? false) {
      return MachineReach.computerOffline;
    }
    return null;
  }

  /// The daemon goes down, and is back after [back] (never, if null).
  void drop({required Duration? back}) {
    _droppedAt = async.elapsed;
    _up = false;
    api.listed = [_machine(online: false)];
    _socket._drop(1006);
    if (back != null) {
      Timer(back, () {
        _up = true;
        api.listed = [_machine(online: true)];
      });
    }
  }

  void dispose() {
    unawaited(conn.close());
    async.elapse(const Duration(seconds: 1));
    app.dispose();
    async.flushMicrotasks();
  }
}

/// A socket to this computer's daemon. Its relay refuses the select as `MACHINE_OFFLINE`, or, when
/// [accepted], selects the machine, stays up and answers every request.
class _Socket implements WebSocketChannel {
  _Socket({required this.accepted, this.holdsUntil});

  final bool accepted;

  /// Set where the daemon holds a select its relay refused (#6196): it asks the relay again 1 s
  /// after the select, then every 2 s, and answers at the first ask that finds the computer back
  /// (`true`); none past 13 s, and the last refusal is told as before.
  final bool Function()? holdsUntil;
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
        if (!accepted && holdsUntil != null) return _hold(payload, 0);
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

  static const _asksMs = [1000, 3000, 5000, 7000, 9000, 11000];

  void _hold(Map<String, dynamic> payload, int ask) {
    if (ask == _asksMs.length) return _drop(1011, 'MACHINE_OFFLINE');
    final wait = _asksMs[ask] - (ask == 0 ? 0 : _asksMs[ask - 1]);
    Timer(Duration(milliseconds: wait), () {
      if (_down.isClosed) return;
      if (!holdsUntil!()) return _hold(payload, ask + 1);
      _send({
        'type': 'connected',
        'payload': {'machineId': payload['machineId']},
      });
    });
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
