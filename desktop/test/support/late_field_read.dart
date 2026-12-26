import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Holds the runner's answer to a text field's paste, as a clipboard whose owner is late does.
Completer<String?> lateFieldRead() {
  const channel = MethodChannel('harness/clipboard_image');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  final read = Completer<String?>();
  messenger.setMockMethodCallHandler(
    channel,
    (call) async => call.method == 'readText' ? read.future : null,
  );
  addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
  return read;
}
