import 'package:flutter_test/flutter_test.dart';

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

  test('the request open on an agent, or none', () {
    final asked = AskedQuestions()..hear(a, 'q1');
    expect(asked.openOn(a), 'q1');
    expect(asked.openOn(b), isNull);
    asked.hear(a, 'q2');
    expect(asked.openOn(a), 'q2', reason: 'the next page is the one open');
    asked.forget(a);
    expect(asked.openOn(a), isNull);
  });
}
