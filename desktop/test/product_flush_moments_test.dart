import 'dart:async';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/state/app_state.dart';

import 'swarm_state_test.dart' show createApp;

/// Counts the batches asked for; [gate] holds each one open until completed.
class _Flushes extends ProductMeasurement {
  _Flushes()
    : super(surface: 'desktop', automatic: false, sendSetup: (_) async => {});
  int flushes = 0;
  Completer<void>? gate;
  @override
  Future<void> flush() {
    flushes++;
    return gate?.future ?? Future<void>.value();
  }
}

void main() {
  test('hiding the window sends the waiting batch at once', () {
    final measurement = _Flushes();
    final app = createApp(productMeasurement: measurement);
    addTearDown(app.dispose);
    app.appLifecycleChanged(AppLifecycleState.inactive);
    expect(measurement.flushes, 0, reason: 'still in sight');
    app.appLifecycleChanged(AppLifecycleState.hidden);
    expect(measurement.flushes, 1);
    app.appLifecycleChanged(AppLifecycleState.resumed);
    app.appLifecycleChanged(AppLifecycleState.paused);
    expect(measurement.flushes, 2);
  });

  Future<(AppNotifier, WidgetsBindingObserver)> pumpShell(
    WidgetTester tester,
    _Flushes measurement,
  ) async {
    final app = createApp(productMeasurement: measurement)
      ..status = AppStatus.authenticated;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(authenticatedScreen: (_) => const SizedBox()),
      ),
    );
    await tester.pump();
    final observer =
        tester.state(find.byType(RootShell)) as WidgetsBindingObserver;
    return (app, observer);
  }

  Future<void> tearDownShell(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  testWidgets('quitting sends the waiting batch', (tester) async {
    final measurement = _Flushes();
    final (app, observer) = await pumpShell(tester, measurement);
    final flushesBefore = measurement.flushes;
    final result = await observer.didRequestAppExit();
    expect(measurement.flushes - flushesBefore, 1);
    expect(result, AppExitResponse.exit);
    await tearDownShell(tester, app);
  });

  testWidgets('a batch that hangs holds the quit no longer than 1 second', (
    tester,
  ) async {
    final measurement = _Flushes()..gate = Completer<void>();
    final (app, observer) = await pumpShell(tester, measurement);
    final flushesBefore = measurement.flushes;
    AppExitResponse? result;
    unawaited(observer.didRequestAppExit().then((r) => result = r));
    await tester.pump();
    expect(measurement.flushes - flushesBefore, 1);
    expect(result, isNull, reason: 'the batch is still going');
    await tester.pump(const Duration(seconds: 1));
    expect(result, AppExitResponse.exit);
    await tearDownShell(tester, app);
  });
}
