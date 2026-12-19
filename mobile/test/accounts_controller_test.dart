/// What the phone holds of its agents' accounts (#5661): the names their computer gives its owner, read once.
library;

import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';

import 'account_fixture.dart' show Json, choiceState, namedChoice;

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
    )..addListener(() => changes++);
    addTearDown(controller.dispose);
  }

  final asked =
      <({String machine, String type, Json payload, Completer<Json> answer})>[];
  int changes = 0;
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
    f.controller.machineGone('m');
    expect((f.choice(), f.choice('other') != null), (null, true));
    f.controller.reset();
    expect(f.choice('other'), isNull);
    final changes = f.changes;
    for (final each in f.asked) {
      each.answer.complete(namedChoice());
    }
    await pumpEventQueue();
    expect(f.changes, changes);
  });
}
