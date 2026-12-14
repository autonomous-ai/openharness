import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/measurement/product_measurement.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/usage/usage_controller.dart';

import 'viewer_app_fixture.dart';

/// What a signed-in phone in front of someone asks in an hour on its own (#5312, the numbers).
///
/// The real app model with two connected machines, product usage on and a fake clock, counted per
/// kind of request: each machine's `agents_list`, `usage_read` and silence-watch probes
/// (`terminal_capabilities`), the desk read, and the product-usage settings reads and reports.
/// The Usage page is open all hour. `m` pushes over the relay every 90 s; `n` is quiet. Each hour
/// prints its counts, one JSON line per kind. As #5298's
/// `desktop/test/background_requests_hour_test.dart` does for the Desktop.
void main() {
  /// Noon UTC, so no time zone moves a report's day.
  final epoch = DateTime.utc(2026, 12, 14, 12);

  /// Every kind the hour counts, in the order it prints them.
  const kinds = [
    'agents_list m',
    'agents_list n',
    'usage_read m',
    'usage_read n',
    'probe m',
    'probe n',
    '/api/desk',
    'product settings',
    'product report',
  ];

  /// Each kind's count so far.
  Map<String, int> count(ViewerRig rig) {
    int asked(String machineId, String type) =>
        rig.conn(machineId).asked.where((asked) => asked == type).length;
    return {
      for (final machineId in ['m', 'n']) ...{
        'agents_list $machineId': asked(machineId, 'agents_list'),
        'usage_read $machineId': asked(machineId, 'usage_read'),
        'probe $machineId': asked(machineId, 'terminal_capabilities'),
      },
      '/api/desk': rig.api.deskReads,
      'product settings': rig.api.usageChoiceAsks
          .where((ask) => ask == null)
          .length,
      'product report': rig.api.usageReports.length,
    };
  }

  /// One simulated hour of a signed-in phone in front of someone, both machines connected,
  /// counted from 16 minutes after the sign-in: past the sign-in's settings read and the batch
  /// the connects' own counts start. [counting]: a screen opens every minute of it.
  Map<String, int> hour(String name, {bool counting = false}) {
    late Map<String, int> counted;
    fakeAsync((async) {
      DateTime now() => async.getClock(epoch).now();
      final rig = viewerApp(
        productMeasurement: ProductMeasurement(
          surface: 'phone',
          automatic: true,
          now: now,
          sendSetup: (_) async => {'accepted': true},
        ),
      );
      rig.app
        ..syncClock = now
        ..sendMeasurementBeforeBackground = true
        ..deafMachineListInterval = const Duration(days: 1)
        ..asleepMachineListInterval = const Duration(days: 1)
        ..asleepMachinesListInterval = const Duration(days: 1)
        ..noMachineListInterval = const Duration(days: 1);
      rig.api.onMachines = () async => [remoteMachine('m'), remoteMachine('n')];
      rig.api.deskTabs = const [DeskTab(id: 't1', name: 'Desktop', panes: [])];
      for (final machineId in ['m', 'n']) {
        final answers = rig.conn(machineId).answers;
        answers['agents_list'] = (_) => {
          'agents': [agentJson('a-$machineId')],
        };
        answers['terminal_capabilities'] = (_) => capabilities();
        answers['usage_read'] = (_) => {
          'providers': [
            {
              'provider': 'claude',
              'outcome': 'answered',
              'httpStatus': 200,
              'body': {
                'seven_day': {'utilization': 40, 'resets_at': null},
              },
            },
          ],
        };
      }
      unawaited(rig.app.bootstrap());
      async.flushMicrotasks();
      expect(rig.app.productMeasurement.sharing, isTrue);
      for (final machineId in ['m', 'n']) {
        rig.app.connectionStatusForTest(machineId, ConnectionStatus.connected);
      }
      async.flushMicrotasks();
      // `m` pushes from the connect on: no look of the hour leans on another answer to hear it.
      final pushes = Timer.periodic(
        const Duration(seconds: 90),
        (_) => rig.conn('m').heardOverRelay = now(),
      );
      async.elapse(const Duration(minutes: 16));
      final before = count(rig);

      // The Usage page, as it builds its controller, open from the hour's start.
      final usage = UsageController(
        readMachine: rig.app.readMachineUsage,
        machineIds: () => rig.app.usageMachineIds,
        now: now,
      );
      rig.app.onTurnEnded = usage.turnEnded;
      unawaited(usage.refresh());
      final screens = counting
          ? Timer.periodic(
              const Duration(minutes: 1),
              (_) => rig.app.productMeasurement.screenOpened(
                PhoneScreen.find,
                ScreenOpening.swipe,
              ),
            )
          : null;
      async.elapse(const Duration(hours: 1));
      async.flushMicrotasks();
      final after = count(rig);
      // The page's reads landed: the hour asked machines that answer.
      expect(usage.accounts, isNotEmpty);
      counted = {for (final kind in kinds) kind: after[kind]! - before[kind]!};

      pushes.cancel();
      screens?.cancel();
      usage.dispose();
      rig.app.dispose();
      async.flushMicrotasks();
    });
    for (final kind in kinds) {
      // ignore: avoid_print
      print(jsonEncode({'hour': name, 'kind': kind, 'count': counted[kind]}));
    }
    return counted;
  }

  test('an idle hour asks each thing on its safety net alone', () {
    final counts = hour('idle');
    for (final machineId in ['m', 'n']) {
      // The agent list, every 5 minutes.
      expect(counts['agents_list $machineId'], 12);
      // The Usage page's read as it opens, and nothing on a clock.
      expect(counts['usage_read $machineId'], 1);
    }
    // A machine that pushes is heard, so never probed; a quiet one at most every 2 minutes.
    expect(counts['probe m'], 0);
    expect(counts['probe n'], inInclusiveRange(1, 30));
    // The desk's net, every 15 minutes.
    expect(counts['/api/desk'], 4);
    // Nothing counted, so no batch: no settings read, no report.
    expect(counts['product settings'], 0);
    expect(counts['product report'], 0);
  });

  test('an hour counting a screen every minute sends one batch per 15 '
      'minutes', () {
    final counts = hour('counting', counting: true);
    // Each batch goes 15 minutes after the first screen it carries, which counts a minute after
    // the batch before: three in the hour, the fourth past its end. Each reads the settings first.
    expect(counts['product settings'], 3);
    expect(counts['product report'], 3);
  });
}
