/// Find names each harness's account as the Desktop's History and Cmd-P do (#5901): as the accounts list names it, where
/// its computer has two of that engine, once the phone knows that computer's list.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/phone_search_row.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'accounts_list_fixture.dart';
import 'viewer_app_fixture.dart';

// Account ids as the daemon makes them: the first 16 hex of sha256(":<engine>:<folder>"), or ":<engine>:default" for
// System default. No computer's id is in it, so both computers' System default have one id.
const _mDefault = '94f419e212902b56'; // :claude:default
const _work = '/home/me/.claude-work', _workId = '05835171fd043574';
const _mail = '/home/me/.claude-mail', _mailId = 'c2b98d2373209e57';
const _nDefault = '94f419e212902b56'; // :claude:default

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

AppNotifier _app(List<MachineState> machines, Map<String, ScriptedConn> conns) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    connectionForTest: (id) => conns[id]!,
  );
  app.machines = [for (final each in machines) each.machine];
  for (final each in machines) {
    app.machineStates[each.machine.machineId] = each;
  }
  return app;
}

Widget _find(AppNotifier app) => MaterialApp(
  home: Scaffold(
    body: TerminalSearchOverlay(
      notifier: app,
      animation: const AlwaysStoppedAnimation(1),
      onClose: () {},
    ),
  ),
);

/// Find, which goes away as it is closed, as it does over a harness.
Widget _findThenAway(AppNotifier app) {
  var open = true;
  return MaterialApp(
    home: Scaffold(
      body: StatefulBuilder(
        builder: (context, setState) => open
            ? TerminalSearchOverlay(
                notifier: app,
                animation: const AlwaysStoppedAnimation(1),
                onClose: () => setState(() => open = false),
              )
            : const SizedBox(),
      ),
    ),
  );
}

/// The words of the All harnesses row named [title], each as it is drawn, its name first.
List<Text> _harnessRow(WidgetTester tester, String title) => tester
    .widgetList<Text>(
      find.descendant(
        of: find.ancestor(
          of: find.text(title, findRichText: true),
          matching: find.byType(PhoneSearchRow),
        ),
        matching: find.byType(Text),
      ),
    )
    .toList();

/// What the All harnesses row named [title] says, its name first.
List<String> _harnessWords(WidgetTester tester, String title) => [
  for (final text in _harnessRow(tester, title))
    text.data ?? text.textSpan!.toPlainText(),
];

/// The line under the row named [title].
InlineSpan _line(WidgetTester tester, String title) => tester
    .widgetList<RichText>(
      find.descendant(
        of: find.ancestor(
          of: find.text(title, findRichText: true),
          matching: find.byType(FindRow),
        ),
        matching: find.byType(RichText),
      ),
    )
    .map((each) => each.text)
    .firstWhere((text) => text.toPlainText().contains(':site'));

/// The line under the row named [title], as it reads.
String _lineOf(WidgetTester tester, String title) =>
    _line(tester, title).toPlainText();

/// The words lit in the line under the row named [title].
List<String> _litIn(WidgetTester tester, String title) {
  final green = Tty.of(tester.element(find.byType(FindRow).first)).green;
  final lit = <String>[];
  _line(tester, title).visitChildren((span) {
    if (span is TextSpan && span.style?.color == green) lit.add(span.text!);
    return true;
  });
  return lit;
}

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
    final app = _app(machines, conns);
    addTearDown(app.dispose);

    // The person looked at Settings ▸ Accounts: the phone knows both computers' lists from then on.
    Future<void> readAccounts() async {
      app.accounts.open();
      await app.accounts.refresh();
      app.accounts.close();
    }

    await readAccounts();
    await tester.pumpWidget(_find(app));
    await tester.pump();
    String lineOf(String title) => _lineOf(tester, title);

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
    // Found by its account, lit as every word typed is.
    expect(_litIn(tester, 'alpha'), ['Work']);

    await tester.enterText(find.byType(TextField), '');
    await tester.pump();
    // Work is removed on the Mac Studio: its agent goes back to System default.
    studio.engines['claude']!.removeWhere((each) => each['id'] == _workId);
    await readAccounts();
    await tester.pump();
    expect(lineOf('alpha'), 'Mac Studio:site · System default');
  });

  testWidgets('Find reads the account lists it names, while it is open', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    final studio = FakeAccounts({
      'claude': [
        accountJson(_mDefault),
        accountJson(_workId, number: 1, name: 'Work'),
      ],
    });
    final conns = {'m': ScriptedConn(), 'p': ScriptedConn()};
    studio.serve(conns['m']!);
    final app = _app([
      _computer('m', 'Mac Studio', [_claude('alpha', home: _work)]),
      // None of its agents runs on an account: its list is never asked for.
      _computer('p', 'Pi', [
        const Agent(
          id: 'oscar',
          name: 'oscar',
          status: 'active',
          engine: 'opencode',
          project: AgentProject(name: 'site', cwd: '/srv/site'),
          terminalAvailable: true,
        ),
      ]),
    ], conns);
    addTearDown(app.dispose);

    // Find is the first screen opened: nothing has read the Mac Studio's list before.
    await tester.pumpWidget(_find(app));
    await tester.pump();
    await tester.pump();
    expect(_lineOf(tester, 'alpha'), 'Mac Studio:site · Work');
    expect(conns['p']!.payloadsOf('accounts_list'), isEmpty);

    // Renamed on the Desktop meanwhile: read again as the Mac Studio connects again.
    studio.engines['claude']![1]['name'] = 'Office';
    app.accounts.machineConnected('m');
    await tester.pump();
    await tester.pump();
    expect(_lineOf(tester, 'alpha'), 'Mac Studio:site · Office');
    final asked = conns['m']!.payloadsOf('accounts_list').length;

    // Closed, Find asks for no list.
    await tester.pumpWidget(const SizedBox());
    app.accounts.machineConnected('m');
    await tester.pump();
    expect(conns['m']!.payloadsOf('accounts_list'), hasLength(asked));

    // Opened again within the minute: the list just read names its rows, and the computer is not asked again.
    await tester.pumpWidget(_find(app));
    await tester.pump();
    await tester.pump();
    expect(_lineOf(tester, 'alpha'), 'Mac Studio:site · Office');
    expect(conns['m']!.payloadsOf('accounts_list'), hasLength(asked));
  });

  testWidgets('All harnesses names each harness account as Find does', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    final studio = FakeAccounts({
      'claude': [
        accountJson(_mDefault),
        accountJson(_workId, number: 1, name: 'Work'),
        accountJson(_mailId, number: 2, name: 'Mail'),
      ],
    });
    final laptop = FakeAccounts({
      'claude': [accountJson(_nDefault)],
    });
    final conns = {'m': ScriptedConn(), 'n': ScriptedConn()};
    studio.serve(conns['m']!);
    laptop.serve(conns['n']!);
    final app = _app([
      _computer('m', 'Mac Studio', [
        _claude('alpha', home: _work),
        _claude('bravo'),
      ]),
      _computer('n', 'Laptop', [_claude('echo')]),
    ], conns);
    addTearDown(app.dispose);

    // Find's > All harnesses, as a person opens it.
    await tester.pumpWidget(_findThenAway(app));
    await tester.pump();
    await tester.enterText(find.byType(TextField), '> all harnesses');
    await tester.pump();
    await tester.tap(find.text('All harnesses', findRichText: true));
    await tester.pumpAndSettle();
    expect(find.byType(AgentsListPage), findsOneWidget);
    expect(find.byType(TerminalSearchOverlay), findsNothing);

    // Last on the line under its name.
    expect(_harnessWords(tester, 'alpha').last, 'Work');
    expect(_harnessWords(tester, 'bravo').last, 'System default');
    // One account there: nobody needs it named.
    expect(_harnessWords(tester, 'echo'), isNot(contains('System default')));

    // Found by its account, lit as every word typed is.
    await tester.enterText(find.byType(TextField), 'Work');
    await tester.pump();
    expect(find.text('alpha', findRichText: true), findsOneWidget);
    expect(find.text('bravo', findRichText: true), findsNothing);
    final lit = <String>[];
    _harnessRow(tester, 'alpha').last.textSpan?.visitChildren((span) {
      if (span is TextSpan && span.style?.fontWeight == FontWeight.w600) {
        lit.add(span.text!);
      }
      return true;
    });
    expect(lit, ['Work']);
    await tester.enterText(find.byType(TextField), '');
    await tester.pump();

    // Work is removed on the Mac Studio, which connects again while the page is open: its list is read for the page.
    studio.engines['claude']!.removeWhere((each) => each['id'] == _workId);
    app.accounts.machineConnected('m');
    await tester.pump();
    await tester.pump();
    expect(_harnessWords(tester, 'alpha').last, 'System default');
  });
}
