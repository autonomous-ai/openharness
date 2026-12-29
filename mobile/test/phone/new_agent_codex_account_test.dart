/// New agent ▸ Codex ▸ Options ▸ Account on the phone (#5952): the computer's Codex accounts by name, System default
/// first, never a folder, as the Desktop picks them (#5929). The agent still starts in the picked account's folder,
/// which that computer's folder list gives by the account's id.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/codex_profiles.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/find_row.dart';
import 'package:harness_mobile/phone/new_agent_draft.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/tty_controls.dart' show TtyFormRow;
import 'package:harness_mobile/state/app_state.dart';

import '../accounts_list_fixture.dart' show Json, accountJson;
import '../phone_edge/edge_fixture.dart';

/// The computer `m`, which says its accounts and their folders as the test sets them.
class _Computer {
  /// Work's sign-in: `in`, `out` once signed out, `missing` once its folder is gone.
  String workState = 'in';

  /// Work is one of its accounts: false once it was removed.
  bool workListed = true;

  /// Work was paused on the Accounts page.
  bool workPaused = false;

  /// Personal was added, with its folder.
  bool personal = false;

  /// The folder list can't be read: at most [_failsMax] times, so a page that would ask forever ends.
  bool foldersFail = false;
  int _fails = 0;
  static const _failsMax = 20;

  /// The account Settings ▸ Accounts starts new agents on.
  String newAgents = 'system';

  /// A Harness CLI from before the accounts list: it answers none ([EdgeConn]'s own answer).
  bool accountsUnsupported = false;

  static const homes = {'work': '/made/up/work'};

  Json get accounts => {
    'engines': [
      {
        'engine': 'codex',
        'accounts': [
          accountJson('system'),
          if (workListed)
            accountJson(
              'work',
              number: 1,
              name: 'Work',
              state: workState,
              paused: workPaused,
            ),
          if (personal) accountJson('personal', number: 2, name: 'Personal'),
        ],
        'newAgents': newAgents,
      },
    ],
  };

  Json? respond(String type, Json payload) => switch (type) {
    'accounts_list' when accountsUnsupported => null,
    'accounts_list' when payload['newAgents'] == true => {
      'engines': [
        {
          'engine': 'codex',
          'newAgents': newAgents,
          'newAgentsHome': homes[newAgents],
        },
      ],
    },
    'accounts_list' => accounts,
    // Folder labels unlike the accounts' names: what the rows say comes from the accounts. The last is a folder linked
    // by hand, which is no account.
    'codex_profiles_list' when foldersFail && _fails++ < _failsMax => {
      'error': 'UNREACHABLE',
    },
    'codex_profiles_list' => {
      'profiles': [
        {
          'id': 'system',
          'path': '/made/up/.codex',
          'label': '.codex',
          'default': true,
        },
        {'id': 'work', 'path': '/made/up/work', 'label': 'codex'},
        if (personal)
          {'id': 'personal', 'path': '/made/up/personal', 'label': 'personal'},
        {'id': 'linked', 'path': '/made/up/linked', 'label': 'linked'},
      ],
    },
    _ => startsAgents(type, payload),
  };
}

/// [EdgeConn] that holds each folder read, while [holding], until the test answers it.
class _Conn extends EdgeConn {
  _Conn(super.answers, super.respond);

  bool holding = false;
  final List<Completer<Map<String, dynamic>>> held = [];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (!holding || type != 'codex_profiles_list') {
      return super.request(type, payload: payload, timeout: timeout);
    }
    (payloads[type] ??= []).add(payload);
    final answer = Completer<Map<String, dynamic>>();
    held.add(answer);
    return answer.future;
  }
}

void main() {
  tearDown(() => newAgentDraft = null);

  late _Computer computer;
  setUp(() => computer = _Computer());

  Future<({AppNotifier app, _Conn conn})> openNew(
    WidgetTester tester, {
    bool supportsCodexHome = true,
    Machine? machine,
    bool holding = false,
    bool twoComputers = false,
  }) async {
    setPhone(tester, largePhone);
    final conn = _Conn({
      'engines_probe': {
        'engines': [
          {'engine': 'claude', 'installed': true, 'signedIn': true},
          {
            'engine': 'codex',
            'installed': true,
            'signedIn': true,
            'supportsCodexHome': supportsCodexHome,
          },
        ],
      },
    }, computer.respond)..holding = holding;
    final app = edgeApp(conn: conn);
    app.stateOf('m')!.terminalCapabilityLoaded = true;
    if (machine != null) app.stateOf('m')!.machine = machine;
    if (twoComputers) {
      const mini = Machine(
        machineId: 'mini',
        authMode: MachineAuthMode.remote,
        name: 'mini',
      );
      app.machines = [...app.machines, mini];
      app.machineStates['mini'] = MachineState(mini)
        ..nodeOnline = true
        ..connectionStatus = ConnectionStatus.connected
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..terminalCapabilityLoaded = true;
    }
    await tester.pumpWidget(
      phoneApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => NewAgentPage(
                    notifier: app,
                    machineId: 'm',
                    voice: edgeVoice().voice,
                  ),
                ),
              ),
              child: const Text('focus'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('focus'));
    await frames(tester);
    await tapInView(tester, find.text('agent'));
    await frames(tester);
    await tapInView(tester, find.text('Codex', findRichText: true).last);
    await frames(tester);
    await tapInView(tester, find.text('options'));
    await frames(tester);
    return (app: app, conn: conn);
  }

  Future<void> close(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }

  TtyFormRow accountRow(WidgetTester tester) => tester.widget<TtyFormRow>(
    find.byWidgetPredicate(
      (widget) => widget is TtyFormRow && widget.label == 'account',
    ),
  );

  FindRow choice(WidgetTester tester, String title) => tester
      .widgetList<FindRow>(find.byType(FindRow))
      .singleWhere((row) => row.title == title);

  /// Nothing on screen is a folder.
  void expectNoFolders() {
    expect(find.textContaining('/made/up', findRichText: true), findsNothing);
    expect(find.textContaining('.codex', findRichText: true), findsNothing);
    expect(find.text('linked', findRichText: true), findsNothing);
    expect(find.text('profile'), findsNothing);
  }

  Future<void> openAccounts(WidgetTester tester) async {
    await tapInView(tester, find.text('account'));
    await frames(tester);
  }

  testWidgets('Account lists System default first, then the accounts by '
      'name, never a folder', (tester) async {
    final (:app, conn: _) = await openNew(tester);
    expect(accountRow(tester).value, 'System default');
    expectNoFolders();
    await openAccounts(tester);
    expect(find.text('Account'), findsOneWidget);
    expect(
      [
        for (final row in tester.widgetList<FindRow>(find.byType(FindRow)))
          row.title,
      ],
      ['System default', 'Work'],
    );
    expect(choice(tester, 'System default').state, '✓');
    expectNoFolders();
    await tapInView(tester, find.text('Work', findRichText: true).last);
    await frames(tester);
    expect(accountRow(tester).value, 'Work');
    expectNoFolders();
    await close(tester, app);
  });

  for (final (state, why) in [
    ('out', 'Not signed in'),
    ('missing', 'Folder not found'),
  ]) {
    testWidgets('an account nobody can use is greyed with why ($why), and a '
        'tap does nothing', (tester) async {
      computer.workState = state;
      final (:app, conn: _) = await openNew(tester);
      await openAccounts(tester);
      final work = choice(tester, 'Work');
      expect(work.enabled, isFalse);
      expect(work.detail, why);
      await tester.tap(find.text('Work', findRichText: true).last);
      await frames(tester);
      // Still open, and nothing was picked.
      expect(find.text('Account'), findsOneWidget);
      await tester.tapAt(tester.getCenter(find.byType(ModalBarrier).last));
      await frames(tester);
      expect(accountRow(tester).value, 'System default');
      await close(tester, app);
    });
  }
  // A paused account is kept off every next account, never off the person's own pick (#5904): it is offered and
  // picked, and says Paused, as its row on the Accounts page does.
  testWidgets('a paused account says Paused, and a tap picks it', (
    tester,
  ) async {
    computer.workPaused = true;
    final (:app, conn: _) = await openNew(tester);
    await openAccounts(tester);
    final work = choice(tester, 'Work');
    expect(work.enabled, isTrue);
    expect(work.detail, 'Paused');
    await tapInView(tester, find.text('Work', findRichText: true).last);
    await frames(tester);
    expect(accountRow(tester).value, 'Work');
    await close(tester, app);
  });

  Future<Json?> start(WidgetTester tester, EdgeConn conn) async {
    await tapInView(tester, find.text('Start'));
    await frames(tester, count: 20);
    return conn.payloads['agent_create']?.single;
  }

  testWidgets('a named account starts in its folder', (tester) async {
    final (:app, :conn) = await openNew(tester);
    await openAccounts(tester);
    await tapInView(tester, find.text('Work', findRichText: true).last);
    await frames(tester);
    expect((await start(tester, conn))!['codexHome'], '/made/up/work');
    await close(tester, app);
  });

  testWidgets('System default picked starts on it, not on the account new '
      'agents start on', (tester) async {
    computer.newAgents = 'work';
    final (:app, :conn) = await openNew(tester);
    expect(accountRow(tester).value, 'Work');
    await openAccounts(tester);
    expect(choice(tester, 'Work').state, '✓');
    await tapInView(tester, find.text('System default', findRichText: true));
    await frames(tester);
    expect(accountRow(tester).value, 'System default');
    final created = await start(tester, conn);
    expect(created!.keys, isNot(contains('codexHome')));
    expect(
      conn.payloads['accounts_list']!.where((p) => p['newAgents'] == true),
      isEmpty,
    );
    await close(tester, app);
  });

  testWidgets('with no pick, the row names the account new agents start on, '
      'and the agent starts on it', (tester) async {
    computer.newAgents = 'work';
    final (:app, :conn) = await openNew(tester);
    expect(accountRow(tester).value, 'Work');
    expect((await start(tester, conn))!['codexHome'], '/made/up/work');
    await close(tester, app);
  });
  Future<void> pickWork(WidgetTester tester) async {
    await openAccounts(tester);
    await tapInView(tester, find.text('Work', findRichText: true).last);
    await frames(tester);
    expect(accountRow(tester).value, 'Work');
  }

  /// The computer's accounts are read again, as another screen or a Start asks for them.
  Future<void> readAgain(WidgetTester tester, AppNotifier app) async {
    unawaited(app.accounts.refresh());
    await frames(tester);
  }

  /// Start, with the pick gone bad: no agent, the line said, and Account opened to choose another.
  Future<void> expectBlocked(
    WidgetTester tester,
    EdgeConn conn,
    String line,
  ) async {
    expect(find.text(line), findsWidgets);
    await tapInView(tester, find.text('Choose an account'));
    await frames(tester, count: 20);
    expect(conn.payloads['agent_create'], isNull);
    expect(find.text('Account'), findsOneWidget);
    expect(find.text(line), findsWidgets);
  }

  const signedOut = 'Not signed in. Choose an account.';
  const removed = 'This account is unavailable. Choose an account.';

  testWidgets('an account signed out since it was picked starts nothing', (
    tester,
  ) async {
    final (:app, :conn) = await openNew(tester);
    await pickWork(tester);
    computer.workState = 'out';
    await readAgain(tester, app);
    expect(accountRow(tester).value, 'Work');
    await expectBlocked(tester, conn, signedOut);
    await close(tester, app);
  });

  testWidgets('an account removed since it was picked starts nothing', (
    tester,
  ) async {
    final (:app, :conn) = await openNew(tester);
    await pickWork(tester);
    computer.workListed = false;
    await readAgain(tester, app);
    await expectBlocked(tester, conn, removed);
    await close(tester, app);
  });

  testWidgets('Start reads the accounts again first', (tester) async {
    final (:app, :conn) = await openNew(tester);
    await pickWork(tester);
    computer.workState = 'out';
    expect(await start(tester, conn), isNull);
    expect(find.text(signedOut), findsWidgets);
    await close(tester, app);
  });

  testWidgets('a draft\'s account is checked the same way', (tester) async {
    computer.workState = 'out';
    newAgentDraft = const NewAgentDraft(
      machineId: 'm',
      engine: 'codex',
      permissionMode: 'default',
      folder: '/code/web',
      codexAccount: LocalCodexProfile('/made/up/work', 'Work', id: 'work'),
      codexAccountPicked: true,
    );
    final (:app, :conn) = await openNew(tester);
    expect(accountRow(tester).value, 'Work');
    await expectBlocked(tester, conn, signedOut);
    await close(tester, app);
  });
  // A Harness CLI that lists no accounts, or starts none in an account's folder, has none to offer: System default alone.
  for (final (why, older) in [
    ('starts none in an account\'s folder', false),
    ('lists no accounts', true),
  ]) {
    testWidgets('a computer whose CLI $why says to update it', (tester) async {
      computer.accountsUnsupported = older;
      final (:app, :conn) = await openNew(tester, supportsCodexHome: older);
      expect(accountRow(tester).value, 'System default');
      expect(
        accountRow(tester).detail,
        'Update Harness CLI on studio to choose an account.',
      );
      await openAccounts(tester);
      expect(
        [
          for (final row in tester.widgetList<FindRow>(find.byType(FindRow)))
            row.title,
        ],
        ['System default'],
      );
      await tapInView(
        tester,
        find.text('System default', findRichText: true).last,
      );
      await frames(tester);
      expect((await start(tester, conn))!.keys, isNot(contains('codexHome')));
      await close(tester, app);
    });
  }
  // Whose accounts those are is the owner's to know and pick (#5852), as the Desktop leaves a guest none to pick.
  for (final theirs in [
    const Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'studio',
      shared: true,
    ),
    const Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'studio',
      sessionKind: 'team',
    ),
  ]) {
    testWidgets('a computer of somebody else (${theirs.sessionKind ?? 'shared'}'
        ') offers no account', (tester) async {
      final (:app, :conn) = await openNew(tester, machine: theirs);
      expect(find.text('account'), findsNothing);
      // Nor are its folders asked for: they are the owner's.
      expect(conn.payloads['codex_profiles_list'], isNull);
      // The model sheet names it as Account would.
      await tapInView(tester, find.text('model'));
      await frames(tester);
      expect(choice(tester, 'OpenAI').detail, 'System default on studio');
      await tester.binding.handlePopRoute();
      await frames(tester);
      expect((await start(tester, conn))!.keys, isNot(contains('codexHome')));
      await close(tester, app);
    });
  }
  int folderReads(EdgeConn conn) =>
      conn.payloads['codex_profiles_list']?.length ?? 0;

  testWidgets('folders that did not load: the row names the account in use, '
      'and Try again reads them again', (tester) async {
    computer
      ..newAgents = 'work'
      ..foldersFail = true;
    final (:app, :conn) = await openNew(tester);
    expect(accountRow(tester).value, 'Work');
    expect(find.text('Could not load accounts.'), findsOneWidget);
    await openAccounts(tester);
    expect(
      [
        for (final row in tester.widgetList<FindRow>(find.byType(FindRow)))
          row.title,
      ],
      ['System default'],
    );
    await tester.tapAt(tester.getCenter(find.byType(ModalBarrier).last));
    await frames(tester);
    final reads = folderReads(conn);
    computer.foldersFail = false;
    await tapInView(tester, find.text('Try again'));
    await frames(tester);
    expect(folderReads(conn), reads + 1);
    expect(find.text('Could not load accounts.'), findsNothing);
    expect(find.text('Try again'), findsNothing);
    await openAccounts(tester);
    await tapInView(tester, find.text('Work', findRichText: true).last);
    await frames(tester);
    expect((await start(tester, conn))!['codexHome'], '/made/up/work');
    await close(tester, app);
  });

  testWidgets('an account added while the page is open is offered, its '
      'folder read once', (tester) async {
    final (:app, :conn) = await openNew(tester);
    final reads = folderReads(conn);
    computer.personal = true;
    await readAgain(tester, app);
    expect(folderReads(conn), reads + 1);
    await readAgain(tester, app);
    expect(folderReads(conn), reads + 1);
    await openAccounts(tester);
    await tapInView(tester, find.text('Personal', findRichText: true).last);
    await frames(tester);
    expect(accountRow(tester).value, 'Personal');
    expect((await start(tester, conn))!['codexHome'], '/made/up/personal');
    await close(tester, app);
  });

  testWidgets('folders that did not load for an account added while the page '
      'is open are read again by Try again, never by themselves', (
    tester,
  ) async {
    final (:app, :conn) = await openNew(tester);
    final reads = folderReads(conn);
    computer
      ..personal = true
      ..foldersFail = true;
    await readAgain(tester, app);
    expect(folderReads(conn), reads + 1);
    expect(find.text('Could not load accounts.'), findsOneWidget);
    await readAgain(tester, app);
    expect(folderReads(conn), reads + 1);
    computer.foldersFail = false;
    await tapInView(tester, find.text('Try again'));
    await frames(tester);
    expect(folderReads(conn), reads + 2);
    await openAccounts(tester);
    expect(
      [
        for (final row in tester.widgetList<FindRow>(find.byType(FindRow)))
          row.title,
      ],
      ['System default', 'Work', 'Personal'],
    );
    await close(tester, app);
  });

  testWidgets('a read of the folders that lands after a later one, as the '
      'form left the computer and came back, is dropped', (tester) async {
    final (:app, :conn) = await openNew(
      tester,
      holding: true,
      twoComputers: true,
    );
    Future<void> computerRow(String name) async {
      await tapInView(tester, find.text('computer'));
      await frames(tester);
      await tapInView(tester, find.text(name, findRichText: true).last);
      await frames(tester);
    }

    await computerRow('mini');
    await computerRow('studio');
    final [first, _, last] = conn.held;
    last.complete(computer.respond('codex_profiles_list', const {})!);
    await frames(tester);
    first.complete({'error': 'UNREACHABLE'});
    await frames(tester);
    expect(find.text('Could not load accounts.'), findsNothing);
    await openAccounts(tester);
    expect(
      [
        for (final row in tester.widgetList<FindRow>(find.byType(FindRow)))
          row.title,
      ],
      ['System default', 'Work'],
    );
    await close(tester, app);
  });
}
