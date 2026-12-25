import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/terminal/claude_first_run.dart';
import 'package:xterm/xterm.dart';

Terminal _screen(String text) => Terminal(maxLines: 50)
  ..resize(60, 12)
  ..write(text.replaceAll('\n', '\r\n'));

/// Where Harness makes a harness's folder: the one kind whose trust Continue answers.
const _made = '/Users/me/harnesses/shop';

bool _seen(Terminal terminal, {String? folder = _made}) =>
    claudeFirstRunOnScreen(terminal, folder: folder);

void main() {
  test('sees Claude Code\'s first-run screens, and only those', () {
    // As Claude Code 2.1 draws them on MSI (2026-11-26), a new harness signed in elsewhere or not at all.
    expect(
      _seen(
        _screen(
          " Let's get started.\n\n"
          ' Choose the text style that looks best with your terminal\n'
          ' To change this later, run /theme\n\n'
          ' ❯ ✔ Auto (match terminal)\n   Dark mode',
        ),
      ),
      isTrue,
    );
    expect(
      _seen(_screen(' Select login method:\n\n ❯ 1. Claude account')),
      isTrue,
    );
    // Claude Code 2.1.332 on MSI, 2026-11-26, after a factory reset: signed in, in a folder never trusted.
    expect(
      _seen(
        _screen(
          ' Accessing workspace:\n\n /home/me/projects/claude-1\n\n'
          ' Quick safety check: Is this a project you created or one you trust?\n\n'
          ' ❯ No, exit\n   Yes, I trust this folder',
        ),
      ),
      isTrue,
    );
    // Its prompt, ready for words.
    expect(
      _seen(_screen(' ╭──────╮\n │ > Try "fix lint errors" │\n ╰──────╯')),
      isFalse,
    );
  });

  // Claude Code 2.1.358's trust question in its new words, the rows of real captures (cli/src/engines/claude/
  // __fixtures__, #6250), drawn under a rule of the pane's width.
  const trust = [
    (
      'trust-2.1.358-80x24',
      80,
      ' Trust this folder?\n'
          ' /tmp/work/shop\n'
          ' Files here can run code without asking. Learn more\n'
          ' ❯ No, exit\n'
          '   Yes, I trust this folder\n'
          ' enter to confirm · esc to cancel',
    ),
    (
      'trust-permissions-2.1.358-80x24',
      80,
      ' Trust this folder?\n'
          ' /tmp/work/shop\n'
          ' An earlier Yes doesn\'t cover it. Yes lets it pre-approve tools, add folders\n'
          ' and run header commands.\n'
          ' Files here can run code without asking. Learn more\n'
          ' ❯ No, continue without its permissions\n'
          '   Yes, I trust this folder\n'
          ' enter to confirm · esc to cancel',
    ),
    (
      'trust-repository-2.1.358-28x60',
      28,
      ' Trust this repository?\n'
          ' │ /tmp/x-sub-28x60/work/sh\n'
          ' │ op\n'
          ' Files here can run code\n'
          ' without asking.\n'
          ' Learn more\n'
          ' ❯ No, exit\n'
          '   Yes, I trust this\n'
          '   repository\n'
          ' enter to confirm · esc to\n'
          ' cancel',
    ),
    (
      'trust-home-repository-2.1.358-28x60',
      28,
      ' Trust this repository and\n'
          ' your home folder?\n'
          ' │ /tmp/x-homerepo-28x60\n'
          ' │ Opened from /tmp/x-homer\n'
          ' │ epo-28x60/work/shop\n'
          ' Files here can run code\n'
          ' without asking.\n'
          ' Learn more\n'
          ' ❯ No, exit\n'
          '   Yes, I trust this\n'
          '   repository and my home\n'
          '   folder\n'
          ' enter to confirm · esc to\n'
          ' cancel',
    ),
  ];
  for (final (name, columns, words) in trust) {
    // What the computer records answers the folder's question alone.
    final answered = name == 'trust-2.1.358-80x24';
    test('${answered ? 'sees' : 'leaves to the terminal'} $name, and never '
        'its words in a conversation or a draft', () {
      final rule = '─' * columns;
      bool seen(String text) => _seen(
        Terminal(maxLines: 200)
          ..resize(columns, 50)
          ..write(text.replaceAll('\n', '\r\n')),
      );
      expect(seen('$rule\n$words'), answered);
      expect(
        seen('⏺ It says:\n$words\n\n$rule\n❯ \n$rule\n  ? for shortcuts'),
        isFalse,
      );
      expect(
        seen('$rule\n❯ It says:\n$words\n$rule\n  ? for shortcuts'),
        isFalse,
      );
    });
  }

  test('sees the folder\'s trust only where the computer records it', () {
    final asks = _screen(
      '${'─' * 60}\n Trust this folder?\n /somewhere\n'
      ' Files here can run code without asking. Learn more\n'
      ' ❯ No, exit\n   Yes, I trust this folder',
    );
    for (final folder in [
      _made,
      '/home/me/harnesses/claude-1',
      '/root/harnesses/shop',
      r'C:\Users\me\harnesses\shop',
    ]) {
      expect(_seen(asks, folder: folder), isTrue, reason: folder);
    }
    for (final folder in [
      null,
      '/Users/me/code/shop',
      '/Users/me/harnesses',
      '/Users/me/harnesses/shop/lib',
      '/Users/me/harnesses/worktrees/shop/one',
      '/Users/me/code/harnesses/shop',
      '/tmp/harnesses/shop',
      r'C:\code\harnesses\shop',
    ]) {
      expect(_seen(asks, folder: folder), isFalse, reason: '$folder');
    }
    expect(
      _seen(
        _screen(
          '${'─' * 60}\n Trust this folder?\n'
          ' Files here can run code without asking. Learn more\n'
          ' ❯ No, exit\n   Yes, I trust this folder and its repository',
        ),
      ),
      isFalse,
    );
    // The setup before it is finished in any folder.
    expect(
      _seen(_screen(' Choose the text style'), folder: '/Users/me/code/shop'),
      isTrue,
    );
  });

  test('reads only the screen, not what scrolled above it', () {
    final terminal = _screen(' Choose the text style that looks best');
    terminal.write('\r\n' * 30);
    expect(_seen(terminal), isFalse);
  });
}
