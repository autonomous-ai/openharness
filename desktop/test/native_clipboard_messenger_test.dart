// On macOS, Flutter's own questions about the clipboard are answered by the runner's reader, which never holds the
// main thread (#6256).
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart'
    show ClipboardStatus, ClipboardStatusNotifier;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/clipboard/native_clipboard.dart';
import 'package:harness/clipboard/native_clipboard_messenger.dart';

/// Stands in for Flutter's messenger: it notes what reaches it, and answers as Flutter's engine does.
class _Engine extends BinaryMessenger {
  final sent = <String>[];
  final incoming = <String>[];

  @override
  Future<ByteData?>? send(String channel, ByteData? message) async {
    final call = channel == SystemChannels.platform.name
        ? SystemChannels.platform.codec.decodeMethodCall(message)
        : null;
    sent.add(call?.method ?? channel);
    return SystemChannels.platform.codec.encodeSuccessEnvelope(
      switch (call?.method) {
        'Clipboard.getData' => {'text': "the engine's"},
        'Clipboard.hasStrings' => {'value': true},
        _ => null,
      },
    );
  }

  @override
  void setMessageHandler(String channel, MessageHandler? handler) =>
      incoming.add(channel);

  @override
  Future<void> handlePlatformMessage(
    String channel,
    ByteData? data,
    ui.PlatformMessageResponseCallback? callback,
  ) async => incoming.add(channel);
}

void main() {
  const native = MethodChannel('harness/clipboard_image');
  final test_ =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late _Engine engine;
  late List<String> asked;
  late Object? Function(String method) answer;

  /// Sends the app's own messages through [platform]'s messenger.
  BinaryMessenger on(TargetPlatform platform) {
    debugDefaultTargetPlatformOverride = platform;
    final messenger = NativeClipboardMessenger.over(engine);
    debugDefaultTargetPlatformOverride = null;
    test_.setMockMessageHandler(
      SystemChannels.platform.name,
      (message) async => messenger.send(SystemChannels.platform.name, message),
    );
    return messenger;
  }

  setUp(() {
    engine = _Engine();
    asked = [];
    answer = (_) => null;
    test_.setMockMethodCallHandler(native, (call) async {
      asked.add(call.method);
      return answer(call.method);
    });
  });
  tearDown(() {
    test_.setMockMethodCallHandler(native, null);
    test_.setMockMessageHandler(SystemChannels.platform.name, null);
  });

  test('on macOS both questions go to the runner', () async {
    on(TargetPlatform.macOS);
    answer = (method) => method == 'hasText' ? true : 'copied text';
    expect(await Clipboard.hasStrings(), isTrue);
    expect(
      (await Clipboard.getData(Clipboard.kTextPlain))?.text,
      'copied text',
    );

    answer = (method) => method == 'hasText' ? false : null;
    expect(await Clipboard.hasStrings(), isFalse);
    expect(await Clipboard.getData(Clipboard.kTextPlain), isNull);

    expect(asked, ['hasText', 'readText', 'hasText', 'readText']);
    expect(engine.sent, isEmpty);
  });

  test('everything else passes through, in and out', () async {
    final messenger = on(TargetPlatform.macOS);
    await Clipboard.setData(const ClipboardData(text: 'Clipboard.getData'));
    await Clipboard.getData('text/html');
    await SystemSound.play(SystemSoundType.click);
    await messenger.send('another/channel', null);
    expect(engine.sent, [
      'Clipboard.setData',
      'Clipboard.getData',
      'SystemSound.play',
      'another/channel',
    ]);
    messenger.setMessageHandler(SystemChannels.platform.name, null);
    // ignore: deprecated_member_use
    await messenger.handlePlatformMessage('flutter/lifecycle', null, null);
    expect(engine.incoming, [
      SystemChannels.platform.name,
      'flutter/lifecycle',
    ]);
    expect(asked, isEmpty);
  });

  for (final platform in [TargetPlatform.linux, TargetPlatform.windows]) {
    test('on ${platform.name} Flutter asks its engine', () async {
      expect(on(platform), same(engine));
      expect(await Clipboard.hasStrings(), isTrue);
      expect(
        (await Clipboard.getData(Clipboard.kTextPlain))?.text,
        "the engine's",
      );
      expect(asked, isEmpty);
    });
  }

  test('a read that timed out fails with a code of its own', () async {
    on(TargetPlatform.macOS);
    answer = (_) => throw PlatformException(
      code: NativeClipboard.timedOut,
      message: 'late',
    );
    await expectLater(
      Clipboard.getData(Clipboard.kTextPlain),
      throwsA(
        isA<PlatformException>()
            .having((e) => e.code, 'code', NativeClipboard.timedOut)
            .having((e) => e.message, 'message', 'late'),
      ),
    );
  });

  test('a check for text that fails is quiet', () async {
    on(TargetPlatform.macOS);
    answer = (_) => throw PlatformException(code: 'broken');
    final errors = <FlutterErrorDetails>[];
    final previous = FlutterError.onError;
    FlutterError.onError = errors.add;
    addTearDown(() => FlutterError.onError = previous);
    final status = ClipboardStatusNotifier();
    addTearDown(status.dispose);
    await status.update();
    expect(status.value, ClipboardStatus.notPasteable);
    expect(errors, isEmpty);
  });

  // Reads the macOS source, as test/macos_session_lock_test.dart does: pull request CI builds no macOS app.
  test(
    "the macOS runner answers these methods, and its reader is in the app",
    () {
      final window = File('macos/Runner/MainFlutterWindow.swift')
          .readAsStringSync();
      for (final part in [
        'case "hasText"',
        'case "readText"',
        'case "readFilePaths"',
        '"${NativeClipboard.timedOut}"',
      ]) {
        expect(window, contains(part), reason: part);
      }
      final project = File('macos/Runner.xcodeproj/project.pbxproj')
          .readAsStringSync();
      int count(String part) => part.allMatches(project).length;
      expect(count('ClipboardReader.swift'), count('SessionLock.swift'));
    },
  );
}
