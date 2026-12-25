import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'native_clipboard.dart';

/// The app's own messenger, for a message that no screen's context is at hand for.
final appMessengerKey = GlobalKey<ScaffoldMessengerState>();

/// Says that the clipboard could not be read when [error] is a read given up on ([NativeClipboard.timedOut]), and
/// answers whether it was one. It takes the place of the message before it: a held ⌘V would queue one a repeat.
bool sayIfClipboardUnread(Object error) {
  if (error is! PlatformException || error.code != NativeClipboard.timedOut) {
    return false;
  }
  appMessengerKey.currentState
    ?..removeCurrentSnackBar()
    ..showSnackBar(
      const SnackBar(
        content: Text('Could not read the clipboard. Try Paste again.'),
      ),
    );
  return true;
}

/// Says so for every paste that does not catch the failed read itself. Flutter's text fields only report it, and a
/// read nobody waits for reaches the platform's handler. Neither is a crash, so neither goes on to the crash log.
void sayUnreadClipboards() {
  final flutter = FlutterError.onError;
  FlutterError.onError = (details) {
    if (!sayIfClipboardUnread(details.exception)) flutter?.call(details);
  };
  final platform = PlatformDispatcher.instance.onError;
  PlatformDispatcher.instance.onError = (error, stack) =>
      sayIfClipboardUnread(error) || (platform?.call(error, stack) ?? false);
}
