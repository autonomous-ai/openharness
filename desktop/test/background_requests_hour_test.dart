/// What a signed-in Desktop asks in an hour on its own (#5298, the numbers).
///
/// The real app model with two connected machines (this computer and another),
/// product measurement on and a fake clock, counted per kind of request: each
/// machine's `agents_list` and `usage_read`, the product-usage settings read
/// and reports, and the four backend reads (the machine list, the desk, the
/// experimental settings and the harness shares). Each hour prints its counts,
/// one JSON line per kind. For the "before", run it on `main` with this
/// branch's `ApiClient.machinesGet` seam cherry-picked: `main` has no such seam,
/// and without it this file does not build there.
///
/// Fixtures as in hidden_window_rereads_test.dart: a fake CLI that never signs
/// this Mac out, a memory store, one fake socket per machine.
library;

import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:dio/dio.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_login.dart';
import 'package:harness/auth/sign_in_provider.dart';
import 'package:harness/bootstrap/environment_provisioner.dart';
import 'package:harness/core/config.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/settings/experimental_features.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/desk_api.dart' show applyBackendDeskOps;
import 'swarm_state_test.dart' show MemoryStore;

const _computerId = 'aabbccddeeff0011';

/// Every request of the hour, by kind.
class _Counts {
  final kinds = <String, int>{};
  void add(String kind) => kinds[kind] = (kinds[kind] ?? 0) + 1;
  int operator [](String kind) => kinds[kind] ?? 0;
}

/// The backend, through this computer's CLI.
class _Api extends ApiClient {
  _Api(this.counts, {required this.sharing})
    : super(
        config: AppConfig.dev,
        session: AuthSession(storage: MemoryStore()),
        clock: clock.now,
      );
  final _Counts counts;
  final bool sharing;

  @override
  Future<Map<String, dynamic>?> me() async => {
    'user': {'id': 'u1', 'email': 'u1@example.invalid'},
  };

  /// The desk as `DeskApi` (test/support/desk_api.dart) keeps it: a write moves its revision.
  DeskDoc doc = const DeskDoc(revision: 0, tabs: []);

  Map<String, dynamic> _desk() => {
    'revision': doc.revision,
    'tabs': [for (final t in doc.tabs) t.toJson()],
  };

  @override
  Future<Map<String, dynamic>?> desk() async {
    counts.add('/api/desk');
    return _desk();
  }

  @override
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) async {
    counts.add('desk ops');
    doc = DeskDoc(
      revision: doc.revision + 1,
      tabs: applyBackendDeskOps(doc.tabs, ops),
    );
    return _desk();
  }

  @override
  Future<Map<String, dynamic>?> readAgentMessageTabs() async => null;

  @override
  Future<Map<String, dynamic>?> daemonDevices() async => null;

  @override
  Future<Response<dynamic>> machinesGet(String path) async {
    counts.add(path);
    return Response(
      requestOptions: RequestOptions(path: path),
      statusCode: 200,
      data: {
        'success': true,
        'data': path == '/api/machines'
            ? {
                'machines': [
                  {
                    'machineId': 'm1',
                    'name': 'Studio',
                    'computerId': _computerId,
                    'authMode': 'remote',
                    'status': 'online',
                  },
                  {
                    'machineId': 'm2',
                    'name': 'Box',
                    'authMode': 'remote',
                    'status': 'online',
                  },
                ],
              }
            : {'machines': const []},
      },
    );
  }

  @override
  Future<Map<String, dynamic>> productUsageSettings({bool? enabled}) async {
    counts.add('product settings');
    return {'enabled': sharing, 'revision': 0};
  }

  @override
  Future<Map<String, dynamic>> productUsageReport(
    Map<String, dynamic> report, {
    void Function(int vocabulary)? onVocabulary,
  }) async {
    counts.add('product report ui');
    return {'accepted': true};
  }
}

/// The account's experimental settings, counted.
class _Experiments implements ExperimentalSettingsTransport {
  _Experiments(this.counts);
  final _Counts counts;

  @override
  Future<Map<String, dynamic>> read() async {
    counts.add('experimental settings');
    return {
      'accountId': 'u1',
      'revision': 0,
      'features': {for (final f in ExperimentalFeature.values) f.id: false},
    };
  }

  @override
  Future<Map<String, dynamic>> write(
    String accountId,
    ExperimentalFeature feature,
    bool enabled,
  ) => throw UnimplementedError();
}

class _Login extends CliLogin {
  @override
  Future<CliAuthStatus> checkStatus() async =>
      const CliAuthStatus(loggedIn: true);

  // Never the real CLI: this Mac stays signed in whatever a test does.
  @override
  Future<void> logout() async {}

  @override
  Future<void> login({
    required void Function(String) onAuthorizeUrl,
    SignInProvider? provider,
  }) async {}
}

class _Setup extends EnvironmentProvisioner {
  _Setup() : super(isMacOS: true);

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
      mode: EnvironmentSetupMode.automatic,
    );
    onProgress(ready);
    return ready;
  }
}

class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  @override
  Future<String?> computerId() async => _computerId;
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      LocalCliEndpoint(
        computerId: _computerId,
        wsUri: Uri.parse('ws://127.0.0.1:18473/ws'),
        protocolVersion: localWsProtocolVersion,
        terminalProtocolVersion: 1,
        machineId: 'm1',
        backendOnline: true,
      );
}

/// [id]'s daemon: counts its `agents_list` and `usage_read`, and answers each
/// as a daemon does, usage with a Claude figure of its own account.
class _Daemon extends WsConn {
  _Daemon(this.id, this.counts)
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
  final _Counts counts;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') {
      counts.add('agents_list $id');
      return {'agents': const []};
    }
    if (type != 'usage_read') return const {};
    counts.add('usage_read $id');
    return {
      'providers': [
        {
          'provider': 'claude',
          'outcome': 'answered',
          'httpStatus': 200,
          'account': '$id-claude',
          'email': '$id@example.invalid',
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

class _Desktop extends AppNotifier {
  _Desktop(this.counts, {required bool sharing})
    : super(
        config: AppConfig.dev,
        configStore: null,
        authSession: AuthSession(storage: MemoryStore()),
        cliLogin: _Login(),
        environmentProvisioner: _Setup(),
        localCliDiscovery: _Discovery(),
        connectionForTest: (id) =>
            _daemons.putIfAbsent(id, () => _Daemon(id, counts)),
        experimentalSettingsTransport: _Experiments(counts),
        productMeasurement: ProductMeasurement(
          surface: 'desktop',
          automatic: true,
          now: clock.now,
          context: ProductUsageContext(
            release: '1.2.77',
            platform: 'macos',
            production: false,
          ),
          sendSetup: (_) async {
            counts.add('product report setup');
            return {'accepted': true};
          },
        ),
      ) {
    api = _Api(counts, sharing: sharing);
  }

  final _Counts counts;
  static final _daemons = <String, _Daemon>{};

  @override
  Future<void> ensureCliDaemonReady() async {}
}

/// The kinds each hour prints, in order.
const _kinds = [
  'agents_list m1',
  'agents_list m2',
  'usage_read m1',
  'usage_read m2',
  'product settings',
  'product report ui',
  'product report setup',
  '/api/machines',
  '/api/desk',
  'experimental settings',
  '/api/harness-shares',
];

/// One simulated hour of a signed-in, shown Desktop with both machines
/// connected, counted from the end of setup and one minute of settling.
/// [work] runs every [workEvery] of the hour.
_Counts _hour(
  String name, {
  bool sharing = true,
  void Function(AppNotifier app)? work,
  Duration workEvery = const Duration(seconds: 10),
}) {
  final counts = _Counts();
  fakeAsync((async) {
    _Desktop._daemons.clear();
    final app = _Desktop(counts, sharing: sharing);
    app.appLifecycleChanged(AppLifecycleState.resumed);
    unawaited(app.bootstrap());
    async.flushMicrotasks();
    async.elapse(const Duration(seconds: 1));
    expect(app.isGuest, isFalse);
    expect(app.currentUser?.id, 'u1');
    for (final id in ['m1', 'm2']) {
      expect(app.machineStates, contains(id));
      app.onMachineConnectedForTest(id);
    }
    app.modelsMenu.start();
    // The app's 1-minute runtime sample, which it never builds under test.
    final sample = Timer.periodic(
      const Duration(minutes: 1),
      (_) => app.productMeasurement.health(ProductHealthMeasure.rssUnder256m),
    );
    final working = work == null
        ? null
        : Timer.periodic(workEvery, (_) => work(app));
    async.elapse(const Duration(minutes: 1));
    counts.kinds.clear();

    async.elapse(const Duration(hours: 1));
    async.flushMicrotasks();

    final hour = Map.of(counts.kinds);
    sample.cancel();
    working?.cancel();
    app.dispose();
    async.flushMicrotasks();
    counts.kinds
      ..clear()
      ..addAll(hour);
  }, initialTime: DateTime.utc(2026, 12, 14, 6));
  for (final kind in _kinds) {
    // ignore: avoid_print
    print(jsonEncode({'hour': name, 'kind': kind, 'count': counts[kind]}));
  }
  return counts;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('an idle hour asks each thing on its safety net alone', () {
    final counts = _hour('idle');
    for (final id in ['m1', 'm2']) {
      // The agent sync, every 5 minutes: 12 in an hour, give or take one at its edges.
      expect(counts['agents_list $id'], inInclusiveRange(11, 12), reason: id);
      expect(counts['usage_read $id'], lessThanOrEqualTo(2));
    }
    // One batch every 15 minutes; the hour's counters never fill one early.
    expect(counts['product settings'], lessThanOrEqualTo(4));
    expect(counts['product report ui'], lessThanOrEqualTo(4));
    expect(counts['product report setup'], lessThanOrEqualTo(4));
    for (final read in [
      '/api/machines',
      '/api/desk',
      'experimental settings',
      '/api/harness-shares',
    ]) {
      // The backend tick, every 15 minutes: 4 in an hour, give or take one at its edges.
      expect(counts[read], inInclusiveRange(3, 4), reason: read);
    }
  });

  test('an idle hour with sharing off reads no product-usage settings', () {
    final counts = _hour('idle, sharing off', sharing: false);
    expect(counts['product settings'], 0);
    expect(counts['product report ui'], 0);
    expect(counts['product report setup'], 0);
  });

  test('a working hour reads the working machine at most once a minute', () {
    final counts = _hour(
      'working',
      // A turn ends every 10 s, six times the cap: the cap, not the turns, sets the count.
      work: (app) => unawaited(
        app.handleEventForTest('m1', {
          'type': 'turn_ended',
          'payload': {'agentId': 'a1'},
        }),
      ),
    );
    // Once a minute with a trailing read, and room for one settle read after the burst.
    expect(counts['usage_read m1'], inInclusiveRange(30, 61));
  });
}
