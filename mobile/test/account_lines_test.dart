/// What the phone says of an agent's account: the Desktop's words for each case (#5661, the plan's "Copy, exact"; its own
/// test is desktop/test/account_lines_test.dart).
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/usage/claude_usage_source.dart';
import 'package:harness_mobile/usage/codex_usage_source.dart';

void main() {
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
    bool switchesAgents = true,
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
    switchesAgents: switchesAgents,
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

  // On a computer that doesn't say its Codex agents switch (Harness 0.7.85), as before #5900 (#5982).
  test('a Codex limit is said alone where no switch is offered', () {
    for (final (why, commands) in [
      (null, 0),
      (null, 2),
      (SwitchWhy.signedOut, 0),
    ]) {
      expect(
        line(
          AgentAccountShow.choice,
          why: why,
          commands: commands,
          resetsAt: resets,
          engine: AccountEngine.codex,
          switchesAgents: false,
        ),
        'Personal hit its limit (resets 3:45 pm)',
      );
    }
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

  test('none with paused: its own limit, and the others are paused', () {
    const none = AgentAccountShow.none;
    expect(
      line(none, resetsAt: resets, to: null, toId: null, paused: true),
      'Personal hit its limit (resets 3:45 pm) · Others are paused',
    );
    expect(
      line(none, to: null, toId: null, paused: true),
      'Personal hit its limit · Others are paused',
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

  test('a switch made at once: what it costs, and the line after (#5869)', () {
    expect(nowLine(), 'Stops everything it runs. Unsent text is lost.');
    expect(nowLine(2), 'Stops everything they run. Unsent text is lost.');
    // The waiting line names no commands: a Now stops everything.
    expect(
      line(AgentAccountShow.waiting, commands: 2),
      'Switches to Work when this turn ends',
    );
    String? moved(int survivors, {String? to = 'Work'}) =>
        line(AgentAccountShow.moved, to: to, commands: 3, survivors: survivors);
    expect(moved(0), isNull);
    expect(moved(1), "On Work · 1 command didn't stop");
    expect(moved(2), "On Work · 2 commands didn't stop");
    expect(moved(1, to: null), "Switched accounts · 1 command didn't stop");
  });

  test('what a Now could not take along is said, and nothing after a smooth one (#6398)', () {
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
      commands: 2,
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
      moved(survivors: 2, messageLost: true),
      "On Work · 2 commands didn't stop · $message",
    );
    expect(moved(to: null, messageLost: true), 'Switched accounts · $message');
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
    expect(nameless(AgentAccountShow.waiting), 'Switches when this turn ends');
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

  test("an add's and a removal's refusals, in the Desktop's words", () {
    const claude = AccountEngine.claude, computer = 'Mac Studio';
    expect(
      addError('TOO_MANY', claude, computer),
      'Claude Code has 32 accounts already.',
    );
    expect(
      addError('TOO_MANY', AccountEngine.codex, computer),
      'Codex has 32 accounts already.',
    );
    expect(addError('UNREACHABLE', claude, computer), 'Mac Studio is offline.');
    expect(
      addError('UNSUPPORTED', claude, computer),
      'Update Harness on Mac Studio.',
    );
    expect(
      addError('INTERNAL', claude, computer),
      "Couldn't add the account. Try again.",
    );
    expect(
      addError(null, claude, computer),
      "Couldn't add the account. Try again.",
    );

    final work = EngineAccounts.listFrom({
      'engines': [
        {
          'engine': 'claude',
          'accounts': [
            {'id': 'system'},
            {'id': 'work', 'number': 1, 'name': 'Work'},
          ],
        },
      ],
    }, now)!.single.accounts.last;
    String remove(Map<String, dynamic> answer) =>
        removeError(answer, work, computer);
    // A count: each agent is named on its own line under it (#5895).
    expect(
      remove({
        'error': 'IN_USE',
        'agents': ['a1', 'a2'],
      }),
      'Work is in use by 2 agents.',
    );
    expect(
      remove({
        'error': 'IN_USE',
        'agents': ['a1'],
      }),
      'Work is in use by 1 agent.',
    );
    expect(
      remove({
        'error': 'AGENT_STAYS',
        'agents': [
          {'agentId': 'a1', 'why': 'busy'},
          {'agentId': 'a2', 'why': 'draft'},
        ],
      }),
      'Work is in use by 2 agents.',
    );
    expect(remove({'error': 'IN_USE'}), 'Work is in use.');
    expect(
      remove({'error': 'SIGN_OUT_FAILED'}),
      'Work is still signed in, so it stays. Try again.',
    );
    expect(
      remove({'error': 'FOLDER_NOT_REMOVED'}),
      "Couldn't delete Work's folder. Close any program using it, then try again.",
    );
    expect(remove({'error': 'INTERNAL'}), "Couldn't remove Work. Try again.");
    expect(remove({'error': 'UNREACHABLE'}), 'Mac Studio is offline.');
    expect(remove({'error': 'UNSUPPORTED'}), 'Update Harness on Mac Studio.');

    expect(updateError('NOT_FOUND', computer), kAccountRemoved);
    expect(removeTitle(work), 'Remove Work?');

    // Its running agents move to System default, their background commands stopping as with Move all.
    const removing =
        'Its folder and sign-in are deleted. Its conversations stay.';
    expect(removeLine(work), removing);
    expect(
      removeLine(
        EngineAccounts.listFrom({
          'engines': [
            {
              'engine': 'claude',
              'accounts': [
                {'id': 'system'},
                {
                  'id': 'work',
                  'number': 1,
                  'name': 'Work',
                  'agents': ['a1'],
                },
              ],
            },
          ],
        }, now)!.single.accounts.last,
      ),
      '$removing Background commands stop; each agent is told to start them '
      'again.',
    );

    // Each agent that holds it, as the Desktop says it.
    String held(Map<String, dynamic> said) => heldLine(
      said,
      work,
      (id) => {'a1': 'Fix login'}[id],
      now: now,
      h24: true,
    );
    // At work: the switch's own line, by its name (#6005), and by an older Harness's name for it.
    expect(
      held({'agentId': 'a1', 'why': 'busy'}),
      "Fix login is still working. Try when it's done.",
    );
    expect(
      held({'agentId': 'a1', 'why': 'working'}),
      "Fix login is still working. Try when it's done.",
    );
    expect(
      held({'agentId': 'a1', 'why': 'asks'}),
      'Fix login is asking you something. Answer it first.',
    );
    expect(
      held({'agentId': 'a2', 'why': 'draft'}),
      'An agent: Send or clear your text first.',
    );
    expect(
      held({'agentId': 'a1', 'why': 'commands', 'commands': 2}),
      'Fix login has 2 background commands running.',
    );
    expect(
      held({'agentId': 'a1', 'why': 'signed_out'}),
      'System default is signed out.',
    );
    expect(
      held({
        'agentId': 'a1',
        'why': 'no_room',
        'resetsAt': now.add(const Duration(hours: 1)).millisecondsSinceEpoch,
      }),
      'Fix login: System default hit its limit (resets 14:40) · Still on Work.',
    );
    expect(
      held({'agentId': 'a1', 'why': 'later'}),
      "Fix login can't go to System default now.",
    );
    expect(staysLine(1, work), "1 conversation stays in Work's folder.");
    expect(staysLine(2, work), "2 conversations stay in Work's folder.");
  });

  test('signing in to an account, and one signed in elsewhere only', () {
    const team = AccountElsewhere(key: 'team', name: 'Team', computers: ['n']);
    expect(elsewhereName(team), 'Team');
    expect(
      elsewhereName(const AccountElsewhere(key: 'k', number: 3)),
      'Account 3',
    );
    expect(
      elsewhereName(
        const AccountElsewhere(
          key: 'k',
          number: 3,
          name: 'ada@example.invalid',
        ),
      ),
      'Account 3',
    );
    expect(signInOnLine(team, 'Laptop'), 'Sign in to Team on Laptop');
    expect(useAccountLine('Work'), 'Use Work.');
    expect(signsOutLine('Work'), 'This signs Work out until you finish.');
    expect(
      notAnsweringLine('Work'),
      "Couldn't reach Work's folder. Try again.",
    );
    expect(kNotAnswering, "Couldn't reach that folder. Try again.");
    expect(
      shellUnreadLine('Laptop'),
      "Couldn't read your shell's setup on Laptop. Try again.",
    );
    expect(kSystemDefault, 'System default');
  });

  test('an account id is the CLI\'s: the shared vector', () {
    // The CLI's profileId (claudeHomes.ts) and the Desktop's accountId read the same file.
    final vectors =
        jsonDecode(
              File('../cli/src/engines/__fixtures__/account-id-vectors.json')
                  .readAsStringSync(),
            )['vectors']
            as List;
    expect(vectors, isNotEmpty);
    for (final each in vectors.cast<Map<String, dynamic>>()) {
      expect(
        accountId(each['engine'] as String, each['pathOrDefault'] as String),
        each['id'],
        reason: '${each['engine']} ${each['pathOrDefault']}',
      );
    }
  });
  // A new agent's Account picker (#5952): the Desktop's words for an account nobody can pick, a pick gone bad, and a CLI
  // that can't offer one.
  test('a new agent\'s account: why it can\'t be picked, and what to do', () {
    EngineAccount account(String state, {bool isDefault = false}) =>
        EngineAccounts.listFrom({
          'engines': [
            {
              'engine': 'codex',
              'accounts': [
                {'id': 'system', 'state': isDefault ? state : 'in'},
                {'id': 'work', 'name': 'Work', 'state': state},
              ],
            },
          ],
        }, now)!.single.accounts[isDefault ? 0 : 1];
    expect(unusableLine(account('in')), isNull);
    expect(unusableLine(account('out')), kNotSignedIn);
    expect(unusableLine(account('missing')), kFolderNotFound);
    expect(unusableLine(account('out', isDefault: true)), isNull);
    expect(kNotSignedIn, 'Not signed in');
    expect(kFolderNotFound, 'Folder not found');
    expect(kSystemDefault, 'System default');
    expect(
      pickedAccountLine(kNotSignedIn),
      'Not signed in. Choose an account.',
    );
    expect(
      pickedAccountLine(null),
      'This account is unavailable. Choose an account.',
    );
    expect(
      pickUpdateLine('Mac Studio'),
      'Update Harness CLI on Mac Studio to choose an account.',
    );
  });

  // What Remove does (#5896): a folder Harness made is signed out and deleted, one the person linked keeps its files. An
  // older CLI never says which: its row is taken as made.
  test('Remove says what goes of a made folder and of a linked one', () {
    EngineAccount account(Object? made) => EngineAccounts.listFrom({
      'engines': [
        {
          'engine': 'claude',
          'accounts': [
            {'id': 'system', 'state': 'in'},
            {'id': 'work', 'name': 'Work', 'state': 'in', 'made': ?made},
          ],
        },
      ],
    }, now)!.single.accounts[1];
    expect(
      removeLine(account(true)),
      'Its folder and sign-in are deleted. Its conversations stay.',
    );
    expect(removeLine(account(false)), 'Its files stay.');
    expect(removeLine(account(null)), kRemoveLine);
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

  // The same table as the Desktop's rows (#6156).
  group('a row of an agent names its account:', () {
    final rows =
        (jsonDecode(
              File('../cli/src/accounts/__fixtures__/lines.json')
                  .readAsStringSync(),
            ) as Map<String, dynamic>)['rows']
            as List<dynamic>;
    for (final row in rows.cast<Map<String, dynamic>>()) {
      test(row['name'], () {
        final engine = AccountEngine.of(row['engine'] as String)!;
        final accounts = EngineAccounts.listFrom({
          'engines': [
            {
              'engine': engine.name,
              'accounts': [
                for (final each in row['accounts'] as List<dynamic>)
                  {
                    'id': accountId(
                      engine.name,
                      each['default'] == true
                          ? 'default'
                          : each['home'] as String,
                    ),
                    'number': each['number'],
                    'name': each['name'],
                  },
              ],
            },
          ],
        }, now)!.single.accounts;
        expect(
          agentAccountLabel(accounts, engine, row['home'] as String?),
          row['label'],
        );
      });
    }
  });

  // The Desktop's cases (#6267): an account's one figure is its week.
  group('the line and the bar of an account say its week:', () {
    final file = jsonDecode(
      File('../cli/src/accounts/__fixtures__/lines.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final now = DateTime.fromMillisecondsSinceEpoch(file['now'] as int);
    final cases = file['usage'] as List<dynamic>;
    test('the table has cases', () => expect(cases, isNotEmpty));
    for (final each in cases.cast<Map<String, dynamic>>()) {
      test(each['name'], () {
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
        }, now)!.single.accounts.single;
        expect(usageLine(account, account.usage, now), each['line']);
        expect(
          account.usage?.shown(now)?.usedPercent,
          (each['bar'] as num?)?.toDouble(),
        );
        expect(
          limitedUntil(account, account.usage, now) != null,
          each['limited'],
        );
      });
    }
  });

  // The Desktop's cases for the lab's own answer (#6267): a spent 5-hour window or week whose reset is ahead is "Limited",
  // over the week's bar.
  group("a lab's answer says Limited while a limit stops the account:", () {
    final file = jsonDecode(
      File('../cli/src/accounts/__fixtures__/lines.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final now = DateTime.fromMillisecondsSinceEpoch(file['now'] as int);
    final cases = file['answers'] as List<dynamic>;
    test('the table has cases', () => expect(cases, isNotEmpty));
    for (final each in cases.cast<Map<String, dynamic>>()) {
      test(each['name'], () {
        final reading = each['engine'] == 'codex'
            ? codexUsageFromAnswer(statusCode: 200, body: each['answer'])
            : claudeUsageFromAnswer(statusCode: 200, body: each['answer']);
        expect(reading.figureLine(now), each['line']);
        expect(reading.limitedUntil(now) != null, each['limited']);
        expect(reading.figure?.usedPercent, (each['bar'] as num).toDouble());
      });
    }
  });
}
