import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:xterm/xterm.dart';

import 'support/terminal_pane_gestures.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show input, liveSession, mount;

/// A Shift-click extends the selection to the clicked cell, also after
/// scrolling away, and copies it (#6035, point 7).
void main() {
  final clipboard = useFakeClipboard();

  Future<void> shiftClick(WidgetTester tester, Offset at) async {
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.tapAt(at, kind: PointerDeviceKind.mouse);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
  }

  String? selected(WidgetTester tester, Terminal terminal) {
    final selection = paneController(tester).selection;
    return selection == null ? null : terminal.buffer.getText(selection);
  }

  testWidgets(
    'a Shift-click extends the selection, copies it and shows Copied',
    (tester) async {
      final session = await openPane(
        tester,
        'first line\r\nsecond\r\nhello world',
      );
      await dragMouse(
        tester,
        cellCenter(tester, 6, 2),
        cellCenter(tester, 10, 2),
      );
      expect(clipboard.text, 'world');
      // Let the drag's chip go, so the chip below is the extension's.
      await tester.pump(const Duration(seconds: 1));
      expect(find.text('Copied'), findsNothing);

      await shiftClick(tester, cellCenter(tester, 2, 0));
      expect(
        selected(tester, session.terminal),
        'rst line\nsecond\nhello world',
      );
      expect(clipboard.text, 'rst line\nsecond\nhello world');
      expect(find.text('Copied'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
    },
    variant: desktops,
  );

  testWidgets('a Shift-click extends also after scrolling away', (
    tester,
  ) async {
    final session = await openPane(
      tester,
      List.generate(100, (i) => 'row $i').join('\r\n'),
    );
    await dragMouse(
      tester,
      cellCenter(tester, 0, 99),
      cellCenter(tester, 5, 99),
    );
    expect(clipboard.text, 'row 99');

    final render = tester
        .state<TerminalViewState>(find.byType(TerminalView))
        .renderTerminal;
    final middle = tester.getCenter(find.byType(TerminalView));
    final pointer = TestPointer(2, PointerDeviceKind.mouse);
    await tester.sendEventToBinding(pointer.hover(middle));
    await tester.sendEventToBinding(
      pointer.scroll(Offset(0, -50 * render.cellSize.height)),
    );
    await tester.pump();
    final row = render.getCellOffset(render.globalToLocal(middle)).y;
    // Row 99 is out of sight.
    expect(row, lessThan(99 - session.terminal.viewHeight));

    await shiftClick(tester, cellCenter(tester, 0, row));
    final expected = List.generate(
      100 - row,
      (i) => 'row ${row + i}',
    ).join('\n');
    expect(selected(tester, session.terminal), expected);
    expect(clipboard.text, expected);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a Shift-click before a double-clicked word keeps the word', (
    tester,
  ) async {
    final session = await openPane(tester, 'say hello world now');
    await clickTimes(tester, cellCenter(tester, 12, 0), 2);
    expect(clipboard.text, 'world');

    await shiftClick(tester, cellCenter(tester, 0, 0));
    expect(selected(tester, session.terminal), 'say hello world');
    expect(clipboard.text, 'say hello world');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a Shift-click inside shrinks from the nearer end', (
    tester,
  ) async {
    final session = await openPane(tester, 'abcdefghij');
    await dragMouse(tester, cellCenter(tester, 1, 0), cellCenter(tester, 8, 0));
    expect(clipboard.text, 'bcdefghi');

    // Nearer the last letter: the first stays.
    await shiftClick(tester, cellCenter(tester, 6, 0));
    expect(selected(tester, session.terminal), 'bcdefg');
    expect(clipboard.text, 'bcdefg');
    // Nearer the first letter: the last stays.
    await shiftClick(tester, cellCenter(tester, 2, 0));
    expect(selected(tester, session.terminal), 'cdefg');
    expect(clipboard.text, 'cdefg');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a Shift-click with nothing selected is a click', (tester) async {
    await openPane(tester, 'hello world');
    await shiftClick(tester, cellCenter(tester, 7, 0));
    expect(paneController(tester).selection, isNull);
    expect(clipboard.text, 'before');
    expect(find.text('Copied'), findsNothing);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets(
    'a Shift-click in a program that tracks the mouse extends and reports nothing',
    (tester) async {
      final app = createApp();
      addTearDown(app.dispose);
      final frames = <TerminalBinaryFrame>[];
      final session = liveSession('a0', frames);
      addTearDown(session.dispose);
      await mount(tester, app, session);
      session.terminal.write('hello world\x1b[?1000h');
      await tester.pump();
      final buffer = session.terminal.buffer;
      paneController(tester)
          .setSelection(buffer.createAnchor(6, 0), buffer.createAnchor(11, 0));
      await tester.pump();
      frames.clear();

      await shiftClick(tester, cellCenter(tester, 0, 0));
      expect(input(frames), isEmpty);
      expect(selected(tester, session.terminal), 'hello world');
      expect(clipboard.text, 'hello world');
      await tester.pump(const Duration(seconds: 1));
    },
    variant: desktops,
  );

  testWidgets('a Shift-click is no part of a triple-click', (tester) async {
    final session = await openPane(tester, 'hello world');
    final at = cellCenter(tester, 7, 0);
    await clickTimes(tester, at, 2);
    expect(clipboard.text, 'world');

    // Inside the word, nearer its first letter: the last stays. No line.
    await shiftClick(tester, at);
    expect(selected(tester, session.terminal), 'orld');
    expect(clipboard.text, 'orld');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);
}
