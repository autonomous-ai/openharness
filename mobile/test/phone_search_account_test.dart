/// Find names each harness's account as the Desktop's History and Cmd-P do (#5901): as the accounts list names it, where
/// its computer has two of that engine, once the phone knows that computer's list.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'accounts_list_fixture.dart';
import 'viewer_app_fixture.dart';

// Account ids are the CLI's profile ids: the first 16 hex of sha256("<machine>:<engine>:<folder>"), or ":default".
const _mDefault = '71dc90339553114c'; // m:claude:default
const _work = '/home/me/.claude-work', _workId = '5629f1d572da7cc4';
const _mail = '/home/me/.claude-mail', _mailId = '7c578500c3c6cf8b';
const _nDefault = 'b8d4aa0900c02854'; // n:claude:default

Agent _claude(String name, {String? home, String? gridModel}) => Agent(
  id: name,
  name: name,
  status: 'active',
  engine: 'claude',
  claudeHome: home,
  gridModel: gridModel,
  project: const AgentProject(name: 'site', cwd: '/srv/site'),
  terminalAvailable: true,
);

MachineState _computer(String id, String name, List<Agent> agents) =>
    MachineState(
        Machine(machineId: id, authMode: MachineAuthMode.remote, name: name),
      )
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = agents;

void main() {
  testWidgets('Find names each harness account as the accounts list does', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    final studio = FakeAccounts({
      'claude': [
        accountJson(_mDefault),
        accountJson(_workId, number: 1, name: 'Work'),
        accountJson(_mailId, number: 2, name: 'me@example.invalid'),
      ],
    });
    final laptop = FakeAccounts({
      'claude': [accountJson(_nDefault)],
    });
    final conns = {'m': ScriptedConn(), 'n': ScriptedConn()};
    studio.serve(conns['m']!);
    laptop.serve(conns['n']!);
    final machines = [
      _computer('m', 'Mac Studio', [
        _claude('alpha', home: _work),
        _claude('bravo'),
        _claude('charlie', home: _mail),
        _claude('delta', home: _work, gridModel: 'llama'),
      ]),
      _computer('n', 'Laptop', [_claude('echo')]),
    ];
    final app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (id) => conns[id]!,
    );
    addTearDown(app.dispose);
    app.machines = [for (final each in machines) each.machine];
    for (final each in machines) {
      app.machineStates[each.machine.machineId] = each;
    }

    // The person looked at Settings ▸ Accounts: the phone knows both computers' lists from then on.
    Future<void> readAccounts() async {
      app.accounts.open();
      await app.accounts.refresh();
      app.accounts.close();
    }

    await readAccounts();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalSearchOverlay(
            notifier: app,
            animation: const AlwaysStoppedAnimation(1),
            onClose: () {},
          ),
        ),
      ),
    );
    await tester.pump();

    /// The line under the row named [title], as it reads.
    String lineOf(String title) => tester
        .widgetList<RichText>(
          find.descendant(
            of: find.ancestor(
              of: find.text(title, findRichText: true),
              matching: find.byType(FindRow),
            ),
            matching: find.byType(RichText),
          ),
        )
        .map((each) => each.text.toPlainText())
        .firstWhere(
          (text) => text.startsWith('Mac Studio') || text.startsWith('Laptop'),
        );

    expect(lineOf('alpha'), 'Mac Studio:site · Work');
    expect(lineOf('bravo'), 'Mac Studio:site · System default');
    // An email is no name.
    expect(lineOf('charlie'), 'Mac Studio:site · Account 2');
    // It runs on no account of Claude Code's.
    expect(lineOf('delta'), 'Mac Studio:site');
    // One account there: nobody needs it named.
    expect(lineOf('echo'), 'Laptop:site');

    await tester.enterText(find.byType(TextField), 'Work');
    await tester.pump();
    expect(find.text('alpha', findRichText: true), findsOneWidget);
    expect(find.text('bravo', findRichText: true), findsNothing);

    await tester.enterText(find.byType(TextField), '');
    await tester.pump();
    // Work is removed on the Mac Studio: its agent goes back to System default.
    studio.engines['claude']!.removeWhere((each) => each['id'] == _workId);
    await readAccounts();
    await tester.pump();
    expect(lineOf('alpha'), 'Mac Studio:site · System default');
  });
}
