import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/notify/agent_notice.dart';
import 'package:harness_mobile/notify/question_notice.dart';

/// The dial's rule for a question — `ui_question_show` / `ui_question_close`.
void main() {
  const a = (machineId: 'm', agentId: 'a');
  const b = (machineId: 'm', agentId: 'b');

  test('a request is news once per agent', () {
    final asked = AskedQuestions();
    expect(asked.hear(a, 'q1'), isTrue);
    expect(asked.hear(a, 'q1'), isFalse);
    expect(asked.hear(b, 'q1'), isTrue, reason: 'another agent');
    expect(asked.hear(a, 'q2'), isTrue, reason: 'the next page');
  });

  test('only the open request, or any, can be forgotten', () {
    final asked = AskedQuestions()..hear(a, 'q2');
    expect(asked.forget(a, requestId: 'q1'), isFalse);
    expect(asked.forget(a, requestId: ''), isTrue);
    expect(asked.forget(a), isFalse, reason: 'already gone');
    expect(asked.hear(a, 'q2'), isTrue, reason: 'asked again after its end');
  });

  test('says what each of one machine\'s agents was asked, and no other machine\'s', () {
    const other = (machineId: 'm2', agentId: 'a');
    final asked = AskedQuestions()
      ..hear(a, 'q1')
      ..hear(b, 'q2')
      ..hear(other, 'q3');
    expect(asked.askedOn('m'), {a: 'q1', b: 'q2'});
    expect(asked.askedOn('m2'), {other: 'q3'});
    expect(asked.askedOn('nobody'), isEmpty);
    expect(asked.asking(a), isTrue);
    asked.forget(a);
    expect(asked.asking(a), isFalse);
    expect(asked.askedOn('m'), {b: 'q2'});
  });

  test('a repeat is silent; a new one escalates like a finished turn', () {
    for (final inFront in [true, false]) {
      expect(
        decideQuestionNotice(isNew: false, inFront: inFront, watching: false),
        AgentNotice.none,
      );
    }
    expect(
      decideQuestionNotice(isNew: true, inFront: true, watching: true),
      AgentNotice.chime,
    );
    expect(
      decideQuestionNotice(isNew: true, inFront: true, watching: false),
      AgentNotice.alert,
    );
    expect(
      decideQuestionNotice(isNew: true, inFront: false, watching: true),
      AgentNotice.alert,
    );
  });

  test('the request open on an agent, or none', () {
    final asked = AskedQuestions()..hear(a, 'q1');
    expect(asked.openOn(a), 'q1');
    expect(asked.openOn(b), isNull);
    asked.hear(a, 'q2');
    expect(asked.openOn(a), 'q2', reason: 'the next page is the one open');
    asked.forget(a);
    expect(asked.openOn(a), isNull);
  });

  group('never a second buzz for what the person was told', () {
    test(
      'told already: posted quietly, or nothing on the agent being watched',
      () {
        expect(
          decideQuestionNotice(
            isNew: true,
            inFront: true,
            watching: false,
            told: true,
          ),
          AgentNotice.quiet,
        );
        expect(
          decideQuestionNotice(
            isNew: true,
            inFront: false,
            watching: true,
            told: true,
          ),
          AgentNotice.quiet,
          reason: 'watching only counts in front',
        );
        expect(
          decideQuestionNotice(
            isNew: true,
            inFront: true,
            watching: true,
            told: true,
          ),
          AgentNotice.none,
        );
      },
    );

    test('cooling: what would buzz is posted quietly; a chime on the agent watched stays', () {
      expect(
        decideQuestionNotice(
          isNew: true,
          inFront: true,
          watching: false,
          cooling: true,
        ),
        AgentNotice.quiet,
      );
      expect(
        decideQuestionNotice(
          isNew: true,
          inFront: false,
          watching: false,
          cooling: true,
        ),
        AgentNotice.quiet,
      );
      expect(
        decideQuestionNotice(
          isNew: true,
          inFront: true,
          watching: true,
          cooling: true,
        ),
        AgentNotice.chime,
      );
    });

    test('a repeat is nothing, whatever was told', () {
      expect(
        decideQuestionNotice(
          isNew: false,
          inFront: false,
          watching: false,
          told: true,
          cooling: true,
        ),
        AgentNotice.none,
      );
    });

    test('quiet marks and posts, and never taps', () {
      expect(AgentNotice.quiet.marks, isTrue);
      expect(AgentNotice.quiet.alerts, isTrue);
      expect(AgentNotice.quiet.chimes, isFalse);
    });
  });
}
