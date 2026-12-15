import 'dart:async';

import 'package:clock/clock.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/measurement/product_report_failure.dart';

/// The backend as product usage sees it through the local CLI: the settings
/// read and the report.
class _Backend {
  var settings = 0;
  final readAt = <DateTime>[];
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

  /// How long each report takes to be answered: a slow proxy.
  Duration takes = Duration.zero;

  Future<Map<String, dynamic>> read() async {
    settings++;
    readAt.add(clock.now());
    if (readGate case final gate?) await gate;
    if (settingsFail) throw StateError('offline');
    return choice;
  }

  Future<Map<String, dynamic>> send(Map<String, dynamic> report) async {
    reports.add(report);
    if (gate case final gate?) await gate;
    if (takes > Duration.zero) await Future<void>.delayed(takes);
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

/// Signed in, sharing on, the clock the fake one unless [now] is given; the
/// sign-in batch is the first settings read.
ProductMeasurement _signIn(_Backend backend, {DateTime Function()? now}) =>
    ProductMeasurement(
      surface: 'desktop',
      automatic: true,
      now: now ?? clock.now,
      random: () => 0.5,
      context: ProductUsageContext(
        release: '1.2.77',
        platform: 'macos',
        production: true,
      ),
      sendSetup: (_) async => throw StateError('No signed-out report expected'),
    )..account('scope', choice: backend.read, send: backend.send);

/// The spec's pacing: a batch 15 minutes after its first waiting counter, of
/// at most 8 reports with the server's 32 counters each.
const _batchDelay = Duration(minutes: 15);
const _maxReports = 8;
const _perReport = 32;

/// Where every test's fake clock starts: noon UTC, so no test's span (4 hours
/// 9 minutes at most) crosses midnight. collector_days is counted once per UTC day, so a
/// test that started at the real now failed near 00:00; a test that crosses
/// midnight says so with its own start.
final _start = DateTime.utc(2026, 12, 14, 12);

void _fakeAsync(void Function(FakeAsync async) body) =>
    fakeAsync(body, initialTime: _start);

/// Health measures every proxy forwards, but collector_days, which a day's
/// first count adds by itself.
final _plain = ProductHealthMeasure.values
    .where((m) => m.vocabulary == 1 && m != ProductHealthMeasure.collectorDays)
    .toList();

/// Counts once every name a proxy of any vocabulary forwards, but
/// framework_error: more than one batch's reports. Returns how many names.
int _countEveryNameButFrameworkError(ProductMeasurement usage) {
  final names = <String>{'health_desktop_collector_days'};
  for (final m in ProductHealthMeasure.values) {
    if (m == ProductHealthMeasure.frameworkError) continue;
    usage.health(m);
    names.add('health_desktop_${m.wire}');
  }
  for (final flow in ProductFlow.values) {
    for (final outcome in ProductOutcome.values) {
      usage.begin(flow)(outcome);
      names.addAll([
        for (final step in [outcome.name, 'started', 'under_1s'])
          'ui_desktop_${flow.wire}_$step',
      ]);
    }
  }
  return names.length;
}

void main() {
  test(
    'a batch goes 15 minutes after the first waiting counter, not each minute',
    () {
      _fakeAsync((async) {
        final backend = _Backend();
        final usage = _signIn(backend);
        async.flushMicrotasks();
        // The runtime sample, every minute while the window is in sight.
        usage.health(ProductHealthMeasure.rssUnder256m);
        final sample = Timer.periodic(
          const Duration(minutes: 1),
          (_) => usage.health(ProductHealthMeasure.rssUnder256m),
        );
        async.elapse(const Duration(minutes: 14, seconds: 59));
        expect(backend.asked, (1, 0));
        async.elapse(const Duration(seconds: 1));
        expect(backend.asked, (2, 1));
        async.elapse(const Duration(minutes: 15));
        expect(backend.asked, (3, 2));
        sample.cancel();
        usage.dispose();
      });
    },
  );

  test('a batch whose 15 minutes cross midnight sends one report a day', () {
    fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      // The runtime sample from 23:55, every minute.
      usage.health(ProductHealthMeasure.rssUnder256m);
      final sample = Timer.periodic(
        const Duration(minutes: 1),
        (_) => usage.health(ProductHealthMeasure.rssUnder256m),
      );
      async.elapse(const Duration(minutes: 14, seconds: 59));
      expect(backend.asked, (1, 0));
      async.elapse(const Duration(seconds: 1));
      // One batch, one report for each day, each with its collector_days.
      expect(backend.asked, (2, 2));
      expect(backend.reports.map((r) => r['day']), [
        '2026-12-13',
        '2026-12-14',
      ]);
      expect(backend.reports.map((r) => r['counters']), [
        {
          'health_desktop_collector_days': 1,
          'health_desktop_rss_under_256m': 5,
        },
        {
          'health_desktop_collector_days': 1,
          'health_desktop_rss_under_256m': 10,
        },
      ]);
      sample.cancel();
      usage.dispose();
    }, initialTime: DateTime.utc(2026, 12, 13, 23, 55));
  });

  test('one batch sends report after report until the queue is empty', () {
    fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      // 16 counters on each side of midnight: collector_days and 15 more.
      final counted = {
        for (final m in [
          ProductHealthMeasure.collectorDays,
          ..._plain.take(15),
        ])
          'health_desktop_${m.wire}': 1,
      };
      for (final m in _plain.take(15)) {
        usage.health(m);
      }
      async.elapse(const Duration(minutes: 11));
      for (final m in _plain.take(15)) {
        usage.health(m);
      }
      async.elapse(const Duration(minutes: 3, seconds: 59));
      expect(backend.asked, (1, 0));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (2, 2));
      expect(backend.reports.map((r) => r['day']), [
        '2026-12-13',
        '2026-12-14',
      ]);
      for (final report in backend.reports) {
        expect(report['counters'], counted);
      }
      usage.dispose();
    }, initialTime: DateTime.utc(2026, 12, 13, 23, 50));
  });

  test('a batch sends at most 8 reports; the rest goes in the next batch', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend)..proxyVocabulary = 1 << 20;
      async.flushMicrotasks();
      final counted = <String, int>{};
      void add(String name, [int times = 1]) =>
          counted[name] = (counted[name] ?? 0) + times;
      for (final m in ProductHealthMeasure.values) {
        usage.health(m);
        add('health_desktop_${m.wire}');
      }
      add('health_desktop_collector_days'); // the day's first count
      for (final flow in ProductFlow.values) {
        for (final outcome in ProductOutcome.values) {
          usage.begin(flow)(outcome);
          add('ui_desktop_${flow.wire}_${outcome.name}');
        }
        add('ui_desktop_${flow.wire}_started', ProductOutcome.values.length);
        add('ui_desktop_${flow.wire}_under_1s', ProductOutcome.values.length);
      }
      add('health_desktop_funnel_sign_in_seen'); // sign_in's first begin
      expect(counted.length, greaterThan(_maxReports * _perReport));
      async.flushMicrotasks();
      expect(backend.asked, (2, _maxReports));
      async.elapse(_batchDelay);
      expect(backend.settings, 3);
      expect(backend.totals(), counted);
      usage.dispose();
    });
  });

  test('more than 32 waiting counters, or one counter at 500, sends the batch at once', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      // collector_days and 31 more: one full report, still no batch.
      for (final m in _plain.take(31)) {
        usage.health(m);
      }
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      usage.health(_plain[31]);
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));

      // The next early batch, a minute later.
      async.elapse(ProductMeasurement.earlyBatchSpacing);
      for (var i = 0; i < 499; i++) {
        usage.health(ProductHealthMeasure.rssUnder256m);
      }
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));
      usage.health(ProductHealthMeasure.rssUnder256m);
      async.flushMicrotasks();
      expect(backend.asked, (3, 3));
      expect(backend.reports.last['counters'], {
        'health_desktop_rss_under_256m': 500,
      });
      usage.dispose();
    });
  });

  test('a counter that passes 500 while a full batch is out goes a minute after it began, not at 15 minutes', () {
    _fakeAsync((async) {
      final answer = Completer<void>();
      final backend = _Backend()..gate = answer.future;
      final usage = _signIn(backend)..proxyVocabulary = 1 << 20;
      async.flushMicrotasks();
      expect(
        _countEveryNameButFrameworkError(usage),
        greaterThan(_maxReports * _perReport),
      );
      async.flushMicrotasks();
      // The early batch's first report is out, and held.
      expect(backend.asked, (2, 1));
      for (var i = 0; i < 600; i++) {
        usage.health(ProductHealthMeasure.frameworkError);
      }
      backend.gate = null;
      answer.complete();
      async.flushMicrotasks();
      expect(backend.asked, (2, _maxReports));
      expect(
        backend.totals(),
        isNot(contains('health_desktop_framework_error')),
      );
      async.elapse(ProductMeasurement.earlyBatchSpacing);
      expect(backend.settings, 3);
      expect(backend.totals()['health_desktop_framework_error'], 600);
      usage.dispose();
    });
  });

  test('a counter at 500 waiting for the minute still goes at its end after a batch that left it', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend)..proxyVocabulary = 1 << 20;
      async.flushMicrotasks();
      // An early batch at 0:00.
      for (var i = 0; i < 500; i++) {
        usage.health(ProductHealthMeasure.rssUnder256m);
      }
      async.flushMicrotasks();
      expect(backend.asked, (2, 1));
      // At 0:10, more names than a batch carries, then a counter at 500:
      // both wait for the minute's end.
      async.elapse(const Duration(seconds: 10));
      expect(
        _countEveryNameButFrameworkError(usage),
        greaterThan(_maxReports * _perReport),
      );
      for (var i = 0; i < 500; i++) {
        usage.health(ProductHealthMeasure.frameworkError);
      }
      async.flushMicrotasks();
      expect(backend.asked, (2, 1));
      // At 0:20 the window hides: its batch sends 8 reports, not the counter.
      async.elapse(const Duration(seconds: 10));
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(backend.asked, (3, 1 + _maxReports));
      expect(
        backend.totals(),
        isNot(contains('health_desktop_framework_error')),
      );
      async.elapse(const Duration(seconds: 39));
      expect(backend.settings, 3);
      async.elapse(const Duration(seconds: 1));
      expect(backend.settings, 4);
      expect(backend.totals()['health_desktop_framework_error'], 500);
      usage.dispose();
    });
  });

  test(
    'a storm under 1,000 a minute reaches no cap, even through a slow proxy',
    () {
      _fakeAsync((async) {
        // Each report is answered 45 seconds after it is sent.
        final backend = _Backend()..takes = const Duration(seconds: 45);
        final usage = _signIn(backend);
        async.flushMicrotasks();
        // 900 framework errors a minute.
        var counted = 0;
        final storm = Timer.periodic(const Duration(seconds: 1), (_) {
          for (var i = 0; i < 15; i++) {
            usage.health(ProductHealthMeasure.frameworkError);
            counted++;
          }
        });
        async.elapse(const Duration(minutes: 30));
        storm.cancel();
        async.elapse(const Duration(hours: 1));
        final totals = backend.totals();
        expect(totals, isNot(contains('health_desktop_queue_capped')));
        expect(totals['health_desktop_framework_error'], counted);
        usage.dispose();
      });
    },
  );

  test('an error storm starts at most one early batch a minute', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      // A framework error every frame: 500 counts every 8 seconds.
      final storm = Timer.periodic(const Duration(seconds: 8), (_) {
        for (var i = 0; i < 500; i++) {
          usage.health(ProductHealthMeasure.frameworkError);
        }
      });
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
      final counted = backend.totals()['health_desktop_framework_error']!;
      expect(counted, greaterThan(500 * 10));
      usage.dispose();
    });
  });

  test('a held channel starts no early batch; a counter past 500 goes when the hold ends', () {
    _fakeAsync((async) {
      // A busy answer (429) that asks for 10 minutes.
      final backend = _Backend()
        ..answers.add(
          const ProductReportFailure(
            ProductHealthMeasure.reportFailureRateLimited,
            backOff: true,
            retryAfter: Duration(minutes: 10),
          ),
        );
      final usage = _signIn(backend);
      async.flushMicrotasks();
      usage.health(ProductHealthMeasure.rssUnder256m);
      async.elapse(_batchDelay);
      expect(backend.asked, (2, 1));
      final refused = backend.reports.single['id'];
      // Held until 25:00: 40 more counters and one counted 600 times.
      async.elapse(const Duration(minutes: 1));
      for (final m
          in _plain
              .where(
                (m) => !const [
                  ProductHealthMeasure.rssUnder256m,
                  ProductHealthMeasure.reportFailed,
                  ProductHealthMeasure.reportFailureRateLimited,
                ].contains(m),
              )
              .take(40)) {
        usage.health(m);
      }
      for (var i = 0; i < 600; i++) {
        usage.health(ProductHealthMeasure.rssUnder256m);
      }
      async.elapse(const Duration(minutes: 8, seconds: 59));
      expect(backend.asked, (2, 1));
      // The next batch, as the hold ends: one settings read.
      async.elapse(const Duration(seconds: 1));
      expect(backend.settings, 3);
      expect(backend.reports[1]['id'], refused);
      expect(backend.totals()['health_desktop_rss_under_256m'], 601);
      async.elapse(const Duration(hours: 3));
      expect(backend.settings, 3);
      usage.dispose();
    });
  });

  test('a hold longer than the batch delay holds the batch until it ends', () {
    _fakeAsync((async) {
      // A busy answer (429) that asks for 30 minutes.
      final backend = _Backend()
        ..answers.add(
          const ProductReportFailure(
            ProductHealthMeasure.reportFailureRateLimited,
            backOff: true,
            retryAfter: Duration(minutes: 30),
          ),
        );
      final usage = _signIn(backend);
      async.flushMicrotasks();
      usage.health(ProductHealthMeasure.rssUnder256m);
      async.elapse(_batchDelay);
      expect(backend.asked, (2, 1));
      final refused = backend.reports.single['id'];
      // Held until 45:00: no batch reads settings to send nothing.
      async.elapse(const Duration(minutes: 29, seconds: 59));
      expect(backend.asked, (2, 1));
      async.elapse(const Duration(seconds: 1));
      expect(backend.settings, 3);
      expect(backend.reports[1]['id'], refused);
      usage.dispose();
    });
  });

  test('a report stuck on a failure starts no early batch for new names', () {
    _fakeAsync((async) {
      // Offline: a failure that asks for no wait keeps the report.
      final backend = _Backend()
        ..answers.addAll(List.filled(10, StateError('offline')));
      final usage = _signIn(backend);
      async.flushMicrotasks();
      usage.health(ProductHealthMeasure.rssUnder256m);
      async.elapse(_batchDelay);
      expect(backend.asked, (2, 1));
      final stuck = backend.reports.single['id'];
      // 40 new names, past a full report.
      for (final m
          in _plain
              .where(
                (m) => !const [
                  ProductHealthMeasure.rssUnder256m,
                  ProductHealthMeasure.reportFailed,
                  ProductHealthMeasure.reportFailureOther,
                ].contains(m),
              )
              .take(40)) {
        usage.health(m);
      }
      async.elapse(const Duration(minutes: 14, seconds: 59));
      expect(backend.asked, (2, 1));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (3, 2));
      expect(backend.reports.last['id'], stuck);
      usage.dispose();
    });
  });

  test('counters the proxy cannot carry yet start no early batch', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      expect(usage.proxyVocabulary, 1);
      // 30 ready with collector_days, and 10 newer than the proxy.
      for (final m in _plain.take(29)) {
        usage.health(m);
      }
      for (final m in HachiMeasure.values) {
        usage.hachiCounted(m);
      }
      usage.layoutChosen(LayoutChoice.list);
      async.elapse(const Duration(minutes: 14, seconds: 59));
      expect(backend.asked, (1, 0));
      async.elapse(const Duration(seconds: 1));
      expect(backend.asked, (2, 1));
      expect(backend.reports.single['counters'], hasLength(30));
      // Only names no report can carry wait now: no batch goes for them.
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (2, 1));
      usage.dispose();
    });
  });

  test('settings that fail to load hold the batch, and retry at 1, 2, 5, then 15 minutes', () {
    _fakeAsync((async) {
      final start = clock.now();
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      backend.settingsFail = true;
      async.elapse(const Duration(seconds: 30));
      usage.health(ProductHealthMeasure.rssUnder256m);
      async.elapse(const Duration(minutes: 60));
      Duration at(int minutes) => Duration(minutes: minutes, seconds: 30);
      expect(backend.readAt.skip(1).map((t) => t.difference(start)), [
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
      expect(backend.readAt.last.difference(start), at(68));
      expect(backend.reports, hasLength(1));
      expect(backend.totals()['health_desktop_rss_under_256m'], 1);
      async.elapse(const Duration(hours: 3));
      expect(backend.asked, (8, 1));
      usage.dispose();
    });
  });

  test('a flush with nothing waiting asks nothing once settings are known', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      usage.dispose();
    });
  });

  test('an observation still open at 15 minutes counts unknown, as before', () {
    _fakeAsync((async) {
      final backend = _Backend();
      final usage = _signIn(backend);
      async.flushMicrotasks();
      final finish = usage.begin(ProductFlow.remoteConnect);
      // A batch at 1:00 (the window hid) sends its start, so no batch is due
      // at 15:00 to end it.
      async.elapse(const Duration(minutes: 1));
      unawaited(usage.flush());
      async.elapse(const Duration(minutes: 19));
      finish(ProductOutcome.ok);
      async.elapse(const Duration(hours: 1));
      final totals = backend.totals();
      expect(totals['ui_desktop_remote_connect_started'], 1);
      expect(totals['ui_desktop_remote_connect_unknown'], 1);
      expect(totals, isNot(contains('ui_desktop_remote_connect_ok')));
      usage.dispose();
    });
  });

  test('a count made by the expiry pass of a starting batch joins it', () {
    _fakeAsync((async) {
      var ahead = Duration.zero;
      final backend = _Backend();
      final usage = _signIn(backend, now: () => clock.now().add(ahead));
      async.flushMicrotasks();
      // 31 waiting with the open observation's start and collector_days.
      usage.begin(ProductFlow.remoteConnect);
      for (final m in _plain.take(29)) {
        usage.health(m);
      }
      async.flushMicrotasks();
      expect(backend.asked, (1, 0));
      // The observation is due before its own timer fires: the batch's expiry
      // pass ends it, and its two counts make a full report.
      ahead = const Duration(minutes: 16);
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(backend.asked, (2, 2));
      expect(backend.totals()['ui_desktop_remote_connect_unknown'], 1);
      usage.dispose();
    });
  });

  test('with nothing waiting, nothing reads settings on a clock', () {
    for (final enabled in [true, false]) {
      _fakeAsync((async) {
        final backend = _Backend()
          ..choice = {'enabled': enabled, 'revision': 0};
        final usage = _signIn(backend);
        async.flushMicrotasks();
        // With sharing off, the runtime sample counts nothing.
        final sample = Timer.periodic(const Duration(minutes: 1), (_) {
          if (!enabled) usage.health(ProductHealthMeasure.rssUnder256m);
        });
        async.elapse(const Duration(hours: 3));
        expect(backend.asked, (1, 0), reason: 'enabled: $enabled');
        sample.cancel();
        usage.dispose();
      });
    }
  });

  test(
    'unknown settings retry with backoff until one answers, then nothing',
    () {
      _fakeAsync((async) {
        final backend = _Backend()..settingsFail = true;
        final usage = _signIn(backend);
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
      // Known once: a later read that fails with nothing waiting arms nothing.
      _fakeAsync((async) {
        // The choice changed elsewhere: the queue is dropped, and the read
        // right after answers with no usable choice, so the settings stay
        // unknown.
        final answer = Completer<void>();
        final backend = _Backend()
          ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'})
          ..gate = answer.future;
        final usage = _signIn(backend);
        async.flushMicrotasks();
        usage.health(ProductHealthMeasure.rssUnder256m);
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
    },
  );

  test(
    'after CHOICE_CHANGED the settings are read at once, and counting goes on',
    () {
      _fakeAsync((async) {
        final backend = _Backend()
          ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'});
        final usage = _signIn(backend);
        async.flushMicrotasks();
        usage.health(ProductHealthMeasure.rssUnder256m);
        async.elapse(_batchDelay);
        expect(backend.asked, (3, 1));
        expect(usage.sharing, isTrue);
        // A window never hidden: the next count goes in the next batch.
        usage.health(ProductHealthMeasure.rssUnder256m);
        async.elapse(_batchDelay);
        expect(backend.asked, (4, 2));
        expect(backend.totals()['health_desktop_rss_under_256m'], 1);
        usage.dispose();
      });
    },
  );

  test(
    'a failed settings read after CHOICE_CHANGED retries with the backoff',
    () {
      _fakeAsync((async) {
        final answer = Completer<void>();
        final backend = _Backend()
          ..answers.add({'accepted': false, 'reason': 'CHOICE_CHANGED'})
          ..gate = answer.future;
        final usage = _signIn(backend);
        async.flushMicrotasks();
        usage.health(ProductHealthMeasure.rssUnder256m);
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
    _fakeAsync((async) {
      final start = clock.now();
      final hold = Completer<void>();
      final before = _Backend()
        ..settingsFail = true
        ..readGate = hold.future;
      final usage = _signIn(before);
      async.flushMicrotasks();
      expect(before.settings, 1);
      final after = _Backend()..settingsFail = true;
      usage.account('other', choice: after.read, send: after.send);
      // The read before fails after the sign-in.
      hold.complete();
      async.flushMicrotasks();
      expect(after.settings, 1);
      // The new account's first failure: its retries come at 1, then 2
      // minutes.
      async.elapse(const Duration(minutes: 3));
      expect(after.readAt.map((t) => t.difference(start)), [
        Duration.zero,
        const Duration(minutes: 1),
        const Duration(minutes: 3),
      ]);
      usage.dispose();
    });
  });

  test('a sign-in while a batch of the account before is open reads the new settings at once', () {
    _fakeAsync((async) {
      final hold = Completer<void>();
      final before = _Backend()..gate = hold.future;
      final usage = _signIn(before);
      async.flushMicrotasks();
      usage.health(ProductHealthMeasure.rssUnder256m);
      unawaited(usage.flush());
      async.flushMicrotasks();
      expect(before.asked, (2, 1));
      final after = _Backend();
      usage.account('other', choice: after.read, send: after.send);
      async.flushMicrotasks();
      hold.complete();
      async.flushMicrotasks();
      expect(after.asked, (1, 0));
      async.elapse(const Duration(hours: 3));
      expect(after.asked, (1, 0));
      usage.dispose();
    });
  });
}
