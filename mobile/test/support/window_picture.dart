import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import 'real_fonts.dart';

/// Where a test that can also write what it draws puts its pictures: the folder in HARNESS_PHONE_PICTURES, or none.
final phonePictures = Platform.environment['HARNESS_PHONE_PICTURES'];

/// Real faces while pictures are taken, so they show words and not Ahem's boxes; nothing otherwise, so the test
/// measures what every other run measures.
Future<void> loadPictureFonts(WidgetTester tester) async {
  if (phonePictures == null) return;
  await tester.runAsync(loadRealFonts);
}

/// Writes the whole screen as it is now to `<phonePictures>/<name>.png`. Does nothing without [phonePictures].
Future<void> takePicture(WidgetTester tester, String name) async {
  final dir = phonePictures;
  if (dir == null) return;
  final view = tester.binding.renderViews.first;
  // The view's layer is in physical pixels already: its bounds are the logical size times the display's ratio.
  final ratio = view.configuration.devicePixelRatio;
  await tester.runAsync(() async {
    final image = await (view.debugLayer! as OffsetLayer).toImage(
      Offset.zero & (view.size * ratio),
    );
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    await Directory(dir).create(recursive: true);
    await File('$dir/$name.png').writeAsBytes(png!.buffer.asUint8List());
    image.dispose();
  });
}
