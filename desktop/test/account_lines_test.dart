/// Every line of the accounts screen, word for word (#5661, the plan's "Copy, exact").
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/account_lines.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/accounts/accounts_models.dart';
import 'package:harness/state/machine_reach.dart' show computerOfflineLine;
import 'package:harness/usage/claude_usage_report.dart';
import 'package:harness/usage/codex_usage_report.dart';
import 'package:harness/usage/usage_account_key.dart';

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
  bool usageUnavailable = false,
  String? unknownLine,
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
  usageUnavailable: usageUnavailable,
  unknownLine: unknownLine,
);

AccountUsage _usage(
  double used, {
  Duration? resetsIn,
  Duration ago = Duration.zero,
}) => AccountUsage([
  AccountWindow(
    limit: AccountLimit.weekly,
    label: 'Weekly',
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

  test('a figure stands until its reset and says it however old (#6267)', () {
    const threeHours = Duration(hours: 3, minutes: 11);
    for (final (ago, said) in const [
      (Duration.zero, '61% used · resets in 3h 11m'),
      (Duration(minutes: 59, seconds: 59), '61% used · resets in 3h 11m'),
      (Duration(hours: 1), '61% used · resets in 3h 11m'),
      (Duration(hours: 14), '61% used · resets in 3h 11m'),
      (Duration(days: 3, hours: 5), '61% used · resets in 3h 11m'),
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
    // The week keeps its reset however old, and once it is over the 5-hour window never stands in for it (#6267).
    final session = AccountWindow(
      limit: AccountLimit.fiveHour,
      label: 'Session',
      usedPercent: 10,
      at: _now,
      resetsAt: _now.add(threeHours),
    );
    for (final (resetsIn, said) in const [
      (Duration(days: 2), '90% used · resets in 2d 0h'),
      (Duration.zero, 'Usage unavailable'),
    ]) {
      final both = AccountUsage([
        session,
        ..._usage(
          90,
          resetsIn: resetsIn,
          ago: const Duration(hours: 2),
        ).windows,
      ]);
      expect(usageLine(_account(), both, _now), said);
    }
    // A plan with no week says which window its figure is.
    expect(
      usageLine(_account(), AccountUsage([session]), _now),
      'Session 10% used · resets in 3h 11m',
    );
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
    // Read, and nothing said of it (#5819).
    expect(line(_account(usageUnavailable: true)), 'Usage unavailable');
    expect(line(_account(usageUnavailable: true), _usage(61)), '61% used');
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
    // Why its computer couldn't check it is its computer's to say, word for word (#6006).
    const why =
        "Codex may be waiting for keychain access. Allow it, then refresh.";
    expect(line(_account(state: AccountState.unknown, unknownLine: why)), why);
    expect(
      line(_account(unknownLine: why), _usage(4)),
      '4% used',
      reason: 'it is signed in',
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
    expect(computerOfflineLine('Mac Studio'), 'Mac Studio is offline.');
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
      // A count: each is named on its own line under it.
      expect(await inUse(['a1']), 'Work is in use by 1 agent.');
      expect(await inUse(['a1', 'a2', 'a3']), 'Work is in use by 3 agents.');
      expect(await inUse(['a3', 'a2']), 'Work is in use by 2 agents.');
      expect(await inUse(['a3']), 'Work is in use by 1 agent.');
      expect(await inUse(['a3', 7]), 'Work is in use by 2 agents.');
      expect(await inUse(const []), 'Work is in use.');
      expect(
        await line({'error': 'SIGN_OUT_FAILED'}),
        'Work is still signed in, so it stays. Try again.',
      );
      expect(
        await line({'error': 'FOLDER_NOT_REMOVED'}),
        "Couldn't delete Work's folder. Close any program using it, then try again.",
      );
      // Agents that can't go to System default now hold it (#5895): every one, each on its own line under this one.
      expect(
        await line({
          'error': 'AGENT_STAYS',
          'agents': [
            {'agentId': 'a1', 'why': 'busy'},
            {'agentId': 'a3', 'why': 'later'},
            {'agentId': 'a2', 'why': 'signed_out'},
          ],
        }),
        'Work is in use by 3 agents.',
      );
      expect(
        [
          for (final each in accounts.held('studio', 'a'))
            [each.agentId, each.said, each.switches],
        ],
        [
          [
            'a1',
            {'agentId': 'a1', 'why': 'busy'},
            true,
          ],
          [
            'a3',
            {'agentId': 'a3', 'why': 'later'},
            true,
          ],
          // System default can't take one while it is signed out.
          [
            'a2',
            {'agentId': 'a2', 'why': 'signed_out'},
            false,
          ],
        ],
      );
      // One shape alone: anything else is no answer this window reads.
      expect(
        await line({'error': 'AGENT_STAYS', 'agentId': 'a1', 'why': 'busy'}),
        "Couldn't remove Work. Try again.",
      );
      // The next try starts afresh.
      await line({'error': 'SIGN_OUT_FAILED'});
      expect(accounts.held('studio', 'a'), isEmpty);
      // Stopped agents never hold it: those whose conversation couldn't go stay in its folder, which is said under the
      // engine's accounts.
      expect(
        await line({
          'ok': true,
          'stays': [
            {'agentId': 'a1', 'why': 'other_copy'},
          ],
        }),
        isNull,
      );
      expect(
        accounts.staysNote('studio', AccountEngine.claude),
        "1 conversation stays in Work's folder.",
      );
      await line({
        'ok': true,
        'stays': [
          {'agentId': 'a1', 'why': 'other_copy'},
          {'agentId': 'a2', 'why': 'later'},
        ],
      });
      expect(
        accounts.staysNote('studio', AccountEngine.claude),
        "2 conversations stay in Work's folder.",
      );
      await line({'ok': true});
      expect(accounts.staysNote('studio', AccountEngine.claude), isNull);
      expect(
        await line({'error': 'INTERNAL'}, name: 'me@example.invalid'),
        "Couldn't remove Account 2. Try again.",
      );
    });

    // What Remove says of each agent that holds the account (#5895), by name, with the switch's own reason.
    test('of an agent that holds an account in its removal', () {
      final now = DateTime(2026, 12, 22, 13);
      String said(Map<String, dynamic> held) => heldLine(
        held,
        _account(name: 'Work'),
        (id) => const {'a1': 'Fix the login'}[id],
        now: now,
        h24: true,
      );
      String of(String why, [Map<String, dynamic> more = const {}]) =>
          said({'agentId': 'a1', 'why': why, ...more});
      // At work: the switch's own line, by its name (#6005), and by an older Harness's name for it.
      expect(of('busy'), "Fix the login is still working. Try when it's done.");
      expect(
        of('working'),
        "Fix the login is still working. Try when it's done.",
      );
      expect(
        of('asks'),
        'Fix the login is asking you something. Answer it first.',
      );
      expect(of('signed_out'), 'System default is signed out.');
      expect(of('draft'), 'Fix the login: Send or clear your text first.');
      // Its background commands are never ended for it.
      expect(
        of('commands', {'commands': 2}),
        'Fix the login has 2 background commands running.',
      );
      expect(
        of('two_panes'),
        'Fix the login: This conversation is open somewhere else. Close it first.',
      );
      expect(
        of('went_back'),
        'Fix the login: System default did not start. Still on Work.',
      );
      // When System default's limit ends, as every account line says it.
      expect(
        of('no_room', {
          'resetsAt': DateTime(2026, 12, 22, 15).millisecondsSinceEpoch,
        }),
        'Fix the login: System default hit its limit (resets 15:00) · Still on Work.',
      );
      expect(
        of('no_room'),
        'Fix the login: System default hit its limit · Still on Work.',
      );
      expect(
        said({'agentId': 'a3', 'why': 'unsure'}),
        "An agent: Couldn't switch to System default. Check the agent.",
      );
      // A reason only a newer Harness knows.
      expect(of('later'), "Fix the login can't go to System default now.");
    });

    test('of an add', () async {
      Future<String?> line(
        String error, {
        AccountEngine engine = AccountEngine.claude,
      }) async {
        answer = {'error': error};
        return (await accounts.add('studio', engine)).error;
      }

      expect(await line('TOO_MANY'), 'Claude Code has 32 accounts already.');
      expect(
        await line('TOO_MANY', engine: AccountEngine.codex),
        'Codex has 32 accounts already.',
      );
      expect(await line('FAILED'), "Couldn't add the account. Try again.");
      expect(await line('UNSUPPORTED'), 'Update Harness on Mac Studio.');
      expect(await line('UNREACHABLE'), "Mac Studio is offline.");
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

  group("an agent's account", () {
    // A Monday, at 1:40 in the afternoon where this runs.
    final now = DateTime(2026, 12, 21, 13, 40);
    final resets = DateTime(2026, 12, 21, 15, 45);

    String? line(
      AgentAccountShow show, {
      String? stop,
      SwitchWhy? why,
      String? from = 'Personal',
      String? to = 'Work',
      String? toId = 'work',
      DateTime? resetsAt,
      int commands = 0,
      int survivors = 0,
      bool messageLost = false,
      bool commandNotRun = false,
      bool paused = false,
      bool back = false,
      AccountEngine engine = AccountEngine.claude,
      bool h24 = false,
      bool asks = false,
    }) => agentAccountLine(
      AgentAccountState(
        show: show,
        stop: stop,
        why: why,
        to: toId,
        resetsAt: resetsAt,
        commands: commands,
        survivors: survivors,
        messageLost: messageLost,
        commandNotRun: commandNotRun,
        paused: paused,
        back: back,
      ),
      engine: engine,
      computer: 'Mac Studio',
      from: from,
      to: to,
      now: now,
      h24: h24,
      asks: asks,
    );

    test('when a limit resets, in 12 and 24 hours', () {
      for (final (at, h12, h24) in [
        (resets, '3:45 pm', '15:45'),
        (DateTime(2026, 12, 22, 0, 5), '12:05 am', '00:05'),
        (DateTime(2026, 12, 22, 12), '12:00 pm', '12:00'),
        (DateTime(2026, 12, 23, 9), 'Wed 9:00 am', 'Wed 09:00'),
        (DateTime(2026, 12, 31, 9, 30), 'Dec 31 9:30 am', 'Dec 31 09:30'),
      ]) {
        expect(resetTime(at, now, h24: false), h12);
        expect(resetTime(at, now, h24: true), h24);
        expect(resetTime(at.toUtc(), now, h24: false), h12);
      }
    });

    test('a limit, with a switch', () {
      const choice = AgentAccountShow.choice;
      expect(
        line(choice, resetsAt: resets),
        'Personal hit its limit (resets 3:45 pm)',
      );
      expect(
        line(choice, resetsAt: resets, h24: true),
        'Personal hit its limit (resets 15:45)',
      );
      expect(line(choice), 'Personal hit its limit');
      expect(
        line(choice, resetsAt: resets, commands: 2),
        'Personal hit its limit (resets 3:45 pm) · 2 background commands will stop',
      );
      expect(
        line(choice, commands: 1),
        'Personal hit its limit · 1 background command will stop',
      );
      expect(
        line(choice, why: SwitchWhy.signedOut, resetsAt: resets),
        'Personal hit its limit (resets 3:45 pm) · Sign in to Work on Mac Studio',
      );
    });

    test('a Codex limit says what Claude Code\'s does', () {
      for (final (why, commands, said) in [
        (null, 0, 'Personal hit its limit (resets 3:45 pm)'),
        (
          null,
          2,
          'Personal hit its limit (resets 3:45 pm) · 2 background commands will stop',
        ),
        (
          SwitchWhy.signedOut,
          0,
          'Personal hit its limit (resets 3:45 pm) · Sign in to Work on Mac Studio',
        ),
      ]) {
        expect(
          line(
            AgentAccountShow.choice,
            why: why,
            commands: commands,
            resetsAt: resets,
            engine: AccountEngine.codex,
          ),
          said,
        );
      }
    });

    test(
      'with no other account it names the engine, as no account has a name',
      () {
        for (final (engine, name) in [
          (AccountEngine.claude, 'Claude Code'),
          (AccountEngine.codex, 'Codex'),
        ]) {
          String? alone([DateTime? resetsAt]) => line(
            AgentAccountShow.choice,
            from: 'System default',
            to: null,
            toId: null,
            resetsAt: resetsAt,
            engine: engine,
          );
          expect(alone(resets), '$name hit its limit (resets 3:45 pm)');
          expect(alone(), '$name hit its limit');
        }
      },
    );

    test('every account at its limit', () {
      const none = AgentAccountShow.none;
      expect(
        line(none, resetsAt: resets),
        'Every Claude account hit its limit · Work resets 3:45 pm',
      );
      expect(line(none), 'Every Claude account hit its limit');
      expect(
        line(none, to: null, engine: AccountEngine.codex),
        'Every Codex account hit its limit',
      );
    });

    test('every other account paused: its own limit, and why none is next', () {
      expect(
        (kPause, kResume, kPaused, kOthersPaused),
        ('Pause', 'Resume', 'Paused', 'Others are paused'),
      );
      const none = AgentAccountShow.none;
      expect(
        line(none, to: null, toId: null, resetsAt: resets, paused: true),
        'Personal hit its limit (resets 3:45 pm) · Others are paused',
      );
      expect(
        line(none, to: null, toId: null, paused: true),
        'Personal hit its limit · Others are paused',
      );
      AccountChoice choice({required bool paused}) => AccountChoice(
        machineId: 'm',
        agentId: 'a',
        engine: AccountEngine.claude,
        state: AgentAccountState(show: none, stop: 'stop', paused: paused),
        from: 'Personal',
      );
      expect(limitNeed(choice(paused: true)), 'Personal hit its limit');
      expect(
        limitNeed(choice(paused: false)),
        'Every Claude account hit its limit',
      );
    });

    test('a switch that waits, goes on, and may not have gone on', () {
      expect(
        line(AgentAccountShow.waiting),
        'Switches to Work when this turn ends',
      );
      expect(line(AgentAccountShow.moving), 'Switching to Work…');
      // One that went through asks nothing, and says nothing (#5852).
      expect(line(AgentAccountShow.moved, stop: 'stop'), isNull);
      expect(line(AgentAccountShow.moved), isNull);
      expect(
        line(AgentAccountShow.moved, why: SwitchWhy.unsure),
        'Switched to Work. Check that it went on.',
      );
    });

    // It waits on the person then, not on the turn (#6023).
    test(
      'a switch that waits while a question is open says what it waits for',
      () {
        expect(
          line(AgentAccountShow.waiting, asks: true),
          'Switches to Work once you answer',
        );
        expect(
          line(AgentAccountShow.waiting, to: null, toId: null, asks: true),
          'Switches once you answer',
        );
        // Of no other state is that the line.
        expect(line(AgentAccountShow.moving, asks: true), 'Switching to Work…');
        expect(
          line(AgentAccountShow.refused, why: SwitchWhy.busy, asks: true),
          "The agent is still working. Try when it's done.",
        );
      },
    );

    test('a switch made at once: what it costs (#6398)', () {
      expect(nowLine(), 'Stops everything it runs. Unsent text is lost.');
      expect(nowLine(2), 'Stops everything they run. Unsent text is lost.');
      // The waiting line names no commands: a Now stops everything.
      expect(
        line(AgentAccountShow.waiting, commands: 2),
        'Switches to Work when this turn ends',
      );
    });

    test('what a Now left behind is said, and nothing after a smooth one (#6380, #6398)', () {
      const message = 'A waiting message was lost.';
      const command = 'A waiting command was not run.';
      String? moved({
        SwitchWhy? why,
        String? to = 'Work',
        int survivors = 0,
        bool messageLost = false,
        bool commandNotRun = false,
      }) => line(
        AgentAccountShow.moved,
        why: why,
        to: to,
        commands: 3,
        survivors: survivors,
        messageLost: messageLost,
        commandNotRun: commandNotRun,
      );
      expect(moved(), isNull);
      expect(moved(messageLost: true), 'On Work · $message');
      expect(moved(commandNotRun: true), 'On Work · $command');
      expect(
        moved(messageLost: true, commandNotRun: true),
        'On Work · $message $command',
      );
      expect(moved(survivors: 1), "On Work · 1 command didn't stop");
      expect(
        moved(to: null, survivors: 1),
        "Switched accounts · 1 command didn't stop",
      );
      expect(
        moved(survivors: 2, messageLost: true),
        "On Work · 2 commands didn't stop · $message",
      );
      expect(
        moved(to: null, messageLost: true),
        'Switched accounts · $message',
      );
      expect(
        moved(why: SwitchWhy.unsure, messageLost: true),
        'Switched to Work. Check that it went on. $message',
      );

      String? refused(
        SwitchWhy why, {
        int survivors = 0,
        bool messageLost = false,
        bool commandNotRun = false,
      }) => line(
        AgentAccountShow.refused,
        why: why,
        commands: 2,
        survivors: survivors,
        messageLost: messageLost,
        commandNotRun: commandNotRun,
      );
      // The agent's own row says that it stopped: its line says what that lost, once it is started again.
      expect(refused(SwitchWhy.stopped), isNull);
      expect(refused(SwitchWhy.stopped, messageLost: true), message);
      expect(
        refused(SwitchWhy.stopped, survivors: 1, commandNotRun: true),
        "1 command didn't stop. $command",
      );
      const back = 'Work did not start. Still on Personal.';
      expect(refused(SwitchWhy.wentBack), back);
      expect(refused(SwitchWhy.wentBack, messageLost: true), '$back $message');
      expect(
        refused(
          SwitchWhy.wentBack,
          survivors: 1,
          messageLost: true,
          commandNotRun: true,
        ),
        "$back 1 command didn't stop. $message $command",
      );
      // Refused by the lab once it was there: a line with no full stop of its own gets one.
      expect(
        refused(SwitchWhy.loginExpired, messageLost: true),
        'Sign in to Work on Mac Studio. $message',
      );
    });

    test('why it was not made', () {
      String? refused(
        SwitchWhy why, {
        AccountEngine engine = AccountEngine.claude,
      }) => line(
        AgentAccountShow.refused,
        why: why,
        resetsAt: why == SwitchWhy.noRoom ? resets : null,
        commands: why == SwitchWhy.commands ? 2 : 0,
        engine: engine,
      );
      expect(
        {for (final why in SwitchWhy.values) why: refused(why)},
        {
          SwitchWhy.draft: 'Send or clear your text first',
          SwitchWhy.commands: '2 background commands will stop',
          SwitchWhy.otherCopy:
              'Work already has another copy of this conversation',
          SwitchWhy.twoPanes:
              'This conversation is open somewhere else. Close it first.',
          SwitchWhy.signedOut: 'Sign in to Work on Mac Studio',
          SwitchWhy.busy: "The agent is still working. Try when it's done.",
          SwitchWhy.asks: 'The agent is asking you something. Answer it first.',
          SwitchWhy.waited: "Its turn didn't end in 30 minutes. Try again.",
          SwitchWhy.disk: 'Not enough disk space to switch',
          SwitchWhy.wentBack: 'Work did not start. Still on Personal.',
          SwitchWhy.labRefused:
              "Claude Code can't continue this conversation on Work",
          // The agent may be on either.
          SwitchWhy.unsure: "Couldn't switch to Work. Check the agent.",
          // The pane of a stopped agent says that itself.
          SwitchWhy.stopped: null,
          SwitchWhy.noRoom:
              'Work hit its limit (resets 3:45 pm) · Still on Personal',
          SwitchWhy.historyApart:
              'Work keeps its own history. Still on Personal.',
          SwitchWhy.notReady: "Couldn't switch just now. Try again.",
          SwitchWhy.homeUnknown: "Can't tell which account this agent is on.",
          SwitchWhy.newer: "Couldn't switch. Try again.",
          SwitchWhy.paused: 'Work is paused',
          // Its login there no longer works (#6030): as one signed out.
          SwitchWhy.loginExpired: 'Sign in to Work on Mac Studio',
        },
      );
      expect(
        refused(SwitchWhy.labRefused, engine: AccountEngine.codex),
        "Codex can't continue this conversation on Work",
      );
      // Codex refused it there, and Harness took it back where it was (#5900).
      expect(
        line(
          AgentAccountShow.refused,
          why: SwitchWhy.labRefused,
          back: true,
          engine: AccountEngine.codex,
        ),
        "Codex can't continue this conversation on Work. Still on Personal.",
      );
      // What a Now lost before that is said behind it (#6398).
      expect(
        line(
          AgentAccountShow.refused,
          why: SwitchWhy.labRefused,
          back: true,
          messageLost: true,
          engine: AccountEngine.codex,
        ),
        "Codex can't continue this conversation on Work. Still on Personal. "
        'A waiting message was lost.',
      );
      expect(line(AgentAccountShow.refused), isNull);
    });

    test('commands that were not counted before are told with the limit', () {
      String? more({String? stop = 'stop', DateTime? resetsAt}) => line(
        AgentAccountShow.refused,
        stop: stop,
        why: SwitchWhy.commands,
        resetsAt: resetsAt,
        commands: 1,
      );
      expect(
        more(resetsAt: resets),
        'Personal hit its limit (resets 3:45 pm) · 1 background command will stop',
      );
      expect(more(), 'Personal hit its limit · 1 background command will stop');
      // Picked by hand, at no limit.
      expect(more(stop: null), '1 background command will stop');
    });

    test('an account nobody can name is said without one', () {
      String? nameless(AgentAccountShow show, [SwitchWhy? why]) =>
          line(show, why: why, from: null, to: null, resetsAt: resets);
      expect(
        nameless(AgentAccountShow.choice),
        'This account hit its limit (resets 3:45 pm)',
      );
      expect(
        nameless(AgentAccountShow.none),
        'Every Claude account hit its limit · first reset 3:45 pm',
      );
      expect(
        nameless(AgentAccountShow.waiting),
        'Switches when this turn ends',
      );
      expect(nameless(AgentAccountShow.moving), 'Switching…');
      expect(nameless(AgentAccountShow.moved), isNull);
      expect(
        nameless(AgentAccountShow.refused, SwitchWhy.wentBack),
        'The next account did not start. Still on this account.',
      );
      expect(
        nameless(AgentAccountShow.refused, SwitchWhy.signedOut),
        'Sign in to the next account on Mac Studio',
      );
    });

    test('its buttons', () {
      expect(switchToLabel('Work'), 'Switch to Work');
      expect(switchToLabel(null), 'Switch');
      expect(goBackLabel('Personal'), 'Go back to Personal');
      expect(goBackLabel(null), 'Go back');
      expect(
        (kWait, kNotNow, kUseCodex, kCancelSwitch),
        ('Wait', 'Not now', 'Use Codex', 'Cancel'),
      );
    });

    test('why a tap was not taken', () {
      String? error(Object? code) => switchError({'error': code}, 'Mac Studio');
      expect(error('UNREACHABLE'), "Mac Studio is offline.");
      expect(error('UNSUPPORTED'), 'Update Harness on Mac Studio.');
      expect(error('INTERNAL'), "Couldn't switch the account. Try again.");
    });
  });

  // A move of every agent names each one that stayed, and why, in a few words (#5979, #5993).
  test('why an agent stayed, in a few words', () {
    String? why(
      SwitchWhy? why, {
      AccountEngine engine = AccountEngine.claude,
      String? back,
    }) => stayedWhy(why, 'Work', engine: engine, back: back);
    expect(why(SwitchWhy.busy), 'Still working');
    expect(why(SwitchWhy.asks), 'Asking you');
    expect(why(SwitchWhy.notReady), 'Not ready just now');
    expect(
      why(SwitchWhy.notReady, engine: AccountEngine.codex),
      'Not ready just now',
    );
    expect(
      why(SwitchWhy.twoPanes, engine: AccountEngine.codex),
      'Open in two places',
    );
    expect(why(SwitchWhy.homeUnknown), "Can't tell its account");
    expect(why(SwitchWhy.newer), "Couldn't switch");
    expect(why(null), "Couldn't switch");
    // The lab's own refusal, in its engine's name, as the agent's line says it; back where it was, also where (#5900).
    expect(
      why(SwitchWhy.labRefused),
      "Claude Code can't continue this conversation on Work",
    );
    expect(
      why(SwitchWhy.labRefused, engine: AccountEngine.codex),
      "Codex can't continue this conversation on Work",
    );
    expect(
      why(SwitchWhy.labRefused, engine: AccountEngine.codex, back: 'Personal'),
      "Codex can't continue this conversation on Work. Still on Personal.",
    );
  });

  // One line for one state (#6005): an agent at work is told what the dial tells it (cli/src/accounts/__fixtures__/lines.json).
  test("an agent at work, in the dial's words", () {
    final cases =
        (jsonDecode(
              File('../cli/src/accounts/__fixtures__/lines.json')
                  .readAsStringSync(),
            ) as Map<String, dynamic>)['cases']
            as List<dynamic>;
    final dial =
        cases.firstWhere((each) => each['parts']['why'] == 'busy')['line']
            as String;
    expect(busyLine('The agent'), '${dial.replaceFirst(' · ', '. ')}.');
    expect(
      switchWhyLine(
        SwitchWhy.busy,
        engine: AccountEngine.claude,
        computer: 'Mac Studio',
      ),
      busyLine('The agent'),
    );
  });

  // Both apps say the same of the same agent (#6156): the phone's test reads these rows too.
  test(
    'a row about an agent names its account only when it is an added one',
    () {
      final rows =
          (jsonDecode(
                File('../cli/src/accounts/__fixtures__/lines.json')
                    .readAsStringSync(),
              ) as Map<String, dynamic>)['rows']
              as List<dynamic>;
      expect(rows, isNotEmpty);
      for (final row in rows) {
        final engine = AccountEngine.values.byName(row['engine'] as String);
        expect(
          agentAccountLabel(
            [
              for (final each in row['accounts'] as List<dynamic>)
                EngineAccount(
                  id: accountId(
                    engine.name,
                    each['home'] as String? ?? 'default',
                  ),
                  engine: engine,
                  isDefault: each['default'] == true,
                  number: each['number'] as int?,
                  name: each['name'] as String?,
                  state: AccountState.signedIn,
                ),
            ],
            engine,
            row['home'] as String?,
          ),
          row['label'],
          reason: row['name'] as String,
        );
      }
    },
  );

  // An account's one figure is its week, on both apps (#6267), and it is Limited while an agent was stopped at its limit or its
  // 5-hour window or week is spent: the phone's test reads these cases too.
  test('the line and the bar of an account say its week', () {
    final file = jsonDecode(
      File('../cli/src/accounts/__fixtures__/lines.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final now = DateTime.fromMillisecondsSinceEpoch(file['now'] as int);
    final cases = file['usage'] as List<dynamic>;
    expect(cases, isNotEmpty);
    for (final each in cases.cast<Map<String, dynamic>>()) {
      final account = EngineAccounts.listFrom({
        'engines': [
          {
            'engine': 'claude',
            'accounts': [
              {
                'id': 'default',
                'state': 'in',
                'limitedUntil': each['limitedUntil'],
                'usage': each['windows'],
              },
            ],
          },
        ],
      })!.single.accounts.single;
      final name = each['name'] as String;
      expect(
        usageLine(account, account.usage, now),
        each['line'],
        reason: name,
      );
      expect(
        account.usage?.shown(now)?.usedPercent,
        (each['bar'] as num?)?.toDouble(),
        reason: name,
      );
      expect(
        isLimited(account, account.usage, now),
        each['limited'],
        reason: name,
      );
    }
  });

  // The lab's own answer says the same (#6267): a spent 5-hour window or week whose reset is ahead is "Limited", over the
  // week's bar, wherever that answer is printed. The phone's test reads these cases too.
  test("a lab's answer says Limited while a limit stops the account", () {
    final file = jsonDecode(
      File('../cli/src/accounts/__fixtures__/lines.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final now = DateTime.fromMillisecondsSinceEpoch(file['now'] as int);
    final cases = file['answers'] as List<dynamic>;
    expect(cases, isNotEmpty);
    for (final each in cases.cast<Map<String, dynamic>>()) {
      final reading = each['engine'] == 'codex'
          ? codexUsageFromAnswer(statusCode: 200, body: each['answer'])
          : claudeUsageFromAnswer(statusCode: 200, body: each['answer']);
      final name = each['name'] as String;
      expect(reading.figureLine(now), each['line'], reason: name);
      expect(reading.limitedUntil(now) != null, each['limited'], reason: name);
      expect(
        reading.figure?.usedPercent,
        (each['bar'] as num).toDouble(),
        reason: name,
      );
    }
  });
}
