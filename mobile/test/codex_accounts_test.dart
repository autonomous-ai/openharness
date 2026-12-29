/// A new Codex agent's account (#5952), as the Desktop's #5929 picks it: a computer's accounts by name, each in the
/// folder its `codex_profiles_list` gives that account's id. Never a folder no account has.
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/core/codex_profiles.dart';

import 'accounts_list_fixture.dart' show Json, accountJson;

/// A computer's accounts: System default, Work, Spare (signed out) and Old (its folder gone); Claude Code's own too.
Json _list({bool work = true, String workState = 'in'}) => {
  'engines': [
    {
      'engine': 'codex',
      'accounts': [
        accountJson('system'),
        if (work)
          accountJson('work', number: 1, name: 'Work', state: workState),
        accountJson('spare', number: 2, state: 'out'),
        accountJson('old', number: 3, name: 'Old', state: 'missing'),
        accountJson('none', number: 4, name: 'No folder'),
      ],
      'newAgents': 'system',
    },
    {
      'engine': 'claude',
      'accounts': [accountJson('c'), accountJson('claude-work', number: 1)],
    },
  ],
};

/// The computer's folder list, by account id; the last is a folder linked by hand, which is no account.
const _folders = [
  LocalCodexProfile('/made/up/.codex', '.codex', id: 'system'),
  LocalCodexProfile('/made/up/work', 'codex', id: 'work'),
  LocalCodexProfile('/made/up/spare', 'spare', id: 'spare'),
  LocalCodexProfile('/made/up/old', 'old', id: 'old'),
  LocalCodexProfile('/made/up/claude', 'claude', id: 'claude-work'),
  LocalCodexProfile('/made/up/linked', 'linked'),
];

void main() {
  final now = DateTime(2026, 12, 22);

  test('a folder says its account', () {
    final folder = LocalCodexProfile.fromJson({
      'path': '/made/up/work',
      'label': 'codex',
      'id': 'work',
    });
    expect(
      (folder.path, folder.label, folder.id),
      ('/made/up/work', 'codex', 'work'),
    );
    expect(folder.why, isNull);
    // A CLI from before names none.
    expect(LocalCodexProfile.fromJson({'path': '/made/up/work'}).id, isNull);
  });

  test('a person picks an account by its name, never a folder', () {
    final accounts = accountFolders(
      EngineAccounts.listFrom(_list(), now)!,
      AccountEngine.codex,
      _folders,
    );
    expect(
      [for (final each in accounts) (each.label, each.path, each.id, each.why)],
      [
        ('Work', '/made/up/work', 'work', null),
        ('Account 2', '/made/up/spare', 'spare', kNotSignedIn),
        ('Old', '/made/up/old', 'old', kFolderNotFound),
      ],
    );
  });

  test('the ids of a computer\'s added Codex accounts', () {
    expect(codexAccountIds(EngineAccounts.listFrom(_list(), now)!), {
      'work',
      'spare',
      'old',
      'none',
    });
    expect(codexAccountIds(const []), isEmpty);
  });

  group('a pick that went bad', () {
    late Json answer;
    late AccountsController accounts;
    setUp(() {
      answer = _list();
      accounts = AccountsController(
        ask: (_, _, _) async => answer,
        canAsk: (_) => true,
        nameOf: (_) => 'Mac Studio',
        computers: () => const ['m'],
      );
      addTearDown(accounts.dispose);
    });
    const work = LocalCodexProfile('/made/up/work', 'Work', id: 'work');

    test('says nothing before its computer has said', () {
      expect(codexPickProblem(accounts, 'm', work), isNull);
    });

    test('says nothing of no pick, nor of one somebody can use', () async {
      await accounts.openFor(Object(), 'm');
      expect(codexPickProblem(accounts, 'm', null), isNull);
      expect(codexPickProblem(accounts, 'm', work), isNull);
    });

    test('says one signed out, or removed, since it was picked', () async {
      final form = Object();
      answer = _list(workState: 'out');
      await accounts.openFor(form, 'm');
      expect(
        codexPickProblem(accounts, 'm', work),
        'Not signed in. Choose an account.',
      );
      answer = _list(workState: 'missing');
      await accounts.refresh();
      expect(
        codexPickProblem(accounts, 'm', work),
        'Folder not found. Choose an account.',
      );
      answer = _list(work: false);
      await accounts.refresh();
      expect(
        codexPickProblem(accounts, 'm', work),
        'This account is unavailable. Choose an account.',
      );
    });
  });
}
