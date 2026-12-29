/// What makes the app read a machine's subscription usage (#5298, row 5).
///
/// A machine's figure moves when a turn ends on it, and may have moved while it
/// was away, so its `turn_ended` and its connect read that machine alone. A
/// machine that is only reconnecting keeps its row; one that goes offline (its
/// socket closed, parked by the relay, or `node_status` offline), leaves the
/// list or is removed loses it at once.
library;

import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart' show AppLifecycleState;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/auth/sign_in_provider.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

/// Lists what the test says, and deletes without a backend.
class _Api extends ApiClient {
  _Api() : super(config: AppConfig.dev, session: AuthSession());

  List<Machine> listed = const [];

  @override
  Future<Map<String, dynamic>?> me() async => null;

  @override
  Future<Map<String, dynamic>?> desk() async => null;

  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;

  @override
  Future<List<Machine>> machines() async => listed;

  @override
  Future<void> deleteMachine({required String machineId}) async {}
}

class _Cli extends CliLogin {
  @override
  Future<CliAuthStatus> checkStatus() async =>
      const CliAuthStatus(loggedIn: true);
  @override
  Future<void> login({
    void Function(String url)? onAuthorizeUrl,
    SignInProvider? provider,
  }) async {}
  @override
  Future<void> logout() async {}
}

/// No daemon on this computer: every machine here is another one.
class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  @override
  Future<String?> computerId() async => null;
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      null;
}

/// [id]'s daemon: counts its `usage_read`s and answers each with a Claude figure
/// of its own account. Parked while [parked] names it (the relay said `MACHINE_OFFLINE`).
class _Daemon extends WsConn {
  _Daemon(this.id, this.asked, this.parked)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final String id;
  final Map<String, int> asked;
  final Set<String> parked;

  @override
  bool get isParked => parked.contains(id);

  /// This computer's daemon holds its socket open.
  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'usage_read') return const {'agents': []};
    asked[id] = (asked[id] ?? 0) + 1;
    return {
      'providers': [
        {
          'provider': 'claude',
          'outcome': 'answered',
          'httpStatus': 200,
          'account': '$id-claude',
          'email': '$id@example.com',
          'body': {
            'five_hour': {
              'utilization': 20,
              'resets_at': '2099-01-01T00:00:00Z',
            },
          },
        },
      ],
    };
  }
}

Machine _machine(String id, {String? sessionKind}) => Machine(
  machineId: id,
  name: 'Box $id',
  authMode: MachineAuthMode.remote,
  status: 'online',
  sessionKind: sessionKind,
);

const _turnEnded = {
  'type': 'turn_ended',
  'payload': {'agentId': 'a1'},
};

class _Fixture {
  _Fixture(this.async, {bool start = true}) {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      cliLogin: _Cli(),
      localCliDiscovery: _Discovery(),
      connectionForTest: (id) => _Daemon(id, asked, parked),
    )..api = api;
    app
      ..status = AppStatus.authenticated
      ..currentUser = const CurrentUserProfile(
        id: 'u1',
        email: 'u1@example.test',
      );
    for (final id in ['m1', 'm2']) {
      add(_machine(id));
    }
    async.flushMicrotasks();
    if (start) app.modelsMenu.start();
    async.flushMicrotasks();
  }

  final FakeAsync async;
  final api = _Api();
  final asked = <String, int>{};
  final parked = <String>{};
  late final AppNotifier app;

  /// [machine] on the list, connected.
  void add(Machine machine) {
    app.machines.add(machine);
    api.listed = [...app.machines];
    app.machineStates[machine.machineId] = MachineState(machine)
      ..nodeOnline = true;
    app.connectionStatusForTest(machine.machineId, ConnectionStatus.connected);
  }

  int reads(String id) => asked[id] ?? 0;

  bool hasRow(String id) =>
      app.modelsMenu.rows.any((row) => row['account'] == '$id@example.com');

  void status(String id, ConnectionStatus status) {
    app.connectionStatusForTest(id, status);
    async.flushMicrotasks();
  }

  void nodeStatus(String id, {required bool online}) {
    app.handleEventForTest(id, {
      'type': 'node_status',
      'payload': {'online': online},
    });
    async.flushMicrotasks();
  }

  void turnEnded(String id) {
    app.handleEventForTest(id, _turnEnded);
    async.flushMicrotasks();
  }

  void dispose() {
    app.dispose();
    async.flushMicrotasks();
  }
}

void main() {
  test("a turn_ended reads that machine's usage and no other's", () {
    fakeAsync((async) {
      final f = _Fixture(async);
      expect([f.reads('m1'), f.reads('m2')], [1, 1]);

      async.elapse(const Duration(minutes: 2));
      f.turnEnded('m1');

      expect([f.reads('m1'), f.reads('m2')], [2, 1]);
      f.dispose();
    });
  });

  test('a turn that ends while the window is hidden is read on its return', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.app.appLifecycleChanged(AppLifecycleState.hidden);
      f.turnEnded('m1');
      async.elapse(const Duration(minutes: 3));
      expect([f.reads('m1'), f.reads('m2')], [1, 1]);

      f.app.appLifecycleChanged(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect([f.reads('m1'), f.reads('m2')], [2, 1]);
      f.dispose();
    });
  });

  test('a machine that is only reconnecting keeps its row, and is read at once when it is back', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      expect(f.hasRow('m2'), isTrue);

      async.elapse(const Duration(minutes: 2));
      f.status('m2', ConnectionStatus.reconnecting);
      expect(f.hasRow('m2'), isTrue);
      f.turnEnded('m2');
      async.elapse(const Duration(minutes: 1));
      expect(f.reads('m2'), 1, reason: 'nothing is asked while it reconnects');

      f.status('m2', ConnectionStatus.connected);
      expect(f.reads('m2'), 2);
      f.dispose();
    });
  });

  test('a machine that goes offline loses its row', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.status('m2', ConnectionStatus.disconnected);
      expect(f.hasRow('m2'), isFalse);
      expect(f.hasRow('m1'), isTrue);

      f.status('m2', ConnectionStatus.connected);
      expect(f.reads('m2'), 2);
      expect(f.hasRow('m2'), isTrue);
      f.dispose();
    });
  });

  test('a machine the relay parks loses its row, and is read again when it connects', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.parked.add('m2');
      f.status('m2', ConnectionStatus.reconnecting);
      expect(f.hasRow('m2'), isFalse);
      expect(f.hasRow('m1'), isTrue);

      f.parked.remove('m2');
      f.status('m2', ConnectionStatus.connected);
      expect(f.reads('m2'), 2);
      expect(f.hasRow('m2'), isTrue);
      f.dispose();
    });
  });

  test('a machine node_status says is offline loses its row, unasked', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.nodeStatus('m2', online: false);
      expect(f.hasRow('m2'), isFalse);
      expect(f.hasRow('m1'), isTrue);

      f.turnEnded('m2');
      async.elapse(const Duration(minutes: 2));
      expect(f.reads('m2'), 1, reason: 'an offline machine is not asked');
      f.dispose();
    });
  });

  test('a machine node_status says is back online is read at once, its socket never closed', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.nodeStatus('m2', online: false);
      expect(f.hasRow('m2'), isFalse);
      f.nodeStatus('m2', online: true);

      expect(f.reads('m2'), 2);
      expect(f.hasRow('m2'), isTrue);
      async.elapse(const Duration(minutes: 2));
      expect(f.reads('m2'), 2, reason: 'one read, not a second queued one');
      f.dispose();
    });
  });

  test('a machine the list says is back online is read at once', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.nodeStatus('m2', online: false);
      expect(f.hasRow('m2'), isFalse);
      f.app.refreshMachines();
      async.flushMicrotasks();

      expect(f.app.machineStates['m2']!.nodeOnline, isTrue);
      expect(f.reads('m2'), 2);
      expect(f.hasRow('m2'), isTrue);
      f.dispose();
    });
  });

  test("this computer's machine is read when a frame from its daemon brings it back online", () {
    fakeAsync((async) {
      final f = _Fixture(async);
      f.app.machineStates['m1']!
        ..localOnly = true
        ..localEndpoint = LocalCliEndpoint(
          computerId: 'fixture',
          wsUri: Uri.parse('ws://fixture.invalid'),
          protocolVersion: 1,
          terminalProtocolVersion: 3,
        );
      async.elapse(const Duration(minutes: 2));

      f.nodeStatus('m1', online: false);
      expect(f.hasRow('m1'), isFalse);
      f.app.handleEventForTest('m1', const {
        'type': 'agent_activity',
        'payload': <String, dynamic>{},
      });
      async.flushMicrotasks();

      expect(f.app.machineStates['m1']!.nodeOnline, isTrue);
      expect(f.reads('m1'), 2);
      expect(f.hasRow('m1'), isTrue);
      f.dispose();
    });
  });

  test('a machine that connects is read once', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      async.elapse(const Duration(minutes: 2));

      f.status('m2', ConnectionStatus.disconnected);
      f.status('m2', ConnectionStatus.connected);
      async.elapse(const Duration(minutes: 2));

      expect(f.reads('m2'), 2);
      f.dispose();
    });
  });

  test('a machine that leaves the list loses its row', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      expect(f.hasRow('m2'), isTrue);

      f.api.listed = [_machine('m1')];
      f.app.refreshMachines();
      async.flushMicrotasks();

      expect(f.app.machineStates.containsKey('m2'), isFalse);
      expect(f.hasRow('m2'), isFalse);
      expect(f.hasRow('m1'), isTrue);
      f.dispose();
    });
  });

  test('a machine that is removed loses its row', () {
    fakeAsync((async) {
      final f = _Fixture(async);
      expect(f.hasRow('m2'), isTrue);

      f.app.deleteMachine('m2');
      async.flushMicrotasks();

      expect(f.app.machineStates.containsKey('m2'), isFalse);
      expect(f.hasRow('m2'), isFalse);
      expect(f.hasRow('m1'), isTrue);
      f.dispose();
    });
  });

  test('nothing is read on a turn or a connect before the menu starts', () {
    fakeAsync((async) {
      final f = _Fixture(async, start: false);
      async.elapse(const Duration(minutes: 2));

      f.turnEnded('m1');
      f.status('m2', ConnectionStatus.reconnecting);
      f.status('m2', ConnectionStatus.connected);

      expect(f.asked, isEmpty);
      f.dispose();
    });
  });

  test("a team's machine is not asked", () {
    fakeAsync((async) {
      final f = _Fixture(async);
      f.add(_machine('m3', sessionKind: 'team'));
      async.flushMicrotasks();
      async.elapse(const Duration(minutes: 2));

      f.turnEnded('m3');

      expect(f.reads('m3'), 0);
      f.dispose();
    });
  });
}
