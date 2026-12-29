/// A Settings row's value takes all the width its title leaves, the title whole first (#6278): one rule for every row.
library;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/settings_row.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';

void main() {
  Future<void> row(WidgetTester tester, String title, String value) async {
    setPhone(tester, smallPhone);
    await tester.pumpWidget(
      phoneApp(
        Scaffold(
          body: SettingsGroup(
            children: [SettingsRow(title: title, value: value, onTap: () {})],
          ),
        ),
      ),
    );
    await tester.pump();
  }

  RenderParagraph paragraph(WidgetTester tester, String text) =>
      tester.renderObject(find.text(text));

  testWidgets('a long value ends in an ellipsis at the row’s end, its title '
      'whole', (tester) async {
    await tester.runAsync(loadRealFonts);
    final long = 'resets in 3h 11m · ' * 4;
    await row(tester, 'Version', long);
    expect(paragraph(tester, 'Version').didExceedMaxLines, isFalse);
    expect(paragraph(tester, long).didExceedMaxLines, isTrue);
    expect(
      tester.getRect(find.text(long)).right,
      lessThanOrEqualTo(tester.getRect(find.byType(SettingsRow)).right),
    );
  });

  testWidgets('a value wider than half the row is whole where the title leaves '
      'it room', (tester) async {
    await tester.runAsync(loadRealFonts);
    await row(tester, 'Accounts', 'Limited · resets in 3h 11m');
    expect(
      paragraph(tester, 'Limited · resets in 3h 11m').didExceedMaxLines,
      isFalse,
    );
  });

  testWidgets('a long title stays whole before its value', (tester) async {
    await tester.runAsync(loadRealFonts);
    const title = 'Sign in a computer nearby';
    await row(tester, title, 'Limited · resets in 3h 11m');
    expect(paragraph(tester, title).didExceedMaxLines, isFalse);
  });
}
