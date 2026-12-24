import 'dart:io';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:harness_mobile/terminal/question_pane_watcher.dart';
import 'package:xterm/xterm.dart';

/// Real captures of Claude Code and Codex, shared with the computer's reader.
const _fixtures = '../cli/src';

/// Colour, cursor and link escapes: the phone reads the text.
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

List<String> _capture(String path) => [
  for (final line
      in File('$_fixtures/$path')
          .readAsStringSync()
          .replaceAll(_escapes, '')
          .replaceAll('\u00a0', ' ')
          .split('\n'))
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
  'approval-command-rows-cut-0.180.0-100x12',
  'approval-command-rows-cut-0.180.0-80x10',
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

const _said =
    'Would you like to run the following command?\nEnvironment: local\nReason: Make room\n';

void main() {
  test('every capture the phone reads is still read, and whole but where the '
      'pane cut it', () {
    final read = <String>[], cut = <String>{}, blank = <String>{};
    for (final (engine, folder, name) in [
      (QuestionEngine.claude, 'engines/claude/__fixtures__', ''),
      (QuestionEngine.codex, 'engines/codex/__fixtures__', ''),
      (
        QuestionEngine.claude,
        'lib/__fixtures__',
        'question-(single|multi|tabs|review)',
      ),
      (QuestionEngine.codex, 'lib/__fixtures__', '(permission|question)-codex'),
    ]) {
      for (final file in Directory('$_fixtures/$folder').listSync()) {
        final capture = file.uri.pathSegments.last;
        if (!RegExp('^$name.*\\.txt\$').hasMatch(capture)) continue;
        final view = parseQuestionLines(_capture('$folder/$capture'), engine);
        if (view == null) continue;
        final called = capture.replaceFirst('.txt', '');
        read.add(called);
        if (!view.answerable) {
          blank.add(called);
        } else if (!view.whole) {
          cut.add(called);
        }
      }
    }
    // As many as before it was asked whether they are whole.
    expect(read, hasLength(125));
    expect(cut, _cut);
    expect(blank, _noQuestion);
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
      'when an answer that lets more run is cut': _approval(
        ['flutter build ios'],
        rows: [
          _yesNo.first,
          "  2. Yes, and don't ask again for commands that",
          '  3. No, and tell Codex what to do differently (esc)',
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
        // Its answers are taken in the terminal as they were.
        expect(view.tappable, isTrue);
      });
    }

    test('when its title went up out of the screen', () {
      final lines = _approval(['rm one', 'rm two']);
      expect(_codex(lines, screen: lines.length - 3).whole, isTrue);
      expect(_codex(lines, screen: lines.length - 4).whole, isFalse);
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
    });
  });

  group('an answer of an approval that wraps is read to its end', () {
    const capture =
        'engines/codex/__fixtures__/codex-0.178.0-approval-100x30.txt';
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
