import 'package:file_selector/file_selector.dart' show XFile;
import 'package:flutter/foundation.dart' show Uint8List;

import 'package:harness_mobile/state/sent_messages.dart' show Attached;
import 'package:harness_mobile/terminal/image_transcode.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'terminal_file_send.dart';

/// [bytes] as the PNG that a terminal takes; null for what cannot go, and [report] hears why.
Future<Uint8List?> pngToSend(
  Uint8List bytes,
  void Function(String message) report,
) async {
  switch (await transcodeToPng(bytes)) {
    case ImageTranscodeUnreadable():
      report("That file isn't an image this phone can read.");
    case ImageTranscodeTooLarge():
      report('That image is too large to send, even scaled down.');
    case ImageTranscodeOk(:final pngBytes):
      return pngBytes;
  }
  return null;
}

/// Puts what stands at [path] into the prompt of [session], once its turn has come in the message box: it is read, and a
/// picture made a PNG, only now, so that no more than one is held.
Future<UploadEnd> pasteAttached(
  Attached what, {
  required String path,
  required String name,
  required Future<TerminalSession?> Function() session,
  required void Function(String message) report,
}) async {
  final file = XFile(path);
  if (what == Attached.file) {
    final bytes = await readFileToSend(file, report);
    if (bytes == null) return UploadEnd.notSent;
    return await (await session())?.pasteFile(name, bytes) ?? UploadEnd.notSent;
  }
  final Uint8List bytes;
  try {
    bytes = await file.readAsBytes();
  } catch (_) {
    report('Could not read $name');
    return UploadEnd.notSent;
  }
  final png = await pngToSend(bytes, report);
  if (png == null) return UploadEnd.notSent;
  return await (await session())?.pasteImage(png) ?? UploadEnd.notSent;
}
