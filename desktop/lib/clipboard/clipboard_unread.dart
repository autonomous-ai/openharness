import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'native_clipboard.dart';

/// The app's own messenger, for a message that no screen's context is at hand for.
final appMessengerKey = GlobalKey<ScaffoldMessengerState>();

/// What a paste says when the clipboard could not be read; [lost] when a line typed after it did not go either.
String clipboardUnread({bool lost = false}) => lost
    ? 'Could not read the clipboard. Some of what you typed was not sent.'
    : 'Could not read the clipboard. Try Paste again.';

/// The messages that are up or wait their turn, each with its messenger.
final _saying = <(ScaffoldMessengerState, String)>{};

/// Says [words] unless they are up or wait their turn already: a held key would queue them once a repeat.
void sayOnce(ScaffoldMessengerState? messenger, String words) {
  if (messenger == null) return;
  final saying = (messenger, words);
  if (!_saying.add(saying)) return;
  messenger
      .showSnackBar(SnackBar(content: Text(words)))
      .closed
      .whenComplete(() => _saying.remove(saying));
}

/// Says that the clipboard could not be read when [error] is a read given up on ([NativeClipboard.timedOut]) or a
/// picture that could not be read ([NativeClipboard.readFailed]), and answers whether it was one.
///
/// [CrashLog.install] asks it about every error nobody caught: a text field's paste only reports its failed read, and
/// others leave theirs to the platform's handler. Neither is a crash; the read itself was logged.
bool sayIfClipboardUnread(Object error, {bool lost = false}) {
  if (error is! PlatformException ||
      (error.code != NativeClipboard.timedOut &&
          error.code != NativeClipboard.readFailed)) {
    return false;
  }
  sayOnce(appMessengerKey.currentState, clipboardUnread(lost: lost));
  return true;
}
