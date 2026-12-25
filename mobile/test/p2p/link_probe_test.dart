import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/p2p/link_probe.dart';

void main() {
  test('time the phone slept through is not the machine\'s silence', () {
    fakeAsync((async) {
      var slept = Duration.zero;
      var sent = 0;
      final quiet = <DateTime>[];
      final start = DateTime.utc(2026, 12, 25);
      late final LinkProbe probe;
      probe = LinkProbe(
        send: () => sent++,
        onUnanswered: () {},
        onQuiet: quiet.add,
        now: () => start.add(async.elapsed + slept),
      )..start();
      async.elapse(LinkProbe.idleAfter);
      expect(sent, 1);
      // Its timers stood still for an hour with that probe out: asked afresh, no verdict.
      slept = const Duration(hours: 1);
      async.elapse(LinkProbe.answerWithin ~/ 2);
      expect(quiet, isEmpty);
      expect(sent, 2);
      async.elapse(LinkProbe.answerWithin);
      expect(quiet, hasLength(1));
      probe.stop();
      async.elapse(const Duration(minutes: 5));
      expect(quiet, hasLength(1));
      expect(async.pendingTimers, isEmpty);
    });
  });
}
