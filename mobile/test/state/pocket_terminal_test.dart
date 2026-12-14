import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../phone_edge/edge_fixture.dart';

/// A terminal on a phone in a pocket (#5314). Android keeps the app running there, but it sends no
/// heartbeat any more, so the daemon closes the stream when its 30 s lease runs out — and the phone
/// hears it. Nothing reopens it in the pocket, where it would only expire again; on the way back it
/// reopens at once, as a socket redialled after a pocket does.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late AppNotifier app;
  late List<(String, Map<String, dynamic>)> sent;

  setUp(() {
    app = edgeApp(conn: EdgeConn()..handshaken = true)
      ..status = AppStatus.authenticated;
    // A CLI that opens a terminal without taking it: what an automatic attach needs.
    app.stateOf('m')!.terminalNoTakeoverAvailable = true;
    sent = [];
    addTearDown(app.dispose);
  });

  int opens() => sent.where((frame) => frame.$1 == 'terminal_open').length;

  /// The daemon ending the stream because no heartbeat kept its lease.
  Future<void> leaseRunsOut(TerminalSession session) => session.handleFrame(
    'terminal_closed',
    {'streamId': session.streamId, 'reason': 'heartbeat timeout'},
  );

  /// The machine's periodic re-send of an agent it has — the push that reattaches waiting tiles.
  Future<void> agentSynced(String agentId) =>
      app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'agentId': agentId,
        'payload': <String, dynamic>{
          'agent': <String, dynamic>{
            'id': agentId,
            'name': agentId,
            'engine': 'claude',
            'status': 'active',
            'project': <String, dynamic>{'name': 'web', 'cwd': '/code/web'},
            'terminal': <String, dynamic>{'available': true},
          },
        },
      });

  test('a stream its lease closed in a pocket stays closed there, and '
      'reopens at once on the way back', () async {
    final session = await liveTerminal(app, 'a', sent: sent);
    app.handleAppPaused();

    await leaseRunsOut(session);
    await agentSynced('a');
    await pumpEventQueue();
    expect(session.status, TerminalSessionStatus.closed);
    expect(opens(), 0, reason: 'a stream opened in a pocket only expires');

    app.handleAppResumed();
    await pumpEventQueue();
    expect(opens(), 1);
    expect(session.status, TerminalSessionStatus.opening);
  });

  test('a pane the person closed before the pocket stays closed on the way '
      'back', () async {
    await liveTerminal(app, 'a', sent: sent);
    await app.closePane(app.paneOfAgent('m', 'a')!.id);
    sent.clear();

    app.handleAppPaused();
    app.handleAppResumed();
    await pumpEventQueue();

    expect(opens(), 0);
    expect(app.paneOfAgent('m', 'a'), isNull);
  });
}
