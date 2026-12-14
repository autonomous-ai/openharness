import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

/// One gesture on the app takes back every stream another client took from
/// it — and nothing else: a pane that is fine, one that closed on its own, a
/// shared read-only view, or one the daemon would refuse are all left alone.
/// Nor a pane a guest of a shared harness holds: that one waits for a person
/// to press Take control on it (#5035).
void main() {
  late AppNotifier app;
  final sent = <String, List<String>>{};
  final payloads = <String, List<Map<String, dynamic>>>{};

  TerminalSession session(
    String id, {
    String machineId = 'm',
    TerminalSessionStatus status = TerminalSessionStatus.takenOver,
    bool readOnly = false,
  }) {
    sent[id] = [];
    payloads[id] = [];
    return TerminalSession(
      machineId: machineId,
      agentId: id,
      agentName: 'Session $id',
      engineId: 'codex',
      readOnly: readOnly,
      send: (type, payload) async {
        sent[id]!.add(type);
        payloads[id]!.add(payload);
        return true;
      },
      sendBinary: (_) async => true,
    )..status = status;
  }

  List<String> opens(String id) =>
      sent[id]!.where((t) => t == 'terminal_open').toList();

  setUp(() {
    sent.clear();
    payloads.clear();
    app = createApp();
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true;
  });

  tearDown(() => app.dispose());

  test(
    'reopens every taken-over pane the daemon would accept, and only those',
    () async {
      app.adoptSessionForTest(session('a0'));
      app.adoptSessionForTest(
        session('a1', status: TerminalSessionStatus.controlling),
      );
      // closed/error are the auto-reattach's business, not a person's return.
      app.adoptSessionForTest(
        session('a2', status: TerminalSessionStatus.closed),
      );
      app.adoptSessionForTest(session('a3', readOnly: true));

      await app.retakeTakenOverPanes();

      expect(opens('a0'), ['terminal_open']);
      expect(opens('a1'), isEmpty);
      expect(opens('a2'), isEmpty);
      expect(opens('a3'), isEmpty);
      expect(
        app.paneOfAgent('m', 'a0')!.session!.status,
        TerminalSessionStatus.opening,
      );

      // Already opening: a second gesture sends nothing more.
      await app.retakeTakenOverPanes();
      expect(opens('a0'), ['terminal_open']);
    },
  );

  // A tab behind this one is not what the person is looking at, and taking its
  // terminal too is how two Macs on two different tabs ended up fighting over
  // terminals neither had on screen. Switching to that tab is its own gesture.
  test('a pane behind another tab is left where it is', () async {
    app.adoptSessionForTest(session('a0'));
    app.newSwarm();
    app.adoptSessionForTest(session('a1'));
    expect(app.activeSwarm.panes.map((p) => p.agentId), ['a1']);

    await app.retakeTakenOverPanes();
    expect(opens('a1'), ['terminal_open'], reason: 'the tab being looked at');
    expect(
      opens('a0'),
      isEmpty,
      reason: 'the tab behind it is somebody else\'s',
    );
  });

  test('a pane the daemon would refuse keeps its band', () async {
    const offline = Machine(
      machineId: 'm2',
      authMode: MachineAuthMode.remote,
      name: 'Away',
    );
    app.machines = [...app.machines, offline];
    app.machineStates['m2'] = MachineState(offline)
      ..nodeOnline = false
      ..terminalCapabilityAvailable = true
      ..agents = const [
        Agent(
          id: 'b0',
          name: 'Away agent',
          engine: 'codex',
          terminalAvailable: true,
        ),
      ];
    app.adoptSessionForTest(session('b0', machineId: 'm2'));
    app.adoptSessionForTest(session('a0'));

    await app.retakeTakenOverPanes();
    expect(opens('a0'), ['terminal_open']);
    expect(opens('b0'), isEmpty);
    expect(
      app.paneOfAgent('m2', 'b0')!.session!.status,
      TerminalSessionStatus.takenOver,
    );
  });

  test('leaves a guest-held pane to its band', () async {
    const guest = TerminalClientDescriptor(kind: 'guest', name: 'Dana');
    const desktop = TerminalClientDescriptor(
      kind: 'desktop',
      name: 'MacBook Pro',
    );
    app.adoptSessionForTest(session('a0')..takenOverBy = desktop);
    app.adoptSessionForTest(session('a1')..takenOverBy = guest);
    app.adoptSessionForTest(
      session('a2', status: TerminalSessionStatus.controlling)
        ..watching = true
        ..heldBy = guest,
    );

    await app.retakeTakenOverPanes();
    expect(opens('a0'), ['terminal_open'], reason: 'another Mac took it');
    expect(opens('a1'), isEmpty, reason: 'a guest took it');
    expect(opens('a2'), isEmpty, reason: 'it watches a guest');

    // A click on the tile is not a person asking for a guest's terminal.
    await app.selectAgent('m', 'a1');
    await app.selectAgent('m', 'a2');
    expect(opens('a1'), isEmpty);
    expect(opens('a2'), isEmpty);

    // Take control is.
    await app.selectAgent('m', 'a1', takeControl: true);
    await app.selectAgent('m', 'a2', takeControl: true);
    expect(payloads['a1']!.single['takeover'], isTrue);
    expect(payloads['a2']!.single['takeover'], isTrue);
  });

  // A stream that closed forgets who held it (#5327, the phone's #5322): a guest may hold the
  // terminal by now, and only the open a pick sends can tell. So a pick asks politely. One that
  // failed or lost its link still names its guest, and a pick leaves it to the band.
  for (final (end, endStream, opensAfterPick)
      in <(String, void Function(TerminalSession), List<String>)>[
        (
          'closed',
          (s) => s.handleFrame('terminal_closed', {
            'streamId': 's1',
            'reason': 'agent exited',
          }),
          ['terminal_open'],
        ),
        (
          'failed',
          (s) => s.handleFrame('terminal_error', {
            'streamId': 's1',
            'code': 'TERMINAL_NOT_FOUND',
          }),
          [],
        ),
        ('lost with its link', (s) => s.transportLost(), []),
      ]) {
    test('picking a pane that watched a guest, its stream $end, does not take '
        'it', () async {
      const guest = TerminalClientDescriptor(kind: 'guest', name: 'Dana');
      final watcher = session('a1', status: TerminalSessionStatus.controlling)
        ..watching = true
        ..heldBy = guest
        ..streamId = 's1'
        // A claim an open left up with no answer (its link dropped first) is
        // not carried into a pick.
        ..takeover = true;
      app.adoptSessionForTest(watcher);
      endStream(watcher);
      await pumpEventQueue();

      await app.selectAgent('m', 'a1');
      expect(opens('a1'), opensAfterPick);
      for (final open in payloads['a1']!) {
        expect(open['takeover'], isFalse);
      }
    });
  }

  // Not a guest: the person's own other Mac or phone. Picking the pane takes it back, as on the
  // phone (#5322); only a closed stream, which names no holder, is asked for politely.
  test(
    'picking a pane another of the person\'s apps took takes it back',
    () async {
      app.adoptSessionForTest(
        session('a1')
          ..takenOverBy = const TerminalClientDescriptor(
            kind: 'desktop',
            name: 'MacBook Pro',
          )
          // Its terminal_ready spent the claim of the open that first took it.
          ..takeover = false,
      );
      await app.selectAgent('m', 'a1');
      expect(opens('a1'), ['terminal_open']);
      expect(payloads['a1']!.single['takeover'], isTrue);
    },
  );

  testWidgets('keeps an owner pane watching after a guest takes it', (
    tester,
  ) async {
    final conn = _Conn();
    final owner = createApp(connectionForTest: (_) => conn);
    owner.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true;

    // The pane waits up to 2 s for its measured size before it opens.
    unawaited(owner.addAgentToSwarm('m', 'a0'));
    await tester.pump(const Duration(seconds: 3));
    final keep = owner
        .paneOfAgent('m', 'a0')!
        .session!
        .keepWatchingAfterTakeover;

    expect(
      keep?.call(const TerminalClientDescriptor(kind: 'guest', name: 'Dana')),
      isTrue,
    );
    expect(
      keep?.call(
        const TerminalClientDescriptor(kind: 'desktop', name: 'MacBook Pro'),
      ),
      isFalse,
    );
    expect(keep?.call(null), isFalse);
    // The taker alone decides: the owner's app never asks who the harness is
    // shared with.
    expect(conn.requests.where((t) => t.startsWith('harness_share_')), isEmpty);
    // Here, not in tearDown: its session's open watchdog must not outlive the
    // body.
    owner.dispose();
  });
}

/// A daemon that takes every frame and answers every request with nothing,
/// recording what was asked.
class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final requests = <String>[];

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    requests.add(type);
    return const {};
  }

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async => true;
}
