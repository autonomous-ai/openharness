import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/native_webview_runtime.dart';
import 'package:harness/widgets/native_webview_host.dart';
import 'package:harness/widgets/pane_menu.dart';
import 'package:integration_test/integration_test.dart';
import 'package:webview_flutter/webview_flutter.dart';

// Run on Linux with WebKitGTK installed using flutter test -d linux, on an X
// server (Xvfb will do) that is not a person's desktop, with xdotool and xev.
void main() {
  // The mouse here is the X server's own, not the tester's.
  IntegrationTestWidgetsFlutterBinding.ensureInitialized()
          .shouldPropagateDevicePointerEvents =
      true;

  testWidgets('optional Linux runtime and retained native page', (
    tester,
  ) async {
    await NativeWebViewRuntime.initialize();
    expect(NativeWebViewRuntime.available, isTrue);

    final loaded = Completer<void>();
    final controller = WebViewController();
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.setNavigationDelegate(
      NavigationDelegate(
        onPageFinished: (_) {
          if (!loaded.isCompleted) loaded.complete();
        },
      ),
    );
    await controller.loadHtmlString(
      '<html><body>Linux viewer<script>window.retained = 42;</script></body></html>',
    );
    Widget page(bool visible) => MaterialApp(
      home: Scaffold(
        body: NativeWebViewHost(
          visible: visible,
          child: WebViewWidget(controller: controller),
        ),
      ),
    );
    await tester.pumpWidget(page(true));
    await tester.runAsync(
      () => loaded.future.timeout(const Duration(seconds: 30)),
    );
    expect(
      await controller.runJavaScriptReturningResult('window.retained'),
      42,
    );
    final context = tester.element(find.byType(NativeWebViewHost));
    final menu = showPaneMenu<void>(
      context: context,
      position: const RelativeRect.fromLTRB(20, 20, 20, 0),
      children: (close) => [
        paneMenuItem(
          onTap: () => close(null),
          child: const Text('Close native test menu'),
        ),
      ],
    );
    await tester.pumpAndSettle();
    expect(find.byType(WebViewWidget), findsNothing);
    await tester.tap(find.text('Close native test menu'));
    await menu;
    await tester.pumpAndSettle();
    expect(find.byType(WebViewWidget), findsOneWidget);
    expect(
      await controller.runJavaScriptReturningResult('window.retained'),
      42,
    );
    await tester.pumpWidget(page(false));
    await tester.pump();
    await tester.pumpWidget(page(true));
    await tester.pump();
    expect(
      await controller.runJavaScriptReturningResult('window.retained'),
      42,
    );
    await tester.pumpWidget(const SizedBox.shrink());
    await controller.loadHtmlString('<html></html>');
  });

  // The plugin once cut the viewer out of the app window's input shape: X gave
  // the mouse there to the window behind (#6245).
  testWidgets('the mouse over a viewer is the viewer\'s', (tester) async {
    final desk = await _Desk.open(tester);
    await desk.show(viewer: true);
    await desk.press(300, 300);
    await desk.until(() => desk.heard.contains('press'), 'a press');
    await desk.press(300, 300, button: 5);
    await desk.until(() => desk.heard.contains('wheel'), 'the wheel');
    expect(desk.pressedBehind, isEmpty);
  });

  // It took the keyboard at every showing, and left it with nobody after.
  testWidgets('the keyboard is a viewer\'s only once pressed in', (
    tester,
  ) async {
    final desk = await _Desk.open(tester);
    await desk.show(viewer: true);
    await desk.type('a');
    await desk.until(() => desk.text.text == 'a', 'a viewer just shown');
    await desk.press(300, 300);
    await desk.type('b');
    await desk.until(() => desk.heard.contains('b'), 'a press in it');
    await desk.press(300, 20);
    await desk.type('c');
    await desk.until(() => desk.text.text.contains('c'), 'a press beside it');
    await desk.press(300, 300);
    await desk.show(viewer: false);
    await desk.type('d');
    await desk.until(() => desk.text.text.contains('d'), 'the viewer gone');
  });

  // The plugin takes it for every viewer again as one comes or a size changes.
  testWidgets('a viewer pressed in keeps the keyboard as another comes', (
    tester,
  ) async {
    final desk = await _Desk.open(tester);
    await desk.show(viewer: true);
    await desk.press(300, 300);
    await desk.type('a');
    await desk.until(() => desk.heard.contains('a'), 'a press in it');
    await desk.show(viewer: true, another: true);
    await desk.type('b');
    await desk.until(() => desk.heard.contains('b'), 'another viewer');
  });

  // GTK once gave it its whole page's size: it covered the pane below, and kept
  // its width as its pane shrank, over the divider (#6245).
  testWidgets('a viewer is as large as its pane, not its page', (tester) async {
    final desk = await _Desk.open(tester);
    await desk.show(viewer: true);
    await desk.fits('its first showing');
    await desk.show(viewer: false);
    await desk.show(viewer: true, another: true);
    await desk.fits('coming back to half the width');
    await desk.show(viewer: true);
    await desk.fits('having the width again');
    // As in a scrolled pane area: only what is still in the window is left of it.
    await desk.show(viewer: true, up: 200);
    await desk.fits('going partly above the window');
  });
}

/// The app's own window over another program's, a field above a viewer in it,
/// with the X server's mouse and keyboard.
class _Desk {
  _Desk._(this._tester);

  static Future<_Desk> open(WidgetTester tester) async {
    await NativeWebViewRuntime.initialize();
    final desk = _Desk._(tester);
    addTearDown(desk.text.dispose);

    final behind = await Process.start('xev', [
      '-name',
      'behind',
      '-geometry',
      '1600x1200+0+0',
      '-event',
      'button',
    ]);
    addTearDown(() {
      behind.kill();
      return behind.exitCode;
    });
    behind.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .where((line) => line.startsWith('ButtonPress'))
        .listen(desk.pressedBehind.add);

    final controller = desk._controller;
    await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
    await controller.addJavaScriptChannel(
      'heard',
      onMessageReceived: (message) => desk.heard.add(message.message),
    );
    await controller.loadHtmlString(
      '<html><body style="margin:0;height:3000px"><script>'
      'const say = (what) => heard.postMessage(what);'
      "addEventListener('mousedown', () => say('press'));"
      "addEventListener('wheel', () => say('wheel'));"
      "addEventListener('keydown', (e) => say(e.key));"
      "say('loaded');"
      '</script></body></html>',
    );
    await desk.show(viewer: false);
    final mine = ['search', '--sync', '--onlyvisible', '--pid', '$pid'];
    final window = desk._window = (await desk._x(mine)).split('\n').last;
    await desk._x(['search', '--sync', '--onlyvisible', '--name', 'behind']);
    await desk._x(['windowmove', window, '0', '0', 'windowraise', window]);
    await desk._x(['windowfocus', '--sync', window]);
    await desk.until(() => desk.heard.contains('loaded'), 'the page');
    return desk;
  }

  final WidgetTester _tester;
  final text = TextEditingController();
  final heard = <String>[];
  final pressedBehind = <String>[];
  final _controller = WebViewController();
  late final _another = WebViewController();
  late final String _window;

  Future<void> show({
    required bool viewer,
    bool another = false,
    double up = 0,
  }) async {
    await _tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              TextField(controller: text, autofocus: true),
              Expanded(
                child: Row(
                  children: [
                    Expanded(
                      child: Transform.translate(
                        offset: Offset(0, -up),
                        child: viewer
                            ? WebViewWidget(controller: _controller)
                            : const SizedBox.expand(),
                      ),
                    ),
                    if (another)
                      Expanded(child: WebViewWidget(controller: _another)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
    await _tester.pump();
    // The plugin has set the viewer's frame once it answers this.
    if (viewer) await _controller.currentUrl();
    if (another) await _another.currentUrl();
  }

  Future<void> press(int x, int y, {int button = 1}) =>
      _x(['mousemove', '--window', _window, '$x', '$y', 'click', '$button']);

  Future<void> type(String keys) => _x(['type', keys]);

  Future<void> until(bool Function() seen, String what) async {
    final giveUp = DateTime.now().add(const Duration(seconds: 10));
    while (!seen()) {
      if (DateTime.now().isAfter(giveUp)) {
        fail(
          'After $what: the page heard $heard, the field holds "${text.text}", '
          'the window behind got $pressedBehind.',
        );
      }
      await _tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<void> fits(String what) async {
    final pane = _tester.getRect(find.byType(WebViewWidget).first);
    final above = math.min(0, pane.top.truncate());
    final want = '${pane.width.truncate()}x${pane.height.truncate() + above}';
    final giveUp = DateTime.now().add(const Duration(seconds: 10));
    while (true) {
      final page = await _controller.runJavaScriptReturningResult(
        "innerWidth + 'x' + innerHeight",
      );
      if (page == want) return;
      if (DateTime.now().isAfter(giveUp)) {
        fail('After $what: the viewer is $page in a pane of $want.');
      }
      await _tester.pump(const Duration(milliseconds: 50));
    }
  }

  Future<String> _x(List<String> arguments) async {
    // A search waits for its window for good: a missing one must fail instead.
    final done = await Process.run('timeout', ['20', 'xdotool', ...arguments]);
    expect(done.exitCode, 0, reason: 'xdotool $arguments: ${done.stderr}');
    return (done.stdout as String).trim();
  }
}
