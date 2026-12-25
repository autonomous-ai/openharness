import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/notify/agent_announcer.dart';
import 'package:harness_mobile/notify/done_notice.dart';

/// Task #3607 (Tony, 2026-11-06): an agent finishing a turn is badge only. The
/// agent is marked unread; nothing rings, nothing is posted to the
/// notification centre. A question, or an approval, still rings.
void main() {
  const ref = (machineId: 'm', agentId: 'a');
  const agent = (ref: ref, name: 'Fix login', machine: 'MacBook');

  TurnEnd end({NoticeTier? tier, String? reply = 'Fixed the login screen.'}) =>
      (
        aborted: false,
        replay: false,
        subagent: false,
        reply: reply,
        tier: tier,
      );

  group('what a finished turn is worth', () {
    test('a mark, at every tier the daemon gives', () {
      for (final tier in [null, NoticeTier.alert, NoticeTier.list]) {
        for (final inFront in [true, false]) {
          final notice = turnEndMarks(
            end(tier: tier),
            inFront: inFront,
            watching: false,
          );
          expect(notice, isTrue);
        }
      }
    });

    test('nothing at all for the agent the person is looking at', () {
      for (final tier in [null, NoticeTier.alert, NoticeTier.list]) {
        expect(
          turnEndMarks(end(tier: tier), inFront: true, watching: true),
          isFalse,
        );
      }
    });

    test('silent, and a turn that is not news, stay nothing', () {
      expect(
        turnEndMarks(
          end(tier: NoticeTier.silent),
          inFront: false,
          watching: false,
        ),
        isFalse,
      );
      expect(
        turnEndMarks(end(reply: null), inFront: false, watching: false),
        isFalse,
      );
    });
  });

  group('the announcer', () {
    late bool front;
    late AgentAnnouncer announcer;

    setUp(() {
      front = false;
      announcer = AgentAnnouncer(inFront: () => front);
      addTearDown(announcer.dispose);
    });

    test('a finished turn away marks the agent', () {
      announcer.turnEnded(agent, end(), watching: () => false);

      expect(announcer.unread.contains(ref), isTrue);
    });

    test('a finished turn with the app on another agent: a mark', () {
      front = true;
      announcer.turnEnded(agent, end(), watching: () => false);

      expect(announcer.unread.contains(ref), isTrue);
    });

    test('a finished turn of the agent on screen: nothing at all', () {
      front = true;
      announcer.turnEnded(agent, end(), watching: () => true);

      expect(announcer.unread.count, 0);
    });
  });
}
