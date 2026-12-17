/// The window tells this computer's devices when it locks and unlocks (#5553),
/// so a Harness Pro's glass goes dark at the lock and lights at the unlock:
/// each change as it happens, the state at start, and the state again whenever
/// a devices process newly listens, which a new one has not heard.
library;

import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/session_lock.dart';
import 'package:harness/devices/devices_lock.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/state/app_state.dart';

import 'boot_flow_widget_test.dart' show makeNotifier;

/// This computer's lock, as the runner would report it.
class FakeSessionLock implements SessionLock {
  FakeSessionLock(this.now);

  /// What the runner answers for the state now; null for no lock source.
  bool? now;
  final _changes = StreamController<bool>.broadcast();

  /// Set to hold the answer for the state until it is completed.
  Completer<bool?>? answer;

  void lock() => _changes.add(now = true);

  void unlock() => _changes.add(now = false);

  @override
  Future<bool?> locked() async => answer == null ? now : answer!.future;

  @override
  Stream<bool> get changes => _changes.stream;
}

/// The devices' listener, as far as the window can tell: what it was told,
/// each post ending when the test says.
class FakePoster implements DevicesLockPoster {
  final posted = <bool>[];

  /// Set to hold each post open until it is completed.
  final held = <Completer<String>>[];
  bool hold = false;

  /// What each post that is not held says became of it.
  String answer = 'posted';

  @override
  Future<String> post(bool locked) {
    posted.add(locked);
    if (!hold) return Future.value(answer);
    final end = Completer<String>();
    held.add(end);
    return end.future;
  }
}

class _RecordedLog implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category: $message');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const here = Machine(
    machineId: 'here',
    authMode: MachineAuthMode.remote,
    name: 'This computer',
  );
  const there = Machine(
    machineId: 'there',
    authMode: MachineAuthMode.remote,
    name: 'Another computer',
  );

  Future<AppNotifier> mount(
    WidgetTester tester,
    SessionLock lock,
    DevicesLockPoster poster,
  ) async {
    final app = makeNotifier(AppStatus.authenticated);
    addTearDown(app.dispose);
    app.machines = [here, there];
    app.machineStates['here'] = MachineState(here)..localOnly = true;
    app.machineStates['there'] = MachineState(there);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWith((ref) => app)],
        child: HarnessApp(
          deferFirstScreen: false,
          sessionLock: lock,
          devicesLock: poster,
          authenticatedScreen: (_) => const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pump();
    return app;
  }

  Future<void> status(
    WidgetTester tester,
    AppNotifier app,
    String machineId,
    Map<String, Object?> payload,
  ) async {
    await app.handleEventForTest(machineId, {
      'type': 'dial_status',
      'payload': payload,
    });
    await tester.pump();
  }

  testWidgets('the state at start, then each lock and unlock', (tester) async {
    final lock = FakeSessionLock(false);
    final poster = FakePoster();
    await mount(tester, lock, poster);
    expect(poster.posted, [false], reason: 'unlocked at start');

    lock.lock();
    await tester.pump();
    expect(poster.posted, [false, true]);

    lock.unlock();
    await tester.pump();
    expect(poster.posted, [false, true, false]);
  });

  testWidgets(
    'a devices process that starts listening is told the state again, once',
    (tester) async {
      final lock = FakeSessionLock(true);
      final poster = FakePoster();
      final app = await mount(tester, lock, poster);
      expect(poster.posted, [true]);

      await status(tester, app, 'there', {'attached': false, 'notify': 'you'});
      expect(poster.posted, [true], reason: 'another computer\'s devices');

      await status(tester, app, 'here', {'attached': true});
      expect(poster.posted, [true], reason: 'their listener is not open yet');

      await status(tester, app, 'here', {'attached': true, 'notify': 'you'});
      expect(poster.posted, [true, true]);

      await status(tester, app, 'here', {'attached': true, 'notify': 'full'});
      expect(poster.posted, [true, true], reason: 'the same listener');

      // Their process ends (the core says the dial is gone) and a new one opens
      // its listener: it has heard nothing.
      await status(tester, app, 'here', {'attached': false});
      await status(tester, app, 'here', {'attached': false, 'notify': 'you'});
      expect(poster.posted, [true, true, true]);
    },
  );

  testWidgets(
    'a change while a post is under way waits for it, the latest only',
    (tester) async {
      final lock = FakeSessionLock(false);
      final poster = FakePoster()..hold = true;
      await mount(tester, lock, poster);
      expect(poster.posted, [false]);

      // Two connections at once could arrive in either order and leave the
      // devices with the older word.
      lock.lock();
      lock.unlock();
      lock.lock();
      await tester.pump();
      expect(poster.posted, [false]);

      poster.held.single.complete('posted');
      await tester.pump();
      expect(poster.posted, [false, true]);

      poster.held.last.complete('no listener');
      await tester.pump();
      expect(poster.posted, [false, true], reason: 'nothing changed since');
    },
  );

  testWidgets('a post that failed is tried once more, 2 s later', (
    tester,
  ) async {
    final lock = FakeSessionLock(true);
    final poster = FakePoster()..answer = 'failed';
    await mount(tester, lock, poster);
    expect(poster.posted, [true]);

    await tester.pump(const Duration(milliseconds: 1999));
    expect(poster.posted, [true]);
    await tester.pump(const Duration(milliseconds: 1));
    expect(poster.posted, [true, true]);

    await tester.pump(const Duration(seconds: 10));
    expect(poster.posted, [true, true], reason: 'once');
  });

  testWidgets(
    'a listener busy or broken is tried once more; a refusal or none is not',
    (tester) async {
      final lock = FakeSessionLock(false);
      final poster = FakePoster();
      await mount(tester, lock, poster);
      for (final (answer, again) in [
        ('refused 429', true),
        ('refused 500', true),
        ('refused 503', true),
        ('no listener', false),
        ('unproven', false),
        ('refused 400', false),
        ('refused 404', false),
        ('refused 405', false),
        ('refused 413', false),
      ]) {
        poster
          ..answer = answer
          ..posted.clear();
        lock.now! ? lock.unlock() : lock.lock();
        await tester.pump();
        await tester.pump(const Duration(seconds: 2));
        expect(poster.posted, hasLength(again ? 2 : 1), reason: answer);
      }
    },
  );

  testWidgets('a change while the retry waits is posted, and not the retry', (
    tester,
  ) async {
    final lock = FakeSessionLock(true);
    final poster = FakePoster()..answer = 'failed';
    await mount(tester, lock, poster);
    expect(poster.posted, [true]);

    await tester.pump(const Duration(seconds: 1));
    poster.answer = 'posted';
    lock.unlock();
    await tester.pump();
    expect(poster.posted, [true, false]);

    await tester.pump(const Duration(seconds: 5));
    expect(poster.posted, [true, false], reason: 'the lock is not the state');
  });

  testWidgets(
    'a change that waited for a failed post goes instead of a retry',
    (tester) async {
      final lock = FakeSessionLock(true);
      final poster = FakePoster()..hold = true;
      await mount(tester, lock, poster);
      lock.unlock();
      await tester.pump();
      expect(poster.posted, [true]);

      poster.held.single.complete('failed');
      await tester.pump();
      expect(poster.posted, [true, false]);

      poster.held.last.complete('posted');
      await tester.pump(const Duration(seconds: 5));
      expect(poster.posted, [true, false]);
    },
  );

  testWidgets('the state at start comes too late for a change heard first', (
    tester,
  ) async {
    final lock = FakeSessionLock(false)..answer = Completer();
    final poster = FakePoster();
    await mount(tester, lock, poster);
    expect(poster.posted, isEmpty);

    lock.lock();
    await tester.pump();
    expect(poster.posted, [true]);

    // Asked before the lock, answered after it: older than what was heard.
    lock.answer!.complete(false);
    await tester.pump();
    expect(poster.posted, [true]);
  });

  testWidgets('nothing is posted once the window is gone', (tester) async {
    final lock = FakeSessionLock(false);
    final poster = FakePoster()..hold = true;
    final app = await mount(tester, lock, poster);
    // A post under way, and a change waiting for it.
    lock.lock();
    await tester.pump();
    expect(poster.posted, [false]);

    await tester.pumpWidget(const SizedBox());
    poster.held.single.complete('posted');
    lock.unlock();
    await status(tester, app, 'here', {'attached': true, 'notify': 'you'});
    await tester.pump(const Duration(seconds: 5));
    expect(poster.posted, [false]);
  });

  testWidgets('a retry still waiting when the window goes is not posted', (
    tester,
  ) async {
    final lock = FakeSessionLock(true);
    final poster = FakePoster()..answer = 'failed · timeout';
    await mount(tester, lock, poster);
    expect(poster.posted, [true]);

    await tester.pump(const Duration(seconds: 1));
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 5));
    expect(poster.posted, [true]);
  });

  testWidgets('with no lock source nothing is posted', (tester) async {
    final poster = FakePoster();
    final app = await mount(tester, FakeSessionLock(null), poster);
    await status(tester, app, 'here', {'attached': false, 'notify': 'you'});
    expect(poster.posted, isEmpty);
  });

  group('the runner\'s channel', () {
    const channel = MethodChannel('harness/session_lock');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

    testWidgets(
      'a registration that holds late sends the state, which is posted and '
      'told again to a devices process that starts listening',
      (tester) async {
        // The Windows runner, while the session refuses its registration.
        messenger.setMockMethodCallHandler(
          channel,
          (call) async =>
              throw PlatformException(code: 'not_heard', message: 'not yet'),
        );
        addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
        final previous = appLog;
        appLog = _RecordedLog();
        addTearDown(() => appLog = previous);
        final poster = FakePoster();
        final app = await mount(tester, ChannelSessionLock(), poster);
        expect(poster.posted, isEmpty, reason: 'nothing known at start');

        // A retry holds: the runner sends the state it reads then.
        await messenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('unlocked'),
          ),
          (_) {},
        );
        await tester.pump();
        expect(poster.posted, [false]);

        await status(tester, app, 'here', {'attached': true, 'notify': 'you'});
        expect(poster.posted, [false, false]);
      },
    );

    test('asks the runner whether the session is locked now', () async {
      messenger.setMockMethodCallHandler(
        channel,
        (call) async => call.method == 'state' ? true : null,
      );
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      expect(await ChannelSessionLock().locked(), isTrue);
    });

    test('a runner with no lock source, as on Linux, says nothing', () async {
      expect(await ChannelSessionLock().locked(), isNull);
    });

    test('a runner that hears no lock says so in one line, once', () async {
      // The Windows runner, while the session refuses its registration.
      messenger.setMockMethodCallHandler(
        channel,
        (call) async =>
            throw PlatformException(code: 'not_heard', message: 'not yet'),
      );
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      final previous = appLog;
      final log = _RecordedLog();
      appLog = log;
      addTearDown(() => appLog = previous);
      final lock = ChannelSessionLock();
      expect(await lock.locked(), isNull);
      expect(await lock.locked(), isNull);
      expect(log.lines, ['devices: session lock · not heard']);
    });

    test('hears the runner\'s locked and unlocked', () async {
      final heard = <bool>[];
      final listening = ChannelSessionLock().changes.listen(heard.add);
      for (final method in ['locked', 'unlocked', 'locked']) {
        await messenger.handlePlatformMessage(
          channel.name,
          const StandardMethodCodec().encodeMethodCall(MethodCall(method)),
          (_) {},
        );
      }
      expect(heard, [true, false, true]);
      await listening.cancel();
    });
  });
}
