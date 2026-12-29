import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/models/models_panel.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/new_harness_form.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show input, liveSession;

/// A program in a pane copies to the computer the person sits at (#6036): it
/// asks the terminal with OSC 52, as Claude Code's and Codex's `/copy`, tmux
/// and an editor set up for it do, plain or wrapped for tmux.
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
      await says(tester, session, plain('from tmux'));
      expect(writes, ['from tmux']);
      expect(chip, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 900));
      expect(chip, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 100));
      expect(chip, findsNothing);
      await says(tester, session, wrapped('from Codex'));
      expect(writes, ['from tmux', 'from Codex']);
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
    await tester.pump(const Duration(milliseconds: 250));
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
      await says(tester, session, plain('from tmux'));
      expect(writes, ['from tmux']);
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

  for (final cover in ['a dialog', 'Models', 'New Harness']) {
    testWidgets('$cover over the panes: nothing is copied until it closes', (
      tester,
    ) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      const channel = MethodChannel('harness/swarm_tabs');
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        channel,
        (_) async => null,
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          null,
        ),
      );
      Future<void> menu(String method, [Object? arguments]) async {
        unawaited(
          tester.binding.defaultBinaryMessenger.handlePlatformMessage(
            channel.name,
            const StandardMethodCodec().encodeMethodCall(
              MethodCall(method, arguments),
            ),
            (_) {},
          ),
        );
        for (var frame = 0; frame < 5; frame++) {
          await tester.pump(const Duration(milliseconds: 100));
        }
      }

      app = createApp();
      await app.agentPreference.remember('codex');
      await app.projectHistory.select('m', '/work', launched: true);
      final session = liveSession('a0', []);
      app.machineStates['m']!.nodeOnline = true;
      app.focusPane(app.adoptSessionForTest(session).id);
      await tester.pumpWidget(
        MaterialApp(home: SwarmScreen(notifier: app, nativeTabs: true)),
      );
      await tester.pump(const Duration(milliseconds: 100));
      session.focusInput();
      await tester.pump();
      await says(tester, session, plain('before'));
      expect(writes, ['before']);
      // One waits its turn as the cover opens.
      await says(tester, session, plain('waits'));
      final screen = tester.element(find.byType(SwarmScreen));
      late final Finder covering;
      switch (cover) {
        case 'a dialog':
          covering = find.byType(AlertDialog);
          unawaited(
            showDialog<void>(
              context: screen,
              builder: (_) => const AlertDialog(content: Text('Sure?')),
            ),
          );
          await tester.pump();
        case 'Models':
          covering = find.byType(ModelsPanel);
          await menu('modelControls');
        case _:
          // As the app opens it; tests have the older form by default.
          newHarnessOpensInBox = true;
          addTearDown(() => newHarnessOpensInBox = false);
          covering = find.byType(NewHarnessForm);
          await menu('keymapCommand', {'command': 'agent.new'});
      }
      expect(covering, findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
      await says(tester, session, plain('under it'));
      // Nor with the keyboard in no field of it.
      FocusManager.instance.primaryFocus?.unfocus();
      await tester.pump();
      await says(tester, session, plain('still under it'));
      await tester.pump(const Duration(seconds: 1));
      expect(writes, ['before']);
      expect(covering, findsOneWidget);

      switch (cover) {
        case 'a dialog':
          Navigator.of(screen, rootNavigator: true).pop();
        case 'Models':
          await menu('modelControls');
        case _:
          // Asked twice while it still checks the computer.
          for (var i = 0; i < 2 && covering.evaluate().isNotEmpty; i++) {
            await tester.tap(find.byKey(const ValueKey('new-harness-close')));
            await tester.pump(const Duration(milliseconds: 200));
          }
      }
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(covering, findsNothing);
      session.focusInput();
      await tester.pump();
      await says(tester, session, plain('after'));
      expect(writes, ['before', 'after']);
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
  }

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
    await tester.pump(const Duration(milliseconds: 250));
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
    await tester.pump(const Duration(milliseconds: 200));
    expect(writes, ['copy 0']);
    await tester.pump(const Duration(milliseconds: 50));
    expect(writes, ['copy 0', 'copy 499']);
    expect(chip, findsOneWidget);
    await chipEnds(tester);
    await says(tester, session, plain('later'));
    expect(writes.last, 'later');
    await chipEnds(tester);
  });

  testWidgets('a loop that never stops writes four times a second at most', (
    tester,
  ) async {
    final session = await open(tester);
    for (var i = 0; i < 200; i++) {
      session.terminal.write(plain('copy $i'));
      await tester.pump(const Duration(milliseconds: 10));
    }
    // Two seconds: the first at once, then one each quarter second.
    expect(writes.length, inInclusiveRange(7, 9));
    await tester.pump(const Duration(milliseconds: 250));
    expect(writes.last, 'copy 199');
    await chipEnds(tester);
  });

  testWidgets('two /copy in a row: the second is written a moment later', (
    tester,
  ) async {
    final session = await open(tester);
    await says(tester, session, plain('one') + wrapped('one'));
    await says(tester, session, plain('two') + wrapped('two'));
    expect(writes, ['one']);
    await tester.pump(const Duration(milliseconds: 250));
    expect(writes, ['one', 'two']);
    await chipEnds(tester);
    expect(writes, ['one', 'two']);
  });

  testWidgets('two texts inside the wait: the newest is written', (
    tester,
  ) async {
    final session = await open(tester);
    await says(tester, session, plain('one'));
    await tester.pump(const Duration(milliseconds: 100));
    await says(tester, session, plain('two'));
    await tester.pump(const Duration(milliseconds: 100));
    await says(tester, session, plain('three'));
    expect(writes, ['one']);
    await tester.pump(const Duration(milliseconds: 50));
    expect(writes, ['one', 'three']);
    await chipEnds(tester);
    expect(writes, ['one', 'three']);
  });

  testWidgets('a request to read or clear the clipboard does not take the '
      'place of a copy that waits', (tester) async {
    final session = await open(tester);
    await says(tester, session, plain('one') + plain('two'));
    await says(tester, session, '\x1b]52;c;?\x07\x1b]52;c;\x07');
    await tester.pump(const Duration(milliseconds: 250));
    expect(writes, ['one', 'two']);
    await chipEnds(tester);
  });

  testWidgets('a copy that waits its quarter second is dropped once the person '
      'has left the pane', (tester) async {
    final session = await open(tester);
    await says(tester, session, plain('one') + plain('two'));
    expect(writes, ['one']);
    await show(tester, session, focused: false);
    await tester.pump(const Duration(seconds: 2));
    expect(writes, ['one']);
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

  testWidgets('a loop writes one log line, and one more when it fails', (
    tester,
  ) async {
    final log = _Log();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);
    final session = await open(tester);
    Future<void> loop() async {
      for (var i = 0; i < 10; i++) {
        await says(tester, session, plain('copy $i'));
        await tester.pump(const Duration(milliseconds: 300));
      }
    }

    await loop();
    expect(writes, hasLength(10));
    expect(log.lines, hasLength(1));
    clipboardFails = PlatformException(code: 'busy');
    await loop();
    expect(log.lines, hasLength(2));
    expect(log.lines.last, contains('failed'));
    // A copy after a quiet second is told again.
    clipboardFails = null;
    await tester.pump(const Duration(seconds: 1));
    await says(tester, session, plain('later'));
    await chipEnds(tester);
    await says(tester, session, plain('later still'));
    await chipEnds(tester);
    expect(log.lines, hasLength(4));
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
    await tester.pump(const Duration(milliseconds: 250));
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
