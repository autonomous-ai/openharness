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

import 'dart:math' as math;

import 'package:xterm/xterm.dart';

import 'key_chord.dart';

/// Which CLI painted the dialog — the two this parser is verified against.
///
/// The engine matters for the frame alone: a digit answers in both.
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
    this.cut = false,
  });

  /// The digit to press.
  final String number;

  final String label;

  /// Its words may go on in the line under it, which the screen alone can't tell from its description: [label] is
  /// then only its first line.
  final bool cut;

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
    this.message = '',
    this.whole = true,
    this.command = false,
    this.tabbed = false,
    this.noteOpen = false,
    this.own = true,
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

  /// Each answer is one tap: open and [own], not several answers at once, and — for an
  /// MCP form — not while one of its fields has the caret, which only the
  /// keyboard can fill in.
  bool get tappable =>
      answerable &&
      own &&
      !multi &&
      !noteOpen &&
      (kind != QuestionPaneKind.elicitation || focused != null);

  /// Empty when [partial] — the dialog is open but its question has scrolled
  /// out of the buffer.
  final String question;

  /// [QuestionPaneKind.elicitation] only: what the server says under its title,
  /// and the form's fields as they are filled in, as drawn. Not in [question],
  /// nor in [fingerprint]: the form stays the same one while it is typed into.
  final String message;

  /// All it asks, for whoever shows it in place of the pane.
  String get asked => message.isEmpty ? question : '$question\n$message';

  /// Whether [other] asks and says the same, so that an answer to it is one to
  /// this too.
  bool isSameAs(QuestionPaneView other) =>
      fingerprint == other.fingerprint && message == other.message;

  final List<QuestionPaneRow> rows;

  /// Rows render as `[ ]` / `[✔]`: a digit toggles rather than answers.
  final bool multi;

  /// A question of Codex's `request_user_input` form, by its footer. Its digit
  /// answers it and goes on to the next, so no Enter goes after it, and a
  /// second digit would answer that one (openharness#6262).
  final bool enterSubmits;

  /// A note is open under that form's answers, which takes every key.
  final bool noteOpen;

  /// The dialog is on screen but its top — the question and its first rows — is
  /// above the buffer. Enough to know a dialog is STILL OPEN, and not enough to
  /// show as a question.
  ///
  /// ⚠️ Measured by the daemon on Codex: it anchors its footer and lets a short
  /// pane cut the top off. A caller must treat this as "keep whatever is
  /// showing", never as "no dialog".
  final bool partial;

  /// All of what it asks is in [asked]: its own title was found, with every row from there to its answers on the
  /// screen, and nothing else there could be that title. In doubt it is not whole.
  ///
  /// ⚠️ **For whoever shows [asked] in place of the pane.** Over the pane itself the dialog is in sight, and is
  /// answered as ever.
  final bool whole;

  /// Its [rows] are its answers, every one: a pane too low for them all may have numbered rows of what it shows in the
  /// place of the first, whose digits then press those out of sight.
  final bool own;

  /// It asks to run a command, whose rows [question] keeps as the engine draws them.
  final bool command;

  /// Claude Code's `Ask` line over it names tabs (#6161): it is one of several questions, answered one by one and sent
  /// from its Submit tab, so a tap on one of its rows is not the whole answer.
  final bool tabbed;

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
/// be offered as a selectable label. Claude Code writes "Type something.", and
/// since 2.1.339 "Type something else". The other words are other engines',
/// kept the same as the computer's `TYPE_ROW` (`engines/kit/questionPane.ts`).
final RegExp _typeRow = RegExp(
  r'^(type something( else)?\.{0,3}|type your own( answer)?|other \(type your (own|answer)\))$',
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
  r'enter to (select|confirm|submit)|enter(/esc)?\s+(submit|confirm|toggle|continue)|(?:^|·)\s*space to toggle\s*(?:·|$)',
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

/// The header of Codex's update prompt, `Update available · 0.165.0 → 0.167.0`, which is all of its question: the
/// release-notes link under it is wrapped mid-word on a phone pane.
final RegExp _codexUpdate = RegExp(r'^Update available\b');

/// The footer of Codex's `request_user_input` form: the last of its questions says `all`.
final RegExp _enterSubmitsFooter = RegExp(
  r'enter to submit (answer|all)\b',
  caseSensitive: false,
);

/// The footer of a Codex ASYNC question once it has been opened out of the
/// queue (`request_user_input_async`, see [parseQueuedQuestions]):
/// `enter submit   ctrl+] skip   ⌥+↓ main prompt`.
///
/// ⚠️ **Not the synchronous dialog.** A digit answers here too (measured on
/// Codex 0.156.1: `2` answered "Green" on the spot), but the UI appends a free-text `Other` row of its own (the tool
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
final RegExp _row = RegExp(r'^\s*(?:[❯›>]\s*)?(\d+)\.\s+(.+?)\s*$');

final RegExp _checkbox = RegExp(r'^\[([^\]])\]\s*(.*)$');

/// A row drawn as a checkbox, which makes the whole dialog multi-select.
final RegExp _checkboxRow = RegExp(r'^\s*[❯›>]?\s*\d+\.\s+\[');

/// A rule, in any dialog.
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

/// The answer of an engine's own approval.
final RegExp _approvalRow = RegExp(
  r'^No, (?:and tell (?:Codex|Claude)|continue without)\b',
);

/// What Codex heads its dialogs with. Not every one: see [_codexAsked].
final RegExp _codexTitle = RegExp(
  r'^(?:Would you like to (?:run the following command\?|make the following edits\?|grant these permissions\?|send input to )'
  r'|Do you want to approve network access to |Implement this plan\?'
  r'|Question \d+/\d+\b|Field \d+/\d+\b'
  r"|Update available\b|Codex just got an upgrade\b|Hooks need review\b|You[’']re now using )",
);
final RegExp _codexRunTitle = RegExp(
  r'^Would you like to run the following command\?',
);

/// An async question's place among those of its call, over its words.
final RegExp _codexPlace = RegExp(r'^\d+ of \d+$');

/// A title that only says where in a form the question is, and is no part of it.
final RegExp _codexCounter = RegExp(r'^(?:Question|Field) \d+/|^\d+ of \d+$');
final RegExp _codexQueue = RegExp(r'^• Queued follow-up inputs\b');

/// The rules inside one of Claude Code's dialogs, around what it asks about.
final RegExp _dashedRule = RegExp(r'^\s*[╌┄┈]{6,}$');

/// Where a command starts, and what may stand between it and its title.
final RegExp _codexDollar = RegExp(r'^\s*\$(?: |$)');
final RegExp _codexEnvironment = RegExp(r'^Environment: ');
final RegExp _codexReason = RegExp(r'^Reason: ');

/// What an engine draws for the rows it left out: of a command, of a dialog longer than the pane, of its answers, of a
/// question on pages (Codex's).
final RegExp _leftOut = RegExp(
  r'^\s*(?:\[… \d+ lines?\]|[↑↓] \d+ more\b|[↑↓] \d+\. |\+\d+ more\b|option \d+/\d+\b|(?:Question \d+/\d+\b.*· )?page \d+/\d+\b)',
);

/// Of those, what says the first answers may be out of sight: Claude Code's `↑ 3. Blue`, the first row it draws (its
/// `↑ 3 more lines` counts the conversation's), and Codex's mark on a later answer.
final RegExp _scrolled = RegExp(r'^\s*(?:↑ \d+\. |option (?!1/)\d+/\d+\b)');

/// Claude Code's `+3 more options` under a list too long for the pane, alone or after `↑ 2 more lines · `.
final RegExp _moreAnswers = RegExp(r'(?:^\s*|· )\+\d+ ');

/// Claude Code's `↑ 3 more lines` under a dialog cut at the pane's top.
final RegExp _moreLines = RegExp(r'^\s*↑ \d+ more line');

/// An answer with the engine's mark on it.
final RegExp _marked = RegExp(r'^\s*[❯›]\s*\d+\. ');

/// The start of the commands an answer would let run unasked.
final RegExp _codexAllowed = RegExp(r'commands that start with `([^`]*)`');

/// The rule Claude Code draws over a dialog, in the first column, where the text of one of its approvals never is.
final RegExp _claudeFrame = RegExp(r'^[─▔]{6,}$');

/// The first row under it, of a question of the model's: its chip, or its tab bar.
final RegExp _claudeChip = RegExp(r'^(?:←\s+)?[☐☒✔] |[☐☒✔].*→$');

/// Or since 2.1.339 its `Ask` line (#6161): `Ask · Drink` over one question, or the names of its tabs, the last `Submit`,
/// on rows of their own under it, indented one more where the line wraps, a blank row under them.
final RegExp _claudeAskOne = RegExp(r'^  Ask · \S');
final RegExp _claudeAskTabs = RegExp(r'^  Ask  \S');
final RegExp _claudeAskWrapped = RegExp(r'^   \S');
final RegExp _claudeAskEnd = RegExp(r'(?:^\s*|\s{2,}|✔ )Submit$');
final RegExp _claudeCommand = RegExp(r'^\S+ command\b');

/// What Claude Code says of an approval it doesn't show in full, and where it cuts a long name.
final RegExp _claudeHidden = RegExp(
  r'cannot be (?:reviewed|shown in full)|too (?:large|much) to (?:preview|show)|too deeply nested to render|could not be parsed for preview|was not previewed|…',
);

/// What it asks of a page, the last rows of a fetch's box.
final RegExp _claudePrompt = RegExp(r'^ prompt:(?: |$)');

/// The line it draws beside a question's words.
final RegExp _claudeGutter = RegExp(r'^\s*│ ?');

/// The conversation's own rows, which no dialog goes on over.
final RegExp _claudeSaid = RegExp(r'^[⏺●❯✻]|^\s*⎿');

/// Letters a terminal draws as nothing or as a space they are not, or that turn others around: a command with one reads
/// as another. The computer's reader has the same (`UNSEEN`, cli/src/engines/kit/questionPane.ts).
///
/// ⚠️ **Not in what is only said** ([_letsDo]): French, Japanese, Persian and many an emoji are written with them. Words
/// read as others only by those that turn letters around, [_turned].
final RegExp _unseen = RegExp(
  r'[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800]',
  unicode: true,
);

/// Letters a terminal draws wider than the engine counts them, so the end of
/// their row is out of sight. The computer's reader has the same, and how they
/// were measured (`RUNS_ON`, cli/src/engines/kit/questionPane.ts).
final RegExp _drawnWider = RegExp(
  r'[\u261d\u26f9\u270c\u270d\u3248-\u324f\u{1f1e6}-\u{1f1ff}\u{1f3cb}\u{1f3cc}\u{1f3fb}-\u{1f3ff}\u{1f574}\u{1f575}\u{1f590}]|(?=\p{Grapheme_Extend})[\p{Mc}\p{Lm}]|[\u0d4e\ua8fa\u{111c2}\u{111c3}\u{1193f}\u{11941}\u{11a3a}\u{11a84}-\u{11a89}\u{11d46}\u{11f02}]|[\u00ad\u0605\u070f\u0890\u0891\u08e2\u3164\ufeff\uffa0]|(?<!(?![\u{1f6d8}\u{1fa70}-\u{1faff}])\p{Extended_Pictographic}|[\d#*](?=\ufe0f\u20e3))\ufe0f',
  unicode: true,
);

/// And those it draws narrower: old letters of the screen stay in the row
/// (`FALLS_SHORT` there).
final RegExp _fallsShort = RegExp(
  r'[\p{Mc}\u17a4\u17d8\u2630-\u2637\u268a-\u268f\u2d7f\u4dc0-\u4dff\u{110bd}\u{110cd}\u{1171e}\u{1d300}-\u{1d356}\u{1d360}-\u{1d376}\u{1fa89}\u{1fa8f}\u{1fabe}\u{1fac6}\u{1fadc}\u{1fadf}\u{1fae9}]',
  unicode: true,
);

final RegExp _turned = RegExp(r'[\u202a-\u202e\u2066-\u2069]');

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
const String _reviewPrompt = 'Ready to submit your answers?';

/// The two rows under it, all there is to the pane's end.
final List<RegExp> _reviewRows = [
  RegExp(r'^[❯›> ] 1\. Submit answers$'),
  RegExp(r'^[❯›> ] 2\. Cancel$'),
];

/// Its tab bar, right under its rule.
final RegExp _reviewTabs = RegExp(r'^←\s.*✔ Submit\s+→$');

/// A row between the two: its heading, what it says of a question not answered, or a question and its answer, indented.
final RegExp _reviewSaid = RegExp(r'^(?:$|Review your answers$|⚠ | )');

/// How far above the footer a dialog's rows may run before this stops looking.
const int _maxRowScan = 40;

/// Read the current dialog off [terminal]'s buffer, or null if there is none.
///
/// ⚠️ **Anchored to the LAST footer, not the first.** The buffer holds
/// scrollback — old dialogs, old plan text — and the live dialog is always the
/// lowest one. Reading upward from the bottom is what keeps an answered
/// question in the scrollback from being shown as an open one.
QuestionPaneView? readQuestionPane(Terminal terminal, QuestionEngine engine) {
  final lines = questionPaneLines(terminal);
  if (lines.isEmpty) return null;
  return parseQuestionLines(
    lines,
    engine,
    screen: terminal.viewHeight,
    columns: terminal.viewWidth,
  );
}

/// The buffer as plain text, oldest line first, its letters as they came: [parseQuestionLines] tells a space from a
/// letter that looks like one, and every other parser reads [plainSpaces] of it.
///
/// Public so one read of the buffer can serve them all rather than each copying it out again.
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
  // Never less than the screen: a title further up on it would go unseen.
  final int scan = math.max(_bufferScan, terminal.viewHeight);
  final from = math.max(0, total - scan);
  final out = <String>[];
  for (var i = from; i < total; i++) {
    out.add(lines[i].toString());
  }
  return out;
}

/// [lines] with the space an engine's own rows may be drawn with, which breaks no line, as a plain one, and none at
/// their ends.
List<String> plainSpaces(List<String> lines) => [
  for (final line in lines) line.replaceAll('\u00a0', ' ').trimRight(),
];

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
///
/// The last [screen] of the lines [drawn] are on the screen, all of them unless told; the others are its scrollback.
/// [columns] is the pane's width: without it no answer is told cut.
QuestionPaneView? parseQuestionLines(
  List<String> drawn,
  QuestionEngine engine, {
  int? screen,
  int? columns,
}) {
  final lines = plainSpaces(drawn);
  final top = lines.length - (screen ?? lines.length);
  // An MCP server's own question has no digits and no `Enter to …`, so nothing below would ever
  // see it — and with nothing seeing it, the phone had no way to answer it (openharness#1272).
  if (engine == QuestionEngine.claude) {
    final elicitation = _parseElicitation(lines, drawn, top);
    if (elicitation != null) return elicitation;
    final review = _parseReview(lines, top);
    if (review != null) return review;
  }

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

  var rows = <QuestionPaneRow>[];
  final rowsAt = <int>[];
  var checkbox = false;
  var start = -1;
  for (var i = footer - 1; i >= 0 && footer - i <= _maxRowScan; i--) {
    final row = _parseRow(lines[i], engine);
    if (row == null) continue;
    rows.insert(0, switch (engine) {
      QuestionEngine.codex => _codexWholeLabel(lines, i, row),
      QuestionEngine.claude when _runsOn(lines, i, columns) => QuestionPaneRow(
        number: row.number,
        label: row.label,
        checked: row.checked,
        cut: true,
      ),
      _ => row,
    });
    rowsAt.insert(0, i);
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

  // Any other run of numbers holds a row that is some other text's.
  final inOrder = rows.indexed.every((row) => row.$2.number == '${row.$1 + 1}');
  // Codex's forms and its queue ask what the model asks, whatever an answer there says.
  final answers = enterSubmits || asyncQuestion
      ? const <QuestionPaneRow>[]
      : [for (final at in rowsAt) _wholeAnswer(lines, at)];
  final approval = answers.any((row) => _approvalRow.hasMatch(row.label));
  if (approval) rows = answers;
  final asked = switch (engine) {
    QuestionEngine.codex => _codexAsked(
      lines,
      start,
      top,
      rows,
      approval: approval,
      form: enterSubmits,
      async: asyncQuestion,
    ),
    QuestionEngine.claude => _claudeAsked(
      lines,
      start,
      top,
      rows,
      approval: approval,
    ),
  };

  final answerable = rows
      .where((r) => !_chatRow.hasMatch(r.label) && !_typeRow.hasMatch(r.label))
      .toList(growable: false);
  if (answerable.isEmpty) return null;

  // It asks to be let do something, by any answer in sight, and is no question of the model's.
  final codex = engine == QuestionEngine.codex;
  final lets =
      approval ||
      !enterSubmits &&
          !asyncQuestion &&
          rows.any((row) => _letsOrNot.hasMatch(row.label)) &&
          (codex ||
              !rows.any(
                (row) =>
                    _chatRow.hasMatch(row.label) ||
                    _typeRow.hasMatch(row.label),
              ));
  // Codex's mark on a later row, or on none: a low pane may have rows of its command in the place of those over it. Its
  // approval of a tool has the mark further in, over another footer.
  final mark = approval || lines[footer].contains('to confirm')
      ? _codexMark
      : _codexToolMark;
  // A list scrolled past its first answer: the numbers over those in sight are of the question's words.
  // Claude Code's mark takes the place of its `↑`, and the count under the list doesn't say which side is left out.
  final list = drawn.sublist(start, footer + 1);
  final scrolled =
      list.any(_scrolled.hasMatch) ||
      list.any(_moreAnswers.hasMatch) &&
          (!_marked.hasMatch(lines[start]) ||
              rowsAt.skip(1).any((at) => _marked.hasMatch(lines[at]))) ||
      // Over the pane's top, where a list cut there has only what was said before it.
      start < top && list.any(_moreLines.hasMatch);
  final own =
      inOrder &&
      !scrolled &&
      _areAnswers(lines, rowsAt) &&
      _areTogether(lines, rowsAt, further: lets || codex) &&
      (!lets || !codex || mark.hasMatch(lines[start]));
  final dialog = drawn.sublist(asked.from, footer + 1);
  return QuestionPaneView(
    question: asked.text,
    rows: answerable,
    multi: checkbox,
    enterSubmits: enterSubmits,
    partial: false,
    whole:
        asked.whole &&
        own &&
        !dialog.any(_leftOut.hasMatch) &&
        !dialog.any(_turned.hasMatch) &&
        !((approval || asked.command) &&
            _letsDo(drawn.sublist(asked.from, start), engine).any(
              (line) =>
                  _unseen.hasMatch(line) ||
                  _drawnWider.hasMatch(line) ||
                  _fallsShort.hasMatch(line),
            )) &&
        // A row that runs on over the command's may be a reason's or a reply's.
        !(approval &&
            engine == QuestionEngine.codex &&
            lines.take(start).any(_drawnWider.hasMatch)),
    own: own,
    command: asked.command,
    tabbed: asked.tabbed,
    // A narrow pane breaks the footer at a `|`.
    noteOpen:
        enterSubmits &&
        lines
            .sublist(footer > 0 ? footer - 1 : 0, footer + 1)
            .any((line) => line.contains('to clear notes')),
  );
}

/// The rows [over] an approval's answers, but for the agent's own words on it, which let nothing be done: Codex's reason,
/// a paragraph over the command, and Claude Code's prompt for a page, under its address.
List<String> _letsDo(List<String> over, QuestionEngine engine) {
  final codex = engine == QuestionEngine.codex;
  final from = codex
      ? over.indexWhere((row) => _codexReason.hasMatch(row.trim()))
      : over.indexWhere(_claudePrompt.hasMatch);
  // Not a row of a command that reads as such words.
  final own = codex
      ? from > 0 &&
            over[from - 1].trim().isEmpty &&
            !over.take(from).any(_codexDollar.hasMatch)
      : over.take(math.max(from, 0)).any((row) => row.startsWith(' url:'));
  if (!own) return over;
  final to = over.indexWhere(
    codex ? (row) => row.trim().isEmpty : _dashedRule.hasMatch,
    from,
  );
  return [...over.take(from), if (to > 0) ...over.skip(to)];
}

/// What a dialog says over its answers, which starts on line [from]: see [QuestionPaneView.whole] and
/// [QuestionPaneView.command].
typedef _Asked = ({
  String text,
  int from,
  bool whole,
  bool command,
  bool tabbed,
});

/// Whether the rows on lines [at] are the dialog's answers, every one.
///
/// ⚠️ **What stands under an answer may start with a number too:** its description, or a command it names, wrapped. Its
/// digit is another answer's. It stands under the words of the answer it belongs to, where no answer of the dialog does.
bool _areAnswers(List<String> lines, List<int> at) {
  int number(int i) => lines[i].indexOf(RegExp(r'\d'));
  final column = number(at.first);
  if (at.any((i) => number(i) != column)) return false;
  for (var i = at.first - 1; i >= 0; i--) {
    final line = lines[i];
    if (line.isEmpty) continue;
    final words = _row.firstMatch(line)?.group(2);
    if (words != null && line.length - words.length <= column) return false;
    if (line.length - line.trimLeft().length < column) return true;
  }
  return true;
}

/// Whether the answers on lines [at] stand together, with nothing between them but the rows they wrap onto: a blank row,
/// or one of other words, ends what the dialog says over them. Claude Code draws a rule over its row to chat, and
/// an older one what an answer to a question says right under its number, not [further] in.
bool _areTogether(List<String> lines, List<int> at, {required bool further}) {
  final column = lines[at.first].indexOf(RegExp(r'\d')) - (further ? 0 : 1);
  for (var i = at.first + 1; i < at.last; i++) {
    if (at.contains(i)) continue;
    final line = lines[i];
    if (_claudeFrame.hasMatch(line) &&
        _chatRow.hasMatch(_row.firstMatch(lines[i + 1])?.group(2) ?? '')) {
      continue;
    }
    if (line.length - line.trimLeft().length <= column) return false;
  }
  return true;
}

/// Codex's, from its title down to its first row at [start]; the screen begins at [top].
///
/// ⚠️ **Codex indents a dialog by two, its command's rows too:** what is in the first column is the conversation's. So
/// a title over the nearest such row is another dialog's, left in the scrollback, and nothing a command prints can make
/// its own title read as one. Of two titles under it no one can say which is Codex's; nor whether the only one is, where
/// it is not seen to stand under a blank row, as the title of a dialog does: Codex cuts a form too tall for the pane at
/// its top. And an approval's `›` is in the first column: without it, its own answers are not drawn yet.
///
/// A dialog with a title not known here is whole when that row of the conversation is on the screen, as everything
/// under it then is. Not an approval, nor a form's question: they always have theirs, so without it something is off.
_Asked _codexAsked(
  List<String> lines,
  int start,
  int top,
  List<QuestionPaneRow> rows, {
  required bool approval,
  required bool form,
  required bool async,
}) {
  final said = lines
      .take(start)
      .toList()
      .lastIndexWhere((line) => line.isNotEmpty && !line.startsWith(' '));
  // One of its own approvals in a low pane, whatever reads as its title here: each has a No.
  final hidesNo =
      !async &&
      !form &&
      rows.any((row) => _yes.hasMatch(row.label)) &&
      !rows.any((row) => _no.hasMatch(row.label));
  final titles = [
    for (var i = said + 1; i < start; i++)
      if (_codexTitle.hasMatch(_paragraphAt(lines, i)) ||
          (async && _codexPlace.hasMatch(lines[i].trim())))
        i,
  ];
  if (titles.isEmpty) {
    final ended = lines.take(start).toList().lastIndexWhere(_footer.hasMatch);
    final from = math.max(said, ended) + 1;
    final asked = lines.sublist(from, start);
    return (
      text: approval ? _drawn(asked) : _joined(asked),
      from: from,
      whole:
          !approval &&
          !form &&
          !hidesNo &&
          said >= math.max(top, ended) &&
          !_row.hasMatch(lines[said]) &&
          (!async || _codexQueue.hasMatch(lines[said])),
      command: approval,
      tabbed: false,
    );
  }

  final asked = lines.sublist(titles.first, start);
  final title = _paragraphAt(lines, titles.first);
  final run = titles.any(
    (i) => _codexRunTitle.hasMatch(_paragraphAt(lines, i)),
  );
  final dollar = asked.indexWhere(_codexDollar.hasMatch);
  final whole =
      titles.length == 1 &&
      titles.first > top &&
      lines[titles.first - 1].isEmpty &&
      RegExp(r'^ {2}\S').hasMatch(asked.first);
  if (!run && !approval) {
    return (
      text: _codexUpdate.hasMatch(title)
          ? asked.first.trim()
          : _joined(
              _codexCounter.hasMatch(asked.first.trim())
                  ? asked.sublist(1)
                  : asked,
            ),
      from: titles.first,
      whole: whole && !hidesNo && !_codexAllows.hasMatch(title),
      command: false,
      tabbed: false,
    );
  }

  final head = dollar < 0 ? asked : asked.sublist(0, dollar);
  final command = dollar < 0 ? '' : _drawn(asked.sublist(dollar));
  return (
    text: [
      for (final paragraph in _paragraphs(head))
        if (_codexTitle.hasMatch(_unwrapped(paragraph)) ||
            _codexReason.hasMatch(paragraph.first))
          _unwrapped(paragraph)
        else
          paragraph.join('\n'),
      if (dollar >= 0) command,
    ].join('\n'),
    from: titles.first,
    whole:
        whole &&
        approval &&
        lines.skip(start).any((line) => line.startsWith('›')) &&
        // One `$ ` starts a command, under Codex's own rows alone; no other approval has one.
        asked.where(_codexDollar.hasMatch).length == (run ? 1 : 0) &&
        (!run || _codexOverCommand(head)) &&
        rows.every((row) => _allowsOnly(row.label, command)),
    command: run,
    tabbed: false,
  );
}

/// Whether [head] is a command's title with nothing under it but its environment and its reason, as Codex draws them.
bool _codexOverCommand(List<String> head) {
  final under = _paragraphs(head).skip(1).toList();
  final environment =
      under.isNotEmpty && _codexEnvironment.hasMatch(under.first.first);
  final reason = under.skip(environment ? 1 : 0).toList();
  return (!environment || under.first.length == 1) &&
      (reason.isEmpty ||
          (reason.length == 1 && _codexReason.hasMatch(reason.single.first)));
}

/// Whether an answer that lets Codex run more unasked was read to its end, the key in its brackets, and names what
/// [command] starts with. Its words are quoted and wrapped in ways of its own, so quotes and spaces don't count.
bool _allowsOnly(String answer, String command) {
  if (!answer.contains("don't ask again")) return true;
  if (!RegExp(r'\(\w+\)$').hasMatch(answer)) return false;
  if (!answer.contains('commands that start with')) return true;
  String bare(String text) => text.replaceAll(RegExp(r"""[\s'"\\]"""), '');
  final named = bare(_codexAllowed.firstMatch(answer)?.group(1) ?? '');
  return named.isNotEmpty &&
      bare(command.replaceFirst(_codexDollar, '')).startsWith(named);
}

/// Claude Code's, from the rule over it down to its first row at [start]; the screen begins at [top].
///
/// The words of a model's question could be in the first column once, and draw a rule there. Such a question has a
/// chip under its own rule, so one read without it, or under two of them, is not whole.
_Asked _claudeAsked(
  List<String> lines,
  int start,
  int top,
  List<QuestionPaneRow> rows, {
  required bool approval,
}) {
  final over = lines.sublist(0, start);
  final said = over.lastIndexWhere(
    (line) => _claudeSaid.hasMatch(line) || _footer.hasMatch(line),
  );
  bool isChip(int rule) =>
      _askRows(over, rule + 1) > 0 ||
      _claudeChip.hasMatch(
        over
            .skip(rule + 1)
            .firstWhere((line) => line.trim().isNotEmpty, orElse: () => '')
            .trim(),
      );
  final rules = [
    for (var i = said + 1; i < start; i++)
      if (_claudeFrame.hasMatch(over[i])) i,
  ];
  final frame = rules.lastOrNull ?? said;
  final bar = rules.isNotEmpty ? _askRows(over, frame + 1) : 0;
  final chip = rules.isNotEmpty && isChip(frame);
  final under = over.skip(frame + 1).skipWhile((line) => line.trim().isEmpty);
  final asked = under
      .skip(bar > 0 ? bar : (chip ? 1 : 0))
      .where((line) => !_dashedRule.hasMatch(line))
      .toList();
  final models = rows.any(
    (row) => _chatRow.hasMatch(row.label) || _typeRow.hasMatch(row.label),
  );
  return (
    text: approval
        ? _drawn(asked)
        : _joined([
            for (final line in asked) line.replaceFirst(_claudeGutter, ''),
          ]),
    from: frame + 1,
    whole:
        rules.isNotEmpty &&
        frame >= top &&
        (chip
            ? rules.where(isChip).length == 1
            : !models ||
                  asked.every(
                    (line) => line.isEmpty || line.startsWith(' '),
                  )) &&
        !(approval && asked.any(_claudeHidden.hasMatch)) &&
        // Its tabs drawn, rows that may be its Submit tab's, which send the answers as they stand. Plain text can't
        // tell which tab is open, but a key picks the row the person sees; a tab without its ` ✔` is a question not
        // answered, which would go in with a gap, so that one is answered in the terminal.
        !(bar > 0 &&
            rows.map((row) => row.label).join('\n') ==
                'Submit answers\nCancel' &&
            !_everyTabAnswered(over.sublist(frame + 1, frame + 1 + bar))),
    command:
        approval &&
        (rules.isEmpty ||
            _claudeCommand.hasMatch(asked.firstOrNull?.trim() ?? '')),
    tabbed: bar > 0 && _claudeAskTabs.hasMatch(over[frame + 1]),
  );
}

/// How many rows Claude Code's `Ask` line takes right at [at], under its rule: 0 where it isn't one for sure.
int _askRows(List<String> lines, int at) {
  if (at >= lines.length) return 0;
  final first = lines[at];
  var end = at;
  if (_claudeAskTabs.hasMatch(first)) {
    while (!_claudeAskEnd.hasMatch(lines[end])) {
      if (++end >= lines.length || end - at > 3) return 0;
      if (!_claudeAskWrapped.hasMatch(lines[end])) return 0;
    }
  } else if (!_claudeAskOne.hasMatch(first)) {
    return 0;
  }
  return end + 1 < lines.length && lines[end + 1].trim().isEmpty
      ? end + 1 - at
      : 0;
}

/// Whether every tab of an `Ask` line's [rows], before its Submit, is drawn answered, ` ✔`. A tab's name may hold one
/// space; two or more part the tabs.
bool _everyTabAnswered(List<String> rows) {
  final tabs = rows
      .map((row) => row.trim())
      .where((row) => row.isNotEmpty)
      .join('   ')
      .replaceFirst(RegExp(r'^Ask'), '')
      .split(RegExp(r'\s{2,}'))
      .where((tab) => tab.isNotEmpty)
      .toList();
  return tabs.length >= 2 &&
      tabs.last == 'Submit' &&
      tabs.sublist(0, tabs.length - 1).every((tab) => tab.endsWith(' ✔'));
}

/// [lines] without the blank ones, in the runs those part.
List<List<String>> _paragraphs(List<String> lines) {
  final paragraphs = <List<String>>[];
  var open = false;
  for (final line in lines) {
    final text = line.trim();
    if (text.isNotEmpty) {
      open ? paragraphs.last.add(text) : paragraphs.add([text]);
    }
    open = text.isNotEmpty;
  }
  return paragraphs;
}

/// The text that starts on line [at], over the few rows a title may wrap onto.
String _paragraphAt(List<String> lines, int at) => _unwrapped([
  for (final line
      in lines
          .skip(at)
          .take(_maxTitleLines)
          .takeWhile((line) => line.isNotEmpty))
    line.trim(),
]);

/// Rows a pane wrapped, one text again. A word broken after its hyphen goes on with no space: Codex and Claude Code
/// break `a-made-up-file` there (Codex 0.180.0 at 28 columns).
String _unwrapped(Iterable<String> rows) {
  final text = StringBuffer();
  for (final row in rows) {
    if (text.isNotEmpty && !_brokenAtHyphen.hasMatch(text.toString())) {
      text.write(' ');
    }
    text.write(row);
  }
  return text.toString();
}

final RegExp _brokenAtHyphen = RegExp(r'\w-$');

/// A question's words: the rows it was wrapped onto made one again, a line for each paragraph.
String _joined(List<String> lines) =>
    [for (final paragraph in _paragraphs(lines)) _unwrapped(paragraph)]
        .join('\n');

/// Rows as the engine draws them, but for the indent they all have and the blank ones around them.
String _drawn(List<String> lines) {
  final text = [for (final line in lines) line.trimRight()];
  final first = text.indexWhere((line) => line.isNotEmpty);
  if (first < 0) return '';
  final rows = text.sublist(
    first,
    text.lastIndexWhere((line) => line.isNotEmpty) + 1,
  );
  final indent = [
    for (final row in rows)
      if (row.isNotEmpty) row.length - row.trimLeft().length,
  ].reduce(math.min);
  return [for (final row in rows) row.isEmpty ? row : row.substring(indent)]
      .join('\n');
}

/// An approval's answer at line [at], with the rows it wraps onto, which stand under its words. Not for a question's
/// answers, whose rows below are descriptions.
QuestionPaneRow _wholeAnswer(List<String> lines, int at) {
  final match = _row.firstMatch(lines[at])!;
  final words = match.group(2)!;
  final indent = lines[at].trimRight().length - words.length;
  return QuestionPaneRow(
    number: match.group(1)!,
    label: _unwrapped([
      words,
      for (final line
          in lines
              .skip(at + 1)
              .takeWhile(
                (line) =>
                    line.trim().isNotEmpty &&
                    !_row.hasMatch(line) &&
                    line.length - line.trimLeft().length >= indent,
              ))
        line.trim(),
    ]),
    checked: false,
  );
}

/// The review step, which closes a multi-question dialog.
///
/// ⚠️ **It paints no footer** — `Ready to submit your answers?` over
/// `1. Submit answers` / `2. Cancel` ends the whole frame — so it is anchored on
/// that line instead, and only when it is the last thing on screen. Anchoring
/// only on a footer made the pad vanish the moment the caret reached Submit,
/// which is exactly when it is still needed. Measured on pane %8.
///
/// ⚠️ **Every row of it is accounted for, from the rule over it to the pane's
/// last.** A command, a file or a plan an approval shows can hold the same lines
/// over its answers, whose digits they then took. Its own rows start in the
/// first column, where no approval has a word of what it shows.
///
/// Returned as an ordinary question: the pad drives it exactly as it drives any
/// other, and calling it something else would only make the caller ask why.
QuestionPaneView? _parseReview(List<String> lines, int top) {
  final at = lines.lastIndexOf(_reviewPrompt);
  if (at < 0) return null;
  final under = [
    for (final line in lines.skip(at + 1))
      if (line.isNotEmpty) line,
  ];
  if (under.length != _reviewRows.length ||
      under.indexed.any((row) => !_reviewRows[row.$1].hasMatch(row.$2))) {
    return null;
  }
  final frame = lines.lastIndexWhere(_claudeFrame.hasMatch, at);
  if (frame < 0 || !_reviewTabs.hasMatch(lines[frame + 1])) return null;
  if (lines.sublist(frame + 2, at).any((line) => !_reviewSaid.hasMatch(line))) {
    return null;
  }
  return QuestionPaneView(
    question: lines[at],
    rows: [for (final line in under) _parseRow(line, QuestionEngine.claude)!],
    multi: false,
    enterSubmits: false,
    partial: false,
    whole: frame >= top,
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

final RegExp _yes = RegExp(r'^Yes\b'), _no = RegExp(r'^No\b');

/// An answer that lets something be done, or doesn't.
final RegExp _letsOrNot = RegExp(
  r'^(?:Yes|No|Allow|Always allow|Approve|Deny|Cancel)\b',
);

/// The titles of Codex's own approvals, which all draw a No: with none in sight, a low pane hides some of the answers.
final RegExp _codexAllows = RegExp(
  r'^(?:Would you like to |Do you want to approve network access to )',
);

/// Codex's mark on an approval's row 1, in the pane's first column, where no row
/// of its command stands: the rows from it down are Codex's. With the mark
/// further down, a low pane may have rows of the command in their place.
final RegExp _codexMark = RegExp(r'^› 1\. ');
final RegExp _codexToolMark = RegExp(r'^  › 1\. ');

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
QuestionPaneView? _parseElicitation(
  List<String> lines,
  List<String> drawn,
  int top,
) {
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
  final shown = drawn.sublist(title.at, at);
  return QuestionPaneView(
    question: title.text,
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
    message: _drawn(lines.sublist(title.end, at)),
    whole:
        title.at > top &&
        _claudeFrame.hasMatch(lines[title.at - 1]) &&
        !shown.any(
          (line) =>
              _leftOut.hasMatch(line) ||
              _turned.hasMatch(line) ||
              line.contains('…'),
        ),
  );
}

/// The elicitation's title, its wrapped lines stitched, from line `at` up to
/// `end`, found walking up from the button row at [buttons] — but never past the rule over the dialog, where
/// an answered one in the scrollback would be.
({String text, int at, int end})? _elicitationTitleAbove(
  List<String> lines,
  int buttons,
) {
  for (var i = buttons - 1; i >= 0 && buttons - i <= _maxRowScan; i--) {
    final line = lines[i].trim();
    if (_ruleTop.hasMatch(line)) return null;
    if (!line.startsWith('MCP server')) continue;
    var title = line;
    var end = i + 1;
    for (; end < buttons && end - i < _maxTitleLines; end++) {
      if (_elicitationTitle.hasMatch(title)) break;
      final next = lines[end].trim();
      if (next.isEmpty) break;
      title = _unwrapped([title, next]);
    }
    final match = _elicitationTitle.firstMatch(title);
    return match == null ? null : (text: match.group(0)!, at: i, end: end);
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
  final from = math.max(0, total - math.max(_bufferScan, terminal.viewHeight));
  for (var i = total - 1; i >= from && wanted.isNotEmpty; i--) {
    final line = text(i);
    final match = _row.firstMatch(line);
    if (match == null) continue;
    final number = match.group(1)!;
    final label = wanted[number];
    // A wrapped answer's label goes on under this row; one Codex wrapped beside its description starts with the words
    // before that column.
    if (label == null ||
        !(line.contains(label) ||
            label.startsWith(match.group(2)!.split(RegExp(r'\s{2,}')).first))) {
      continue;
    }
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
  final from = math.max(0, total - math.max(_bufferScan, terminal.viewHeight));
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

/// Whether the answer on line [at] may go on in the line under it: that line stands under its words, and its first word
/// would not have fit beside them. Claude Code wraps an answer two columns short of the pane's [columns], and draws its
/// description under it the same way, so where the word would have fit it is the description. It counts cells as Claude
/// Code does ([_cells]): a Korean, Chinese or Japanese letter, or an emoji, takes two.
bool _runsOn(List<String> lines, int at, int? columns) {
  if (columns == null || at + 1 >= lines.length) return false;
  final line = lines[at], next = lines[at + 1];
  if (next.trim().isEmpty || _row.hasMatch(next) || _footer.hasMatch(next)) {
    return false;
  }
  final words = _row.firstMatch(line)!.group(2)!;
  final label = _checkbox.firstMatch(words)?.group(2) ?? words;
  if (next.length - next.trimLeft().length <
      _cells(line.substring(0, line.length - label.length))) {
    return false;
  }
  final first = next.trimLeft().split(' ').first;
  return _cells(line) + 1 + _cells(first) > columns - 2;
}

/// The cells [text] takes as Claude Code counts them when it wraps: by the terminal's table, but an emoji made a picture
/// by its selector (❤️) takes two, and one picture joined of several (👍🏽, a family) takes two in all.
int _cells(String text) {
  var cells = 0, last = 0, joined = false;
  for (final rune in text.runes) {
    if (rune == 0xFE0F) {
      if (last == 1) cells++;
      last = 2;
    } else if (!joined && (rune < 0x1F3FB || rune > 0x1F3FF)) {
      final width = math.max(0, unicodeV11.wcwidth(rune));
      cells += width;
      if (width > 0) last = width;
    }
    joined = rune == 0x200D;
  }
  return cells;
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

/// [row], Codex's answer on line [at], with the words of its label a narrow pane wrapped: the description padded into a
/// column beside it wraps too, and the label goes on in its own column on the lines under it (`› 1. Keep the   made up:`
/// over `     one we     keep the`, Codex 0.180.0 at 28 columns).
QuestionPaneRow _codexWholeLabel(
  List<String> lines,
  int at,
  QuestionPaneRow row,
) {
  final line = lines[at];
  final start = line.indexOf(
    row.label,
    line.indexOf('${row.number}.') + row.number.length + 1,
  );
  final split = _codexDescription.firstMatch(line.substring(start));
  if (split == null) return row;
  final description = start + split.end - 1;
  final words = [row.label];
  for (var j = at + 1; j < lines.length && j - at < _maxAnswerLines; j++) {
    final next = lines[j];
    if (next.trim().isEmpty ||
        _row.hasMatch(next) ||
        _footer.hasMatch(next) ||
        next.length - next.trimLeft().length < start) {
      break;
    }
    final word = next
        .substring(start, math.min(description, next.length))
        .trim();
    if (word.isNotEmpty) words.add(word);
  }
  return QuestionPaneRow(
    number: row.number,
    label: _unwrapped(words),
    checked: row.checked,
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
///
/// Its rows are indented, from its heading on: the next row that isn't, but for
/// the rule over it, is the composer. An approval's mark on its first answer is
/// drawn as one, and has the approval's footer under it.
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
  final over = lines.lastIndexWhere(
    (line) => line.isNotEmpty && !line.startsWith(' '),
    hintAt,
  );
  if (over < 0 || !_codexQueue.hasMatch(lines[over])) return null;

  var live = false;
  for (
    var i = hintAt + 1;
    i < lines.length && i - hintAt <= _maxQueuedComposerScan;
    i++
  ) {
    final line = lines[i];
    if (line.isEmpty || line.startsWith(' ') || _ruleTop.hasMatch(line)) {
      continue;
    }
    live = _composer.hasMatch(line);
    break;
  }
  // A dialog under the hint means the question has already been opened, or that
  // the hint is a word of what the dialog shows.
  if (!live || lines.skip(hintAt + 1).any(_footer.hasMatch)) return null;

  final key = KeyChord.parse(keyText);
  // A key this cannot press is no key at all — see [KeyChord].
  if (key == null) return null;
  return QueuedQuestions(count: count, answerKey: key);
}
