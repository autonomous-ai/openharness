import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'native_clipboard.dart';

/// Answers Flutter's own questions about the clipboard on macOS: whether it holds text, which every text field asks
/// each time the app comes to the front, and what the text is.
///
/// Flutter's engine answers both by reading the text on the main thread, which Dart runs on too, so an app that is
/// late to supply what it copied held Tim for as long as it took (#6256). The runner's reader never waits on main.
/// Every other message passes through untouched.
class NativeClipboardMessenger extends BinaryMessenger {
  NativeClipboardMessenger._(this._engine);

  /// [engine], with the clipboard's questions answered by the runner where Flutter's engine would hold the app.
  static BinaryMessenger over(BinaryMessenger engine) =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.macOS
      ? NativeClipboardMessenger._(engine)
      : engine;

  final BinaryMessenger _engine;

  static final _codec = SystemChannels.platform.codec;
  static final _hasStrings = _question('Clipboard.hasStrings');
  static final _getText = _question('Clipboard.getData');

  static Uint8List _question(String method) => Uint8List.sublistView(
    _codec.encodeMethodCall(MethodCall(method, Clipboard.kTextPlain)),
  );

  /// Compared as bytes: a message can carry a whole copied text, not to be decoded a second time here.
  static bool _asks(ByteData? message, Uint8List question) =>
      message != null &&
      message.lengthInBytes == question.length &&
      listEquals(Uint8List.sublistView(message), question);

  @override
  Future<ByteData?>? send(String channel, ByteData? message) {
    if (channel == SystemChannels.platform.name) {
      if (_asks(message, _hasStrings)) return _answerHasStrings();
      if (_asks(message, _getText)) return _answerGetText();
    }
    return _engine.send(channel, message);
  }

  Future<ByteData?> _answerHasStrings() async =>
      _codec.encodeSuccessEnvelope({'value': await NativeClipboard.hasText()});

  Future<ByteData?> _answerGetText() async {
    try {
      final text = await NativeClipboard.readText();
      return _codec.encodeSuccessEnvelope(text == null ? null : {'text': text});
    } on PlatformException catch (error) {
      return _codec.encodeErrorEnvelope(
        code: error.code,
        message: error.message,
      );
    }
  }

  @override
  void setMessageHandler(String channel, MessageHandler? handler) =>
      _engine.setMessageHandler(channel, handler);

  @override
  Future<void> handlePlatformMessage(
    String channel,
    ByteData? data,
    ui.PlatformMessageResponseCallback? callback,
  ) =>
      // The interface's own, for as long as it declares it.
      // ignore: deprecated_member_use
      _engine.handlePlatformMessage(channel, data, callback);
}
