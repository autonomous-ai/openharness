// A key with its own time goes in as the engine sends it, KeyData then the raw message, through
// the key event manager the engine still feeds.
// ignore_for_file: deprecated_member_use
import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// The platform's side of a text input, in the order Flutter's engine keeps (#6321).
///
/// The app's answer to a key, the buffers it sets and the questions it asks go to the platform in
/// one queue, in order; the platform types a key the app left to it when that answer comes up. A
/// value it reports reaches the app at once, and so does its answer to a question, once it has
/// done everything queued before it. On macOS and Windows the engine hands the app a key only once the
/// key before it is typed ([oneKeyAtATime]); on Linux keys reach the app as they are pressed, and
/// the app's answers queue up behind a busy app.
///
/// The app's turn to another text client goes in the same queue: a key typed before it comes up
/// is typed for the old client, and the app drops that value once the old client is gone.
///
/// An input method types at the caret, and deletes before it only.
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
          final text = args['text'] as String;
          final caret = args['selectionExtent'] as int? ?? -1;
          _queue.add(_Set(text, caret < 0 ? text.length : caret));
          setsSent++;
          if (text.contains(sign)) setsWithSign++;
        } else if (call.method == 'TextInput.setClient' ||
            call.method == 'TextInput.clearClient') {
          if (call.method == 'TextInput.setClient') clientsSet++;
          _queue.add(
            _Client(
              handler,
              message,
              call.method == 'TextInput.setClient',
              call.method == 'TextInput.setClient'
                  ? (call.arguments as List)[0] as int
                  : null,
            ),
          );
          return Future.value(
            SystemChannels.textInput.codec.encodeSuccessEnvelope(null),
          );
        } else if (call.method == 'TextInput.hide' && os == 'linux') {
          _queue.add(_FocusOut());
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
      }
    });
  }

  final WidgetTester tester;
  final String os;
  final bool oneKeyAtATime;
  final _queue = <Object>[];

  /// The platform's buffer, its caret and the part of it the input method marks.
  String text = '';
  int caret = 0;
  TextRange marked = TextRange.empty;

  /// The buffer as a person would read it: without the app's signs, which stay after the caret.
  String get buffer => text.replaceAll(sign, '');

  /// What the buffer holds after the caret: nothing a key types or deletes.
  String get _after => text.substring(caret);

  /// An input method that takes every key itself before the app sees it (IBus with Unikey): a
  /// letter is typed by it alone, and any other key reaches the app only when its turn comes, after
  /// the letters pressed before it. The app never hears of a letter's key.
  bool imTakesKeys = false;

  /// Buffers the app set, those that reached the platform while it marked a word, and those
  /// with the zero-width sign that tells which pane a value was typed for (#6298).
  int setsSent = 0;

  /// The inputs the app attached.
  int clientsSet = 0;
  int setsWhileMarked = 0;
  int setsWithSign = 0;
  static const sign = '\u200b';

  /// Whether the platform has a text client: with none, a key types nothing.
  bool hasClient = true;

  /// The text client the platform has, once the app's turn to it comes up. Until the first, the
  /// one the app had when this began: -1, which Flutter lets through to the app's current client.
  int? _client = -1;

  /// What a Linux input method does with a word it marked when the app hides the input (GTK's
  /// focus out): IBus and Fcitx commit it or clear it, each by its own setting; XIM and GTK's own
  /// compose keep it, and finish it with a later key.
  WordOnFocusOut wordOnFocusOut = WordOnFocusOut.commit;

  /// While the app is busy it hears several inputs before the platform does anything.
  bool _busy = false;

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
  /// Returns whether the app answered the key itself. A key pressed [at] a time carries it, as
  /// the engine's do; without one it carries none.
  Future<bool> press(
    LogicalKeyboardKey key, {
    String? character,
    TextEditingValue? Function(EngineInput platform)? types,
    List<TextEditingValue> Function(EngineInput platform)? typesEach,
    Duration? at,
  }) async {
    if (imTakesKeys) {
      _queue.add(_Taken(key, character, types, typesEach));
      return false;
    }
    final handled = at == null
        ? await tester.sendKeyEvent(key, character: character, platform: os)
        : await _keyAt(key, character, at, down: true) |
              await _keyAt(key, character, at, down: false);
    final selector = os == 'macos' && key == LogicalKeyboardKey.backspace;
    if (!handled && !selector) {
      _queue.add(_Type(key, character, types, typesEach));
    }
    if (oneKeyAtATime && !_busy) await run();
    return handled;
  }

  /// A Backspace on macOS that AppKit does when its turn comes, as `deleteBackward:` for the
  /// client the platform has then; [press] has the test framework send it at once instead.
  Future<void> backspace() async {
    const key = LogicalKeyboardKey.backspace;
    if (!await KeyEventSimulator.simulateKeyDownEvent(key, platform: os)) {
      _queue.add(_Delete());
    }
    await KeyEventSimulator.simulateKeyUpEvent(key, platform: os);
    if (oneKeyAtATime && !_busy) await run();
  }

  /// Holds Return down through one repeat: the platform acts on each press the app left it, the
  /// first after [types].
  Future<void> holdReturn({
    TextEditingValue? Function(EngineInput platform)? types,
  }) async {
    const key = LogicalKeyboardKey.enter;
    if (!await tester.sendKeyDownEvent(key, platform: os)) {
      _queue.add(_Type(key, null, types, null));
    }
    if (!await tester.sendKeyRepeatEvent(key, platform: os)) {
      _queue.add(_Type(key, null, null, null));
    }
    await tester.sendKeyUpEvent(key, platform: os);
    if (oneKeyAtATime && !_busy) await run();
  }

  /// [inputs] reach a busy app one after another, before the platform does anything with what
  /// the app answered; then it works through it. On macOS and Windows hold at most one key in
  /// [inputs]: their engines hand the app the next key only once this one is typed.
  Future<void> whileBusy(Future<void> Function() inputs) async {
    _busy = true;
    try {
      await inputs();
    } finally {
      _busy = false;
    }
    await run();
  }

  Future<void> letters(String letters) async {
    for (final letter in letters.split('')) {
      await press(_keyOf(letter), character: letter);
    }
  }

  /// Presses [letter] right behind the key before it, as Linux's engine hands keys on: no
  /// microtask runs between them, and the app leaves the letter to the platform as it hears it,
  /// so the platform types it after what the app had sent by then and before what it sends later.
  void letterRightBehind(String letter) {
    final key = _keyOf(letter);
    final physical = PhysicalKeyboardKey(
      PhysicalKeyboardKey.keyA.usbHidUsage +
          key.keyId -
          LogicalKeyboardKey.keyA.keyId,
    );
    final keys = ServicesBinding.instance.keyEventManager;
    for (final down in [true, false]) {
      keys.handleKeyData(
        ui.KeyData(
          type: down ? ui.KeyEventType.down : ui.KeyEventType.up,
          physical: physical.usbHidUsage,
          logical: key.keyId,
          timeStamp: Duration.zero,
          character: down ? letter : null,
          synthesized: false,
        ),
      );
      keys.handleRawKeyMessage(
        KeyEventSimulator.getKeyData(
          key,
          platform: os,
          isDown: down,
          physicalKey: physical,
          character: down ? letter : null,
        ),
      );
    }
    _queue.add(_Type(key, letter, null, null));
  }

  Future<bool> _keyAt(
    LogicalKeyboardKey key,
    String? character,
    Duration at, {
    required bool down,
  }) async {
    final physical = key == LogicalKeyboardKey.enter
        ? PhysicalKeyboardKey.enter
        : PhysicalKeyboardKey(
            PhysicalKeyboardKey.keyA.usbHidUsage +
                key.keyId -
                LogicalKeyboardKey.keyA.keyId,
          );
    final keys = ServicesBinding.instance.keyEventManager;
    keys.handleKeyData(
      ui.KeyData(
        type: down ? ui.KeyEventType.down : ui.KeyEventType.up,
        physical: physical.usbHidUsage,
        logical: key.keyId,
        timeStamp: at,
        character: down ? character : null,
        synthesized: false,
      ),
    );
    final answer = await keys.handleRawKeyMessage(
      KeyEventSimulator.getKeyData(
        key,
        platform: os,
        isDown: down,
        physicalKey: physical,
        character: down ? character : null,
      ),
    );
    return answer['handled'] as bool;
  }

  /// The input method types [letter] now, on the buffer the platform has, before anything queued
  /// that the platform hasn't done yet: an input method that commits between two of the app's
  /// messages.
  Future<void> typesNow(
    String letter, {
    TextEditingValue? Function(EngineInput platform)? types,
  }) => _type(_Type(_keyOf(letter), letter, types, null));

  /// The platform types [letter] right after it answers the last question queued now: Linux's
  /// engine puts a key the app left to it back in GTK's queue, so it can be typed after a buffer
  /// and a question the app sent later.
  void typesAfterLastQuestion(String letter) {
    final at = _queue.lastIndexWhere((task) => task is _Question);
    _queue.insert(at + 1, _Type(_keyOf(letter), letter, null, null));
  }

  /// Whether the platform has anything left to do.
  bool get idle => _queue.isEmpty;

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
        case _Taken(:final key, :final character):
          final letter =
              character != null &&
              character.runes.every((rune) => rune >= 0x20);
          if (letter) {
            await _type(_Type(key, character, task.types, task.typesEach));
          } else if (!await tester.sendKeyEvent(key, platform: os) &&
              key == LogicalKeyboardKey.enter) {
            await _type(_Type(key, character, task.types, null));
          }
        case _Set(:final text, :final caret):
          if (!marked.isCollapsed) setsWhileMarked++;
          // On Linux the input method keeps its word: its next change marks it at the caret.
          final word = os == 'linux' && !marked.isCollapsed
              ? marked.textInside(this.text)
              : '';
          this.text = text.replaceRange(caret, caret, word);
          this.caret = caret + word.length;
          marked = word.isEmpty
              ? TextRange.empty
              : TextRange(start: caret, end: caret + word.length);
        case _Client(:final handler, :final message, :final set, :final id):
          await handler?.call(message);
          hasClient = set;
          _client = id;
          // Linux's engine leaves its input method alone: a word it marks goes on in the next
          // client's buffer.
          final word = os == 'linux' && !marked.isCollapsed
              ? marked.textInside(text)
              : '';
          text = word;
          caret = word.length;
          marked = word.isEmpty
              ? TextRange.empty
              : TextRange(start: 0, end: word.length);
        case _FocusOut():
          if (!marked.isCollapsed && hasClient) {
            final value = switch (wordOnFocusOut) {
              WordOnFocusOut.commit => TextEditingValue(
                text: text,
                selection: TextSelection.collapsed(offset: marked.end),
              ),
              WordOnFocusOut.clear => TextEditingValue(
                text: text.replaceRange(marked.start, marked.end, ''),
                selection: TextSelection.collapsed(offset: marked.start),
              ),
              WordOnFocusOut.keep => null,
            };
            if (value == null) break;
            _take(value);
            tester.testTextInput.updateEditingValue(value);
          }
        case _Delete():
          final client = _client;
          if (client == null) break;
          await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
            SystemChannels.textInput.name,
            SystemChannels.textInput.codec.encodeMethodCall(
              MethodCall('TextInputClient.performSelectors', [
                client,
                ['deleteBackward:'],
              ]),
            ),
            (_) {},
          );
          // The app applies it a turn later.
          await tester.pump(Duration.zero);
        case _Question(:final answer):
          answer.complete(null);
          await tester.pump();
      }
    }
  }

  Future<void> _type(_Type task) async {
    if (!hasClient) return;
    if (task.key == LogicalKeyboardKey.enter) {
      // An input method commits what it marks before the platform acts on Return.
      final value = task.types?.call(this);
      if (value != null) {
        _take(value);
        tester.testTextInput.updateEditingValue(value);
      }
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      return;
    }
    if (task.typesEach != null) {
      for (final value in task.typesEach!(this)) {
        _take(value);
        tester.testTextInput.updateEditingValue(value);
      }
      return;
    }
    if (task.types != null) {
      final value = task.types!(this);
      if (value == null) return;
      _take(value);
      tester.testTextInput.updateEditingValue(value);
      return;
    }
    final value = commit(task.character ?? '');
    _take(value);
    tester.testTextInput.updateEditingValue(value);
  }

  void _take(TextEditingValue value) {
    text = value.text;
    caret = value.selection.isValid
        ? value.selection.extentOffset
        : text.length;
    marked = value.composing;
  }

  /// The buffer with [word] marked at the caret, in place of what was marked.
  TextEditingValue compose(String word) {
    final start = marked.isCollapsed ? caret : marked.start;
    final before = '${text.substring(0, start)}$word';
    return TextEditingValue(
      text: '$before$_after',
      selection: TextSelection.collapsed(offset: before.length),
      composing: TextRange(start: start, end: before.length),
    );
  }

  /// The buffer with [word] committed at the caret, in place of what was marked.
  TextEditingValue commit(String word) {
    final start = marked.isCollapsed ? caret : marked.start;
    final before = '${text.substring(0, start)}$word';
    return TextEditingValue(
      text: '$before$_after',
      selection: TextSelection.collapsed(offset: before.length),
    );
  }

  /// The buffer with the last [count] signs before the caret replaced by [by]: Telex reshaping a
  /// word. A delete past the buffer's start deletes what there is, as GTK's does.
  TextEditingValue reshape(int count, String by) {
    final cut = count < caret ? caret - count : 0;
    final before = '${text.substring(0, cut)}$by';
    return TextEditingValue(
      text: '$before$_after',
      selection: TextSelection.collapsed(offset: before.length),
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

enum WordOnFocusOut { commit, clear, keep }

class _Taken {
  _Taken(this.key, this.character, this.types, this.typesEach);
  final LogicalKeyboardKey key;
  final String? character;
  final TextEditingValue? Function(EngineInput platform)? types;
  final List<TextEditingValue> Function(EngineInput platform)? typesEach;
}

class _FocusOut {}

class _Set {
  _Set(this.text, this.caret);
  final String text;
  final int caret;
}

class _Client {
  _Client(this.handler, this.message, this.set, this.id);
  final Future<ByteData?>? Function(ByteData? message)? handler;
  final ByteData? message;
  final bool set;
  final int? id;
}

class _Delete {}

class _Question {
  _Question(this.answer);
  final Completer<ByteData?> answer;
}
