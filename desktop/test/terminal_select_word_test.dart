import 'package:flutter_test/flutter_test.dart';

import 'support/terminal_pane_gestures.dart';

/// A double-click in a Desktop terminal pane takes a whole path, link or
/// `file:line` (#6035, point 1), and copy on select copies it.
void main() {
  final clipboard = useFakeClipboard();

  testWidgets('a double-click copies a whole path', (tester) async {
    const output = 'open src/app/main.ts, then';
    await openPane(tester, output);
    await clickTimes(tester, cellCenter(tester, output.indexOf('main'), 0), 2);
    expect(clipboard.text, 'src/app/main.ts');
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a double-click on a wrapped path takes both rows', (
    tester,
  ) async {
    final session = await openPane(tester, '');
    final width = session.terminal.viewWidth;
    // Longer than a row, so the pane wraps it onto row 2.
    final path = '/very/${'long' * (width ~/ 4)}/main.ts';
    session.terminal.write('first\r\nsee $path ok');
    await tester.pump();
    await clickTimes(tester, cellCenter(tester, 2, 2), 2);
    expect(clipboard.text, path);
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);
}
