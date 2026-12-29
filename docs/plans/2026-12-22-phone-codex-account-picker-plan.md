# Phone Codex Account picker: plan (#5952)

Design: `2026-12-22-phone-codex-account-picker-design.md`. Each task: its test first, seen failing for its reason, then the code.
Tests run with `cd mobile && env -u TMUX flutter test --no-pub <file>`; fakes only, no real account or computer.

1. **Lines and the match** (`mobile/lib/accounts/account_lines.dart`, `mobile/lib/core/codex_profiles.dart`; unit tests):
   - Add `kNotSignedIn`, `kFolderNotFound`, `unusableLine`, `pickedAccountLine` and `pickUpdateLine`, worded as the Desktop's.
   - `LocalCodexProfile` gains `id` (from `codex_profiles_list`) and `why`.
   - Add `accountFolders`, `codexAccountIds` and `codexPickProblem`, as #5929's.
2. **The chooser by name** (`new_agent_page.dart`; tap-through in `test/phone/new_agent_codex_account_test.dart`):
   - The row reads `Account`.
   - The chooser shows `System default` first, then the accounts by name.
   - A greyed row shows its why, and a tap does nothing.
   - No folder text anywhere on the page.
3. **Start** (same test file):
   - A named pick sends its folder as `codexHome`.
   - `System default` or no pick sends none.
   - With no pick, the row names the new-agents account.
4. **A pick gone bad:** signed out or removed while open, the line shows and Start is blocked. A draft's pick is checked the same way.
5. **An older CLI:** no `supportsCodexHome`, or accounts `unsupported`: `System default` alone, plus the update line.
6. **Loading:**
   - `Could not load accounts.` with `Try again`, which reads again.
   - An account added while open is listed, and its folder is read once.
7. **Nothing left behind:**
   - Remove `_ProfileChoice`, the path subtitles, the single-folder auto-pick and the `profile` label (`new_agent_page.dart`, `new_agent_model_sheet.dart`).
   - Remove `AppNotifier.linkCodexProfile` and its tests.
   - Fix `codex_profiles.dart`'s comment.
8. **Design doc:** a "Phone new agent's Codex Account" paragraph in `desktop/design/desktop-design-system.md`.
9. **Checks:**
   - the whole phone suite, `flutter analyze` and `dart format`;
   - the final review (Opus, xhigh);
   - merge main, then the `scripts/local-checks.py --run` receipt.
   - TestFlight after the merge is the PM's.
