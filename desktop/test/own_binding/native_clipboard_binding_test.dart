import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/clipboard/native_clipboard_messenger.dart';
import 'package:harness/core/connected_semantics.dart';

void main() {
  test("the app's binding sends its messages through the clipboard's", () {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    final binding = HarnessWidgetsBinding();
    debugDefaultTargetPlatformOverride = null;
    expect(binding.defaultBinaryMessenger, isA<NativeClipboardMessenger>());
  });
}
