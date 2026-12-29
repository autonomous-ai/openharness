import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/chat_attachments.dart';
import 'package:harness_mobile/state/sent_messages.dart' show Attached;
import 'package:harness_mobile/terminal/terminal_session.dart';

/// A terminal that records each picture and file put in its prompt, with whether it is the app's own put (#6217).
class _Recording extends TerminalSession {
  _Recording()
    : super(
        machineId: 'box',
        agentId: 'a1',
        agentName: 'Weather',
        engineId: 'claude',
        send: (_, _) async => true,
        sendBinary: (_) async => true,
        marksPutsAvailable: () => true,
      );

  final puts = <String>[];

  @override
  Future<UploadEnd> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    puts.add('file:$filename${app ? ':app' : ''}');
    return UploadEnd.pasted;
  }

  @override
  Future<bool> appPaste(String text) async {
    puts.add('appPaste:$text');
    return true;
  }

  @override
  Future<UploadEnd> pasteImage(Uint8List pngBytes, {bool app = false}) async {
    puts.add('picture${app ? ':app' : ''}');
    return UploadEnd.pasted;
  }
}

Future<Uint8List> _png() async {
  final recorder = ui.PictureRecorder();
  ui.Canvas(recorder).drawPaint(ui.Paint());
  final image = await recorder.endRecording().toImage(2, 2);
  final data = await image.toByteData(format: ui.ImageByteFormat.png);
  return data!.buffer.asUint8List();
}

void main() {
  late Directory dir;
  setUp(() async => dir = await Directory.systemTemp.createTemp('attached'));
  tearDown(() => dir.delete(recursive: true));

  // What the message box puts in the prompt goes with the message after it: the computer must not hold the message
  // behind it as someone else's draft.
  test(
    'a picture and a file from the message box are the app\'s own puts',
    () async {
      final session = _Recording();
      final reports = <String>[];
      final file = File('${dir.path}/notes.txt')..writeAsStringSync('notes');
      final picture = File('${dir.path}/photo.png')
        ..writeAsBytesSync(await _png());

      for (final (what, path, name) in [
        (Attached.file, file.path, 'notes.txt'),
        (Attached.picture, picture.path, 'photo.png'),
      ]) {
        expect(
          await pasteAttached(
            what,
            path: path,
            name: name,
            onTerminal: (paste) => paste(session),
            report: reports.add,
          ),
          UploadEnd.pasted,
        );
      }

      expect(reports, isEmpty);
      expect(session.puts, ['file:notes.txt:app', 'appPaste: ', 'picture:app']);
    },
  );
}
