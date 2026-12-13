import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/terminal/terminal_viewport.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'keymap_host_test.dart' show key;
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show liveSession, mount;
import 'terminal_find_test.dart' show findField, finishFind;

/// Copy on select (#5118): a person's mouse selection in a terminal pane goes
/// to the clipboard at once, with a "Copied" chip by the pointer for a second.
/// A selection the app makes itself never does.
void main() {
  final desktops = TargetPlatformVariant({
    TargetPlatform.macOS,
    TargetPlatform.windows,
    TargetPlatform.linux,
  });
  String? clipboard;
  Object? clipboardFails;
  setUp(() {
    clipboard = 'before';
    clipboardFails = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            if (clipboardFails != null) throw clipboardFails!;
            clipboard = (call.arguments as Map)['text'] as String?;
          }
          if (call.method == 'Clipboard.getData') return {'text': clipboard};
          return null;
        });
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });

  Future<TerminalSession> open(
    WidgetTester tester,
    String output, {
    bool readOnly = false,
  }) async {
    final app = createApp();
    addTearDown(app.dispose);
    final session = liveSession('a0', <TerminalBinaryFrame>[]);
    addTearDown(session.dispose);
    await mount(tester, app, session, readOnly: readOnly);
    session.terminal.write(output);
    await tester.pump();
    return session;
  }

  // The middle of cell ([x], [y]) on screen.
  Offset cell(WidgetTester tester, int x, int y) {
    final render = tester
        .state<TerminalViewState>(find.byType(TerminalView))
        .renderTerminal;
    return render.localToGlobal(
      render.getOffset(CellOffset(x, y)) +
          Offset(render.cellSize.width / 2, render.cellSize.height / 2),
    );
  }

  TerminalController controller(WidgetTester tester) =>
      tester.widget<TerminalView>(find.byType(TerminalView)).controller!;

  Future<void> drag(
    WidgetTester tester,
    Offset from,
    Offset to, {
    PointerDeviceKind kind = PointerDeviceKind.mouse,
  }) async {
    final gesture = await tester.startGesture(from, kind: kind);
    await gesture.moveTo(Offset.lerp(from, to, 0.5)!);
    await gesture.moveTo(to);
    await gesture.up();
    await tester.pump();
  }

  Future<void> clicks(WidgetTester tester, Offset at, int count) async {
    for (var i = 0; i < count; i++) {
      await tester.tapAt(at, kind: PointerDeviceKind.mouse);
    }
    await tester.pump();
  }

  Future<void> selectAll(WidgetTester tester) =>
      defaultTargetPlatform == TargetPlatform.macOS
      ? key(tester, LogicalKeyboardKey.keyA, cmd: true)
      : key(tester, LogicalKeyboardKey.keyA, ctrl: true, shift: true);

  testWidgets(
    'a mouse drag copies what it selects, with Copied by the pointer for 1 s',
    (tester) async {
      // Below the top, where the chip has room above the pointer.
      await open(tester, 'first\r\nsecond\r\nhello world');
      final end = cell(tester, 4, 2);
      await drag(tester, cell(tester, 0, 2), end);
      expect(clipboard, 'hello');
      // The selection stays, as ⌘C would leave it to read.
      expect(controller(tester).selection, isNotNull);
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
    await open(tester, 'hello world');
    await clicks(tester, cell(tester, 7, 0), 2);
    expect(clipboard, 'world');
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a triple-click copies its whole line, wrapped rows too', (
    tester,
  ) async {
    final session = await open(tester, '');
    final words = <String>[];
    while (words.join(' ').length < session.terminal.viewWidth + 10) {
      words.add('word${words.length}');
    }
    final line = words.join(' ');
    session.terminal.write('first\r\n$line\r\nlast');
    await tester.pump();
    // On the line's second, wrapped row.
    await clicks(tester, cell(tester, 2, 2), 3);
    expect(clipboard, line);
    expect(find.text('Copied'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a drag on the third press copies what it drags, not the line', (
    tester,
  ) async {
    await open(tester, 'hello world');
    final at = cell(tester, 7, 0);
    await clicks(tester, at, 2);
    expect(clipboard, 'world');
    // xterm takes a press that moves as a drag, however soon it comes.
    await drag(tester, at, cell(tester, 9, 0));
    expect(clipboard, 'orl');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a third click after the double-click time selects no line', (
    tester,
  ) async {
    await open(tester, 'hello world');
    final at = cell(tester, 7, 0);
    await clicks(tester, at, 2);
    expect(clipboard, 'world');
    await tester.pump(kDoubleTapTimeout);
    await clicks(tester, at, 1);
    // A click of its own, which clears the word as xterm's own click does.
    expect(controller(tester).selection, isNull);
    expect(clipboard, 'world');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets('a click that slips inside its letter copies nothing', (
    tester,
  ) async {
    await open(tester, 'hello world');
    final at = cell(tester, 1, 0);
    // Past xterm's drag slop, so xterm selects that one letter.
    await drag(tester, at, at + const Offset(3, 0));
    expect(controller(tester).selection, isNotNull);
    expect(clipboard, 'before');
    expect(find.text('Copied'), findsNothing);
  }, variant: desktops);

  testWidgets('a slipped click leaves the clicks around it as xterm does', (
    tester,
  ) async {
    await open(tester, 'hello world');
    final at = cell(tester, 7, 0);
    final slip = at + const Offset(3, 0);
    // xterm's double-click timer runs on through a drag: the clicks either
    // side of it make xterm's double, its word.
    await clicks(tester, at, 1);
    await drag(tester, at, slip);
    await clicks(tester, at, 1);
    expect(clipboard, 'world');
    expect(find.text('Copied'), findsOneWidget);
    // A double ends xterm's run, so the click after a slip is a click of its
    // own, which clears the word: no line.
    await drag(tester, at, slip);
    await clicks(tester, at, 1);
    expect(controller(tester).selection, isNull);
    expect(clipboard, 'world');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  testWidgets(
    'a lone click copies nothing, whatever selects while it is down',
    (tester) async {
      await open(tester, 'hello world');
      final press = await tester.startGesture(
        cell(tester, 1, 0),
        kind: PointerDeviceKind.mouse,
      );
      // Held past the moment xterm takes it as a tap.
      await tester.pump(kPressTimeout);
      await selectAll(tester);
      await press.up();
      await tester.pump();
      expect(controller(tester).selection, isNotNull);
      expect(clipboard, 'before');
      expect(find.text('Copied'), findsNothing);
      await tester.pump(kDoubleTapTimeout);
    },
    variant: desktops,
  );

  testWidgets(
    'select all, a selection from code, output and Find copy nothing',
    (tester) async {
      final session = await open(tester, 'hello world\r\n');
      await selectAll(tester);
      expect(controller(tester).selection, isNotNull);
      final buffer = session.terminal.buffer;
      controller(tester)
          .setSelection(buffer.createAnchor(0, 0), buffer.createAnchor(5, 0));
      session.terminal.write('more output\r\n');
      await tester.pump();
      (tester.state(find.byType(TerminalPanel)) as TerminalViewport).find(
        TerminalFindAction.open,
      );
      await tester.pump();
      await tester.enterText(findField, 'world');
      await finishFind(tester);
      expect(clipboard, 'before');
      expect(find.text('Copied'), findsNothing);
    },
    variant: desktops,
  );

  testWidgets('touch copies nothing', (tester) async {
    await open(tester, 'hello world');
    await drag(
      tester,
      cell(tester, 0, 0),
      cell(tester, 4, 0),
      kind: PointerDeviceKind.touch,
    );
    // A long press selects a word, and still copies nothing.
    final press = await tester.startGesture(
      cell(tester, 1, 0),
      kind: PointerDeviceKind.touch,
    );
    await tester.pump(kLongPressTimeout + const Duration(milliseconds: 50));
    await press.up();
    await tester.pump();
    expect(controller(tester).selection, isNotNull);
    expect(clipboard, 'before');
    expect(find.text('Copied'), findsNothing);
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('a guest copies to its own clipboard', (tester) async {
    await open(tester, 'hello world', readOnly: true);
    await drag(tester, cell(tester, 6, 0), cell(tester, 10, 0));
    expect(clipboard, 'world');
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
    clipboardFails = PlatformException(code: 'busy');
    await open(tester, 'secret words');
    await drag(tester, cell(tester, 0, 0), cell(tester, 5, 0));
    await tester.pump();
    expect(clipboard, 'before');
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
