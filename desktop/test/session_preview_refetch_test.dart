import 'package:clock/clock.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

/// A machine whose `agents_list` answers [agents] and whose `agent_recent`
/// calls are recorded by agent.
class _ListConnection extends WsConn {
  _ListConnection()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  List<Map<String, dynamic>> agents = [];
  final recent = <String>[];
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'agents_list') return {'agents': agents};
    if (type == 'agent_recent') {
      recent.add(payload['agentId'] as String);
      return {'agentId': payload['agentId'], 'asks': [], 'events': []};
    }
    return {};
  }
}

Map<String, dynamic> _agent(
  String id, {
  String updatedAt = '2026-12-14T08:00:00.000Z',
  String state = 'idle',
  int revision = 1,
  String title = 'Work',
}) => {
  'id': id,
  'name': id,
  'title': title,
  'engine': 'codex',
  'sessionId': 'session-$id',
  'status': 'active',
  'updatedAt': updatedAt,
  'activity': {
    'state': state,
    'epoch': 'epoch-$id',
    'revision': revision,
    'validForMs': 0,
  },
  'terminal': {'available': true},
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  // The store asks each agent at most once a minute; every step below moves
  // the clock past that, so only the rule decides who is asked for.
  var now = DateTime.utc(2026, 12, 14, 8);
  void minutesPass() => now = now.add(const Duration(minutes: 2));

  Future<(AppNotifier, _ListConnection)> listed() async {
    final conn = _ListConnection()..agents = [_agent('a'), _agent('b')];
    final app = createApp(connected: true, connectionForTest: (_) => conn);
    app.machineStates['m']!.agents = [];
    await app.syncAgentsIfChangedForTest('m');
    await pumpEventQueue();
    // A preview nobody has read yet is read once.
    expect(conn.recent..sort(), ['a', 'b']);
    conn.recent.clear();
    return (app, conn);
  }

  test('a list read asks only for the agent whose last activity changed', () {
    return withClock(Clock(() => now), () async {
      final (app, conn) = await listed();
      addTearDown(app.dispose);
      minutesPass();
      conn.agents = [
        _agent('a', updatedAt: '2026-12-14T08:01:00.000Z'),
        _agent('b', title: 'Reviewing', revision: 2),
      ];
      await app.syncAgentsIfChangedForTest('m');
      await pumpEventQueue();
      expect(app.stateOf('m')!.agents.last.title, 'Reviewing');
      expect(conn.recent, ['a']);
    });
  });

  test('a list read asks for the agent whose turn ended', () {
    return withClock(Clock(() => now), () async {
      final (app, conn) = await listed();
      addTearDown(app.dispose);
      minutesPass();
      conn.agents = [_agent('a'), _agent('b', state: 'working', revision: 2)];
      await app.syncAgentsIfChangedForTest('m');
      await pumpEventQueue();
      expect(conn.recent, isEmpty);
      minutesPass();
      conn.agents = [_agent('a'), _agent('b', revision: 3)];
      await app.syncAgentsIfChangedForTest('m');
      await pumpEventQueue();
      expect(conn.recent, ['b']);
    });
  });

  test('agent_synced asks only when the last activity changed', () {
    return withClock(Clock(() => now), () async {
      final (app, conn) = await listed();
      addTearDown(app.dispose);
      Future<void> synced(Map<String, dynamic> agent) async {
        minutesPass();
        await app.handleMachineEventForTest('m', {
          'type': 'agent_synced',
          'payload': {'agent': agent},
        });
        await pumpEventQueue();
      }

      await synced(_agent('b', title: 'Reviewing', revision: 2));
      expect(app.stateOf('m')!.agents.last.title, 'Reviewing');
      expect(conn.recent, isEmpty);
      await synced(
        _agent(
          'b',
          title: 'Reviewing',
          revision: 2,
          updatedAt: '2026-12-14T08:03:00.000Z',
        ),
      );
      expect(conn.recent, ['b']);
    });
  });
}
