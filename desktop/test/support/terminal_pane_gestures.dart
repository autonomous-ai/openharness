import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart';

import '../swarm_state_test.dart' show createApp;
import '../terminal_clipboard_test.dart' show liveSession, mount;

/// A person's gestures on a Desktop terminal pane, shared by the pane's
/// selection and copy tests and the selection benchmark.

/// The desktops whose key maps a pane serves.
final desktops = TargetPlatformVariant({
  TargetPlatform.macOS,
  TargetPlatform.windows,
  TargetPlatform.linux,
});

/// The system clipboard as a test sees it.
class FakeClipboard {
  String? text;

  /// Thrown by every write while set.
  Object? fails;
}

/// Stands in for the system clipboard in each test of the calling group,
/// holding 'before' at the start.
FakeClipboard useFakeClipboard() {
  final clipboard = FakeClipboard();
  setUp(() {
    clipboard
      ..text = 'before'
      ..fails = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            if (clipboard.fails != null) throw clipboard.fails!;
            clipboard.text = (call.arguments as Map)['text'] as String?;
          }
          if (call.method == 'Clipboard.getData') {
            return {'text': clipboard.text};
          }
          return null;
        });
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });
  return clipboard;
}

/// A live pane of [engine] showing [output].
Future<TerminalSession> openPane(
  WidgetTester tester,
  String output, {
  bool readOnly = false,
  String engine = 'terminal',
}) async {
  final app = createApp();
  addTearDown(app.dispose);
  final session = liveSession('a0', <TerminalBinaryFrame>[], engine: engine);
  addTearDown(session.dispose);
  await mount(tester, app, session, readOnly: readOnly);
  session.terminal.write(output);
  await tester.pump();
  return session;
}

/// The middle of cell ([x], [y]) on screen.
Offset cellCenter(WidgetTester tester, int x, int y) {
  final render = tester
      .state<TerminalViewState>(find.byType(TerminalView))
      .renderTerminal;
  return render.localToGlobal(
    render.getOffset(CellOffset(x, y)) +
        Offset(render.cellSize.width / 2, render.cellSize.height / 2),
  );
}

TerminalController paneController(WidgetTester tester) =>
    tester.widget<TerminalView>(find.byType(TerminalView)).controller!;

/// A press at [from], a move through the midpoint to [to], and a release.
Future<void> dragMouse(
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

/// [count] mouse clicks at [at], each within the double-click time.
Future<void> clickTimes(WidgetTester tester, Offset at, int count) async {
  for (var i = 0; i < count; i++) {
    await tester.tapAt(at, kind: PointerDeviceKind.mouse);
  }
  await tester.pump();
}
