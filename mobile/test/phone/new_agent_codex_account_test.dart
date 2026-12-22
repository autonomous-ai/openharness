/// New agent ▸ Codex ▸ Options ▸ Account on the phone (#5952): the computer's Codex accounts by name, System default
/// first, never a folder, as the Desktop picks them (#5929). The agent still starts in the picked account's folder,
/// which that computer's folder list gives by the account's id.
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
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

  /// Personal was added, with its folder.
  bool personal = false;

  /// The folder list can't be read.
  bool foldersFail = false;

  /// The account Settings ▸ Accounts starts new agents on.
  String newAgents = 'system';

  static const homes = {'work': '/made/up/work'};

  Json get accounts => {
    'engines': [
      {
        'engine': 'codex',
        'accounts': [
          accountJson('system'),
          if (workListed)
            accountJson('work', number: 1, name: 'Work', state: workState),
          if (personal) accountJson('personal', number: 2, name: 'Personal'),
        ],
        'newAgents': newAgents,
      },
    ],
  };

  Json? respond(String type, Json payload) => switch (type) {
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
    'codex_profiles_list' when foldersFail => {'error': 'UNREACHABLE'},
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

void main() {
  tearDown(() => newAgentDraft = null);

  late _Computer computer;
  setUp(() => computer = _Computer());

  Future<({AppNotifier app, EdgeConn conn})> openNew(
    WidgetTester tester, {
    bool supportsCodexHome = true,
  }) async {
    setPhone(tester, largePhone);
    final conn = EdgeConn({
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
    }, computer.respond);
    final app = edgeApp(conn: conn);
    app.stateOf('m')!.terminalCapabilityLoaded = true;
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
}
