/// Read an open question dialog straight off the terminal's own buffer.
///
/// ⚠️ **Why this exists at all.** The daemon already watches the pane and
/// shapes the question on `commander_question`, which reaches a phone over the
/// relay, sealed, since 2026-10-21 (cli core/questions.ts `sendRemote`). A
/// daemon from before sent it only over `sendCommander` (`webEligible: false`)
/// and `sendLocal` (loopback only), so from one of those the buffer this app
/// already holds is the only source it has; and the keyboard on this page reads
/// the dialog as this very buffer draws it either way.
///
/// ⚠️ **This does NOT feed `blockedAgents`.** The amber ring on a tile, and the
/// Needs input picker, still read the daemon's frames — an agent this window is
/// not looking at has no buffer here to read, and letting a pane-derived
/// question drive that shared state would make a ring that only exists while
/// its agent happens to be on screen. What this feeds is the keyboard on the
/// page whose buffer it read, and nothing else.
///
/// Ported from the daemon's `parseQuestionPane` (cli/src/lib/askQuestion.ts).
/// Kept deliberately narrow: Claude Code and Codex only. Every other engine
/// returns null and keeps exactly the behaviour it has today.
library;

import 'package:xterm/xterm.dart';

import 'key_chord.dart';

/// Which CLI painted the dialog — the two this parser is verified against.
///
/// The engine matters for more than the frame: Codex highlights on a digit and
/// commits on Enter, while Claude's digit both selects and submits. [QuestionPaneView.enterSubmits]
/// carries that difference out.
enum QuestionEngine { claude, codex }

/// Map the engine id the app already carries onto the two this parser knows.
///
/// ⚠️ Unknown ids return null on purpose — `commandcode` and the rest paint
/// dialogs this parser has never been checked against, and guessing at one
/// would put a pad over a screen it cannot actually drive.
QuestionEngine? questionEngineOf(String? engineId) => switch (engineId) {
  'claude' => QuestionEngine.claude,
  'codex' => QuestionEngine.codex,
  _ => null,
};

/// One selectable row of the dialog.
class QuestionPaneRow {
  const QuestionPaneRow({
    required this.number,
    required this.label,
    required this.checked,
  });

  /// The digit to press.
  final String number;

  final String label;

  /// `[✔]` rather than `[ ]` — only ever set on a multi-select.
  final bool checked;
}

/// How a dialog's answers are pressed.
enum QuestionPaneKind {
  /// Numbered rows: an answer is its digit.
  choice,

  /// Claude Code's MCP elicitation — a server asking mid-tool-call:
  /// `❯ Accept    Decline` on ONE line, no digits. An answer is the caret moved
  /// onto it (`←`/`→`) and Enter — see [_parseElicitation].
  elicitation,
}

/// A dialog found on the pane.
class QuestionPaneView {
  const QuestionPaneView({
    required this.question,
    required this.rows,
    required this.multi,
    required this.enterSubmits,
    required this.partial,
    this.kind = QuestionPaneKind.choice,
    this.focused,
  });

  final QuestionPaneKind kind;

  /// [QuestionPaneKind.elicitation] only: the [QuestionPaneRow.number] of the
  /// button the caret is on, or null while one of the form's fields has it.
  ///
  /// ⚠️ **As of the read that made this view.** The watcher keeps one view
  /// across redraws of the same dialog, and the caret moving between the two
  /// buttons is such a redraw — so whatever acts on the caret reads the pane
  /// again first ([readQuestionPane]).
  final String? focused;

  /// Each answer is one tap: open, not several answers at once, and — for an
  /// MCP form — not while one of its fields has the caret, which only the
  /// keyboard can fill in.
  bool get tappable =>
      answerable &&
      !multi &&
      (kind != QuestionPaneKind.elicitation || focused != null);

  /// Empty when [partial] — the dialog is open but its question has scrolled
  /// out of the buffer.
  final String question;

  final List<QuestionPaneRow> rows;

  /// Rows render as `[ ]` / `[✔]`: a digit toggles rather than answers.
  final bool multi;

  /// The footer says a digit only highlights and Enter commits — Codex's
  /// `request_user_input`. False where one digit selects and submits: every
  /// Claude dialog, and Codex's async question (see [_asyncFooter]).
  final bool enterSubmits;

  /// The dialog is on screen but its top — the question and its first rows — is
  /// above the buffer. Enough to know a dialog is STILL OPEN, and not enough to
  /// show as a question.
  ///
  /// ⚠️ Measured by the daemon on Codex: it anchors its footer and lets a short
  /// pane cut the top off. A caller must treat this as "keep whatever is
  /// showing", never as "no dialog".
  final bool partial;

  /// A question worth putting a pad over: open, and with its text in hand.
  bool get answerable => !partial && question.isNotEmpty && rows.isNotEmpty;

  /// Changes whenever the dialog does — used to tell a redraw of the SAME
  /// question from a new one.
  String get fingerprint =>
      '$question|${rows.map((r) => '${r.number}.${r.label}').join('|')}';
}

/// Rows that exist in every dialog but can never BE an answer.
final RegExp _chatRow = RegExp(
  r'^chat about (this|these)$',
  caseSensitive: false,
);

/// The free-text row. It opens an editor instead of choosing, so it must never
/// be offered as a selectable label. Claude writes "Type something.", Codex
/// "Type something..." — one trailing dot or three.
final RegExp _typeRow = RegExp(
  r'^(type something\.{0,3}|type your own( answer)?|other \(type your (own|answer)\))$',
  caseSensitive: false,
);

/// The bottom of a live dialog. Each CLI words its own.
///
/// `enter to submit answer` is Codex's `request_user_input`; the rest are
/// Claude's, and Codex's own pickers: `enter continue · esc skip` under its
/// update prompt (update_prompt.rs), `enter/esc confirm · ⌃c quit` under its
/// model migration (model_migration.rs). A digit selects and submits on each of
/// those. Missing one means the dialog is never seen at all — the update prompt
/// went unread, and a tap on `1. Update now` pressed nothing (2026-11-09).
final RegExp _footer = RegExp(
  r'enter to (select|confirm|submit)|enter(/esc)?\s+(submit|confirm|toggle|continue)',
  caseSensitive: false,
);

/// The first row of Codex's folder-trust question (onboarding/trust_directory.rs),
/// which shares the update prompt's `enter continue` footer but not its keys:
/// there `1` only moves the highlight — trust "always requires an explicit
/// Enter" — and `2` quits at once. A tap pressing `1` would change nothing a
/// person could see, so the question is not read as a dialog at all.
final RegExp _codexTrustRow = RegExp(
  r'^(Trust and continue|Yes, continue|Open restricted|Open existing task)$',
);

/// The header of Codex's update prompt, `Update available · 0.165.0 → 0.167.0`.
///
/// ⚠️ **Not the line over the rows.** That is the release-notes link, which a
/// phone pane wraps mid-word, and its `→` reads as a tab bar to the question
/// walk — the dialog was titled `Release notes: https://github.com/openai/codex/releas es/latest`.
final RegExp _codexUpdateHeader = RegExp(r'^Update available\b');

/// Codex's footer, which also says a digit alone does not commit.
final RegExp _enterSubmitsFooter = RegExp(
  r'enter to submit answer',
  caseSensitive: false,
);

/// The footer of a Codex ASYNC question once it has been opened out of the
/// queue (`request_user_input_async`, see [parseQueuedQuestions]):
/// `enter submit   ctrl+] skip   ⌥+↓ main prompt`.
///
/// ⚠️ **Not the synchronous dialog, and it does not behave like one.**
/// Measured on Codex 0.156.1: a digit here selects AND submits — `2` answered
/// "Green" on the spot — where the synchronous dialog's digit only moves the
/// highlight. And the UI appends a free-text `Other` row of its own (the tool
/// tells the model never to include one), which is an editor, not an answer.
///
/// Matched on the words, not the keys: `skip` and `main prompt` are what the
/// hints do, and the keys in front of them are the person's to remap.
final RegExp _asyncFooter = RegExp(
  r'enter\s+submit\b.*\b(skip|main prompt)\b',
  caseSensitive: false,
);

/// The free-text row an async question's UI adds under the model's options.
final RegExp _asyncOtherRow = RegExp(
  r'^other( \(write an answer\))?$',
  caseSensitive: false,
);

/// `❯ 1. Label` — with the caret optional and any checkbox peeled off.
final RegExp _row = RegExp(r'^\s*[❯›>]?\s*(\d+)\.\s+(.+?)\s*$');

final RegExp _checkbox = RegExp(r'^\[([^\]])\]\s*(.*)$');

/// A row drawn as a checkbox, which makes the whole dialog multi-select.
final RegExp _checkboxRow = RegExp(r'^\s*[❯›>]?\s*\d+\.\s+\[');

/// The tab bar above a multi-question dialog, a rule, or a checkbox chip —
/// whichever comes first walking up is the top of this frame.
final RegExp _frameTop = RegExp(r'[←→]');
final RegExp _chipTop = RegExp(r'^[☐☒✔✓]');
final RegExp _ruleTop = RegExp(r'^[─━-]{6,}$');

/// Codex draws an option's description on the SAME line as its label, padded
/// into a second column (`1. Red    Creates a bold, high-contrast`). Claude
/// puts it on the line below, where it is not a row at all and is skipped.
///
/// ⚠️ **Two spaces, not three.** Codex pads to a column, so a label as long as
/// its column leaves only the single gap the padding guarantees — measured on
/// `__fixtures__/question-codex.txt`, where `2. Green  Creates a fresh…` has
/// exactly two and a three-space rule left the description glued to the label.
/// A real label never holds a double space: the dialog collapses its own
/// whitespace before it paints.
final RegExp _codexDescription = RegExp(r'^(.+?)\s{2,}\S');

/// Codex's own chrome, drawn directly above a question with no blank line to
/// separate it: the prompt caret, an event bullet, the status line under the
/// composer, or an async question's `1 of 2` counter. Each marks the top of the
/// dialog's frame.
///
/// ⚠️ Without this the wrap walk had nothing to stop it — Codex paints no rule
/// and no tab bar — and it swallowed the whole transcript into the question.
final RegExp _codexChrome = RegExp(
  r'^\s*[›•❯>]|^\s*(Question \d+/\d+|\d+ of \d+\s*$|Working \(|Ask Codex)',
);

/// Lines that may sit under a live dialog's footer without meaning the engine
/// has moved on: a second footer line, a bare prompt caret, or a rule.
///
/// ⚠️ **The footer WRAPS, and its tail is not a hint word to be listed.** On
/// a 47-column phone pane `Enter to select · ↑/↓ to navigate · Esc to cancel`
/// breaks after `Esc to`, leaving a line that is just `cancel` — and a rule
/// built from the words this parser happened to have seen rejected it, decided
/// the dialog was stale, and hid the pad over a live question. Measured on pane
/// %11 while the dialog was open.
///
/// So the test is SHAPE, not vocabulary: the continuation of a wrapped footer
/// is a short scrap of prose with no sentence-ending punctuation. Engine output
/// under a dead dialog is a real line — long, or punctuated, or marked with the
/// glyph its CLI prefixes results with. [_footerTailWords] is what keeps this
/// from swallowing one.
final RegExp _trailingChrome = RegExp(
  r'^(option \d+/\d+|[\u276f\u203a>]\s*|[\u2502\u251c\u2514\u2500\u2014\-_\s]+)$',
  caseSensitive: false,
);

/// A line that reads as the tail of a footer the pane wrapped.
///
/// ⚠️ **Not a length test.** The first version of this allowed a short,
/// unpunctuated scrap — enough for `cancel`, and nothing else. Then a pane
/// wrapped `Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in
/// Vim · Esc to cancel` onto a second line that was 37 characters and six
/// words, the test rejected it, and the pad vanished the moment the caret
/// reached the last row. Measured on pane %12.
///
/// A footer says what keys do, so its continuation carries the same marks the
/// footer itself does: the `·` it separates hints with, or a `key to verb`
/// phrase such as `Esc to cancel`. Engine output under a dead dialog has
/// neither.
bool _looksLikeFooterTail(String line) {
  // Its own output glyph rules a line out whatever else it holds — every CLI
  // prefixes results with one, and no wrapped footer starts with one.
  if (_outputGlyph.hasMatch(line)) return false;
  if (RegExp(r'[.!?\u3002]$').hasMatch(line)) return false;
  if (_footerHint.hasMatch(line)) return true;
  // A footer can wrap onto a single orphan word — `… · Esc to` breaks and leaves
  // just `cancel`, which carries no hint of its own. One bare word is not a
  // line of output either, so it is allowed through on its shape alone.
  return !line.contains(' ') && line.length <= 16;
}

/// The glyphs a CLI prefixes its own output with.
final RegExp _outputGlyph = RegExp(
  r'^[\u23fa\u2022\u2713\u2717\u203a\u276f>\u2731\u250c\u2514#\[]',
);

/// What a footer's continuation looks like: a `·` separator, or a phrase
/// naming a key and what it does.
///
/// ⚠️ **Every modifier a footer writes, glyphs included, and outside the word
/// boundaries.** Codex's async question wraps its footer on a phone pane and,
/// on its last question, the second line is `⌥+↓ prev question` alone — no
/// `shift+`, no `ctrl+`, nothing this used to know. That line read as output
/// under a dead dialog, the dialog was dropped, and the keyboard never came up
/// for it. Measured on Codex 0.156.1, question 2 of 2. The modifiers sit before
/// the `\b` group because a `\b` cannot follow `+` into `↓` or `]`: neither
/// side is a word character. The bare glyph is there as well as the `+` form,
/// not instead of it: Codex 0.161.0 writes it straight onto the key (`⇧←`,
/// `⌥↓`), 0.156.1 with the `+`.
final RegExp _footerHint = RegExp(
  r'\u00b7|[⌥⌃⇧]\s*\+|[⌥⌃⇧]|\b(?:ctrl|shift|alt|option|opt|meta)\s*\+|\b(to (select|cancel|confirm|submit|toggle|navigate|edit|add|interrupt|view|expand)|esc|enter|tab|\u2191/\u2193|\u2190/\u2192)\b',
  caseSensitive: false,
);

/// The review step's own anchor, in place of the footer it does not paint.
final RegExp _reviewPrompt = RegExp(
  r'ready to submit your answers',
  caseSensitive: false,
);

/// The row that makes a review a review.
final RegExp _submitRow = RegExp(r'^submit answers$', caseSensitive: false);

/// How far under its prompt a review's rows may run.
const int _maxReviewScan = 10;

/// How far above the footer a dialog's rows may run before this stops looking.
const int _maxRowScan = 40;

/// How far above the rows the question may sit.
const int _maxQuestionScan = 12;

/// How many lines a wrapped question may span.
///
/// ⚠️ A real wrapped question is two or three lines on a 47-column phone
/// pane. More than this is the walk having escaped a frame whose top it could
/// not recognise, and the tail alone beats a question with the transcript in
/// it.
const int _maxWrapLines = 4;

/// Read the current dialog off [terminal]'s buffer, or null if there is none.
///
/// ⚠️ **Anchored to the LAST footer, not the first.** The buffer holds
/// scrollback — old dialogs, old plan text — and the live dialog is always the
/// lowest one. Reading upward from the bottom is what keeps an answered
/// question in the scrollback from being shown as an open one.
QuestionPaneView? readQuestionPane(Terminal terminal, QuestionEngine engine) {
  final lines = questionPaneLines(terminal);
  if (lines.isEmpty) return null;
  return parseQuestionLines(lines, engine);
}

/// The buffer as plain text, oldest line first — what every parser here reads.
///
/// Public so one read of the buffer can serve both [parseQuestionLines] and
/// [parseQueuedQuestions] rather than each copying it out again.
///
/// ⚠️ **Reads the buffer, not the viewport.** Someone scrolled up to read
/// history is still being asked the question, and a pad that vanished when they
/// scrolled would be a pad that leaves exactly when it is being read about.
List<String> questionPaneLines(Terminal terminal) {
  final buffer = terminal.buffer;
  final lines = buffer.lines;
  final total = lines.length;
  if (total == 0) return const [];
  // The dialog is at the bottom; everything far above it is scrollback that
  // only slows the walk down.
  final from = total - _bufferScan < 0 ? 0 : total - _bufferScan;
  final out = <String>[];
  for (var i = from; i < total; i++) {
    out.add(lines[i].toString().replaceAll('\u00a0', ' ').trimRight());
  }
  return out;
}

/// How much of the buffer to read back.
///
/// ⚠️ The daemon captures 60 lines and the phone negotiates a 50-line pty, so
/// 80 covers a dialog that begins above the fold with room to spare, without
/// walking scrollback that cannot hold the live dialog anyway.
const int _bufferScan = 80;

/// The parser proper, over lines already stripped of styling.
///
/// Separated from [readQuestionPane] so the shape can be reasoned about against
/// a captured pane without a live terminal.
QuestionPaneView? parseQuestionLines(
  List<String> lines,
  QuestionEngine engine,
) {
  // An MCP server's own question has no digits and no `Enter to …`, so nothing below would ever
  // see it — and with nothing seeing it, the phone had no way to answer it (openharness#1272).
  if (engine == QuestionEngine.claude) {
    final elicitation = _parseElicitation(lines);
    if (elicitation != null) return elicitation;
  }

  // ⚠️ **The review screen paints no footer**, so it has to be found first or
  // not at all. After the last question the dialog becomes "Ready to submit
  // your answers?" over `1. Submit answers` / `2. Cancel` — still open, still
  // waiting, still driven by the same arrows and Enter. Anchoring only on a
  // footer made the pad vanish the moment the caret reached Submit, which is
  // exactly when it is still needed. Measured on pane %8.
  final review = _parseReview(lines);
  if (review != null) return review;

  final footer = lines.lastIndexWhere((l) => _footer.hasMatch(l));
  if (footer < 0) return null;
  // ⚠️ **A footer is not proof the dialog is still open.** The daemon captures
  // the live pane, where an answered dialog is simply gone. This reads a
  // BUFFER, which keeps it in scrollback forever — and anchoring on the last
  // footer alone showed the pad again over a question answered minutes ago,
  // with its options still tappable. Measured against a real pane with the
  // answer and two more turns appended below it.
  //
  // What separates the two is what sits UNDER the footer: a live dialog is the
  // last thing on screen, so only blanks and its own trailing chrome may follow
  // it. One line of ordinary output down there means the engine has moved on.
  if (!_isLastThingOnScreen(lines, footer)) return null;

  final rows = <QuestionPaneRow>[];
  var checkbox = false;
  var start = -1;
  for (var i = footer - 1; i >= 0 && footer - i <= _maxRowScan; i--) {
    final row = _parseRow(lines[i], engine);
    if (row == null) continue;
    rows.insert(0, row);
    if (_checkboxRow.hasMatch(lines[i])) checkbox = true;
    if (row.number == '1') {
      start = i;
      break;
    }
  }

  final asyncQuestion =
      engine == QuestionEngine.codex && _asyncFooter.hasMatch(lines[footer]);
  final enterSubmits =
      !asyncQuestion && _enterSubmitsFooter.hasMatch(lines[footer]);
  // The UI's own free-text row, always last — see [_asyncFooter]. Dropped here
  // rather than folded into [_typeRow]: a Claude dialog's option CAN be called
  // "Other", and there it is an answer.
  if (asyncQuestion &&
      rows.isNotEmpty &&
      _asyncOtherRow.hasMatch(rows.last.label)) {
    rows.removeLast();
  }
  // Rows in view but no "1." above them: the dialog's top is out of the buffer.
  // Only Codex does this, and only its footer proves the dialog is still there.
  if (rows.isNotEmpty && start < 0 && (enterSubmits || asyncQuestion)) {
    return QuestionPaneView(
      question: '',
      rows: rows,
      multi: checkbox,
      enterSubmits: enterSubmits,
      partial: true,
    );
  }
  if (start < 0 || rows.isEmpty) return null;
  if (engine == QuestionEngine.codex &&
      _codexTrustRow.hasMatch(rows.first.label)) {
    return null;
  }

  // The question is the nearest real text line above the rows.
  //
  // ⚠️ **Stop at the frame's top, never walk past it.** Mid-repaint the
  // question line can be blank for one read, and walking on would pick up the
  // PREVIOUS question still in scrollback and pair a stale title with live
  // options. An empty result just means "look again".
  var question = '';
  var questionAt = -1;
  for (var i = start - 1; i >= 0 && start - i <= _maxQuestionScan; i--) {
    final line = lines[i].trim();
    if (line.isEmpty) continue;
    if (_frameTop.hasMatch(line) ||
        _chipTop.hasMatch(line) ||
        _ruleTop.hasMatch(line)) {
      break;
    }
    question = line;
    questionAt = i;
    break;
  }

  // ⚠️ **The question can be WRAPPED, and the daemon does not stitch it.** A
  // 47-column pane broke "…và dài bao lâu?" across two lines and the daemon
  // announced the question as "lâu?" — see `[question] … asking the user ·
  // "lâu?"` in harness.log. The line above is part of the question when it is
  // prose rather than another row or the frame's top.
  if (question.isNotEmpty) {
    question = _stitchWrapped(lines, questionAt, question);
  }
  if (engine == QuestionEngine.codex) {
    question = _codexUpdateTitle(lines, start) ?? question;
  }

  final answerable = rows
      .where((r) => !_chatRow.hasMatch(r.label) && !_typeRow.hasMatch(r.label))
      .toList(growable: false);
  if (answerable.isEmpty) return null;

  return QuestionPaneView(
    question: question,
    rows: answerable,
    multi: checkbox,
    enterSubmits: enterSubmits,
    partial: false,
  );
}

/// Walk up from the question's last line, gathering the lines it wrapped onto.
///
/// [tailAt] is the index [tail] was read from — NOT `start - 1`. The question
/// search skips blank lines, so the two are different whenever a dialog puts a
/// gap between its question and its first row, and walking from the wrong one
/// appended the tail to itself ("…bao lâu? lâu?" on a live 47-column pane).
///
/// ⚠️ **Bounded by [_maxWrapLines], and that bound is load-bearing.** A dialog
/// whose frame has no rule or tab bar above the question — Codex draws none —
/// has nothing to stop this walk, and it ran to the top of the buffer and
/// returned the entire screen as the question, transcript and all. Real wrapped
/// questions are two or three lines; anything longer is the walk having escaped
/// its frame, and the tail alone is the better answer.
String _stitchWrapped(List<String> lines, int tailAt, String tail) {
  if (tailAt <= 0) return tail;
  final parts = <String>[tail];
  for (var i = tailAt - 1; i >= 0 && tailAt - i <= _maxWrapLines; i--) {
    final line = lines[i].trim();
    // A blank line is the top of the question's own block in every dialog that
    // leaves one.
    if (line.isEmpty) break;
    if (_frameTop.hasMatch(line) ||
        _chipTop.hasMatch(line) ||
        _ruleTop.hasMatch(line)) {
      break;
    }
    // Another numbered row above means the question never wrapped — what is up
    // there belongs to a different frame.
    if (_row.hasMatch(line)) break;
    // Codex paints its own chrome directly above the question with no blank
    // line between: a prompt caret, a bullet, or its status/model line. Each is
    // the top of the frame as surely as a rule would be.
    if (_codexChrome.hasMatch(line)) break;
    parts.insert(0, line);
  }
  return parts.join(' ');
}

/// The header of Codex's update prompt over its first row at [start], or null
/// when the dialog is another one — see [_codexUpdateHeader].
///
/// Stops at another dialog's row or at Codex's own chrome: the top of this
/// frame, above which a header belongs to an earlier prompt in the scrollback.
String? _codexUpdateTitle(List<String> lines, int start) {
  for (var i = start - 1; i >= 0 && start - i <= _maxQuestionScan; i--) {
    final line = lines[i].trim();
    if (_codexUpdateHeader.hasMatch(line)) return line;
    if (_row.hasMatch(line) || _codexChrome.hasMatch(line)) return null;
  }
  return null;
}

/// The review step, which closes a multi-question dialog.
///
/// It has no footer of its own — `Ready to submit your answers?` and its two
/// rows are the whole frame — so it is anchored on that line instead, and only
/// when it is the last thing on screen.
///
/// Returned as an ordinary question: the pad drives it exactly as it drives any
/// other, and calling it something else would only make the caller ask why.
QuestionPaneView? _parseReview(List<String> lines) {
  final at = lines.lastIndexWhere((l) => _reviewPrompt.hasMatch(l));
  if (at < 0) return null;
  final rows = <QuestionPaneRow>[];
  var sawSubmit = false;
  for (var i = at + 1; i < lines.length && i - at <= _maxReviewScan; i++) {
    final line = lines[i].trim();
    if (line.isEmpty) continue;
    final row = _parseRow(lines[i], QuestionEngine.claude);
    if (row == null) {
      // Anything else under the prompt means this review has been answered and
      // what follows is the engine's output.
      if (_trailingChrome.hasMatch(line) || _looksLikeFooterTail(line)) {
        continue;
      }
      return null;
    }
    rows.add(row);
    if (_submitRow.hasMatch(row.label)) sawSubmit = true;
  }
  // Both halves matter: the prompt alone appears in scrollback too, and it is
  // the Submit row still being drawn under it that says this one is live.
  if (!sawSubmit || rows.isEmpty) return null;
  return QuestionPaneView(
    question: lines[at].trim(),
    rows: rows,
    multi: false,
    enterSubmits: false,
    partial: false,
  );
}

/// The button row of an MCP elicitation, the caret on Accept (group 1), on
/// Decline (group 2), or on neither while a field of the form has it.
///
/// Claude Code 2.1.299 draws it as `[caret] Accept  [caret] Decline`, an empty
/// caret slot being a space — `  ❯ Accept    Decline` or `    Accept  ❯ Decline`.
final RegExp _elicitationButtons = RegExp(
  r'^\s*([❯›>]\s)?\s*Accept\s+([❯›>]\s)?\s*Decline\s*$',
);

/// The elicitation's footer — `Esc to cancel · ↑/↓ to navigate`. The keys are
/// the person's to remap; what they do is not.
final RegExp _elicitationFooter = RegExp(
  r'\bto (cancel|navigate)\b',
  caseSensitive: false,
);

/// The elicitation's title — `MCP server “claude.ai Supabase” requests your
/// input` — which a narrow pane wraps after `requests`.
final RegExp _elicitationTitle = RegExp(
  r'^MCP server\b.*?\brequests\s+your\s+input',
  caseSensitive: false,
);

/// How many lines the elicitation's title may wrap onto.
const int _maxTitleLines = 3;

/// Claude Code's MCP elicitation — a server asking for confirmation, or a
/// small form, in the middle of a tool call:
///
/// ```
/// ───────────────────────────────────────────────
///   MCP server “claude.ai Supabase” requests your input
///
///   This SQL includes destructive operations…
///
///   ❯ Accept    Decline
///
///   Esc to cancel · ↑/↓ to navigate
/// ```
///
/// Measured on a live 47-column pane. It is driven by keys, not digits:
/// `←`/`→` swap the caret between the two buttons, Enter presses the one it is
/// on, Esc cancels. With no fields the caret starts on Accept; with fields it
/// starts on the first field, and the buttons show no caret at all.
///
/// Anchored like every other dialog here: to the LOWEST button row, live only
/// while nothing but its footer is drawn under it, and with its title above it
/// inside the same frame.
QuestionPaneView? _parseElicitation(List<String> lines) {
  final at = lines.lastIndexWhere((l) => _elicitationButtons.hasMatch(l));
  if (at < 0) return null;
  var footer = false;
  for (var i = at + 1; i < lines.length; i++) {
    final line = lines[i].trim();
    if (line.isEmpty) continue;
    if (_elicitationFooter.hasMatch(line)) {
      footer = true;
      continue;
    }
    if (_trailingChrome.hasMatch(line) || _looksLikeFooterTail(line)) continue;
    // Anything else under the buttons is the engine having moved on.
    return null;
  }
  if (!footer) return null;
  final title = _elicitationTitleAbove(lines, at);
  if (title == null) return null;
  final caret = _elicitationButtons.firstMatch(lines[at])!;
  return QuestionPaneView(
    question: title,
    rows: const [
      QuestionPaneRow(number: '1', label: 'Accept', checked: false),
      QuestionPaneRow(number: '2', label: 'Decline', checked: false),
    ],
    multi: false,
    enterSubmits: false,
    partial: false,
    kind: QuestionPaneKind.elicitation,
    focused: caret.group(1) != null
        ? '1'
        : caret.group(2) != null
        ? '2'
        : null,
  );
}

/// The elicitation's title, its wrapped lines stitched, found walking up from
/// the button row at [buttons] — but never past the rule over the dialog, where
/// an answered one in the scrollback would be.
String? _elicitationTitleAbove(List<String> lines, int buttons) {
  for (var i = buttons - 1; i >= 0 && buttons - i <= _maxRowScan; i--) {
    final line = lines[i].trim();
    if (_ruleTop.hasMatch(line)) return null;
    if (!line.startsWith('MCP server')) continue;
    var title = line;
    for (var j = i + 1; j < buttons && j - i < _maxTitleLines; j++) {
      if (_elicitationTitle.hasMatch(title)) break;
      final next = lines[j].trim();
      if (next.isEmpty) break;
      title = '$title $next';
    }
    final match = _elicitationTitle.firstMatch(title);
    return match?.group(0);
  }
  return null;
}

/// Is the dialog ending at [footer] the last thing drawn on the pane?
///
/// Everything below it must be blank or the dialog's own trailing chrome.
/// Codex draws TWO footer lines (`option 1/4 | tab to add notes` above
/// `enter to submit answer | esc to interrupt`) and an empty prompt line can
/// follow either CLI, so a handful of recognised lines are allowed through —
/// but anything the engine printed afterwards is not.
bool _isLastThingOnScreen(List<String> lines, int footer) {
  for (var i = footer + 1; i < lines.length; i++) {
    final line = lines[i].trim();
    if (line.isEmpty) continue;
    if (_footer.hasMatch(line)) continue;
    if (_trailingChrome.hasMatch(line)) continue;
    // The footer itself, wrapped. Not limited to the line directly under it:
    // `Enter to select · Tab/Arrow keys to navigate · ctrl+g to edit in Vim ·
    // Esc to cancel` takes three lines on a 47-column pane, and each carries
    // the marks _looksLikeFooterTail reads.
    if (_looksLikeFooterTail(line)) continue;
    return false;
  }
  return true;
}

/// How many lines one answer may run to, its own row included — a label the
/// pane wrapped and a description of three or four lines on a narrow phone.
const int _maxAnswerLines = 8;

/// Where each answer of [view] is drawn on [terminal]'s buffer: its own row and
/// the lines under it that belong to it, as absolute buffer line indices, top
/// answer first. What the phone draws a band across and takes a tap on.
///
/// ⚠️ **The lowest dialog only**, as [readQuestionPane] reads it. The walk goes
/// up from the bottom, takes the first row of each answer it meets, and stops
/// at row 1 — an answered copy of the same question in the scrollback above is
/// never the one found.
///
/// A line belongs to the answer above it while it is indented at least as far
/// as that answer's label: Claude draws the description there, and a wrapped
/// label carries on there. A blank line, any other row (`5. Type something.`),
/// a rule or the footer ends it.
///
/// An MCP elicitation's two answers share one line, so each carries the
/// [columns] it covers — see [_elicitationAnswerLines]. Null everywhere else:
/// the answer is its rows' full width.
List<({String number, int first, int last, ({int start, int end})? columns})>
questionAnswerLines(Terminal terminal, QuestionPaneView view) {
  final lines = terminal.buffer.lines;
  final total = lines.length;
  if (total == 0 || view.rows.isEmpty) return const [];
  String text(int i) =>
      lines[i].toString().replaceAll('\u00a0', ' ').trimRight();
  if (view.kind == QuestionPaneKind.elicitation) {
    return _elicitationAnswerLines(terminal, text);
  }
  final wanted = {for (final row in view.rows) row.number: row.label};
  final found =
      <
        ({String number, int first, int last, ({int start, int end})? columns})
      >[];
  final from = total - _bufferScan < 0 ? 0 : total - _bufferScan;
  for (var i = total - 1; i >= from && wanted.isNotEmpty; i--) {
    final line = text(i);
    final match = _row.firstMatch(line);
    if (match == null) continue;
    final number = match.group(1)!;
    final label = wanted[number];
    if (label == null || !line.contains(label)) continue;
    wanted.remove(number);
    // The label's column: past `❯ 1. `, wherever the caret and the digits put it.
    final indent = line.indexOf(
      match.group(2)!,
      line.indexOf('$number.') + number.length + 1,
    );
    var last = i;
    for (var j = i + 1; j < total && j - i < _maxAnswerLines; j++) {
      final next = text(j);
      if (next.trim().isEmpty ||
          _row.hasMatch(next) ||
          _ruleTop.hasMatch(next.trim()) ||
          _footer.hasMatch(next)) {
        break;
      }
      if (next.length - next.trimLeft().length < indent) break;
      last = j;
    }
    found.add((number: number, first: i, last: last, columns: null));
    // Row 1 is the dialog's top: every other answer is below it.
    if (number == '1') break;
  }
  found.sort((a, b) => a.first.compareTo(b.first));
  return found;
}

/// Where an MCP elicitation's Accept and Decline are drawn: the lowest button
/// row, split between the two words.
///
/// Each takes its caret's slot and a little either side, and the gap between
/// them is shared at its middle — a thumb lands near a word, not on it, and a
/// band no wider than `Accept` would be missed as often as hit. The row's
/// columns are its string's indices: the caret and the words are all one cell
/// wide.
List<({String number, int first, int last, ({int start, int end})? columns})>
_elicitationAnswerLines(Terminal terminal, String Function(int i) text) {
  final total = terminal.buffer.lines.length;
  final from = total - _bufferScan < 0 ? 0 : total - _bufferScan;
  for (var i = total - 1; i >= from; i--) {
    final line = text(i);
    if (!_elicitationButtons.hasMatch(line)) continue;
    final accept = line.indexOf('Accept');
    final decline = line.indexOf('Decline', accept);
    final middle = (accept + 'Accept'.length + decline) ~/ 2;
    final end = decline + 'Decline'.length + 2;
    return [
      (
        number: '1',
        first: i,
        last: i,
        columns: (start: accept - 2 < 0 ? 0 : accept - 2, end: middle),
      ),
      (
        number: '2',
        first: i,
        last: i,
        columns: (
          start: middle,
          end: end > terminal.viewWidth ? terminal.viewWidth : end,
        ),
      ),
    ];
  }
  return const [];
}

QuestionPaneRow? _parseRow(String line, QuestionEngine engine) {
  final m = _row.firstMatch(line);
  if (m == null) return null;
  final raw = m.group(2)!;
  final box = _checkbox.firstMatch(raw);
  var label = (box != null ? box.group(2)! : raw).trim();
  // Codex pads a description into a second column on the row itself; Claude
  // never does, so this only ever runs where it was measured.
  if (engine == QuestionEngine.codex) {
    final split = _codexDescription.firstMatch(label);
    if (split != null) label = split.group(1)!.trim();
  }
  if (label.isEmpty) return null;
  return QuestionPaneRow(
    number: m.group(1)!,
    label: label,
    checked: box != null && box.group(1)!.trim().isNotEmpty,
  );
}

/// Codex's async questions, waiting in its queue rather than open on screen.
///
/// ```
/// • Queued follow-up inputs
///   ? 1 question
///     shift+← to answer
///
/// › Ask Codex to do anything
/// ```
///
/// ⚠️ **Why a dialog parser cannot see this.** `request_user_input_async` asks
/// and lets the agent carry on working: nothing is open, nothing has a footer
/// or rows, and the composer stays live under it. The question only becomes a
/// dialog once [answerKey] is pressed — and on a phone that key is one the
/// keyboard does not have.
class QueuedQuestions {
  const QueuedQuestions({required this.count, required this.answerKey});

  /// How many are waiting — `? 2 questions`.
  final int count;

  /// The key the hint says opens the first of them, as Codex names it — see
  /// [KeyChord] for why it is read rather than assumed.
  final KeyChord answerKey;

  @override
  bool operator ==(Object other) =>
      other is QueuedQuestions &&
      other.count == count &&
      other.answerKey == answerKey;

  @override
  int get hashCode => Object.hash(count, answerKey);
}

/// `? 1 question` — the count line. Its wording varies with the count and, per
/// the strings Codex 0.156.1 carries, may say `unanswered`.
///
/// ⚠️ **The countdown is still the queue.** Codex times a queued question for
/// 30 s and draws its last 20 s after the count, `· 20s` down to `· 1s`, then
/// the plain line again; the question waits all along. Read without it, the
/// line was missing for those 20 s and the phone dropped its answer control.
final RegExp _queuedCount = RegExp(
  r'^\s*\?\s+(\d+)\s+(?:unanswered\s+)?questions?(?:\s+·\s+\d{1,2}s)?\s*$',
  caseSensitive: false,
);

/// `shift+← to answer` — and `shift + ← to answer`, which is how the same hint
/// was captured from another install: the key's spacing is not fixed.
final RegExp _queuedHint = RegExp(
  r'^\s*(\S(?:.*\S)?)\s+to answer\s*$',
  caseSensitive: false,
);

/// Codex's composer line — `› Ask Codex to do anything`, or `›` over a draft.
final RegExp _composer = RegExp(r'^\s*\u203a(\s|$)');

/// How far above its hint the count line may sit. They are adjacent in every
/// capture; one line of slack covers a repaint caught mid-way.
const int _maxQueuedCountGap = 2;

/// How far under the hint Codex's composer must be.
///
/// ⚠️ **The composer is what says the queue is live.** The block is part of
/// Codex's bottom pane, always drawn right above the composer; one read with
/// the hint and no composer under it is scrollback, or a Codex that has exited,
/// and a button pressing a key into either would type into whatever is there
/// now. The slack is for queued follow-up messages, which the same block can
/// list under the question.
const int _maxQueuedComposerScan = 10;

/// Read Codex's queued async questions off the buffer, or null if none wait.
///
/// ⚠️ **Codex only, and only its live bottom pane.** Anchored to the LAST hint
/// in the buffer, for the reason [readQuestionPane] anchors to the last
/// footer, and only when Codex's composer is still drawn under it.
QueuedQuestions? parseQueuedQuestions(List<String> lines) {
  // ⚠️ **Every candidate from the bottom up, not just the last one.** A hint's
  // shape — words, then `to answer` — is also the shape of a sentence, and the
  // lowest such line can be the person's own draft in the composer. Each is
  // checked in turn, and the first that is a real hint wins.
  for (var at = lines.length - 1; at >= 0; at--) {
    final match = _queuedHint.firstMatch(lines[at]);
    if (match == null) continue;
    final found = _queuedAt(lines, at, match.group(1)!);
    if (found != null) return found;
  }
  return null;
}

/// The queue whose hint is on line [hintAt], naming [keyText] — or null when
/// that line is not one.
QueuedQuestions? _queuedAt(List<String> lines, int hintAt, String keyText) {
  var count = 0;
  for (var i = hintAt - 1; i >= 0 && hintAt - i <= _maxQueuedCountGap; i--) {
    final match = _queuedCount.firstMatch(lines[i]);
    if (match != null) {
      count = int.parse(match.group(1)!);
      break;
    }
    // Only blanks may stand between the two; anything else means this hint
    // belongs to something other than a question count.
    if (lines[i].trim().isNotEmpty) return null;
  }
  if (count <= 0) return null;

  var live = false;
  for (
    var i = hintAt + 1;
    i < lines.length && i - hintAt <= _maxQueuedComposerScan;
    i++
  ) {
    if (_composer.hasMatch(lines[i])) {
      live = true;
      break;
    }
    // A dialog under the hint means the question has already been opened.
    if (_footer.hasMatch(lines[i])) return null;
  }
  if (!live) return null;

  final key = KeyChord.parse(keyText);
  // A key this cannot press is no key at all — see [KeyChord].
  if (key == null) return null;
  return QueuedQuestions(count: count, answerKey: key);
}
