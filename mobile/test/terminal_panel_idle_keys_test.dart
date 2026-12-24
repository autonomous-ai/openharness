import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/widgets/terminal_panel.dart';

import 'terminal_panel_fixture.dart';

/// A full-screen Claude Code session as a keyframe draws it: a transcript, then
/// its prompt box between two rules and its status line.
Uint8List claudeKeyframe({required int cols, required int rows}) {
  final rule = '─' * cols;
  final screen = [
    for (var row = 0; row < rows - 5; row++) '  line $row of the transcript',
    rule,
    '❯ ',
    rule,
    '',
    '  ⏵⏵ auto mode on (shift+tab to cycle)',
  ];
  final bytes = StringBuffer('\x1bc\x1b[?1049h\x1b[?7l\x1b[H\x1b[2J')
    ..write('\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h');
  for (var row = 0; row < rows; row++) {
    bytes.write('\x1b[${row + 1};1H${screen[row]}');
  }
  bytes.write('\x1b[${rows - 3};3H\x1b[?7h');
  return Uint8List.fromList(utf8.encode(bytes.toString()));
}

/// The phone scrolls Claude Code only when a person does.
///
/// It used to read ahead on its own: with the screen quiet it pressed Page Up
/// in Claude Code to fetch the rows above, and Page Down to come back. A
/// keyframe in between (the keyboard raised 0.6 s after the open, a take over)
/// dropped the way back, and Claude Code was left scrolled up on a screen
/// nobody had scrolled, new output under "Jump to bottom" (reported on a
/// Pixel 8a, 2026-12-24; the panel against Claude Code 2.1.358 in tmux: three
/// Page Ups and no Page Down).
void main() {
  testWidgets('a quiet Claude Code screen is sent no key', (tester) async {
    final notifier = panelNotifier();
    final keys = <String>[];
    final session = controllingSession(
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.add(utf8.decode(frame.bytes).replaceAll('\x1b', 'ESC'));
        }
        return true;
      },
    );
    addTearDown(() {
      session.dispose();
      notifier.dispose();
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 400,
            height: 600,
            child: TerminalPanel(
              notifier: notifier,
              session: session,
              focused: false,
            ),
          ),
        ),
      ),
    );
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: 's',
        seq: 0,
        bytes: claudeKeyframe(cols: 46, rows: 30),
        compressed: false,
        cols: 46,
        rows: 30,
      ),
    );
    expect(session.terminal.isUsingAltBuffer, isTrue);

    // Long past the quiet the read-ahead waited for.
    for (var elapsed = 0; elapsed < 10000; elapsed += 100) {
      await tester.pump(const Duration(milliseconds: 100));
    }

    expect(keys, isEmpty);
  });
}
