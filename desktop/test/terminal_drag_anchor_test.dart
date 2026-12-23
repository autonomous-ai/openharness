import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/terminal_pane_gestures.dart';

/// The start of a drag, or of a long press, stays on its text while output
/// scrolls the pane under it (#6035, point 4).
void main() {
  /// [count] numbered rows from [first], each named [name]; no newline after
  /// the last, so the cursor stays on it.
  String rows(String name, int count, {int first = 0}) =>
      [for (var i = first; i < first + count; i++) '$name $i'].join('\r\n');

  group('a bare terminal view', () {
    late Terminal terminal;
    late TerminalController controller;
    late GlobalKey<TerminalViewState> view;

    Future<void> show(WidgetTester tester, Terminal shown) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalView(shown, key: view, controller: controller),
          ),
        ),
      );
    }

    Future<void> open(
      WidgetTester tester,
      String output, {
      int maxLines = 1000,
    }) async {
      terminal = Terminal(maxLines: maxLines);
      controller = TerminalController();
      addTearDown(controller.dispose);
      view = GlobalKey<TerminalViewState>();
      await show(tester, terminal);
      // Written at the view's size: a full scrollback is not resized under
      // the test.
      terminal.write(output);
      await tester.pump();
    }

    Offset cell(int x, int y) {
      final render = view.currentState!.renderTerminal;
      return render.localToGlobal(
        render.getOffset(CellOffset(x, y)) +
            Offset(render.cellSize.width / 2, render.cellSize.height / 2),
      );
    }

    String selected() => terminal.buffer.getText(controller.selection!);

    /// A mouse press on [from], moved past the drag slop within its cell.
    Future<TestGesture> startDrag(WidgetTester tester, Offset from) async {
      final gesture = await tester.startGesture(
        from,
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(from + const Offset(3, 0));
      return gesture;
    }

    testWidgets("output that scrolls the pane does not move a drag's start", (
      tester,
    ) async {
      await open(tester, rows('row', 100));
      // Where row 102 will be once 5 rows of output follow.
      final end = cell(4, 97);
      final gesture = await startDrag(tester, cell(0, 97));
      terminal.write('\r\n${rows('new', 5)}');
      await tester.pump();
      await gesture.moveTo(end);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
      expect(selected(), 'row 97\nrow 98\nrow 99\nnew 0\nnew 1\nnew 2');
    });

    testWidgets('rows dropped from a full scrollback do not move it', (
      tester,
    ) async {
      // The buffer keeps rows 30-79.
      await open(tester, rows('row', 80), maxLines: 50);
      final end = cell(4, 47);
      final gesture = await startDrag(tester, cell(0, 47));
      // Rows 30-39 leave the buffer: row 77 is now at 37.
      terminal.write('\r\n${rows('new', 10)}');
      await tester.pump();
      await gesture.moveTo(end);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
      expect(selected(), startsWith('row 77\n'));
      expect(selected(), endsWith('\nnew 7'));
    });

    testWidgets('a long press keeps its first word', (tester) async {
      await open(tester, rows('row', 100));
      final end = cell(4, 97);
      final gesture = await tester.startGesture(
        cell(0, 97),
        kind: PointerDeviceKind.touch,
      );
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
      expect(selected(), 'row');
      terminal.write('\r\n${rows('new', 5)}');
      await tester.pump();
      await gesture.moveTo(end);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
      expect(selected(), 'row 97\nrow 98\nrow 99\nnew 0\nnew 1\nnew 2');
    });

    testWidgets('a drag whose terminal was replaced selects nothing more', (
      tester,
    ) async {
      await open(tester, rows('row', 100));
      final gesture = await startDrag(tester, cell(0, 97));
      // A keyframe brings a new emulator mid-drag.
      await show(tester, Terminal()..write(rows('new', 100)));
      var changes = 0;
      controller.addListener(() => changes++);
      await gesture.moveTo(cell(5, 90));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
      expect(changes, 0);
    });

    testWidgets('a finished drag or long press keeps nothing of its text', (
      tester,
    ) async {
      await open(tester, rows('row', 100));
      // A start kept past its gesture holds its row, and the row holds its
      // whole buffer: a terminal a keyframe replaced stays in memory.
      bool held() =>
          terminal.buffer.lines.toList().any((line) => line.anchors.isNotEmpty);
      expect(held(), isFalse);

      final drag = await startDrag(tester, cell(0, 97));
      await drag.moveTo(cell(4, 98));
      await drag.up();
      await tester.pump(kDoubleTapTimeout);
      controller.clearSelection();
      expect(held(), isFalse);

      final press = await tester.startGesture(
        cell(0, 97),
        kind: PointerDeviceKind.touch,
      );
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
      await press.moveTo(cell(4, 98));
      await press.up();
      await tester.pump(kDoubleTapTimeout);
      controller.clearSelection();
      expect(held(), isFalse);

      // The system can take a touch away mid-press.
      final cancelled = await tester.startGesture(
        cell(0, 97),
        kind: PointerDeviceKind.touch,
      );
      await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
      await cancelled.cancel();
      await tester.pump(kDoubleTapTimeout);
      controller.clearSelection();
      expect(held(), isFalse);
    });

    testWidgets('a drag whose start left a full scrollback selects nothing '
        'more', (tester) async {
      await open(tester, rows('row', 80), maxLines: 50);
      final gesture = await startDrag(tester, cell(0, 47));
      // Its row leaves the buffer.
      terminal.write('\r\n${rows('new', 60)}');
      await tester.pump();
      var changes = 0;
      controller.addListener(() => changes++);
      await gesture.moveTo(cell(5, 40));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
      expect(changes, 0);
    });
  });

  group('a Desktop pane', () {
    final clipboard = useFakeClipboard();

    testWidgets('a drag whose pane scrolled under it still copies', (
      tester,
    ) async {
      final session = await openPane(tester, rows('row', 100));
      final press = cellCenter(tester, 1, 97);
      final gesture = await tester.startGesture(
        press,
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(press + const Offset(3, 0));
      session.terminal.write('\r\n${rows('new', 3)}');
      await tester.pump();
      // Released where it was pressed: on screen that is now row 100.
      await gesture.moveTo(press);
      await gesture.up();
      await tester.pump();
      expect(clipboard.text, 'ow 97\nrow 98\nrow 99\nne');
      expect(find.text('Copied'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
    }, variant: desktops);
  });
}
