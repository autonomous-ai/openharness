/// What an agent's frame says of its account (#5661, cli/src/accounts/types.ts `AccountState`), as the phone reads it.
library;

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';

const _choice = <String, Object?>{
  'show': 'choice',
  'stop': 'stop-1',
  'from': 'work',
  'to': 'lab',
  'resetsAt': 1790000000000,
  'commands': 2,
};

Agent _agent([Object? accountState]) => Agent.fromJson({
  'id': 'a1',
  'name': 'Builder',
  'engine': 'claude',
  'terminal': {'available': true},
  'accountState': ?accountState,
});

void main() {
  test('is read whole', () {
    final state = _agent(_choice).accountState!;
    expect(state.show, AgentAccountShow.choice);
    expect(state.stop, 'stop-1');
    expect(state.from, 'work');
    expect(state.to, 'lab');
    expect(state.resetsAt, DateTime.fromMillisecondsSinceEpoch(1790000000000));
    expect(state.commands, 2);
    expect(state.why, isNull);
  });

  test('every state and every reason of the service has its own', () {
    for (final (said, show) in const [
      ('choice', AgentAccountShow.choice),
      ('none', AgentAccountShow.none),
      ('waiting', AgentAccountShow.waiting),
      ('moving', AgentAccountShow.moving),
      ('refused', AgentAccountShow.refused),
    ]) {
      expect(_agent({'show': said}).accountState!.show, show);
    }
    expect(
      _agent({'show': 'moved', 'why': 'unsure'}).accountState!.show,
      AgentAccountShow.moved,
    );
    for (final (said, why) in const [
      ('draft', SwitchWhy.draft),
      ('commands', SwitchWhy.commands),
      ('other_copy', SwitchWhy.otherCopy),
      ('two_panes', SwitchWhy.twoPanes),
      ('signed_out', SwitchWhy.signedOut),
      ('busy', SwitchWhy.busy),
      ('asks', SwitchWhy.asks),
      ('waited', SwitchWhy.waited),
      ('disk', SwitchWhy.disk),
      ('went_back', SwitchWhy.wentBack),
      ('lab_refused', SwitchWhy.labRefused),
      ('unsure', SwitchWhy.unsure),
      ('stopped', SwitchWhy.stopped),
      ('no_room', SwitchWhy.noRoom),
      ('history_apart', SwitchWhy.historyApart),
      ('not_ready', SwitchWhy.notReady),
      ('paused', SwitchWhy.paused),
      ('home_unknown', SwitchWhy.homeUnknown),
      ('login_expired', SwitchWhy.loginExpired),
    ]) {
      expect(_agent({'show': 'refused', 'why': said}).accountState!.why, why);
    }
  });

  // It asked nothing of the person, and stayed until the agent's next turn ended (#5852). This release's daemon sends none.
  test('a switch that went through is none, as an older Harness sends it', () {
    for (final said in const [
      {'show': 'moved', 'stop': 'stop-1', 'from': 'work', 'to': 'lab'},
      {'show': 'moved', 'from': 'work', 'to': 'lab'},
      {'show': 'moved'},
    ]) {
      expect(_agent(said).accountState, isNull, reason: '$said');
    }
    // One that may not have gone on is still said.
    expect(
      _agent({'show': 'moved', 'why': 'unsure', 'to': 'lab'}).accountState?.why,
      SwitchWhy.unsure,
    );
  });

  // A reason only a newer Harness has is still a switch that was not made: its row says so, never nothing (#5993).
  test('a reason that only a newer Harness has is one it can\'t name', () {
    for (final why in const <Object>['full_moon', 7]) {
      final state = _agent({'show': 'refused', 'why': why}).accountState!;
      expect(
        (state.show, state.why),
        (AgentAccountShow.refused, SwitchWhy.newer),
      );
    }
    // Of any other row it says nothing: it may have gone through.
    for (final show in const ['moved', 'choice', 'waiting']) {
      expect(_agent({'show': show, 'why': 'full_moon'}).accountState, isNull);
    }
  });

  // One list: every why the daemon sends (cli/src/lib/productUsageContract.ts `ACCOUNT_SWITCH_WHYS`) is one this app names (#5993).
  test('names every why the daemon sends, from its one list', () {
    final contract = File('../cli/src/lib/productUsageContract.ts')
        .readAsStringSync();
    final list = RegExp(r'ACCOUNT_SWITCH_WHYS = \[([^\]]*)\]')
        .firstMatch(contract)!
        .group(1)!;
    expect(
      {for (final each in RegExp(r"'([a-z_]+)'").allMatches(list)) each[1]},
      {
        for (final why in SwitchWhy.values)
          if (why != SwitchWhy.newer) why.code,
      },
    );
  });

  test('an older Harness sends none, and a state a newer one adds is none', () {
    for (final said in <Object?>[
      null,
      'choice',
      const <Object?>[],
      const <String, Object?>{},
      const {'show': 'postponed'},
      const {'show': 7},
    ]) {
      expect(_agent(said).accountState, isNull, reason: '$said');
    }
    // A field that can't be read takes nothing else with it.
    final state = _agent({
      ..._choice,
      'stop': 7,
      'resetsAt': 'soon',
      'commands': -1,
    }).accountState!;
    expect(
      (state.stop, state.resetsAt, state.commands, state.to),
      (null, null, 0, 'lab'),
    );
  });

  test(
    'a list that differs in it alone is another, and the same one is not',
    () {
      bool same(Object? a, Object? b) =>
          AppNotifier.agentsEqual([_agent(a)], [_agent(b)]);
      expect(same(_choice, {..._choice}), isTrue);
      expect(same(_choice, null), isFalse);
      for (final other in const <Map<String, Object?>>[
        {'show': 'none'},
        {'stop': 'stop-2'},
        {'why': 'signed_out'},
        {'from': 'default'},
        {'to': 'default'},
        {'resetsAt': 1790000060000},
        {'commands': 1},
      ]) {
        expect(
          same(_choice, {..._choice, ...other}),
          isFalse,
          reason: '$other',
        );
      }
    },
  );

  test('a switch made at once says it stopped the turn, and what outlived it (#5869)', () {
    final waiting = _agent({'show': 'waiting', 'to': 'lab', 'commands': 2})
        .accountState!;
    expect((waiting.commands, waiting.mayEnd), (2, 2));
    final moved = _agent({
      'show': 'moved',
      'from': 'work',
      'to': 'lab',
      'stoppedTurn': true,
      'commands': 2,
      'survivors': 1,
    }).accountState!;
    expect((moved.commands, moved.survivors), (2, 1));
    expect(moved.withTo('other').survivors, 1);
    // A switch that went through with no command left is no row (#5852), also where an older Harness still sends one for
    // the turn a Now stopped (#6380).
    for (final said in const <Map<String, Object?>>[
      {'show': 'moved'},
      {'show': 'moved', 'stoppedTurn': true},
      {'show': 'moved', 'stoppedTurn': true, 'commands': 2, 'survivors': 0},
      {'show': 'moved', 'stoppedTurn': true, 'survivors': -1},
      {'show': 'moved', 'stoppedTurn': 1, 'survivors': '2'},
    ]) {
      expect(_agent(said).accountState, isNull, reason: '$said');
    }
    bool same(Object? a, Object? b) =>
        AppNotifier.agentsEqual([_agent(a)], [_agent(b)]);
    const plain = {'show': 'moved', 'to': 'lab'};
    const now = {...plain, 'stoppedTurn': true};
    expect(same(plain, now), isTrue);
    expect(same(now, {...now, 'survivors': 1}), isFalse);
  });

  test('a switch says what waited and was not sent again (#6398)', () {
    const plain = {'show': 'moved', 'from': 'work', 'to': 'lab'};
    final back = {...plain, 'show': 'refused', 'why': 'went_back'};
    (bool, bool)? left(Object? said) => switch (_agent(said).accountState) {
      final state? => (state.messageLost, state.commandNotRun),
      null => null,
    };
    bool same(Object? a, Object? b) =>
        AppNotifier.agentsEqual([_agent(a)], [_agent(b)]);
    for (final (field, said) in const [
      ('messageLost', (true, false)),
      ('commandNotRun', (false, true)),
    ]) {
      // Of a switch that went through it is what its row is there for.
      expect(left({...plain, field: true}), said);
      expect(left({...back, field: true}), said);
      expect(same(back, {...back, field: true}), isFalse, reason: field);
      final other = _agent({...plain, field: true}).accountState!.withTo('x');
      expect((other.messageLost, other.commandNotRun), said);
      // Only a true is one.
      for (final unread in const <Object?>[null, false, 'true', 1]) {
        expect(left({...plain, field: unread}), isNull, reason: '$unread');
        expect(left({...back, field: unread}), (false, false));
      }
    }
  });

  test('only a Pause kept an account from being offered', () {
    const none = {'show': 'none', 'from': 'work', 'stop': 'stop-1'};
    expect(_agent({...none, 'paused': true}).accountState!.paused, isTrue);
    // An older Harness never says it, and what can't be read is not said.
    for (final said in const <Map<String, Object?>>[
      none,
      {...none, 'paused': 'yes'},
      {...none, 'paused': 1},
    ]) {
      expect(_agent(said).accountState!.paused, isFalse, reason: '$said');
    }
    expect(
      AppNotifier.agentsEqual(
        [_agent(none)],
        [
          _agent({...none, 'paused': true}),
        ],
      ),
      isFalse,
    );
    expect(
      _agent({...none, 'paused': true}).accountState!.withTo('lab').paused,
      isTrue,
    );
  });

  test('it stays with the agent through a change of something else', () {
    final agent = _agent(_choice);
    expect(agent.copyWith(name: 'Other').accountState, agent.accountState);
  });
}
