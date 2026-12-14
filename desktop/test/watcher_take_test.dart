// A take on a watcher sends its open whatever the watcher is doing (#5358).
//
// A watcher is `opening` from its `terminal_ready` until its first screen,
// and stays a watcher while it resyncs. Every gesture that takes one (Start
// with files, Take control, a click elsewhere, a tab arrival) sends its forced
// open then too, and says it sent nothing only when it did not.
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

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
  final opens = <Map<String, dynamic>>[];

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (type == 'terminal_open') opens.add(payload);
    return true;
  }
}

const _macBookPro = {'kind': 'desktop', 'name': 'MacBook Pro'};

void main() {
  late _Conn conn;

  /// Machine `m`'s daemon can open a terminal without taking it from whoever
  /// holds it.
  AppNotifier rig() {
    conn = _Conn();
    final app = createApp(connectionForTest: (_) => conn);
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true
      ..terminalNoTakeoverAvailable = true
      ..agents = [
        const Agent(id: 'a0', name: 'A0', terminalAvailable: true),
        const Agent(id: 'a1', name: 'A1', terminalAvailable: true),
      ];
    return app;
  }

  Iterable<Map<String, dynamic>> forcedOf(String agentId) => conn.opens.where(
    (open) => open['agentId'] == agentId && open['takeover'] == true,
  );

  Future<void> finish(WidgetTester tester, AppNotifier app) async {
    app.dispose();
    await tester.pump(const Duration(seconds: 20));
  }

  /// `a0` on screen, answered as a watcher of another desktop, before its
  /// first screen.
  Future<TerminalSession> watcherBeforeScreen(AppNotifier app) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a0',
      agentName: 'A0',
      engineId: 'codex',
      send: conn.sendTerminalFrame,
      sendBinary: (_) async => true,
      resyncTimeout: const Duration(hours: 1),
    );
    app.adoptSessionForTest(session);
    session.takeover = false;
    await session.open();
    await session.handleFrame('terminal_ready', {
      'requestId': conn.opens.last['requestId'],
      'protocolVersion': 3,
      'streamId': 's1',
      'agentId': 'a0',
      'readOnly': true,
      'heldBy': _macBookPro,
    });
    expect(session.status, TerminalSessionStatus.opening);
    expect(session.watching, isTrue);
    conn.opens.clear();
    return session;
  }

  TerminalBinaryFrame frame(int seq, {bool keyframe = false}) =>
      TerminalBinaryFrame(
        kind: keyframe
            ? TerminalBinaryKind.keyframe
            : TerminalBinaryKind.output,
        streamId: 's1',
        seq: seq,
        bytes: Uint8List.fromList(utf8.encode('screen')),
        compressed: false,
        cols: keyframe ? 80 : null,
        rows: keyframe ? 24 : null,
      );

  /// The same watcher, drawn, then missing a frame: it resyncs.
  Future<TerminalSession> resyncingWatcher(AppNotifier app) async {
    final session = await watcherBeforeScreen(app);
    await session.handleBinary(frame(0, keyframe: true));
    await session.handleBinary(frame(2));
    expect(session.status, TerminalSessionStatus.resyncing);
    expect(session.watching, isTrue);
    return session;
  }

  for (final (state, watcher) in [
    ('before its first screen', watcherBeforeScreen),
    ('resyncing', resyncingWatcher),
  ]) {
    testWidgets('Start with files takes a watcher ($state)', (tester) async {
      final app = rig();
      await watcher(app);

      expect(await app.takeControlOf(app.panes.single), isTrue);
      expect(forcedOf('a0'), hasLength(1));

      // Pressed again while that open is out: nothing more.
      expect(await app.takeControlOf(app.panes.single), isFalse);
      expect(forcedOf('a0'), hasLength(1));
      await finish(tester, app);
    });

    testWidgets('Take control takes a watcher ($state)', (tester) async {
      final app = rig();
      await watcher(app);

      await app.selectAgent('m', 'a0', takeControl: true);
      await tester.pump();

      expect(forcedOf('a0'), hasLength(1));
      await finish(tester, app);
    });

    testWidgets('a click elsewhere takes a watcher ($state)', (tester) async {
      final app = rig();
      await watcher(app);

      await app.retakeTakenOverPanes();
      await tester.pump();

      expect(forcedOf('a0'), hasLength(1));
      await finish(tester, app);
    });

    testWidgets('a tab arrival takes a watcher ($state)', (tester) async {
      final app = rig();
      await watcher(app);
      final tab = app.activeSwarmId;

      app.newSwarm();
      app.selectSwarm(tab);
      await tester.pump();

      expect(forcedOf('a0'), hasLength(1));
      await finish(tester, app);
    });
  }

  testWidgets(
    'Start with files on a pane that cannot attach yet says it sent nothing',
    (tester) async {
      final app = rig();
      app.stateOf('m')!.terminalCapabilityAvailable = false;
      await app.addAgentToSwarm('m', 'a0');
      final pane = app.paneOfAgent('m', 'a0')!;
      expect(pane.session, isNull);

      expect(await app.takeControlOf(pane), isFalse);
      await tester.pump();

      expect(conn.opens, isEmpty);
      await finish(tester, app);
    },
  );
}
