// A paste whose clipboard could not be read in time says so once, wherever it was made (#6256).
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/clipboard/clipboard_unread.dart';
import 'package:harness/clipboard/native_clipboard.dart';
import 'package:harness/clipboard/native_clipboard_messenger.dart';
import 'package:harness/core/crash_log.dart';

const _words = 'Could not read the clipboard. Try Paste again.';

void main() {
  const native = MethodChannel('harness/clipboard_image');

  /// The app's messenger over a runner whose clipboard answers with [readText].
  void onMac(WidgetTester tester, Future<String?> Function() readText) {
    final mocks = tester.binding.defaultBinaryMessenger;
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    final messenger = NativeClipboardMessenger.over(mocks);
    mocks.setMockMethodCallHandler(
      native,
      (call) async => call.method == 'hasText' ? true : await readText(),
    );
    mocks.setMockMessageHandler(
      SystemChannels.platform.name,
      (message) async =>
          SystemChannels.platform.codec
              .decodeMethodCall(message)
              .method
              .startsWith('Clipboard.')
          ? messenger.send(SystemChannels.platform.name, message)
          : null,
    );
  }

  Future<void> paste(WidgetTester tester) async {
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyV);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await tester.pumpAndSettle();
  }

  /// Runs [body] with the app's error hooks over a handler that notes what reaches it.
  Future<List<Object>> hooked(Future<void> Function() body) async {
    final passedOn = <Object>[];
    final flutter = FlutterError.onError;
    final platform = PlatformDispatcher.instance.onError;
    FlutterError.onError = (details) => passedOn.add(details.exception);
    PlatformDispatcher.instance.onError = (error, _) {
      passedOn.add(error);
      return true;
    };
    CrashLog.install(handled: sayIfClipboardUnread);
    try {
      await body();
    } finally {
      FlutterError.onError = flutter;
      PlatformDispatcher.instance.onError = platform;
    }
    return passedOn;
  }

  testWidgets('a paste into a text field that timed out says so once', (
    tester,
  ) async {
    var late = true;
    onMac(tester, () async {
      if (late) throw PlatformException(code: NativeClipboard.timedOut);
      return 'copied text';
    });
    final field = TextEditingController();
    addTearDown(field.dispose);
    await tester.pumpWidget(
      MaterialApp(
        scaffoldMessengerKey: appMessengerKey,
        home: Scaffold(body: TextField(controller: field, autofocus: true)),
      ),
    );
    await tester.pump();

    final errors = await hooked(() async {
      await paste(tester);
      expect(find.text(_words), findsOneWidget);
      expect(field.text, isEmpty);

      // Another failed paste while it is up adds none behind it.
      await paste(tester);
      expect(find.text(_words), findsOneWidget);
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.text(_words), findsNothing);

      late = false;
      await paste(tester);
      expect(field.text, 'copied text');
      expect(find.text(_words), findsNothing);
    });
    expect(errors, isEmpty);
    debugDefaultTargetPlatformOverride = null;
  });

  testWidgets('it waits behind a message that is up, and takes none away', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        scaffoldMessengerKey: appMessengerKey,
        home: const Scaffold(),
      ),
    );
    appMessengerKey.currentState!.showSnackBar(
      const SnackBar(content: Text('The image upload stopped.')),
    );
    await tester.pumpAndSettle();
    final late = PlatformException(code: NativeClipboard.timedOut);
    expect(sayIfClipboardUnread(late), isTrue);
    expect(sayIfClipboardUnread(late), isTrue);
    await tester.pumpAndSettle();
    expect(find.text('The image upload stopped.'), findsOneWidget);

    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('The image upload stopped.'), findsNothing);
    expect(find.text(_words), findsOneWidget);

    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text(_words), findsNothing);
  });

  testWidgets(
    'a read nobody waited for says so too, and other errors pass on',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          scaffoldMessengerKey: appMessengerKey,
          home: const Scaffold(),
        ),
      );
      final other = PlatformException(code: 'other');
      final errors = await hooked(() async {
        final handled = PlatformDispatcher.instance.onError!(
          PlatformException(code: NativeClipboard.timedOut),
          StackTrace.empty,
        );
        expect(handled, isTrue);
        await tester.pumpAndSettle();
        expect(find.text(_words), findsOneWidget);

        PlatformDispatcher.instance.onError!(other, StackTrace.empty);
        FlutterError.onError!(FlutterErrorDetails(exception: other));
      });
      expect(errors, [other, other]);
    },
  );

  testWidgets('the app shows it in its own window', (tester) async {
    await tester.pumpWidget(
      HarnessApp(
        deferFirstScreen: true,
        authenticatedScreen: (_) => const SizedBox.shrink(),
      ),
    );
    expect(
      tester.widget<MaterialApp>(find.byType(MaterialApp)).scaffoldMessengerKey,
      appMessengerKey,
    );
  });

  // Reads the source: startHarness starts the whole app.
  test('the app starts with it', () {
    expect(
      File('lib/app_shell.dart').readAsStringSync(),
      contains('CrashLog.install(handled: sayIfClipboardUnread);'),
    );
  });
}
