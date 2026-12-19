/// An agent at its usage limit asks its owner what to do (#5661): one entry in Needs you and one alert for each stop,
/// gone on every window once it is answered, wherever that was.
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/core/models.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/notification_inbox.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

typedef _Json = Map<String, dynamic>;

/// What this computer's daemon is told, and what it answers a tap.
class _Daemon extends WsConn {
  _Daemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
        transportKind: WsTransportKind.localPlaintext,
        localWsUri: Uri.parse('ws://127.0.0.1:1/ws'),
      );

  final sent = <(String, _Json)>[];

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => type == 'accounts_switch'
      ? throw WsRequestFailure(
          responseType: '${type}_result',
          code: 'STALE_STOP',
        )
      : const {};

  @override
  Future<bool> sendTerminalFrame(String type, _Json payload) async {
    sent.add((type, payload));
    return true;
  }
}

class _Window {
  _Window({WsConn? daemon}) {
    app = createApp(
      connectionForTest: daemon == null ? null : (_) => daemon,
      connected: daemon != null,
      agents: 3,
    )..watchedAgents = () => const [];
    if (daemon != null) app.adoptPoolConnectionForTest('m', daemon);
    addTearDown(app.dispose);
    app.agentUnread.addListener(() {
      final token = app.agentUnread.readTokenFor('m', 'a1');
      if (token != null) _alerts.add(token);
    });
  }

  late final AppNotifier app;
  final _alerts = <String>{};

  /// How often `a1` alerted the person.
  int get alerts => _alerts.length;

  List<(String, AlertKind)> get inbox => [
    for (final each in notificationInbox(app)) (each.agentId, each.kind),
  ];

  Future<void> account(_Json? state, {String engine = 'claude'}) =>
      app.handleEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            'id': 'a1',
            'name': 'Builder',
            'engine': engine,
            'terminal': {'available': true},
            'accountState': ?state,
          },
        },
      });

  Future<void> question(String id) => app.handleEventForTest('m', {
    'type': 'commander_question',
    'agentId': 'a1',
    'payload': {
      'requestId': id,
      'questions': [
        {
          'key': 'k',
          'q': 'What do you want to do?',
          'options': ['Stop and wait', 'Upgrade'],
        },
      ],
    },
  });

  Future<void> closed(String id) => app.handleEventForTest('m', {
    'type': 'commander_question_close',
    'agentId': 'a1',
    'payload': {'requestId': id},
  });
}

const _choice = <String, dynamic>{
  'show': 'choice',
  'stop': 'stop-1',
  'from': 'default',
  'to': 'work',
};
const _entry = [('a1', AlertKind.needsYou)];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('a stop is one entry and one alert, however often it is told', () async {
    final w = _Window();
    await w.account(_choice);
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
    expect(notificationInbox(w.app).single.label, 'Needs input');
    await w.account(_choice);
    await w.account({..._choice, 'commands': 2});
    await w.account({..._choice, 'show': 'none'});
    await w.account({..._choice, 'show': 'refused', 'why': 'draft'});
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
    await w.account({..._choice, 'stop': 'stop-2'});
    expect(w.inbox, _entry);
    expect(w.alerts, 2);
  });

  test('it is gone on every window once it was answered on one', () async {
    for (final next in <_Json?>[
      null,
      {..._choice, 'show': 'waiting'},
      {..._choice, 'show': 'moving'},
      {..._choice, 'show': 'moved'},
    ]) {
      final windows = [_Window(), _Window()];
      for (final w in windows) {
        await w.account(_choice);
        expect(w.inbox, _entry);
        await w.account(next);
        expect(w.inbox, isEmpty, reason: '$next');
        expect(w.app.agentUnread.count, 0);
      }
    }
  });

  test('what needs no answer is no entry', () async {
    final w = _Window();
    for (final state in <_Json>[
      {'show': 'waiting', 'to': 'work'},
      {'show': 'moving', 'to': 'work'},
      {'show': 'moved', 'to': 'work', 'stop': 'stop-1'},
      {'show': 'refused', 'why': 'busy'},
      {'show': 'refused', 'why': 'stopped', 'stop': 'stop-1'},
      {'show': 'postponed', 'stop': 'stop-1'},
    ]) {
      await w.account(state);
      expect(w.inbox, isEmpty, reason: '$state');
    }
    expect(w.alerts, 0);
  });

  test('a switch that was not made asks again, with no second alert', () async {
    final w = _Window();
    await w.account(_choice);
    w.app.readAgentNotification('m', 'a1');
    expect(w.inbox, isEmpty);
    await w.account({..._choice, 'show': 'moving'});
    await w.account({..._choice, 'show': 'refused', 'why': 'went_back'});
    expect(w.inbox, _entry);
    expect(w.alerts, 1);
  });

  test(
    'one that was opened stays read, also when its service comes back',
    () async {
      final w = _Window();
      await w.account(_choice);
      w.app.readAgentNotification('m', 'a1');
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      await w.account(null);
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    },
  );

  test('a dropped connection takes nothing away', () async {
    final w = _Window();
    await w.account(_choice);
    w.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
    expect(w.inbox, _entry);
  });

  group('with the engine\'s own question about the same limit', () {
    test('whichever comes first, it is one entry and one alert', () async {
      for (final stopFirst in [true, false]) {
        final w = _Window();
        if (stopFirst) await w.account(_choice);
        await w.question('q');
        await w.account(_choice);
        expect(w.inbox, _entry);
        expect(w.alerts, 1);
        // Closed in the terminal: the stop has still no answer.
        await w.closed('q');
        expect(w.inbox, _entry);
        await w.account(null);
        expect(w.inbox, isEmpty);
        expect(w.app.agentUnread.count, 0);
      }
    });

    test('an answer to the stop is one to it as well', () async {
      final w = _Window();
      await w.question('q');
      await w.account(_choice);
      await w.account(null);
      expect(w.inbox, isEmpty);
      expect(w.app.questionFor('m', 'a1'), isNotNull);
      await w.closed('q');
      await w.question('another');
      expect(w.inbox, _entry);
      expect(w.alerts, 2);
    });

    test('opened, neither comes back', () async {
      final w = _Window();
      await w.account(_choice);
      w.app.readAgentNotification('m', 'a1');
      await w.question('q');
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    });
  });

  test('a Codex agent asks as well, with no word of a switch', () async {
    final rows = <Object>[];
    for (final engine in ['codex', 'claude']) {
      final w = _Window();
      await w.account(_choice, engine: engine);
      expect(w.inbox, _entry);
      expect(w.alerts, 1);
      final row = notificationInbox(w.app).single;
      rows.add((row.title, row.detail, row.label));
      expect('${rows.last}', isNot(contains('witch')));
      await w.account(null, engine: engine);
      expect(w.inbox, isEmpty);
    }
    expect(rows.first, rows.last);
  });

  test('an agent of someone else\'s is nothing for this person', () async {
    final w = _Window();
    w.app.machineStates['m']!.machine = const Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      machineShare: MachineShare(
        ownerName: 'Grace',
        ownerEmail: 'grace@example.invalid',
        via: 'email',
        added: true,
      ),
    );
    await w.account(_choice);
    expect(w.inbox, isEmpty);
    expect(w.alerts, 0);
  });

  test(
    'a tap that finds the limit over takes the entry with the line',
    () async {
      final w = _Window(daemon: _Daemon());
      await w.account(_choice);
      expect(w.inbox, _entry);
      final accounts = w.app.accounts;
      await accounts.answer(accounts.choice('m', 'a1')!, SwitchTap.wait);
      expect(w.inbox, isEmpty);
      await w.account(_choice);
      expect(w.inbox, isEmpty);
      expect(w.alerts, 1);
    },
  );

  test(
    'the dial has the choice from its own service, not from this window',
    () async {
      final daemon = _Daemon();
      final w = _Window(daemon: daemon);
      await w.account(_choice);
      await pumpEventQueue();
      List<Object?> told() =>
          daemon.sent.lastWhere((each) => each.$1 == 'app_unread').$2['items']
              as List;
      expect(told(), isEmpty);
      await w.question('q');
      w.app.agentUnread.mark('m', 'a2', AlertKind.done, fresh: true);
      await pumpEventQueue();
      expect(
        [for (final each in told()) (each as Map)['agentId']],
        ['a2', 'a1'],
      );
    },
  );
}
