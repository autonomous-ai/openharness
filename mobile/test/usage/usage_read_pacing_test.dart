import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/usage/usage_accounts.dart';
import 'package:harness_mobile/usage/usage_controller.dart';
import 'package:harness_mobile/usage/usage_window.dart';

/// When the Usage page asks a machine what its accounts spent (`usage_read`): when it opens, and
/// after that machine's turn ends while it is open, at most once a minute each, with one trailing
/// read for the triggers inside the minute. No clock of its own (#5312).
void main() {
  final epoch = DateTime.utc(2026, 12, 14, 12);

  /// The Usage page's controller over [machines], on the fake clock.
  UsageController page(FakeAsync async, _Machines machines) => UsageController(
    readMachine: machines.read,
    machineIds: () => machines.listed,
    now: () => async.getClock(epoch).now(),
  );

  test('opening reads each listed machine once, and nothing after', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);

      unawaited(usage.refresh());
      async.flushMicrotasks();
      expect(machines.reads, {'m1': 1, 'm2': 1});

      async.elapse(const Duration(hours: 3));
      expect(machines.reads, {'m1': 1, 'm2': 1});
      usage.dispose();
    });
  });

  test('a turn_ended reads that machine and no other', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(minutes: 2));

      usage.turnEnded('m1');
      async.flushMicrotasks();

      expect(machines.reads, {'m1': 2, 'm2': 1});
      usage.dispose();
    });
  });

  test('triggers inside the minute make one trailing read at its end', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());

      for (final gap in const [10, 10, 30]) {
        async.elapse(Duration(seconds: gap));
        usage.turnEnded('m1');
      }
      async.flushMicrotasks();
      expect(machines.reads['m1'], 1, reason: '0:50: inside the minute');

      async.elapse(const Duration(seconds: 10));
      expect(machines.reads['m1'], 2, reason: '1:00: the one trailing read');

      async.elapse(const Duration(minutes: 10));
      expect(machines.reads['m1'], 2);
      usage.dispose();
    });
  });

  test('a busy hour reads a machine at most 60 times', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.flushMicrotasks();
      final opened = machines.reads['m1']!;

      for (var i = 0; i < 360; i++) {
        async.elapse(const Duration(seconds: 10));
        usage.turnEnded('m1');
      }
      async.flushMicrotasks();

      expect(machines.reads['m1']! - opened, inInclusiveRange(59, 60));
      usage.dispose();
    });
  });

  test('a clock set back an hour holds no read past the minute', () {
    fakeAsync((async) {
      final machines = _Machines();
      var back = Duration.zero;
      final usage = UsageController(
        readMachine: machines.read,
        machineIds: () => machines.listed,
        now: () => async.getClock(epoch).now().subtract(back),
      );
      unawaited(usage.refresh());
      async.elapse(const Duration(seconds: 10));
      usage.turnEnded('m1');

      back = const Duration(hours: 1);
      async.elapse(const Duration(seconds: 50));
      expect(machines.reads['m1'], 2, reason: 'the trailing read, at 1:00');

      // Paced by the minute from there, not by the hour the clock lost.
      async.elapse(const Duration(seconds: 10));
      usage.turnEnded('m1');
      async.elapse(const Duration(minutes: 1));
      expect(machines.reads['m1'], 3);
      usage.dispose();
    });
  });

  test('a machine not listed is not read', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());

      usage.turnEnded('m3');
      async.flushMicrotasks();
      expect(machines.reads['m3'], isNull);

      // m1 goes while its trailing read waits: at the minute's end there is nobody to ask.
      async.elapse(const Duration(seconds: 10));
      usage.turnEnded('m1');
      machines.listed.remove('m1');
      async.elapse(const Duration(minutes: 2));
      expect(machines.reads['m1'], 1);
      usage.dispose();
    });
  });

  test('a machine that leaves the list takes its figures with it, and a read '
      'on its way lands nowhere', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(minutes: 2));
      // m2 goes silent: its figure is carried, and stale.
      machines.answers['m2'] = () => null;
      usage.turnEnded('m2');
      // m1's read is on its way when it goes.
      final out = Completer<MachineUsage?>();
      machines.answers['m1'] = () => out.future;
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(usage.stale, isTrue);

      machines.listed.clear();
      unawaited(usage.refresh());
      async.flushMicrotasks();
      expect(usage.machines, isEmpty);
      expect(usage.stale, isFalse);

      out.complete(_figure('m1', used: 70));
      async.flushMicrotasks();
      expect(usage.machines, isEmpty);
      usage.dispose();
    });
  });

  test('a failed read keeps the last figure and says it is stale; an answer '
      'clears it', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.flushMicrotasks();
      expect(used(usage, 'm1'), 40);
      expect(usage.stale, isFalse);

      // No answer at all (a timeout, an old CLI): the figure stays, older than it looks.
      machines.answers['m1'] = () => null;
      async.elapse(const Duration(minutes: 1));
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(used(usage, 'm1'), 40);
      expect(usage.stale, isTrue);

      // A read that threw is the same silence.
      machines.answers['m1'] = () => throw StateError('relay down');
      async.elapse(const Duration(minutes: 1));
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(used(usage, 'm1'), 40);
      expect(usage.stale, isTrue);

      // Claude answered 429 there: that provider's last figure is carried.
      machines.answers['m1'] = () => _figure('m1', status: UsageStatus.failed);
      async.elapse(const Duration(minutes: 1));
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(used(usage, 'm1'), 40);
      expect(usage.stale, isTrue);

      machines.answers['m1'] = () => _figure('m1', used: 55);
      async.elapse(const Duration(minutes: 1));
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(used(usage, 'm1'), 55);
      expect(usage.stale, isFalse);

      // Signed out there is news, not a silence: the figure goes.
      machines.answers['m1'] = () =>
          _figure('m1', status: UsageStatus.signedOut);
      async.elapse(const Duration(minutes: 1));
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(used(usage, 'm1'), isNull);
      expect(usage.stale, isFalse);
      usage.dispose();
    });
  });

  test("one machine's answer leaves the other's figures as they were", () {
    fakeAsync((async) {
      final machines = _Machines();
      machines.answers['m2'] = () => _figure('m2', used: 20);
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(minutes: 2));

      machines.answers['m1'] = () => _figure('m1', used: 70);
      usage.turnEnded('m1');
      async.flushMicrotasks();

      expect(used(usage, 'm1'), 70);
      expect(used(usage, 'm2'), 20);
      expect([for (final m in usage.machines) m.machineName], ['m1', 'm2']);
      // m2's figure is its own latest read, not one carried over.
      expect(usage.stale, isFalse);
      usage.dispose();
    });
  });

  test('in a pocket no trailing read; the return reads what is owed through '
      'the cap', () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(seconds: 10));
      usage.turnEnded('m1');
      async.elapse(const Duration(seconds: 10));

      usage.pause();
      async.elapse(const Duration(minutes: 2));
      // A turn that ends in a pocket (Android keeps the app running) reads
      // nothing and arms nothing.
      usage.turnEnded('m2');
      async.flushMicrotasks();
      expect(async.pendingTimers, isEmpty);
      async.elapse(const Duration(minutes: 3));
      expect(machines.reads, {'m1': 1, 'm2': 1});

      usage.resume();
      async.flushMicrotasks();
      expect(machines.reads, {'m1': 2, 'm2': 2});

      // A second return with no pocket before it (the app switcher) reads nothing.
      usage.resume();
      async.elapse(const Duration(minutes: 5));
      expect(machines.reads, {'m1': 2, 'm2': 2});
      usage.dispose();
    });
  });

  test('an older answer never overwrites a newer one of the same machine', () {
    fakeAsync((async) {
      final machines = _Machines();
      final older = Completer<MachineUsage?>();
      machines.answers['m1'] = () => older.future;
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(seconds: 90));

      // Past the minute, the first read is still out: no second one beside it.
      machines.answers['m1'] = () => _figure('m1', used: 70);
      usage.turnEnded('m1');
      async.flushMicrotasks();
      expect(machines.reads['m1'], 1);

      older.complete(_figure('m1', used: 10));
      async.flushMicrotasks();

      expect(machines.reads['m1'], 2, reason: 'the turn read once it landed');
      expect(used(usage, 'm1'), 70);
      async.elapse(const Duration(minutes: 5));
      expect(machines.reads['m1'], 2);
      usage.dispose();
    });
  });

  test(
    'an older read that threw after a newer one was asked changes nothing',
    () {
      fakeAsync((async) {
        final machines = _Machines();
        final older = Completer<MachineUsage?>();
        machines.answers['m1'] = () => older.future;
        final usage = page(async, machines);
        unawaited(usage.refresh());
        async.elapse(const Duration(seconds: 90));
        machines.answers['m1'] = () => _figure('m1');
        usage.turnEnded('m1');

        older.completeError(StateError('late'));
        async.flushMicrotasks();

        expect(used(usage, 'm1'), 40);
        expect(usage.stale, isFalse);
        usage.dispose();
      });
    },
  );

  test('nothing lands after dispose', () {
    fakeAsync((async) {
      final machines = _Machines();
      final out = Completer<MachineUsage?>();
      machines.answers['m2'] = () => out.future;
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(seconds: 10));
      usage.turnEnded('m1');

      usage.dispose();
      expect(async.pendingTimers, isEmpty, reason: "m1's trailing read went");
      // Notifying a disposed ChangeNotifier throws; landing quietly is the pass.
      out.complete(_figure('m2'));
      async.elapse(const Duration(minutes: 2));

      expect(machines.reads, {'m1': 1, 'm2': 1});
    });
  });

  test("a pull inside the minute ends at once, and the machine is read at the "
      "minute's end", () {
    fakeAsync((async) {
      final machines = _Machines();
      final usage = page(async, machines);
      unawaited(usage.refresh());
      async.elapse(const Duration(seconds: 30));

      var pulled = false;
      usage.refresh().then((_) => pulled = true);
      async.flushMicrotasks();
      expect(pulled, isTrue, reason: 'the spinner ends');
      expect(machines.reads, {'m1': 1, 'm2': 1});

      async.elapse(const Duration(seconds: 30));
      expect(machines.reads, {'m1': 2, 'm2': 2});
      async.elapse(const Duration(minutes: 5));
      expect(machines.reads, {'m1': 2, 'm2': 2});
      usage.dispose();
    });
  });
}

/// The weekly figure [machine] shows, or null when it shows none.
double? used(UsageController usage, String machine) => usage.machines
    .where((m) => m.machineName == machine)
    .firstOrNull
    ?.readings
    .where((r) => r.hasFigures)
    .firstOrNull
    ?.tightest
    ?.usedPercent;

/// [machine]'s answer: a Claude account of its own at [used], or a reading in [status].
MachineUsage _figure(
  String machine, {
  double used = 40,
  UsageStatus status = UsageStatus.ok,
}) => MachineUsage(
  machineName: machine,
  readings: [
    ProviderUsage(
      provider: UsageProvider.claude,
      status: status,
      account: 'account-$machine',
      windows: status == UsageStatus.ok
          ? [UsageWindow(label: kWeeklyWindowLabel, usedPercent: used)]
          : const [],
    ),
  ],
);

/// Two linked machines, `m1` and `m2`, each read counted and answered by [answers] — a Claude
/// figure of 40 unless a test says else.
class _Machines {
  final listed = ['m1', 'm2'];
  final reads = <String, int>{};
  final answers = <String, FutureOr<MachineUsage?> Function()>{};

  Future<MachineUsage?> read(String machineId) async {
    reads.update(machineId, (n) => n + 1, ifAbsent: () => 1);
    final answer = answers[machineId];
    return answer == null ? _figure(machineId) : await answer();
  }
}
