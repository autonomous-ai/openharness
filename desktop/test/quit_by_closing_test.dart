import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/desktop_window.dart';
import 'package:harness/stats/harness_stats.dart';
import 'package:harness/stats/stats_lifecycle.dart';
import 'package:harness/core/snapshot_store.dart';

const _window = MethodChannel('window_manager');

void main() {
  final messenger =
      TestWidgetsFlutterBinding.ensureInitialized().defaultBinaryMessenger;
  final asked = <String>[];
  Future<Object?> Function(MethodCall)? onExit;

  setUp(() {
    asked.clear();
    onExit = null;
    messenger.setMockMethodCallHandler(_window, (call) async {
      asked.add(
        call.method == 'setPreventClose'
            ? 'setPreventClose ${(call.arguments as Map)['isPreventClose']}'
            : call.method,
      );
      return null;
    });
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method != 'System.exitApplication') return null;
      asked.add('exit ${(call.arguments as Map)['type']}');
      return onExit == null ? {'response': 'exit'} : await onExit!(call);
    });
  });
  tearDown(() {
    messenger.setMockMethodCallHandler(_window, null);
    messenger.setMockMethodCallHandler(SystemChannels.platform, null);
  });

  /// As the window tells it: its X, a Quit row, the desktop's own Close.
  Future<void> close(WidgetTester tester) async {
    unawaited(
      messenger.handlePlatformMessage(
        _window.name,
        _window.codec.encodeMethodCall(
          const MethodCall('onEvent', {'eventName': 'close'}),
        ),
        (_) {},
      ),
    );
    await tester.pump();
  }

  testWidgets('closing the window asks the app to exit, once', (tester) async {
    final answered = Completer<Object?>();
    onExit = (_) => answered.future;
    await quitByClosing();
    expect(asked, ['setPreventClose true']);
    asked.clear();
    await close(tester);
    await close(tester);
    expect(asked, ['exit cancelable']);
    answered.complete({'response': 'cancel'});
    await tester.pump();
    await close(tester);
    expect(asked, ['exit cancelable', 'exit cancelable']);
  });

  testWidgets('a window whose app cannot exit still closes', (tester) async {
    onExit = (_) => throw PlatformException(code: 'NO');
    await quitByClosing();
    asked.clear();
    await close(tester);
    expect(asked, ['exit cancelable', 'destroy']);
  });

  testWidgets('the app\'s own window does so on Linux', (tester) async {
    final ready = configureDesktopWindow();
    await tester.pump(const Duration(seconds: 1));
    await ready;
    expect(asked, contains('setPreventClose true'));
  }, skip: !Platform.isLinux);

  testWidgets('counts that cannot be saved hold the quit for a second only', (
    tester,
  ) async {
    await tester.pumpWidget(
      StatsLifecycle(
        stats: HarnessStats(store: _StuckStore()),
        child: const SizedBox(),
      ),
    );
    final observer =
        tester.state(find.byType(StatsLifecycle)) as WidgetsBindingObserver;
    var exited = false;
    unawaited(observer.didRequestAppExit().then((_) => exited = true));
    await tester.pump(const Duration(milliseconds: 999));
    expect(exited, isFalse);
    await tester.pump(const Duration(milliseconds: 1));
    expect(exited, isTrue);
  });
}

class _StuckStore extends MemorySnapshotStore {
  @override
  Future<void> write(String contents) => Completer<void>().future;
}
