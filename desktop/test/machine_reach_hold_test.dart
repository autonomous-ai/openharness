// When another computer's tiles read offline, and how often it is asked about meanwhile (#6188).
//
// A socket that drops is held for the first retry (5 s) before its computer is called offline, and
// this computer's own link is read once from its daemon before a cause is named, so a drop here
// never reads as the other computer being off. One agent list that times out is asked again first.
// While this computer's own link is down nothing asks the backend about the others.
import 'dart:async';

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

Machine _machine({required bool online}) => Machine(
  machineId: 'm',
  authMode: MachineAuthMode.remote,
  name: 'MacBook Pro',
  status: online ? 'online' : 'offline',
);

/// `/api/machines`, counted.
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

/// This computer's daemon: `/api/status` says whether its own link is up, counted.
class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  bool linkUp = true;
  int statusReads = 0;
  @override
  Future<String?> computerId() async => 'aabbccddeeff0011';
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async {
    statusReads++;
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
  _App(_Api api, _Discovery discovery, _Link link)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        localCliDiscovery: discovery,
        connectionForTest: (_) => link,
      ) {
    this.api = api;
  }
  @override
  Future<void> ensureCliDaemonReady() async {}
}

class _Rig {
  _Rig(this.async) {
    app = _App(api, discovery, link)
      ..status = AppStatus.authenticated
      ..redialClock = (() => async.elapsed);
    app.machines = [_machine(online: true)];
    machine = app.machineStates['m'] = MachineState(_machine(online: true))
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected;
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
  late final _App app;
  late final MachineState machine;
  late final TerminalSession session;

  void status(ConnectionStatus status) {
    app.connectionStatusForTest('m', status);
    async.flushMicrotasks();
  }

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
      // Before: offline at the drop, then 5, 15, 35, 65, 95, 125 — 6 reads. Now offline at the
      // hold's end, the same 5/10/20/30 s waits from there.
      expect(seen, [10, 20, 40, 70, 100]);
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

  test('Retry now during the 30 s wait asks once, and the waits go on from it', () {
    fakeAsync((async) {
      final rig = _Rig(async)..status(ConnectionStatus.reconnecting);
      // Offline at 5 s; asked at 10, 20, 40 and 70; the 30 s wait to 100 runs.
      expect(rig.readsOver(80), [10, 20, 40, 70]);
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
  });
}
