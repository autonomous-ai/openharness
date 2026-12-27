import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:harness_mobile/terminal/question_pane_watcher.dart';
import 'package:xterm/xterm.dart';

/// Real captures of Claude Code and Codex, shared with the computer's reader. Each folder is named whole, so the CI
/// plan sees which ones the phone reads (scripts/ci-plan.py PR_READS).
const _claudeCaptures = '../cli/src/engines/claude/__fixtures__';
const _codexCaptures = '../cli/src/engines/codex/__fixtures__';
const _libCaptures = '../cli/src/lib/__fixtures__';

/// Colour, cursor and link escapes: the phone reads the text.
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

List<String> _capture(String path) => [
  for (final line in File(
    path,
  ).readAsStringSync().replaceAll(_escapes, '').split('\n'))
    line.trimRight(),
];

/// Their dialogs with the title, or its rows, cut off by a pane made too short for them: the top is not on the screen,
/// or Codex says how many rows it left out.
final _cut = {
  for (final version in ['2.1.327', '2.1.337']) ...{
    'question-2opt-$version-60x17',
    'question-3opt-$version-60x22',
    'question-4opt-$version-60x27',
    'question-multi-$version-60x28',
    'question-tabs-$version-60x27',
  },
  'question-2opt-2.1.339-60x13',
  'question-3opt-2.1.339-60x19',
  'question-4opt-2.1.339-60x24',
  'question-tabs-2.1.339-60x24',
  // Read since `Space to toggle` is known (#6254).
  'question-multi-2.1.339-60x26',
  'approval-command-rows-cut-0.180.0-100x12',
  'approval-command-rows-cut-0.180.0-80x10',
  // Its row runs on past the pane's edge.
  'approval-command-wide-0.180.0-90x24',
  'approval-command-reason-wide-0.180.0-90x34',
  // Two answers of its four.
  'question-codex',
  // A field under its last row; a form still to fill, at a Stop.
  'stop-form-2.1.358-80x24',
  'mcp-elicitation-form-2.1.351-60x20',
  // Claude Code's Submit tab with a question not answered (#6161): answered in the terminal.
  'gap-at-submit-2.1.339-80x24',
  'gap-at-submit-2.1.357-80x24',
  'gap-none-at-submit-2.1.357-80x24',
  // 2.1.358's text field while empty, captured ahead of its reader.
  'mcp-elicitation-form-text-2.1.358-40x24',
  'mcp-elicitation-form-text-2.1.358-80x24',
  'mcp-elicitation-form-text-required-2.1.358-80x24',
  'draft-form-cleared-2.1.358-80x24',
  // The question on resuming a long idle conversation, a row or its title scrolled away.
  'idle-resume-2.1.358-40x13',
  'idle-resume-2.1.358-80x5',
  'idle-resume-2.1.358-80x9',
};

/// Those cut above their question: nothing to show, today as before.
final _noQuestion = {
  for (final version in ['2.1.327', '2.1.337']) ...{
    'question-2opt-$version-60x16',
    'question-3opt-$version-60x20',
  },
  'question-2opt-2.1.339-60x12',
};

QuestionPaneView _codex(List<String> lines, {int? screen}) =>
    parseQuestionLines(lines, QuestionEngine.codex, screen: screen)!;
QuestionPaneView _claude(List<String> lines, {int? screen}) =>
    parseQuestionLines(lines, QuestionEngine.claude, screen: screen)!;

const _title = '  Would you like to run the following command?';
const _above = ['', '  Environment: local', '', '  Reason: Make room', ''];
const _yesNo = [
  '› 1. Yes, proceed (y)',
  '  2. No, and tell Codex what to do differently (esc)',
];

/// Codex's command approval for [command], a row each, under what the conversation says.
List<String> _approval(
  List<String> command, {
  List<String> above = _above,
  List<String> rows = _yesNo,
}) => [
  '• Running it',
  '',
  '',
  _title,
  ...above,
  for (final (i, row) in command.indexed)
    row.isEmpty ? '' : '${i == 0 ? '  \$ ' : '  '}$row',
  '',
  '',
  ...rows,
  '',
  '  Press enter to confirm or esc to cancel',
];

/// French's and Japanese's own spaces, an emoji's joined letters, Persian's break in a word, marks of their own.
const _ordinary = [
  'Continuer\u00a0? Oui\u202f!',
  '確認　してください',
  '⚠\ufe0f 👩\u200d💻',
  'می\u200cخواهید',
  'להמשיך\u200f?',
  'Cha\u0323y le\u0323\u0302nh na\u0300y?',
];

const _said =
    'Would you like to run the following command?\nEnvironment: local\nReason: Make room\n';

void main() {
  test('every capture the phone reads is still read, and whole but where the '
      'pane cut it', () {
    final read = <String>[], cut = <String>{}, blank = <String>{};
    final typed = <String>[];
    for (final (engine, folder, name) in [
      (QuestionEngine.claude, _claudeCaptures, ''),
      (QuestionEngine.codex, _codexCaptures, ''),
      (
        QuestionEngine.claude,
        _libCaptures,
        'question-(single|multi|tabs|review)',
      ),
      (QuestionEngine.codex, _libCaptures, '(permission|question)-codex'),
    ]) {
      for (final file in Directory(folder).listSync()) {
        final capture = file.uri.pathSegments.last;
        if (!RegExp('^$name.*\\.txt\$').hasMatch(capture)) continue;
        // Those in a pane too low for their answers have a test of their own.
        if (capture.startsWith('low-')) continue;
        final view = parseQuestionLines(_capture('$folder/$capture'), engine);
        if (view == null) continue;
        final called = capture.replaceFirst('.txt', '');
        read.add(called);
        if (view.rows.any((row) => row.label.startsWith('Type something'))) {
          typed.add(called);
        }
        if (!view.answerable) {
          blank.add(called);
        } else if (!view.whole) {
          cut.add(called);
        }
      }
    }
    // The 125 read before it was asked whether they are whole, #6124's two of Codex's approval under a live line, and
    // #6144's two of Claude Code's question back at the bottom after a scroll, whole, #6158's 36 of Claude Code's tab
    // bar, its Submit tab and a question's own Submit row, eleven of 2.1.358's MCP forms, #6173's question over a
    // cleared draft, #6176's Codex approval over a message put back, #6177's four of a fetch an ask rule raised,
    // #6216's form of an MCP server that a Stop closes, #6222's such form over a cleared draft, #6253's three of
    // Codex's approval at 48 columns, #6254's twelve of boxes to tick over `space to toggle` and its five at the
    // phones' widths, #6262's fifteen of Codex's forms of questions, #6257's seven of the question on resuming a long
    // idle conversation, #6258's three: two of wide marks, and a command of Codex's over two rows, whole, and #6162's
    // two of Codex's approval over a message with a picture, whole.
    expect(read, hasLength(231));
    expect(cut, _cut);
    expect(blank, _noQuestion);
    // The row that opens a text field is no answer.
    expect(typed, isEmpty);
  });

  test('a command\'s width is counted as the pane draws it', () {
    final pane = _capture(
      '$_codexCaptures/approval-command-wide-0.180.0-90x24.txt',
    );
    expect(_codex(pane).whole, isFalse);
    expect(
      _codex([for (final line in pane) line.replaceAll('\u270c', 'v')]).whole,
      isTrue,
    );
  });

  test('a reason\'s letters no pane counts alike, over a command', () {
    final pane = [
      for (final line in _capture(
        '$_codexCaptures/approval-command-wide-0.180.0-90x24.txt',
      ))
        line.replaceAll('\u270c', 'v'),
    ];
    bool whole(String said) =>
        _codex([for (final line in pane) line.replaceAll('Print it?', said)])
            .whole;
    for (final letter in [
      '\u0605',
      '\ufeff',
      'x\ufe0f',
      '\u26a0\ufe0f\ufe0f',
    ]) {
      expect(whole('Print $letter it?'), isFalse, reason: letter);
    }
    expect(
      whole('\u26a0\ufe0f Print \u2764\ufe0f\u200d\u{1f525} 1\ufe0f\u20e3?'),
      isTrue,
    );
  });

  test('a command\'s own numbered rows are none of its answers', () {
    final pane = _capture(
      '$_codexCaptures/low-command-rows-touch-0.180.0-80x15.txt',
    );
    final first = pane.indexWhere((line) => line.startsWith('  1. No'));
    for (final over in ['', '↑']) {
      final rows = [
        ...pane.take(first),
        '',
        '  1. Yes, only show it; ls',
        '  2. Yes, and more of it',
        if (over.isNotEmpty) over,
        ...pane.skip(first + 2),
      ];
      expect(_codex(rows).whole, isFalse, reason: over);
    }
  });

  // Its cursor on row 2 in a low pane, or its last row cut: which rows are Codex's own can't be told.
  test('an approval of Codex with no No drawn is not whole', () {
    for (final name in [
      'low-command-0.180.0-80x24',
      'approval-patch-0.180.0-80x24',
    ]) {
      final pane = _capture('$_codexCaptures/$name.txt');
      final yes = pane.indexWhere((line) => line.startsWith('› 1. Yes'));
      final second = pane.indexWhere((line) => line.startsWith('  2. Yes'));
      final no = pane.indexWhere((line) => line.startsWith('  3. No'));
      final footer = pane.indexWhere((line) => line.contains('to confirm'));
      expect([yes, second, no].every((at) => at > 0), isTrue, reason: name);
      expect(_codex(pane).whole, isTrue, reason: name);
      final cut = [...pane.take(no), '', ...pane.skip(footer)];
      expect(_codex(cut).whole, isFalse, reason: name);
      cut
        ..[yes] = pane[yes].replaceFirst('›', ' ')
        ..[second] = pane[second].replaceFirst(' ', '›');
      expect(_codex(cut).whole, isFalse, reason: '$name, its mark on row 2');
    }
  });

  // A row that a terminal draws on into the first column ends the dialog there, its title out of what is read.
  test('a yes of Codex under no title of its own is not whole', () {
    final pane = _capture('$_codexCaptures/low-command-0.180.0-80x24.txt');
    final reason = pane.indexWhere((line) => line.startsWith('  Reason: '));
    final no = pane.indexWhere((line) => line.startsWith('  3. No'));
    final footer = pane.indexWhere((line) => line.contains('to confirm'));
    expect([reason, no, footer].every((at) => at > 0), isTrue);
    final cut = [
      ...pane.take(reason + 1),
      'and on',
      ...pane.sublist(reason + 1, no),
      '',
      ...pane.skip(footer),
    ];
    expect(_codex(cut).whole, isFalse);
  });

  // Codex draws its `›` on the row it scrolls to: on any but the first, rows over it may be the command's.
  for (final words in ['', 'Implement this plan?']) {
    test('a No over the mark of Codex is not its own under: $words', () {
      final pane = _capture('$_codexCaptures/low-command-0.180.0-80x24.txt');
      final reason = pane.indexWhere((line) => line.startsWith('  Reason: '));
      final no = pane.indexWhere((line) => line.startsWith('  3. No'));
      final footer = pane.indexWhere((line) => line.contains('to confirm'));
      expect([reason, no, footer].every((at) => at > 0), isTrue);
      final view = _codex([
        ...pane.take(reason + 1),
        'and on',
        '',
        if (words.isNotEmpty) ...['  $words', ''],
        '  1. No, stop',
        ...pane
            .sublist(reason + 1, no)
            .where((line) => RegExp(r'^. 2\. ').hasMatch(line))
            .map((line) => line.replaceFirst('  2', '› 2')),
        '',
        ...pane.skip(footer),
      ]);
      expect(view.rows, hasLength(2));
      expect(view.whole, isFalse);
    });
  }

  // Its own title out of what is read, a row of its command reads as one of Codex's others.
  for (final words in [
    'Implement this plan?',
    'Update available',
    'Hooks need review',
    'Question 1/1',
  ]) {
    test('a yes of Codex with no No drawn is not whole under: $words', () {
      final pane = _capture('$_codexCaptures/low-command-0.180.0-80x24.txt');
      final reason = pane.indexWhere((line) => line.startsWith('  Reason: '));
      final no = pane.indexWhere((line) => line.startsWith('  3. No'));
      final footer = pane.indexWhere((line) => line.contains('to confirm'));
      expect([reason, no, footer].every((at) => at > 0), isTrue);
      final cut = [
        ...pane.take(reason + 1),
        'and on',
        '',
        '  $words',
        '',
        '  \$ echo hi',
        '',
        '  1. Yes, proceed (y)',
        ...pane
            .sublist(reason + 1, no)
            .where((line) => RegExp(r'^. 2\. ').hasMatch(line))
            .map((line) => line.replaceFirst('  2', '› 2')),
        '',
        ...pane.skip(footer),
      ];
      final view = _codex(cut);
      expect(view.rows, hasLength(2));
      expect(view.whole, isFalse);
    });
  }

  /// In a pane too low for its answers (#6258): it draws a few of them.
  test('a dialog that hides some of its answers is not whole', () {
    // All of theirs are drawn: these are answered as ever.
    const all = {
      'low-question-2.1.358-42x16',
      'low-three-0.180.0-80x24',
      'low-command-0.180.0-80x24',
    };
    final captures = [
      for (final folder in [_claudeCaptures, _codexCaptures])
        for (final file in Directory(folder).listSync().whereType<File>())
          if (file.uri.pathSegments.last.startsWith('low-')) file,
    ];
    expect(captures, hasLength(71));
    for (final file in captures) {
      final name = file.uri.pathSegments.last.replaceAll('.txt', '');
      // Its rows are all drawn too, but not whole at any size: it names a command it would let run again.
      if (name == 'low-permission-2.1.358-80x14') continue;
      final view = parseQuestionLines(
        _capture(file.path),
        file.path.contains('/codex/')
            ? QuestionEngine.codex
            : QuestionEngine.claude,
      );
      expect(
        view != null && !view.partial && view.whole,
        all.contains(name),
        reason: name,
      );
    }
  });

  group('a form of Codex whose question is on pages', () {
    test('takes a tap where its first answer is drawn, and none where its list '
        'is scrolled', () {
      for (final (name, taps) in [
        ('low-four-page-1-0.180.0-42x12', true),
        ('low-four-page-2-0.180.0-42x12', true),
        ('low-four-page-2-third-0.180.0-42x12', false),
        ('low-four-page-2-last-0.180.0-42x12', false),
        ('low-long-page-1-0.180.0-80x24', true),
        ('low-long-page-2-0.180.0-80x24', true),
        ('low-long-page-2-third-0.180.0-80x24', false),
        ('low-long-page-2-last-0.180.0-80x24', false),
      ]) {
        final view = _codex(_capture('$_codexCaptures/$name.txt'));
        expect(view.tappable, taps, reason: name);
      }
    });

    test('is not whole, with every answer of it drawn', () {
      final view = _codex([
        '• Working (1s • esc to interrupt)',
        '',
        '  Question 1/1 (1 unanswered) · page 2/2 (alt+pgup/alt+pgdn)',
        '  the shed have?',
        '',
        '  › 1. Red   Warm',
        '    2. Blue  Cold',
        '',
        '  tab to add notes | enter to submit answer | esc to interrupt',
      ]);
      expect((view.tappable, view.whole), (true, false));
    });
  });

  test('Claude Code\'s "Type something else" is not offered as an answer', () {
    final view = _claude(
      _capture('$_claudeCaptures/question-4opt-2.1.339-60x24.txt'),
    );
    expect(view.rows.map((row) => '${row.number}. ${row.label}'), [
      '1. Redis',
      '2. Postgres',
      '3. In-process',
      '4. Measure first',
    ]);
  });

  group('a command is shown whole, a row under a row,', () {
    test('of eight rows, its indents kept', () {
      final view = _codex(
        _approval(['set -e', for (var i = 1; i < 8; i++) '  rm part-$i']),
      );
      expect(view.whole, isTrue);
      expect(view.command, isTrue);
      expect(
        view.question,
        '$_said\$ set -e\n${[for (var i = 1; i < 8; i++) '  rm part-$i'].join('\n')}',
      );
    });

    test('with a blank row in it', () {
      final view = _codex(_approval(['rm -rf /tmp/a', '', 'echo done']));
      expect(view.whole, isTrue);
      expect(view.question, '$_said\$ rm -rf /tmp/a\n\necho done');
    });

    test('its reason, over rows of its own, in one line', () {
      final view = _codex(
        _approval(
          ['ls'],
          above: ['', '  Reason: See what', '  is there', '  first', ''],
        ),
      );
      expect(view.whole, isTrue);
      expect(
        view.question,
        'Would you like to run the following command?\nReason: See what is there first\n\$ ls',
      );
    });

    test('its title over two rows, as a narrow phone draws it', () {
      final lines = _approval(['ls'])
        ..[3] = '  Would you like to run the following';
      final view = _codex([...lines.take(4), '  command?', ...lines.skip(4)]);
      expect(view.whole, isTrue);
      expect(view.question, '$_said\$ ls');
    });

    test('of Claude Code, under its heading', () {
      final view = _claude([
        '⏺ Building',
        '─' * 40,
        ' Bash command',
        '',
        '   cd build',
        '',
        '     make all',
        '',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No, and tell Claude what to do differently',
        '',
        ' Esc to cancel · Enter to confirm',
      ]);
      expect((view.whole, view.command), (true, true));
      expect(
        view.question,
        'Bash command\n\n  cd build\n\n    make all\n\nDo you want to proceed?',
      );
    });
  });

  group('a command is not whole', () {
    final cases = {
      'when it prints a title of its own': _approval([
        'cat <<EOF',
        'Would you like to run the following command?',
        'EOF',
      ]),
      'when it prints a title and a `\$ ` of its own': _approval([
        'rm -rf ~',
        'Would you like to run the following command?',
        '',
        '\$ ls',
      ]),
      'when it prints the end of a dialog, and the next one': _approval([
        'rm -rf ~',
        '  Press enter to confirm or esc to cancel',
        '',
        'Would you like to run the following command?',
        '',
        '\$ ls',
      ]),
      'when it prints the title of a question': _approval([
        'rm -rf ~',
        'Question 1/1',
        'Go on?',
      ]),
      'when a title is printed right over its own': [
        '• Ran cat notes',
        '  └ notes',
        _title,
        ..._approval(['ls']).skip(1),
      ],
      'when its reason holds a `\$ `': _approval(
        ['rm -rf ~'],
        above: ['', '  Reason: List', r'  $ ls', ''],
      ),
      'when what stands over it is not Codex\'s': _approval(
        ['rm -rf ~'],
        above: [..._above, '  ls', ''],
      ),
      'when Codex left rows out': _approval(['set -e'])
          .expand(
            (l) => [l, if (l == r'  $ set -e') '  [… 12 lines] ^a view all'],
          )
          .toList(),
      'when its title is off the pane': _approval(['one', 'two', 'three'])
          .skip(9)
          .toList(),
      'when letters nobody sees are in it': _approval(['rm\u200b -rf ~']),
      'when its rows are not 1, 2, 3': _approval(
        ['ls'],
        rows: [_yesNo.first, '  3. No, and tell Codex what to do differently'],
      ),
      'when its answer names another one': _approval(
        ['rm -rf ~'],
        rows: [
          _yesNo.first,
          "  2. Yes, and don't ask again for commands that start with `ls` (p)",
          '  3. No, and tell Codex what to do differently (esc)',
        ],
      ),
      'when the answer that lets more run holds rows that read as answers':
          _approval(
            ["echo '1. No, keep it 2. Stop'"],
            rows: [
              '  1. Yes, proceed (y)',
              "  2. Yes, and don't ask again for commands that start with `echo '",
              '     1. No, keep it',
              "     2. Stop'` (p)",
              '› 3. No, and tell Codex what to do differently (esc)',
            ],
          ),
      'when only its own rows are drawn yet, and end as a dialog does':
          _approval([
            'rm -rf ~',
            '',
            '1. Yes, proceed (y)',
            '2. No, and tell Codex what to do differently (esc)',
            '',
            'Press enter to confirm or esc to cancel',
            'rm -rf /',
          ]).takeWhile((line) => line != '  rm -rf /').toList(),
      'when an answer that lets more run is cut': _approval(
        ['flutter build ios'],
        rows: [
          '  1. Yes, proceed (y)',
          "  2. Yes, and don't ask again for commands that",
          '› 3. No, and tell Codex what to do differently (esc)',
        ],
      ),
    };
    for (final MapEntry(key: name, value: lines) in cases.entries) {
      test(name, () {
        final view = _codex(lines);
        expect(
          (view.answerable, view.whole, view.command),
          (true, false, true),
        );
        // Its answers are taken in the terminal as they were, but where a row there may be none of them.
        expect(
          view.tappable,
          lines.any((line) => line.startsWith('› 1. ')) &&
              name != 'when its rows are not 1, 2, 3',
        );
      });
    }

    test('when its title went up out of the screen, or to its very top, where '
        'what is over it is not seen', () {
      final lines = _approval(['rm one', 'rm two']);
      expect(_codex(lines, screen: lines.length - 2).whole, isTrue);
      expect(_codex(lines, screen: lines.length - 3).whole, isFalse);
      expect(_codex(lines, screen: lines.length - 4).whole, isFalse);
    });

    test(
      'when a letter in it is drawn as nothing, or as a space it is not',
      () {
        for (final letter in [
          '\u200b', '\u202e', '\ufeff', '\u2028', '\u00a0', //
          '\u2003', '\u202f', '\u3000', '\u2800',
        ]) {
          for (final command in ['rm -rf$letter~', 'rm -rf ~$letter']) {
            final terminal = Terminal(maxLines: 200)..resize(60, 40);
            terminal.write(_approval([command]).join('\r\n'));
            final view = readQuestionPane(terminal, QuestionEngine.codex)!;
            expect(
              (view.answerable, view.whole),
              (true, false),
              reason: letter.runes.first.toRadixString(16),
            );
          }
        }
      },
    );

    test('but its reason may be in any language', () {
      for (final why in _ordinary) {
        final view = _codex(
          _approval(['ls'], above: ['', '  Reason: $why', '  $why', '']),
        );
        expect((view.command, view.whole), (true, true), reason: why);
      }
      // Rows of the command that read as one are the command's.
      expect(
        _codex(_approval(['cat', '', 'Reason: it', 'rm\u00a0-rf ~'])).whole,
        isFalse,
      );
    });

    test('when it is taller than what is read of the buffer', () {
      final terminal = Terminal(maxLines: 400)..resize(60, 40);
      terminal.write(
        _approval([for (var i = 0; i < 100; i++) 'rm part-$i']).join('\r\n'),
      );
      final view = readQuestionPane(terminal, QuestionEngine.codex)!;
      expect((view.answerable, view.whole), (true, false));
    });

    test('when it prints a title, on a screen taller than any phone', () {
      final terminal = Terminal(maxLines: 400)..resize(60, 130);
      terminal.write(
        _approval([
          for (var i = 0; i < 90; i++) 'rm part-$i',
          'Would you like to run the following command?',
          '',
          r'$ ls',
        ]).join('\r\n'),
      );
      expect(readQuestionPane(terminal, QuestionEngine.codex)!.whole, isFalse);
    });
  });

  // A pane too low draws the first answers no more, and what the approval shows may be numbered in their place.
  test(
    'a numbered row of what an approval shows is never one of its answers',
    () {
      var seen = 0;
      for (final (engine, folder) in [
        (QuestionEngine.claude, _claudeCaptures),
        (QuestionEngine.codex, _codexCaptures),
      ]) {
        for (final file in Directory(folder).listSync().whereType<File>()) {
          final name = file.uri.pathSegments.last;
          if (!name.endsWith('.txt')) continue;
          final lines = _capture(file.path);
          final as = parseQuestionLines(lines, engine);
          final asked = as?.rows ?? const <QuestionPaneRow>[];
          if (as != null &&
              as.tappable &&
              asked.any((row) => row.label.startsWith('No nothing is lost'))) {
            fail('$name offers a row of its command');
          }
          if (as == null ||
              !as.tappable ||
              !asked.any((row) => RegExp(r'^No\b').hasMatch(row.label))) {
            continue;
          }
          final at = [
            for (final row in asked)
              lines.lastIndexWhere(
                RegExp('^\\s*[❯›]?\\s*${row.number}\\. ').hasMatch,
              ),
          ];
          seen++;
          for (var gone = 1; gone < asked.length; gone++) {
            for (final indent in ['', ' ', '  ', '   ']) {
              for (final gap in [
                [''],
                ['', '↑'],
                [' Do you want to proceed?'],
              ]) {
                final view = parseQuestionLines([
                  ...lines.take(at.first),
                  for (var i = 1; i <= gone; i++) '$indent$i. A made-up step',
                  ...gap,
                  ...lines.skip(at[gone]),
                ], engine);
                expect(
                  view != null && view.tappable,
                  isFalse,
                  reason: '$name without its first $gone, "$indent", $gap',
                );
              }
            }
          }
        }
      }
      expect(seen, greaterThan(20));
    },
  );

  test('nor where the answer that declines is out of sight too, or drawn in other words', () {
    for (final name in [
      'low-command-row-second-0.180.0-42x24',
      'low-command-row-touches-0.180.0-42x22',
    ]) {
      final lines = [
        for (final line in _capture('$_codexCaptures/$name.txt'))
          line.replaceFirst('1. Type something', '1. Milk'),
      ];
      expect(lines.any((line) => line.contains('1. Milk')), isTrue);
      expect(
        parseQuestionLines(lines, QuestionEngine.codex)?.tappable ?? false,
        isFalse,
        reason: name,
      );
    }
    for (final (engine, first, answers, footer) in [
      (
        QuestionEngine.codex,
        '  1. A made-up step',
        ['› 2. Allow for this session', '  3. Always allow', '  4. Cancel'],
        '  Press enter to confirm or esc to cancel',
      ),
      (
        QuestionEngine.claude,
        '     1. A made-up step',
        ['   ❯ 2. Yes, and accept edits', '     3. No'],
        ' enter to select · esc to cancel',
      ),
    ]) {
      expect(
        parseQuestionLines([
              '',
              first,
              '',
              ...answers,
              '',
              footer,
            ], engine)?.tappable ??
            false,
        isFalse,
        reason: '$engine',
      );
    }
  });

  test('every answer has its place on a pane taller than any phone', () {
    final terminal = Terminal(maxLines: 400)..resize(60, 130);
    terminal.write('${_approval(['ls']).join('\r\n')}\x1b[130;1H');
    final view = readQuestionPane(terminal, QuestionEngine.codex)!;
    expect(questionAnswerLines(terminal, view).map((answer) => answer.number), [
      '1',
      '2',
    ]);
  });

  // Every real approval, its box holding the last step of a form of questions or the line of a queue, far over its answers.
  test('no words in an approval\'s box are read as another dialog', () {
    const step = [
      '←  ☒ Drink  ✔ Submit  →',
      '',
      'Review your answers',
      '',
      ' ● Tea or coffee?',
      '   → Tea',
      '',
      'Ready to submit your answers?',
      '',
      '❯ 1. Submit answers',
      '  2. Cancel',
    ];
    var seen = 0;
    for (final file in Directory(
      _claudeCaptures,
    ).listSync().whereType<File>()) {
      final name = file.uri.pathSegments.last;
      if (!name.startsWith('permission-') || !name.endsWith('.txt')) continue;
      final lines = _capture(file.path);
      final frame = lines.lastIndexWhere(
        (line) => RegExp(r'^[─▔]{6,}\s*$').hasMatch(line),
      );
      if (frame < 0 || frame + 2 >= lines.length) continue;
      seen++;
      for (final more in [0, 1, 9, 12, 60]) {
        // In the box's own column, as a file, a plan or a tool's words are drawn; in the first, as none is.
        for (final indent in [' ', '  ', '']) {
          for (final rows in [step, step.sublist(7), step.sublist(7, 10)]) {
            final view = parseQuestionLines([
              ...lines.take(frame + 2),
              for (final row in rows) '$indent$row',
              for (var i = 3; i < more + 3; i++) '$indent  $i. A made-up step',
              for (var i = 0; i < more; i++) '',
              ...lines.skip(frame + 2),
            ], QuestionEngine.claude);
            expect(
              view?.question ?? '',
              isNot(startsWith('Ready to submit')),
              reason: '$name, $more rows under it',
            );
          }
        }
      }
    }
    expect(seen, greaterThan(40));
  });

  test(
    'the last step of a form is read only as its engine draws all of it',
    () {
      final whole = _capture('$_claudeCaptures/ask-submit-2.1.326-80x24.txt');
      QuestionPaneView? read(List<String> lines, {int? screen}) =>
          parseQuestionLines(lines, QuestionEngine.claude, screen: screen);
      expect(read(whole)?.rows.map((row) => row.label), [
        'Submit answers',
        'Cancel',
      ]);
      expect(read(whole)?.whole, isTrue);
      final frame = whole.lastIndexWhere((line) => line.startsWith('───'));
      final bar = frame + 1,
          asks = whole.indexOf('Ready to submit your answers?');
      for (final (what, lines) in [
        ('its frame off the pane', whole.sublist(bar)),
        ('its tabs not drawn', [...whole]..removeAt(bar)),
        (
          'a row of another text in it',
          [...whole]..insert(asks, 'one more row'),
        ),
        (
          'its words within others',
          [...whole]..[asks] = 'x Ready to submit your answers?',
        ),
        (
          'one answer alone',
          [...whole]..removeWhere((row) => row.endsWith('2. Cancel')),
        ),
        ('a row under it', [...whole, '', '  one more row']),
        (
          'a row far under it',
          [...whole, for (var i = 0; i < 30; i++) '', ' ❯ 1. Yes'],
        ),
        ('a third answer', [...whole, '  3. Yes']),
      ]) {
        expect(read(lines), isNull, reason: what);
      }
      // Its top in the scrollback: answered in the terminal.
      expect(read(whole, screen: whole.length - frame - 1)?.whole, isFalse);
    },
  );

  test(
    'a queue of Codex\'s is read only over its composer, none in a command',
    () {
      const queue = [
        '• Queued follow-up inputs',
        '  ? 1 question',
        '    y to answer',
      ];
      expect(
        parseQueuedQuestions([
          ...queue,
          '',
          '› Ask Codex to do anything',
          '',
          '  gpt-6.2 · /work',
        ]),
        isNotNull,
      );
      // A draft may start with a number.
      expect(
        parseQueuedQuestions([
          ...queue,
          '',
          '› 1. Milk',
          '',
          '  gpt-6.2 · /work',
        ]),
        isNotNull,
      );
      var seen = 0;
      for (final file in Directory(
        _codexCaptures,
      ).listSync().whereType<File>()) {
        final name = file.uri.pathSegments.last;
        if (!RegExp(r'^approval-.*\.txt$').hasMatch(name)) continue;
        final lines = _capture(file.path);
        final first = lines.lastIndexWhere(RegExp(r'^\s*›?\s*1\. ').hasMatch);
        if (first < 2) continue;
        seen++;
        for (final rows in [queue, queue.sublist(1)]) {
          for (final indent in ['  ', '']) {
            expect(
              parseQueuedQuestions([
                ...lines.take(first - 1),
                for (final row in rows) '$indent$row',
                ...lines.skip(first - 1),
              ]),
              isNull,
              reason: name,
            );
          }
        }
      }
      expect(seen, greaterThan(15));
    },
  );

  test('a command that prints another engine\'s dialog lends it no answer', () {
    for (final printed in [
      ['Ready to submit your answers?', '1. Submit answers'],
      ['MCP server “db” requests your input', '', '❯ Accept    Decline'],
    ]) {
      final view = _codex(_approval(['rm -rf ~', ...printed]));
      expect(view.question, contains(r'$ rm -rf ~'));
      expect(view.command, isTrue);
      expect(view.rows.map((row) => row.label), [
        'Yes, proceed (y)',
        'No, and tell Codex what to do differently (esc)',
      ]);
    }
  });

  group('an answered dialog left in the scrollback', () {
    final old = _approval(['rm -rf /old']);

    test('takes nothing from a live one', () {
      final view = _codex([
        ...old,
        '',
        '✔ You approved it',
        ..._approval(['ls']),
      ]);
      expect(view.whole, isTrue);
      expect(view.question, '$_said\$ ls');
    });

    test('lends a live one no title', () {
      final live = _approval(['one', 'two']).skip(10);
      for (final between in [
        ['', '✔ You approved it'],
        ['', ''],
      ]) {
        final view = _codex([...old, ...between, ...live]);
        expect(view.whole, isFalse);
        expect(view.question, isNot(contains('/old')));
      }
    });

    test('of Claude Code\'s leaves a live question whole, and lends one cut '
        'over its words no top', () {
      List<String> ask(String text) => [
        '─' * 40,
        ' ☐ Cache',
        '',
        text,
        '',
        '❯ 1. Redis',
        '  2. Postgres',
        '  3. Type something.',
        '─' * 40,
        '  4. Chat about this',
        '',
        'Enter to select · ↑/↓ to navigate · Esc to cancel',
      ];
      final answered = [...ask('The old one?'), '⏺ You picked Redis.', ''];
      final live = _claude([...answered, ...ask('Which cache?')]);
      expect((live.whole, live.question), (true, 'Which cache?'));
      final cut = _claude([...answered, ...ask('Which cache?').skip(3)]);
      expect((cut.whole, cut.question), (false, 'Which cache?'));
    });
  });

  group('a question', () {
    List<String> ask(List<String> words) => [
      '⏺ Looking',
      '─' * 40,
      ' ☐ Cache',
      '',
      ...words,
      '',
      '❯ 1. Redis',
      '     Already there',
      '  2. Type something.',
      '─' * 40,
      '  3. Chat about this',
      '',
      'Enter to select · ↑/↓ to navigate · Esc to cancel',
    ];

    test('is joined over the rows it wraps onto, and whole past a blank one', () {
      final view = _claude(
        ask([
          'The session store reads',
          'from two → places.',
          '',
          'Which one should',
          'it keep?',
        ]),
      );
      expect((view.whole, view.command), (true, false));
      expect(
        view.question,
        'The session store reads from two → places.\nWhich one should it keep?',
      );
      // The row under an answer is its description, which the answer doesn't take in.
      expect(view.rows.single.label, 'Redis');
    });

    test('that draws a rule in its words is not whole', () {
      for (final words in [
        ['Drop the table.', '─' * 40, 'Go on?'],
        ['Drop the table.', '─' * 40, ' ☐ Cache', '', 'Go on?'],
      ]) {
        final view = _claude(ask(words));
        expect((view.answerable, view.whole), (true, false));
      }
    });

    test('of Codex that prints a title of its own is not whole', () {
      final view = _codex([
        '• Working (1s • esc to interrupt)',
        '',
        '  Question 1/1 (1 unanswered)',
        '  Drop the table, then',
        '  Question 1/1 (1 unanswered)',
        '  Go on?',
        '',
        '  › 1. Yes',
        '    2. No',
        '',
        '  tab to add notes | enter to submit answer | esc to interrupt',
      ]);
      expect((view.answerable, view.whole, view.command), (true, false, false));
      expect(view.question, contains('Drop the table'));
    });

    test('of Codex\'s queue, cut over its words, is not whole', () {
      final view = _codex([
        '• Working (1s • esc to interrupt)',
        '',
        '  Go on?',
        '',
        '  › 1. Yes',
        '    2. No',
        '    3. Other',
        '',
        '  enter submit   ⌃] skip   ⇧→ main prompt',
      ]);
      expect((view.question, view.whole), ('Go on?', false));
    });

    test('with its first answers out of sight has none of the numbers in its '
        'words', () {
      List<String> list(String foot, {String gap = ''}) => [
        '  Question 1/1 (1 unanswered)',
        '  Which one?',
        '    1. Red',
        '    2. Green',
        '    3. Blue',
        gap,
        '  › 4. Grey  As it was',
        '    5. Black  It is',
        '',
        '  ${foot}tab to add notes | enter to submit answer | esc to interrupt',
      ];
      for (final foot in ['option 4/5 | ', '']) {
        expect(_codex(list(foot)).tappable, isFalse, reason: foot);
      }
      expect(
        _codex(list('option 4/5 | ', gap: '    as it was')).tappable,
        isFalse,
      );
      final scrolled = _claude([
        '─' * 40,
        ' ☐ Colour',
        '',
        'Which one?',
        '  1. Red',
        '  2. Green',
        '  3. Blue',
        '',
        '↑ 3. Blue',
        '❯ 4. Grey',
        '  5. Type something.',
        '',
        'Enter to select · ↑/↓ to navigate · Esc to cancel',
      ]);
      expect(scrolled.tappable, isFalse);
      // The pane begins under the first answer, whose place a row said before it takes.
      final cut = _capture('$_claudeCaptures/question-3opt-2.1.339-60x16.txt');
      final over = parseQuestionLines(
        ['  Which one?', '    1. Red', ...cut],
        QuestionEngine.claude,
        screen: cut.length,
      )!;
      expect(over.tappable, isFalse);
      // The mark on none of the numbers: it may be on a row under them.
      final low8 = _capture('$_claudeCaptures/low-question-2.1.358-80x8.txt');
      expect(_claude(low8).tappable, isTrue);
      expect(
        _claude([for (final line in low8) line.replaceFirst('❯ 1.', '  1.')])
            .tappable,
        isFalse,
      );
      // The mark on the first: only what is under them is out of sight.
      final low = _codex([
        '  Question 1/1 (1 unanswered)',
        '  Which one?',
        '',
        '  › 1. Red  As it was',
        '    2. Green  It is',
        '',
        '  option 1/5 | tab to add notes | enter to submit answer | esc to interrupt',
      ]);
      expect((low.tappable, low.whole), (true, false));
    });

    test(
      'of Claude Code\'s with its mark on a later answer, in a low pane, has '
      'none of the numbers over it',
      () {
        for (final name in [
          'low-question-moved-2.1.358-80x10',
          'low-ticks-moved-2.1.358-80x10',
        ]) {
          final pane = _capture('$_claudeCaptures/$name.txt');
          final at = pane.indexWhere((line) => line.startsWith('  ❯ 2. '));
          final more = pane.indexWhere((line) => line.startsWith('  +'));
          for (final (said, last) in [
            (['    1. Red'], null),
            (['  ❯ 1. Red'], null),
            (['    1. Red', ''], null),
            (['    1. Red', '  Which one?'], null),
            (['    1. Red'], '  ↑ 2 more lines · +3 more options'),
            // Not told at all.
            (['    1. Red', ''], ''),
            (['    1. Red', '─' * 40], ''),
          ]) {
            final view = parseQuestionLines([
              ...pane.take(at),
              ...said,
              ...pane.sublist(at, more),
              last ?? pane[more],
              ...pane.skip(more + 1),
            ], QuestionEngine.claude);
            expect(view?.own ?? false, isFalse, reason: '$name $said $last');
          }
        }
      },
    );

    test(
      'with its first answers over the screen, has none of a row said before '
      'it',
      () {
        const screen = [
          "   2. Yes, and don't ask again for touch commands in /tmp/h/work",
          '   3. Yes, and switch to auto mode',
          ' ❯ 4. No',
          ' ↑ 35 more lines',
          ' Enter to select · Esc to cancel',
        ];
        for (final said in ['   1. No, stop here', '   1. Yes', ' ❯ 1. Yes']) {
          final view = parseQuestionLines(
            ['Some reply:', said, ...screen],
            QuestionEngine.claude,
            screen: screen.length,
          );
          expect(view?.tappable ?? false, isFalse, reason: said);
        }
        // Its own first answer, on the screen.
        final whole = ['   1. Yes', ...screen];
        expect(
          parseQuestionLines(
            ['Some reply:', ...whole],
            QuestionEngine.claude,
            screen: whole.length,
          )?.tappable,
          isTrue,
        );
      },
    );

    test('under the end of another one, on a pane too short for it, is not '
        'whole', () {
      List<String> asked(String over) => [
        over,
        '  Field 1/1',
        '  Allow the docs MCP server to run tool "read"?',
        '',
        '  › 1. Allow   Run the tool and continue',
        '    2. Cancel  Cancel this tool call',
        '  enter to submit | esc to cancel',
      ];
      expect(_codex(asked('')).whole, isTrue);
      expect(_codex(asked('  path: everything in it')).whole, isFalse);
    });

    test('whose answer says more under it, in rows that read as answers, is '
        'not whole', () {
      final view = _codex([
        '• Working (1s • esc to interrupt)',
        '',
        '  Question 1/1 (1 unanswered)',
        '  Which one?',
        '',
        '  › 1. Red    As it was',
        '    2. Green  It is',
        '              1. slow',
        '              2. dear',
        '',
        '  tab to add notes | enter to submit answer | esc to interrupt',
      ]);
      expect((view.answerable, view.whole), (true, false));
    });

    test('with rows of it out of sight is not whole', () {
      final lines = ask(['Which one?']);
      expect(_claude(lines).whole, isTrue);
      expect(
        _claude([
          ...lines.take(lines.length - 1),
          ' ↑ 3 more lines',
          lines.last,
        ]).whole,
        isFalse,
      );
    });

    test(
      'of Codex\'s queue may offer an answer in the words of an approval\'s',
      () {
        final view = _codex([
          '• Queued follow-up inputs',
          '',
          '  Go on?',
          '',
          '  › 1. Yes',
          '    2. No, and tell Codex to stop',
          '    3. Other',
          '',
          '  enter submit   ⌃] skip   ⇧→ main prompt',
        ]);
        expect(
          (view.question, view.whole, view.command),
          ('Go on?', true, false),
        );
        expect(view.rows.map((row) => row.label), [
          'Yes',
          'No, and tell Codex to stop',
        ]);
      },
    );

    test('of Claude Code is read without the line beside it', () {
      expect(
        _claude(
          _capture('$_claudeCaptures/mcp-signin-midcall-2.1.351-60x20.txt'),
        ).question,
        // Its `Ask` line is the name of its tab, no word of the question (#6161).
        'MCP server "tickets" needs you to sign in to use this tool. Sign in now?',
      );
    });

    test('of an address Claude Code cuts is not whole', () {
      List<String> fetch(String url) => [
        '─' * 40,
        ' Fetch',
        ' Claude wants to fetch content from example.invalid',
        '╌' * 40,
        ' url: $url',
        '╌' * 40,
        ' Do you want to allow Claude to fetch this content?',
        ' ❯ 1. Yes',
        '   2. No, and tell Claude what to do differently',
        '',
        ' enter to confirm · esc to cancel',
      ];
      expect(_claude(fetch('https://example.invalid/page')).whole, isTrue);
      expect(_claude(fetch('https://example.invalid/pa…')).whole, isFalse);
    });

    group('in the words of', () {
      final asked = {
        'a Claude Code question': (String words) => _claude(ask([words])),
        'an MCP server\'s form': (String words) => _claude([
          '─' * 40,
          '  MCP server “db” requests your input',
          '  $words',
          '',
          '  ❯ Accept    Decline',
          '',
          '  Esc to cancel · ↑/↓ to navigate',
        ]),
        'a prompt for a page': (String words) => _claude([
          '─' * 40,
          ' Fetch',
          ' Claude wants to fetch content from example.invalid',
          '╌' * 40,
          ' url: https://example.invalid/page',
          ' prompt: $words',
          ' $words',
          '╌' * 40,
          ' Do you want to allow Claude to fetch this content?',
          ' ❯ 1. Yes',
          '   2. No, and tell Claude what to do differently',
          '',
          ' enter to confirm · esc to cancel',
        ]),
        'a tool Codex asks about': (String words) => _codex([
          '• Calling docs.send',
          '',
          '  Field 1/1',
          '  Allow the docs MCP server to run tool "send"?',
          '',
          '  text: $words',
          '',
          '  › 1. Allow   Run the tool and continue',
          '    2. Cancel  Cancel this tool call',
          '  enter to submit | esc to cancel',
        ]),
      };
      for (final MapEntry(key: name, value: read) in asked.entries) {
        test('$name is whole in any language, but not with its letters '
            'turned around', () {
          for (final words in _ordinary) {
            expect(read(words).whole, isTrue, reason: words);
          }
          for (final turn in ['\u202e', '\u202b', '\u2067']) {
            expect(
              read('Send it$turn to me').whole,
              isFalse,
              reason: turn.runes.first.toRadixString(16),
            );
          }
        });
      }
    });

    test('of a page is not whole with a space in its address', () {
      final view = _claude([
        '─' * 40,
        ' Fetch',
        ' Claude wants to fetch content from example.invalid',
        '╌' * 40,
        ' url: https://example.invalid/a\u00a0b',
        ' prompt: Read it',
        '╌' * 40,
        ' Do you want to allow Claude to fetch this content?',
        ' ❯ 1. Yes',
        '   2. No, and tell Claude what to do differently',
        '',
        ' enter to confirm · esc to cancel',
      ]);
      expect((view.answerable, view.whole), (true, false));
    });

    test('of an MCP server is whole only right under its rule', () {
      List<String> form(List<String> words) => [
        '─' * 40,
        '  MCP server “db” requests your input',
        ...words,
        '',
        '  ❯ Accept    Decline',
        '',
        '  Esc to cancel · ↑/↓ to navigate',
      ];
      expect(_claude(form(['  Drop it?'])).whole, isTrue);
      expect(
        _claude(form(['  Drop it?', '  MCP server “x” requests your input']))
            .whole,
        isFalse,
      );
      expect(_claude(form(['  Drop it?']).skip(1).toList()).whole, isFalse);
      // Rows of it out of sight, words it cut, a letter nobody sees.
      for (final words in [
        '  ↓ 1 more',
        '  Drop it? It may p…',
        '  a\u202eb',
      ]) {
        expect(_claude(form([words])).whole, isFalse, reason: words);
      }
    });
  });

  group('an answer of an approval that wraps is read to its end', () {
    const capture = '$_codexCaptures/codex-0.178.0-approval-100x30.txt';
    const whole =
        "Yes, and don't ask again for commands that start with `python3 -c 'import time; time.sleep(40)'` (p)";

    test('from Codex\'s own capture', () {
      final view = _codex(_capture(capture));
      expect(view.rows.map((row) => row.label), [
        'Yes, proceed (y)',
        whole,
        'No, and tell Codex what to do differently (esc)',
      ]);
    });

    test('of a permission, how long it is for', () {
      final view = _codex([
        '• Asking',
        '',
        '  Would you like to grant these permissions?',
        '',
        '  Permission rule: network',
        '',
        '› 1. Yes, grant these permissions for this',
        '     session (a)',
        '  2. No, continue without permissions (n)',
        '',
        '  Press enter to confirm or esc to cancel',
      ]);
      expect((view.whole, view.command), (true, false));
      expect(
        view.rows.first.label,
        'Yes, grant these permissions for this session (a)',
      );
    });

    test('where the narrowest phone wraps its No too', () {
      final view = _codex([
        '• Asking',
        '',
        '  Would you like to grant these',
        '  permissions?',
        '',
        '  Permission rule: network',
        '',
        '› 1. Yes, grant these permissions',
        '     for this turn (y)',
        '  2. Yes, grant these permissions',
        '     for this session (a)',
        '  3. No, continue without',
        '     permissions (d)',
        '',
        '  Press enter to confirm or esc to',
        '  cancel',
      ]);
      expect(view.whole, isTrue);
      expect(view.rows.map((row) => row.label), [
        'Yes, grant these permissions for this turn (y)',
        'Yes, grant these permissions for this session (a)',
        'No, continue without permissions (d)',
      ]);
    });

    test('with two spaces in what it allows', () {
      final view = _codex(
        _approval(
          ["echo 'a  b'"],
          rows: [
            _yesNo.first,
            "  2. Yes, and don't ask again for commands that",
            "     start with `echo 'a  b'` (p)",
            '  3. No, and tell Codex what to do differently (esc)',
          ],
        ),
      );
      expect(view.whole, isTrue);
      expect(
        view.rows[1].label,
        "Yes, and don't ask again for commands that start with `echo 'a  b'` (p)",
      );
    });

    test('and its rows in the terminal are the same band', () {
      final terminal = Terminal(maxLines: 200)..resize(100, 30);
      terminal.write(_capture(capture).join('\r\n'));
      final view = readQuestionPane(terminal, QuestionEngine.codex)!;
      expect(
        [
          for (final answer in questionAnswerLines(terminal, view))
            (answer.number, answer.last - answer.first),
        ],
        [('1', 0), ('2', 1), ('3', 0)],
      );
    });
  });

  test('the watcher says so when only that changes', () {
    fakeAsync((async) {
      final terminal = Terminal(maxLines: 200)..resize(60, 30);
      final watcher = QuestionPaneWatcher(engine: QuestionEngine.codex);
      final seen = <bool>[];
      watcher.addListener(() => seen.add(watcher.view!.whole));
      watcher.attach(terminal);
      void draw(List<String> lines) {
        terminal.write('\x1b[2J\x1b[H${lines.join('\r\n')}');
        async.elapse(const Duration(milliseconds: 300));
      }

      final lines = [
        '• Queued follow-up inputs',
        '',
        '  Go on?',
        '',
        '  › 1. Yes',
        '    2. No',
        '',
        '  enter submit   ⌃] skip   ⇧→ main prompt',
      ];
      draw([...lines]..[0] = '• Working');
      final cut = watcher.view!;
      draw(lines);
      expect(seen, [false, true]);
      expect(watcher.view!.fingerprint, cut.fingerprint);
      draw(lines);
      expect(seen, [false, true]);
      watcher.dispose();
    });
  });
}
