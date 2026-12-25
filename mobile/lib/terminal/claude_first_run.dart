import 'package:xterm/xterm.dart';

/// Whether Claude Code's first-run screens are on [terminal]'s screen: "Let's get started. Choose the text style…", the
/// login it asks for next, and whether to trust the folder ([_asksTrust]). A harness waiting there takes no message
/// ("prompt_hidden"), and Chat UI cannot show the screens, so it offers Sign in or Continue instead
/// (`chat/engine_sign_in.dart`; Claude Code 2.1, MSI, 2026-11-26). Continue types nothing into them: the computer records
/// the setup and starts the harness again. So the trust of [folder] counts only where that answers it ([_recorded]): in
/// any other, or where none is given, the same question came back after Continue, with no word why (build 106, #6250). There
/// the chat says "Needs you", with Answer in terminal.
bool claudeFirstRunOnScreen(Terminal terminal, {required String? folder}) {
  final lines = terminal.buffer.lines;
  final bottom = lines.length;
  final top = bottom - terminal.viewHeight < 0
      ? 0
      : bottom - terminal.viewHeight;
  final rows = <String>[];
  for (var index = bottom - 1; index >= top; index--) {
    final text = lines[index].getText();
    if (text.contains('Choose the text style') ||
        text.contains('Select login method')) {
      return true;
    }
    rows.insert(0, text.trim());
  }
  return folder != null && _recorded.hasMatch(folder) && _asksTrust(rows);
}

/// A folder the computer trusts by itself: directly in the home's `harnesses`, where Harness makes them
/// (`trustHarnessFolder`, cli/src/lib/engineSignIn.ts). The phone isn't told the home, so one kept elsewhere isn't known.
final _recorded = RegExp(
  r'^(?:/(?:Users|home)/[^/]+|/root|[A-Za-z]:\\Users\\[^\\]+)[/\\]harnesses[/\\][^/\\]+$',
);

/// Claude Code asking whether to trust the folder, by its two rows and a line over them, in 2.1.358's words or the ones
/// before (#6250). Not a repository's question, nor the one a folder's own settings bring after an earlier Yes: what the
/// computer records answers neither. Only under the screen's last rule, where a dialog is drawn: over it stand a
/// conversation and the prompt box, which may say the same words. The rows are joined, as a phone's width wraps them.
bool _asksTrust(List<String> rows) {
  final under = rows
      .skip(rows.lastIndexWhere(_rule.hasMatch) + 1)
      .where((row) => row.isNotEmpty)
      .join(' ');
  return under.contains('No, exit') &&
      under.contains(RegExp('Yes, I trust this folder(?! and )')) &&
      (under.contains('Files here can run code') ||
          under.contains('Quick safety check'));
}

final _rule = RegExp(r'^[─━]{3,}');
