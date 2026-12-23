/// What the phone holds of its agents' accounts (#5661): the names their computer gives its owner, read once.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';

import 'account_fixture.dart' show Json, choiceState, namedChoice;
import 'accounts_list_fixture.dart' show FakeAccounts, accountJson;

/// `m`'s list of Claude Code's accounts: System default, [here] and those signed in elsewhere only.
Json _list({List<Json> here = const [], List<Json> notHere = const []}) => {
  'engines': [
    {
      'engine': 'claude',
      'accounts': [accountJson('system'), ...here],
      'newAgents': 'system',
      'notHere': notHere,
    },
  ],
};

/// Computers that answer when the test says so.
class _Fixture {
  _Fixture() {
    controller = AccountsController(
      ask: (machine, type, payload) {
        final answer = Completer<Json>();
        asked.add((
          machine: machine,
          type: type,
          payload: payload,
          answer: answer,
        ));
        return answer.future;
      },
      canAsk: (_) => online,
      nameOf: (_) => 'Mac Studio',
      computers: () => const ['m'],
    )..addListener(() => changes++);
    addTearDown(controller.dispose);
  }

  final asked =
      <({String machine, String type, Json payload, Completer<Json> answer})>[];
  int changes = 0;
  bool online = true;
  late final AccountsController controller;

  int reads([String machine = 'm']) => asked
      .where(
        (each) => each.machine == machine && each.type == 'accounts_choices',
      )
      .length;

  Future<void> answer(Json reply) async {
    asked.last.answer.complete(reply);
    await pumpEventQueue();
  }

  /// The last question of [type] that has no answer yet, answered.
  Future<void> answerLast(String type, Json reply) async {
    asked
        .lastWhere((each) => each.type == type && !each.answer.isCompleted)
        .answer
        .complete(reply);
    await pumpEventQueue();
  }

  /// The lists asked for; not the counts of agents still moving (`{left: true}`), which an agent's frame asks.
  int lists() => asked
      .where(
        (each) => each.type == 'accounts_list' && each.payload['left'] != true,
      )
      .length;

  void frame(Json? state, {String machine = 'm', String agent = 'b'}) {
    final read = AgentAccountState.read(state);
    if (read == null) return controller.agentGone(machine, agent);
    controller.agentRead(machine, agent, AccountEngine.claude, read);
  }

  AccountChoice? choice([String machine = 'm', String agent = 'b']) =>
      controller.choice(machine, agent);

  (String?, String?) get names => (choice()?.from, choice()?.to);
}

void main() {
  test('a state that changed has the names read once', () async {
    final f = _Fixture();
    expect(f.choice(), isNull);
    f.frame(choiceState);
    f.frame(choiceState);
    expect(f.reads(), 1);
    expect(f.asked.single.payload, isEmpty);
    // It is a choice before its names are known.
    expect((f.names, f.choice()!.isNaming), ((null, null), true));
    await f.answer(namedChoice(codex: true));
    expect((f.names, f.choice()!.isNaming), (('Personal', 'Work'), false));
    expect(f.choice()!.codex, isTrue);
    f.frame(choiceState);
    expect(f.reads(), 1);
    // A switch that goes on is told with the names it was offered with: no choice has them now.
    f.frame({...choiceState, 'show': 'moving'}..remove('to'));
    expect(f.names, ('Personal', 'Work'));
    expect(f.reads(), 1);
    f.frame(null);
    expect(f.choice(), isNull);
  });

  test('an email is never a name', () async {
    final f = _Fixture();
    f.frame(choiceState);
    await f.answer(
      namedChoice(from: 'ada@example.invalid', to: 'grace@example.invalid'),
    );
    expect((f.names, f.choice()!.isNaming), ((null, null), false));
  });

  test('many agents are one question at a time for each computer', () async {
    final f = _Fixture();
    for (var i = 0; i < 20; i++) {
      f.frame(choiceState, agent: 'a$i');
    }
    f.frame(choiceState, machine: 'other');
    expect((f.reads(), f.reads('other')), (1, 1));
    f.asked.first.answer.complete(namedChoice(agentId: 'a0'));
    await pumpEventQueue();
    // For those that came while it was asked.
    expect(f.reads(), 2);
    await f.answer(namedChoice(agentId: 'a19'));
    expect(f.reads(), 2);
    expect(f.choice('m', 'a19')!.to, 'Work');
  });

  test('what is said of an earlier limit names nothing at the next', () async {
    final f = _Fixture();
    f.frame(choiceState);
    f.frame({...choiceState, 'stop': 'stop-2'});
    await f.answer(namedChoice());
    expect(f.names, (null, null));
    await f.answer(namedChoice(stop: 'stop-2'));
    expect(f.names, ('Personal', 'Work'));
  });

  test(
    'a computer without them is asked again only once it reconnects',
    () async {
      final f = _Fixture();
      f.frame(choiceState);
      await f.answer(const {'error': 'UNSUPPORTED'});
      f.frame({...choiceState, 'stop': 'stop-2'});
      f.frame({...choiceState, 'stop': 'stop-3'});
      expect(f.reads(), 1);
      f.controller.machineConnected('m');
      expect(f.reads(), 2);
    },
  );

  test(
    'a reconnect reads the names again, and drops an answer from before',
    () async {
      final f = _Fixture();
      f.frame(choiceState);
      final before = f.asked.single.answer;
      f.controller.machineConnected('m');
      expect(f.reads(), 2);
      before.complete(namedChoice(to: 'Old'));
      await pumpEventQueue();
      expect(f.names, (null, null));
      await f.answer(namedChoice());
      f.controller.machineConnected('m');
      // Meanwhile it is called what it was.
      expect((f.names, f.reads()), (('Personal', 'Work'), 3));
      await f.answer(namedChoice(to: 'Lab'));
      expect(f.names, ('Personal', 'Lab'));
    },
  );

  test('with nothing to name, a reconnect asks nothing', () {
    final f = _Fixture();
    f.controller.machineConnected('m');
    f.frame({'show': 'moving', 'to': 'id-to'});
    f.controller.machineConnected('m');
    expect(f.asked, isEmpty);
  });

  test('a service that is late is asked a few times, and no more', () {
    fakeAsync((time) {
      final f = _Fixture();
      f.frame(choiceState);
      for (var i = 0; i < 4; i++) {
        f.asked.last.answer.complete(const {'error': 'SERVICE_UNAVAILABLE'});
        time.elapse(const Duration(minutes: 1));
      }
      expect(f.reads(), 4);
      time.elapse(const Duration(days: 1));
      expect(f.reads(), 4);
    });
  });

  test('a computer that was removed, and a sign-out, leave nothing', () async {
    final f = _Fixture();
    f.frame(choiceState);
    f.frame(choiceState, machine: 'other');
    // A switch asked for by hand on each, not answered yet: its answer says nothing then.
    final work = EngineAccounts.listFrom(
      FakeAccounts({
        'claude': [accountJson('id-to')],
      }).list,
      DateTime.now(),
    )!.single.accounts.single;
    final picks = {
      for (final machine in ['m', 'other'])
        machine: f.controller.switchAgent(machine, 'b', to: work),
    };
    void refuse(String machine) => f.asked
        .singleWhere(
          (each) => each.machine == machine && each.type == 'accounts_switch',
        )
        .answer
        .complete(const {'error': 'REFUSED', 'why': 'draft'});
    const none = (refused: null, error: null);
    f.controller.machineGone('m');
    expect((f.choice(), f.choice('other') != null), (null, true));
    refuse('m');
    expect(await picks['m'], none);
    f.controller.reset();
    expect(f.choice('other'), isNull);
    refuse('other');
    expect(await picks['other'], none);
    final changes = f.changes;
    for (final each in f.asked) {
      if (!each.answer.isCompleted) each.answer.complete(namedChoice());
    }
    await pumpEventQueue();
    expect(f.changes, changes);
  });

  test('a Pause is one request, and shows on every computer that has the '
      'account until each says it', () async {
    final (:controller, :lists, :updates, :paused) = _twoComputers();
    controller.open();
    await pumpEventQueue();
    expect(
      [paused('m'), paused('n')],
      [
        [false, false],
        [false, false],
      ],
    );
    final work = controller.of('m').single.accounts[1];
    unawaited(controller.pause('m', work, true));
    expect(updates.single.machine, 'm');
    expect(updates.single.payload, {
      'engine': 'claude',
      'action': 'pause',
      'id': 'm-work',
      'paused': true,
    });
    expect(
      [paused('m'), paused('n')],
      [
        [false, true],
        [false, true],
      ],
    );

    lists['m'] = _listOf([
      _account('m-system', 'own'),
      _account('m-work', 'work', paused: true),
    ]);
    updates.single.answer.complete(lists['m']!);
    await pumpEventQueue();
    // `n` has not heard it yet.
    await controller.refresh();
    expect(
      [paused('m'), paused('n')],
      [
        [false, true],
        [false, true],
      ],
    );
    // Once it says it, what it says later is the word.
    lists['n'] = _listOf([
      _account('n-system', 'other'),
      _account('n-work', 'work', paused: true),
    ]);
    await controller.refresh();
    lists['n'] = _listOf([
      _account('n-system', 'other'),
      _account('n-work', 'work'),
    ]);
    await controller.refresh();
    expect(
      [paused('m'), paused('n')],
      [
        [false, true],
        [false, false],
      ],
    );
    expect(updates, hasLength(1));
  });

  // A computer that refused it has nothing paused: the other one, which listed the account, shows it as it was.
  test('a refused Pause rolls back on the other computer too', () async {
    final (:controller, :lists, :updates, :paused) = _twoComputers();
    controller.open();
    await pumpEventQueue();
    unawaited(
      controller.pause('m', controller.of('m').single.accounts[1], true),
    );
    expect(
      [paused('m'), paused('n')],
      [
        [false, true],
        [false, true],
      ],
    );

    updates.single.answer.complete(const {'error': 'INTERNAL'});
    await pumpEventQueue();
    expect(
      [paused('m'), paused('n')],
      [
        [false, false],
        [false, false],
      ],
    );
  });

  // Each changes another thing of the account: neither takes the other's place.
  test('a Pause and a Rename of one account at once both land', () async {
    final (:controller, :lists, :updates, :paused) = _twoComputers();
    List<String?> names(String machine) => [
      for (final each in controller.of(machine).single.accounts) each.name,
    ];
    controller.open();
    await pumpEventQueue();
    final work = controller.of('m').single.accounts[1];
    unawaited(controller.pause('m', work, true));
    unawaited(controller.rename('m', work, 'Lab'));
    expect(updates, hasLength(2));
    expect(
      [paused('m'), paused('n'), names('m'), names('n')],
      [
        [false, true],
        [false, true],
        [null, 'Lab'],
        [null, 'Lab'],
      ],
    );

    // Answered out of order, each with the list as it was then.
    lists['m'] = _listOf([
      _account('m-system', 'own'),
      _account('m-work', 'work', name: 'Lab'),
    ]);
    updates[1].answer.complete(lists['m']!);
    await pumpEventQueue();
    lists['m'] = _listOf([
      _account('m-system', 'own'),
      _account('m-work', 'work', name: 'Lab', paused: true),
    ]);
    updates[0].answer.complete(lists['m']!);
    await pumpEventQueue();
    // `n` has heard neither yet: both still show there.
    await controller.refresh();
    expect(
      [paused('m'), paused('n'), names('m'), names('n')],
      [
        [false, true],
        [false, true],
        [null, 'Lab'],
        [null, 'Lab'],
      ],
    );
    lists['n'] = _listOf([
      _account('n-system', 'other'),
      _account('n-work', 'work', name: 'Lab', paused: true),
    ]);
    await controller.refresh();
    expect(
      [paused('m'), paused('n'), names('m'), names('n')],
      [
        [false, true],
        [false, true],
        [null, 'Lab'],
        [null, 'Lab'],
      ],
    );
  });

  test("an account only another computer has is found for the limit's Sign in once a list has it", () async {
    final f = _Fixture();
    f.controller.open();
    await f.answerLast('accounts_list', _list());
    // Its choices name it, with no id: it has no folder on the agent's computer.
    const offer = {
      'show': 'choice',
      'stop': 'stop-1',
      'why': 'signed_out',
      'from': 'system',
    };
    f.frame(offer);
    await f.answerLast('accounts_choices', namedChoice(to: 'Team'));
    expect((f.choice()!.to, f.choice()!.signsIn), ('Team', true));
    final find = f.controller.signInOffered(f.choice()!)!;
    // That list was read before its computer was told of the account.
    expect(find(), isNull);
    expect(f.lists(), 2);
    await f.answerLast(
      'accounts_list',
      _list(
        notHere: [
          {
            'key': 'team',
            'number': 3,
            'name': 'Team',
            'computers': ['n'],
          },
        ],
      ),
    );
    final asked = find()!;
    expect(
      (asked.machineId, asked.engine, asked.account.key),
      ('m', AccountEngine.claude, 'team'),
    );
    // One that names an account of its own computer is no sign-in elsewhere.
    f.frame({...offer, 'to': 'id-to'});
    expect(f.controller.signInOffered(f.choice()!), isNull);
  });

  test('a refused switch to an account signed in since offers the switch, not a sign-in', () async {
    final f = _Fixture();
    f.controller.open();
    await f.answerLast(
      'accounts_list',
      _list(here: [accountJson('id-to', number: 1, state: 'out')]),
    );
    f.frame({...choiceState, 'show': 'refused', 'why': 'signed_out'});
    expect(f.choice()!.signsIn, isTrue);
    unawaited(f.controller.refresh());
    await f.answerLast(
      'accounts_list',
      _list(here: [accountJson('id-to', number: 1)]),
    );
    expect(f.choice()!.signsIn, isFalse);
    // An offer is its computer's: it stands as a sign-in until the computer offers the switch.
    f.frame({...choiceState, 'why': 'signed_out'});
    expect(f.choice()!.signsIn, isTrue);
    f.frame(choiceState);
    expect(f.choice()!.signsIn, isFalse);
  });

  group('the person answers', () {
    /// An agent whose names are read, at [state].
    Future<_Fixture> named([Json state = choiceState]) async {
      final f = _Fixture()..frame(state);
      await f.answer(namedChoice());
      return f;
    }

    test('each tap is one request, as the Desktop sends it', () async {
      const base = {'agentId': 'b', 'stop': 'stop-1'};
      for (final (state, tap, sent) in <(Json, SwitchTap, Json)>[
        (
          choiceState,
          SwitchTap.go,
          {...base, 'action': 'switch', 'to': 'id-to'},
        ),
        (
          {...choiceState, 'commands': 2},
          SwitchTap.go,
          {...base, 'action': 'switch', 'to': 'id-to', 'mayEnd': 2},
        ),
        (choiceState, SwitchTap.dismiss, {...base, 'action': 'dismiss'}),
        (
          {...choiceState, 'show': 'waiting'},
          SwitchTap.cancel,
          {'agentId': 'b', 'action': 'cancel'},
        ),
        (
          {...choiceState, 'show': 'refused', 'why': 'lab_refused'},
          SwitchTap.back,
          {...base, 'action': 'back'},
        ),
      ]) {
        final f = _Fixture()..frame(state);
        f.asked.clear();
        unawaited(f.controller.answer(f.choice()!, tap));
        // Again, before anything came back.
        unawaited(f.controller.answer(f.choice()!, tap));
        expect(f.asked.single.type, 'accounts_switch');
        expect(f.asked.single.payload, sent);
        expect(f.choice()!.busy, isTrue);
        await f.answer(const {'ok': true});
        // Until the agent says what came of it.
        unawaited(f.controller.answer(f.choice()!, tap));
        expect(f.asked, hasLength(1));
        f.frame(state);
        expect(f.choice()!.busy, isFalse);
      }
    });

    test("Wait names the rows of Claude Code's menu", () async {
      final f = await named();
      unawaited(
        f.controller.answer(
          f.choice()!,
          SwitchTap.wait,
          menu: const ['1', '2', '3'],
        ),
      );
      expect(f.asked.last.payload, {
        'agentId': 'b',
        'stop': 'stop-1',
        'action': 'wait',
        'menu': ['1', '2', '3'],
      });
    });

    test('a switch goes to the account its button named, or nowhere', () async {
      final f = await named();
      final shown = f.choice()!;
      f.frame({...choiceState, 'to': 'id-other'});
      unawaited(f.controller.answer(shown, SwitchTap.go, to: 'id-to'));
      expect(f.asked.where((each) => each.type == 'accounts_switch'), isEmpty);
      unawaited(f.controller.answer(f.choice()!, SwitchTap.go, to: 'id-to'));
      expect(f.asked.last.payload['to'], 'id-to');
    });

    test('a switch with no account to go to is none', () async {
      final f = _Fixture()..frame({...choiceState}..remove('to'));
      unawaited(f.controller.answer(f.choice()!, SwitchTap.go));
      expect(f.asked.where((each) => each.type == 'accounts_switch'), isEmpty);
    });

    // A Codex agent's frame reads its computer's list, which says whether Codex agents switch there (#5982). Where it
    // doesn't (Harness 0.7.85, which would copy the conversation), a switch is never sent: it says to update Harness there.
    // Back is sent either way: it is the way out of a refused switch, not an offer.
    test(
      'a Codex switch is sent only where its computer says Codex agents switch',
      () async {
        for (final says in [true, false]) {
          final f = _Fixture();
          f.controller.agentRead(
            'm',
            'c',
            AccountEngine.codex,
            AgentAccountState.read(choiceState)!,
          );
          await f.answerLast('accounts_list', {
            'engines': [
              {
                'engine': 'codex',
                'accounts': [accountJson('system'), accountJson('id-to')],
                'newAgents': 'system',
                if (says) 'switchesAgents': true,
              },
            ],
          });
          expect(f.controller.switchesAgents('m', AccountEngine.codex), says);
          List<Json> sent() => [
            for (final each in f.asked)
              if (each.type == 'accounts_switch') each.payload,
          ];
          unawaited(f.controller.answer(f.choice('m', 'c')!, SwitchTap.go));
          await pumpEventQueue();
          expect(sent(), [
            if (says)
              {
                'agentId': 'c',
                'stop': choiceState['stop'],
                'action': 'switch',
                'to': choiceState['to'],
              },
          ], reason: '$says');
          expect(
            f.choice('m', 'c')!.error,
            says ? isNull : 'Update Harness on Mac Studio.',
          );
          if (says) continue;
          f.controller.agentRead(
            'm',
            'c',
            AccountEngine.codex,
            AgentAccountState.read({...choiceState, 'show': 'waiting'})!,
          );
          await f.controller.answer(f.choice('m', 'c')!, SwitchTap.now);
          expect(sent(), isEmpty);
          expect(f.choice('m', 'c')!.error, 'Update Harness on Mac Studio.');
          final to = f.controller.of('m').single.accounts.last;
          expect(await f.controller.switchAgent('m', 'c', to: to), (
            refused: null,
            error: 'Update Harness on Mac Studio.',
          ));
          expect(sent(), isEmpty);
          f.controller.agentRead(
            'm',
            'c',
            AccountEngine.codex,
            AgentAccountState.read({
              ...choiceState,
              'show': 'refused',
              'why': 'lab_refused',
            })!,
          );
          unawaited(f.controller.answer(f.choice('m', 'c')!, SwitchTap.back));
          await pumpEventQueue();
          expect(sent().single['action'], 'back');
        }
      },
    );

    test("Claude Code's agents switch on a computer whose list says nothing of it, and before any list", () async {
      final f = _Fixture();
      expect(f.controller.switchesAgents('m', AccountEngine.claude), isTrue);
      expect(f.controller.switchesAgents('m', AccountEngine.codex), isFalse);
    });

    test('an offer or a limit that is over follows the new state, with no error', () async {
      for (final error in ['STALE_OFFER', 'STALE_STOP']) {
        final f = await named();
        unawaited(f.controller.answer(f.choice()!, SwitchTap.go));
        await f.answer({'error': error});
        // A limit that is over has no line until its agent says something else.
        expect(f.choice()?.error, isNull);
        expect(f.choice() == null, error == 'STALE_STOP');
        f.frame({...choiceState, 'to': 'id-other'});
        expect((f.choice()!.state.to, f.choice()!.busy), ('id-other', false));
      }
    });

    test('a refusal is the state shown, with its reason', () async {
      final f = await named();
      unawaited(f.controller.answer(f.choice()!, SwitchTap.go));
      await f.answer(const {
        'error': 'REFUSED',
        'why': 'commands',
        'commands': 2,
      });
      final AccountChoice(:state, :busy) = f.choice()!;
      expect(
        (state.show, state.why),
        (AgentAccountShow.refused, SwitchWhy.commands),
      );
      expect(
        (state.stop, state.to, state.commands, busy),
        (null, 'id-to', 2, false),
      );
    });

    test('what could not be asked or done says so', () async {
      final f = await named();
      f.online = false;
      unawaited(f.controller.answer(f.choice()!, SwitchTap.go));
      await pumpEventQueue();
      expect(f.choice()!.error, "Mac Studio isn't reachable.");
      expect(f.asked.where((each) => each.type == 'accounts_switch'), isEmpty);
      f.online = true;
      for (final (tap, error, said) in [
        (SwitchTap.go, 'BROKEN', "Couldn't switch the account. Try again."),
        (SwitchTap.dismiss, 'BROKEN', "Couldn't save that. Try again."),
        (SwitchTap.go, 'UNSUPPORTED', 'Update Harness on Mac Studio.'),
      ]) {
        unawaited(f.controller.answer(f.choice()!, tap));
        expect(f.choice()!.error, isNull);
        await f.answer({'error': error});
        expect((f.choice()!.error, f.choice()!.busy), (said, false));
      }
    });

    test(
      'an answer that never came waits for the frame, or the next connection',
      () async {
        final f = await named();
        unawaited(f.controller.answer(f.choice()!, SwitchTap.go));
        await f.answer(const {'error': 'UNREACHABLE'});
        expect((f.choice()!.busy, f.choice()!.error), (true, null));
        f.frame(choiceState);
        expect(f.choice()!.busy, isFalse);
      },
    );

    test('answered from another device, the line goes and a late answer says nothing', () async {
      final f = await named();
      unawaited(f.controller.answer(f.choice()!, SwitchTap.dismiss));
      f.frame(null);
      final changes = f.changes;
      await f.answer(const {'error': 'BROKEN'});
      expect((f.choice(), f.changes), (null, changes));
    });
  });
}

Json _account(String id, String key, {String? name, bool paused = false}) => {
  'id': id,
  'key': key,
  'state': 'in',
  'name': ?name,
  if (paused) 'paused': true,
};

Json _listOf(List<Json> accounts) => {
  'engines': [
    {'engine': 'claude', 'accounts': accounts, 'newAgents': accounts[0]['id']},
  ],
};

/// Two computers `m` and `n` that both have the account `work`. What each lists, and each change asked of them, answered
/// when the test says so.
({
  AccountsController controller,
  Map<String, Json> lists,
  List<({String machine, Json payload, Completer<Json> answer})> updates,
  List<bool> Function(String machine) paused,
})
_twoComputers() {
  final lists = {
    'm': _listOf([_account('m-system', 'own'), _account('m-work', 'work')]),
    'n': _listOf([_account('n-system', 'other'), _account('n-work', 'work')]),
  };
  final updates = <({String machine, Json payload, Completer<Json> answer})>[];
  final controller = AccountsController(
    ask: (machine, type, payload) async {
      if (type == 'accounts_list') return lists[machine]!;
      final answer = Completer<Json>();
      updates.add((machine: machine, payload: payload, answer: answer));
      return answer.future;
    },
    canAsk: (_) => true,
    nameOf: (_) => 'Mac Studio',
    computers: () => const ['m', 'n'],
  );
  addTearDown(controller.dispose);
  return (
    controller: controller,
    lists: lists,
    updates: updates,
    paused: (machine) => [
      for (final each in controller.of(machine).single.accounts) each.paused,
    ],
  );
}
