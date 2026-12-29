import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// The computer's own copy of a text input buffer, for tests of what the app sets in it.
///
/// A key changes it and reports the whole of it. What the app sets reaches it only at [hear], as
/// a message that may still be on its way: until then the platform types on the buffer it had,
/// and holds back its answers to anything the app asked after that set, as a platform answers
/// its messages in order.
class InputPlatform {
  InputPlatform(this.tester) {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.allMessagesHandler = (channel, handler, message) {
      if (channel == SystemChannels.textInput.name && message != null) {
        final call = SystemChannels.textInput.codec.decodeMethodCall(message);
        if (call.method == 'TextInput.setEditingState') _unheard++;
        if (_unheard > 0 && !_known.contains(call.method)) {
          // A question after a set it has not taken yet: answered once it has.
          final answer = Completer<ByteData?>();
          _held.add(answer);
          return answer.future;
        }
      }
      return handler == null ? null : handler(message);
    };
    addTearDown(() {
      messenger.allMessagesHandler = null;
      for (final answer in _held) {
        answer.complete(null);
      }
    });
    _heard = _setCalls.length;
  }

  final WidgetTester tester;
  String _text = '';
  int _heard = 0;
  int _unheard = 0;
  int _marked = 0;
  final _held = <Completer<ByteData?>>[];

  /// What the test platform knows: anything else is the app's own question.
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

  /// How many times the app has set the buffer.
  int get sets => _setCalls.length;

  List<MethodCall> get _setCalls => tester.testTextInput.log
      .where((call) => call.method == 'TextInput.setEditingState')
      .toList();

  /// The platform takes everything the app has set, and answers what it asked after.
  Future<void> hear() async {
    final calls = _setCalls;
    for (final call in calls.skip(_heard)) {
      _text = (call.arguments as Map)['text'] as String;
      _marked = 0;
    }
    _heard = calls.length;
    _unheard = 0;
    final answers = List.of(_held);
    _held.clear();
    for (final answer in answers) {
      answer.complete(null);
    }
    await tester.pump();
  }

  Future<void> replace(
    String text, {
    bool hearFirst = true,
    TextRange composing = TextRange.empty,
  }) async {
    if (hearFirst) await hear();
    _text = text;
    tester.testTextInput.updateEditingValue(
      TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: text.length),
        composing: composing,
      ),
    );
    await tester.pump();
  }

  Future<void> key(String letter, {bool hearFirst = true}) async {
    if (hearFirst) await hear();
    await replace('$_text$letter', hearFirst: false);
  }

  Future<void> type(String letters, {bool hearFirst = true}) async {
    for (final letter in letters.split('')) {
      await key(letter, hearFirst: hearFirst);
    }
  }

  /// The input method marks [marked] after what the buffer holds, in place of what it marked.
  Future<void> compose(String marked, {bool hearFirst = true}) async {
    if (hearFirst) await hear();
    final start = _text.length - _marked;
    await replace(
      '${_text.substring(0, start)}$marked',
      hearFirst: false,
      composing: TextRange(start: start, end: start + marked.length),
    );
    _marked = marked.length;
  }

  /// The input method commits [committed] in place of what it marked.
  Future<void> commit(String committed, {bool hearFirst = true}) async {
    if (hearFirst) await hear();
    final start = _text.length - _marked;
    _marked = 0;
    await replace('${_text.substring(0, start)}$committed', hearFirst: false);
  }
}

/// What a prompt holds after [sent]: 0x7f takes back the letter before it.
String typedLine(Iterable<String> sent) {
  final out = <int>[];
  for (final rune in sent.join().runes) {
    if (rune == 0x7f) {
      if (out.isNotEmpty) out.removeLast();
    } else {
      out.add(rune);
    }
  }
  return String.fromCharCodes(out);
}
