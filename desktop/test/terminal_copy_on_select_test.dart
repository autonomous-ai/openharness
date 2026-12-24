import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/terminal/terminal_viewport.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'keymap_host_test.dart' show key;
import 'support/terminal_pane_gestures.dart';
import 'terminal_find_test.dart' show findField, finishFind;

/// Copy on select (#5118): a person's mouse selection in a terminal pane goes
/// to the clipboard at once, with a "Copied" chip by the pointer for a second.
/// A selection the app makes itself never does.
void main() {
  final clipboard = useFakeClipboard();

  Future<void> selectAll(WidgetTester tester) =>
      defaultTargetPlatform == TargetPlatform.macOS
      ? key(tester, LogicalKeyboardKey.keyA, cmd: true)
      : key(tester, LogicalKeyboardKey.keyA, ctrl: true, shift: true);

  testWidgets(
    'a mouse drag copies what it selects, with Copied by the pointer for 1 s',
    (tester) async {
      // Below the top, where the chip has room above the pointer.
      await openPane(tester, 'first\r\nsecond\r\nhello world');
      final end = cellCenter(tester, 4, 2);
      await dragMouse(tester, cellCenter(tester, 0, 2), end);
      expect(clipboard.text, 'hello');
      // The selection stays, as ⌘C would leave it to read.
      expect(paneController(tester).selection, isNotNull);
      final chip = find.text('Copied');
      expect(chip, findsOneWidget);
      // Above the pointer, inside the pane.
      final pane = tester.getRect(find.byType(TerminalView));
      final rect = tester.getRect(chip);
      expect(
        pane.contains(rect.topLeft) && pane.contains(rect.bottomRight),
        isTrue,
      );
      expect(rect.bottom, lessThanOrEqualTo(end.dy));
      await tester.pump(const Duration(milliseconds: 900));
      expect(chip, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 100));
      expect(chip, findsNothing);
    },
    variant: desktops,
  );

  testWidgets('a double-click copies its word', (tester) async {
    await openPane(tester, 'hello world');
    await clickTimes(tester, cellCenter(tester, 7, 0), 2);
    expect(clipboard.text, 'world');
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a triple-click copies its whole line, wrapped rows too', (
    tester,
  ) async {
    final session = await openPane(tester, '');
    final words = <String>[];
    while (words.join(' ').length < session.terminal.viewWidth + 10) {
      words.add('word${words.length}');
    }
    final line = words.join(' ');
    session.terminal.write('first\r\n$line\r\nlast');
    await tester.pump();
    // On the line's second, wrapped row.
    await clickTimes(tester, cellCenter(tester, 2, 2), 3);
    expect(clipboard.text, line);
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a drag on the third press copies what it drags, not the line', (
    tester,
  ) async {
    await openPane(tester, 'hello world');
    final at = cellCenter(tester, 7, 0);
    await clickTimes(tester, at, 2);
    expect(clipboard.text, 'world');
    // xterm takes a press that moves as a drag, however soon it comes.
    await dragMouse(tester, at, cellCenter(tester, 9, 0));
    expect(clipboard.text, 'orl');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a third click after the double-click time selects no line', (
    tester,
  ) async {
    await openPane(tester, 'hello world');
    final at = cellCenter(tester, 7, 0);
    await clickTimes(tester, at, 2);
    expect(clipboard.text, 'world');
    await tester.pump(kDoubleTapTimeout);
    await clickTimes(tester, at, 1);
    // A click of its own, which clears the word as xterm's own click does.
    expect(paneController(tester).selection, isNull);
    expect(clipboard.text, 'world');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a click that slips inside its letter copies nothing', (
    tester,
  ) async {
    await openPane(tester, 'hello world');
    final at = cellCenter(tester, 1, 0);
    // Past xterm's drag slop, so xterm selects that one letter.
    await dragMouse(tester, at, at + const Offset(3, 0));
    expect(paneController(tester).selection, isNotNull);
    expect(clipboard.text, 'before');
    expect(find.text('Copied'), findsNothing);
  }, variant: desktops);

  testWidgets('a slipped click leaves the clicks around it as xterm does', (
    tester,
  ) async {
    await openPane(tester, 'hello world');
    final at = cellCenter(tester, 7, 0);
    final slip = at + const Offset(3, 0);
    // xterm's double-click timer runs on through a drag: the clicks either
    // side of it make xterm's double, its word.
    await clickTimes(tester, at, 1);
    await dragMouse(tester, at, slip);
    await clickTimes(tester, at, 1);
    expect(clipboard.text, 'world');
    expect(find.text('Copied'), findsOneWidget);
    // A double ends xterm's run, so the click after a slip is a click of its
    // own, which clears the word: no line.
    await dragMouse(tester, at, slip);
    await clickTimes(tester, at, 1);
    expect(paneController(tester).selection, isNull);
    expect(clipboard.text, 'world');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets(
    'a lone click copies nothing, whatever selects while it is down',
    (tester) async {
      await openPane(tester, 'hello world');
      final press = await tester.startGesture(
        cellCenter(tester, 1, 0),
        kind: PointerDeviceKind.mouse,
      );
      // Held past the moment xterm takes it as a tap.
      await tester.pump(kPressTimeout);
      await selectAll(tester);
      await press.up();
      await tester.pump();
      expect(paneController(tester).selection, isNotNull);
      expect(clipboard.text, 'before');
      expect(find.text('Copied'), findsNothing);
      await tester.pump(kDoubleTapTimeout);
    },
    variant: desktops,
  );

  testWidgets(
    'select all, a selection from code, output and Find copy nothing',
    (tester) async {
      final session = await openPane(tester, 'hello world\r\n');
      await selectAll(tester);
      expect(paneController(tester).selection, isNotNull);
      final buffer = session.terminal.buffer;
      paneController(tester)
          .setSelection(buffer.createAnchor(0, 0), buffer.createAnchor(5, 0));
      session.terminal.write('more output\r\n');
      await tester.pump();
      (tester.state(find.byType(TerminalPanel)) as TerminalViewport).find(
        TerminalFindAction.open,
      );
      await tester.pump();
      await tester.enterText(findField, 'world');
      await finishFind(tester);
      expect(clipboard.text, 'before');
      expect(find.text('Copied'), findsNothing);
    },
    variant: desktops,
  );

  testWidgets('touch copies nothing', (tester) async {
    await openPane(tester, 'hello world');
    await dragMouse(
      tester,
      cellCenter(tester, 0, 0),
      cellCenter(tester, 4, 0),
      kind: PointerDeviceKind.touch,
    );
    // A long press selects a word, and still copies nothing.
    final press = await tester.startGesture(
      cellCenter(tester, 1, 0),
      kind: PointerDeviceKind.touch,
    );
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
    await press.up();
    await tester.pump();
    expect(paneController(tester).selection, isNotNull);
    expect(clipboard.text, 'before');
    expect(find.text('Copied'), findsNothing);
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('a guest copies to its own clipboard', (tester) async {
    await openPane(tester, 'hello world', readOnly: true);
    await dragMouse(
      tester,
      cellCenter(tester, 6, 0),
      cellCenter(tester, 10, 0),
    );
    expect(clipboard.text, 'world');
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('a failed copy shows no chip and logs no content', (
    tester,
  ) async {
    final log = _Log();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);
    clipboard.fails = PlatformException(code: 'busy');
    await openPane(tester, 'secret words');
    await dragMouse(tester, cellCenter(tester, 0, 0), cellCenter(tester, 5, 0));
    await tester.pump();
    expect(clipboard.text, 'before');
    expect(find.text('Copied'), findsNothing);
    expect(log.lines, hasLength(1));
    expect(log.lines.single, isNot(contains('secret')));
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
}

class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$level $category $message $error');
}
