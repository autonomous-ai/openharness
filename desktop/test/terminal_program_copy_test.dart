import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show input, liveSession;

/// A program in a pane copies to the computer the person sits at (#6036): it
/// asks the terminal with OSC 52, as Claude Code's `/copy`, Codex, vim and
/// tmux do, plain or wrapped for tmux.
void main() {
  final desktops = TargetPlatformVariant({
    TargetPlatform.macOS,
    TargetPlatform.windows,
    TargetPlatform.linux,
  });
  late List<String> writes;
  late int reads;
  Object? clipboardFails;
  // While set, each clipboard write waits for it.
  Completer<void>? held;
  setUp(() {
    writes = [];
    reads = 0;
    clipboardFails = null;
    held = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            writes.add((call.arguments as Map)['text'] as String);
            await held?.future;
            if (clipboardFails != null) throw clipboardFails!;
          }
          if (call.method == 'Clipboard.getData') reads++;
          return null;
        });
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });

  String b64(String text) => base64.encode(utf8.encode(text));
  String plain(String text, {String target = 'c'}) =>
      '\x1b]52;$target;${b64(text)}\x07';
  String wrapped(String text) =>
      '\x1bPtmux;\x1b\x1b]52;c;${b64(text)}\x07\x1b\\';
  final chip = find.text('Copied');

  late AppNotifier app;
  late List<TerminalBinaryFrame> sent;

  Future<void> show(
    WidgetTester tester,
    TerminalSession session, {
    bool focused = true,
    bool readOnly = false,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalPanel(
            notifier: app,
            session: session,
            focused: focused,
            readOnly: readOnly,
          ),
        ),
      ),
    );
    await tester.pump();
  }

  Future<TerminalSession> open(
    WidgetTester tester, {
    bool focused = true,
    bool here = false,
  }) async {
    app = createApp();
    addTearDown(app.dispose);
    app.stateOf('m')!.localOnly = here;
    sent = [];
    final session = liveSession('a0', sent);
    addTearDown(session.dispose);
    await show(tester, session, focused: focused);
    return session;
  }

  Future<void> says(
    WidgetTester tester,
    TerminalSession session,
    String output,
  ) async {
    session.terminal.write(output);
    await tester.pump();
  }

  /// Lets the chip's second pass.
  Future<void> chipEnds(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 1));
    expect(chip, findsNothing);
  }

  testWidgets(
    'a program copies, plain or wrapped for tmux, with Copied for 1 s',
    (tester) async {
      final session = await open(tester);
      await says(tester, session, plain('from vim'));
      expect(writes, ['from vim']);
      expect(chip, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 900));
      expect(chip, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 100));
      expect(chip, findsNothing);
      await says(tester, session, wrapped('from Codex'));
      expect(writes, ['from vim', 'from Codex']);
      expect(chip, findsOneWidget);
      await chipEnds(tester);
      // Nothing of either is drawn.
      expect(session.terminal.buffer.lines[0].getText().trim(), isEmpty);
    },
    variant: desktops,
  );

  testWidgets('one /copy, plain and wrapped, is one copy, and the next works', (
    tester,
  ) async {
    final session = await open(tester);
    // Claude Code 2.1.357 inside tmux, as captured: both, in one go.
    await says(tester, session, plain('one') + wrapped('one'));
    expect(writes, ['one']);
    await tester.pump(const Duration(milliseconds: 300));
    await says(tester, session, plain('two') + wrapped('two'));
    expect(writes, ['one', 'two']);
    // The same answer again, a moment later.
    await says(tester, session, plain('two'));
    await says(tester, session, wrapped('two'));
    expect(writes, ['one', 'two', 'two']);
    await chipEnds(tester);
  });

  testWidgets(
    'on this computer a wrapped request is left to the program, which '
    'has copied already',
    (tester) async {
      final session = await open(tester, here: true);
      await says(tester, session, wrapped('would lose its formatting'));
      expect(writes, isEmpty);
      expect(chip, findsNothing);
      await says(tester, session, plain('from vim'));
      expect(writes, ['from vim']);
      await chipEnds(tester);
    },
  );

  testWidgets('a request to read the clipboard is never answered', (
    tester,
  ) async {
    final session = await open(tester);
    await says(tester, session, '\x1b]52;c;?\x07');
    await says(tester, session, '\x1bPtmux;\x1b\x1b]52;c;?\x07\x1b\\');
    await tester.pump(const Duration(milliseconds: 50));
    expect(reads, 0);
    expect(writes, isEmpty);
    expect(input(sent), isEmpty);
    expect(chip, findsNothing);
  });

  testWidgets('a pane that is not the focused one copies nothing, then or when '
      'it is focused', (tester) async {
    final session = await open(tester, focused: false);
    await says(tester, session, plain('from the background'));
    await show(tester, session);
    await tester.pump(const Duration(seconds: 1));
    expect(writes, isEmpty);
    expect(chip, findsNothing);
  });

  testWidgets('a window that is not in front copies nothing', (tester) async {
    final session = await open(tester);
    addTearDown(
      () => tester.binding.handleAppLifecycleStateChanged(
        AppLifecycleState.resumed,
      ),
    );
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await says(tester, session, plain('behind'));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump(const Duration(seconds: 1));
    expect(writes, isEmpty);
    expect(chip, findsNothing);
  });

  testWidgets('the first screen of an attach or a reconnect copies nothing; '
      'live output does', (tester) async {
    final session = await open(tester);
    TerminalBinaryFrame frame(int seq, String text, {bool screen = false}) =>
        TerminalBinaryFrame(
          kind: screen
              ? TerminalBinaryKind.keyframe
              : TerminalBinaryKind.output,
          streamId: session.streamId!,
          seq: seq,
          bytes: Uint8List.fromList(utf8.encode(text)),
          compressed: false,
          cols: screen ? 80 : null,
          rows: screen ? 24 : null,
        );
    await session.handleBinary(
      frame(0, '${plain('old')}${wrapped('older')}screen', screen: true),
    );
    await tester.pump();
    expect(writes, isEmpty);
    expect(chip, findsNothing);
    // Cut in the middle, as a stream is.
    final live = plain('live');
    await session.handleBinary(frame(1, live.substring(0, 9)));
    await session.handleBinary(frame(2, live.substring(9)));
    await tester.pump();
    expect(writes, ['live']);
    await chipEnds(tester);
    await session.handleBinary(frame(3, plain('old'), screen: true));
    await tester.pump(const Duration(seconds: 1));
    expect(writes, ['live']);
  });

  testWidgets('only the one who has control of a shared pane gets the copy', (
    tester,
  ) async {
    final session = await open(tester);
    session.watching = true;
    await says(tester, session, plain('theirs') + wrapped('theirs too'));
    expect(writes, isEmpty);
    session.watching = false;
    await says(tester, session, wrapped('mine'));
    expect(writes, ['mine']);
    await chipEnds(tester);
    await show(tester, session, readOnly: true);
    await says(tester, session, plain('looking only'));
    expect(writes, ['mine']);
  });

  testWidgets('text only: control characters stay out, tabs and line breaks '
      'stay, and what is no text copies nothing', (tester) async {
    final session = await open(tester);
    const code = 'if (ready) {\n\tgo();\r\n    return "é 漢 🙂";\n}\n';
    await says(tester, session, plain(code));
    expect(writes, [code]);
    writes.clear();
    // Pasted into a shell, an ESC could end the paste early and run a line.
    await says(tester, session, plain('a\x1b[201~b\x00c\x07d\x7fe\u009bf'));
    expect(writes, ['a[201~bcdef']);
    writes.clear();
    await chipEnds(tester);
    for (final nothing in [
      '\x1b]52;c;\x07',
      '\x1b]52;c\x07',
      '\x1b]52;c;not base64!\x07',
      '\x1b]52;c;${base64.encode([0xff, 0xfe, 0x41])}\x07',
      plain('\x1b\x00'),
      // The X11 selection a middle click pastes, not the clipboard.
      plain('primary', target: 'p'),
      '\x1bPtmux;\x1b\x1b]2;a title\x07\x1b\\',
    ]) {
      await says(tester, session, nothing);
    }
    expect(writes, isEmpty);
    expect(chip, findsNothing);
    // tmux's own copy names no target.
    await says(tester, session, plain('from tmux', target: ''));
    expect(writes, ['from tmux']);
    await chipEnds(tester);
  });

  testWidgets('a program that copies in a loop: one write at a time, then the '
      'newest', (tester) async {
    final session = await open(tester);
    held = Completer<void>();
    for (var i = 0; i < 500; i++) {
      session.terminal.write(i.isEven ? plain('copy $i') : wrapped('copy $i'));
    }
    await tester.pump();
    expect(writes, ['copy 0']);
    expect(chip, findsNothing);
    held!.complete();
    held = null;
    await tester.pump();
    await tester.pump();
    expect(writes, ['copy 0', 'copy 499']);
    expect(chip, findsOneWidget);
    await chipEnds(tester);
    await says(tester, session, plain('later'));
    expect(writes.last, 'later');
    await chipEnds(tester);
  });

  testWidgets('a waiting copy is dropped once the person has left the pane', (
    tester,
  ) async {
    final session = await open(tester);
    held = Completer<void>();
    session.terminal.write(plain('first') + plain('second'));
    await tester.pump();
    await show(tester, session, focused: false);
    held!.complete();
    held = null;
    await tester.pump(const Duration(seconds: 2));
    expect(writes, ['first']);
  });

  testWidgets('a failed write shows no chip, and no log holds the text', (
    tester,
  ) async {
    final log = _Log();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);
    final session = await open(tester);
    clipboardFails = PlatformException(code: 'busy');
    await says(tester, session, plain('a secret'));
    expect(writes, ['a secret']);
    expect(chip, findsNothing);
    clipboardFails = null;
    await says(tester, session, plain('another secret'));
    expect(chip, findsOneWidget);
    await chipEnds(tester);
    // The outcome and the size of each, never the text.
    expect(log.lines, hasLength(2));
    expect(log.lines.first, allOf(contains('failed'), contains('8 bytes')));
    expect(log.lines.last, contains('14 bytes'));
    for (final line in log.lines) {
      expect(line, isNot(contains('secret')));
      expect(line, isNot(contains(b64('a secret'))));
    }
  });

  testWidgets(
    'Copied sits above the text cursor, and at the bottom when the cursor is '
    'out of view',
    (tester) async {
      final session = await open(tester);
      await says(tester, session, 'one\r\ntwo\r\nthree\r\nfour');
      await says(tester, session, plain('text'));
      final render = tester
          .state<TerminalViewState>(find.byType(TerminalView))
          .renderTerminal;
      final pane = tester.getRect(find.byType(TerminalView));
      var at = tester.getRect(chip);
      final cursor = render.localToGlobal(render.cursorOffset);
      expect(at.bottom, lessThanOrEqualTo(cursor.dy));
      expect(at.bottom, greaterThan(cursor.dy - 24));
      expect(pane.contains(at.topLeft), isTrue);
      await chipEnds(tester);
      // The person reads back: the cursor is below what they see.
      await says(
        tester,
        session,
        List.generate(400, (i) => 'line $i\r\n').join(),
      );
      tester
          .state<ScrollableState>(
            find.descendant(
              of: find.byType(TerminalView),
              matching: find.byType(Scrollable),
            ),
          )
          .position
          .jumpTo(0);
      await tester.pump();
      await says(tester, session, plain('text again'));
      at = tester.getRect(chip);
      expect(at.center.dx, closeTo(pane.center.dx, 24));
      expect(at.bottom, greaterThan(pane.bottom - 40));
      expect(at.bottom, lessThanOrEqualTo(pane.bottom));
      await chipEnds(tester);
    },
    variant: desktops,
  );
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
  }) => lines.add('$category $message ${error ?? ''}');
}
