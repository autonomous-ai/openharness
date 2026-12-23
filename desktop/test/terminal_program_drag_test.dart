import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';

import 'support/terminal_pane_gestures.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show input, liveSession, mount;

/// A program in a pane that asked for mouse drags gets them (#6037): the
/// press, one motion for each cell entered and the release go to it, and the
/// Desktop draws no choice and copies nothing. Option on a Mac, Shift on
/// Windows and Linux, held as the button goes down, keeps the Desktop's way.
void main() {
  final clipboard = useFakeClipboard();

  /// Drags and SGR reports asked for, as Claude Code's fullscreen view, vim
  /// and tmux ask.
  const drags = '\x1b[?1002h\x1b[?1006h';
  const text = 'alpha beta gamma\r\nsecond row here\r\nthird row there\r\n';

  /// A live pane whose program wrote [output], and what it is sent.
  Future<(TerminalSession, List<TerminalBinaryFrame>)> pane(
    WidgetTester tester,
    String output, {
    bool readOnly = false,
  }) async {
    final app = createApp();
    addTearDown(app.dispose);
    final frames = <TerminalBinaryFrame>[];
    final session = liveSession('a0', frames);
    addTearDown(session.dispose);
    await mount(tester, app, session, readOnly: readOnly);
    session.terminal.write(output);
    await tester.pump();
    return (session, frames);
  }

  /// What the program was sent, once the pane has written it.
  Future<String> sent(
    WidgetTester tester,
    List<TerminalBinaryFrame> frames,
  ) async {
    await tester.pump(const Duration(milliseconds: 50));
    return input(frames);
  }

  /// The Desktop's key here.
  LogicalKeyboardKey desktopKey() =>
      defaultTargetPlatform == TargetPlatform.macOS
      ? LogicalKeyboardKey.altLeft
      : LogicalKeyboardKey.shiftLeft;

  testWidgets(
    'a drag goes to the program: press, a motion for each cell, release; no '
    'choice, nothing copied',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      final gesture = await tester.startGesture(
        cellCenter(tester, 2, 0),
        kind: PointerDeviceKind.mouse,
      );
      // Twice inside the cell it enters: one report for it.
      await gesture.moveTo(cellCenter(tester, 5, 0));
      await gesture.moveTo(cellCenter(tester, 5, 0) + const Offset(1, 1));
      await gesture.moveTo(cellCenter(tester, 7, 1));
      await gesture.up();
      await tester.pump();
      expect(
        await sent(tester, frames),
        [
          '\x1b[<0;3;1M',
          '\x1b[<32;6;1M',
          '\x1b[<32;8;2M',
          '\x1b[<0;8;2m',
        ].join(),
      );
      expect(paneController(tester).selection, isNull);
      expect(clipboard.text, 'before');
      expect(find.text('Copied'), findsNothing);
    },
    variant: desktops,
  );

  testWidgets(
    'with the Desktop\'s key held as the button goes down the drag is the '
    'Desktop\'s: a choice, copied, and nothing sent',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      await tester.sendKeyDownEvent(desktopKey());
      await dragMouse(
        tester,
        cellCenter(tester, 0, 0),
        cellCenter(tester, 4, 0),
      );
      await tester.sendKeyUpEvent(desktopKey());
      await tester.pump();
      expect(await sent(tester, frames), '');
      expect(clipboard.text, 'alpha');
      await tester.pump(const Duration(seconds: 2));
    },
    variant: desktops,
  );

  testWidgets(
    'a pane that takes no input sends no report, and the Desktop chooses',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text', readOnly: true);
      await dragMouse(
        tester,
        cellCenter(tester, 0, 0),
        cellCenter(tester, 4, 0),
      );
      expect(await sent(tester, frames), '');
      expect(clipboard.text, 'alpha');
      await tester.pump(const Duration(seconds: 2));
    },
    variant: desktops,
  );

  testWidgets('a program that asked for presses alone gets no motion, and the '
      'Desktop chooses as before', (tester) async {
    final (_, frames) = await pane(tester, '\x1b[?1000h\x1b[?1006h$text');
    await dragMouse(tester, cellCenter(tester, 0, 0), cellCenter(tester, 4, 0));
    expect(await sent(tester, frames), isNot(contains('\x1b[<32;')));
    expect(clipboard.text, 'alpha');
    await tester.pump(const Duration(seconds: 2));
  }, variant: desktops);

  testWidgets('Shift on a Mac goes to the program with its report', (
    tester,
  ) async {
    final (_, frames) = await pane(tester, '$drags$text');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.tapAt(cellCenter(tester, 3, 1), kind: PointerDeviceKind.mouse);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
    expect(await sent(tester, frames), '\x1b[<4;4;2M\x1b[<4;4;2m');
    expect(paneController(tester).selection, isNull);
    // The double-click time runs out.
    await tester.pump(const Duration(milliseconds: 400));
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets(
    'a Shift-click on Windows and Linux with no Desktop choice does nothing',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.tapAt(
        cellCenter(tester, 3, 1),
        kind: PointerDeviceKind.mouse,
      );
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.pump();
      expect(await sent(tester, frames), '');
      expect(paneController(tester).selection, isNull);
      expect(clipboard.text, 'before');
      await tester.pump(const Duration(milliseconds: 400));
    },
    variant: TargetPlatformVariant({
      TargetPlatform.windows,
      TargetPlatform.linux,
    }),
  );

  testWidgets(
    'a Shift-click extends the Desktop\'s choice only with the Desktop\'s '
    'key: Option+Shift on a Mac, Shift alone on Windows and Linux',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      final mac = defaultTargetPlatform == TargetPlatform.macOS;
      // The Desktop's own choice, with its key held.
      await tester.sendKeyDownEvent(desktopKey());
      await dragMouse(
        tester,
        cellCenter(tester, 0, 0),
        cellCenter(tester, 4, 0),
      );
      expect(clipboard.text, 'alpha');
      await tester.pump(const Duration(milliseconds: 400));
      if (mac) await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.tapAt(
        cellCenter(tester, 9, 0),
        kind: PointerDeviceKind.mouse,
      );
      if (mac) await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyUpEvent(desktopKey());
      await tester.pump();
      expect(await sent(tester, frames), '');
      expect(clipboard.text, 'alpha beta');
      await tester.pump(const Duration(seconds: 2));
    },
    variant: desktops,
  );

  testWidgets('on a Mac a Shift-click with no Option is the program\'s, and '
      'the Desktop\'s choice is over', (tester) async {
    final (_, frames) = await pane(tester, '$drags$text');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
    await dragMouse(tester, cellCenter(tester, 0, 0), cellCenter(tester, 4, 0));
    await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);
    await tester.pump(const Duration(seconds: 2));
    expect(paneController(tester).selection, isNotNull);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.tapAt(cellCenter(tester, 9, 0), kind: PointerDeviceKind.mouse);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
    expect(await sent(tester, frames), '\x1b[<4;10;1M\x1b[<4;10;1m');
    expect(paneController(tester).selection, isNull);
    expect(clipboard.text, 'alpha');
    await tester.pump(const Duration(milliseconds: 400));
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets(
    'a double and a triple click go to the program: the Desktop chooses no '
    'word and no line',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      await clickTimes(tester, cellCenter(tester, 1, 0), 3);
      await tester.pump(const Duration(milliseconds: 400));
      expect(await sent(tester, frames), '\x1b[<0;2;1M\x1b[<0;2;1m' * 3);
      expect(paneController(tester).selection, isNull);
      expect(clipboard.text, 'before');
    },
    variant: desktops,
  );

  testWidgets(
    'a right-click right after a drag in the program pastes nothing: it is '
    'the program\'s',
    (tester) async {
      final (_, frames) = await pane(tester, '$drags$text');
      await dragMouse(
        tester,
        cellCenter(tester, 0, 0),
        cellCenter(tester, 4, 0),
      );
      await sent(tester, frames);
      frames.clear();
      await tester.tapAt(
        cellCenter(tester, 2, 1),
        kind: PointerDeviceKind.mouse,
        buttons: kSecondaryMouseButton,
      );
      await tester.pump();
      // The clipboard's 'before' was not typed into the pane.
      expect(await sent(tester, frames), '\x1b[<2;3;2M\x1b[<2;3;2m');
    },
    variant: desktops,
  );

  testWidgets('a pointer that is lost still sends the release', (tester) async {
    final (_, frames) = await pane(tester, '$drags$text');
    final gesture = await tester.startGesture(
      cellCenter(tester, 2, 0),
      kind: PointerDeviceKind.mouse,
    );
    await gesture.moveTo(cellCenter(tester, 6, 0));
    await gesture.cancel();
    await tester.pump();
    expect(await sent(tester, frames), '\x1b[<0;3;1M\x1b[<32;7;1M\x1b[<0;7;1m');
  }, variant: desktops);

  testWidgets('past the pane\'s edge the reports stay at the edge cell', (
    tester,
  ) async {
    final (session, frames) = await pane(tester, '$drags$text');
    final gesture = await tester.startGesture(
      cellCenter(tester, 2, 1),
      kind: PointerDeviceKind.mouse,
    );
    await gesture.moveTo(cellCenter(tester, 2, 0) - const Offset(0, 400));
    await gesture.up();
    await tester.pump();
    final reports = await sent(tester, frames);
    expect(reports, startsWith('\x1b[<0;3;2M\x1b[<32;3;1M'));
    expect(reports, endsWith('\x1b[<0;3;1m'));
    expect(session.terminal.buffer.height, greaterThan(1));
  }, variant: desktops);
}
