import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/agent_activity.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/harness_activity.dart';
import 'package:harness/state/harness_sessions.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

/// The harnesses working now, as the tabs read them: a processing session
/// whose live activity reads working.
List<HarnessSession> workingSessions(AppNotifier app) => [
  for (final session in harnessSessions(app))
    if (session.working &&
        harnessActivity(app, session.machineId, session.agent.id) ==
            HarnessActivity.working)
      session,
];

const row = {
  'id': 'a0',
  'sessionId': 's',
  'name': 'cmd p',
  'engine': 'codex',
  'terminal': {'available': true},
};
Map<String, Object> evidence(
  String state,
  int revision, {
  String epoch = 'daemon',
  int ms = 1000,
}) => {
  'state': state,
  'epoch': epoch,
  'revision': revision,
  'validForMs': state == 'working' ? ms : 0,
};
Future<void> sync(AppNotifier app, [Map<String, Object>? activity]) =>
    app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {
        'agent': {...row, if (activity != null) 'activity': activity},
      },
    });
Future<void> frame(
  AppNotifier app,
  String type, {
  Map<String, Object>? activity,
  bool replay = false,
  String session = 's',
}) => app.handleMachineEventForTest('m', {
  'type': type,
  'replay': replay,
  'payload': {
    'agentId': 'a0',
    'sessionId': session,
    if (activity != null) 'activity': activity,
  },
});

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('duplicate packets and snapshots never extend a working lease', (
    tester,
  ) async {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    app.rememberOpenedHarness('m', 'a0');
    final working = evidence('working', 1);
    await sync(app, working);
    expect(workingSessions(app), hasLength(1));
    await tester.pump(const Duration(milliseconds: 600));
    await frame(app, 'turn_heartbeat', activity: working);
    await sync(app, working);
    await tester.pump(const Duration(milliseconds: 401));
    expect(workingSessions(app), isEmpty);
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.unknown);
    expect(app.stateOf('m')!.agents.first.terminalAvailable, isTrue);
    expect(app.agentUnread.kindFor('m', 'a0'), isNull);
    await frame(app, 'agent_activity', activity: evidence('working', 2));
    expect(workingSessions(app), hasLength(1));
    await tester.pump(const Duration(seconds: 2));
  });
  testWidgets(
    'legacy daemon heartbeats cannot keep an abandoned transcript working',
    (tester) async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      await sync(app);
      await frame(app, 'turn_started', replay: true);
      expect(app.agentIsProcessing('m', 'a0'), isFalse);
      await frame(app, 'turn_heartbeat');
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(seconds: 5));
        await frame(app, 'turn_heartbeat');
      }
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.unknown);
      await frame(app, 'text_delta');
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.working);
      await frame(app, 'turn_ended');
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.idle);
      await tester.pump(const Duration(milliseconds: 100));
    },
  );
  test(
    'replay, old daemon epochs and late ends cannot overwrite new work',
    () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      await sync(app, evidence('unknown', 10));
      await frame(
        app,
        'turn_started',
        replay: true,
        activity: evidence('unknown', 11),
      );
      expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.unknown);
      await frame(app, 'turn_started', activity: evidence('working', 12));
      await frame(app, 'turn_ended', activity: evidence('idle', 9));
      expect(app.agentIsProcessing('m', 'a0'), isTrue);
      await sync(app, evidence('idle', 1, epoch: 'restarted'));
      await frame(app, 'turn_heartbeat', activity: evidence('working', 999));
      expect(app.agentIsProcessing('m', 'a0'), isFalse);
      await frame(
        app,
        'turn_started',
        activity: evidence('working', 2, epoch: 'restarted'),
      );
      expect(app.agentIsProcessing('m', 'a0'), isTrue);
      await frame(
        app,
        'agent_activity',
        session: 'old-session',
        activity: evidence('idle', 3, epoch: 'restarted'),
      );
      expect(app.agentIsProcessing('m', 'a0'), isTrue);
    },
  );
  test(
    'a delayed snapshot cannot restore the conversation it replaced',
    () async {
      final app = createApp(connected: true);
      addTearDown(app.dispose);
      await sync(app, evidence('working', 1));
      await app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'payload': {
          'agent': {
            ...row,
            'sessionId': 'replacement',
            'activity': evidence('idle', 2),
          },
        },
      });
      await sync(app, evidence('working', 1));
      expect(
        app
            .stateOf('m')!
            .agents
            .firstWhere((agent) => agent.id == 'a0')
            .sessionId,
        'replacement',
      );
      expect(app.agentIsProcessing('m', 'a0'), isFalse);
    },
  );
  test('malformed evidence is ignored and excessive leases are bounded', () {
    expect(
      AgentActivity.fromJson({
        'state': 'working',
        'epoch': 'e',
        'revision': 1,
        'validForMs': double.infinity,
      }),
      isNull,
    );
    expect(
      AgentActivity.fromJson(evidence('working', 1, ms: 999999))!.validForMs,
      30000,
    );
    expect(
      AgentActivity.fromJson({...evidence('idle', 1), 'state': 'mystery'}),
      isNull,
    );
  });
  // #6170: as the computer sends them: a failed end says `error: true`, beside
  // `aborted` for the engines whose failure is aborted too (no recap follows);
  // a stopped one says `aborted` alone.
  test('a turn that ended in an error reads Failed until the next one, aborted '
      'or not; a turn the person stopped, a replayed end and a helper\'s do not '
      'change it (#6170)', () async {
    final app = createApp(connected: true);
    addTearDown(app.dispose);
    await sync(app);
    Future<void> ended(
      Map<String, Object> how, {
      bool replay = false,
      bool subagent = false,
    }) => app.handleMachineEventForTest('m', {
      'type': 'turn_ended',
      if (replay) 'replay': true,
      if (subagent) 'subagent': true,
      'payload': {'agentId': 'a0', 'sessionId': 's', ...how},
    });
    await frame(app, 'turn_started');
    await ended({'error': true});
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
    // A replayed end and a helper's say nothing of this turn.
    await ended(const {}, replay: true);
    await ended(const {}, subagent: true);
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
    await frame(app, 'turn_started');
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.working);
    await ended({'aborted': true, 'error': true});
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
    await frame(app, 'turn_started');
    await ended({'aborted': true});
    expect(harnessActivity(app, 'm', 'a0'), isNot(HarnessActivity.failed));
    // A replayed failure is not news.
    await ended({'error': true}, replay: true);
    expect(harnessActivity(app, 'm', 'a0'), isNot(HarnessActivity.failed));
  });

  // #6170: a window that was away reads the computer's list as one that was
  // there read the turn's end; a list asked before a turn's live end does not
  // undo it.
  test('the list\'s word on the last turn: Failed from it, gone without it, '
      'and a live end since it was asked wins', () async {
    final machine = _ListingMachine();
    final app = createApp(connectionForTest: (_) => machine, connected: true);
    addTearDown(app.dispose);
    await sync(app);
    machine.rows = [
      {...row, 'lastTurn': 'failed'},
    ];
    await app.syncAgentsIfChangedForTest('m');
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
    machine.rows = [row];
    await app.syncAgentsIfChangedForTest('m');
    expect(harnessActivity(app, 'm', 'a0'), isNot(HarnessActivity.failed));
    // Asked, then the turn fails live before the answer: the answer is older.
    final answer = Completer<void>();
    machine.held = answer.future;
    final reading = app.syncAgentsIfChangedForTest('m');
    await frame(app, 'turn_started');
    await app.handleMachineEventForTest('m', {
      'type': 'turn_ended',
      'payload': {'agentId': 'a0', 'sessionId': 's', 'error': true},
    });
    answer.complete();
    await reading;
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
  });

  // Another agent's turn while the list is asked says nothing of this one's.
  test('the list\'s word on one agent stands over another\'s turn while it '
      'was asked (#6170)', () async {
    final machine = _ListingMachine();
    final app = createApp(connectionForTest: (_) => machine, connected: true);
    addTearDown(app.dispose);
    final other = <String, Object>{
      ...row,
      'id': 'a1',
      'sessionId': 's1',
      'name': 'other',
    };
    await sync(app);
    await app.handleMachineEventForTest('m', {
      'type': 'agent_synced',
      'payload': {'agent': other},
    });
    machine.rows = [
      {...row, 'lastTurn': 'failed'},
      other,
    ];
    final answer = Completer<void>();
    machine.held = answer.future;
    final reading = app.syncAgentsIfChangedForTest('m');
    for (final type in ['turn_started', 'turn_ended']) {
      await app.handleMachineEventForTest('m', {
        'type': type,
        'payload': {'agentId': 'a1', 'sessionId': 's1'},
      });
    }
    answer.complete();
    await reading;
    expect(harnessActivity(app, 'm', 'a0'), HarnessActivity.failed);
  });
}

/// The computer as it answers its list: [rows], once [held] is done.
class _ListingMachine extends WsConn {
  _ListingMachine()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  List<Map<String, Object>> rows = [row];
  Future<void>? held;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<void> connect() async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'agents_list') return {};
    await held;
    return {'agents': rows};
  }
}
