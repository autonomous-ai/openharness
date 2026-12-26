import 'dart:async';
import 'dart:ui' show AppLifecycleState;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/stall_log.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/measurement/product_runtime_health.dart';

void main() {
  final messenger =
      TestWidgetsFlutterBinding.ensureInitialized().defaultBinaryMessenger;
  const channel = MethodChannel('harness/stall_log');
  const prefix = 'health_desktop_stall_';
  const watched = '${prefix}watched';
  const one = '${prefix}day_over_1s';
  const five = '${prefix}day_over_5s';
  late DateTime now;
  late AppLifecycleState lifecycle;
  late Map<String, dynamic> choice;
  late List<Map<String, dynamic>> reports;
  late ProductMeasurement usage;
  late StallWatch watch;
  late ProductRuntimeHealth runtime;
  late Future<Map<String, dynamic>> Function() readState;

  ProductRuntimeHealth createRuntime() => ProductRuntimeHealth(
    usage,
    stallWatch: watch,
    lifecycle: () => lifecycle,
    readState: () => readState(),
    writeState: (_) async {},
    readVersion: () async => '1.2.73',
  );

  void testRuntime(String name, Future<void> Function(WidgetTester) run) {
    testWidgets(name, (tester) async {
      now = DateTime.utc(2026, 10, 14, 23, 59, 59);
      lifecycle = AppLifecycleState.resumed;
      choice = {'enabled': true, 'revision': 0};
      reports = [];
      readState = () async => {};
      usage = ProductMeasurement(
        surface: 'desktop',
        automatic: false,
        context: ProductUsageContext(
          release: '1.2.73',
          platform: 'macos',
          production: true,
        ),
        now: () => now,
        sendSetup: (_) async => {'accepted': true},
      )..proxyVocabulary = 12;
      watch = StallWatch();
      runtime = createRuntime();
      messenger.setMockMethodCallHandler(channel, (_) async => null);
      try {
        await run(tester);
      } finally {
        runtime.dispose();
        usage.dispose();
        channel.setMethodCallHandler(null);
        messenger.setMockMethodCallHandler(channel, null);
      }
    });
  }

  Future<void> signIn(WidgetTester tester, [String account = 'first']) async {
    usage.account(
      account,
      choice: () async => choice,
      send: (report) async {
        reports.add(report);
        return {'accepted': true};
      },
    );
    runtime.account(account);
    await usage.flush();
    await tester.pump();
  }

  Future<void> deliver(int ms, {bool visible = true}) async {
    await messenger.handlePlatformMessage(
      channel.name,
      const StandardMethodCodec().encodeMethodCall(
        MethodCall('stall', {'ms': ms, 'place': 'dart', 'visible': visible}),
      ),
      null,
    );
  }

  Future<Map<String, int>> stalls() async {
    await usage.flush();
    final totals = <String, int>{};
    for (final report in reports) {
      for (final entry in (report['counters'] as Map).entries) {
        final name = entry.key as String;
        if (name.startsWith(prefix)) {
          totals[name] = (totals[name] ?? 0) + (entry.value as int);
        }
      }
    }
    return totals;
  }

  testRuntime('quiet visible samples cover one day', (tester) async {
    lifecycle = AppLifecycleState.inactive;
    await watch.start('/fixture/logs');
    await signIn(tester);
    expect(await stalls(), {watched: 1});
    runtime.sampleResources();
    runtime.sampleResources();
    expect(await stalls(), {watched: 1});
  });

  for (final state in [
    AppLifecycleState.hidden,
    AppLifecycleState.paused,
    AppLifecycleState.detached,
  ]) {
    testRuntime('${state.name} samples leave no quiet coverage', (
      tester,
    ) async {
      lifecycle = state;
      await watch.start('/fixture/logs');
      await signIn(tester);
      runtime.sampleResources();
      expect(await stalls(), isEmpty);
    });
  }

  testRuntime('failed starts leave no quiet coverage', (tester) async {
    messenger.setMockMethodCallHandler(channel, (_) async {
      throw PlatformException(code: 'failed');
    });
    await watch.start('/fixture/logs');
    await signIn(tester);
    runtime.sampleResources();
    expect(await stalls(), isEmpty);
  });

  testRuntime(
    'a visible completion covers the next UTC day before the next sample',
    (tester) async {
      await watch.start('/fixture/logs');
      await signIn(tester);
      expect(await stalls(), {watched: 1});
      now = DateTime.utc(2026, 10, 15);
      await deliver(5000);
      const expected = {
        watched: 2,
        one: 1,
        five: 1,
        '${prefix}dart_over_5s': 1,
      };
      expect(await stalls(), expected);
      runtime.sampleResources();
      runtime.sampleResources();
      expect(await stalls(), expected);
    },
  );

  testRuntime('a hidden completion contributes no event', (tester) async {
    await watch.start('/fixture/logs');
    await signIn(tester);
    await deliver(5000, visible: false);
    expect(await stalls(), {watched: 1});
  });

  testRuntime('consent and disposal bound the listener', (tester) async {
    await watch.start('/fixture/logs');
    expect(watch.onVisibleStall, isNull);
    await deliver(5000);
    await signIn(tester);
    final firstListener = watch.onVisibleStall!;
    await deliver(5000);
    choice = {'enabled': false, 'revision': 1};
    usage.savedChoice(choice);
    expect(watch.onVisibleStall, isNull);
    await deliver(5000);
    expect(await stalls(), isEmpty);

    choice = {'enabled': true, 'revision': 2};
    usage.savedChoice(choice);
    await tester.pump();
    firstListener(5000, 'dart');
    await deliver(1000);
    const expected = {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1};
    expect(await stalls(), expected);

    usage.account(null);
    runtime.account(null);
    expect(watch.onVisibleStall, isNull);
    await deliver(5000);
    await signIn(tester, 'second');
    await deliver(1000);
    runtime.dispose();
    expect(watch.onVisibleStall, isNull);
    await deliver(5000);
    expect(await stalls(), {watched: 2, one: 2, '${prefix}dart_1s_to_5s': 2});
  });

  testRuntime('a stale startup cannot take the new account’s listener', (
    tester,
  ) async {
    final first = Completer<Map<String, dynamic>>();
    final second = Completer<Map<String, dynamic>>();
    readState = () => first.future;
    await watch.start('/fixture/logs');
    await signIn(tester);
    final oldListener = watch.onVisibleStall!;
    readState = () => second.future;
    await signIn(tester, 'second');
    final current = watch.onVisibleStall!;
    oldListener(5000, 'dart');
    await deliver(1000);
    expect(await stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1});
    second.complete({});
    await tester.pump();
    first.complete({});
    await tester.pump();
    expect(watch.onVisibleStall, same(current));
    expect(await stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1});
  });

  testRuntime('a stopped runtime cannot detach a newer owner', (tester) async {
    await watch.start('/fixture/logs');
    await signIn(tester);
    final newer = createRuntime()..account('first');
    try {
      await tester.pump();
      final current = watch.onVisibleStall!;
      runtime.dispose();
      expect(watch.onVisibleStall, same(current));
      await deliver(1000);
      expect(await stalls(), {watched: 1, one: 1, '${prefix}dart_1s_to_5s': 1});
    } finally {
      newer.dispose();
    }
  });
}
