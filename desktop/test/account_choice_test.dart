/// The choice of an agent at its usage limit, as the Desktop holds it (#5661): what the agent's frame says, the names its
/// computer gives to its owner, and the person's answer, sent once.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/accounts_controller.dart';
import 'package:harness/accounts/accounts_models.dart';

typedef _Json = Map<String, dynamic>;

_Json _account(String id, {int? number, String? name, String state = 'in'}) => {
  'id': id,
  'key': id,
  'number': number,
  'name': name,
  'state': state,
};

_Json _list({List<Object?> notHere = const [], String lab = 'in'}) => {
  'engines': [
    {
      'engine': 'claude',
      'accounts': [
        _account('default', name: 'Personal'),
        _account('work', number: 1, name: 'Work'),
        _account('lab', number: 2, name: 'ada@example.invalid', state: lab),
      ],
      'notHere': notHere,
    },
  ],
};

AgentAccountState _state(
  AgentAccountShow show, {
  String? stop = 'stop-1',
  SwitchWhy? why,
  String? from = 'work',
  String? to,
  int commands = 0,
}) => AgentAccountState(
  show: show,
  stop: stop,
  why: why,
  from: from,
  to: to,
  commands: commands,
);

final _choice = _state(AgentAccountShow.choice, to: 'lab');

_Json _choices({
  String agent = 'a1',
  String stop = 'stop-1',
  String? from = 'Work',
  String? to = 'Account 2',
  bool codex = false,
}) => {
  'choices': [
    {
      'agentId': agent,
      'state': {'show': 'choice', 'stop': stop, 'from': 'work', 'to': 'lab'},
      'from': from,
      'to': to,
      'codex': codex,
    },
  ],
};

typedef _Asked = ({
  String machine,
  String type,
  _Json payload,
  Completer<_Json> answer,
});

/// Computers that answer when the test says so.
class _Fixture {
  _Fixture() {
    controller = AccountsController(
      computers: () => [
        for (final MapEntry(:key, :value) in online.entries)
          (id: key, name: key, here: key == 'studio', online: value),
      ],
      ask: (machine, type, payload) {
        final answer = Completer<_Json>();
        asked.add((
          machine: machine,
          type: type,
          payload: payload,
          answer: answer,
        ));
        return answer.future;
      },
    )..addListener(() => changes++);
  }

  final online = {'studio': true, 'book': true};
  final asked = <_Asked>[];
  int changes = 0;
  late final AccountsController controller;

  List<_Json> sent(String type, [String machine = 'studio']) => [
    for (final each in asked)
      if (each.type == type && each.machine == machine) each.payload,
  ];

  /// Answers the last question of [type].
  Future<void> answer(String type, _Json reply) async {
    asked.lastWhere((each) => each.type == type).answer.complete(reply);
    await pumpEventQueue();
  }

  Future<void> listed({_Json? list, String machine = 'studio'}) async {
    unawaited(controller.refresh(machine));
    await answer('accounts_list', list ?? _list());
  }

  void frame(
    AgentAccountState? state, {
    String machine = 'studio',
    AccountEngine engine = AccountEngine.claude,
  }) => state == null
      ? controller.agentGone(machine, 'a1')
      : controller.agentRead(machine, 'a1', engine, state);

  AccountChoice? choice([String machine = 'studio']) =>
      controller.choice(machine, 'a1');

  Future<void> tap(SwitchTap tap, [String machine = 'studio']) async {
    unawaited(controller.answer(choice(machine)!, tap));
    await pumpEventQueue();
  }
}

void main() {
  group('a frame that says something of an account', () {
    test(
      'has the choices read once, and each name as the Accounts page says it',
      () async {
        final f = _Fixture();
        await f.listed();
        f.frame(_choice);
        f.frame(_choice);
        await pumpEventQueue();
        expect(f.sent('accounts_choices'), [const <String, Object?>{}]);
        // The list is enough to name them.
        expect((f.choice()!.from, f.choice()!.to), ('Work', 'Account 2'));
        expect(f.choice()!.codex, isFalse);
        await f.answer('accounts_choices', _choices());
        expect((f.choice()!.from, f.choice()!.to), ('Work', 'Account 2'));
        f.frame(_state(AgentAccountShow.moving, from: 'default', to: 'work'));
        expect((f.choice()!.from, f.choice()!.to), ('System default', 'Work'));
        // Its switch is under way: nothing is offered, so nothing is read.
        expect(f.sent('accounts_choices'), hasLength(1));
        f.frame(null);
        expect(f.choice(), isNull);
        expect(f.sent('accounts_list'), hasLength(1));
      },
    );

    test(
      'is named by the choices before the list is read, and never by an email',
      () async {
        final f = _Fixture();
        f.frame(_choice);
        // What they are called isn't known yet: it is the choice all the same.
        expect((f.choice()!.from, f.choice()!.to), (null, null));
        await f.answer(
          'accounts_choices',
          _choices(to: 'ada@example.invalid', codex: true),
        );
        expect((f.choice()!.from, f.choice()!.to), ('Work', null));
        expect(f.choice()!.codex, isTrue);
        // An account it doesn't know has the list read.
        expect(f.sent('accounts_list'), hasLength(1));
        await f.answer('accounts_list', _list());
        expect((f.choice()!.from, f.choice()!.to), ('Work', 'Account 2'));
      },
    );

    test(
      'many at once are two questions at most, and each has its own',
      () async {
        final f = _Fixture();
        await f.listed();
        for (var i = 0; i < 20; i++) {
          f.controller.agentRead(
            'studio',
            'a$i',
            AccountEngine.claude,
            _choice,
          );
        }
        await f.answer('accounts_choices', _choices(codex: true));
        expect(f.sent('accounts_choices'), hasLength(2));
        await f.answer('accounts_choices', _choices(agent: 'a7', codex: true));
        expect(f.sent('accounts_choices'), hasLength(2));
        expect(f.choice()!.codex, isTrue);
        expect(f.controller.choice('studio', 'a7')!.codex, isTrue);
        expect(f.controller.choice('studio', 'a8')!.codex, isFalse);
      },
    );

    test('keeps what is said of an earlier stop out of it', () async {
      final f = _Fixture();
      await f.listed();
      f.frame(_choice);
      f.frame(_state(AgentAccountShow.none, stop: 'stop-2'));
      await f.answer('accounts_choices', _choices(codex: true));
      expect(f.choice()!.codex, isFalse);
      await f.answer('accounts_choices', _choices(stop: 'stop-2', codex: true));
      expect(f.choice()!.codex, isTrue);
    });

    test(
      'an account that only another computer has is named by the choices',
      () async {
        final f = _Fixture();
        await f.listed(
          list: _list(
            notHere: [
              {'key': 'k', 'number': 5, 'name': 'grace@example.invalid'},
            ],
          ),
        );
        f.frame(_state(AgentAccountShow.choice, why: SwitchWhy.signedOut));
        await f.answer('accounts_choices', _choices(to: 'Team'));
        expect(f.choice()!.to, 'Team');
        expect(f.choice()!.signsIn, isTrue);
        f.frame(
          _state(
            AgentAccountShow.choice,
            why: SwitchWhy.signedOut,
            stop: 'stop-2',
          ),
        );
        await f.answer(
          'accounts_choices',
          _choices(to: 'grace@example.invalid', stop: 'stop-2'),
        );
        expect(f.choice()!.to, 'Account 5');
      },
    );

    test('a service that is late is asked again, a few times and no more', () {
      fakeAsync((time) {
        final f = _Fixture();
        void late() {
          f.asked
              .lastWhere((each) => each.type == 'accounts_choices')
              .answer
              .complete(const {'error': 'SERVICE_UNAVAILABLE'});
          time.flushMicrotasks();
          time.elapse(const Duration(minutes: 1));
        }

        f.frame(_choice);
        for (var i = 0; i < 4; i++) {
          late();
        }
        expect(f.sent('accounts_choices'), hasLength(4));
        expect(f.choice(), isNotNull);
        time.elapse(const Duration(days: 1));
        expect(f.sent('accounts_choices'), hasLength(4));
        // It is back: what is not known yet is asked.
        f.controller.machineConnected('studio');
        time.flushMicrotasks();
        expect(f.sent('accounts_choices'), hasLength(5));
      });
    });

    test('a computer that went off keeps what its agents said; one that was removed, and a sign-out, do not', () async {
      final f = _Fixture();
      f.frame(_choice);
      f.frame(_choice, machine: 'book');
      f.controller.machineGone('studio');
      expect(f.choice(), isNotNull);
      f.controller.machineGone('studio', removed: true);
      expect(f.choice(), isNull);
      expect(f.choice('book'), isNotNull);
      f.controller.agentGone('book', 'a1');
      expect(f.choice('book'), isNull);
      f.frame(_choice);
      f.controller.reset();
      expect(f.choice(), isNull);
    });
  });

  group('a tap', () {
    Future<_Fixture> at(AgentAccountState state) async {
      final f = _Fixture();
      await f.listed();
      f.frame(state);
      return f;
    }

    test('sends the answer to the stop that is shown', () async {
      final back = _state(
        AgentAccountShow.refused,
        why: SwitchWhy.labRefused,
        to: 'lab',
      );
      for (final (state, tap, payload) in [
        (
          _choice,
          SwitchTap.go,
          {'stop': 'stop-1', 'action': 'switch', 'to': 'lab'},
        ),
        (_choice, SwitchTap.dismiss, {'stop': 'stop-1', 'action': 'dismiss'}),
        (
          _state(AgentAccountShow.choice, to: 'lab', commands: 2),
          SwitchTap.go,
          {'stop': 'stop-1', 'action': 'switch', 'to': 'lab', 'mayEnd': 2},
        ),
        (
          _state(
            AgentAccountShow.refused,
            why: SwitchWhy.commands,
            to: 'lab',
            commands: 1,
          ),
          SwitchTap.go,
          {'stop': 'stop-1', 'action': 'switch', 'to': 'lab', 'mayEnd': 1},
        ),
        (
          _state(AgentAccountShow.waiting, to: 'lab', stop: null),
          SwitchTap.cancel,
          {'action': 'cancel'},
        ),
        (back, SwitchTap.back, {'stop': 'stop-1', 'action': 'back'}),
        // At no limit there is no stop to name: the account is.
        (
          _state(
            AgentAccountShow.refused,
            why: SwitchWhy.labRefused,
            to: 'lab',
            stop: null,
          ),
          SwitchTap.back,
          {'to': 'work'},
        ),
        (
          _state(
            AgentAccountShow.refused,
            why: SwitchWhy.commands,
            to: 'lab',
            stop: null,
            commands: 3,
          ),
          SwitchTap.go,
          {'to': 'lab', 'mayEnd': 3},
        ),
      ]) {
        final f = await at(state);
        await f.tap(tap);
        expect(f.sent('accounts_switch'), [
          {'agentId': 'a1', ...payload},
        ]);
      }
    });

    test('asks the computer the agent is on', () async {
      final f = _Fixture();
      await f.listed(machine: 'book');
      f.frame(_choice, machine: 'book');
      await f.tap(SwitchTap.go, 'book');
      expect(f.sent('accounts_switch'), isEmpty);
      expect(f.sent('accounts_switch', 'book'), hasLength(1));
    });

    test(
      'twice is one request, until the agent says what came of it',
      () async {
        final f = await at(_choice);
        final seen = f.choice()!;
        expect(seen.busy, isFalse);
        await f.tap(SwitchTap.go);
        expect(f.choice()!.busy, isTrue);
        await f.tap(SwitchTap.go);
        await f.tap(SwitchTap.dismiss);
        unawaited(f.controller.answer(seen, SwitchTap.go));
        await f.answer('accounts_switch', const {'ok': true});
        await f.tap(SwitchTap.go);
        expect(f.sent('accounts_switch'), hasLength(1));
        expect(f.choice()!.busy, isTrue);
        f.frame(_state(AgentAccountShow.moving));
        expect(f.choice()!.busy, isFalse);
        // The account that was offered, while the computer has not said which it takes.
        expect(f.choice()!.to, 'Account 2');
      },
    );

    test(
      'that another window was first with waits for the agent as well',
      () async {
        final f = await at(_choice);
        await f.tap(SwitchTap.go);
        await f.answer('accounts_switch', const {'error': 'ALREADY'});
        expect((f.choice()!.busy, f.choice()!.error), (true, null));
      },
    );

    test(
      'on a limit that is over takes the line away, and nothing else',
      () async {
        final f = await at(_choice);
        await f.tap(SwitchTap.go);
        await f.answer('accounts_switch', const {'error': 'STALE_STOP'});
        expect(f.choice(), isNull);
        f.frame(_choice);
        expect(f.choice(), isNull);
        // The next one is told.
        f.frame(_state(AgentAccountShow.choice, stop: 'stop-2', to: 'lab'));
        expect(f.choice(), isNotNull);
      },
    );

    test('for an account that is no longer the one offered leaves no error, and the next one names the new one', () async {
      for (final shown in [
        _choice,
        _state(AgentAccountShow.refused, why: SwitchWhy.draft, to: 'lab'),
      ]) {
        final f = await at(shown);
        await f.tap(SwitchTap.go);
        expect(f.sent('accounts_switch').last['to'], 'lab');
        await f.answer('accounts_switch', const {'error': 'STALE_OFFER'});
        expect((f.choice()!.busy, f.choice()!.error), (false, null));
        f.frame(_state(AgentAccountShow.choice, to: 'default'));
        expect((f.choice()!.to, f.choice()!.error), ('System default', null));
        await f.tap(SwitchTap.go);
        expect(f.sent('accounts_switch').last['to'], 'default');
      }
    });

    test('that was refused says so in place, and can be made again', () async {
      final f = await at(_choice);
      await f.tap(SwitchTap.go);
      await f.answer('accounts_switch', const {'error': 'UNSUPPORTED'});
      expect(
        (f.choice()!.busy, f.choice()!.error),
        (false, 'Update Harness on studio.'),
      );
      await f.tap(SwitchTap.go);
      expect(f.choice()!.error, isNull);
      await f.answer('accounts_switch', const {'error': 'INTERNAL'});
      expect(f.choice()!.error, "Couldn't switch the account. Try again.");
      await f.tap(SwitchTap.dismiss);
      await f.answer('accounts_switch', const {'error': 'INTERNAL'});
      expect(f.choice()!.error, "Couldn't save that. Try again.");
      f.frame(_state(AgentAccountShow.moving, to: 'lab'));
      expect(f.choice()!.error, isNull);
      // One that a reason is given for has that reason's line.
      f.frame(
        _state(
          AgentAccountShow.refused,
          why: SwitchWhy.busy,
          to: 'lab',
          stop: null,
        ),
      );
      await f.tap(SwitchTap.go);
      await f.answer('accounts_switch', const {
        'error': 'REFUSED',
        'why': 'commands',
        'commands': 2,
      });
      final refused = f.choice()!;
      expect((refused.busy, refused.error), (false, null));
      expect(refused.state.why, SwitchWhy.commands);
      expect(refused.to, 'Account 2');
      await f.tap(SwitchTap.go);
      expect(f.sent('accounts_switch').last, {
        'agentId': 'a1',
        'to': 'lab',
        'mayEnd': 2,
      });
    });

    test('at a computer that is off is not sent, and says so', () async {
      final f = await at(_choice);
      f.online['studio'] = false;
      await f.tap(SwitchTap.go);
      expect(f.sent('accounts_switch'), isEmpty);
      expect(
        (f.choice()!.busy, f.choice()!.error),
        (false, "studio is offline."),
      );
    });

    test('whose answer never came is neither done nor refused: the agent\'s next frame says', () async {
      final f = await at(_choice);
      await f.tap(SwitchTap.go);
      await f.answer('accounts_switch', const {'error': 'UNREACHABLE'});
      expect((f.choice()!.busy, f.choice()!.error), (true, null));
      // It was not taken: the choice is as it was.
      f.frame(_choice);
      expect((f.choice()!.busy, f.choice()!.error), (false, null));
      await f.tap(SwitchTap.go);
      await f.answer('accounts_switch', const {'error': 'UNREACHABLE'});
      f.frame(_state(AgentAccountShow.moved, to: 'lab'));
      expect(f.choice()!.state.show, AgentAccountShow.moved);
    });

    test(
      'whose answer comes after the agent went on changes nothing',
      () async {
        final f = await at(_choice);
        await f.tap(SwitchTap.go);
        f.frame(_state(AgentAccountShow.moving, to: 'lab'));
        await f.answer('accounts_switch', const {'error': 'INTERNAL'});
        expect((f.choice()!.busy, f.choice()!.error), (false, null));
      },
    );

    test('that cancels one that is over already is no error', () async {
      final f = await at(
        _state(AgentAccountShow.waiting, to: 'lab', stop: null),
      );
      await f.tap(SwitchTap.cancel);
      await f.answer('accounts_switch', const {'error': 'NOT_FOUND'});
      expect((f.choice()!.busy, f.choice()!.error), (true, null));
    });
  });

  test('an account that is signed in by now can be switched to', () async {
    final f = _Fixture();
    final refused = _state(
      AgentAccountShow.refused,
      why: SwitchWhy.signedOut,
      to: 'lab',
    );
    await f.listed(list: _list(lab: 'out'));
    f.frame(refused);
    expect(f.choice()!.signsIn, isTrue);
    await f.listed();
    expect(f.choice()!.signsIn, isFalse);
  });

  // Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at and no way back
  // (#5982): to a computer whose list doesn't say its agents switch, none is sent, as before #5900, and the rest is.
  test('no switch is sent for a Codex agent to a Harness that doesn\'t say it switches, and the rest is', () async {
    final f = _Fixture();
    final list = _list();
    (list['engines'] as List).single['engine'] = 'codex';
    await f.listed(list: list);
    const engine = AccountEngine.codex;
    final waiting = _state(AgentAccountShow.waiting, to: 'lab', stop: null);
    for (final (state, tap) in [
      (_choice, SwitchTap.go),
      (waiting, SwitchTap.now),
    ]) {
      f.frame(state, engine: engine);
      await f.tap(tap);
      expect(f.choice()!.busy, isFalse);
      expect(f.choice()!.error, 'Update Harness on studio.');
    }
    final lab = f.controller.of('studio').single.accounts.last;
    final answer = await f.controller.switchAgent('studio', 'a1', to: lab);
    expect(answer.error, 'Update Harness on studio.');
    expect(f.sent('accounts_switch'), isEmpty);
    for (final (state, tap) in [
      (_choice, SwitchTap.dismiss),
      (waiting, SwitchTap.cancel),
      (
        _state(AgentAccountShow.refused, why: SwitchWhy.labRefused),
        SwitchTap.back,
      ),
    ]) {
      f.frame(state, engine: engine);
      await f.tap(tap);
      expect(f.sent('accounts_switch').last['action'], tap.name);
    }
  });

  test('a Codex agent is switched as a Claude Code one is', () async {
    const engine = AccountEngine.codex;
    Future<_Fixture> codex() async {
      final f = _Fixture();
      final list = _list();
      (list['engines'] as List).single
        ..['engine'] = 'codex'
        ..['switchesAgents'] = true;
      await f.listed(list: list);
      return f;
    }

    for (final (state, tap, payload) in [
      (
        _choice,
        SwitchTap.go,
        {'stop': 'stop-1', 'action': 'switch', 'to': 'lab'},
      ),
      (
        _state(AgentAccountShow.waiting, to: 'lab', stop: null),
        SwitchTap.now,
        {'action': 'now', 'mayEnd': 0, 'stopsWork': true},
      ),
      (_choice, SwitchTap.dismiss, {'stop': 'stop-1', 'action': 'dismiss'}),
      (
        _state(AgentAccountShow.waiting, to: 'lab', stop: null),
        SwitchTap.cancel,
        {'action': 'cancel'},
      ),
      (
        _state(AgentAccountShow.refused, why: SwitchWhy.labRefused, to: 'lab'),
        SwitchTap.back,
        {'stop': 'stop-1', 'action': 'back'},
      ),
    ]) {
      final f = await codex();
      f.frame(state, engine: engine);
      await f.tap(tap);
      expect(f.sent('accounts_switch'), [
        {'agentId': 'a1', ...payload},
      ], reason: tap.name);
    }
    final f = await codex();
    final lab = f.controller.of('studio').single.accounts.last;
    expect(lab.engine, engine);
    unawaited(f.controller.switchAgent('studio', 'a1', to: lab));
    await pumpEventQueue();
    expect(f.sent('accounts_switch'), [
      {'agentId': 'a1', 'to': 'lab'},
    ]);
  });

  test(
    'a sign-in that is offered stands until the computer offers a switch',
    () async {
      final f = _Fixture();
      await f.listed();
      f.frame(
        _state(AgentAccountShow.choice, why: SwitchWhy.signedOut, to: 'lab'),
      );
      // It would not take one before.
      expect(f.choice()!.signsIn, isTrue);
      f.frame(_choice);
      expect(f.choice()!.signsIn, isFalse);
    },
  );

  test('of two System defaults it is the one of the agent\'s engine', () async {
    final f = _Fixture();
    await f.listed(
      list: {
        'engines': [
          {
            'engine': 'codex',
            'accounts': [_account('default')],
          },
          {
            'engine': 'claude',
            'accounts': [
              _account('default', state: 'out'),
              _account('work', number: 1, name: 'Work'),
            ],
          },
        ],
      },
    );
    f.frame(
      _state(AgentAccountShow.refused, why: SwitchWhy.signedOut, to: 'default'),
    );
    expect(f.choice()!.signsIn, isTrue);
  });

  test('an account picked for an agent by name is asked for once, and says why not', () async {
    final f = _Fixture();
    await f.listed();
    final lab = f.controller.of('studio').single.accounts.last;
    Future<SwitchAnswer> pick() =>
        f.controller.switchAgent('studio', 'a1', to: lab);
    final first = pick(), second = pick();
    await pumpEventQueue();
    expect(f.sent('accounts_switch'), [
      {'agentId': 'a1', 'to': 'lab'},
    ]);
    await f.answer('accounts_switch', const {
      'error': 'REFUSED',
      'why': 'draft',
    });
    for (final answer in [await first, await second]) {
      expect(answer.refused!.why, SwitchWhy.draft);
      expect(answer.refused!.to, 'lab');
      expect(answer.error, isNull);
    }
    // No row says it: whoever asked does.
    expect(f.choice(), isNull);
    final third = pick();
    await pumpEventQueue();
    await f.answer('accounts_switch', const {'state': 'moving'});
    expect(await third, (refused: null, error: null));
    final fourth = f.controller.switchAgent('studio', 'a2', to: lab);
    await pumpEventQueue();
    await f.answer('accounts_switch', const {'error': 'NO_ACCOUNTS'});
    expect((await fourth).error, "Couldn't switch the account. Try again.");
  });

  test('another one picked before the first has its answer is sent, and the last counts', () async {
    final f = _Fixture();
    await f.listed();
    f.frame(_choice);
    final [own, work, lab] = f.controller.of('studio').single.accounts;
    Future<SwitchAnswer> pick(EngineAccount to) =>
        f.controller.switchAgent('studio', 'a1', to: to);
    unawaited(f.controller.answer(f.choice()!, SwitchTap.dismiss));
    final picks = [pick(work), pick(lab), pick(own), pick(own)];
    await pumpEventQueue();
    expect(f.sent('accounts_switch'), [
      {'agentId': 'a1', 'stop': 'stop-1', 'action': 'dismiss'},
      {'agentId': 'a1', 'to': 'work'},
      {'agentId': 'a1', 'to': 'lab'},
      {'agentId': 'a1', 'to': 'default'},
    ]);
    final answers = [
      for (final each in f.asked)
        if (each.type == 'accounts_switch') each.answer,
    ];
    // Also one that comes after the last one's.
    for (final (i, answer) in [
      (0, const {'error': 'INTERNAL'}),
      (1, const {'error': 'REFUSED', 'why': 'draft'}),
      (3, const {'state': 'waiting'}),
      (2, const {'error': 'REFUSED', 'why': 'disk'}),
    ]) {
      expect(f.choice()!.busy, isTrue);
      answers[i].complete(answer);
      await pumpEventQueue();
    }
    for (final pick in picks) {
      expect(await pick, (refused: null, error: null));
    }
    expect((f.choice()!.state, f.choice()!.error), (_choice, null));
    // Its next frame tells what came of it.
    expect(f.choice()!.busy, isTrue);
  });
}
