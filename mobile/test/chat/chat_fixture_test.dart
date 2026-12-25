import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/real_fonts.dart';
import 'chat_fixture.dart';

/// On white, the lightest grey that can be read, 4.54 to 1, and the one next to it, 4.48 to 1.
const _plain = {'plain': Color(0xFF767676)};
const _faint = {'faint': Color(0xFF777777)};
const _white = Color(0xFFFFFFFF);
const _grey = Color(0xFFCCCCCC);

/// What [expectReadable] has against [words], each drawn in its color on [ground]: null when all can be read.
/// At this size the strokes of a Mac's real font are under half a point wide, so no pixel of a point is all letter.
Future<String?> _against(
  WidgetTester tester,
  Map<String, Color> words, {
  required String font,
  Color ground = _white,
  double scale = 1,
}) async {
  await tester.pumpWidget(
    Directionality(
      textDirection: TextDirection.ltr,
      child: ColoredBox(
        color: ground,
        child: Center(
          child: Transform.scale(
            scale: scale,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              spacing: 20,
              children: [
                for (final MapEntry(key: text, value: color) in words.entries)
                  Text(
                    text,
                    style: TextStyle(
                      color: color,
                      fontFamily: font,
                      fontSize: 10,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
  try {
    await expectReadable(tester, find.byType(Text));
    return null;
  } on TestFailure catch (failure) {
    return '$failure';
  }
}

void main() {
  setUpAll(loadRealFonts);

  const fonts = {'the test font': 'FlutterTest', 'a real font': 'Menlo'};
  for (final MapEntry(key: name, value: font) in fonts.entries) {
    testWidgets('reads words in $name by their own color', (tester) async {
      expect(await _against(tester, _plain, font: font), isNull);
      final onWhite = await _against(tester, _faint, font: font);
      expect(onWhite, allOf(contains('"faint"'), contains('4.48')));
      final onGrey = await _against(tester, _faint, font: font, ground: _grey);
      expect(onGrey, allOf(contains('"faint"'), contains('2.79')));
    });
  }

  testWidgets('names only the words that cannot be read', (tester) async {
    const words = {..._plain, ..._faint};
    final against = await _against(tester, words, font: 'Menlo', scale: 2);
    expect(against, allOf(contains('"faint"'), isNot(contains('"plain"'))));
  });
}
