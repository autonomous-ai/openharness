// A watched pane a guest held, whose stream then ended (#5348).
//
// Nobody watches a stream that is gone, so nothing here knows who holds its
// terminal now: the guest, most likely. A gesture aimed elsewhere (a click in
// another pane, a tab switched to) must not take it from them.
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

/// How a watched stream ends.
enum _End { daemonCloses, linkLost, terminalFails }

const _dana = {'kind': 'guest', 'name': 'Dana'};

void main() {
  late _Conn conn;

  /// [noTakeover]: whether machine `m`'s daemon can open a terminal without
  /// taking it from whoever holds it.
  AppNotifier rig({bool noTakeover = true}) {
    conn = _Conn();
    final app = createApp(connectionForTest: (_) => conn);
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true
      ..terminalNoTakeoverAvailable = noTakeover
      ..agents = [
        const Agent(id: 'a0', name: 'A0', terminalAvailable: true),
        const Agent(id: 'a1', name: 'A1', terminalAvailable: true),
      ];
    return app;
  }

  Iterable<Map<String, dynamic>> opensOf(String agentId) =>
      conn.opens.where((open) => open['agentId'] == agentId);

  Iterable<Map<String, dynamic>> forcedOf(String agentId) =>
      opensOf(agentId).where((open) => open['takeover'] == true);

  /// The daemon answers [session]'s latest open with [streamId], and draws it.
  Future<void> answer(
    TerminalSession session,
    String streamId, [
    Map<String, dynamic> extra = const {},
  ]) async {
    await session.handleFrame('terminal_ready', {
      'requestId': opensOf(session.agentId).last['requestId'],
      'protocolVersion': 3,
      'streamId': streamId,
      'agentId': session.agentId,
      ...extra,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: streamId,
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('screen')),
        compressed: false,
        cols: 80,
        rows: 24,
      ),
    );
  }

  /// `a0` on screen, watching Dana: a guest of the shared harness took its
  /// terminal, and the pane kept showing what she does.
  Future<TerminalSession> watchingDana(AppNotifier app) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a0',
      agentName: 'A0',
      engineId: 'codex',
      send: conn.sendTerminalFrame,
      sendBinary: (_) async => true,
      resyncTimeout: const Duration(hours: 1),
    )..keepWatchingAfterTakeover = (by) => by?.kind == 'guest';
    app.adoptSessionForTest(session);
    await session.open();
    await answer(session, 's1');
    await session.handleFrame('terminal_closed', {
      'streamId': 's1',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': _dana,
    });
    await answer(session, 's2', {'readOnly': true, 'heldBy': _dana});
    expect(session.heldByGuest, isTrue);
    conn.opens.clear();
    return session;
  }

  Future<void> end(TerminalSession session, _End how) async {
    switch (how) {
      case _End.daemonCloses:
        await session.handleFrame('terminal_closed', {
          'streamId': session.streamId,
          'reason': 'tmux pane/control client closed',
        });
      case _End.linkLost:
        session.transportLost();
      case _End.terminalFails:
        await session.handleFrame('terminal_error', {
          'streamId': session.streamId,
          'code': 'TERMINAL_RUNTIME_UNAVAILABLE',
        });
    }
  }

  Future<void> finish(WidgetTester tester, AppNotifier app) async {
    app.dispose();
    // The pane-retry sweep armed by the end above falls due on a disposed
    // app, not at teardown.
    await tester.pump(const Duration(seconds: 20));
  }

  for (final how in _End.values) {
    testWidgets(
      'a click in another pane leaves a closed guest pane alone (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        await end(session, how);

        await app.retakeTakenOverPanes();
        await tester.pump();

        expect(opensOf('a0'), isEmpty);
        await finish(tester, app);
      },
    );

    testWidgets(
      'a tab arrival leaves a closed guest pane alone (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        final tab = app.activeSwarmId;
        await end(session, how);

        app.newSwarm();
        app.selectSwarm(tab);
        await tester.pump();

        expect(forcedOf('a0'), isEmpty);
        await finish(tester, app);
      },
    );
  }
}
