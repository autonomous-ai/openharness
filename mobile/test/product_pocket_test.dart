import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/measurement/product_measurement.dart';
import 'package:harness_mobile/state/app_state.dart';

import 'app_lifecycle_fixture.dart';
import 'viewer_app_fixture.dart';

/// Noon UTC, so no time zone moves a report's day.
final _epoch = DateTime.utc(2026, 12, 14, 12);

/// Product usage as the app takes it into a pocket and back (#5312): the batch on the way in still
/// goes, nothing of it runs there, and the return sends what came due meanwhile. Through the app's
/// own lifecycle, state by state as Flutter reports it, with the signed-in shell's handlers beside
/// it as in the app, signed in or out.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => lifecycleTo(AppLifecycleState.resumed));

  /// A phone with no machines, sending on the way out, its product usage on the fake clock; the
  /// machine-list re-reads a day off, so the only timers are product usage's. Signed out, it
  /// counts the setup, and [setupSent] answers each of those reports.
  ViewerRig rigged(
    FakeAsync async, {
    bool signedIn = true,
    Future<Map<String, dynamic>> Function(Map<String, dynamic>)? setupSent,
  }) {
    final rig = viewerApp(
      signedIn: signedIn,
      productMeasurement: ProductMeasurement(
        surface: 'phone',
        automatic: true,
        now: () => async.getClock(_epoch).now(),
        sendSetup: setupSent ?? (_) async => {'accepted': true},
      ),
    );
    rig.app
      ..sendMeasurementBeforeBackground = true
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    // Before the shell's, so the shell lets go of the app first; and as a tear-down, so a failed
    // expectation does not leave the app's lifecycle watch on the binding for the next test.
    addTearDown(rig.app.dispose);
    final shell = ShellLifecycle(rig.app);
    addTearDown(shell.dispose);
    if (!signedIn) {
      unawaited(rig.app.productMeasurement.setSignedOutSharing(true));
    }
    unawaited(rig.app.bootstrap());
    async.flushMicrotasks();
    expect(rig.app.productMeasurement.sharing, signedIn);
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

      lifecycleTo(AppLifecycleState.paused);
      async.flushMicrotasks();
      // The pocket's batch: its report fails, and waits for the next.
      expect(asked(rig), (reads + 1, reports + 1));

      async.elapse(const Duration(hours: 2));
      expect(asked(rig), (
        reads + 1,
        reports + 1,
      ), reason: 'nothing in a pocket');

      rig.api.usageReportFailure = null;
      lifecycleTo(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(asked(rig), (reads + 2, reports + 2));
      expect(
        rig.api.usageReports.last['counters'],
        containsPair('ui_phone_screen_find_swipe', 1),
      );
    });
  });

  test('a cold launch through inactive to resumed sends nothing: it is not '
      'leaving the front', () {
    fakeAsync((async) {
      // Launched: the binding has heard no lifecycle state yet.
      TestWidgetsFlutterBinding.instance.resetInternalState();
      final rig = rigged(async);
      rig.app.productMeasurement.screenOpened(
        PhoneScreen.find,
        ScreenOpening.swipe,
      );
      final (reads, reports) = asked(rig);

      lifecycleTo(AppLifecycleState.inactive);
      lifecycleTo(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(asked(rig), (reads, reports), reason: 'the launch sends nothing');
    });
  });

  test('counts made in a pocket start nothing until the return', () {
    fakeAsync((async) {
      final rig = rigged(async);
      lifecycleTo(AppLifecycleState.paused);
      async.flushMicrotasks();
      final (reads, reports) = asked(rig);

      // More than a report's 32 counters: in front of somebody, a batch at once.
      for (var i = 0; i < 33; i++) {
        rig.app.productMeasurement.mark(ProductFlow.signIn, 'm$i');
      }
      async.elapse(const Duration(hours: 1));
      expect(asked(rig), (reads, reports), reason: 'nothing in a pocket');

      // It came due in the pocket, 15 minutes after the first of them: 32 counters, then 1.
      lifecycleTo(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(asked(rig), (reads + 1, reports + 2));
    });
  });

  test(
    'the way back from a pocket sends nothing: the batch goes when it is due',
    () {
      fakeAsync((async) {
        final rig = rigged(async);
        lifecycleTo(AppLifecycleState.paused);
        async.flushMicrotasks();
        final (reads, reports) = asked(rig);
        // Counted a minute into the pocket: its batch is due at 16 minutes.
        async.elapse(const Duration(minutes: 1));
        rig.app.productMeasurement.screenOpened(
          PhoneScreen.find,
          ScreenOpening.swipe,
        );

        // Back at 5 minutes, through `hidden` and `inactive` as Flutter reports it.
        async.elapse(const Duration(minutes: 4));
        lifecycleTo(AppLifecycleState.resumed);
        async.flushMicrotasks();
        expect(asked(rig), (reads, reports), reason: 'nothing on the way back');

        async.elapse(const Duration(minutes: 10, seconds: 59));
        expect(asked(rig), (reads, reports));
        async.elapse(const Duration(seconds: 1));
        expect(asked(rig), (reads + 1, reports + 1));
      });
    },
  );

  test('signed out, the pocket sends the setup counts, and nothing of product usage runs there', () {
    fakeAsync((async) {
      final setup = <Map<String, dynamic>>[];
      Object? failure = StateError('offline');
      final rig = rigged(
        async,
        signedIn: false,
        setupSent: (report) async {
          setup.add(report);
          if (failure case final failure?) throw failure;
          return {'accepted': true};
        },
      );
      expect(rig.app.status, AppStatus.unauthenticated);
      // A setup step, counted before any account: it waits for its batch.
      rig.app.productMeasurement.begin(ProductFlow.setup)(ProductOutcome.ok);
      async.elapse(const Duration(minutes: 1));
      expect(setup, isEmpty);

      lifecycleTo(AppLifecycleState.paused);
      async.flushMicrotasks();
      expect(setup, hasLength(1), reason: 'the pocket sends it');
      expect(setup.single['counters'], containsPair('setup_phone_setup_ok', 1));

      // That send failed, and nothing tries again from the pocket.
      async.elapse(const Duration(hours: 2));
      expect(setup, hasLength(1), reason: 'no timer in a pocket');

      // Its batch came due there: the return sends it, the same report.
      failure = null;
      lifecycleTo(AppLifecycleState.resumed);
      async.flushMicrotasks();
      expect(setup, hasLength(2));
      expect(setup.last['id'], setup.first['id']);
    });
  });

  test('a sign-out in a pocket leaves product usage running after the next sign-in', () {
    fakeAsync((async) {
      final rig = rigged(async);
      lifecycleTo(AppLifecycleState.paused);
      async.flushMicrotasks();
      // The relay says the session is gone (4403) while the phone is away.
      rig.app.authFailureForTest('Your sign-in expired. Sign in again.');
      async.flushMicrotasks();
      expect(rig.app.status, AppStatus.unauthenticated);

      lifecycleTo(AppLifecycleState.resumed);
      async.flushMicrotasks();
      unawaited(rig.app.signInWithCode(email: 'pat@example.com', code: '1234'));
      async.flushMicrotasks();
      expect(rig.app.status, AppStatus.authenticated);
      expect(rig.app.productMeasurement.sharing, isTrue);
      final (reads, reports) = asked(rig);

      rig.app.productMeasurement.screenOpened(
        PhoneScreen.find,
        ScreenOpening.swipe,
      );
      async.elapse(const Duration(minutes: 15));
      expect(asked(rig), (
        reads + 1,
        reports + 1,
      ), reason: 'its batch, 15 minutes on');
    });
  });
}
