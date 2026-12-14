/// How often the models menu asks each machine's daemon for its subscription usage (#5298, row 5).
///
/// One `usage_read` names one machine and merges by machine. A machine is asked at most once a
/// minute, with one trailing read for triggers inside the minute, so a busy day's last turn is still
/// read. A late answer is asked again 2 min later, a failed one at 1, 2 and 5 min, and a 45-min
/// safety net catches usage spent outside Harness before the menu's 1-h age limit blanks a figure.
library;

import 'dart:async';

import 'package:clock/clock.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/usage/models_menu_controller.dart';
import 'package:harness/usage/remote_usage.dart';
import 'package:harness/usage/usage_accounts.dart';
import 'package:harness/usage/usage_window.dart';

Duration _m(int minutes, [int seconds = 0]) =>
    Duration(minutes: minutes, seconds: seconds);

/// A figure for [id]'s own account, read now.
ProviderUsage _figure(String id, UsageProvider provider, double used) =>
    ProviderUsage(
      provider: provider,
      status: UsageStatus.ok,
      account: '$id-${provider.name}',
      email: '$id@example.com',
      fetchedAt: clock.now(),
      windows: [UsageWindow(label: 'Session', usedPercent: used)],
    );

MachineUsageRead _answered(String id) => MachineUsageRead(
  MachineUsageOutcome.answered,
  MachineUsage(
    machineName: id,
    readings: [_figure(id, UsageProvider.claude, 20)],
  ),
);

MachineUsageRead _answeredBoth(String id) => MachineUsageRead(
  MachineUsageOutcome.answered,
  MachineUsage(
    machineName: id,
    readings: [
      _figure(id, UsageProvider.claude, 20),
      _figure(id, UsageProvider.codex, 40),
    ],
  ),
);

/// Claude answered; Codex has not yet (the daemon's `late` sentence).
MachineUsageRead _late(String id, {double claude = 20}) => MachineUsageRead(
  MachineUsageOutcome.late,
  MachineUsage(
    machineName: id,
    readings: [
      _figure(id, UsageProvider.claude, claude),
      const ProviderUsage(
        provider: UsageProvider.codex,
        status: UsageStatus.failed,
        message: 'Codex has not answered yet on this machine. Its allowance shows when it does.',
      ),
    ],
  ),
);

/// The daemon answered, but Claude's report is past its hour, reset since, or never written: the
/// daemon's `unreachable`, which reaches the menu as a failed Claude reading.
MachineUsageRead _claudeUnknown(String id) => MachineUsageRead(
  MachineUsageOutcome.answered,
  MachineUsage(
    machineName: id,
    readings: const [
      ProviderUsage(
        provider: UsageProvider.claude,
        status: UsageStatus.failed,
        message: 'Could not reach Claude',
      ),
    ],
  ),
);

MachineUsageRead _failed(String id) => const MachineUsageRead.failed();

MachineUsageRead _empty(String id) =>
    const MachineUsageRead(MachineUsageOutcome.empty);

/// The machines' daemons, as the menu's `readMachine` reaches them.
class _Daemons {
  _Daemons(this.async);

  final FakeAsync async;

  /// What `machines()` lists now.
  final listed = ['m1', 'm2'];

  /// When each machine was read, from the start of the test.
  final readAt = <String, List<Duration>>{};

  /// Per machine, the answers its next reads get, in order; the last one repeats. None scripted: a
  /// fresh Claude figure.
  final script = <String, List<MachineUsageRead Function(String id)>>{};

  /// Per machine, a read held open until the test answers it.
  final held = <String, Completer<MachineUsageRead>>{};

  int reads(String id) => readAt[id]?.length ?? 0;

  Map<String, int> get counts => {'m1': reads('m1'), 'm2': reads('m2')};

  Future<MachineUsageRead> read(String id) {
    (readAt[id] ??= []).add(async.elapsed);
    final hold = held[id];
    if (hold != null) return hold.future;
    final answers = script[id];
    final answer = answers == null || answers.isEmpty
        ? _answered
        : answers.length == 1
        ? answers.single
        : answers.removeAt(0);
    return Future.value(answer(id));
  }
}

/// [id]'s row for [engine], or null when the menu shows none.
Map<String, Object?>? _row(
  ModelsMenuController menu,
  String id, {
  String engine = 'claude',
}) {
  for (final row in menu.rows) {
    if (row['engine'] == engine && (row['machines']! as List).contains(id)) {
      return row;
    }
  }
  return null;
}

void _run(
  void Function(
    FakeAsync async,
    _Daemons daemons,
    ModelsMenuController menu,
    ValueNotifier<bool> seen,
  )
  body,
) {
  fakeAsync((async) {
    final daemons = _Daemons(async);
    final seen = ValueNotifier(true);
    final menu = ModelsMenuController(
      readMachine: daemons.read,
      machines: () => daemons.listed,
      now: clock.now,
      seen: seen,
    );
    body(async, daemons, menu, seen);
    menu.dispose();
    seen.dispose();
  }, initialTime: DateTime.utc(2026, 12, 14, 9));
}

/// Moves the fake clock to [time] from the start of the test.
void _at(FakeAsync async, Duration time) => async.elapse(time - async.elapsed);

void main() {
  test('start reads each machine once, then every 45 minutes, not every 5', () {
    expect(ModelsMenuController.safetyNet, const Duration(minutes: 45));
    expect(ModelsMenuController.maxAge, const Duration(hours: 1));
    _run((async, daemons, menu, _) {
      menu.start();
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(5));
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(44, 59));
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(45));
      expect(daemons.counts, {'m1': 2, 'm2': 2});
      _at(async, _m(90));
      expect(daemons.counts, {'m1': 3, 'm2': 3});
    });
  });

  test('a turn_ended reads that machine at once and no other', () {
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(2));
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 2, 'm2': 1});
    });
  });

  test('a machine connecting is read at once, and no other', () {
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(2));
      menu.machineConnected('m2');
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 1, 'm2': 2});
    });
  });

  test('triggers inside the minute make one trailing read at its end', () {
    expect(ModelsMenuController.machineCap, const Duration(minutes: 1));
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(2));
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      for (final at in [_m(2, 10), _m(2, 20), _m(2, 50)]) {
        _at(async, at);
        menu.turnEnded('m1');
      }
      _at(async, _m(2, 59));
      expect(daemons.reads('m1'), 2, reason: 'nothing inside the minute');
      _at(async, _m(3));
      expect(daemons.reads('m1'), 3, reason: 'one trailing read');
      _at(async, _m(10));
      expect(daemons.readAt['m1'], [Duration.zero, _m(2), _m(3)]);
    });
  });

  test("a turn read within 3 minutes of the last read, Codex's cached answer, "
      'is read again once that cache has gone', () {
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_answeredBoth];
      menu.start();
      _at(async, _m(1, 30));
      menu.turnEnded('m1');
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [_m(0), _m(1, 30), _m(3)]);
    });
  });

  test('a burst of turns ends with one settle read', () {
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_answeredBoth];
      menu.start();
      for (var at = _m(1); at < _m(5); at += const Duration(seconds: 10)) {
        _at(async, at);
        menu.turnEnded('m1');
      }
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [
        _m(0),
        _m(1),
        _m(2),
        _m(3),
        _m(4),
        _m(5),
        _m(7),
      ], reason: '3 minutes after the read before the last');
    });
  });

  test('a read that starts before a settle read is due does not cancel it', () {
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_answeredBoth];
      menu.start();
      _at(async, _m(43));
      menu.turnEnded('m1');
      // Codex's cached answer of 43:00: a settle read at 46:00.
      _at(async, _m(44));
      menu.turnEnded('m1');
      // The safety net reads at 45:00, inside that cache too.
      _at(async, _m(89, 59));
      expect(daemons.readAt['m1'], [_m(0), _m(43), _m(44), _m(45), _m(46)]);
    });
  });

  test('a Claude-only machine needs no settle read', () {
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(1, 30));
      menu.turnEnded('m1');
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [_m(0), _m(1, 30)]);
    });
  });

  test('a busy hour reads a machine at most 60 times', () {
    _run((async, daemons, menu, _) {
      menu.start();
      async.flushMicrotasks();
      final before = daemons.reads('m1');
      var lastTurn = Duration.zero;
      for (var turn = 0; turn < 360; turn++) {
        async.elapse(const Duration(seconds: 10));
        menu.turnEnded('m1');
        lastTurn = async.elapsed;
      }
      expect(daemons.reads('m1') - before, inInclusiveRange(59, 60));
      async.elapse(ModelsMenuController.machineCap);
      expect(
        daemons.readAt['m1']!.last,
        greaterThanOrEqualTo(lastTurn),
        reason: "the last turn's spend is still read",
      );
    });
  });

  test('a late answer reads that machine again 2 minutes later', () {
    expect(ModelsMenuController.lateFollowUp, const Duration(minutes: 2));
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_late, _answered];
      menu.start();
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [Duration.zero, _m(2)]);
      _at(async, _m(45));
      expect(daemons.reads('m1'), 3);
    });
  });

  test('a follow-up that is late again arms no further follow-up', () {
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_late];
      menu.start();
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [Duration.zero, _m(2)]);
      _at(async, _m(45));
      expect(daemons.reads('m1'), 3, reason: 'the safety net');
      _at(async, _m(47));
      expect(
        daemons.reads('m1'),
        4,
        reason: "the net's late answer arms its own follow-up",
      );
      _at(async, _m(89, 59));
      expect(daemons.reads('m1'), 4);
    });
  });

  test('a failed read retries at 1, 2 and 5 minutes, then waits for the safety net', () {
    expect(ModelsMenuController.failureRetries, const [
      Duration(minutes: 1),
      Duration(minutes: 2),
      Duration(minutes: 5),
    ]);
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_failed];
      menu.start();
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [Duration.zero, _m(1), _m(3), _m(8)]);
      _at(async, _m(45));
      expect(daemons.reads('m1'), 5);
    });
  });

  test('a late answer starts the failure retries over', () {
    _run((async, daemons, menu, _) {
      // A slow Codex between network failures: each failure follows a late answer.
      daemons.script['m1'] = [
        _failed,
        _late,
        _failed,
        _late,
        _failed,
        _late,
        _failed,
        _answered,
      ];
      menu.start();
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [
        _m(0),
        _m(1),
        _m(3),
        _m(4),
        _m(6),
        _m(7),
        _m(9),
        _m(10),
      ], reason: 'every failure after a late answer is retried at 1 minute');
    });
  });

  test(
    'a failed or empty read keeps the last figure until it is an hour old',
    () {
      _run((async, daemons, menu, _) {
        daemons.script['m1'] = [_answered, _failed];
        daemons.script['m2'] = [_answered, _empty];
        menu.start();
        async.flushMicrotasks();
        expect(_row(menu, 'm1')!['status'], '80% remaining');
        _at(async, _m(50));
        expect(daemons.reads('m1'), greaterThan(1));
        expect(daemons.reads('m2'), 2);
        expect(_row(menu, 'm1')!['status'], '80% remaining');
        expect(_row(menu, 'm2')!['status'], '80% remaining');
        _at(async, _m(62));
        expect(_row(menu, 'm1')!['status'], 'Usage unavailable');
        expect(_row(menu, 'm2')!['status'], 'Usage unavailable');
      });
    },
  );

  test('a late answer keeps the last figure of the provider that did not '
      'answer', () {
    _run((async, daemons, menu, _) {
      daemons.script['m1'] = [_answeredBoth, (id) => _late(id, claude: 50)];
      menu.start();
      async.flushMicrotasks();
      expect(_row(menu, 'm1')!['status'], '80% remaining');
      expect(_row(menu, 'm1', engine: 'codex')!['status'], '60% remaining');
      _at(async, _m(2));
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      expect(_row(menu, 'm1')!['status'], '50% remaining');
      expect(_row(menu, 'm1', engine: 'codex')!['status'], '60% remaining');
    });
  });

  test("the daemon's stale, reset or no-report Claude answer replaces the "
      'last figure', () {
    _run((async, daemons, menu, _) {
      // A 50-minute-old Claude report read at 09:55, stale by 10:01.
      daemons.script['m1'] = [_answered, _claudeUnknown];
      _at(async, _m(55));
      menu.start();
      async.flushMicrotasks();
      expect(_row(menu, 'm1')!['status'], '80% remaining');
      _at(async, _m(61));
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      expect(
        _row(menu, 'm1'),
        isNull,
        reason:
            'the daemon says the figure is unknown; it is not kept to 10:55',
      );
    });
  });

  test('a machine that goes loses its row and its waiting reads', () {
    _run((async, daemons, menu, _) {
      menu.start();
      async.flushMicrotasks();
      _at(async, _m(0, 10));
      menu.turnEnded('m1');
      menu.forgetMachine('m1');
      expect(_row(menu, 'm1'), isNull);
      expect(_row(menu, 'm2'), isNotNull);
      _at(async, _m(2));
      expect(daemons.reads('m1'), 1, reason: 'its trailing read went with it');

      daemons.held['m1'] = Completer();
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      menu.forgetMachine('m1');
      daemons.held.remove('m1')!.complete(_answered('m1'));
      async.flushMicrotasks();
      expect(
        _row(menu, 'm1'),
        isNull,
        reason: 'a read that lands after the machine went adds no row',
      );
    });
  });

  test('a machine that goes and comes back keeps its cap', () {
    _run((async, daemons, menu, _) {
      menu.start();
      async.flushMicrotasks();
      _at(async, _m(0, 10));
      menu.forgetMachine('m1');
      _at(async, _m(0, 20));
      menu.machineConnected('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 1, reason: 'read 20 seconds ago');
      _at(async, _m(1));
      expect(daemons.readAt['m1'], [_m(0), _m(1)]);
    });
  });

  test('a machine that comes back while its read is on its way waits for '
      'it', () {
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(2));
      daemons.held['m1'] = Completer();
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      _at(async, _m(2, 10));
      menu.forgetMachine('m1');
      _at(async, _m(3, 30));
      menu.machineConnected('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2, reason: 'its read is still on its way');
      _at(async, _m(4));
      daemons.held.remove('m1')!.complete(_answered('m1'));
      async.flushMicrotasks();
      expect(daemons.readAt['m1'], [_m(0), _m(2), _m(4)]);
      expect(_row(menu, 'm1'), isNotNull);
    });
  });

  test('a machine no longer listed is not read when its trailing read comes '
      'due', () {
    _run((async, daemons, menu, _) {
      menu.start();
      _at(async, _m(0, 10));
      menu.turnEnded('m1');
      daemons.listed.remove('m1');
      _at(async, _m(2));
      expect(daemons.reads('m1'), 1);
    });
  });

  test('sign-out clears every row and stops the safety net', () {
    _run((async, daemons, menu, _) {
      daemons.held['m1'] = Completer();
      menu.start();
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      expect(_row(menu, 'm2'), isNotNull);
      menu.reset();
      expect(menu.rows, isEmpty);
      daemons.held.remove('m1')!.complete(_answered('m1'));
      async.flushMicrotasks();
      expect(
        menu.rows,
        isEmpty,
        reason: "the signed-out account's read lands nowhere",
      );
      _at(async, const Duration(hours: 3));
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      menu.start();
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 2, 'm2': 2});
      menu.reset();
      menu.start();
      async.flushMicrotasks();
      expect(daemons.counts, {
        'm1': 3,
        'm2': 3,
      }, reason: "the next account does not wait out the last one's minute");
    });
  });

  test(
    'out of sight: triggers are owed and read once per machine on return',
    () {
      _run((async, daemons, menu, seen) {
        menu.start();
        async.flushMicrotasks();
        seen.value = false;
        menu.turnEnded('m1');
        menu.turnEnded('m1');
        menu.turnEnded('m1');
        menu.machineConnected('m2');
        _at(async, _m(46));
        expect(daemons.counts, {'m1': 1, 'm2': 1});
        seen.value = true;
        async.flushMicrotasks();
        expect(daemons.counts, {'m1': 2, 'm2': 2});
        _at(async, _m(50));
        expect(daemons.counts, {
          'm1': 2,
          'm2': 2,
        }, reason: 'one read per machine, not one per owed trigger');
      });
    },
  );

  test('a follow-up owed while out of sight comes back as a follow-up', () {
    _run((async, daemons, menu, seen) {
      daemons.script['m1'] = [_late];
      menu.start();
      _at(async, _m(1));
      seen.value = false;
      _at(async, _m(3));
      seen.value = true;
      async.flushMicrotasks();
      _at(async, _m(44, 59));
      expect(daemons.readAt['m1'], [
        _m(0),
        _m(3),
      ], reason: 'its late answer arms no further follow-up');
    });
  });

  test('a read that comes due while one is under way goes once, when it '
      'lands', () {
    _run((async, daemons, menu, _) {
      menu.start();
      async.flushMicrotasks();
      _at(async, _m(2));
      daemons.held['m1'] = Completer();
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.reads('m1'), 2);
      _at(async, _m(2, 30));
      menu.turnEnded('m1');
      _at(async, _m(3, 30));
      menu.turnEnded('m1');
      expect(
        async.pendingTimers.where((timer) => timer.duration == Duration.zero),
        isEmpty,
        reason: 'a read under way arms no timer that fires at once',
      );
      _at(async, _m(4));
      expect(daemons.reads('m1'), 2, reason: 'held past its minute');
      daemons.held.remove('m1')!.complete(_answered('m1'));
      async.flushMicrotasks();
      expect(daemons.readAt['m1'], [_m(0), _m(2), _m(4)]);
      expect(
        async.pendingTimers.where((timer) => timer.duration == Duration.zero),
        isEmpty,
      );
      _at(async, _m(4, 59));
      expect(daemons.reads('m1'), 3, reason: 'exactly one read after it');
    });
  });

  test('opening a usage view reads every machine, each through its cap', () {
    _run((async, daemons, menu, _) {
      unawaited(menu.refresh());
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(0, 30));
      unawaited(menu.refresh());
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(0, 59));
      expect(daemons.counts, {'m1': 1, 'm2': 1});
      _at(async, _m(1));
      expect(daemons.counts, {'m1': 2, 'm2': 2});
      _at(async, _m(10));
      expect(daemons.counts, {'m1': 2, 'm2': 2});
    });
  });

  test('connects and turns read nothing before start', () {
    _run((async, daemons, menu, _) {
      menu.machineConnected('m1');
      menu.turnEnded('m1');
      async.flushMicrotasks();
      expect(daemons.counts, {'m1': 0, 'm2': 0});
      _at(async, const Duration(hours: 3));
      expect(daemons.counts, {'m1': 0, 'm2': 0});
    });
  });
}
