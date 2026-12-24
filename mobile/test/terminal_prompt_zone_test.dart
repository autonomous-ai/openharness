import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/terminal_prompt_zone.dart';
import 'package:xterm/xterm.dart';

/// A 40×12 screen holding [lines], with the cursor put on [cursorLine] the way
/// the program would put it there. Lines past the screen's height scroll into
/// history, so a line's index is its absolute buffer row either way.
Terminal _screen(
  List<String> lines, {
  required int cursorLine,
  bool alt = false,
}) {
  const rows = 12;
  final terminal = Terminal(maxLines: 200)..resize(40, rows);
  if (alt) terminal.write('\x1b[?1049h');
  terminal.write(lines.join('\r\n'));
  final firstOnScreen = max(0, lines.length - rows);
  terminal.write('\x1b[${cursorLine - firstOnScreen + 1};3H');
  return terminal;
}

List<int> _promptRows(Terminal terminal) => [
  for (var row = 0; row < terminal.buffer.height; row++)
    if (isPromptTap(terminal.buffer, row)) row,
];

/// A 42×12 screen with [text] written to it as a program would write it.
Terminal _raw(String text) => Terminal()
  ..resize(42, 12)
  ..write(text);

/// A program's colours, as a capture keeps them.
final _colours = RegExp('\x1b\\[[0-9;]*m');

/// A screen captured from the real program, drawn on a terminal of its own size with the cursor just
/// past the glyph of [promptRow], where the program keeps it.
Terminal _captured(List<String> rows, int promptRow) {
  final width = rows
      .map((row) => row.replaceAll(_colours, '').length)
      .reduce(max);
  return Terminal()
    ..resize(width + 1, rows.length)
    ..write(rows.join('\r\n'))
    ..write('\x1b[${promptRow + 1};3H');
}

List<File> _captures(String folder) => [
  for (final file in Directory(folder).listSync())
    if (file is File && file.path.endsWith('.txt')) file,
];

/// The row Claude Code's prompt is on in a capture, read off how it is drawn and not by its space:
/// the glyph, under a rule and with a rule below it. Null where no prompt stands.
int? _claudePromptRow(List<String> rows) {
  final plain = [for (final row in rows) row.replaceAll(_colours, '')];
  for (var row = plain.length - 1; row > 0; row--) {
    if (RegExp(r'^[❯>][ \u00a0]').hasMatch(plain[row]) &&
        plain[row - 1].startsWith('────') &&
        plain.skip(row + 1).any((below) => below.startsWith('────'))) {
      return row;
    }
  }
  return null;
}

/// What Codex draws under the conversation in its composer's place: a question or a list of answers,
/// a sign-in, or a notice with keys of its own.
final _codexView = RegExp(
  r'^\s*[›>]? ?\d+[.)] |submit|enter to continue|r retry|to resume it',
  caseSensitive: false,
);

/// The row Codex's composer is on in a capture, whichever its space: the last with its glyph, with
/// no view under it. Null where a view stands in its place.
int? _codexPromptRow(List<String> rows) {
  final plain = [
    for (final row in rows) row.replaceAll(_colours, '').trimRight(),
  ];
  final row = plain.lastIndexWhere(RegExp(r'^›(?:$|[ \u00a0])').hasMatch);
  return row < 0 ||
          plain
              .skip(row)
              .any((below) => _codexView.hasMatch(below.replaceFirst('› ', '')))
      ? null
      : row;
}

void main() {
  test('Codex: the prompt, a row of slack, and the footer under it', () {
    // As captured from a live Codex pane: the cursor sits on `› `.
    final terminal = _screen([
      for (var i = 0; i < 15; i++) '  answer line $i',
      '',
      '',
      '› Ask Codex to do anything',
      '',
      '  gpt-5.6-terra default · ~/work',
    ], cursorLine: 17);
    expect(_promptRows(terminal), [16, 17, 18, 19]);
  });

  test('a dictated sentence that wrapped counts from its first line', () {
    final terminal = _screen([
      '  the answer',
      '',
      '› check the payment flow and then',
      '  tell me which tests are failing',
      '  on the remote box',
      '',
      '  gpt-5.6-terra default · ~/work',
    ], cursorLine: 4);
    expect(_promptRows(terminal).first, 1);
    expect(isPromptTap(terminal.buffer, 0), isFalse);
  });

  test(
    'Claude Code: the rule over the box is the edge, not the text above',
    () {
      // As captured from a live Claude Code pane: alternate screen, cursor on `❯ `.
      final terminal = _screen(
        [
          '  Claude Code',
          '  ~/work',
          '',
          '',
          '─────────────────────',
          '❯ ',
          '─────────────────────',
          '  ⏵⏵ auto mode on',
        ],
        cursorLine: 5,
        alt: true,
      );
      expect(_promptRows(terminal).first, 4);
      expect(isPromptTap(terminal.buffer, 3), isFalse);
    },
  );

  test(
    'a cursor left under the input still reaches the foot of the screen',
    () {
      final terminal = _screen([
        for (var i = 0; i < 9; i++) 'output $i',
        '> type here',
        'footer',
        '',
      ], cursorLine: 11);
      expect(isPromptTap(terminal.buffer, 9), isTrue);
      expect(isPromptTap(terminal.buffer, 8), isFalse);
    },
  );

  group('a dialog drawn where the prompt was', () {
    // Claude Code with an MCP server's Accept/Decline open, as captured from a live pane
    // (openharness#1272): the prompt hidden, the cursor parked on the blank row under the footer.
    const dialog = [
      '  output',
      '',
      '────────────────────────────────────────',
      '  MCP server “x” requests your input',
      '',
      '  This SQL includes destructive op…',
      '',
      '  ❯ Accept    Decline',
      '',
      '  Esc to cancel · ↑/↓ to navigate',
      '',
      '',
    ];

    test('counts whole, from the rule over it down', () {
      final terminal = _screen(dialog, cursorLine: 10);
      expect(_promptRows(terminal).first, 2);
      // The buttons themselves, which the cursor alone left out.
      expect(isPromptTap(terminal.buffer, 7), isTrue);
      expect(isPromptTap(terminal.buffer, 1), isFalse);
    });

    test('keeps the cursor\'s zone where the host answers its rows itself', () {
      final terminal = _screen(dialog, cursorLine: 10);
      expect(isPromptTap(terminal.buffer, 7, wholeDialog: false), isFalse);
      expect(isPromptTap(terminal.buffer, 9, wholeDialog: false), isTrue);
    });

    test('a rule with no footer under it is output, not a dialog', () {
      final terminal = _screen([
        for (var i = 0; i < 4; i++) 'output $i',
        '----------------------------------------',
        'build ok',
        'tests ok',
        'lint ok',
        'deploy ok',
        'done',
        '',
        '',
      ], cursorLine: 11);
      expect(isPromptTap(terminal.buffer, 6), isFalse);
    });

    test('the prompt box under its rule is the prompt, not a dialog', () {
      final terminal = _screen(
        [
          '  answer',
          '',
          '────────────────────────────────────────',
          '❯ ',
          '────────────────────────────────────────',
          '  ⏵⏵ auto mode on (shift+tab to cycle)',
        ],
        cursorLine: 3,
        alt: true,
      );
      expect(_promptRows(terminal).first, 2);
      expect(isPromptTap(terminal.buffer, 1), isFalse);
    });
  });

  group('typedPromptText', () {
    test("reads Claude Code's prompt, its wrapped rows joined", () {
      final terminal = _raw(
        '─' * 42 +
            '\r\n❯ make a small web page that shows the date\r\n'
                '  and the time\r\n${'─' * 42}\r\n  ? for shortcuts\x1b[3;15H',
      );
      expect(
        typedPromptText(terminal.buffer, 'claude'),
        'make a small web page that shows the date and the time',
      );
    });

    test("reads Codex's prompt", () {
      final terminal = _raw('\r\n› Explain this project to me\r\n\x1b[2;29H');
      expect(
        typedPromptText(terminal.buffer, 'codex'),
        'Explain this project to me',
      );
    });

    test("reads OpenCode's box", () {
      final terminal = _raw(
        '  ┃\r\n  ┃  Run the tests\r\n  ┃\r\n  ┃  Build · Claude\x1b[2;19H',
      );
      expect(typedPromptText(terminal.buffer, 'opencode'), 'Run the tests');
    });

    test('nothing for an empty prompt or a placeholder', () {
      expect(typedPromptText(_raw('❯ \x1b[1;3H').buffer, 'claude'), isNull);
      final placeholder = _raw(
        '❯ \x1b[2mTry "fix lint errors"\x1b[0m\x1b[1;3H',
      );
      expect(typedPromptText(placeholder.buffer, 'claude'), isNull);
    });
  });

  group('emptyPromptAtCursor', () {
    test(
      'true on an empty prompt, and on one showing only its placeholder',
      () {
        expect(emptyPromptAtCursor(_raw('❯ \x1b[1;3H').buffer), isTrue);
        expect(
          emptyPromptAtCursor(
            _raw('› \x1b[2mAsk Codex to do anything\x1b[0m\x1b[1;3H').buffer,
          ),
          isTrue,
        );
      },
    );

    test('false once something is typed', () {
      expect(emptyPromptAtCursor(_raw('❯ hi\x1b[1;5H').buffer), isFalse);
    });

    test('false before the prompt is drawn, or with the cursor off it', () {
      expect(emptyPromptAtCursor(_raw('').buffer), isFalse);
      expect(
        emptyPromptAtCursor(_raw('Starting Claude Code…\r\n').buffer),
        isFalse,
      );
    });
  });

  group('cursorInPrompt', () {
    test("on Claude Code's and Codex's prompt, typed in or empty", () {
      expect(
        cursorInPrompt(_raw('❯ hello world\x1b[1;14H').buffer, 'claude'),
        isTrue,
      );
      expect(cursorInPrompt(_raw('❯ \x1b[1;3H').buffer, 'claude'), isTrue);
      expect(
        cursorInPrompt(_raw('› hello world\x1b[1;14H').buffer, 'codex'),
        isTrue,
      );
    });

    test('on a row the typed text wrapped onto', () {
      final terminal = _raw('❯ a long line that\r\n  wrapped\x1b[2;10H');
      expect(cursorInPrompt(terminal.buffer, 'claude'), isTrue);
    });

    test("inside OpenCode's box, and not left of its side", () {
      final box = '  ┃\r\n  ┃  hello world\r\n  ┃';
      expect(cursorInPrompt(_raw('$box\x1b[2;17H').buffer, 'opencode'), isTrue);
      expect(cursorInPrompt(_raw('$box\x1b[2;1H').buffer, 'opencode'), isFalse);
    });

    test('not on a status line under the prompt', () {
      final terminal = _raw(
        '${'─' * 42}\r\n❯ hi\r\n${'─' * 42}\r\n  ? for shortcuts\x1b[4;18H',
      );
      expect(cursorInPrompt(terminal.buffer, 'claude'), isFalse);
    });

    test('never for another engine', () {
      expect(cursorInPrompt(_raw('❯ hi\x1b[1;5H').buffer, 'gemini'), isFalse);
      expect(cursorInPrompt(_raw('❯ hi\x1b[1;5H').buffer, null), isFalse);
    });
  });

  group('a dialog where the prompt was', () {
    test(
      "a question's answer the cursor sits on is no prompt, empty or not",
      () {
        final dialog = _raw(
          ' Do you trust the files in this folder?\r\n\r\n'
          '❯ 1. Yes, proceed\r\n  2. No, exit\x1b[3;3H',
        );
        expect(emptyPromptAtCursor(dialog.buffer), isFalse);
        expect(cursorInPrompt(dialog.buffer, 'claude'), isFalse);
        expect(typedPromptText(dialog.buffer, 'claude'), isNull);
      },
    );
  });

  group('holdsPasteMarker', () {
    test("Claude Code's and Codex's paste markers", () {
      expect(holdsPasteMarker('fix [Pasted text #1 +12 lines]'), isTrue);
      expect(holdsPasteMarker('what is in [Image #2]'), isTrue);
      expect(holdsPasteMarker('[Pasted Content 1200 chars] read this'), isTrue);
    });

    test('nothing else', () {
      expect(holdsPasteMarker('make a small web page'), isFalse);
      expect(holdsPasteMarker('see [the docs] #1'), isFalse);
    });
  });

  /// Claude Code draws a no-break space after its glyph, and Codex a plain one.
  group('the space after the glyph', () {
    for (final (name, folders, promptRow, least) in [
      (
        'claude',
        [
          '../cli/src/engines/claude/__fixtures__',
          '../cli/src/lib/__fixtures__',
        ],
        _claudePromptRow,
        8,
      ),
      (
        'codex',
        ['../cli/src/engines/codex/__fixtures__'],
        _codexPromptRow,
        100,
      ),
    ]) {
      test(
        'is either one, in every capture of $name that holds its prompt',
        () {
          var found = 0;
          for (final file in folders.expand(_captures)) {
            final rows = file.readAsStringSync().trimRight().split('\n');
            final row = promptRow(rows);
            if (row == null) continue;
            found++;
            for (final space in [' ', '\u00a0']) {
              final screen = _captured([
                ...rows.take(row),
                rows[row].replaceFirstMapped(
                  RegExp('([❯>›])[ \u00a0]?'),
                  (glyph) => '${glyph[1]}$space',
                ),
                ...rows.skip(row + 1),
              ], row);
              final code = space.codeUnitAt(0);
              expect(
                cursorInPrompt(screen.buffer, name),
                isTrue,
                reason: '${file.path}, space $code',
              );
            }
          }
          expect(found, greaterThanOrEqualTo(least));
        },
      );
    }

    test('no other: a line that only begins like a prompt is not one', () {
      for (final space in ['\u2009', '\u202f', '\u3000']) {
        final line = _raw('❯${space}hello\x1b[1;9H');
        expect(cursorInPrompt(line.buffer, 'claude'), isFalse);
        expect(promptInputRange(line.buffer), isNull);
      }
    });
  });

  // OpenCode's box has no glyph. No capture of its own box is kept: this one is of Kilo, its fork.
  test('the box of OpenCode, as captured, is read as before', () {
    final rows = File(
      '../cli/src/engines/kilo/__fixtures__/draft-7.8.40-110x34.txt',
    ).readAsStringSync().trimRight().split('\n');
    final row = rows.indexWhere((row) => row.contains('half a thought'));
    final screen = _captured(rows, row)..write('\x1b[${row + 1};36H');
    expect(cursorInPrompt(screen.buffer, 'opencode'), isTrue);
    expect(typedPromptText(screen.buffer, 'opencode'), 'half a thought');
  });

  group("Claude Code's own prompt", () {
    const claude = '../cli/src/engines/claude/__fixtures__';

    /// A capture, with [typed] typed at its prompt.
    (Terminal, int) capture(String path, {String typed = ''}) {
      final rows = File(path).readAsStringSync().trimRight().split('\n');
      final row = _claudePromptRow(rows)!;
      return (_captured(rows, row)..write(typed), row);
    }

    for (final size in ['120', '60']) {
      test(
        'is the row the cursor is on, not the line of the conversation above '
        'it that begins with the same glyph ($size)',
        () {
          final path = '$claude/renamed-session-2.1.317-$size.txt';
          final (empty, row) = capture(path);
          final above = [
            for (var y = 0; y < row; y++)
              if (empty.buffer.lines[y].getText().startsWith('❯ ')) y,
          ];
          expect(above, hasLength(1), reason: 'the capture holds such a line');
          expect(emptyPromptAtCursor(empty.buffer), isTrue);
          expect(typedPromptText(empty.buffer, 'claude'), isNull);
          expect(promptRowsBound(empty.buffer), empty.buffer.height - row);

          final (typed, _) = capture(path, typed: 'fix it');
          expect(emptyPromptAtCursor(typed.buffer), isFalse);
          expect(typedPromptText(typed.buffer, 'claude'), 'fix it');
          expect(
            promptInputRange(typed.buffer),
            BufferRangeLine(CellOffset(2, row), CellOffset(8, row)),
          );
        },
      );
    }

    test('holds the words alone, wrapped rows included', () {
      final (screen, row) = capture(
        '$claude/multiline-draft-dialog-words-2.1.339-100x30.txt',
      );
      final range = promptInputRange(screen.buffer)!;
      expect(range.begin, CellOffset(2, row));
      expect(range.end.y, greaterThan(row));
      expect(
        screen.buffer.getText(range),
        startsWith('please look at the deploy script before tomorrow'),
      );
    });

    test('inside the box older ones draw, holds the words alone', () {
      final screen = _raw(
        '╭────────────╮\r\n│ >\u00a0fix it   │\r\n╰────────────╯\x1b[2;11H',
      );
      expect(
        promptInputRange(screen.buffer),
        BufferRangeLine(const CellOffset(4, 1), const CellOffset(10, 1)),
      );
      final empty = _raw(
        '╭────────────╮\r\n│ >\u00a0         │\r\n╰────────────╯\x1b[2;5H',
      );
      expect(emptyPromptAtCursor(empty.buffer), isTrue);
    });

    test('is empty with blanks drawn after it', () {
      final (screen, _) = capture(
        '$claude/sandbox-network-blocked-notice-2.1.351-100x30.txt',
      );
      expect(promptInputRange(screen.buffer), isNull);
      expect(emptyPromptAtCursor(screen.buffer), isTrue);
    });

    test(
      "is empty with the editor's chip alone in it, and the chip is not among "
      'the words after it',
      () {
        const chip = '../cli/src/lib/__fixtures__/claude-ide-chip-idle.txt';
        final (alone, row) = capture(chip);
        expect(emptyPromptAtCursor(alone.buffer), isTrue);
        expect(typedPromptText(alone.buffer, 'claude'), isNull);

        final (screen, _) = capture(chip, typed: '\x1b[12Cfix it');
        expect(typedPromptText(screen.buffer, 'claude'), 'fix it');
        expect(promptInputRange(screen.buffer)!.begin, CellOffset(14, row));

        // On a phone's narrow pane it wraps.
        const wrapped =
            '❯\u00a0[⧉ Selected 3 lines from\r\n  terminal_session.dart]';
        final narrow = _raw('$wrapped\x1b[1;3H');
        expect(emptyPromptAtCursor(narrow.buffer), isTrue);
        final words = _raw('$wrapped fix it\x1b[2;32H');
        expect(typedPromptText(words.buffer, 'claude'), 'fix it');
      },
    );

    test('one that never closes hides no words: the prompt is not empty', () {
      final screen = _raw('❯\u00a0[⧉ In a very… fix it\x1b[1;24H');
      expect(emptyPromptAtCursor(screen.buffer), isFalse);
      expect(typedPromptText(screen.buffer, 'claude'), endsWith('fix it'));
    });
  });
}
