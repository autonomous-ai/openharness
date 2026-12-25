import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/machine_reach.dart';
import 'package:harness/widgets/harness_join_guide_screen.dart';

void main() {
  const machine = Machine(
    machineId: 'machine-offline',
    apiKey: '',
    authMode: MachineAuthMode.remote,
    name: 'offline-mac',
    status: 'offline',
  );

  MachineState stateFor({required bool isLocal}) {
    final state = MachineState(machine)
      ..localOnly = isLocal
      ..nodeOnline = false
      ..pendingOfflineAgentId = 'agent-1'
      ..agents = [
        Agent.fromJson({
          'id': 'agent-1',
          'name': 'claude-session',
          'engine': 'claude',
          'terminal': {
            'runtimes': [
              {'backend': 'tmux', 'paneId': '%1'},
            ],
          },
        }),
      ];
    return state;
  }

  testWidgets('renders an agent start command for this computer', (
    tester,
  ) async {
    final notifier = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    final state = stateFor(isLocal: true);
    expect(state.isLocalMachine, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: HarnessJoinGuideScreen(
            notifier: notifier,
            machineState: state,
            reach: machineReach(notifier, state)!,
            agentName: 'claude-session',
          ),
        ),
      ),
    );

    expect(find.text('Harness is offline'), findsOneWidget);
    expect(find.text('offline-mac · claude-session'), findsOneWidget);
    expect(find.text('harness start'), findsOneWidget);
    expect(find.text('harness login'), findsNothing);
    expect(find.text('harness status'), findsNothing);
    expect(find.text('Checking…'), findsOneWidget);
    expect(find.byKey(const Key('offline-retry-now')), findsOneWidget);
    notifier.dispose();
  });

  testWidgets('renders an agent start command for a remote machine', (
    tester,
  ) async {
    final notifier = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
    );
    final state = stateFor(isLocal: false);
    expect(state.isLocalMachine, isFalse);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: HarnessJoinGuideScreen(
            notifier: notifier,
            machineState: state,
            reach: machineReach(notifier, state)!,
            agentName: 'claude-session',
          ),
        ),
      ),
    );

    expect(find.text('offline-mac is offline'), findsOneWidget);
    expect(
      find.text(
        'It may be asleep, have no internet, or not be running Harness. '
        'This tile comes back by itself.',
      ),
      findsOneWidget,
    );
    // Under a heading that names the computer, its agent's name alone.
    expect(find.text('claude-session'), findsOneWidget);
    expect(find.text('offline-mac · claude-session'), findsNothing);
    expect(find.text('To start Harness there:'), findsOneWidget);
    expect(find.text('harness start'), findsOneWidget);
    expect(find.text('harness login'), findsNothing);
    expect(find.text('harness status'), findsNothing);
    expect(find.text('Checking…'), findsOneWidget);
    expect(find.byKey(const Key('offline-retry-now')), findsOneWidget);
    notifier.dispose();
  });

  for (final (reach, heading) in [
    (MachineReach.computerOffline, 'offline-mac is offline'),
    (MachineReach.thisComputerOffline, 'This computer is offline'),
  ]) {
    testWidgets(
      '${reach.name}: the agent\'s name alone under the heading, none when it is not known',
      (tester) async {
        final notifier = AppNotifier(
          config: AppConfig.dev,
          authSession: AuthSession(),
          configStore: null,
        );
        final state = stateFor(isLocal: false);
        for (final name in ['claude-session', null]) {
          await tester.pumpWidget(
            MaterialApp(
              home: Scaffold(
                body: HarnessJoinGuideScreen(
                  key: ValueKey(name),
                  notifier: notifier,
                  machineState: state,
                  reach: reach,
                  agentName: name,
                ),
              ),
            ),
          );
          expect(find.text(heading), findsOneWidget);
          expect(
            find.text('claude-session'),
            name == null ? findsNothing : findsOneWidget,
          );
          expect(find.textContaining('·'), findsNothing);
          expect(find.text('offline-mac'), findsNothing);
          expect(
            find.text('To start Harness there:'),
            reach == MachineReach.computerOffline
                ? findsOneWidget
                : findsNothing,
          );
        }
        notifier.dispose();
      },
    );
  }
}
