import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'native_clipboard.dart';

/// The app's own messenger, for a message that no screen's context is at hand for.
final appMessengerKey = GlobalKey<ScaffoldMessengerState>();

/// Where the message is up or waits its turn.
ScaffoldMessengerState? _saying;

/// Says that the clipboard could not be read when [error] is a read given up on ([NativeClipboard.timedOut]), and
/// answers whether it was one. One message at a time: a held ⌘V would queue one a repeat.
///
/// [CrashLog.install] asks it about every error nobody caught: a text field's paste only reports its failed read, and
/// others leave theirs to the platform's handler. Neither is a crash; the read itself was logged.
bool sayIfClipboardUnread(Object error) {
  if (error is! PlatformException || error.code != NativeClipboard.timedOut) {
    return false;
  }
  final messenger = appMessengerKey.currentState;
  if (messenger != null && messenger != _saying) {
    _saying = messenger;
    messenger
        .showSnackBar(
          const SnackBar(
            content: Text('Could not read the clipboard. Try Paste again.'),
          ),
        )
        .closed
        .whenComplete(() => _saying = null);
  }
  return true;
}
