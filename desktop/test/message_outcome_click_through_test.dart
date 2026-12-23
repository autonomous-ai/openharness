/// A message from the message box that couldn't be delivered says so, and its text comes back (#6057).
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';

typedef _Json = Map<String, dynamic>;

/// The computer `m1`, as its Harness answers the app.
class _Computer extends WsConn {
  _Computer()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm1',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// What it says it can do; null for a read that fails.
  _Json? features = {'noTakeover': true, 'messageOutcome': true};

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    'terminal_capabilities' => {
      'protocolVersion': TerminalSession.protocolVersion,
      'backend': 'tmux',
      'available': true,
      'features': features ?? (throw const WsRequestTimeout('fixture')),
    },
    _ => const {},
  };
}

void main() {
  group('whether a computer says what became of a message', () {
    /// What the app holds once `m1` answered, having held [before].
    Future<bool> read(
      WidgetTester tester,
      _Computer computer, {
      required bool before,
    }) async {
      final machine = Machine(
        machineId: 'm1',
        authMode: MachineAuthMode.remote,
        name: 'm1',
        status: 'online',
      );
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => computer,
      )..machines = [machine];
      final state = app.machineStates['m1'] = MachineState(machine)
        ..messageOutcomeAvailable = before;
      app.connectionStatusForTest('m1', ConnectionStatus.connected);
      await tester.pump();
      expect(state.terminalCapabilityLoaded, isTrue);
      final available = state.messageOutcomeAvailable;
      app.dispose();
      return available;
    }

    testWidgets('one that does', (tester) async {
      expect(await read(tester, _Computer(), before: false), isTrue);
    });

    testWidgets('one that does not', (tester) async {
      final computer = _Computer()..features = {'mediaPreview': true};
      expect(await read(tester, computer, before: true), isFalse);
    });

    testWidgets('one whose answer never came', (tester) async {
      final computer = _Computer()..features = null;
      expect(await read(tester, computer, before: true), isFalse);
    });
  });
}
