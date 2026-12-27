import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// The platform's side of a text input, in the order Flutter's engine keeps (#6321).
///
/// The app's answer to a key, the buffers it sets and the questions it asks go to the platform in
/// one queue, in order; the platform types a key the app left to it when that answer comes up. A
/// value it reports reaches the app at once, while its answer to a question waits behind
/// everything already queued. On macOS and Windows the engine hands the app a key only once the
/// key before it is typed ([oneKeyAtATime]); on Linux keys reach the app as they are pressed, and
/// the app's answers queue up behind a busy app.
class EngineInput {
  /// [oneKeyAtATime] defaults to the engine's own for [os]; a test of keys that reach the app
  /// before their text, with another platform's chords, turns it off.
  EngineInput(this.tester, this.os, {bool? oneKeyAtATime})
    : oneKeyAtATime = oneKeyAtATime ?? (os == 'macos' || os == 'windows') {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.allMessagesHandler = (channel, handler, message) {
      if (channel == SystemChannels.textInput.name && message != null) {
        final call = SystemChannels.textInput.codec.decodeMethodCall(message);
        if (call.method == 'TextInput.setEditingState') {
          final args = call.arguments as Map;
          _queue.add(_Set(args['text'] as String));
          setsSent++;
        } else if (!_known.contains(call.method)) {
          final answer = Completer<ByteData?>();
          _queue.add(_Question(answer));
          return answer.future;
        }
      }
      return handler == null ? null : handler(message);
    };
    addTearDown(() {
      messenger.allMessagesHandler = null;
      for (final task in _queue) {
        if (task is _Question) task.answer.complete(null);
        if (task is _Answer) task.answer.complete(null);
      }
    });
  }

  final WidgetTester tester;
  final String os;
  final bool oneKeyAtATime;
  final _queue = <Object>[];

  /// The platform's buffer and the part of it the input method marks.
  String text = '';
  TextRange marked = TextRange.empty;

  /// Buffers the app set, and those that reached the platform while it marked a word.
  int setsSent = 0;
  int setsWhileMarked = 0;

  static const _known = {
    'TextInput.setClient',
    'TextInput.clearClient',
    'TextInput.setEditingState',
    'TextInput.show',
    'TextInput.hide',
    'TextInput.updateConfig',
    'TextInput.setEditableSizeAndTransform',
    'TextInput.setMarkedTextRect',
    'TextInput.setCaretRect',
    'TextInput.setSelectionRects',
    'TextInput.setStyle',
    'TextInput.requestAutofill',
    'TextInput.finishAutofillContext',
    'TextInput.scribbleInteractionBegan',
    'TextInput.scribbleInteractionFinished',
  };

  /// Presses [key]. A key the app leaves to the platform is typed when its answer comes up: as
  /// [character] after the buffer, or as [types] makes the buffer (an input method's work; null
  /// when it types nothing), or as the values [typesEach] gives, one after another (a dead key's
  /// letter). On macOS a Backspace left to it comes back as `deleteBackward:`,
  /// which the test framework sends itself as the key goes.
  /// Returns whether the app answered the key itself.
  Future<bool> press(
    LogicalKeyboardKey key, {
    String? character,
    TextEditingValue? Function(EngineInput platform)? types,
    List<TextEditingValue> Function(EngineInput platform)? typesEach,
  }) async {
    final handled = await tester.sendKeyEvent(
      key,
      character: character,
      platform: os,
    );
    final selector = os == 'macos' && key == LogicalKeyboardKey.backspace;
    if (!handled && !selector) {
      _queue.add(_Type(key, character, types, typesEach));
    }
    if (oneKeyAtATime) await run();
    return handled;
  }

  Future<void> letters(String letters) async {
    for (final letter in letters.split('')) {
      await press(_keyOf(letter), character: letter);
    }
  }

  /// The platform works through what is queued, the answers it queues behind included.
  Future<void> run() async {
    while (_queue.isNotEmpty) {
      await step();
    }
    await tester.pump();
  }

  /// The platform does the oldest thing queued.
  Future<void> step() async {
    final task = _queue.removeAt(0);
    {
      switch (task) {
        case _Type():
          await _type(task);
        case _Set(:final text):
          if (!marked.isCollapsed) setsWhileMarked++;
          this.text = text;
          marked = TextRange.empty;
        case _Question(:final answer):
          _queue.add(_Answer(answer));
        case _Answer(:final answer):
          answer.complete(null);
          await tester.pump();
      }
    }
  }

  Future<void> _type(_Type task) async {
    if (task.key == LogicalKeyboardKey.enter) {
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      return;
    }
    if (task.typesEach != null) {
      for (final value in task.typesEach!(this)) {
        text = value.text;
        marked = value.composing;
        tester.testTextInput.updateEditingValue(value);
      }
      return;
    }
    if (task.types != null) {
      final value = task.types!(this);
      if (value == null) return;
      text = value.text;
      marked = value.composing;
      tester.testTextInput.updateEditingValue(value);
      return;
    }
    final value = TextEditingValue(
      text: '$text${task.character ?? ''}',
      selection: TextSelection.collapsed(
        offset: text.length + (task.character?.length ?? 0),
      ),
    );
    text = value.text;
    marked = value.composing;
    tester.testTextInput.updateEditingValue(value);
  }

  /// The buffer with [word] marked at its end, in place of what was marked.
  TextEditingValue compose(String word) {
    final start = marked.isCollapsed ? text.length : marked.start;
    final next = '${text.substring(0, start)}$word';
    return TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: next.length),
      composing: TextRange(start: start, end: next.length),
    );
  }

  /// The buffer with [word] committed in place of what was marked.
  TextEditingValue commit(String word) {
    final start = marked.isCollapsed ? text.length : marked.start;
    final next = '${text.substring(0, start)}$word';
    return TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: next.length),
    );
  }

  /// The buffer with its last [count] signs replaced by [by]: Telex reshaping a word.
  TextEditingValue reshape(int count, String by) {
    final next = '${text.substring(0, text.length - count)}$by';
    return TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: next.length),
    );
  }

  static LogicalKeyboardKey _keyOf(String letter) => switch (letter) {
    ' ' => LogicalKeyboardKey.space,
    _ => LogicalKeyboardKey(
      LogicalKeyboardKey.keyA.keyId + letter.codeUnitAt(0) - 0x61,
    ),
  };
}

class _Type {
  _Type(this.key, this.character, this.types, this.typesEach);
  final LogicalKeyboardKey key;
  final String? character;
  final TextEditingValue? Function(EngineInput platform)? types;
  final List<TextEditingValue> Function(EngineInput platform)? typesEach;
}

class _Set {
  _Set(this.text);
  final String text;
}

class _Question {
  _Question(this.answer);
  final Completer<ByteData?> answer;
}

class _Answer {
  _Answer(this.answer);
  final Completer<ByteData?> answer;
}
