import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/bootstrap/environment_provisioner.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/state/profile_cache.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

/// A daemon that answers whatever the test says, with the supervisor's callbacks captured so the
/// test can fire "it became ready" itself.
class _ScriptedDiscovery extends LocalCliDiscovery {
  _ScriptedDiscovery(this.answers, {super.uninstalling, super.flashing})
    : super(config: AppConfig.dev);

  final List<LocalCliProbe> answers;
  int ensureCalls = 0;
  int superviseCalls = 0;
  void Function(LocalCliEndpoint endpoint)? onSnapshot;
  void Function(bool online)? onBackendOnline;

  @override
  Future<LocalCliProbe> ensureRunning({
    Duration timeout = const Duration(seconds: 15),
    Duration readyTimeout = LocalCliDiscovery.defaultReadyTimeout,
  }) async {
    ensureCalls++;
    return answers.length > 1 ? answers.removeAt(0) : answers.single;
  }

  @override
  Timer startSupervising({
    Duration checkInterval = const Duration(seconds: 5),
    Duration graceStep = const Duration(milliseconds: 500),
    Duration graceWindow = const Duration(seconds: 5),
    Duration initialBackoff = const Duration(seconds: 2),
    Duration maxBackoff = const Duration(seconds: 30),
    int spawnAfter = 2,
    bool Function(DateTime now)? spawnAllowedAt,
    Future<bool> Function()? stillSignedIn,
    void Function()? onSignedOut,
    void Function(LocalCliEndpoint endpoint)? onSnapshot,
    void Function(bool online)? onBackendOnline,
    Future<void> Function(int pid)? checkOwner,
  }) {
    superviseCalls++;
    this.onSnapshot = onSnapshot;
    this.onBackendOnline = onBackendOnline;
    return Timer(const Duration(days: 1), () {});
  }
}

class _SignedInCli extends CliLogin {
  /// How many times `harness auth status` ran.
  int checks = 0;

  @override
  Future<CliAuthStatus> checkStatus() async {
    checks++;
    return CliAuthStatus(loggedIn: true);
  }
}

/// Stops at the machine list: this test is about the daemon gate, not what comes after it.
/// A socket that answers nothing: the load a connect triggers must not reach for a real pool.
class _QuietConnection extends WsConn {
  _QuietConnection()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm-local',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => const {'agents': []};
}

class _Notifier extends AppNotifier {
  int refreshes = 0;
  _Notifier(LocalCliDiscovery discovery, {_SignedInCli? cli})
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        localCliDiscovery: discovery,
        cliLogin: cli ?? _SignedInCli(),
        connectionForTest: (_) => _QuietConnection(),
      ) {
    // Already known, so the retry path does not go looking for it over the
    // network — this test is about the daemon gate, not the profile.
    currentUser = const CurrentUserProfile(
      id: 'user-1',
      name: 'Tester',
      email: 'tester@example.com',
    );
  }

  @override
  Future<bool> refreshMachines() async {
    refreshes++;
    return true;
  }
}

/// A daemon whose copy of the device log still has one device nobody looked at.
class _PendingDevicesApi extends ApiClient {
  _PendingDevicesApi() : super(config: AppConfig.dev, session: AuthSession());

  int reads = 0;

  /// Whether the daemon has its listing ready (null otherwise: still connecting).
  bool ready = true;

  /// A daemon that predates the persisted marks: it answers, with no `pending`.
  bool legacy = false;

  @override
  Future<Map<String, dynamic>?> daemonDevices() async {
    reads++;
    if (!ready) return null;
    if (legacy) return {'members': <Object?>[]};
    return {
      'members': [
        {
          'pub': 'a',
          'label': 'Phone',
          'kind': 'viewer',
          'machineId': '',
          'addedAt': 1000,
          'fingerprint': 'FPA',
          'self': false,
          'seq': 2,
        },
      ],
      'pending': ['a'],
      'registerError': 'TOO_MANY',
    };
  }
}

final _endpoint = LocalCliEndpoint(
  computerId: '0123456789abcdef0123456789abcdef',
  wsUri: Uri.parse('ws://127.0.0.1:18473/api/local-ws'),
  protocolVersion: 1,
  terminalProtocolVersion: 3,
);

/// The same daemon while it has no route to the backend.
final _offlineEndpoint = LocalCliEndpoint(
  computerId: _endpoint.computerId,
  wsUri: _endpoint.wsUri,
  protocolVersion: 1,
  terminalProtocolVersion: 3,
  backendOnline: false,
);

const _notStarted =
    'Harness is still starting on this computer. '
    'If this stays for a minute, run `harness start` in a terminal.';

/// While the daemon is held down on purpose, where starting it by hand would undo that.
const _heldDown = 'Harness is not running on this computer right now.';

/// A gate failure by the words a person reads: the line on screen is the error printed.
Matcher _failsWith(Object? line) =>
    throwsA(isA<Object>().having((error) => '$error', 'line', line));

/// The real `ensureRunning` and the real supervisor over a daemon whose answer the test sets, on
/// the test's clock. Always in the spawn slot, which production reads off the wall clock.
class _LateDaemon extends LocalCliDiscovery {
  _LateDaemon(
    Duration Function() clock, {
    bool Function()? flashing,
    bool Function()? uninstalling,
    bool Function()? otherCopyOpen,
  }) : this._(
         clock,
         <String>[],
         flashing ?? () => false,
         uninstalling ?? () => false,
         otherCopyOpen ?? () => false,
       );

  _LateDaemon._(
    this.clock,
    this.spawns,
    bool Function() flashing,
    bool Function() uninstalling,
    bool Function() otherCopyOpen,
  ) : super(
        config: AppConfig.dev,
        spawnCommand: () async => spawns.add('harness start'),
        monotonicClock: clock,
        flashing: flashing,
        uninstalling: uninstalling,
        otherCopyOpen: otherCopyOpen,
      );

  final Duration Function() clock;
  final List<String> spawns;

  /// Answered once, before [answer].
  LocalCliProbe? blip;
  LocalCliProbe answer = const LocalCliProbe.down('connection refused');

  @override
  Future<String?> computerId() async => _endpoint.computerId;

  @override
  Future<LocalCliProbe> probe({String? expectedComputerId}) async {
    final once = blip;
    blip = null;
    return once ?? answer;
  }

  @override
  Timer startSupervising({
    Duration checkInterval = const Duration(seconds: 5),
    Duration graceStep = const Duration(milliseconds: 500),
    Duration graceWindow = const Duration(seconds: 5),
    Duration initialBackoff = const Duration(seconds: 2),
    Duration maxBackoff = const Duration(seconds: 30),
    int spawnAfter = 2,
    bool Function(DateTime now)? spawnAllowedAt,
    Future<bool> Function()? stillSignedIn,
    void Function()? onSignedOut,
    void Function(LocalCliEndpoint endpoint)? onSnapshot,
    void Function(bool online)? onBackendOnline,
    Future<void> Function(int pid)? checkOwner,
  }) => super.startSupervising(
    spawnAllowedAt: (_) => true,
    stillSignedIn: stillSignedIn,
    onSignedOut: onSignedOut,
    onSnapshot: onSnapshot,
    onBackendOnline: onBackendOnline,
    checkOwner: checkOwner,
  );
}

class _ReadyTools extends EnvironmentProvisioner {
  @override
  Future<EnvironmentReadiness> ensureReady({
    required void Function(EnvironmentReadiness value) onProgress,
    EnvironmentReadiness? resumeFrom,
    bool install = true,
    EnvironmentSetupMode? mode,
  }) async {
    final ready = EnvironmentReadiness(
      steps: {
        for (final step in EnvironmentStep.values)
          step: EnvironmentStepStatus.ready,
      },
      phase: EnvironmentSetupPhase.ready,
    );
    onProgress(ready);
    return ready;
  }
}

class _OneMachineApi extends ApiClient {
  _OneMachineApi() : super(config: AppConfig.dev, session: AuthSession());

  int lists = 0, profiles = 0;
  bool fails = false;

  @override
  Future<List<Machine>> machines() async {
    lists++;
    if (fails) throw StateError('no list');
    return [
      Machine(
        machineId: 'm-local',
        computerId: _endpoint.computerId,
        authMode: MachineAuthMode.remote,
        status: 'online',
      ),
    ];
  }

  @override
  Future<Map<String, dynamic>?> me() async {
    profiles++;
    return null;
  }

  @override
  Future<Map<String, dynamic>?> desk() async => null;
  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;
}

/// `harness auth status` as the test sets it: null fails, as with no answer from the CLI.
class _ScriptedCli extends CliLogin {
  List<bool?> answers = [true];
  String? machineId;

  @override
  Future<CliAuthStatus> checkStatus() async {
    final loggedIn = answers.length > 1 ? answers.removeAt(0) : answers.single;
    if (loggedIn == null) throw CliNotAvailableException('no answer');
    return CliAuthStatus(loggedIn: loggedIn, machineId: machineId);
  }
}

/// `harness auth status` that answers only once the test lets it, while [held] is set.
class _HeldCli extends _ScriptedCli {
  Completer<void>? held;

  @override
  Future<CliAuthStatus> checkStatus() async {
    await held?.future;
    return super.checkStatus();
  }
}

/// Saved tabs that take as long to read as the test says.
class _SlowTabs implements LocalKeyValueStore {
  final answered = Completer<void>();

  @override
  Future<String?> read(String key) async {
    await answered.future;
    return null;
  }

  @override
  Future<void> write(String key, String value) async {}
  @override
  Future<void> delete(String key) async {}
}

class _Storage implements LocalKeyValueStore {
  final values = <String, String>{};

  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// This computer's socket, serving one agent and the terminal it runs in.
class _AgentConnection extends _QuietConnection {
  final opened = <Object?>[];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => type == 'terminal_capabilities'
      ? {
          'protocolVersion': TerminalSession.protocolVersion,
          'backend': 'tmux',
          'available': true,
        }
      : const {
          'agents': [
            {
              'id': 'agent-1',
              'name': 'Agent one',
              'terminal': {'available': true},
            },
          ],
        };

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (type == 'terminal_open') opened.add(payload['agentId']);
    return true;
  }
}

/// The app log's `daemon` lines about a late start.
class _LateStarts implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) {
    if (category == 'daemon' && message.contains('late start')) {
      lines.add(message);
    }
  }
}

class _NoContext extends Fake implements BuildContext {}

/// The real window: only the daemon, the CLI, the backend and the sockets are fakes.
AppNotifier _window(
  _LateDaemon discovery, {
  _ScriptedCli? cli,
  LocalKeyValueStore? tabs,
  _OneMachineApi? api,
  WsConn? connection,
}) =>
    AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        localCliDiscovery: discovery,
        cliLogin: cli ?? _ScriptedCli(),
        environmentProvisioner: _ReadyTools(),
        paneLayoutStore: tabs == null ? null : PaneLayoutStore(storage: tabs),
        connectionForTest: (_) => connection ?? _QuietConnection(),
      )
      ..api = (api ?? _OneMachineApi())
      ..redialClock = discovery.clock;

void _lateDaemonTest(String name, void Function(FakeAsync async) body) =>
    test(name, () => fakeAsync(body));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the daemon found: an open device list is read again, now that this computer is known', () async {
    final endpoint = LocalCliEndpoint(
      computerId: _endpoint.computerId,
      wsUri: _endpoint.wsUri,
      protocolVersion: 1,
      terminalProtocolVersion: 3,
      machineId: 'm' * 32,
    );
    final notifier = _Notifier(
      _ScriptedDiscovery([
        LocalCliProbe.ready(endpoint),
        LocalCliProbe.ready(endpoint),
      ]),
    );
    addTearDown(notifier.dispose);
    final before = notifier.devicesRevision;
    await notifier.ensureCliDaemonReady();
    expect(notifier.ownDaemonMachineId, 'm' * 32);
    expect(notifier.devicesRevision, before + 1);
    // The same daemon again changes nothing.
    await notifier.ensureCliDaemonReady();
    expect(notifier.devicesRevision, before + 1);
  });

  test('local folder snapshots refresh projects without leaking to peers or changing membership', () async {
    final discovery = _ScriptedDiscovery([LocalCliProbe.ready(_endpoint)]);
    final notifier = _Notifier(discovery);
    addTearDown(notifier.dispose);
    const oldAgent = Agent(id: 'shared-id', name: 'Existing agent');
    const wireProject = AgentProject(
      name: 'Reported repository',
      cwd: '/wire',
      remote: 'host/org/repo',
    );
    final local =
        MachineState(
            const Machine(
              machineId: 'local',
              name: 'Local',
              authMode: MachineAuthMode.remote,
            ),
          )
          ..localEndpoint = _endpoint
          ..agents = [
            oldAgent,
            const Agent(id: 'native', name: 'New daemon', project: wireProject),
          ];
    final peer = MachineState(
      const Machine(
        machineId: 'peer',
        name: 'Peer',
        authMode: MachineAuthMode.remote,
      ),
    )..agents = [oldAgent];
    notifier.machineStates.addAll({'local': local, 'peer': peer});
    await notifier.ensureCliDaemonReady();
    final swarm = notifier.activeSwarm;
    var notifications = 0;
    notifier.addListener(() => notifications++);
    LocalCliEndpoint snapshot(String computerId, String folder) =>
        LocalCliEndpoint(
          computerId: computerId,
          wsUri: _endpoint.wsUri,
          protocolVersion: 1,
          terminalProtocolVersion: 3,
          agentProjects: {
            'shared-id': AgentProject(name: folder, cwd: '/work/$folder'),
            'native': const AgentProject(name: 'Fallback', cwd: '/fallback'),
          },
        );
    final current = snapshot(_endpoint.computerId, 'Current project');
    discovery.onSnapshot!(current);
    expect(local.projectOf(oldAgent)!.name, 'Current project');
    expect(peer.projectOf(oldAgent), isNull);
    expect(local.projectOf(local.agents.last), wireProject);
    expect(swarmAgents(notifier, 'Current project').map((a) => a.machineId), [
      'local',
    ]);
    expect(
      swarmProjects(notifier, const [
        SavedSwarmProject(
          machineId: 'local',
          path: '/work/Current project',
          name: 'Saved folder',
        ),
      ]),
      hasLength(2),
    );
    discovery.onSnapshot!(current);
    discovery.onSnapshot!(snapshot('another-computer', 'Wrong project'));
    expect(notifications, 1);
    discovery.onSnapshot!(snapshot(_endpoint.computerId, 'Moved project'));
    expect(local.projectOf(oldAgent)!.name, 'Moved project');
    expect(notifications, 2);
    expect(notifier.activeSwarm, same(swarm));
    expect(notifier.swarms, hasLength(1));
    expect(notifier.panes, isEmpty);
    expect(notifier.refreshes, 0);
  });

  test('a daemon that answers but is still scanning is reported as such, and supervised', () async {
    final discovery = _ScriptedDiscovery([
      const LocalCliProbe.notReady(
        'still scanning for agents',
        version: '9.9.9',
      ),
    ]);
    final notifier = _Notifier(discovery);
    addTearDown(notifier.dispose);

    await expectLater(
      notifier.ensureCliDaemonReady(),
      _failsWith(
        'Harness is running (v9.9.9) but is not ready yet — still scanning for agents. '
        'It usually finishes on its own; retry in a moment.',
      ),
    );
    // Not "did not start" — that sends people to run `harness start` against a daemon that is up.
    expect(
      discovery.superviseCalls,
      1,
      reason: 'the supervisor is what turns this into a recovery',
    );
  });

  test(
    'the socket that just connected restores a cleared local endpoint',
    () async {
      // A refresh during the daemon's restart cleared this row's endpoint; the socket then came back
      // on its own retry. `connected` is the proof the endpoint is good — put it back, or the tiles
      // stay "Offline" and `_canAttachPane` refuses them for good.
      final discovery = _ScriptedDiscovery([LocalCliProbe.ready(_endpoint)]);
      final notifier = _Notifier(discovery)..status = AppStatus.authenticated;
      addTearDown(notifier.dispose);
      await notifier.ensureCliDaemonReady();

      const row = Machine(
        machineId: 'm-local',
        computerId: '0123456789abcdef0123456789abcdef',
        authMode: MachineAuthMode.remote,
        status: 'online',
      );
      notifier.machines = [row];
      final state = MachineState(row)
        ..localOnly = true
        ..localEndpoint = null
        ..connectionStatus = ConnectionStatus.connected;
      notifier.machineStates['m-local'] = state;
      expect(state.usesLocalTransport, isFalse);

      notifier.onMachineConnectedForTest('m-local');

      expect(state.usesLocalTransport, isTrue);
      expect(state.localEndpoint, same(_endpoint));
      expect(state.transportMode, MachineTransportMode.localPlaintext);
    },
  );

  test(
    'a daemon nobody answers for has not started, and is supervised',
    () async {
      final discovery = _ScriptedDiscovery([
        const LocalCliProbe.down('connection refused'),
      ]);
      final notifier = _Notifier(discovery);
      addTearDown(notifier.dispose);

      await expectLater(
        notifier.ensureCliDaemonReady(),
        _failsWith(_notStarted),
      );
      expect(discovery.superviseCalls, 1);
    },
  );

  _lateDaemonTest(
    'a daemon up only after the window gave up on it: the line goes and the machines load',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed);
      final api = _OneMachineApi();
      final app = _window(daemon, api: api);
      app.bootstrap();
      async.elapse(const Duration(seconds: 16));
      expect(app.status, AppStatus.authenticated);
      expect(app.lastError, _notStarted);
      expect(app.lastErrorRetryable, isTrue);
      expect(app.machines, isEmpty);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      expect(app.lastError, isNull);
      expect(app.machines.map((m) => m.machineId), ['m-local']);

      // Once: a daemon that goes on answering is no reason to read again.
      expect(api.lists, 1);
      async.elapse(const Duration(minutes: 1));
      expect(api.lists, 1);
      app.dispose();
    },
  );

  _lateDaemonTest(
    'the sign-in check giving no answer does not stop a late daemon from being found',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed);
      final app = _window(daemon, cli: _ScriptedCli()..answers = [true, null]);
      app.bootstrap();
      async.elapse(const Duration(seconds: 16));
      expect(app.lastError, _notStarted);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      expect(app.lastError, isNull);
      expect(app.machines, hasLength(1));
      app.dispose();
    },
  );

  for (final (state, first, wait) in [
    ('down', const LocalCliProbe.down('connection refused'), 16),
    ('not ready', const LocalCliProbe.notReady('still scanning'), 46),
  ]) {
    _lateDaemonTest(
      'a daemon found $state, then ready while the saved tabs are still read: no line',
      (async) {
        final daemon = _LateDaemon(() => async.elapsed)..answer = first;
        final tabs = _SlowTabs();
        final app = _window(daemon, tabs: tabs);
        final lines = <String>{};
        app.addListener(() => lines.addAll([?app.lastError]));
        app.bootstrap();
        async.elapse(Duration(seconds: wait));
        daemon.answer = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 10));
        expect(app.status, AppStatus.bootstrapping);

        tabs.answered.complete();
        async.elapse(const Duration(seconds: 1));
        expect(app.status, AppStatus.authenticated);
        expect(app.machines, hasLength(1));
        async.elapse(const Duration(seconds: 20));
        expect(lines, isEmpty);
        app.dispose();
      },
    );
  }

  _lateDaemonTest(
    'a retry that looked just before the daemon came up does not keep the line',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed);
      final cli = _HeldCli();
      final app = _window(daemon, cli: cli);
      app.bootstrap();
      async.elapse(const Duration(seconds: 16));
      expect(app.lastError, _notStarted);

      // The person's retry has found nobody and waits on the sign-in check when the daemon answers.
      cli.held = Completer<void>();
      app.retryMachines();
      async.elapse(const Duration(seconds: 16));
      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      cli.held!.complete();
      async.elapse(const Duration(seconds: 10));
      expect(app.lastError, isNull);
      expect(app.machines, hasLength(1));
      app.dispose();
    },
  );

  _lateDaemonTest(
    'a window that becomes a guest with the daemon down loads once it is up',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed)
        ..answer = LocalCliProbe.ready(_endpoint);
      final app = _window(daemon);
      app.bootstrap();
      async.elapse(const Duration(seconds: 1));
      expect(app.machines, hasLength(1));

      daemon.answer = const LocalCliProbe.down('connection refused');
      app.handleAuthFailureForTest('Signed out.');
      async.elapse(const Duration(seconds: 16));
      expect(app.isGuest, isTrue);
      expect(app.lastError, _notStarted);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      expect(app.lastError, isNull);
      expect(app.machines, hasLength(1));
      app.dispose();
    },
  );

  _lateDaemonTest(
    'a launch that finds the daemon down and the account gone opens as a guest, and loads once it is up',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed);
      final app = _window(daemon, cli: _ScriptedCli()..answers = [true, false]);
      app.bootstrap();
      async.elapse(const Duration(seconds: 32));
      expect(app.isGuest, isTrue);
      expect(app.status, AppStatus.authenticated);
      expect(app.lastError, _notStarted);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      expect(app.lastError, isNull);
      expect(app.machines, hasLength(1));
      app.dispose();
    },
  );

  _lateDaemonTest('another error stays when a late daemon comes up', (async) {
    final daemon = _LateDaemon(() => async.elapsed);
    final app = _window(daemon);
    app.bootstrap();
    async.elapse(const Duration(seconds: 16));
    app.manageMachines(_NoContext());
    const other = 'Connect a machine before opening Machine Monitor.';
    expect(app.lastError, other);

    daemon.answer = LocalCliProbe.ready(_endpoint);
    async.elapse(const Duration(seconds: 10));
    expect(app.machines, hasLength(1));
    expect(app.lastError, other);
    app.dispose();
  });

  for (final guest in [false, true]) {
    final who = guest ? 'a guest' : 'signed in';
    _lateDaemonTest(
      '$who: another error stays when the late daemon is gone again, or its machine list fails',
      (async) {
        final daemon = _LateDaemon(() => async.elapsed);
        final api = _OneMachineApi()..fails = true;
        final app = _window(daemon, api: api);
        app.bootstrap();
        async.elapse(const Duration(seconds: 16));
        if (guest) {
          app.handleAuthFailureForTest('Signed out.');
          async.elapse(const Duration(seconds: 16));
        }
        expect(app.isGuest, guest);
        expect(app.lastError, _notStarted);
        app.manageMachines(_NoContext());
        const other = 'Connect a machine before opening Machine Monitor.';
        expect(app.lastError, other);

        // Ready for the supervisor's look, gone for the recovery's own.
        final spawned = daemon.spawns.length;
        daemon.blip = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 25));
        expect(daemon.spawns.length, greaterThan(spawned));
        expect(api.lists, 0);
        expect(app.lastError, other);

        daemon.answer = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 25));
        expect(api.lists, greaterThan(0));
        expect(app.lastError, other);
        app.dispose();
      },
    );

    _lateDaemonTest(
      '$who: a machine list that fails once the late daemon is up takes the place of its line',
      (async) {
        final daemon = _LateDaemon(() => async.elapsed);
        final app = _window(daemon, api: _OneMachineApi()..fails = true);
        app.bootstrap();
        async.elapse(const Duration(seconds: 16));
        if (guest) {
          app.handleAuthFailureForTest('Signed out.');
          async.elapse(const Duration(seconds: 16));
        }
        daemon.answer = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 25));
        expect(app.lastError, startsWith('Could not load machines'));
        app.dispose();
      },
    );
  }

  for (final (proven, offlineFirst) in [
    (true, false),
    (false, false),
    (true, true),
  ]) {
    _lateDaemonTest(
      'a late daemon${offlineFirst ? ' whose backend comes back' : ''} asks nothing of the account before the kept sign-in is ${proven ? 'proven' : 'found signed out'}, then loads',
      (async) {
        final daemon = _LateDaemon(() => async.elapsed);
        final cli = _HeldCli()
          ..answers = [true, proven]
          ..machineId = 'm-local';
        final api = _OneMachineApi();
        final storage = _Storage();
        ProfileCache(storage).write(
          'm-local',
          const CurrentUserProfile(id: 'ada', email: 'ada@example.invalid'),
        );
        final app = _window(daemon, cli: cli, tabs: storage, api: api)
          ..cliSessionOnDisk = () => true;
        // Only the launch's own check is held; the gate's is answered.
        final check = cli.held = Completer<void>();
        app.bootstrap();
        async.elapse(const Duration(seconds: 1));
        cli.held = null;
        async.elapse(const Duration(seconds: 15));
        expect(app.status, AppStatus.authenticated);
        expect(app.lastError, _notStarted);

        if (offlineFirst) {
          daemon.answer = LocalCliProbe.ready(_offlineEndpoint);
          async.elapse(const Duration(seconds: 10));
          expect(app.backendOnline, isFalse);
        }
        daemon.answer = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 20));
        expect(app.backendOnline, isTrue);
        expect(
          (lists: api.lists, profiles: api.profiles),
          (lists: 0, profiles: 0),
        );

        check.complete();
        async.elapse(const Duration(seconds: 10));
        expect(app.isGuest, !proven);
        expect(app.lastError, proven ? isNull : isNot(_notStarted));
        expect(app.machines, hasLength(1));
        app.dispose();
      },
    );
  }

  const savedTab =
      '{"version":1,"activeId":"tab-1","swarms":[{"id":"tab-1","name":"Work",'
      '"panes":[{"machineId":"m-local","agentId":"agent-1"}]}]}';

  _lateDaemonTest(
    'a saved tab attaches to its agent once a late daemon is up',
    (async) {
      final daemon = _LateDaemon(() => async.elapsed);
      final connection = _AgentConnection();
      final app = _window(
        daemon,
        tabs: _Storage()..values['swarm_layout_v1'] = savedTab,
        connection: connection,
      );
      app.bootstrap();
      async.elapse(const Duration(seconds: 16));
      expect(app.lastError, _notStarted);
      expect(app.allPanes.single.agentId, 'agent-1');
      expect(app.allPanes.single.session, isNull);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(seconds: 10));
      expect(app.machineStates['m-local']!.agents.map((a) => a.id), [
        'agent-1',
      ]);
      expect(app.allPanes.single.session, isNotNull);
      expect(connection.opened, ['agent-1']);
      app.dispose();
    },
  );

  testWidgets(
    'the window shows the line, and drops it with no tap once a late daemon is up',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      final start = tester.binding.clock.now();
      final daemon = _LateDaemon(
        () => tester.binding.clock.now().difference(start),
      );
      final app = _window(daemon);
      final projects = SwarmProjectStore();
      app.bootstrap();
      await tester.pumpWidget(
        MaterialApp(
          home: SwarmScreen(
            notifier: app,
            nativeTabs: false,
            projectStore: projects,
          ),
        ),
      );
      await tester.pump(const Duration(seconds: 16));
      await tester.pump();
      expect(find.text(_notStarted), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);

      daemon.answer = LocalCliProbe.ready(_endpoint);
      await tester.pump(const Duration(seconds: 10));
      await tester.pump();
      expect(find.text(_notStarted), findsNothing);
      expect(find.text('Retry'), findsNothing);
      expect(app.machines, hasLength(1));

      await tester.pumpWidget(const SizedBox());
      app.dispose();
      projects.dispose();
      await tester.pump(const Duration(seconds: 20));
    },
  );

  /// Boots a window and returns its late-start lines; [act] is given the clock at 16 s, when a gate
  /// that found nobody has failed.
  List<String> lateStarts(
    FakeAsync async,
    _LateDaemon daemon,
    void Function(AppNotifier app) act, {
    _SlowTabs? tabs,
  }) {
    final before = appLog;
    final log = _LateStarts();
    appLog = log;
    try {
      final app = _window(daemon, tabs: tabs);
      app.bootstrap();
      async.elapse(const Duration(seconds: 16));
      act(app);
      async.elapse(const Duration(minutes: 1));
      app.dispose();
    } finally {
      appLog = before;
    }
    return log.lines;
  }

  String answeredAfter(String seconds) =>
      'answered ${seconds}s after the first look (late start)';

  _lateDaemonTest('a late start is logged once, with how long it took', (
    async,
  ) {
    final daemon = _LateDaemon(() => async.elapsed);
    final lines = lateStarts(
      async,
      daemon,
      (_) => daemon.answer = LocalCliProbe.ready(_endpoint),
    );
    // The gate gave up at 15 s and the supervisor looks every 5.
    expect(lines, [answeredAfter('20.0')]);
  });

  _lateDaemonTest('a late start the boot’s second look finds is logged once', (
    async,
  ) {
    final daemon = _LateDaemon(() => async.elapsed);
    final tabs = _SlowTabs();
    final lines = lateStarts(async, daemon, (_) {
      daemon.answer = LocalCliProbe.ready(_endpoint);
      async.elapse(const Duration(milliseconds: 7400));
      tabs.answered.complete();
    }, tabs: tabs);
    expect(lines, [answeredAfter('23.4')]);
  });

  _lateDaemonTest('a late start the person’s retry finds is logged once', (
    async,
  ) {
    final daemon = _LateDaemon(() => async.elapsed);
    final lines = lateStarts(async, daemon, (app) {
      daemon.answer = LocalCliProbe.ready(_endpoint);
      app.retryMachines();
    });
    expect(lines, [answeredAfter('16.0')]);
  });

  _lateDaemonTest('a sign-out starts the late-start time again', (async) {
    final daemon = _LateDaemon(() => async.elapsed);
    final lines = lateStarts(async, daemon, (app) {
      app.handleAuthFailureForTest('Signed out.');
      async.elapse(const Duration(seconds: 16));
      daemon.answer = LocalCliProbe.ready(_endpoint);
    });
    expect(lines, [answeredAfter('20.0')]);
  });

  _lateDaemonTest('a normal start logs no late start', (async) {
    final daemon = _LateDaemon(() => async.elapsed)
      ..answer = LocalCliProbe.ready(_endpoint);
    expect(lateStarts(async, daemon, (_) {}), isEmpty);
  });

  for (final hold in ['a flash', 'an uninstall', 'another copy of the app']) {
    _lateDaemonTest(
      '$hold holding the daemon down: found down, never started',
      (async) {
        var held = true;
        final daemon = _LateDaemon(
          () => async.elapsed,
          flashing: () => held && hold == 'a flash',
          uninstalling: () => held && hold == 'an uninstall',
          otherCopyOpen: () => held && hold == 'another copy of the app',
        );
        final app = _window(daemon)..status = AppStatus.authenticated;
        app.retryMachines();
        async.elapse(const Duration(minutes: 2));
        expect(app.lastError, _heldDown);
        expect(daemon.spawns, isEmpty);

        held = false;
        async.elapse(const Duration(seconds: 11));
        expect(daemon.spawns, hasLength(1));

        // The next look says what is true by then.
        app.retryMachines();
        async.elapse(const Duration(seconds: 16));
        expect(app.lastError, _notStarted);
        daemon.answer = LocalCliProbe.ready(_endpoint);
        async.elapse(const Duration(seconds: 10));
        expect(app.lastError, isNull);
        app.dispose();
      },
    );
  }

  // `harness uninstall` holds its marker while it removes the CLI: a `harness auth status` run then starts a CLI out
  // of the files being removed, and on Windows holds them so the removal fails.
  test('ensureCliDaemonReady runs no harness auth status while uninstall holds its marker, and asks again once the marker is gone', () async {
    var held = true;
    final discovery = _ScriptedDiscovery([
      const LocalCliProbe.down('connection refused'),
    ], uninstalling: () => held);
    final cli = _SignedInCli();
    final notifier = _Notifier(discovery, cli: cli);
    addTearDown(notifier.dispose);

    await expectLater(notifier.ensureCliDaemonReady(), _failsWith(_heldDown));
    expect(cli.checks, 0);
    held = false;
    await expectLater(notifier.ensureCliDaemonReady(), _failsWith(_notStarted));
    expect(cli.checks, 1);
  });

  // A flash holds the daemon down so esptool can have the port; the CLI is still there to answer.
  test('ensureCliDaemonReady still asks harness auth status while a dial is being flashed', () async {
    final discovery = _ScriptedDiscovery([
      const LocalCliProbe.down('connection refused'),
    ], flashing: () => true);
    final cli = _SignedInCli();
    final notifier = _Notifier(discovery, cli: cli);
    addTearDown(notifier.dispose);

    await expectLater(notifier.ensureCliDaemonReady(), _failsWith(_heldDown));
    expect(cli.checks, 1);
  });

  test(
    'a daemon with no backend is READY: this computer works over the loopback',
    () async {
      // The case this whole gate used to fail: a daemon up, tmux up, agents up, and no route to the
      // backend. It sat on "Starting local service…" for 45s and then on an error strip — and every
      // retry threw the same error. Offline is a fact the daemon reports, not a reason to wait.
      final offline = LocalCliEndpoint(
        computerId: _endpoint.computerId,
        wsUri: _endpoint.wsUri,
        protocolVersion: 1,
        terminalProtocolVersion: 3,
        machineId: 'm' * 32,
        backendOnline: false,
      );
      // Two answers: offline at boot, online for the retry the reconnect triggers.
      final discovery = _ScriptedDiscovery([
        LocalCliProbe.ready(offline),
        LocalCliProbe.ready(_endpoint),
      ]);
      final notifier = _Notifier(discovery)..status = AppStatus.authenticated;
      addTearDown(notifier.dispose);

      await notifier.ensureCliDaemonReady();

      expect(notifier.backendOnline, isFalse);
      expect(notifier.lastError, isNull);
      expect(discovery.superviseCalls, 1);
      expect(discovery.onBackendOnline, isNotNull);

      // The backend comes back (the supervisor's 5s probe sees `connected:true`): the machines are
      // fetched again without a click, and the profile too if it was never loaded.
      discovery.onBackendOnline!(true);
      await notifier.retryMachines();
      expect(notifier.backendOnline, isTrue);
      expect(notifier.refreshes, 1);
    },
  );

  test('the supervisor reporting ready after a not-ready boot retries the machines without a click', () async {
    final discovery = _ScriptedDiscovery([
      const LocalCliProbe.notReady('still scanning for agents'),
      LocalCliProbe.ready(_endpoint),
    ]);
    final notifier = _Notifier(discovery)..status = AppStatus.authenticated;
    addTearDown(notifier.dispose);

    // The boot path: the gate throws, the error strip shows, supervision is on.
    await notifier.retryMachines();
    expect(notifier.lastError, contains('still scanning for agents'));
    expect(notifier.lastErrorRetryable, isTrue);
    expect(notifier.refreshes, 0);
    expect(discovery.onSnapshot, isNotNull);

    // …and the daemon finishes its handshake. The callback fires the retry
    // without awaiting it; `retryMachines` hands back that same in-flight run.
    discovery.onSnapshot!(_endpoint);
    await notifier.retryMachines();

    expect(notifier.lastError, isNull);
    expect(notifier.refreshes, 1);
    expect(discovery.ensureCalls, 2);
    expect(
      discovery.superviseCalls,
      1,
      reason: 'one supervisor for the app, not one per attempt',
    );
  });

  test('a retry that gets through reads again which devices are still waiting to be seen', () async {
    // The boot found the daemon still connecting, so its own read of the pending devices never ran
    // (or found nothing yet): the retry that finishes the boot reads them.
    final notifier = _Notifier(
      _ScriptedDiscovery([LocalCliProbe.ready(_endpoint)]),
    )..status = AppStatus.authenticated;
    addTearDown(notifier.dispose);
    final api = _PendingDevicesApi();
    notifier.api = api;

    await notifier.retryMachines();
    for (var i = 0; i < 5; i++) {
      await Future<void>.delayed(Duration.zero);
    }

    expect(api.reads, greaterThanOrEqualTo(1));
    expect(notifier.deviceListTooMany, isTrue);
  });

  test(
    'recovery ticks read the pending devices only until one read has succeeded',
    () async {
      final notifier = _Notifier(
        _ScriptedDiscovery([LocalCliProbe.ready(_endpoint)]),
      )..status = AppStatus.authenticated;
      addTearDown(notifier.dispose);
      final api = _PendingDevicesApi()..ready = false;
      notifier.api = api;
      Future<void> tick() async {
        await notifier.retryMachines();
        for (var i = 0; i < 5; i++) {
          await Future<void>.delayed(Duration.zero);
        }
      }

      // The daemon has nothing to say yet: the next tick asks again.
      await tick();
      expect(api.reads, 1);
      await tick();
      expect(api.reads, 2);

      api.ready = true;
      await tick();
      expect(api.reads, 3);
      expect(notifier.deviceListTooMany, isTrue);

      // It has been read: the log's own changes and the daemon's frames say when to read again.
      await tick();
      await tick();
      expect(api.reads, 3);
    },
  );

  test('a daemon that predates the pending list is asked once, not on every recovery tick', () async {
    final notifier = _Notifier(
      _ScriptedDiscovery([LocalCliProbe.ready(_endpoint)]),
    )..status = AppStatus.authenticated;
    addTearDown(notifier.dispose);
    final api = _PendingDevicesApi()..legacy = true;
    notifier.api = api;
    Future<void> tick() async {
      await notifier.retryMachines();
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    await tick();
    expect(api.reads, 1);
    await tick();
    await tick();
    expect(api.reads, 1, reason: 'it answered; it has nothing more to say');
  });
}
