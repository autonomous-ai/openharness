import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/notify/agent_notice.dart';
import 'package:harness_mobile/notify/system_notices.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/phone_status.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'agent_pager_fixture.dart';
import 'support/cli_dialog_lines.dart';

/// An engine's own dialog (a sign-in, a folder's trust) on the phone: its
/// agent waits as for a question, by the line its daemon sent, and only the
/// daemon's close frames take it down; a turn's end does not (#5694).
void main() {
  const b = (machineId: 'm', agentId: 'b');

  Map<String, dynamic> dialogFrame(String kind, String? line) => {
    'type': 'commander_question',
    'agentId': 'b',
    'payload': <String, dynamic>{
      'requestId': 'd_$kind',
      'questions': <Object>[],
      'dialog': kind,
      'line': ?line,
      'notification': {'id': 'd_$kind', 'kind': 'needsYou'},
    },
  };

  Map<String, dynamic> frame(String type, Map<String, dynamic> payload) => {
    'type': type,
    'agentId': 'b',
    'payload': payload,
  };

  /// `a` on screen, `b` the one that asks; notices land in [recording].
  Future<AppNotifier> rig(_Recording recording) async {
    final app = pagerApp(PagerConn(), systemNotices: recording);
    addTearDown(app.dispose);
    await liveAgent(app, 'a');
    return app;
  }

  /// The phone put away, as `notify/announcer_lifecycle_test.dart` does: a
  /// question is told at once, as a notice.
  void putAway(WidgetTester tester) {
    for (final state in [
      AppLifecycleState.resumed,
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
  }

  /// Back in front, with the live agent's frame acknowledged: its ack timer
  /// must not outlive the test.
  Future<void> bringBack(WidgetTester tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump(const Duration(seconds: 1));
  }

  for (final MapEntry(key: kind, value: line) in cliDialogLines().entries) {
    test('a $kind dialog makes its agent wait, by its line', () async {
      final app = await rig(_Recording());

      await app.handleEventForTest('m', dialogFrame(kind, line));

      expect(app.questionFor('m', 'b')!.line, line);
      final entry = agentIndex(app).singleWhere((e) => e.agent.id == 'b');
      expect(entry.isWaiting, isTrue);
      expect(
        waitingAgents(agentIndex(app)).map((e) => e.agent.id),
        contains('b'),
      );
      expect(
        phoneAgentSummary(app.stateOf('m')!, entry.agent).label,
        'Waiting for you',
      );
      expect(app.agentNotices.unread.kindFor(b), NoticeKind.question);
    });

    testWidgets('a $kind dialog rings a notice with its line, once', (
      tester,
    ) async {
      final recording = _Recording();
      final app = await rig(recording);
      putAway(tester);

      await app.handleEventForTest('m', dialogFrame(kind, line));

      final shown = recording.shown.single;
      expect(shown.title, app.stateOf('m')!.agents[1].displayName);
      expect(shown.body, line);
      expect(shown.kind, NoticeKind.question);

      // The daemon's re-announce of the same dialog is no new news.
      await app.handleEventForTest('m', dialogFrame(kind, line));
      expect(recording.shown, hasLength(1));
      await bringBack(tester);
    });

    test(
      'a $kind dialog outlives its turn; only the daemon closes it',
      () async {
        final app = await rig(_Recording());

        await app.handleEventForTest('m', frame('turn_started', {}));
        // The turn says something, so its end is news: no "done" is told over
        // the dialog still drawn.
        await app.handleEventForTest(
          'm',
          frame('text_delta', {'content': 'Checking the folder.'}),
        );
        await app.handleEventForTest('m', dialogFrame(kind, line));
        await app.handleEventForTest('m', frame('turn_ended', {}));
        await app.handleEventForTest('m', frame('turn_summary', {}));

        expect(app.questionFor('m', 'b'), isNotNull);
        expect(app.agentNotices.unread.kindFor(b), NoticeKind.question);

        await app.handleEventForTest(
          'm',
          frame('commander_question_close', {'requestId': 'd_$kind'}),
        );
        expect(app.questionFor('m', 'b'), isNull);
        expect(app.agentNotices.unread.contains(b), isFalse);
      },
    );

    test('the open list takes a $kind dialog down', () async {
      final app = await rig(_Recording());

      await app.handleEventForTest('m', dialogFrame(kind, line));
      await app.handleEventForTest(
        'm',
        frame('commander_questions_open', {'requestIds': <String>[]}),
      );

      expect(app.questionFor('m', 'b'), isNull);
    });
  }

  testWidgets('a dialog from a daemon before #5694 waits, as Needs you', (
    tester,
  ) async {
    final recording = _Recording();
    final app = await rig(recording);
    putAway(tester);

    await app.handleEventForTest('m', dialogFrame('trust', null));

    expect(app.questionFor('m', 'b')!.line, 'Needs you');
    expect(recording.shown.single.body, 'Needs you');
    await bringBack(tester);
  });

  testWidgets(
    'a reconnect re-announcing a dialog waits again and rings nothing new',
    (tester) async {
      final recording = _Recording();
      final app = await rig(recording);
      putAway(tester);
      final line = cliDialogLines()['trust']!;

      await app.handleEventForTest('m', dialogFrame('trust', line));
      app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
      await app.handleEventForTest('m', dialogFrame('trust', line));

      expect(
        agentIndex(app).singleWhere((e) => e.agent.id == 'b').isWaiting,
        isTrue,
      );
      expect(recording.shown, hasLength(1));
      await bringBack(tester);
    },
  );

  test('a question that replaces a dialog shows its own words', () async {
    final app = await rig(_Recording());

    await app.handleEventForTest(
      'm',
      dialogFrame('trust', cliDialogLines()['trust']),
    );
    await app.handleEventForTest(
      'm',
      frame('commander_question', {
        'requestId': 'q1',
        'questions': [
          {'q': 'Which database?'},
        ],
      }),
    );
    // The dialog's close, late: the question that replaced it stays.
    await app.handleEventForTest(
      'm',
      frame('commander_question_close', {'requestId': 'd_trust'}),
    );

    expect(app.questionFor('m', 'b')!.line, 'Which database?');

    // An ordinary question still ends with its turn.
    await app.handleEventForTest('m', frame('turn_ended', {}));
    expect(app.questionFor('m', 'b'), isNull);
  });

  // An agent that moved conversation (a /clear) under a question a cancel left: the computer closes it by the
  // conversation it was asked in, which names no agent any more (cli/src/core/questions.ts).
  test(
    'a question closes by its request once its agent left the conversation it '
    'was asked in',
    () async {
      final app = await rig(_Recording());
      Future<void> closed(String requestId) => app.handleEventForTest('m', {
        'type': 'commander_question_close',
        'agentId': 'session-before',
        'dbSessionId': 'session-before',
        'payload': {'requestId': requestId},
      });

      await app.handleEventForTest('m', frame('turn_started', {}));
      await app.handleEventForTest(
        'm',
        frame('commander_question', {
          'requestId': 'q1',
          'questions': [
            {'q': 'Which database?'},
          ],
        }),
      );
      await app.handleEventForTest(
        'm',
        frame('agent_activity', {
          'activity': {'state': 'idle'},
        }),
      );
      await closed('q0');
      expect(app.questionFor('m', 'b')?.requestId, 'q1');
      expect(app.agentNotices.unread.kindFor(b), NoticeKind.question);

      await closed('q1');
      expect(app.questionFor('m', 'b'), isNull);
      expect(app.agentNotices.unread.contains(b), isFalse);
    },
  );
}

class _Recording extends SilentSystemNotices {
  final shown = <AgentNoticeMessage>[];

  @override
  Future<void> show(AgentNoticeMessage message) async => shown.add(message);
}
