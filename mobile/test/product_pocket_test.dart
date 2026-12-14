import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/measurement/product_measurement.dart';

import 'viewer_app_fixture.dart';

/// Noon UTC, so no time zone moves a report's day.
final _epoch = DateTime.utc(2026, 12, 14, 12);

/// Product usage as the app takes it into a pocket and back (#5312): the batch on the way in still
/// goes, nothing of it runs there, and the return sends what came due meanwhile.
void main() {
  /// A signed-in phone with no machines, sending on the way out, its product usage on the fake
  /// clock; the machine-list re-reads a day off, so the only timers are product usage's.
  ViewerRig rigged(FakeAsync async) {
    final rig = viewerApp(
      productMeasurement: ProductMeasurement(
        surface: 'phone',
        automatic: true,
        now: () => async.getClock(_epoch).now(),
        sendSetup: (_) async => {'accepted': true},
      ),
    );
    rig.app
      ..sendMeasurementBeforeBackground = true
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.app.bootstrap();
    async.flushMicrotasks();
    expect(rig.app.productMeasurement.sharing, isTrue);
    return rig;
  }

  /// Settings reads and report attempts so far.
  (int, int) asked(ViewerRig rig) => (
    rig.api.usageChoiceAsks.where((ask) => ask == null).length,
    rig.api.usageReports.length,
  );

  test('in a pocket the batch does not run; the return sends it when it came due there', () {
    fakeAsync((async) {
      final rig = rigged(async);
      rig.app.productMeasurement.screenOpened(
        PhoneScreen.find,
        ScreenOpening.swipe,
      );
      rig.api.usageReportFailure = StateError('offline');
      async.elapse(const Duration(minutes: 5));
      final (reads, reports) = asked(rig);

      rig.app.handleAppPaused();
      async.flushMicrotasks();
      // The pocket's batch: its report fails, and waits for the next.
      expect(asked(rig), (reads + 1, reports + 1));

      async.elapse(const Duration(hours: 2));
      expect(asked(rig), (
        reads + 1,
        reports + 1,
      ), reason: 'nothing in a pocket');

      rig.api.usageReportFailure = null;
      rig.app.handleAppResumed();
      async.flushMicrotasks();
      expect(asked(rig), (reads + 2, reports + 2));
      expect(
        rig.api.usageReports.last['counters'],
        containsPair('ui_phone_screen_find_swipe', 1),
      );
      rig.app.dispose();
    });
  });

  test('counts made in a pocket start nothing until the return', () {
    fakeAsync((async) {
      final rig = rigged(async);
      rig.app.handleAppPaused();
      async.flushMicrotasks();
      final (reads, reports) = asked(rig);

      // More than a report's 32 counters: in front of somebody, a batch at once.
      for (var i = 0; i < 33; i++) {
        rig.app.productMeasurement.mark(ProductFlow.signIn, 'm$i');
      }
      async.elapse(const Duration(hours: 1));
      expect(asked(rig), (reads, reports), reason: 'nothing in a pocket');

      // It came due in the pocket, 15 minutes after the first of them: 32 counters, then 1.
      rig.app.handleAppResumed();
      async.flushMicrotasks();
      expect(asked(rig), (reads + 1, reports + 2));
      rig.app.dispose();
    });
  });
}
