import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/stall_log.dart';

void main() {
  final messenger =
      TestWidgetsFlutterBinding.ensureInitialized().defaultBinaryMessenger;
  const channel = MethodChannel('harness/stall_log');
  const directory = '/fixture/logs';
  const visible = {'ms': 5000, 'place': 'dart', 'visible': true};
  late StallWatch watch;
  late Completer<void> reply;
  late List<MethodCall> requests;
  late List<(int, String)> seen;

  Future<void> deliver(Object? arguments, {String method = 'stall'}) async {
    await messenger.handlePlatformMessage(
      channel.name,
      const StandardMethodCodec().encodeMethodCall(
        MethodCall(method, arguments),
      ),
      null,
    );
  }

  setUp(() {
    watch = StallWatch();
    seen = [];
    watch.onVisibleStall = (ms, place) => seen.add((ms, place));
    requests = [];
    reply = Completer<void>();
    messenger.setMockMethodCallHandler(channel, (call) async {
      requests.add(call);
      await reply.future;
      return null;
    });
  });

  tearDown(() {
    channel.setMethodCallHandler(null);
    messenger.setMockMethodCallHandler(channel, null);
  });

  test('the app entry skips native startup under test', () {
    startStallLog();
    expect(requests, isEmpty);
  });

  test('start installs the handler before the reply', () async {
    final starting = watch.start(directory);
    expect(requests.single.method, 'start');
    expect(requests.single.arguments, directory);
    expect(watch.running, isFalse);
    await deliver(visible);
    expect(watch.running, isTrue);
    expect(seen, [(5000, 'dart')]);

    reply.completeError(PlatformException(code: 'failed'));
    await starting;
    expect(watch.running, isTrue);
    expect(seen, [(5000, 'dart')]);
  });

  test('a successful quiet start establishes the watch', () async {
    final starting = watch.start(directory);
    reply.complete();
    await starting;
    expect(watch.running, isTrue);
    expect(seen, isEmpty);
  });

  test('failed start and malformed messages give no evidence', () async {
    final starting = watch.start(directory);
    reply.completeError(PlatformException(code: 'failed'));
    await starting;
    expect(watch.running, isFalse);
    expect(seen, isEmpty);

    await deliver(visible, method: 'other');
    expect(watch.running, isFalse);
    expect(seen, isEmpty);
    for (final arguments in [
      null,
      'stall',
      {'place': 'dart', 'visible': true},
      {'ms': 5000, 'visible': true},
      {'ms': 5000, 'place': 'dart'},
      {...visible, 'ms': -1},
      {...visible, 'ms': 5000.0},
      {...visible, 'ms': '5000'},
      {...visible, 'place': 1},
      {...visible, 'visible': 1},
    ]) {
      await deliver(arguments);
      expect(watch.running, isFalse, reason: '$arguments');
      expect(seen, isEmpty, reason: '$arguments');
    }
  });

  test(
    'a hidden stall proves the watch but never reaches the collector',
    () async {
      final starting = watch.start(directory);
      await deliver({...visible, 'visible': false});
      expect(watch.running, isTrue);
      expect(seen, isEmpty);
      reply.complete();
      await starting;
    },
  );

  test('a new listener receives only later visible completions', () async {
    watch.onVisibleStall = null;
    final starting = watch.start(directory);
    reply.complete();
    await starting;
    await deliver(visible);
    watch.onVisibleStall = (ms, place) => seen.add((ms, place));
    await deliver({...visible, 'ms': 999, 'place': 'clipboard'});
    await deliver({...visible, 'ms': 1000, 'place': 'unknown'});
    watch.onVisibleStall = null;
    await deliver(visible);
    expect(seen, [(999, 'clipboard'), (1000, 'unknown')]);
  });
}
