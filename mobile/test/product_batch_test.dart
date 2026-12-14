import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:harness_mobile/measurement/product_measurement.dart';

/// Noon UTC, so no time zone moves a report's day.
final _epoch = DateTime.utc(2026, 12, 14, 12);

/// The spec's pacing: a batch 15 minutes after its first waiting counter, of
/// at most 8 reports with the server's 32 counters each.
const _batchDelay = Duration(minutes: 15);
const _maxReports = 8;
const _repeated = 'ui_phone_screen_find_swipe';

/// The backend as product usage sees it: the settings read and the report.
class _Backend {
  _Backend(this.async);
  final FakeAsync async;
  var settings = 0;
  final readAt = <Duration>[];
  var settingsFail = false;
  Map<String, dynamic> choice = {'enabled': true, 'revision': 0};
  final reports = <Map<String, dynamic>>[], accepted = <Map<String, dynamic>>[];

  /// The next reports' answers, in order: a map is answered, anything else
  /// thrown. Every other report is accepted.
  final answers = <Object>[];

  /// While set, a report waits for it before its answer.
  Future<void>? gate;

  /// While set, a settings read waits for it before its answer.
  Future<void>? readGate;

  Future<Map<String, dynamic>> read() async {
    settings++;
    readAt.add(async.elapsed);
    if (readGate case final gate?) await gate;
    if (settingsFail) throw StateError('offline');
    return choice;
  }

  Future<Map<String, dynamic>> send(Map<String, dynamic> report) async {
    reports.add(report);
    if (gate case final gate?) await gate;
    if (answers.isEmpty) {
      accepted.add(report);
      return {'accepted': true};
    }
    final answer = answers.removeAt(0);
    if (answer is Map<String, dynamic>) return answer;
    throw answer;
  }

  /// Every counter the backend took, summed.
  Map<String, int> totals() {
    final sum = <String, int>{};
    for (final report in accepted) {
      for (final MapEntry(:key, :value)
          in (report['counters'] as Map<String, int>).entries) {
        sum[key] = (sum[key] ?? 0) + value;
      }
    }
    return sum;
  }

  /// Settings reads and reports sent so far.
  (int, int) get asked => (settings, reports.length);
}

/// Signed in, sharing on, on the fake clock; the sign-in batch is the first
/// settings read.
ProductMeasurement _signIn(FakeAsync async, _Backend backend) {
  var receipts = 0;
  return ProductMeasurement(
    surface: 'phone',
    automatic: true,
    now: () => async.getClock(_epoch).now(),
    receipt: () => 'receipt-${receipts++}',
    sendSetup: (_) async => throw StateError('No signed-out report expected'),
  )..account('scope', choice: backend.read, send: backend.send);
}

/// Counts [count] distinct counters, from `m[from]` on, and returns their names.
List<String> _distinct(ProductMeasurement usage, int count, {int from = 0}) {
  final names = <String>[];
  for (var i = from; i < from + count; i++) {
    usage.mark(ProductFlow.signIn, 'm$i');
    names.add('ui_phone_sign_in_m$i');
  }
  return names;
}

void _repeat(ProductMeasurement usage, int times) {
  for (var i = 0; i < times; i++) {
    usage.screenOpened(PhoneScreen.find, ScreenOpening.swipe);
  }
}

void main() {
  test(
    'a batch goes 15 minutes after the first waiting counter, not each minute',
    () {
      fakeAsync((async) {
        final backend = _Backend(async);
        final usage = _signIn(async, backend);
        async.flushMicrotasks();
        _repeat(usage, 1);
        final opening = Timer.periodic(
          const Duration(minutes: 1),
          (_) => _repeat(usage, 1),
        );
        async.elapse(const Duration(minutes: 14, seconds: 59));
        expect(backend.asked, (1, 0));
        async.elapse(const Duration(seconds: 1));
        expect(backend.asked, (2, 1));
        async.elapse(_batchDelay);
        expect(backend.asked, (3, 2));
        opening.cancel();
        usage.dispose();
      });
    },
  );

  test('with nothing waiting, nothing reads settings on a clock', () {
    for (final enabled in [true, false]) {
      fakeAsync((async) {
        final backend = _Backend(async)
          ..choice = {'enabled': enabled, 'revision': 0};
        final usage = _signIn(async, backend);
        async.flushMicrotasks();
        // With sharing off, an opening counts nothing.
        final opening = Timer.periodic(const Duration(minutes: 1), (_) {
          if (!enabled) _repeat(usage, 1);
        });
        async.elapse(const Duration(hours: 3));
        expect(backend.asked, (1, 0), reason: 'enabled: $enabled');
        opening.cancel();
        usage.dispose();
      });
    }
  });

  test('a batch sends at most 8 reports; the rest goes in the next', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      final names = _distinct(usage, 300);
      async.flushMicrotasks();
      expect(backend.asked, (2, _maxReports));
      async.elapse(_batchDelay);
      // 300 counters: 8 reports of 32, then 32 and 12.
      expect(backend.asked, (3, _maxReports + 2));
      expect(backend.totals(), {for (final name in names) name: 1});
      usage.dispose();
    });
  });

  test('more than 32 waiting counters, or one counter at 500, sends the batch at once', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _distinct(usage, 32);
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      _distinct(usage, 1, from: 32);
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));

      // The next early batch may go a minute later.
      async.elapse(const Duration(minutes: 1));
      _repeat(usage, 499);
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));
      _repeat(usage, 1);
      async.flushMicrotasks();
      expect(backend.asked, (3, 3));
      expect(backend.reports.last['counters'], {_repeated: 500});
      usage.dispose();
    });
  });

  test('early batches are at least a minute apart', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _distinct(usage, 33);
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));
      async.elapse(const Duration(seconds: 10));
      _distinct(usage, 33, from: 33);
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));
      async.elapse(const Duration(seconds: 49));
      expect(backend.asked, (2, 2));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (3, 4));
      usage.dispose();
    });
  });

  test('a counter at 500 that a batch left goes at the minute\'s end, not at 15 minutes', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _distinct(usage, 300);
      _repeat(usage, 600);
      async.flushMicrotasks();
      expect(backend.asked, (2, _maxReports));
      expect(backend.totals(), isNot(contains(_repeated)));
      async.elapse(const Duration(seconds: 59));
      expect(backend.settings, 2);
      async.elapse(const Duration(seconds: 1));
      expect(backend.settings, 3);
      expect(backend.totals()[_repeated], 600);
      usage.dispose();
    });
  });

  test('settings that fail to load hold the batch, and retry at 1, 2, 5, then 15 minutes', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      backend.settingsFail = true;
      async.elapse(const Duration(seconds: 30));
      _repeat(usage, 1);
      async.elapse(const Duration(minutes: 60));
      Duration at(int minutes) => Duration(minutes: minutes, seconds: 30);
      expect(backend.readAt.skip(1), [
        at(15),
        at(16),
        at(18),
        at(23),
        at(38),
        at(53),
      ]);
      expect(backend.reports, isEmpty);
      backend.settingsFail = false;
      async.elapse(const Duration(minutes: 8));
      expect(backend.readAt.last, at(68));
      expect(backend.reports, hasLength(1));
      expect(backend.totals()[_repeated], 1);
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (8, 1));
      usage.dispose();
    });
  });

  test('unknown settings retry until one answers, then nothing', () {
    fakeAsync((async) {
      final backend = _Backend(async)..settingsFail = true;
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      expect(backend.settings, 1);
      async.elapse(const Duration(minutes: 1));
      expect(backend.settings, 2);
      backend.settingsFail = false;
      async.elapse(const Duration(minutes: 1, seconds: 59));
      expect(backend.settings, 2);
      async.elapse(const Duration(seconds: 1));
      expect(backend.settings, 3);
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (3, 0));
      usage.dispose();
    });
    // Answered once since sign-in: a later read that fails with nothing
    // waiting arms nothing.
    fakeAsync((async) {
      // The choice changed elsewhere: the queue is dropped, and the read
      // right after answers with no usable choice, so the settings stay
      // unknown and the next flush reads them.
      final answer = Completer<void>();
      final backend = _Backend(async)
        ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'})
        ..gate = answer.future;
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1);
      async.elapse(_batchDelay);
      expect(backend.asked, (2, 1));
      backend
        ..choice = {'enabled': true}
        ..gate = null;
      answer.complete();
      async.flushMicrotasks();
      expect(backend.asked, (3, 1));
      backend.settingsFail = true;
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(backend.asked, (4, 1));
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (4, 1));
      usage.dispose();
    });
  });

  test('a storm of counts starts at most one early batch a minute', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      // A screen opened on every frame: 500 counts every 8 seconds.
      final storm = Timer.periodic(
        const Duration(seconds: 8),
        (_) => _repeat(usage, 500),
      );
      async.elapse(const Duration(seconds: 8));
      expect(backend.asked, (2, 1));
      // Inside the minute the next one waits for its end.
      async.elapse(const Duration(seconds: 59));
      expect(backend.asked, (2, 1));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (3, 2));
      async.elapse(const Duration(minutes: 9));
      expect(backend.asked, (12, 11));
      storm.cancel();
      async.elapse(const Duration(hours: 1));
      expect(backend.totals()[_repeated], greaterThan(500 * 10));
      usage.dispose();
    });
  });

  test('a report stuck on a failure starts no early batch for new names', () {
    fakeAsync((async) {
      // Offline: a send that fails keeps its report.
      final backend = _Backend(async)
        ..answers.addAll(List.filled(10, StateError('offline')));
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1);
      async.elapse(_batchDelay);
      expect(backend.asked, (2, 1));
      final stuck = backend.reports.single['id'];
      // 40 new names, past a full report.
      _distinct(usage, 40);
      async.elapse(const Duration(minutes: 14, seconds: 59));
      expect(backend.asked, (2, 1));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (3, 2));
      expect(backend.reports.last['id'], stuck);
      usage.dispose();
    });
  });

  test('a flush with nothing waiting asks nothing once settings are known', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      usage.dispose();
    });
  });

  test('CHOICE_CHANGED reads the settings right after the batch', () {
    fakeAsync((async) {
      final backend = _Backend(async)
        ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'});
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1);
      async.elapse(_batchDelay);
      expect(backend.asked, (3, 1));
      expect(backend.readAt.last, _batchDelay);
      expect(usage.sharing, isTrue);
      // The refused counters are gone; the next count goes in the next batch.
      _repeat(usage, 1);
      async.elapse(_batchDelay);
      expect(backend.asked, (4, 2));
      expect(backend.totals(), {_repeated: 1});
      usage.dispose();
    });
  });

  test(
    'a failed settings read after CHOICE_CHANGED retries with the backoff',
    () {
      fakeAsync((async) {
        final answer = Completer<void>();
        final backend = _Backend(async)
          ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'})
          ..gate = answer.future;
        final usage = _signIn(async, backend);
        async.flushMicrotasks();
        _repeat(usage, 1);
        async.elapse(_batchDelay);
        expect(backend.asked, (2, 1));
        // The read after the refusal fails.
        backend
          ..settingsFail = true
          ..gate = null;
        answer.complete();
        async.flushMicrotasks();
        expect(backend.asked, (3, 1));
        async.elapse(const Duration(minutes: 1));
        expect(backend.asked, (4, 1));
        backend.settingsFail = false;
        async.elapse(const Duration(minutes: 2));
        expect(backend.asked, (5, 1));
        expect(usage.sharing, isTrue);
        async.elapse(const Duration(hours: 3));
        expect(backend.asked, (5, 1));
        usage.dispose();
      });
    },
  );

  test('a failed settings read of the account before does not count against the new one', () {
    fakeAsync((async) {
      final hold = Completer<void>();
      final before = _Backend(async)
        ..settingsFail = true
        ..readGate = hold.future;
      final usage = _signIn(async, before);
      async.flushMicrotasks();
      expect(before.settings, 1);
      final after = _Backend(async)..settingsFail = true;
      usage.account('other', choice: after.read, send: after.send);
      // The read before fails after the sign-in.
      hold.complete();
      async.flushMicrotasks();
      expect(after.settings, 1);
      // The new account's first failure: its retries come at 1, then 2 minutes.
      async.elapse(const Duration(minutes: 3));
      expect(after.readAt, [
        Duration.zero,
        const Duration(minutes: 1),
        const Duration(minutes: 3),
      ]);
      usage.dispose();
    });
  });

  test('an account change while a batch is open: its late answers are dropped, and the new sign-in reads after it', () {
    fakeAsync((async) {
      final hold = Completer<void>();
      final before = _Backend(async)..gate = hold.future;
      final usage = _signIn(async, before);
      async.flushMicrotasks();
      _repeat(usage, 1);
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(before.asked, (2, 1));
      final after = _Backend(async);
      usage.account('other', choice: after.read, send: after.send);
      async.flushMicrotasks();
      expect(after.asked, (0, 0), reason: 'the batch before is still open');
      hold.complete();
      async.flushMicrotasks();
      expect(after.asked, (1, 0));
      expect(usage.sharing, isTrue);
      async.elapse(const Duration(hours: 3));
      expect(after.asked, (1, 0));
      expect(before.asked, (2, 1));
      usage.dispose();
    });
  });

  test('in a pocket no batch runs; back, it goes at the time it was due', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1); // due at 15:00
      async.elapse(const Duration(minutes: 5));
      usage.pause();
      async.elapse(const Duration(minutes: 1));
      _distinct(usage, 33);
      async.flushMicrotasks();
      expect(backend.asked, (1, 0), reason: 'no early batch in a pocket');
      async.elapse(const Duration(minutes: 119));
      expect(backend.asked, (1, 0));
      usage.resume();
      async.flushMicrotasks();
      // 34 counters: 32 and 2.
      expect(backend.asked, (2, 2));
      usage.dispose();
    });
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1); // due at 15:00
      async.elapse(const Duration(minutes: 5));
      usage.pause();
      async.elapse(const Duration(minutes: 5));
      usage.resume();
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      async.elapse(const Duration(minutes: 4, seconds: 59));
      expect(backend.asked, (1, 0));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (2, 1));
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (2, 1));
      usage.dispose();
    });
  });

  test('back before the batch is due, a counter that passed 500 in the pocket goes at once', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1); // due at 15:00
      async.elapse(const Duration(minutes: 5));
      usage.pause();
      _repeat(usage, 600);
      async.elapse(const Duration(minutes: 1));
      expect(backend.asked, (1, 0), reason: 'no early batch in a pocket');
      usage.resume();
      async.flushMicrotasks();
      expect(backend.asked, (2, 1));
      expect(backend.totals(), {_repeated: 601});
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (2, 1));
      usage.dispose();
    });
  });

  test('back before the batch is due, more than a report\'s 32 counters from the pocket go at once', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1); // due at 15:00
      async.elapse(const Duration(minutes: 5));
      usage.pause();
      final names = _distinct(usage, 33);
      async.elapse(const Duration(minutes: 1));
      expect(backend.asked, (1, 0), reason: 'no early batch in a pocket');
      usage.resume();
      async.flushMicrotasks();
      // 34 counters: 32 and 2.
      expect(backend.asked, (2, 2));
      expect(backend.totals(), {
        _repeated: 1,
        for (final name in names) name: 1,
      });
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (2, 2));
      usage.dispose();
    });
  });

  test('an explicit flush still runs in a pocket', () {
    fakeAsync((async) {
      final backend = _Backend(async);
      final usage = _signIn(async, backend);
      async.flushMicrotasks();
      _repeat(usage, 1);
      usage.pause();
      unawaited(usage.sendBeforeBackground());
      async.flushMicrotasks();
      expect(backend.asked, (2, 1));
      expect(backend.totals(), {_repeated: 1});
      usage.dispose();
    });
  });
}
