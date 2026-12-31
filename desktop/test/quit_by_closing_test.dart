import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/desktop_window.dart';
import 'package:harness/stats/harness_stats.dart';
import 'package:harness/stats/stats_lifecycle.dart';
import 'package:window_manager/window_manager.dart';
import 'package:harness/core/snapshot_store.dart';

const _window = MethodChannel('window_manager');
const _screen = MethodChannel('dev.leanflutter.plugins/screen_retriever');
const _display = {
  'id': 'display',
  'size': {'width': 1920.0, 'height': 1080.0},
  'visiblePosition': {'dx': 0.0, 'dy': 0.0},
};

void main() {
  final messenger =
      TestWidgetsFlutterBinding.ensureInitialized().defaultBinaryMessenger;
  final asked = <String>[];

  setUp(() {
    asked.clear();
    messenger.setMockMethodCallHandler(_window, (call) async {
      asked.add(
        call.method == 'setPreventClose'
            ? 'setPreventClose ${(call.arguments as Map)['isPreventClose']}'
            : call.method,
      );
      return switch (call.method) {
        'isFullScreen' || 'isMaximized' || 'isMinimized' => false,
        'getBounds' => {'x': 0.0, 'y': 0.0, 'width': 1280.0, 'height': 800.0},
        _ => null,
      };
    });
    messenger.setMockMethodCallHandler(
      _screen,
      (call) async => switch (call.method) {
        'getPrimaryDisplay' => _display,
        'getAllDisplays' => {
          'displays': [_display],
        },
        'getCursorScreenPoint' => {'dx': 100.0, 'dy': 100.0},
        _ => null,
      },
    );
  });
  tearDown(() {
    messenger.setMockMethodCallHandler(_window, null);
    messenger.setMockMethodCallHandler(_screen, null);
    for (final listener in windowManager.listeners) {
      windowManager.removeListener(listener);
    }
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
    final answered = Completer<void>();
    await quitByClosing(
      exit: () {
        asked.add('exit');
        return answered.future;
      },
    );
    expect(asked, ['setPreventClose true']);
    asked.clear();
    await close(tester);
    await close(tester);
    expect(asked, ['exit']);
    answered.complete();
    await tester.pump();
    await close(tester);
    expect(asked, ['exit', 'exit']);
  });

  testWidgets('a window whose app cannot exit still closes', (tester) async {
    await quitByClosing(
      exit: () async {
        asked.add('exit');
        throw PlatformException(code: 'NO');
      },
    );
    asked.clear();
    await close(tester);
    expect(asked, ['exit', 'destroy']);
  });

  // Flutter's test binding answers an exit that may be asked about, and throws
  // on one that may not, which would save nothing.
  testWidgets('the exit is one the app is asked about', (tester) async {
    await quitByClosing();
    asked.clear();
    await close(tester);
    expect(asked, isEmpty);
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
