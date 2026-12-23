import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/terminal_pane_gestures.dart';

/// A mouse drag takes both end letters whichever way it goes, and a wide
/// letter at either end whole (#6035, point 3).
void main() {
  group('a bare terminal view', () {
    late Terminal terminal;
    late TerminalController controller;
    late GlobalKey<TerminalViewState> view;

    Future<void> show(WidgetTester tester, String output) async {
      terminal = Terminal()..write(output);
      controller = TerminalController();
      addTearDown(controller.dispose);
      view = GlobalKey<TerminalViewState>();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalView(terminal, key: view, controller: controller),
          ),
        ),
      );
    }

    Offset cell(int x, int y) {
      final render = view.currentState!.renderTerminal;
      return render.localToGlobal(
        render.getOffset(CellOffset(x, y)) +
            Offset(render.cellSize.width / 2, render.cellSize.height / 2),
      );
    }

    /// A mouse press on cell [from], moves through [through], and a release
    /// on the last of them.
    Future<String> drag(
      WidgetTester tester,
      (int, int) from,
      List<(int, int)> through,
    ) async {
      final gesture = await tester.startGesture(
        cell(from.$1, from.$2),
        kind: PointerDeviceKind.mouse,
      );
      for (final (x, y) in through) {
        await gesture.moveTo(cell(x, y));
      }
      await gesture.up();
      await tester.pump(const Duration(milliseconds: 350));
      return terminal.buffer.getText(controller.selection!);
    }

    const rows = 'abcdefghij\r\nklmnopqrst\r\nuvwxyz0123';

    testWidgets('a drag down and left takes both end letters', (tester) async {
      await show(tester, rows);
      expect(
        await drag(tester, (5, 0), [(4, 1), (2, 2)]),
        'fghij\nklmnopqrst\nuvw',
      );
    });

    testWidgets('a drag down and right takes both end letters', (tester) async {
      await show(tester, rows);
      expect(
        await drag(tester, (2, 0), [(4, 1), (5, 2)]),
        'cdefghij\nklmnopqrst\nuvwxyz',
      );
    });

    testWidgets('a drag up and right takes both end letters', (tester) async {
      await show(tester, rows);
      expect(
        await drag(tester, (2, 2), [(4, 1), (7, 0)]),
        'hij\nklmnopqrst\nuvw',
      );
    });

    testWidgets('a drag up and left takes both end letters', (tester) async {
      await show(tester, rows);
      expect(
        await drag(tester, (5, 2), [(4, 1), (2, 0)]),
        'cdefghij\nklmnopqrst\nuvwxyz',
      );
    });

    testWidgets('a drag along one row takes both end letters either way', (
      tester,
    ) async {
      await show(tester, rows);
      expect(await drag(tester, (7, 0), [(5, 0), (2, 0)]), 'cdefgh');
      expect(await drag(tester, (2, 0), [(5, 0), (7, 0)]), 'cdefgh');
    });

    testWidgets('a drag back to its own cell takes that letter', (
      tester,
    ) async {
      await show(tester, rows);
      expect(await drag(tester, (3, 0), [(6, 0), (3, 0)]), 'd');
    });

    testWidgets('a wide letter at either end of a drag is taken whole', (
      tester,
    ) async {
      // a b 界 界 c d: the wide letter fills cells 2 and 3.
      await show(tester, 'ab界cd');
      // Ending on its first half.
      expect(await drag(tester, (0, 0), [(1, 0), (2, 0)]), 'ab界');
      // Ending on its second half, dragging left.
      expect(await drag(tester, (5, 0), [(4, 0), (3, 0)]), '界cd');
      // Starting on its second half, dragging right.
      expect(await drag(tester, (3, 0), [(4, 0), (5, 0)]), '界cd');
    });
  });

  group('a Desktop pane', () {
    final clipboard = useFakeClipboard();

    testWidgets('a drag down and left copies both end letters', (tester) async {
      await openPane(tester, 'abcdefghij\r\nklmnopqrst\r\nuvwxyz0123');
      await dragMouse(
        tester,
        cellCenter(tester, 5, 0),
        cellCenter(tester, 2, 2),
      );
      expect(clipboard.text, 'fghij\nklmnopqrst\nuvw');
      await tester.pump(const Duration(seconds: 1));
    }, variant: desktops);
  });
}
