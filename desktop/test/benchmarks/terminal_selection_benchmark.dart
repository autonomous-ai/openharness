import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import '../support/terminal_pane_gestures.dart';
import 'swarm_benchmark.dart' show distribution;

/// Selecting and copying in a full scrollback (#6035). Headless debug timings
/// on the event loop, for comparing one commit with another on one machine;
/// they are not native input or paint latency. Uses only what existed before
/// #6035, so the same file measures both sides.
void main() {
  final clipboard = useFakeClipboard();

  test('word boundary across 10000 retained rows', () {
    final terminal = Terminal(maxLines: 10000)..resize(120, 40);
    terminal.write(_scrollback(10000));
    final buffer = terminal.buffer;
    final random = Random(6035);
    final times = <int>[];
    for (var i = 0; i < 2000; i++) {
      final cell = CellOffset(
        random.nextInt(terminal.viewWidth),
        random.nextInt(buffer.lines.length),
      );
      final watch = Stopwatch()..start();
      buffer.getWordBoundary(cell);
      times.add(watch.elapsedMicroseconds);
    }
    _report('wordBoundary', {
      'rows': buffer.lines.length,
      ...distribution(times),
    });
  });

  test('word boundary inside one 2000-row wrapped token', () {
    final terminal = Terminal(maxLines: 10000)..resize(120, 40);
    terminal.write('a' * (120 * 2000));
    final buffer = terminal.buffer;
    final times = <int>[];
    for (var i = 0; i < 20; i++) {
      final cell = CellOffset(60, 990 + i);
      final watch = Stopwatch()..start();
      buffer.getWordBoundary(cell);
      times.add(watch.elapsedMicroseconds);
    }
    _report('wordBoundaryLongWrap', {
      'rows': buffer.lines.length,
      ...distribution(times),
    });
  });

  testWidgets('copy a full scrollback in an agent pane', (tester) async {
    final session = await openPane(
      tester,
      _scrollback(10000),
      engine: 'claude',
    );
    final pane = tester.getCenter(find.byType(TerminalView));
    final buffer = session.terminal.buffer;
    final times = <int>[];
    for (var i = 0; i < 20; i++) {
      // Every row: the select-all chord takes only the screen.
      paneController(tester).setSelection(
        buffer.createAnchor(0, 0),
        buffer.createAnchor(session.terminal.viewWidth, buffer.height - 1),
      );
      times.add(await _rightClickCopy(tester, clipboard, pane));
    }
    _report('copyFullScrollback', {
      'rows': buffer.lines.length,
      ...distribution(times),
    });
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('copy a screen of rows', (tester) async {
    final session = await openPane(
      tester,
      _scrollback(10000),
      engine: 'claude',
    );
    final pane = tester.getCenter(find.byType(TerminalView));
    final buffer = session.terminal.buffer;
    final last = buffer.lines.length - 1;
    final times = <int>[];
    for (var i = 0; i < 200; i++) {
      paneController(tester).setSelection(
        buffer.createAnchor(0, last - 39),
        buffer.createAnchor(session.terminal.viewWidth, last),
      );
      times.add(await _rightClickCopy(tester, clipboard, pane));
    }
    _report('copyScreen', {'rowsSelected': 40, ...distribution(times)});
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('drag across a full-scrollback pane', (tester) async {
    final session = await openPane(
      tester,
      _scrollback(10000),
      engine: 'claude',
    );
    final width = session.terminal.viewWidth;
    final height = session.terminal.viewHeight;
    // Cells count from the scrollback's first row; the screen is its last.
    final top = session.terminal.buffer.height - height;
    final gesture = await tester.startGesture(
      cellCenter(tester, 0, top),
      kind: PointerDeviceKind.mouse,
    );
    final times = <int>[];
    for (var i = 0; i < 300; i++) {
      final to = cellCenter(tester, (i * 7) % width, top + (i * 3) % height);
      final watch = Stopwatch()..start();
      await gesture.moveTo(to);
      await tester.pump();
      times.add(watch.elapsedMicroseconds);
    }
    expect(paneController(tester).selection, isNotNull);
    await gesture.up();
    await tester.pump();
    // Lets copy on select's chip go before the test ends.
    await tester.pump(const Duration(seconds: 1));
    _report('dragMove', distribution(times));
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
}

/// A right-click on [at] with a selection, timed until the copy lands.
Future<int> _rightClickCopy(
  WidgetTester tester,
  FakeClipboard clipboard,
  Offset at,
) async {
  clipboard.text = null;
  final watch = Stopwatch()..start();
  await tester.tapAt(
    at,
    buttons: kSecondaryMouseButton,
    kind: PointerDeviceKind.mouse,
  );
  for (var pumps = 0; clipboard.text == null && pumps < 50; pumps++) {
    await tester.pump();
  }
  final elapsed = watch.elapsedMicroseconds;
  expect(clipboard.text, isNotEmpty);
  // Past the double-tap time, so the next right-click is a click of its own.
  await tester.pump(kDoubleTapTimeout);
  return elapsed;
}

/// [count] rows of what panes show: an agent's indented answers, box rows,
/// links, and every 50th row one long token that soft-wraps.
String _scrollback(int count) => [
  for (var i = 0; i < count; i++)
    if (i % 50 == 0)
      '/tmp/long$i/${List.generate(30, (j) => 'part$j').join('/')}'.padRight(
        300,
        'x',
      )
    else
      switch (i % 3) {
        0 => '  ⎿  src/app/f$i/main.ts:${i % 400}:5 — updated',
        1 => '│ $i │ /tmp/x$i │',
        _ => 'see https://example.com/a-$i/b?c=$i ok',
      },
].join('\r\n');

void _report(String name, Map<String, Object> numbers) => debugPrint(
  'TERMINAL_SELECTION_BENCH ${jsonEncode({'kind': 'headless_debug_event_loop', 'case': name, ...numbers})}',
);
