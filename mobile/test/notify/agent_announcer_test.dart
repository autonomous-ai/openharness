import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/core/last_opened_agent.dart';
import 'package:harness_mobile/notify/agent_announcer.dart';
import 'package:harness_mobile/notify/agent_notice.dart';
import 'package:harness_mobile/notify/done_notice.dart';
import 'package:harness_mobile/notify/system_notices.dart';

class _RecordingNotices implements SystemNotices {
  final shown = <AgentNoticeMessage>[];
  final cancelled = <AgentRef>[];

  @override
  final opened = ValueNotifier<AgentRef?>(null);

  @override
  final openedDevice = ValueNotifier<String?>(null);

  @override
  Future<bool?> requestPermission() async => null;

  @override
  Future<void> show(AgentNoticeMessage message) async => shown.add(message);

  @override
  Future<void> cancel(AgentRef agent) async => cancelled.add(agent);

  @override
  Future<void> showAccountNotice({
    required String key,
    required String title,
    required String body,
  }) async {}
}

void main() {
  const ref = (machineId: 'm', agentId: 'a');
  const agent = (ref: ref, name: 'Fix login', machine: 'MacBook');
  const news = (
    aborted: false,
    replay: false,
    subagent: false,
    reply: 'Looked at the form.\n\nFixed the login screen and pushed.',
    tier: null,
  );

  late _RecordingNotices system;
  late int chimes;
  late bool front;
  late AgentAnnouncer announcer;

  setUp(() {
    system = _RecordingNotices();
    chimes = 0;
    front = true;
    announcer = AgentAnnouncer(
      system: system,
      chime: () async => chimes++,
      inFront: () => front,
      // Told at once, so each rule here is read on its own; the wait is
      // pinned under fake time below ('a question in front').
      questionGrace: Duration.zero,
    );
    addTearDown(announcer.dispose);
  });

  // Task #3607 (Tony, 2026-11-06): a finished turn is badge only. Done notices
  // are pinned in finished_turn_badge_only_test.dart; a question still rings.
  test('watching: no mark', () {
    announcer.turnEnded(agent, news, watching: () => true);

    expect(announcer.unread.count, 0);
  });

  test('elsewhere in the app: a mark', () {
    announcer.turnEnded(agent, news, watching: () => false);

    expect(announcer.unread.contains(ref), isTrue);
  });

  test('away: a mark', () {
    front = false;
    announcer.turnEnded(agent, news, watching: () => true);

    expect(announcer.unread.contains(ref), isTrue);
  });

  test('a sub-agent turn does nothing at all, even away', () {
    front = false;
    announcer.turnEnded(agent, (
      aborted: false,
      replay: false,
      subagent: true,
      reply: 'x',
      tier: null,
    ), watching: () => false);

    expect(announcer.unread.count, 0);
  });

  group('with the daemon\'s tier', () {
    TurnEnd tiered(NoticeTier tier) => (
      aborted: news.aborted,
      replay: news.replay,
      subagent: news.subagent,
      reply: news.reply,
      tier: tier,
    );

    test('list, away: the agent is marked', () {
      front = false;
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.list),
        watching: () => false,
      );

      expect(announcer.unread.kindFor(ref), NoticeKind.done);
    });

    test('list, elsewhere in the app: a mark', () {
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.list),
        watching: () => false,
      );

      expect(announcer.unread.contains(ref), isTrue);
    });

    test('alert, away: a mark', () {
      front = false;
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.alert),
        watching: () => false,
      );

      expect(announcer.unread.contains(ref), isTrue);
    });

    test('alert, on the agent being watched: nothing at all', () {
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.alert),
        watching: () => true,
      );

      expect(announcer.unread.count, 0);
    });

    test('silent, away: nothing at all', () {
      front = false;
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.silent),
        watching: () => false,
      );

      expect(announcer.unread.count, 0);
    });

    test('a list turn still takes down the question its turn asked', () {
      announcer.questionAsked(
        agent,
        requestId: 'q1',
        prompt: 'Which branch?',
        watching: () => false,
      );
      announcer.turnEnded(
        agent,
        tiered(NoticeTier.list),
        watching: () => false,
      );

      expect(announcer.unread.kindFor(ref), NoticeKind.done);
    });
  });

  group('waiting for the daemon\'s tier', () {
    const wait = Duration(seconds: 4);

    /// The announcer under fake time, so the wait for a tier runs out on
    /// command. Built inside [body]'s zone, as its timer must be.
    void inFakeTime(void Function(FakeAsync time, AgentAnnouncer a) body) {
      fakeAsync((time) {
        final a = AgentAnnouncer(
          system: system,
          chime: () async => chimes++,
          inFront: () => front,
          tierWait: wait,
        );
        body(time, a);
        a.dispose();
      });
    }

    test('a turn\'s end waits for its tier, and goes by it', () {
      inFakeTime((time, a) {
        front = false;
        a.turnEndedAwaitingTier(agent, news, watching: () => false);
        expect(a.unread.count, 0);
        a.tierDecided(ref, NoticeTier.list);
        expect(a.unread.kindFor(ref), NoticeKind.done);
      });
    });

    test('an older daemon\'s recap, with no tier, is a mark at once', () {
      inFakeTime((time, a) {
        front = false;
        a.turnEndedAwaitingTier(agent, news, watching: () => false);
        a.tierDecided(ref, null);
        expect(a.unread.contains(ref), isTrue);
      });
    });

    test('a tier that never comes: a mark once the wait runs out', () {
      inFakeTime((time, a) {
        front = false;
        a.turnEndedAwaitingTier(agent, news, watching: () => false);
        time.elapse(wait - const Duration(milliseconds: 1));
        expect(a.unread.count, 0);
        time.elapse(const Duration(milliseconds: 1));
        expect(a.unread.contains(ref), isTrue);
        a.tierDecided(ref, NoticeTier.alert);
      });
    });

    test('an end that is not news waits for nothing, and a recap for it does nothing', () {
      inFakeTime((time, a) {
        front = false;
        a.turnEndedAwaitingTier(agent, (
          aborted: false,
          replay: false,
          subagent: true,
          reply: 'x',
          tier: null,
        ), watching: () => false);
        a.tierDecided(ref, NoticeTier.alert);
        time.elapse(wait * 2);
        expect(a.unread.count, 0);
      });
    });

    test(
      'a question asked while it waits is what stands: no "done" over it',
      () {
        inFakeTime((time, a) {
          front = false;
          a.turnEndedAwaitingTier(agent, news, watching: () => false);
          a.questionAsked(
            agent,
            requestId: 'q1',
            prompt: 'Which branch?',
            watching: () => false,
          );
          a.tierDecided(ref, NoticeTier.alert);
          expect(a.unread.kindFor(ref), NoticeKind.question);
        });
      },
    );

    test('the turn\'s end takes down the question it asked in, at once', () {
      inFakeTime((time, a) {
        a.questionAsked(
          agent,
          requestId: 'q1',
          prompt: 'Which branch?',
          watching: () => false,
        );
        a.turnEndedAwaitingTier(agent, news, watching: () => false);
        expect(a.unread.contains(ref), isFalse);
      });
    });

    test('a newer end replaces the one waiting, and is marked once', () {
      inFakeTime((time, a) {
        front = false;
        a.turnEndedAwaitingTier(agent, news, watching: () => false);
        time.elapse(wait ~/ 2);
        a.turnEndedAwaitingTier(agent, (
          aborted: false,
          replay: false,
          subagent: false,
          reply: 'Second answer.',
          tier: null,
        ), watching: () => false);
        time.elapse(wait ~/ 2);
        expect(a.unread.count, 0, reason: 'the first one\'s wait was dropped');
        time.elapse(wait);
        expect(a.unread.count, 1);
      });
    });
  });

  test('a finished turn marks each agent once, however many agents finish', () {
    front = false;
    const other = (
      ref: (machineId: 'm', agentId: 'b'),
      name: 'Docs',
      machine: 'MacBook',
    );
    announcer.turnEnded(agent, news, watching: () => false);
    announcer.turnEnded(agent, news, watching: () => false);
    announcer.turnEnded(other, news, watching: () => false);
    expect(announcer.unread.count, 2, reason: 'one mark for each agent');
  });

  test('an agent is one mark however many turns it finished', () {
    announcer.turnEnded(agent, news, watching: () => false);
    announcer.turnEnded(agent, news, watching: () => false);

    expect(announcer.unread.count, 1);
    announcer.unread.clear(ref);
    expect(announcer.unread.count, 0);
  });

  group('going to the agent', () {
    test('takes down its mark', () {
      front = false;
      announcer.questionAsked(
        agent,
        requestId: 'q1',
        prompt: 'Which branch?',
        watching: () => false,
      );
      front = true;
      announcer.seen(ref);
      expect(announcer.unread.contains(ref), isFalse);
    });

    test('takes down a finished turn\'s mark', () {
      // A finished turn: marked, and no notice posted.
      announcer.turnEnded(agent, news, watching: () => false);
      announcer.seen(ref);
      expect(announcer.unread.contains(ref), isFalse);
    });

    test('signing out takes every mark down', () {
      front = false;
      announcer.questionAsked(
        agent,
        requestId: 'q1',
        prompt: 'Which branch?',
        watching: () => false,
      );
      announcer.reset();
      expect(announcer.unread.count, 0);
    });
  });

  group('questions', () {
    AgentNotice ask({String id = 'q1', bool watching = false}) =>
        announcer.questionAsked(
          agent,
          requestId: id,
          prompt: 'Which database?',
          watching: () => watching,
        );

    test(
      'one answered while the phone was away goes; one still open stays',
      () {
        const other = (machineId: 'm', agentId: 'b');
        const elsewhere = (machineId: 'm2', agentId: 'a');
        front = false;
        ask();
        announcer.questionAsked(
          (ref: other, name: 'Other', machine: 'MacBook'),
          requestId: 'q2',
          prompt: 'Which branch?',
          watching: () => false,
        );
        announcer.questionAsked(
          (ref: elsewhere, name: 'Far', machine: 'Mini'),
          requestId: 'q3',
          prompt: 'Merge?',
          watching: () => false,
        );
        announcer.questionsOpen('m', {'q2'});
        expect(announcer.unread.contains(ref), isFalse);
        expect(announcer.unread.kindFor(other), NoticeKind.question);
        expect(
          announcer.unread.kindFor(elsewhere),
          NoticeKind.question,
          reason: 'another machine said nothing of it',
        );
        // Heard again later it is open again.
        ask();
        expect(announcer.unread.kindFor(ref), NoticeKind.question);
      },
    );

    test('an open list leaves a finished turn\'s mark alone', () {
      announcer.turnEnded(agent, news, watching: () => false);
      announcer.questionsOpen('m', {});
      expect(announcer.unread.kindFor(ref), NoticeKind.done);
    });

    test('a new question elsewhere: a question mark', () {
      ask();
      expect(announcer.unread.kindFor(ref), NoticeKind.question);
      expect(announcer.unread.anyQuestion, isTrue);
    });

    test('the dialog moving to its next page is a new question', () {
      ask();
      ask(id: 'q2');
      expect(announcer.unread.kindFor(ref), NoticeKind.question);
    });

    test('answered elsewhere: its mark comes down', () {
      front = false;
      ask();
      announcer.questionClosed(ref, requestId: 'q1');
      expect(announcer.unread.contains(ref), isFalse);
    });

    test('a stale close leaves the question that replaced it', () {
      ask();
      ask(id: 'q2');
      announcer.questionClosed(ref, requestId: 'q1');
      expect(announcer.unread.kindFor(ref), NoticeKind.question);
    });

    test('a close never takes down a finished turn\'s mark', () {
      announcer.turnEnded(agent, news, watching: () => false);
      announcer.questionClosed(ref);
      expect(announcer.unread.kindFor(ref), NoticeKind.done);
    });

    test('the question after a finish is the mark that stands', () {
      announcer.turnEnded(agent, news, watching: () => false);
      ask();
      expect(announcer.unread.kindFor(ref), NoticeKind.question);
    });

    test('its turn ending with nothing to say takes the question down', () {
      ask();
      announcer.turnEnded(agent, (
        aborted: false,
        replay: false,
        subagent: false,
        reply: null,
        tier: null,
      ), watching: () => false);
      expect(announcer.unread.contains(ref), isFalse);
      // A new turn may ask it again.
      ask();
      expect(announcer.unread.kindFor(ref), NoticeKind.question);
    });

    test('a deleted agent takes its mark with it', () {
      front = false;
      ask();
      announcer.forgetAgent(ref);
      expect(announcer.unread.contains(ref), isFalse);
    });
  });

  // 2026-11-05: a Team machine's approvals ("Approve Bash command: …"), each
  // answered at its desk in seconds, and dialogs flickering off the pane and
  // on, buzzed a phone over and over.
  group('a question in front', () {
    const grace = Duration(seconds: 15);
    const cooldown = Duration(minutes: 5);
    const reopen = Duration(minutes: 10);
    final start = DateTime(2026, 11, 5, 12);

    /// The announcer under fake time and a clock that follows it, built
    /// inside [body]'s zone as its timers must be.
    void inFakeTime(void Function(FakeAsync time, AgentAnnouncer a) body) {
      fakeAsync((time) {
        final a = AgentAnnouncer(
          system: system,
          chime: () async => chimes++,
          inFront: () => front,
          questionGrace: grace,
          alertCooldown: cooldown,
          reopenWindow: reopen,
          now: () => start.add(time.elapsed),
        );
        body(time, a);
        a.dispose();
      });
    }

    AgentNotice ask(
      AgentAnnouncer a, {
      String id = 'q1',
      NoticeAgent who = agent,
      bool watching = false,
    }) => a.questionAsked(
      who,
      requestId: id,
      prompt: 'Approve Bash command: npm test',
      watching: () => watching,
    );

    test('marked at once', () {
      inFakeTime((time, a) {
        ask(a);
        expect(a.unread.kindFor(ref), NoticeKind.question);
      });
    });

    test('answered within its grace — at the desk, by an auto mode — its mark goes', () {
      inFakeTime((time, a) {
        ask(a);
        time.elapse(const Duration(seconds: 3));
        a.questionClosed(ref, requestId: 'q1');
        time.elapse(grace * 2);
        expect(a.unread.contains(ref), isFalse);
      });
    });

    test('a dialog flickering off the pane: its mark goes and comes back', () {
      inFakeTime((time, a) {
        ask(a);
        time.elapse(grace);
        for (var i = 0; i < 5; i++) {
          a.questionClosed(ref, requestId: 'q1');
          expect(a.unread.contains(ref), isFalse);
          time.elapse(const Duration(milliseconds: 1500));
          ask(a);
          expect(
            a.unread.kindFor(ref),
            NoticeKind.question,
            reason: 'it is open again',
          );
          time.elapse(const Duration(seconds: 5));
        }
      });
    });

    test('another question of the agent within the cooldown is marked', () {
      inFakeTime((time, a) {
        ask(a);
        time.elapse(grace);
        a.questionClosed(ref, requestId: 'q1');
        ask(a, id: 'q2');
        time.elapse(grace);
        expect(a.unread.kindFor(ref), NoticeKind.question);
      });
    });

    test('going to the agent within its grace takes its mark down', () {
      inFakeTime((time, a) {
        ask(a);
        time.elapse(const Duration(seconds: 5));
        a.seen(ref);
        time.elapse(grace * 2);
        expect(a.unread.contains(ref), isFalse);
      });
    });

    test('on the agent: no mark', () {
      inFakeTime((time, a) {
        ask(a, watching: true);
        time.elapse(grace * 2);
        expect(a.unread.count, 0);
      });
    });

    test('signing out drops a question still waiting', () {
      inFakeTime((time, a) {
        ask(a);
        a.reset();
        time.elapse(grace * 2);
        expect(a.unread.count, 0);
      });
    });
  });

  group('a Harness Team account\'s agents (2026-11-05: Dee\'s phone buzzed for a teammate\'s tester)', () {
    const teamRef = (machineId: 'team-mac', agentId: 't');
    const teamAgent = (
      ref: teamRef,
      name: 'Tester 3256',
      machine: 'Macs-Mac-Studio-2.local · Team',
    );

    late AgentAnnouncer withTeam;

    setUp(() {
      withTeam = AgentAnnouncer(
        system: system,
        chime: () async => chimes++,
        inFront: () => front,
        questionGrace: Duration.zero,
        inTeamAccount: (ref) => ref.machineId == 'team-mac',
      );
      addTearDown(withTeam.dispose);
    });

    test('a turn end: no mark', () {
      front = false;
      withTeam.turnEnded(teamAgent, news, watching: () => false);

      expect(withTeam.unread.count, 0);
    });

    test('a turn end waiting for its tier says nothing either', () {
      front = false;
      withTeam.turnEndedAwaitingTier(teamAgent, news, watching: () => false);
      withTeam.tierDecided(teamRef, NoticeTier.alert);

      expect(withTeam.unread.count, 0);
    });

    test('a question says nothing, in front or away', () {
      for (final away in [true, false]) {
        front = !away;
        withTeam.questionAsked(
          teamAgent,
          requestId: 'q${away ? 1 : 2}',
          prompt: 'Approve Bash command: git push',
          watching: () => false,
        );
      }
      expect(withTeam.unread.count, 0);
    });

    test('the owner\'s own agent is still marked, beside it', () {
      front = false;
      withTeam.turnEnded(teamAgent, news, watching: () => false);
      withTeam.turnEnded(agent, news, watching: () => false);

      expect(withTeam.unread.contains(ref), isTrue);
      expect(withTeam.unread.contains(teamRef), isFalse);
    });
  });

  group('noticeBody', () {
    test('keeps the last paragraph, on one line', () {
      expect(noticeBody('a\n\nb  c\nd'), 'b c d');
    });

    test('cuts a long reply with an ellipsis', () {
      final body = noticeBody('x' * 400, limit: 20);
      expect(body.length, 20);
      expect(body.endsWith('…'), isTrue);
    });

    test('never cuts an emoji in half', () {
      // 🎉 is two UTF-16 units. Cut between them, the lock screen got a lone
      // surrogate — which the platform channel's UTF-8 encoding turns into
      // U+FFFD, a `�` in front of the ellipsis.
      final body = noticeBody('${'x' * 18}🎉 and the rest', limit: 20);
      expect(body, '${'x' * 18}…');
      expect(
        body.codeUnits.any((unit) => unit >= 0xD800 && unit <= 0xDFFF),
        isFalse,
      );
      // An emoji that fits whole is kept whole.
      expect(noticeBody('${'x' * 17}🎉 and more', limit: 20), '${'x' * 17}🎉…');
    });

    test('a reply that is only whitespace says nothing', () {
      expect(noticeBody(' \n\n  \t'), '');
    });

    test('a question is one line already, and is said as asked', () {
      expect(
        noticeBody('Approve Bash command: psql -f migrate.sql'),
        'Approve Bash command: psql -f migrate.sql',
      );
    });
  });
}
