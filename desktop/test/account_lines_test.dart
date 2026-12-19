/// Every line of the accounts screen, word for word (#5661, the plan's "Copy, exact").
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_lines.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/accounts/accounts_models.dart';

final _now = DateTime.fromMillisecondsSinceEpoch(1790000000000);

EngineAccount _account({
  bool isDefault = false,
  int? number = 2,
  String? name,
  String? email,
  String? organization,
  String? plan,
  AccountState state = AccountState.signedIn,
  DateTime? limitedUntil,
}) => EngineAccount(
  id: 'a',
  engine: AccountEngine.claude,
  isDefault: isDefault,
  number: isDefault ? null : number,
  name: name,
  email: email,
  organization: organization,
  plan: plan,
  state: state,
  limitedUntil: limitedUntil,
);

AccountUsage _usage(
  double used, {
  Duration? resetsIn,
  Duration ago = Duration.zero,
}) => AccountUsage([
  AccountWindow(
    limit: AccountLimit.fiveHour,
    label: 'Session',
    usedPercent: used,
    at: _now.subtract(ago),
    resetsAt: resetsIn == null ? null : _now.add(resetsIn),
  ),
]);

void main() {
  test("an account's title", () {
    expect(accountTitle(_account(isDefault: true)), 'System default');
    expect(
      accountTitle(_account(isDefault: true, name: 'Personal')),
      'System default · Personal',
    );
    expect(accountTitle(_account(name: 'Work')), 'Work');
    expect(accountTitle(_account()), 'Account 2');
    expect(
      accountTitle(_account(name: 'me@example.invalid')),
      'me@example.invalid · Account 2',
    );
    expect(accountTitle(_account(number: null)), 'Account');
  });

  test('its name inside a line is never an email', () {
    expect(accountName(_account(name: 'Work')), 'Work');
    expect(accountName(_account(name: 'me@example.invalid')), 'Account 2');
    expect(accountName(_account()), 'Account 2');
    expect(
      accountName(_account(isDefault: true, name: 'Work')),
      'System default',
    );
  });

  test('who it is: the email, the organization and the plan it has', () {
    expect(
      identityLine(
        _account(
          email: 'ada@example.invalid',
          organization: 'Example Org',
          plan: 'max',
        ),
      ),
      'ada@example.invalid · Example Org · Max',
    );
    expect(identityLine(_account(plan: 'pro')), 'Pro');
    expect(identityLine(_account()), isNull);
  });

  test('a figure stands until its reset, and from an hour on says its age', () {
    const threeHours = Duration(hours: 3, minutes: 11);
    for (final (ago, said) in const [
      (Duration.zero, '61% used · resets in 3h 11m'),
      (Duration(minutes: 59, seconds: 59), '61% used · resets in 3h 11m'),
      (Duration(hours: 1), '61% used · 1h ago'),
      (Duration(hours: 2, minutes: 59), '61% used · 2h ago'),
      (Duration(hours: 23, minutes: 59), '61% used · 23h ago'),
      (Duration(days: 3, hours: 5), '61% used · 3d ago'),
    ]) {
      final usage = _usage(61, resetsIn: threeHours, ago: ago);
      expect(usageLine(_account(), usage, _now), said);
      expect(
        usageLine(_account(limitedUntil: _now.add(threeHours)), usage, _now),
        'Limited · resets in 3h 11m',
      );
      // At its reset it is gone, however new.
      expect(
        usageLine(
          _account(),
          _usage(61, resetsIn: Duration.zero, ago: ago),
          _now,
        ),
        'Usage unavailable',
      );
    }
    // With no reset to go by, after an hour.
    for (final (ago, said) in const [
      (Duration(minutes: 59), '61% used'),
      (Duration(hours: 1), 'Usage unavailable'),
    ]) {
      expect(usageLine(_account(), _usage(61, ago: ago), _now), said);
    }
    // Each limit goes at its own reset, and the fuller of those left is shown with its own age.
    AccountWindow week({required Duration resetsIn}) => AccountWindow(
      limit: AccountLimit.weekly,
      label: 'Weekly',
      usedPercent: 90,
      at: _now.subtract(const Duration(hours: 2)),
      resetsAt: _now.add(resetsIn),
    );
    final session = _usage(10, resetsIn: threeHours).windows;
    for (final (resetsIn, said) in const [
      (Duration(days: 2), '90% used · 2h ago'),
      (Duration.zero, '10% used · resets in 3h 11m'),
    ]) {
      final both = AccountUsage([...session, week(resetsIn: resetsIn)]);
      expect(usageLine(_account(), both, _now), said);
    }
  });

  test('its usage, or why it has none', () {
    String? line(EngineAccount account, [AccountUsage? usage]) =>
        usageLine(account, usage, _now);
    const threeHours = Duration(hours: 3, minutes: 11);
    expect(
      line(_account(), _usage(4, resetsIn: threeHours)),
      '4% used · resets in 3h 11m',
    );
    expect(line(_account(), _usage(61)), '61% used');
    expect(line(_account(), _usage(0)), '0% used');
    expect(line(_account(), _usage(0.4)), '<1% used');
    expect(line(_account(), _usage(99.7)), '99% used');
    expect(line(_account(), _usage(100)), '100% used');
    // Right after a start nothing has been read: no figure, and none made up.
    expect(line(_account()), isNull);
    expect(
      line(_account(), _usage(90, resetsIn: const Duration(seconds: -1))),
      'Usage unavailable',
    );
    expect(
      line(
        _account(limitedUntil: _now.add(const Duration(hours: 50))),
        _usage(100, resetsIn: threeHours),
      ),
      'Limited · resets in 2d 2h',
    );
    expect(
      line(_account(limitedUntil: _now.add(const Duration(seconds: 20)))),
      'Limited',
    );
    expect(
      line(_account(limitedUntil: _now), _usage(4)),
      '4% used',
      reason: 'the limit is over',
    );
    expect(
      [
        for (final state in AccountState.values)
          line(_account(state: state), _usage(4)),
      ],
      [
        '4% used',
        'Sign in to see usage',
        'Uses an API key',
        'Folder not found',
        "Couldn't check the sign-in",
      ],
    );
  });

  test('one signed in on another computer only', () {
    String line(String? name) => signInOnLine(
      AccountElsewhere(key: 't', number: 3, name: name),
      'Mac Studio',
    );
    expect(line('Team'), 'Sign in to Team on Mac Studio');
    expect(line(null), 'Sign in to Account 3 on Mac Studio');
    expect(line('me@example.invalid'), 'Sign in to Account 3 on Mac Studio');
    expect(
      elsewhereTitle(const AccountElsewhere(key: 't', number: 3, name: 'Team')),
      'Team',
    );
  });

  test('the rest of the screen', () {
    expect(sameAccountLine(_account(name: 'Work')), 'Same account as Work');
    expect([accountsCount(1), accountsCount(2)], ['1 account', '2 accounts']);
    expect(unreachableLine('Mac Studio'), "Mac Studio isn't reachable.");
    expect(
      unreadLine('Mac Studio'),
      "Couldn't read the accounts on Mac Studio.",
    );
  });

  test('why a new agent is not started', () {
    expect(
      [
        startGoneLine('Work', 1),
        startGoneLine('ada@example.invalid', 2),
        startGoneLine(null, 3),
        startGoneLine(null, null),
        startUnreadLine('Mac Studio'),
        updateLine('Mac Studio'),
      ],
      [
        "Work's folder is gone. Choose another account.",
        "Account 2's folder is gone. Choose another account.",
        "Account 3's folder is gone. Choose another account.",
        "Account's folder is gone. Choose another account.",
        "Couldn't read the accounts on Mac Studio. Try again.",
        'Update Harness on Mac Studio.',
      ],
    );
  });

  group('an error', () {
    late Map<String, dynamic> answer;
    late AccountsController accounts;
    setUp(() {
      accounts = AccountsController(
        computers: () => const [
          (id: 'studio', name: 'Mac Studio', here: true, online: true),
        ],
        ask: (_, _, _) async => answer,
        agentName: (machineId, agentId) =>
            const {'a1': 'Fix the login', 'a2': 'Docs'}[agentId],
      );
    });

    test('of a remove', () async {
      Future<String?> line(
        Map<String, dynamic> reply, {
        String? name = 'Work',
      }) {
        answer = reply;
        return accounts.remove('studio', _account(name: name));
      }

      Future<String?> inUse(List<Object?> agents) =>
          line({'error': 'IN_USE', 'agents': agents});
      expect(await inUse(['a1']), 'Work is in use by Fix the login.');
      expect(
        await inUse(['a1', 'a2', 'a3']),
        'Work is in use by Fix the login and 2 more.',
      );
      // One this window has no name for is counted, and not the one that is named.
      expect(await inUse(['a3', 'a2']), 'Work is in use by Docs and 1 more.');
      expect(await inUse(['a3']), 'Work is in use by 1 agent.');
      expect(await inUse(['a3', 7]), 'Work is in use by 2 agents.');
      expect(await inUse(const []), 'Work is in use.');
      expect(
        await line({'error': 'SIGN_OUT_FAILED'}),
        'Work is still signed in, so it stays. Try again.',
      );
      expect(
        await line({'error': 'INTERNAL'}, name: 'me@example.invalid'),
        "Couldn't remove Account 2. Try again.",
      );
    });

    test('of an add', () async {
      Future<String?> line(
        String error, {
        AccountEngine engine = AccountEngine.claude,
      }) async {
        answer = {'error': error};
        return (await accounts.add('studio', engine, path: '/made/up')).error;
      }

      expect(await line('NOT_FOUND'), "That isn't a folder.");
      expect(await line('INVALID_PATH'), "Harness can't use that folder.");
      expect(
        await line('NOT_ANSWERING'),
        "Couldn't reach that folder. Try again.",
      );
      expect(await line('TOO_MANY'), 'Claude Code has 32 accounts already.');
      expect(
        await line('TOO_MANY', engine: AccountEngine.codex),
        'Codex has 32 accounts already.',
      );
      expect(await line('FAILED'), "Couldn't add the account. Try again.");
      expect(await line('UNSUPPORTED'), 'Update Harness on Mac Studio.');
      expect(await line('UNREACHABLE'), "Mac Studio isn't reachable.");
    });

    test('of a change', () async {
      Future<String?> line(Map<String, dynamic> reply) {
        answer = reply;
        return accounts.rename('studio', _account(), 'Work');
      }

      expect(await line({'error': 'NOT_FOUND'}), 'That account was removed.');
      expect(
        await line({'error': 'SERVICE_UNAVAILABLE'}),
        "Couldn't save that. Try again.",
      );
    });
  });
}
