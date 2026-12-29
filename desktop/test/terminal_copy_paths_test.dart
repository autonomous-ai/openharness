import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/screens/swarm_menu_bus.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_viewport.dart';
import 'package:harness/widgets/in_window_menu_bar.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'keymap_host_test.dart' show key;
import 'support/terminal_pane_gestures.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show input, liveSession, mount;
import 'terminal_find_test.dart' show findField, finishFind;

/// One copy path (#6035): copy on select, the platform's copy keys, a
/// right-click and Edit ▸ Copy give the same text, an agent's margin left out.
/// A failed write keeps the selection; a copy that clears does so only once
/// the text is on the clipboard.
void main() {
  final clipboard = useFakeClipboard();
  const answer = '  - one\r\n    - two';

  /// ⌘C on a Mac, Ctrl-Shift-C on Linux and Windows.
  Future<void> copyChord(WidgetTester tester) =>
      defaultTargetPlatform == TargetPlatform.macOS
      ? key(tester, LogicalKeyboardKey.keyC, cmd: true)
      : key(tester, LogicalKeyboardKey.keyC, ctrl: true, shift: true);

  Future<void> windowsCtrlC(WidgetTester tester) =>
      key(tester, LogicalKeyboardKey.keyC, ctrl: true);

  Future<void> rightClick(WidgetTester tester) async {
    await tester.tapAt(
      cellCenter(tester, 20, 0),
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump();
    // Past the double-tap time, so the next right-click is one of its own.
    await tester.pump(kDoubleTapTimeout);
  }

  bool windows() => defaultTargetPlatform == TargetPlatform.windows;

  /// A live pane of [engine] showing [output], with the frames it sends.
  Future<List<TerminalBinaryFrame>> openWithFrames(
    WidgetTester tester,
    String output, {
    String engine = 'claude',
  }) async {
    final app = createApp();
    addTearDown(app.dispose);
    app.stateOf('m')!.terminalPasteRawAvailable = true;
    final frames = <TerminalBinaryFrame>[];
    final session = liveSession('a0', frames, engine: engine);
    addTearDown(session.dispose);
    await mount(tester, app, session);
    session.terminal.write(output);
    await tester.pump();
    return frames;
  }

  /// Chooses ([x0], [y0]) to ([x1], [y1]) the way the app does, so copy on
  /// select stays out of it.
  void choose(WidgetTester tester, int x0, int y0, int x1, int y1) {
    final buffer = tester
        .widget<TerminalView>(find.byType(TerminalView))
        .terminal
        .buffer;
    paneController(tester)
        .setSelection(buffer.createAnchor(x0, y0), buffer.createAnchor(x1, y1));
  }

  /// Holds every clipboard write until the returned completer completes.
  Completer<void> holdWrites() {
    final hold = Completer<void>();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            await hold.future;
            clipboard.text = (call.arguments as Map)['text'] as String?;
          }
          if (call.method == 'Clipboard.getData') {
            return {'text': clipboard.text};
          }
          return null;
        });
    return hold;
  }

  testWidgets('in an agent pane a drag copies without the margin', (
    tester,
  ) async {
    await openPane(tester, answer, engine: 'claude');
    await dragMouse(
      tester,
      cellCenter(tester, 0, 0),
      cellCenter(tester, 12, 1),
    );
    expect(clipboard.text, '- one\n  - two');
    await tester.pump(const Duration(seconds: 1));
  }, variant: desktops);

  for (final (engine, shown) in [
    ('claude', '- one\n  - two'),
    ('terminal', '  - one\n    - two'),
  ]) {
    testWidgets('every copy gives the text copy on select gave ($engine)', (
      tester,
    ) async {
      await openPane(tester, answer, engine: engine);
      await dragMouse(
        tester,
        cellCenter(tester, 0, 0),
        cellCenter(tester, 12, 1),
      );
      expect(clipboard.text, shown);
      await tester.pump(const Duration(seconds: 1));

      clipboard.text = 'before';
      await copyChord(tester);
      expect(clipboard.text, shown);
      expect(paneController(tester).selection, isNotNull);

      if (windows()) {
        clipboard.text = 'before';
        await windowsCtrlC(tester);
        expect(clipboard.text, shown);
        expect(paneController(tester).selection, isNull);
        choose(tester, 0, 0, 12, 1);
      }

      clipboard.text = 'before';
      await rightClick(tester);
      expect(clipboard.text, shown);
      expect(paneController(tester).selection, isNull);
    }, variant: desktops);
  }

  testWidgets('a failed copy keeps the selection and logs no text', (
    tester,
  ) async {
    final log = _Log();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);
    final frames = await openWithFrames(tester, '  secret words');
    clipboard.fails = PlatformException(code: 'busy');
    choose(tester, 0, 0, 14, 0);
    final paths = <Future<void> Function(WidgetTester)>[
      copyChord,
      rightClick,
      if (windows()) windowsCtrlC,
    ];
    for (final (i, copy) in paths.indexed) {
      await copy(tester);
      expect(paneController(tester).selection, isNotNull);
      expect(clipboard.text, 'before');
      expect(log.lines, hasLength(i + 1));
      expect(log.lines.last, isNot(contains('secret')));
    }
    expect(input(frames), isNot(contains('\x03')));

    // The person tries again once the clipboard takes it.
    clipboard.fails = null;
    await rightClick(tester);
    expect(clipboard.text, 'secret words');
    expect(paneController(tester).selection, isNull);
  }, variant: desktops);

  testWidgets('a copy clears the selection only once it is written', (
    tester,
  ) async {
    await openPane(tester, answer, engine: 'terminal');
    final paths = <(Future<void> Function(WidgetTester), bool)>[
      (copyChord, false),
      (rightClick, true),
      if (windows()) (windowsCtrlC, true),
    ];
    for (final (copy, clears) in paths) {
      clipboard.text = 'before';
      final hold = holdWrites();
      choose(tester, 0, 0, 12, 1);
      await copy(tester);
      expect(paneController(tester).selection, isNotNull);
      expect(clipboard.text, 'before');
      hold.complete();
      await tester.pump();
      expect(clipboard.text, '  - one\n    - two');
      expect(paneController(tester).selection, clears ? isNull : isNotNull);
    }
  }, variant: desktops);

  testWidgets('a selection changed while the copy is written stays', (
    tester,
  ) async {
    await openPane(tester, answer, engine: 'terminal');
    final hold = holdWrites();
    choose(tester, 0, 0, 12, 1);
    await rightClick(tester);
    choose(tester, 0, 1, 12, 1);
    final chosen = paneController(tester).selection;
    hold.complete();
    await tester.pump();
    expect(clipboard.text, '  - one\n    - two');
    expect(paneController(tester).selection, chosen);
  }, variant: desktops);

  testWidgets('a copy clears its selection while output fills the scrollback', (
    tester,
  ) async {
    // The pane keeps 10,000 rows: each row after them drops the oldest, and
    // every row's number with it.
    final session = await openPane(
      tester,
      [for (var i = 0; i < 10000; i++) 'row $i'].join('\r\n'),
    );
    final last = session.terminal.buffer.lines.length - 1;
    final hold = holdWrites();
    choose(tester, 0, last - 1, 8, last);
    await tester.tapAt(
      cellCenter(tester, 2, last),
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump();
    session.terminal.write('\r\nrow 10000');
    await tester.pump();
    hold.complete();
    await tester.pump();
    expect(clipboard.text, 'row 9998\nrow 9999');
    expect(paneController(tester).selection, isNull);
    await tester.pump(kDoubleTapTimeout);
  }, variant: desktops);

  testWidgets('a copy clears its selection while Find marks new output', (
    tester,
  ) async {
    final session = await openPane(
      tester,
      [for (var i = 0; i < 10000; i++) 'row $i'].join('\r\n'),
    );
    (tester.state(find.byType(TerminalPanel)) as TerminalViewport).find(
      TerminalFindAction.open,
    );
    await tester.pump();
    await tester.enterText(findField, 'row 9999');
    await finishFind(tester);
    final last = session.terminal.buffer.lines.length - 1;
    final hold = holdWrites();
    choose(tester, 0, last - 1, 8, last);
    await tester.tapAt(
      cellCenter(tester, 2, last),
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await tester.pump();
    // The row leaving the full scrollback moves Find's match, and the pane
    // marks it again: its own change, not a choice.
    session.terminal.write('\r\nrow 10000');
    await tester.pump();
    hold.complete();
    await tester.pump();
    expect(clipboard.text, 'row 9998\nrow 9999');
    expect(paneController(tester).selection, isNull);
    await tester.pump(kDoubleTapTimeout);
  }, variant: desktops);

  testWidgets('a right-click with nothing selected pastes, with no menu', (
    tester,
  ) async {
    final frames = await openWithFrames(tester, answer, engine: 'terminal');
    await rightClick(tester);
    expect(
      frames.where((f) => f.kind == TerminalBinaryKind.paste).single.bytes,
      'before'.codeUnits,
    );
    expect(find.text('Copy'), findsNothing);
    expect(find.text('Paste'), findsNothing);
  }, variant: desktops);

  group('Edit ▸ Copy', () {
    setUp(() => swarmMenuBus.send('update', {'enabled': true}));
    tearDown(() => swarmMenuBus.send('update', {'enabled': false}));

    Future<void> tapRow(WidgetTester tester, String key) async {
      for (var attempt = 0; attempt < 5; attempt++) {
        final row = find.byKey(Key(key)).hitTestable();
        if (row.evaluate().isNotEmpty) {
          await tester.tap(row.first);
          await tester.pumpAndSettle();
          return;
        }
        await tester.pump(const Duration(milliseconds: 50));
      }
      fail('no tappable widget for $key');
    }

    testWidgets('gives an agent pane\'s text and clears once it is written', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(900 * 2, 700 * 2);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      final app = createApp();
      addTearDown(app.dispose);
      final session = liveSession('a0', [], engine: 'claude');
      addTearDown(session.dispose);
      session.terminal.write(answer);
      await tester.pumpWidget(
        MaterialApp(
          theme: buildAppTheme(brightness: Brightness.dark),
          home: Scaffold(
            body: Column(
              children: [
                InWindowMenuBar(onAction: (_) async {}, visible: true),
                Expanded(
                  child: TerminalPanel(
                    notifier: app,
                    session: session,
                    focused: true,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pump();
      final view = tester.widget<TerminalView>(find.byType(TerminalView));
      view.focusNode!.requestFocus();
      choose(tester, 0, 0, 12, 1);
      await tester.pump();
      await tapRow(tester, 'menu-bar-edit');
      await tapRow(tester, 'menu-bar-copy');
      expect(clipboard.text, '- one\n  - two');
      expect(view.controller!.selection, isNull);

      // A failed write keeps it.
      clipboard.fails = PlatformException(code: 'busy');
      choose(tester, 0, 0, 12, 1);
      view.focusNode!.requestFocus();
      await tester.pump();
      await tapRow(tester, 'menu-bar-edit');
      await tapRow(tester, 'menu-bar-copy');
      expect(view.controller!.selection, isNotNull);
    }, variant: TargetPlatformVariant.only(TargetPlatform.windows));

    /// The Mac's menu bar choosing Edit ▸ Copy: whether the app took it.
    Future<bool?> macMenuCopy(WidgetTester tester) async {
      final answer = Completer<bool?>();
      const codec = StandardMethodCodec();
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'harness/app_menu',
        codec.encodeMethodCall(const MethodCall('copy')),
        (reply) => answer.complete(codec.decodeEnvelope(reply!) as bool?),
      );
      await tester.pump();
      return answer.future;
    }

    testWidgets('on a Mac the menu bar\'s Copy is the pane\'s copy', (
      tester,
    ) async {
      final app = createApp()..status = AppStatus.authenticated;
      addTearDown(app.dispose);
      final session = liveSession('a0', [], engine: 'claude');
      addTearDown(session.dispose);
      session.terminal.write(answer);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [appStateProvider.overrideWithValue(app)],
          child: HarnessApp(
            authenticatedScreen: (app) => Scaffold(
              body: TerminalPanel(
                notifier: app,
                session: session,
                focused: true,
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      final view = tester.widget<TerminalView>(find.byType(TerminalView));
      view.focusNode!.requestFocus();
      choose(tester, 0, 0, 12, 1);
      await tester.pump();
      expect(await macMenuCopy(tester), isTrue);
      expect(clipboard.text, '- one\n  - two');
      expect(view.controller!.selection, isNull);

      // Out of a terminal pane it is AppKit's own copy, a text field's.
      view.focusNode!.unfocus();
      await tester.pump();
      clipboard.text = 'before';
      expect(await macMenuCopy(tester), isFalse);
      expect(clipboard.text, 'before');
      await tester.pumpWidget(const SizedBox());
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  });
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
