// A desktop build keeps no device log of its own: which devices are still new, and whether this
// computer's id is held by another key, are read from the daemon — and "seen" is written back to it.
import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/account_devices.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/viewer/device_log.dart' show DevLogHead;
import 'package:harness/ws/ws_conn.dart';

/// A socket that answers every request with nothing: connecting a machine loads its data, and only
/// what that does to the device notices is under test.
class _QuietConn extends WsConn {
  _QuietConn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) => Future.value({});
}

/// A socket that is up: this computer's machine is live again on it.
class _ReadyConn extends _QuietConn {
  @override
  bool get isReady => true;
}

class _DaemonApi extends ApiClient {
  _DaemonApi() : super(config: AppConfig.dev, session: AuthSession());

  Map<String, dynamic>? listing;
  Map<String, dynamic>? history;

  final dismissed =
      <({String? pub, List<String>? pubs, bool baseline, bool confirm})>[];
  final rebaselines = <({bool confirm, Map<String, Object?>? head})>[];
  Map<String, dynamic>? rebaselineAnswer;

  /// When set, each read waits on the next of these, so reads can be made to answer out of order.
  List<Completer<Map<String, dynamic>?>>? held;

  int reads = 0;

  @override
  Future<Map<String, dynamic>?> daemonDevices() async {
    reads++;
    if (held case final queue?) {
      final gate = Completer<Map<String, dynamic>?>();
      queue.add(gate);
      return gate.future;
    }
    return listing;
  }

  @override
  Future<bool> daemonDismissDevices({
    String? pub,
    List<String>? pubs,
    bool baseline = false,
    bool confirm = false,
  }) async {
    dismissed.add((pub: pub, pubs: pubs, baseline: baseline, confirm: confirm));
    if (!baseline && listing?['pending'] is List) {
      listing!['pending'] = [
        for (final p in listing!['pending'] as List)
          if (pub != p && !(pubs?.contains(p) ?? false)) p,
      ];
      // The daemon clears a departed key the same way it clears a pending one.
      if (listing!['departed'] is List) {
        listing!['departed'] = [
          for (final d in listing!['departed'] as List)
            if (d is Map &&
                pub != d['pub'] &&
                !(pubs?.contains(d['pub']) ?? false))
              d,
        ];
      }
    }
    return true;
  }

  @override
  Future<Map<String, dynamic>?> daemonRebaselineDevices({
    required bool confirm,
    Map<String, Object?>? head,
  }) async {
    rebaselines.add((confirm: confirm, head: head));
    return rebaselineAnswer;
  }

  @override
  Future<Map<String, dynamic>?> daemonDeviceHistory() async => history;
}

Map<String, Object?> _member(
  String pub,
  int seq, {
  String kind = 'viewer',
  bool self = false,
  bool suspended = false,
}) => {
  'pub': pub,
  'label': pub.toUpperCase(),
  'kind': kind,
  'machineId': '',
  'addedAt': 1000 + seq,
  'fingerprint': 'FP$seq',
  'self': self,
  'seq': seq,
  'suspended': suspended,
};

const _machine = Machine(
  machineId: 'm',
  authMode: MachineAuthMode.remote,
  name: 'Mac',
);

void main() {
  late AppNotifier app;
  late _DaemonApi api;

  setUp(() {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => _QuietConn(),
    );
    api = _DaemonApi();
    app.api = api;
    app.machines = [_machine];
    app.machineStates['m'] = MachineState(_machine);
    app.ownDaemonMachineIdForTest('m');
  });
  tearDown(() => app.dispose());

  Future<void> frame(String type) => app.handleEventForTest('m', {
    'type': type,
    'payload': <String, dynamic>{},
  });

  test('the link to this computer’s own daemon coming back reads the devices again; another machine’s does not', () async {
    const other = Machine(
      machineId: 'other',
      authMode: MachineAuthMode.remote,
      name: 'Box',
    );
    app.machines = [_machine, other];
    app.machineStates['other'] = MachineState(other);
    api.listing = {
      'members': [_member('me', 1, self: true)],
      'registerError': 'TOO_MANY',
    };
    final before = app.devicesRevision;
    app.onMachineConnectedForTest('other');
    await pumpEventQueue();
    expect((api.reads, app.devicesRevision), (0, before));
    app.onMachineConnectedForTest('m');
    await pumpEventQueue();
    expect(app.devicesRevision, greaterThan(before));
    expect(app.deviceListTooMany, isTrue);
  });

  test('this computer healed from "offline" by a live local socket reads them again too', () async {
    app.dispose();
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => _ReadyConn(),
    );
    app.api = api;
    app.machines = [_machine];
    app.machineStates['m'] = MachineState(_machine)
      ..localOnly = true
      ..nodeOnline = false
      ..localEndpoint = null;
    app.ownDaemonMachineIdForTest('m');
    api.listing = {
      'members': [_member('me', 1, self: true)],
      'registerError': 'TOO_MANY',
    };
    final before = app.devicesRevision;
    await frame('test_unrelated_frame');
    await pumpEventQueue();
    expect(app.machineStates['m']!.nodeOnline, isTrue);
    expect(app.devicesRevision, greaterThan(before));
    expect(app.deviceListTooMany, isTrue);
  });

  test(
    'only the newest read counts, and none from before a sign-out',
    () async {
      final full = {
        'members': [_member('me', 1, self: true)],
        'registerError': 'TOO_MANY',
      };
      final fine = {
        'members': [_member('me', 1, self: true)],
      };
      final held = api.held = [];
      await frame('device_keys_changed');
      await frame('device_keys_changed');
      held[1].complete(full);
      await pumpEventQueue();
      held[0].complete(fine);
      await pumpEventQueue();
      expect(app.deviceListTooMany, isTrue);

      await frame('device_keys_changed');
      app.clearDeviceNoticeStateForTest();
      held[2].complete(full);
      await pumpEventQueue();
      expect(app.deviceListTooMany, isFalse);
    },
  );

  test('a daemon without pending counts as read: the recovery tick does not ask again', () async {
    api.listing = {
      'members': [_member('me', 1, self: true)],
    };
    expect(app.deviceListStateReadForTest, isFalse);
    await frame('device_keys_changed');
    await Future<void>.delayed(Duration.zero);
    expect(app.deviceListStateReadForTest, isTrue);
  });

  test(
    'a daemon that cannot answer leaves the boot read to be tried again',
    () async {
      api.listing = null;
      await frame('device_keys_changed');
      await Future<void>.delayed(Duration.zero);
      expect(app.deviceListStateReadForTest, isFalse);
    },
  );

  test('It’s mine tells the other devices; only where a suspension is shown does it lift one (single pub)', () async {
    api.listing = {
      'members': [_member('me', 1, self: true), _member('a', 3)],
      'pending': ['a'],
    };
    await frame('device_keys_changed');
    await Future<void>.delayed(Duration.zero);
    app.dismissNewDevice('a', liftSuspension: true);
    await Future<void>.delayed(Duration.zero);
    await app.dismissNewDevice('a');
    expect(api.dismissed.first, (
      pub: 'a',
      pubs: null,
      baseline: false,
      confirm: true,
    ));
    expect(api.dismissed.last.pub, isNull);
    expect(api.dismissed.last.pubs, ['a']);
    expect(api.dismissed.last.confirm, isTrue);
  });

  test('"Got it" on the baseline panel is written to the daemon', () async {
    await app.seeDeviceBaseline();
    expect(api.dismissed.single, (
      pub: null,
      pubs: null,
      baseline: true,
      confirm: false,
    ));
    expect(app.baselineSeenLocally, isTrue);
  });

  test('the baseline panel lists what the daemon says, not what seq <= joinedSeq would', () async {
    final raw = {
      'members': [
        _member('me', 1, self: true),
        _member('a', 2),
        _member('b', 5),
      ],
      'pending': <String>[],
      'joinedSeq': 3,
      'baseline': ['b'],
    };
    expect(AccountDevices.fromDaemon(raw)!.baseline.map((d) => d.pub), ['b']);
    raw.remove('baseline');
    expect(AccountDevices.fromDaemon(raw)!.baseline.map((d) => d.pub), ['a']);
  });

  test('Trust again hands the previewed head to the confirm; a changed list is reported, not applied', () async {
    api.rebaselineAnswer = {
      'head': {'seq': 7, 'hash': 'h7'},
      'added': <Object?>[],
      'removed': <Object?>[],
    };
    final preview = (await app.rebaselineDevices(confirm: false))!;
    expect(preview.head?.seq, 7);
    api.rebaselineAnswer = {'error': 'LOG_CHANGED'};
    final before = app.devicesRevision;
    final done = await app.rebaselineDevices(confirm: true, head: preview.head);
    expect(api.rebaselines.last.head, {'seq': 7, 'hash': 'h7'});
    expect(done?.logChanged, isTrue);
    expect(app.devicesRevision, before);
  });

  test('the daemon\'s 409 says which refusal it is: OTHER_ACCOUNT, else LOG_CHANGED', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    var answer = '{"error":"OTHER_ACCOUNT"}';
    server.listen((req) async {
      await req.drain<void>();
      req.response
        ..statusCode = 409
        ..headers.contentType = ContentType.json
        ..write(answer);
      await req.response.close();
    });
    final client = ApiClient(
      config: AppConfig(
        apiBaseUrl: 'http://127.0.0.1:1',
        localCliBaseUrl: 'http://127.0.0.1:${server.port}',
      ),
      session: AuthSession(),
    );
    expect(await client.daemonRebaselineDevices(confirm: false), {
      'error': 'OTHER_ACCOUNT',
    });
    answer = '{"error":"LOG_CHANGED"}';
    expect(
      await client.daemonRebaselineDevices(
        confirm: true,
        head: {'seq': 1, 'hash': 'h'},
      ),
      {'error': 'LOG_CHANGED'},
    );
    answer = '{}';
    expect(await client.daemonRebaselineDevices(confirm: true), {
      'error': 'LOG_CHANGED',
    });
  });

  test('Trust again on another account\'s list (OTHER_ACCOUNT) is reported, not applied', () async {
    api.rebaselineAnswer = {'error': 'OTHER_ACCOUNT'};
    final before = app.devicesRevision;
    final preview = (await app.rebaselineDevices(confirm: false))!;
    expect([preview.otherAccount, preview.logChanged], [true, false]);
    final done = (await app.rebaselineDevices(
      confirm: true,
      head: const DevLogHead(7, 'h7'),
    ))!;
    expect([done.otherAccount, done.logChanged], [true, false]);
    expect(app.devicesRevision, before);
  });

  test(
    'the history is the daemon’s; a daemon that predates it answers null',
    () async {
      expect(await app.loadDeviceHistory(), isNull);
      api.history = {
        'complete': true,
        'rows': [
          {
            'seq': 2,
            'op': 'added',
            'pub': 'p',
            'kind': 'viewer',
            'machineId': '',
            'label': 'iPad',
            'fingerprint': 'FP',
            'at': 5,
            'thisDevice': false,
            'afterJoin': true,
            'pending': true,
            'active': true,
            'whileFrozen': false,
          },
        ],
      };
      final history = (await app.loadDeviceHistory())!;
      expect(history.complete, isTrue);
      expect(history.rows.single.label, 'iPad');
    },
  );
}
