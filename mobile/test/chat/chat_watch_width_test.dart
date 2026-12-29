import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/engine_sign_in.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:xterm/xterm.dart';

import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'watch_computer.dart';

/// Claude Code's own captures, which the phone's question reader is tested on (`question_pane_whole_test.dart`).
const _claudeCaptures = '../cli/src/engines/claude/__fixtures__';

/// Colour, cursor and link escapes: the readers read the text.
final _escapes = RegExp(
  '\x1b\\[[0-9;:?]*[A-Za-z]|\x1b\\]8;[^\x1b\x07]*(?:\x1b\\\\|\x07)',
);

List<String> _capture(String name) => [
  for (final line in File(
    '$_claudeCaptures/$name',
  ).readAsStringSync().replaceAll(_escapes, '').split('\n'))
    line.trimRight(),
];

/// Claude Code's first-run screens, as `claude_first_run_test.dart` has them (Claude Code 2.1 on MSI, 2026-11-26).
const _firstRun = {
  'the text style':
      " Let's get started.\n\n"
      ' Choose the text style that looks best with your terminal\n'
      ' To change this later, run /theme\n\n'
      ' ❯ ✔ Auto (match terminal)\n   Dark mode',
  'the login': ' Select login method:\n\n ❯ 1. Claude account',
  'the folder':
      ' Accessing workspace:\n\n /home/me/projects/claude-1\n\n'
      ' Quick safety check: Is this a project you created or one you trust?\n\n'
      ' ❯ No, exit\n   Yes, I trust this folder',
};

/// Claude Code 2.1.358's trust questions, as `claude_first_run_test.dart` has them (#6250).
const _folderTrust =
    ' Trust this folder?\n /somewhere\n'
    ' Files here can run code without asking. Learn more\n'
    ' ❯ No, exit\n   Yes, I trust this folder\n'
    ' enter to confirm · esc to cancel';
const _repositoryTrust =
    ' Trust this repository?\n │ /somewhere\n'
    ' Files here can run code without asking. Learn more\n'
    ' ❯ No, exit\n   Yes, I trust this repository\n'
    ' enter to confirm · esc to cancel';
const _settingsTrust =
    ' Trust this folder?\n /somewhere\n'
    ' An earlier Yes doesn\'t cover it. Yes lets it pre-approve tools, add folders and run header commands.\n'
    ' Files here can run code without asking. Learn more\n'
    ' ❯ No, continue without its permissions\n   Yes, I trust this folder\n'
    ' enter to confirm · esc to cancel';

/// Its prompt, ready for words, as `claude_first_run_test.dart` has it.
const _prompt = ' ╭──────╮\n │ > Try "fix lint errors" │\n ╰──────╯';

/// OpenCode's composer footer, as `opencode_footer_test.dart` has it (OpenCode 2.2 on MSI), and the chip it gives.
const _footers = {
  '  ┃\n  ┃  Build · Big Pickle OpenCode\n'
          '  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n  …/opencode…  shift+tab agents':
      'OpenCode Big Pickle',
  '  ┃  Build auto · Ox Alpha Free OpenCode Zen · high':
      'OpenCode Ox Alpha Free · High',
};

/// [lines] as tmux holds them in a pane [cols] wide: a row longer than that goes on in the next.
List<String> _wrapped(List<String> lines, int cols) {
  final pane = Terminal(maxLines: 1000)..resize(cols, 500);
  pane.write(lines.join('\r\n'));
  final rows = [
    for (var i = 0; i < pane.buffer.lines.length; i++)
      pane.buffer.lines[i].getText().trimRight(),
  ];
  while (rows.isNotEmpty && rows.last.isEmpty) {
    rows.removeLast();
  }
  return rows;
}

/// [lines] at the computer's width, as its keyframe draws them (`synthesizeTmuxSnapshot`, cli/src/lib/tmuxStream.ts):
/// each row put in its own place, so the phone wraps none of them again.
String _keyframe(List<String> lines, ({int cols, int rows}) at) {
  final rows = _wrapped(lines, at.cols);
  expect(rows.length, lessThanOrEqualTo(at.rows), reason: 'a pane too short');
  return [
    '\x1b[?7l\x1b[H\x1b[2J',
    for (final (i, row) in rows.indexed) '\x1b[${i + 1};1H$row',
    '\x1b[?7h',
  ].join();
}

/// A wide desktop window's terminal, and one narrowed to a tile beside others (condition 6 of #6210).
const _wide = (cols: 220, rows: 50);
const _narrow = (cols: 28, rows: 60);

/// Agent `a` of [engine], on a [WatchComputer] whose terminal is [at] wide and shows [screen], opened by the app
/// itself as a chat that watches.
class _Phone {
  _Phone(
    this.tester, {
    required String engine,
    required ({int cols, int rows}) at,
    required String screen,
    String folder = '/home/me/harnesses/claude-1',
    bool signedIn = false,
    String? account,
  }) {
    computer = WatchComputer(
      cols: at.cols,
      rows: at.rows,
      screen: screen,
      answers: {
        'agents_list': {
          'agents': [
            agentJson(
              'a',
              engine: engine,
              sessionId: 'session-a',
              extra: {
                'project': {'name': 'claude-1', 'cwd': folder},
                'claudeHome': ?account,
              },
            ),
          ],
        },
        if (signedIn)
          'engines_probe': {
            'engines': [
              {'engine': engine, 'installed': true, 'signedIn': true},
            ],
          },
      },
      respond: (type, _) => type == 'session_get'
          ? {'events': const <Map<String, dynamic>>[], 'hasMore': false}
          : null,
    );
    app = edgeApp(
      agents: [edgeAgent('a', engine: engine, cwd: folder)],
      conn: computer,
    )..syncClock = tester.binding.clock.now;
    computer.app = app;
  }

  final WidgetTester tester;
  late final WatchComputer computer;
  late final AppNotifier app;

  Future<void> open() async {
    setPhone(tester, largePhone);
    await chatViewStore.setChatByDefault(true);
    unawaited(app.reloadMachineData('m'));
    await frames(tester);
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: edgeVoice().voice,
        ),
      ),
    );
    await frames(tester);
    unawaited(app.selectAgent('m', 'a'));
    // The open waits for the panel's measure, and falls back when the chat shows none.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(computer.opened.single['watch'], isTrue);
  }

  Future<void> asks(String question, List<String> options) => _told({
    'questions': [
      {'q': question, 'options': options},
    ],
  });

  /// Claude Code asks whether to trust the folder: a dialog of its own, not a question with answers.
  Future<void> asksTrust() => _told({
    'questions': <Object?>[],
    'dialog': 'trust',
    'line': 'Trust this folder?',
  });

  Future<void> _told(Map<String, dynamic> asked) async {
    await app.handleMachineEventForTest('m', {
      'type': 'commander_question',
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': {'agentId': 'a', 'requestId': 'q-1', ...asked},
    });
    await tester.pump();
    // The time the phone gives its own reader to find the question.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
  }

  Future<void> close() async {
    computer.expectLeftAlone();
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

/// The answers the chat's card offers, as their buttons say them.
List<String> _offered() => [
  for (final button
      in find
          .descendant(
            of: find.byType(ChatTranscriptView),
            matching: find.textContaining(RegExp(r'^\d+\. ')),
          )
          .evaluate())
    (button.widget as Text).data!,
];

void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  const options = ['Tea', 'Coffee'];

  // Claude Code 2.1.357's question as it drew it at 80 and at 43 columns, which the computer asks with [options].
  // At 28 columns its 80-column footer runs over two rows, and the phone reads no dialog: it says what the computer asks
  // (#6254), and offers no answer. The footer it draws at 43 columns still says `enter to select` on its first row.
  for (final (capture, at, read) in [
    ('ask-one-2.1.357-80x24.txt', _wide, true),
    ('ask-one-2.1.357-43x24.txt', _wide, true),
    ('ask-one-2.1.357-80x24.txt', _narrow, false),
    ('ask-one-2.1.357-43x24.txt', _narrow, true),
  ]) {
    testWidgets("the chat's question card reads a question at ${at.cols} "
        'columns ($capture)', (tester) async {
      final phone = _Phone(
        tester,
        engine: 'claude',
        at: at,
        screen: _keyframe(_capture(capture), at),
      );
      await phone.open();
      await phone.asks('Tea or coffee?', options);

      if (read) {
        expect(find.text('Tea or coffee?'), findsOneWidget);
        expect(_offered(), [
          for (final (i, option) in options.indexed) '${i + 1}. $option',
        ]);
        expect(find.text('Not the whole question'), findsNothing);
      } else {
        expect(_offered(), isEmpty, reason: 'no row cut short is an answer');
        expect(find.text('Tea or coffee?'), findsOneWidget);
        expect(find.text('Answer in terminal'), findsOneWidget);
      }
      await phone.close();
    });
  }

  for (final at in [_wide, _narrow]) {
    for (final MapEntry(key: name, value: screen) in _firstRun.entries) {
      testWidgets(
        "Sign in shows for Claude Code's first-run screen at ${at.cols} "
        'columns ($name)',
        (tester) async {
          final phone = _Phone(
            tester,
            engine: 'claude',
            at: at,
            screen: _keyframe(screen.split('\n'), at),
          );
          await phone.open();

          expect(find.byType(EngineSignInPanel), findsOneWidget);
          expect(find.text('Sign in'), findsOneWidget);
          await phone.close();
        },
      );
    }

    // Continue where what the computer records answers the question, else the terminal alone: a
    // Continue there brought the same page back, with no word why (build 106, #6250).
    for (final (what, folder, account, asks, continues) in [
      (
        'a folder Harness made',
        '/home/me/harnesses/shop',
        null,
        _folderTrust,
        true,
      ),
      ('a folder elsewhere', '/home/me/code/shop', null, _folderTrust, false),
      ('a repository', '/home/me/code/shop/lib', null, _repositoryTrust, false),
      (
        "a folder's own settings",
        '/home/me/harnesses/shop',
        null,
        _settingsTrust,
        false,
      ),
      // The computer records it for System default alone.
      (
        'a folder Harness made, on an added account,',
        '/home/me/harnesses/shop',
        '/home/me/.harness/claude-profiles/2',
        _folderTrust,
        false,
      ),
    ]) {
      testWidgets(
        'trusting $what is ${continues ? 'Continue' : 'answered in the terminal'} at ${at.cols} columns',
        (tester) async {
          final phone = _Phone(
            tester,
            engine: 'claude',
            at: at,
            screen: _keyframe(['─' * at.cols, ...asks.split('\n')], at),
            folder: folder,
            account: account,
            signedIn: true,
          );
          await phone.open();
          await phone.app.probeEngines('m', force: true);
          await phone.asksTrust();

          expect(
            find.text('Continue'),
            continues ? findsOneWidget : findsNothing,
          );
          final inTerminal = find.text('Answer in terminal');
          expect(inTerminal, continues ? findsNothing : findsOneWidget);
          if (!continues) {
            expect(find.byType(EngineSignInPanel), findsNothing);
            expect(find.text('Needs you'), findsOneWidget);
          }
          await phone.close();
        },
      );
    }

    testWidgets(
      "Sign in doesn't show for Claude Code's prompt at ${at.cols} columns",
      (tester) async {
        final phone = _Phone(
          tester,
          engine: 'claude',
          at: at,
          screen: _keyframe(_prompt.split('\n'), at),
        );
        await phone.open();

        expect(find.byType(EngineSignInPanel), findsNothing);
        expect(find.byType(ChatTranscriptView), findsOneWidget);
        await phone.close();
      },
    );
  }

  // At 28 columns each footer runs past the computer's edge, which cuts the model's name there (tmux cuts an
  // alternate screen's rows at the edge until the engine draws again; wrapped or cut, the row ends the same). The chip
  // names no model cut short: none, as the machine names none before OpenCode's first session.
  for (final MapEntry(key: footer, value: chip) in _footers.entries) {
    for (final (at, shown) in [(_wide, chip), (_narrow, 'OpenCode')]) {
      testWidgets(
        "the chip names OpenCode's model at ${at.cols} columns ($chip)",
        (tester) async {
          final phone = _Phone(
            tester,
            engine: 'opencode',
            at: at,
            screen: _keyframe(footer.split('\n'), at),
          );
          await phone.open();

          // By its whole label: Ahem's wide letters leave the effort no room on the chip itself (#6271).
          expect(find.bySemanticsLabel('Model, $shown'), findsOneWidget);
          await phone.close();
        },
      );
    }
  }
}
