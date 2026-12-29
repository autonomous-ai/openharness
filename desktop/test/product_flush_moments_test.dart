import 'dart:async';
import 'dart:ui' show AppExitResponse;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/state/app_state.dart';

import 'swarm_state_test.dart' show MemoryStore, createApp;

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

/// A disk that never finishes a write.
class _StuckDisk extends MemoryStore {
  @override
  Future<void> write(String key, String value) => Completer<void>().future;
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
    _Flushes measurement, {
    MemoryStore? store,
  }) async {
    final app = createApp(productMeasurement: measurement, store: store)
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

  testWidgets(
    'a batch and a layout save that hang hold the quit no longer than 1 second',
    (tester) async {
      final measurement = _Flushes()..gate = Completer<void>();
      final (app, observer) = await pumpShell(
        tester,
        measurement,
        store: _StuckDisk(),
      );
      app.renameSwarm(app.activeSwarmId, 'Plan');
      var saved = false;
      unawaited(app.flushPaneLayout().then((_) => saved = true));
      final flushesBefore = measurement.flushes;
      AppExitResponse? result;
      unawaited(observer.didRequestAppExit().then((r) => result = r));
      await tester.pump();
      expect(measurement.flushes - flushesBefore, 1);
      expect(result, isNull, reason: 'the batch is still going');
      await tester.pump(const Duration(milliseconds: 999));
      expect(result, isNull);
      await tester.pump(const Duration(milliseconds: 1));
      expect(result, AppExitResponse.exit);
      expect(saved, isFalse, reason: 'the layout save still hangs');
      await tearDownShell(tester, app);
    },
  );
}
