# Plan: an automatic switch goes past background commands (#5926)

Spec: [2026-12-22-auto-past-commands-design.md](2026-12-22-auto-past-commands-design.md). Branch
`feat/5926-auto-past-commands`. Each task is red first, at the layer where the behavior lives.

1. **The reader names commands** (`cli/src/accounts/background.ts`, `engines/claude/backgroundCommands.ts`):
   `Background` gains `lines: string[]`, each command's text out of its shell's `eval '…'`, cut to one short line.
   Red: `background.spec.ts` (quoting undone, a first line only, 60 characters then `…`, one not parsed counted only).
2. **The message** (`cli/src/accounts/switcher.ts`): one function builds the line from the read commands and the
   survivors (5, then `+N`; ` (still running)`); the Windows line when they can't be read. `tell()` sends `MESSAGE`
   plus the line; `isTold` drops `!now`; one moved with nothing cut off is typed the line alone, only when commands
   stopped. Red: `switcher.spec.ts` (told with the list; a Now told; a follower with the line alone, none without
   commands; Windows; no command text in any log line or row).
3. **Auto goes past** (`cli/src/accounts/automatic.ts`, `switcher.ts`): `by: 'auto'` ends the commands it read
   (`mayEnd` = that count). A tap without Now still refuses with `commands`. Red: `automatic.spec.ts`,
   `switcher.spec.ts`.
4. **Settings line** (Desktop `switch_toggle.dart` and `experimental_features.dart`'s neighbour copy; phone
   `accounts_page.dart`, `account_lines.dart`): the line under the automatic switch. Red: the click-through tests
   `desktop/test/accounts_automatic_test.dart`, `mobile/test/accounts_automatic_test.dart`. Design doc lines for both
   (`desktop-design-system.md`, the phone's and the Desktop's automatic switch), and the gallery's image if it shows it.
5. **Docs**: `docs/cli.md`'s switch section, where it says a Now leaves the agent waiting.
6. **Checks**: tsc; `src/accounts` and `services/accounts.spec.ts`; Desktop and phone tests and analyze; `dart format`;
   the e2e switch file for Claude; the cli-core receipt; one real run on the Mac Studio before release.
