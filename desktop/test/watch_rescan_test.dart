import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/watch_rescan.dart';
import 'package:harness/logging/app_log.dart';

class _RecordedLog implements AppLog {
  final lines = <(AppLogLevel, String, String)>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add((level, category, message));
}

void main() {
  late _RecordedLog log;
  setUp(() {
    final previous = appLog;
    appLog = log = _RecordedLog();
    addTearDown(() => appLog = previous);
  });

  test('a pass runs each rescan once and logs what it found', () async {
    final rescans = WatchRescans();
    var first = 0, second = 0;
    rescans.add(() async {
      first++;
      return (entries: 40, changed: 1);
    });
    final remove = rescans.add(() async {
      second++;
      return (entries: 2, changed: 0);
    });
    await rescans.run();
    expect((first, second), (1, 1));
    expect(log.lines.single.$3, startsWith('rescan watchers=2 entries=42 '));
    expect(log.lines.single.$3, contains(' changed=1 failed=0 ms='));

    remove();
    await rescans.run();
    expect((first, second), (2, 1));
  });

  test('bringing the window to the front runs a pass', () async {
    final binding = TestWidgetsFlutterBinding.ensureInitialized();
    binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    final rescans = WatchRescans();
    var passes = 0;
    final first = Completer<void>();
    rescans.add(() async {
      passes++;
      if (!first.isCompleted) first.complete();
      return (entries: 1, changed: 0);
    });
    final focus = rescans.followFocus();
    binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await first.future;
    focus.dispose();
    binding
      ..handleAppLifecycleStateChanged(AppLifecycleState.inactive)
      ..handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await rescans.run();
    expect(
      passes,
      2,
      reason: 'The focus pass and this one; none after dispose.',
    );
  });

  test('a quick pass that found nothing writes no line', () async {
    final rescans = WatchRescans()..add(() async => (entries: 3, changed: 0));
    await rescans.run();
    expect(log.lines, isEmpty);
  });

  test('focus during a pass queues one more pass, not one a call', () async {
    final rescans = WatchRescans();
    final gates = <Completer<RescanCount>>[];
    rescans.add(() {
      final gate = Completer<RescanCount>();
      gates.add(gate);
      return gate.future;
    });
    final first = rescans.run();
    final again = [rescans.run(), rescans.run(), rescans.run()];
    expect(gates, hasLength(1));
    gates.single.complete((entries: 1, changed: 0));
    await pumpEventQueue();
    expect(gates, hasLength(2), reason: 'One pass for the three calls.');
    gates.last.complete((entries: 1, changed: 0));
    await Future.wait([first, ...again]);
    expect(gates, hasLength(2));
  });

  test('a failed rescan is logged and the others still run', () async {
    final rescans = WatchRescans();
    var ran = false;
    rescans
      ..add(() async => throw const FormatException('unreadable'))
      ..add(() async {
        ran = true;
        return (entries: 1, changed: 1);
      });
    await rescans.run();
    expect(ran, isTrue);
    expect(log.lines.first, (
      AppLogLevel.warn,
      'watch',
      'rescan failed: FormatException',
    ));
    expect(log.lines.last.$3, contains(' changed=1 failed=1 '));
  });
}
