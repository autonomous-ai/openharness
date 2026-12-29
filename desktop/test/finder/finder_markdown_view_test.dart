import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/finder/widgets/finder_pane_panel.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;

import 'fakes.dart';

void main() {
  /// Opens README.md holding [middle] between two usual paragraphs, by a
  /// click on its row.
  Future<void> open(WidgetTester tester, String middle) async {
    final files = FakeFinderFiles();
    files.texts[fakePath('README.md')] =
        'Words before.\n\n$middle\n\nWords after.\n';
    tester.view.physicalSize = const Size(1200, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Builder(
          builder: (context) {
            grid.AppTheme.brightness.value = Theme.of(context).brightness;
            return grid.BrightnessScope(
              child: Scaffold(
                body: FinderPanePanel(
                  root: fakePath(),
                  files: files,
                  git: FakeFinderGit(),
                  onFixedWidth: (_) {},
                ),
              ),
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('README.md'));
    await tester.pumpAndSettle();
  }

  // The Markdown package threw on both of these (#6174).
  testWidgets('a footnote that holds a list is drawn', (tester) async {
    await open(
      tester,
      'Use the flag[^1].\n\n[^1]: Either:\n\n    - one\n    - two',
    );
    expect(tester.takeException(), isNull);
    expect(find.text('Words before.'), findsOneWidget);
    expect(find.text('one'), findsOneWidget);
    expect(find.textContaining('two'), findsOneWidget);
    expect(find.text('Words after.'), findsOneWidget);
  });

  testWidgets('a table row with more cells than its rule is drawn', (
    tester,
  ) async {
    await open(
      tester,
      '[#12](https://example.com/12) | Open | Notes\n--- | ---',
    );
    expect(tester.takeException(), isNull);
    expect(find.text('Words before.'), findsOneWidget);
    expect(find.textContaining('Open'), findsOneWidget);
    expect(find.text('Words after.'), findsOneWidget);
  });
}
