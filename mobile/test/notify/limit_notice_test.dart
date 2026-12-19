/// An agent stopped at its account's usage limit is told of once, and waits for the person (#5661).
library;

import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/machine_cache.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/notify/agent_notice.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/daemon_scope.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/state/app_state.dart';

import '../account_fixture.dart';
import '../agent_pager_fixture.dart';
import '../viewer_app_fixture.dart' hide capabilities;

const _b = (machineId: 'm', agentId: 'b');

/// The phone, with agent `a` on screen and `b` the one at its limit.
class _Phone {
  _Phone._(this.app, this.notices);

  static Future<_Phone> open() async {
    final notices = RecordingNotices();
    final app = pagerApp(AccountsConn(), systemNotices: notices);
    addTearDown(app.dispose);
    await liveAgent(app, 'a');
    return _Phone._(app, notices);
  }

  final AppNotifier app;
  final RecordingNotices notices;

  int get rung => notices.rung.length;
  bool get isUp => notices.up.contains(_b);
  NoticeKind? get mark => app.agentNotices.unread.kindFor(_b);

  /// Whether it is listed and counted among the agents that wait for the person.
  bool get waits {
    final listed = waitingAgents(agentIndex(app))
        .map((each) => each.agent.id)
        .contains('b');
    final machine = app.stateOf('m')!;
    final agent = machine.agents.firstWhere((each) => each.id == 'b');
    expect(
      phoneAgentSummary(machine, agent).tone == PhoneTone.attention,
      listed,
    );
    expect(observeDaemon(app).facts.waiting.map((each) => each.who), [
      if (listed) 'b',
    ]);
    return listed;
  }

  /// A turn ends as one that the limit refused does today: as if it had finished.
  Future<void> turnEnds() async {
    await app.frameOf('text_delta', {'content': "You've hit your limit."});
    await app.frameOf('turn_ended');
    await app.frameOf('turn_summary', {'tier': 'alert'});
  }

  Future<void> refusedAgain(Json state, {required bool endFirst}) async {
    await app.accountFrame(null);
    await app.frameOf('turn_started', {'userMessage': 'go on'});
    if (endFirst) await turnEnds();
    await app.accountFrame(state);
    if (!endFirst) await turnEnds();
  }
}

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  test('away: one notice, of the agent and the fact, and no account', () async {
    putAway(binding);
    final phone = await _Phone.open();
    expect(phone.waits, isFalse);
    await phone.app.accountFrame({
      ...choiceState,
      'resetsAt': DateTime.now()
          .add(const Duration(hours: 2))
          .millisecondsSinceEpoch,
    });
    final notice = phone.notices.shown.single;
    expect((notice.agent, notice.kind), (_b, NoticeKind.question));
    expect((notice.title, notice.machine), ('b', 'Test host'));
    expect(
      notice.body,
      matches(
        RegExp(r'^Claude Code hit its limit \(resets \d{1,2}:\d\d( [ap]m)?\)$'),
      ),
    );
    expect(notice.quiet, isFalse);
    expect(phone.mark, NoticeKind.question);
    expect(phone.waits, isTrue);
  });

  test('one account alone has it too, and so has Codex', () async {
    putAway(binding);
    for (final (engine, name) in [
      ('claude', 'Claude Code'),
      ('codex', 'Codex'),
    ]) {
      final phone = await _Phone.open();
      await phone.app.accountFrame({
        'show': 'choice',
        'stop': 'stop-1',
        'from': 'id-from',
      }, engine: engine);
      expect(phone.notices.shown.single.body, '$name hit its limit');
      expect(phone.waits, isTrue);
    }
  });

  test(
    'told again, by a frame, a list or a reconnect, it rings nothing',
    () async {
      putAway(binding);
      final phone = await _Phone.open();
      await phone.app.accountFrame(choiceState);
      await phone.app.accountFrame(choiceState);
      await phone.app.accountFrame({...choiceState, 'commands': 2});
      phone.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      phone.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await phone.app.accountFrame({...choiceState, 'show': 'none'});
      // A service that started again: it says nothing, and then the same.
      await phone.app.accountFrame(null);
      await phone.app.accountFrame(choiceState);
      expect(phone.notices.shown, hasLength(1));
      expect(phone.waits, isTrue);
    },
  );

  test('it is gone once it was answered anywhere, or is over', () async {
    putAway(binding);
    for (final next in <Json?>[
      null,
      {...choiceState, 'show': 'waiting'},
      {...choiceState, 'show': 'moving'},
      {...choiceState, 'show': 'moved'},
    ]) {
      final phone = await _Phone.open();
      await phone.app.accountFrame(choiceState);
      expect((phone.isUp, phone.waits), (true, true));
      await phone.app.accountFrame(next);
      expect(
        (phone.isUp, phone.waits, phone.mark),
        (false, false, null),
        reason: '$next',
      );
    }
  });

  test('a switch that was not made waits for the person again, with no second ring', () async {
    putAway(binding);
    final phone = await _Phone.open();
    await phone.app.accountFrame(choiceState);
    await phone.app.accountFrame({...choiceState, 'show': 'moving'});
    await phone.app.accountFrame({
      ...choiceState,
      'show': 'refused',
      'why': 'went_back',
    });
    expect(phone.waits, isTrue);
    expect(phone.notices.shown, hasLength(1));
  });

  test('the same limit that refuses another turn is no second notice, and another limit is', () async {
    putAway(binding);
    final phone = await _Phone.open();
    const resetsAt = 1890000000000;
    Json at(int stop) => {
      ...choiceState,
      'stop': 'stop-$stop',
      'resetsAt': resetsAt,
    };
    await phone.app.accountFrame(at(1));
    for (final stop in [2, 3, 4, 5]) {
      await phone.refusedAgain(at(stop), endFirst: stop.isEven);
      expect(phone.notices.shown, hasLength(1), reason: '$stop');
      expect((phone.waits, phone.mark), (true, NoticeKind.question));
    }
    await phone.refusedAgain({
      ...at(6),
      'from': 'id-to',
      'to': 'id-from',
    }, endFirst: true);
    expect(phone.notices.shown, hasLength(2));
    // Minutes after the last one.
    expect(phone.rung, 1);
  });

  for (final endFirst in [true, false]) {
    testWidgets(
      'the refused turn is never Finished, its end told ${endFirst ? 'first' : 'last'}',
      (tester) async {
        final phone = await _Phone.open();
        await phone.app.frameOf('turn_started', {'userMessage': 'go on'});
        if (endFirst) await phone.turnEnds();
        await phone.app.accountFrame(choiceState);
        if (!endFirst) await phone.turnEnds();
        expect(phone.mark, NoticeKind.question);
        await tester.pump(const Duration(seconds: 30));
        expect(phone.mark, NoticeKind.question);
        expect(phone.notices.shown, hasLength(1));
      },
    );
  }

  testWidgets(
    'an end that still waits for its recap is not told after the limit',
    (tester) async {
      final phone = await _Phone.open();
      await phone.app.frameOf('turn_started', {'userMessage': 'go on'});
      await phone.app.frameOf('text_delta', {
        'content': "You've hit your limit.",
      });
      await phone.app.frameOf('turn_ended');
      await phone.app.accountFrame(choiceState);
      await phone.app.accountFrame(null);
      await tester.pump(const Duration(seconds: 30));
      expect(phone.mark, isNull);
    },
  );

  group("Claude Code's own menu at the limit", () {
    test('is no second ring beside it, whichever comes first', () async {
      putAway(binding);
      for (final menuFirst in [true, false]) {
        final phone = await _Phone.open();
        if (menuFirst) await phone.app.limitMenu();
        await phone.app.accountFrame(choiceState);
        if (!menuFirst) await phone.app.limitMenu();
        expect(phone.rung, 1, reason: '$menuFirst');
        expect(phone.notices.shown.last.body, 'Claude Code hit its limit');
        // Closed in the terminal: the limit has still no answer.
        await phone.app.questionClosed('menu');
        expect((phone.isUp, phone.waits), (true, true));
        // It flickers off its pane and back.
        await phone.app.limitMenu();
        await phone.app.questionClosed('menu');
        expect(phone.rung, 1);
        await phone.app.accountFrame(null);
        expect((phone.isUp, phone.waits, phone.mark), (false, false, null));
      }
    });

    test('nor where the same limit refuses another turn', () async {
      putAway(binding);
      for (final menuFirst in [true, false]) {
        final phone = await _Phone.open();
        await phone.app.accountFrame(choiceState);
        await phone.app.limitMenu();
        await phone.app.questionClosed('menu');
        await phone.app.accountFrame(null);
        await phone.app.frameOf('turn_started');
        if (menuFirst) await phone.app.limitMenu();
        await phone.app.accountFrame({...choiceState, 'stop': 'stop-2'});
        if (!menuFirst) await phone.app.limitMenu();
        expect(phone.notices.shown, hasLength(1), reason: '$menuFirst');
        expect(phone.waits, isTrue);
      }
    });

    testWidgets('in front, the two wait as one, and ring once', (tester) async {
      for (final menuFirst in [true, false]) {
        final phone = await _Phone.open();
        if (menuFirst) await phone.app.limitMenu();
        await phone.app.accountFrame(choiceState);
        if (!menuFirst) await phone.app.limitMenu();
        await tester.pump(const Duration(seconds: 14));
        expect(phone.notices.shown, isEmpty);
        await tester.pump(const Duration(seconds: 2));
        expect(
          phone.notices.shown.single.body,
          'Claude Code hit its limit',
          reason: '$menuFirst',
        );
      }
    });
  });

  test(
    "the agent's own question is news at a limit, and leaves it as it is",
    () async {
      putAway(binding);
      final phone = await _Phone.open();
      await phone.app.accountFrame(choiceState);
      await phone.app.question('q');
      expect(phone.notices.shown.last.body, 'Which database?');
      await phone.app.questionClosed('q');
      expect((phone.isUp, phone.waits), (false, true));
      expect(phone.mark, NoticeKind.question);
      await phone.app.question('q2');
      await phone.app.accountFrame(null);
      // The limit is answered: that says nothing of the question.
      expect(
        (phone.isUp, phone.waits, phone.mark),
        (true, true, NoticeKind.question),
      );
    },
  );

  testWidgets('answered within the grace time, a phone in front never rings', (
    tester,
  ) async {
    final phone = await _Phone.open();
    await phone.app.accountFrame(choiceState);
    expect((phone.waits, phone.mark), (true, NoticeKind.question));
    await tester.pump(const Duration(seconds: 10));
    await phone.app.accountFrame(null);
    await tester.pump(const Duration(minutes: 1));
    expect(phone.notices.shown, isEmpty);
  });

  testWidgets('the agent on screen posts nothing', (tester) async {
    final phone = await _Phone.open();
    await phone.app.accountFrame(choiceState, id: 'a');
    await tester.pump(const Duration(minutes: 1));
    expect(phone.notices.shown, isEmpty);
    expect(phone.app.agentNotices.unread.count, 0);
  });

  test("what needs no answer, and someone else's agent, are no news", () async {
    putAway(binding);
    final phone = await _Phone.open();
    for (final state in <Json?>[
      null,
      {'show': 'waiting', 'to': 'id-to'},
      {'show': 'moved', 'to': 'id-to', 'stop': 'stop-1'},
      {'show': 'refused', 'why': 'busy'},
      {'show': 'refused', 'why': 'stopped', 'stop': 'stop-1'},
      {'show': 'postponed', 'stop': 'stop-1'},
    ]) {
      await phone.app.accountFrame(state);
      expect(phone.waits, isFalse, reason: '$state');
    }
    // No other engine has accounts.
    await phone.app.accountFrame(choiceState, engine: 'opencode');
    expect(phone.waits, isFalse);
    for (final machine in const [
      Machine(
        machineId: 'm',
        authMode: MachineAuthMode.remote,
        name: 'Test host',
        sessionKind: 'team',
      ),
      Machine(
        machineId: 'm',
        authMode: MachineAuthMode.remote,
        name: 'Test host',
        shared: true,
      ),
    ]) {
      phone.app.machineStates['m']!.machine = machine;
      await phone.app.accountFrame(null);
      await phone.app.accountFrame(choiceState);
      final state = phone.app.stateOf('m')!;
      expect(
        phoneAgentSummary(
          state,
          state.agents.firstWhere((each) => each.id == 'b'),
        ).tone,
        isNot(PhoneTone.attention),
      );
    }
    expect(phone.notices.shown, isEmpty);
    expect(phone.mark, isNull);
  });

  test('a launch over a limit the last one told of rings nothing', () async {
    putAway(binding);
    final limited = {...agentJson('a'), 'engine': 'claude'};
    for (final (kept, told) in [(true, 0), (false, 1)]) {
      final notices = RecordingNotices();
      final rig = viewerApp(
        systemNotices: notices,
        machineCache: MachineCache(
          store: MemorySnapshotStore(
            jsonEncode({
              'version': 1,
              'machines': [
                {
                  'machineId': 'm',
                  'authMode': 'remote',
                  'name': 'Mac',
                  'status': 'online',
                  'agents': [
                    {...limited, if (kept) 'accountState': choiceState},
                  ],
                },
              ],
            }),
          ),
        ),
      );
      addTearDown(rig.app.dispose);
      rig.api.onMachines = () async {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        return [remoteMachine('m')];
      };
      rig.conn('m').answers['agents_list'] = (_) => {
        'agents': [
          {...limited, 'accountState': choiceState},
        ],
      };
      await rig.app.bootstrap();
      await settle();
      final machine = rig.app.stateOf('m')!;
      expect(machine.agentsFromCache, isFalse);
      expect(notices.shown, hasLength(told), reason: 'kept: $kept');
      expect(
        phoneAgentSummary(machine, machine.agents.single).tone,
        PhoneTone.attention,
      );
    }
  });
}
