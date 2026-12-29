import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/claude_first_run.dart';
import 'package:harness_mobile/terminal/opencode_footer.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart';

/// Real engines' screens at a desktop window's 220 columns and a tile's 28 (#6210), taken with `tmux capture-pane -p` in
/// a container, its folders made up: `<engine>-<G|F|Ft|Fl><width>-<screen>.txt`, G an ordinary screen, F the first run,
/// Ft the folder's trust, Fl `/login`. Claude Code 2.1.358, Codex 0.180.0, OpenCode 1.19.6, Kilo 7.11.3.
const _captures = 'test/fixtures/engine-widths';

/// [name] as the phone's terminal holds it from the computer's keyframe (`synthesizeTmuxSnapshot`,
/// cli/src/lib/tmuxStream.ts): each row in its own place, on a screen no narrower than [TerminalSession.minCols].
({Terminal terminal, int cols}) _screen(String name) {
  final cols = int.parse(
    RegExp(r'-[A-Za-z]+(\d+)-').firstMatch(name)!.group(1)!,
  );
  final rows = [
    for (final line in File('$_captures/$name').readAsStringSync().split('\n'))
      line.trimRight(),
  ];
  while (rows.isNotEmpty && rows.last.isEmpty) {
    rows.removeLast();
  }
  final terminal = Terminal(maxLines: 1000)
    ..resize(
      cols.clamp(TerminalSession.minCols, TerminalSession.maxCols),
      rows.length.clamp(TerminalSession.minRows, TerminalSession.maxRows),
    );
  terminal.write(
    [
      '\x1b[?7l\x1b[H\x1b[2J',
      for (final (i, row) in rows.indexed) '\x1b[${i + 1};1H$row',
      '\x1b[?7h',
    ].join(),
  );
  return (terminal: terminal, cols: cols);
}

List<String> _answers(QuestionPaneView view) => [
  for (final row in view.rows) '${row.number}. ${row.label}',
];

void main() {
  group("OpenCode's footer", () {
    // Its made-up provider `Stub` is none of OpenCode's own, so it stays on the name, as the daemon reads it.
    for (final screen in ['idle', 'running', 'done']) {
      test('names the model at 220 columns ($screen)', () {
        final at = _screen('opencode-G220-$screen.txt');
        expect(opencodeFooter(at.terminal, cols: at.cols), (
          name: 'Stub Model Stub',
          effort: null,
        ));
      });

      // `Buil ·Stub Model S` over `d t`: OpenCode breaks the footer over two rows, and no name is on it.
      test('names none at 28 columns ($screen)', () {
        final at = _screen('opencode-G28-$screen.txt');
        expect(opencodeFooter(at.terminal, cols: at.cols), isNull);
      });
    }

    // Kilo's footer says `Code ·`, a mode OpenCode's has not; the chip reads the footer of OpenCode alone.
    for (final width in [220, 28]) {
      test("reads no model off Kilo's at $width columns", () {
        final at = _screen('kilo-G$width-idle.txt');
        expect(opencodeFooter(at.terminal, cols: at.cols), isNull);
      });
    }
  });

  group("Claude Code's first-run screens", () {
    for (final (name, shown) in [
      ('claude-F220-1.txt', true),
      ('claude-F220-2.txt', true),
      ('claude-F28-1.txt', true),
      ('claude-F28-2.txt', true),
      // `/login` asks the same as the first run.
      ('claude-Fl220-login.txt', true),
      // The offer of auto mode after it: a question, not a sign-in.
      ('claude-Fl220-1.txt', false),
      ('claude-Ft220-1.txt', true),
      ('claude-Ft28-1.txt', true),
    ]) {
      test('${shown ? 'seen' : 'not seen'} on $name', () {
        expect(
          claudeFirstRunOnScreen(
            _screen(name).terminal,
            folder: '/home/me/harnesses/shop',
          ),
          shown,
        );
      });
    }
  });

  group('the question pane', () {
    const colour = 'Which colour should the page header have from now on?';
    const colours = [
      '1. Keep the one we have now',
      '2. A dark blue, as in the logo of the page',
      '3. No colour at all',
    ];

    test("reads Claude Code's question at 220 columns", () {
      final view = readQuestionPane(
        _screen('claude-G220-question.txt').terminal,
        QuestionEngine.claude,
      )!;
      expect(view.question, colour);
      expect(_answers(view), colours);
      expect(view.whole, isTrue);
    });

    // At 28 columns its footer is `esc to cancel` alone, which says no dialog is open: the chat says it waits.
    test("reads none of Claude Code's question at 28 columns", () {
      expect(
        readQuestionPane(
          _screen('claude-G28-question.txt').terminal,
          QuestionEngine.claude,
        ),
        isNull,
      );
    });

    // Codex pads each answer's description into a column beside it; at 28 columns both wrap, side by side.
    for (final width in [220, 28]) {
      test("reads Codex's question at $width columns", () {
        final at = _screen('codex-G$width-question.txt');
        final view = readQuestionPane(at.terminal, QuestionEngine.codex)!;
        expect(view.question, colour);
        expect(_answers(view), [...colours, '4. None of the above']);
        expect(view.whole, isTrue);
        // A tap on any of its words, the wrapped ones too, is that answer.
        expect(
          [
            for (final band in questionAnswerLines(at.terminal, view))
              '${band.number}: ${band.last - band.first + 1}',
          ],
          width == 220
              ? ['1: 1', '2: 1', '3: 1', '4: 1']
              : ['1: 4', '2: 6', '3: 4', '4: 5'],
        );
      });
    }

    const reason =
        'Would you like to run the following command?\nEnvironment: local\n'
        'Reason: Make a made-up file for the page?\n';
    const approvals = [
      '1. Yes, proceed (y)',
      "2. Yes, and don't ask again for commands that start with "
          '`touch a-made-up-file-with-a-long-name.txt` (p)',
      '3. No, and tell Codex what to do differently (esc)',
    ];

    test("reads Codex's approval at 220 columns", () {
      final view = readQuestionPane(
        _screen('codex-G220-permission.txt').terminal,
        QuestionEngine.codex,
      )!;
      expect(
        view.question,
        '$reason\$ touch a-made-up-file-with-a-long-name.txt',
      );
      expect(_answers(view), approvals);
      expect(view.whole, isTrue);
    });

    // The command is shown as its rows are drawn; an answer wrapped after a hyphen is one word again.
    test("reads Codex's approval at 28 columns", () {
      final view = readQuestionPane(
        _screen('codex-G28-permission.txt').terminal,
        QuestionEngine.codex,
      )!;
      expect(
        view.question,
        '$reason\$ touch\na-made-up-file-with-a-lo\nng-name.txt',
      );
      expect(_answers(view), approvals);
      expect(view.whole, isTrue);
    });
  });
}
