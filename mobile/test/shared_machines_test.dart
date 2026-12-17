import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/machine_cache.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/desk_groups.dart';
import 'package:harness_mobile/phone/machine_index.dart';
import 'package:harness_mobile/phone/phone_search_catalog.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';

import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// Another account's machines on the phone (#5592): what `/api/harness-shares` names is kept in
/// memory beside the account's own machines, never among them, never dialled and never written to
/// disk; its agents show in Find and Home only.
void main() {
  // Pat signs in on this phone, with his own computer `m`. Ann shares her harness `x`, on her
  // computer `om`, with him.
  Machine annMac({String machineId = 'om', String status = 'running'}) =>
      Machine.fromJson({
        'machineId': machineId,
        'name': 'Ann Mac',
        'authMode': 'remote',
        'status': status,
        'shared': true,
        'ownerName': 'Ann',
        'shares': [
          {
            'id': '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
            'agentId': 'x',
            'name': 'Fix login',
            'engine': 'claude',
            'expiresAt': '2027-01-15T00:00:00.000Z',
            'permission': 'write',
          },
        ],
      });

  /// Signed in, Pat's `m` answering with its agent `a`, the shares as [shares] answers them.
  Future<ViewerRig> signedIn({
    Future<List<Machine>> Function()? shares,
    MachineCache? cache,
    List<DeskTab>? tabs,
  }) async {
    final rig = viewerApp(machineCache: cache);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.onShares = shares ?? () async => [annMac()];
    rig.api.deskTabs = tabs;
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    await rig.app.bootstrap();
    await settle();
    if (tabs != null) await rig.app.deskSyncForTest();
    // Out of the pocket poll's way: a test is nobody holding the phone.
    rig.app.handleAppPaused();
    await settle();
    return rig;
  }

  List<String> listed(AppNotifier app) => [
    for (final entry in agentIndex(app)) '${entry.machineId}/${entry.agent.id}',
  ];

  test(
    'another account\'s machine is never dialled and never cached',
    () async {
      final store = MemorySnapshotStore();
      final rig = await signedIn(cache: MachineCache(store: store));
      addTearDown(rig.app.dispose);
      // The list is written again with the shares already in.
      await rig.app.refreshMachines();
      await settle();

      expect(listed(rig.app), ['m/a', 'om/x']);
      // Read on every rebuild: the same list while nothing under it changed.
      expect(agentIndex(rig.app), same(agentIndex(rig.app)));
      final shared = rig.app.stateOf('om')!;
      expect(
        (shared.machine.displayName, shared.machine.ownerName),
        ('Ann Mac', 'Ann'),
      );
      expect(
        [
          for (final agent in shared.agents)
            (agent.id, agent.name, agent.engine, agent.terminalAvailable),
        ],
        [('x', 'Fix login', 'claude', true)],
      );
      // Up while its owner's computer is: no socket of the phone's says otherwise.
      expect(phoneMachineStatusOf(shared), PhoneMachineStatus.ready);
      expect(rig.app.isSharedMachine('om'), isTrue);
      expect(rig.app.isSharedMachine('m'), isFalse);
      // Asking it something its own machine would be asked over a socket asks nobody.
      expect(await rig.app.readAgentGitHistory('om', 'x'), {
        'status': 'unavailable',
      });
      expect(rig.conns.keys, ['m']);
      final written = await MachineCache(store: store).read();
      expect([for (final entry in written) entry.machine.machineId], ['m']);
      expect(store.contents, isNot(contains('Ann')));
      expect(store.contents, isNot(contains('Fix login')));
    },
  );

  test('another account\'s machine is in no computer list', () async {
    final rig = await signedIn();
    addTearDown(rig.app.dispose);

    // Its agents are in Find and Home.
    expect(listed(rig.app), ['m/a', 'om/x']);
    // Settings ▸ Computers and Profile draw these; New's chooser and the computer chips those.
    expect(
      [for (final m in visibleMachines(rig.app)) m.machine.machineId],
      ['m'],
    );
    expect(
      [for (final m in filterableMachines(rig.app)) m.machine.machineId],
      ['m'],
    );
    expect([for (final m in rig.app.machines) m.machineId], ['m']);
    expect(rig.app.machineStates.keys, ['m']);
    expect([for (final m in rig.app.sharedMachines) m.machineId], ['om']);
    expect([for (final m in rig.app.listedMachines) m.machineId], ['m', 'om']);
  });

  test('a shared machine the owner put to sleep lists no agents', () async {
    final rig = await signedIn(
      shares: () async => [annMac(status: 'offline')],
      tabs: const [
        DeskTab(
          id: 't',
          name: 'Launch',
          nameIsCustom: true,
          panes: [DeskPaneRef(machineId: 'om', agentId: 'x')],
        ),
      ],
    );
    addTearDown(rig.app.dispose);

    expect(
      phoneMachineStatusOf(rig.app.stateOf('om')!),
      PhoneMachineStatus.offline,
    );
    expect(listed(rig.app), ['m/a']);
    final groups = deskGroups(rig.app, visibleAgents(agentIndex(rig.app)));
    expect(
      [for (final group in groups) (group.name, group.entries.length)],
      [('Launch', 0)],
    );
  });

  test('a share taken back leaves at the next read', () async {
    var shares = [annMac()];
    final rig = await signedIn(shares: () async => shares);
    addTearDown(rig.app.dispose);
    expect(rig.app.stateOf('om'), isNotNull);

    shares = [];
    await rig.app.refreshMachines();
    await settle();

    expect(rig.app.stateOf('om'), isNull);
    expect(rig.app.isSharedMachine('om'), isFalse);
    expect(rig.app.sharedMachines, isEmpty);
    expect(listed(rig.app), ['m/a']);
  });

  test(
    'Find follows a shares read that lands after the account\'s own list',
    () async {
      final rig = await signedIn();
      addTearDown(rig.app.dispose);
      final find = PhoneSearchCatalogCache.of(rig.app);
      final shared = phoneAgentId('om', 'x');
      final pending = Completer<List<Machine>>();
      rig.api.onShares = () => pending.future;

      await rig.app.refreshMachines();
      await settle();
      expect([for (final row in find.read(rig.app)) row.id], contains(shared));

      pending.complete(const []);
      await settle();

      expect([
        for (final row in find.read(rig.app)) row.id,
      ], isNot(contains(shared)));
    },
  );

  test(
    'a shared row naming one of the account\'s own machines is ignored',
    () async {
      final rig = await signedIn(
        shares: () async => [annMac(machineId: 'm'), annMac()],
      );
      addTearDown(rig.app.dispose);

      expect(rig.app.stateOf('m')!.machine.shared, isFalse);
      expect(rig.app.isSharedMachine('m'), isFalse);
      expect([for (final m in rig.app.sharedMachines) m.machineId], ['om']);
      expect(listed(rig.app), ['m/a', 'om/x']);
    },
  );

  test('a shares read that lands before the account\'s own list gives way to it', () async {
    final rig = viewerApp();
    addTearDown(rig.app.dispose);
    final own = Completer<List<Machine>>();
    rig.api.onMachines = () => own.future;
    rig.api.onShares = () async => [annMac(machineId: 'm')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();

    final boot = rig.app.bootstrap();
    await settle();
    // Nothing tells the account's machines from another's before its own list.
    expect(rig.app.sharesSettled, isTrue);
    expect(rig.app.isSharedMachine('m'), isFalse);
    expect(rig.app.sharedMachines, isEmpty);
    own.complete([remoteMachine('m')]);
    await boot;
    await settle();

    expect(rig.app.stateOf('m')!.machine.shared, isFalse);
    expect(rig.app.isSharedMachine('m'), isFalse);
    expect(rig.app.sharedMachines, isEmpty);
    expect(listed(rig.app), ['m/a']);
  });

  test(
    'a harness_shares push reads the shares again; another push does not',
    () async {
      final backend = _Backend();
      final rig = viewerApp();
      addTearDown(rig.app.dispose);
      rig.app.api = backend.client();
      rig.conn('m').answers['agents_list'] = (_) => {
        'agents': [agentJson('a')],
      };
      rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
      await rig.app.bootstrap();
      await settle();
      rig.app.handleAppPaused();
      expect(backend.sharesGets, 1);
      expect(listed(rig.app), ['m/a', 'om/x']);

      await push(rig, 'm', 'machines_changed', {'reason': 'harness_shares'});
      await settle();
      expect(backend.sharesGets, 2);

      await push(rig, 'm', 'machines_changed', {'reason': 'machines'});
      await settle();
      expect(backend.sharesGets, 2);
    },
  );

  test('sign-out forgets shared machines; a read answering after it changes nothing', () async {
    final rig = await signedIn();
    addTearDown(rig.app.dispose);
    expect(rig.app.stateOf('om'), isNotNull);
    final answering = Completer<List<Machine>>();
    rig.api.onShares = () => answering.future;
    unawaited(rig.app.refreshMachines());
    await settle();

    await rig.app.logout();
    await settle();

    expect(rig.app.stateOf('om'), isNull);
    expect(rig.app.sharedMachines, isEmpty);
    expect(listed(rig.app), isEmpty);

    answering.complete([annMac()]);
    await settle();

    expect(rig.app.stateOf('om'), isNull);
    expect(rig.app.sharedMachines, isEmpty);
    expect(listed(rig.app), isEmpty);
  });

  test(
    'the next sign-in reads its own shares, never the last account\'s',
    () async {
      final backend = _Backend();
      final rig = viewerApp();
      addTearDown(rig.app.dispose);
      rig.app.api = backend.client();
      await rig.app.bootstrap();
      await settle();
      rig.app.handleAppPaused();
      expect(rig.app.stateOf('om'), isNotNull);

      await rig.app.logout();
      await settle();
      // Another account, with nothing shared with it, signs in a minute later.
      backend.shares = const [];
      backend.now = backend.now.add(const Duration(minutes: 1));
      await rig.app.signInWithCode(email: 'kim@example.com', code: '1234');
      await settle();
      rig.app.handleAppPaused();

      expect(backend.sharesGets, 2);
      expect(rig.app.stateOf('om'), isNull);
      expect(rig.app.sharedMachines, isEmpty);
    },
  );

  test(
    'a slow shares read never holds back the account\'s own machines',
    () async {
      final never = Completer<List<Machine>>();
      final rig = await signedIn(shares: () => never.future);
      addTearDown(rig.app.dispose);

      expect(rig.api.sharesFetches, 1);
      expect(rig.app.machinesAnswered, isTrue);
      expect(listed(rig.app), ['m/a']);
      expect(rig.app.sharesSettled, isFalse);
    },
  );

  test('sharesSettled: false until the first read ends, true after an answer or a failure', () async {
    final answer = Completer<List<Machine>>();
    final rig = await signedIn(shares: () => answer.future);
    addTearDown(rig.app.dispose);
    expect(rig.app.sharesSettled, isFalse);

    answer.complete([annMac()]);
    await settle();
    expect(rig.app.sharesSettled, isTrue);

    await rig.app.logout();
    await settle();
    expect(rig.app.sharesSettled, isFalse);

    final failing = await signedIn(
      shares: () async => throw ApiException('Unavailable', status: 503),
    );
    addTearDown(failing.app.dispose);
    expect(failing.app.sharesSettled, isTrue);
    expect(failing.app.sharedMachines, isEmpty);
    expect(listed(failing.app), ['m/a']);
  });
}

class _Tokens implements AccessTokenSource {
  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async =>
      'synthetic-token';
}

/// The backend's routes answered in-process behind the real API client, under a clock the test
/// moves: Pat's `m`, and Ann's `om` sharing `x` until [shares] says otherwise. A path with no answer
/// answers empty.
class _Backend implements HttpClientAdapter {
  DateTime now = DateTime.utc(2026, 12, 17, 9);
  List<Map<String, Object?>> shares = const [
    {
      'machineId': 'om',
      'name': 'Ann Mac',
      'authMode': 'remote',
      'status': 'running',
      'shared': true,
      'ownerName': 'Ann',
      'shares': [
        {
          'id': '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
          'agentId': 'x',
          'name': 'Fix login',
          'engine': 'claude',
          'expiresAt': '2027-01-15T00:00:00.000Z',
          'permission': 'write',
        },
      ],
    },
  ];
  final List<String> paths = [];

  int get sharesGets =>
      paths.where((path) => path == '/api/harness-shares').length;

  ApiClient client() => ApiClient(
    config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
    session: AuthSession(storage: MemoryKeyValueStore()),
    auth: _Tokens(),
    httpClientAdapter: this,
    clock: () => now,
  );

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
    final path = options.uri.path;
    paths.add(path);
    final Object data = switch (path) {
      '/api/auth/me' => {
        'user': {'id': 'u1', 'email': 'pat@example.com', 'name': 'Pat'},
      },
      '/api/machines' => {
        'machines': [
          {
            'machineId': 'm',
            'authMode': 'remote',
            'name': 'Pat Mac',
            'status': 'online',
          },
        ],
      },
      '/api/harness-shares' => {'machines': shares},
      _ => <String, Object?>{},
    };
    return ResponseBody.fromString(
      jsonEncode({'success': true, 'data': data}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
