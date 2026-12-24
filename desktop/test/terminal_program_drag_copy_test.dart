import 'dart:async';
import 'dart:convert';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/terminal/terminal_viewport.dart';
import 'package:harness/widgets/copied_chip.dart';
import 'package:harness/widgets/terminal_panel.dart';

import 'support/terminal_pane_gestures.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show liveSession, mount;
import 'terminal_find_test.dart' show findField;

/// The copy a program makes of what the person dragged in its pane (#6037,
/// on #6036): the press brings the keyboard to the pane, as a click does, so
/// it is written though the keyboard was in the pane's Find bar, and "Copied"
/// shows by the pointer. #6036's rule is untouched: never under a dialog.
void main() {
  final clipboard = useFakeClipboard();
  const drags = '\x1b[?1002h\x1b[?1006h';
  String copy(String text) =>
      '\x1b]52;c;${base64.encode(utf8.encode(text))}\x07';

  Future<TerminalSession> pane(WidgetTester tester, String output) async {
    final app = createApp();
    addTearDown(app.dispose);
    final session = liveSession('a0', <TerminalBinaryFrame>[]);
    addTearDown(session.dispose);
    await mount(tester, app, session);
    session.terminal.write('$drags$output');
    await tester.pump();
    return session;
  }

  /// The program in the pane asks to copy [text].
  Future<void> says(
    WidgetTester tester,
    TerminalSession session,
    String text,
  ) async {
    session.terminal.write(copy(text));
    await tester.pump(const Duration(milliseconds: 300));
  }

  testWidgets('with Find open, the program\'s copy after a drag in its pane is '
      'written; one nobody dragged for is not', (tester) async {
    final session = await pane(tester, 'alpha beta\r\nsecond row\r\n');
    session.find(TerminalFindAction.open);
    await tester.pump(const Duration(milliseconds: 100));
    await tester.showKeyboard(findField);
    await tester.pump();
    await says(tester, session, 'unasked');
    expect(clipboard.text, 'before');
    await dragMouse(tester, cellCenter(tester, 0, 0), cellCenter(tester, 4, 0));
    expect(clipboard.text, 'before');
    await says(tester, session, 'alpha');
    expect(clipboard.text, 'alpha');
    await tester.pump(const Duration(seconds: 2));
  }, variant: desktops);

  // #6036's rule stands: under a dialog a program never swaps what the person
  // is about to paste, also right after a drag, with no key and no press since.
  testWidgets(
    'a dialog opened by the mouse after such a drag: the program\'s copy is '
    'not written, with Find open or not',
    (tester) async {
      for (final withFind in [true, false]) {
        final session = await pane(tester, 'alpha beta\r\nsecond row\r\n');
        if (withFind) {
          session.find(TerminalFindAction.open);
          await tester.pump(const Duration(milliseconds: 100));
          await tester.showKeyboard(findField);
          await tester.pump();
        }
        await dragMouse(
          tester,
          cellCenter(tester, 0, 0),
          cellCenter(tester, 4, 0),
        );
        unawaited(
          showDialog<void>(
            context: tester.element(find.byType(TerminalPanel)),
            builder: (_) =>
                const AlertDialog(content: TextField(autofocus: true)),
          ),
        );
        await tester.pump(const Duration(milliseconds: 300));
        expect(find.byType(AlertDialog), findsOneWidget);
        await says(tester, session, 'swapped');
        expect(clipboard.text, 'before', reason: 'Find open: $withFind');
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(seconds: 2));
      }
    },
    variant: desktops,
  );

  // Models and New Harness are overlay entries with a field of their own: one
  // that opens while the button is held keeps the keyboard at the release.
  testWidgets(
    'a field that opens over the pane while the button is held keeps the '
    'keyboard at the release: the program\'s copy is not written',
    (tester) async {
      final session = await pane(tester, 'alpha beta\r\nsecond row\r\n');
      final gesture = await tester.startGesture(
        cellCenter(tester, 0, 0),
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(cellCenter(tester, 4, 0));
      await tester.pump();
      final field = FocusNode();
      addTearDown(field.dispose);
      final entry = OverlayEntry(
        builder: (_) => Align(
          alignment: Alignment.bottomCenter,
          child: SizedBox(
            width: 200,
            child: Material(child: TextField(focusNode: field)),
          ),
        ),
      );
      addTearDown(() {
        entry.remove();
        entry.dispose();
      });
      Overlay.of(tester.element(find.byType(TerminalPanel))).insert(entry);
      await tester.pump();
      field.requestFocus();
      await tester.pump();
      await gesture.up();
      await tester.pump();
      expect(field.hasFocus, isTrue);
      await says(tester, session, 'swapped');
      expect(clipboard.text, 'before');
    },
    variant: desktops,
  );

  testWidgets(
    'the same with the keyboard in the pane already, and nothing drawn '
    'between the press and the field that opens',
    (tester) async {
      final session = await pane(tester, 'alpha beta\r\nsecond row\r\n');
      await says(tester, session, 'typed here');
      expect(clipboard.text, 'typed here');
      await tester.pump(const Duration(seconds: 2));
      final gesture = await tester.startGesture(
        cellCenter(tester, 0, 0),
        kind: PointerDeviceKind.mouse,
      );
      final field = FocusNode();
      addTearDown(field.dispose);
      final entry = OverlayEntry(
        builder: (_) => Align(
          alignment: Alignment.bottomCenter,
          child: SizedBox(
            width: 200,
            child: Material(child: TextField(focusNode: field)),
          ),
        ),
      );
      addTearDown(() {
        entry.remove();
        entry.dispose();
      });
      Overlay.of(tester.element(find.byType(TerminalPanel))).insert(entry);
      await tester.pump();
      field.requestFocus();
      await tester.pump();
      await tester.pump();
      await gesture.up();
      await tester.pump();
      expect(field.hasFocus, isTrue);
      await says(tester, session, 'swapped');
      expect(clipboard.text, 'typed here');
    },
    variant: desktops,
  );

  testWidgets('Copied shows by the pointer after a drag in the program, and by '
      'the text cursor again once a key is typed', (tester) async {
    final session = await pane(tester, 'alpha beta\r\n${'row\r\n' * 12}');
    final to = cellCenter(tester, 4, 0);
    await dragMouse(tester, cellCenter(tester, 0, 0), to);
    await says(tester, session, 'alpha');
    expect(clipboard.text, 'alpha');
    final dragged = tester.getCenter(find.byType(CopiedChip));
    expect((dragged - to).distance, lessThan(60));
    await tester.pump(const Duration(seconds: 2));
    await tester.sendKeyEvent(LogicalKeyboardKey.keyX);
    await says(tester, session, 'by /copy');
    expect(clipboard.text, 'by /copy');
    final typed = tester.getCenter(find.byType(CopiedChip));
    expect((typed - to).distance, greaterThan(100));
    await tester.pump(const Duration(seconds: 2));
  }, variant: desktops);
}
