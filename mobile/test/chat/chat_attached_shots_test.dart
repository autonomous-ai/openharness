/// The message box's pictures and files, for the gallery (#6162): light and dark, on the smallest iPhone and on a Pixel 7,
/// with the keyboard up. Set CHAT_ATTACHED_SHOTS to a folder to write the pictures.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/state/pending_question.dart';

import '../phone_edge/edge_fixture.dart';
import '../picture_loads.dart';
import '../support/real_fonts.dart';
import '../voice_fakes.dart';
import 'chat_attached_phone.dart';
import 'chat_fixture.dart' show setLook, smallestPhone;

final shots = Platform.environment['CHAT_ATTACHED_SHOTS'];

/// The smallest iPhone, and a Pixel 7.
const Map<String, (TargetPlatform, Phone)> _phones = {
  'iphone': (TargetPlatform.iOS, smallestPhone),
  'android': (
    TargetPlatform.android,
    (size: Size(412, 915), top: 45, bottom: 24, keyboard: 300),
  ),
};

/// [keyboard]: up over the scene; a Send that closes it has it down.
typedef _Scene = ({
  double scale,
  bool keyboard,
  Future<void> Function(AttachPhone phone) act,
});

_Scene _scene(
  Future<void> Function(AttachPhone phone) act, {
  double scale = 1,
  bool keyboard = true,
}) => (scale: scale, keyboard: keyboard, act: act);

final Map<String, _Scene> _scenes = {
  'on-its-way': _scene((phone) async {
    await _pick(phone, 0);
    await phone.begins(1);
    await phone.type('Make the header like this one');
  }),
  'there': _scene((phone) async {
    await _there(phone, 0);
    await phone.type('Make the header like this one');
  }),
  'two-one-not-sent': _scene(_two),
  'two-one-not-sent-largest-text': _scene(_two, scale: 19 / 14),
  'nobody-can-say': _scene((phone) async {
    await _pick(phone, 0);
    await phone.begins(1);
    await phone.accepts();
    await phone.fails();
    await phone.type('Make the header like this one');
  }),
  'send-waits': _scene((phone) async {
    await _pick(phone, 0);
    await phone.begins(1);
    await phone.type('Make the header like this one');
    await phone.tapSend();
  }),
  'files': _scene(_files),
  'files-largest-text': _scene(_files, scale: 19 / 14),
  'files-from-the-first': _scene((phone) async {
    await _files(phone);
    await phone.tester.drag(phone.presses.last, const Offset(400, 0));
  }),
  'kept': _scene(_kept),
  'kept-send-waits': _scene((phone) async {
    await _kept(phone);
    await phone.tapSend();
    await phone.begins(2);
  }),
  'kept-answer-first': _scene((phone) async {
    await _kept(phone);
    phone.app.stateOf('m')!.blockedAgents['a'] = PendingQuestion(
      machineId: 'm',
      agentId: 'a',
      requestId: 'q',
      answerKey: 'q',
      prompt: 'Proceed?',
      options: const [],
      multi: false,
      since: DateTime.now(),
    );
    await phone.tapSend();
  }, keyboard: false),
  'words': _scene((phone) => phone.type('Make the header like this one')),
  'empty': _scene((phone) => phone.type('')),
};

/// One there, then the agent started again: it is kept, to go in at Send.
Future<void> _kept(AttachPhone phone) async {
  await _there(phone, 0);
  await phone.tester.pump(const Duration(seconds: 1));
  await phone.type('Make the header like this one');
  phone.app.sentMessages.engineGone('m', 'a');
  await phone.tester.pump();
}

Future<void> _two(AttachPhone phone) async {
  await _there(phone, 0);
  await phone.tester.pump(const Duration(seconds: 1));
  await _pick(phone, 1);
  await phone.begins(2);
  await phone.refuses();
  await phone.type('Make the header like these');
}

Future<void> _files(AttachPhone phone) async {
  await _there(phone, 0);
  await phone.tester.pump(const Duration(seconds: 1));
  await phone.pickFile('design-notes.md');
  await phone.begins(2);
  await phone.refuses();
  await phone.pickFile('server-log-of-last-night-with-the-long-name.txt');
  await phone.begins(3);
  await phone.type('Make the header like this one');
}

late final List<Uint8List> _photos;

Future<void> _pick(AttachPhone phone, int photo) =>
    phone.pickPicture('photo-$photo.png', _photos[photo]);

Future<void> _there(AttachPhone phone, int photo) async {
  await _pick(phone, photo);
  await phone.begins(1);
  await phone.accepts();
  await phone.pastes();
}

/// Hills under a [sky], so that what is a picture looks like one.
Future<Uint8List> _photo(List<Color> sky, Color hills) async {
  final recorder = ui.PictureRecorder();
  const size = Size(400, 300);
  Canvas(recorder)
    ..drawRect(
      Offset.zero & size,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: sky,
        ).createShader(Offset.zero & size),
    )
    ..drawCircle(const Offset(250, 90), 34, Paint()..color = Colors.white70)
    ..drawOval(const Rect.fromLTWH(-120, 180, 420, 320), Paint()..color = hills)
    ..drawOval(
      const Rect.fromLTWH(140, 210, 420, 320),
      Paint()..color = Color.lerp(hills, Colors.black, 0.25)!,
    );
  final image = await recorder.endRecording().toImage(400, 300);
  final png = await image.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  return png!.buffer.asUint8List();
}

final _boundary = GlobalKey();

Future<void> _write(WidgetTester tester, String name) =>
    tester.runAsync(() async {
      final image =
          await (_boundary.currentContext!.findRenderObject()!
                  as RenderRepaintBoundary)
              .toImage(pixelRatio: 3);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      await Directory(shots!).create(recursive: true);
      await File('$shots/$name.png').writeAsBytes(png!.buffer.asUint8List());
      image.dispose();
    });

void main() {
  setUpAll(() async {
    if (shots == null) return;
    await loadRealFonts();
    // The icons too.
    final manifest =
        jsonDecode(await rootBundle.loadString('FontManifest.json')) as List;
    for (final entry in manifest.cast<Map<String, dynamic>>()) {
      final loader = FontLoader(entry['family'] as String);
      for (final font in (entry['fonts'] as List).cast<Map>()) {
        loader.addFont(rootBundle.load(font['asset'] as String));
      }
      await loader.load();
    }
    _photos = [
      await _photo(const [
        Color(0xFF3E6FB6),
        Color(0xFFF4C79A),
      ], const Color(0xFF3F6B4A)),
      await _photo(const [
        Color(0xFF6A4C93),
        Color(0xFFF2A07B),
      ], const Color(0xFF7A4B3A)),
    ];
  });
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  for (final MapEntry(key: on, value: (system, size)) in _phones.entries) {
    for (final brightness in Brightness.values) {
      for (final MapEntry(key: name, value: scene) in _scenes.entries) {
        testWidgets(
          '$name, ${brightness.name}, $on',
          (tester) async {
            setLook(brightness);
            final phone = AttachPhone(
              tester,
              size: size,
              brightness: brightness,
              wrap: (app) => RepaintBoundary(key: _boundary, child: app),
            );
            await phone.open();
            await scene.act(phone);
            phone.textScale = scene.scale;
            await phone.show('a');
            if (scene.keyboard) raiseKeyboard(tester);
            await frames(tester);
            await picturesLoaded(tester);
            // Send's spinner begins as a dot.
            await tester.pump(const Duration(milliseconds: 350));
            await _write(tester, '$name-${brightness.name}-$on');
            if (scene.keyboard) lowerKeyboard(tester);
            await phone.close();
          },
          skip: shots == null,
          variant: TargetPlatformVariant.only(system),
        );
      }
    }
  }
}
