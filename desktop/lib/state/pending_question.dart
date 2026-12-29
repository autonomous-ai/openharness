/// What a dialog kind may look like; anything else is not drawn (#5479).
final _dialogCode = RegExp(r'^[a-z_]{1,32}$');

/// The first row of Claude Code's menu at a usage limit, in its words then and now.
final _limitStop = RegExp(r'^Stop and wait for (the )?limit to reset\b');

/// Its rows at most: stop, wait and the six other choices Claude Code 2.1.357 names.
const _limitMenuRows = 8;

/// The dialog's line as the daemon sent it, kept only as 1 to 80 characters
/// once trimmed, counted by code point; anything else is null (#5694).
String? _sentLine(Object? line) {
  if (line is! String) return null;
  final trimmed = line.trim();
  final length = trimmed.runes.length;
  return length >= 1 && length <= 80 ? trimmed : null;
}

/// What a wait with no words of its own says.
const _needsYou = 'Needs you';

/// The most characters of a question that a list keeps, by code point: some
/// two minutes of a screen reader, and more than a tooltip has room for. The
/// CLI sends a question as long as its agent asked it.
const _oneLineMax = 2000;

/// White space, and what would redraw a line: control characters and the
/// marks that turn its direction. Other formats stay: emoji are joined by one.
final _redraws = RegExp(
  r'[\s\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]+',
  unicode: true,
);
final _space = RegExp(r'[\s\u0085]');
final _seen = RegExp(r'[^\s\p{Cf}]', unicode: true);

String _oneLine(String line) {
  final kept = String.fromCharCodes(line.runes.take(_oneLineMax));
  final shown = kept
      .replaceAllMapped(_redraws, (run) => run[0]!.contains(_space) ? ' ' : '')
      .trim();
  if (!_seen.hasMatch(shown)) return _needsYou;
  return kept.length < line.length ? '$shown…' : shown;
}

/// One agent stopped mid-turn to ask the person something.
///
/// The daemon finds these by reading the pane while a turn is open — the
/// transcript is useless for it, because the engine does not flush the
/// `AskUserQuestion` line until the question has already been ANSWERED. So a
/// question exists here for exactly as long as its dialog is on screen, and the
/// daemon says so twice: `commander_question` when it appears,
/// `commander_question_close` when it stops being on screen for any reason —
/// including someone answering it on a different client.
///
/// That second frame is the whole reason this is state and not a widget flag.
/// A question can be answered from the pane, from another window, or from the
/// dial cabled to this computer, and every one of those arrives back here down
/// the same path — so the ring cannot outlive a dialog somebody else closed.
///
/// The tile's amber ring and Needs input picker read this same live state.
class PendingQuestion {
  PendingQuestion({
    required this.machineId,
    required this.agentId,
    required this.requestId,
    required this.answerKey,
    required this.prompt,
    required this.options,
    required this.multi,
    required this.since,
    this.dialog,
    this.dialogLine,
  });

  final String machineId;
  final String agentId;

  /// Opaque id from the daemon — a hash of the session and the question's own
  /// text, so re-announcing the same open question is idempotent.
  final String requestId;

  /// What the `answers` map must be keyed by when replying. The daemon sets it
  /// to the question text itself for a pane-derived question; keeping it
  /// separate from [prompt] means a future engine can key by an id instead
  /// without every call site guessing.
  final String answerKey;

  final String prompt;
  final List<String> options;

  /// Whether the terminal dialog takes more than one option. Navigation does
  /// not answer it; the original terminal still owns that interaction.
  final bool multi;

  /// When this window first heard about it. Not when the agent actually
  /// blocked: a question that was already on screen when the app started is
  /// re-announced on attach, so the age shown is "how long we have known",
  /// which is the honest claim.
  final DateTime since;

  /// The kind of an engine's own dialog the agent waits on (`account`,
  /// `trust`, ...), or null for a question. A dialog has an empty [prompt] and
  /// no options: it is answered in its terminal, not here.
  final String? dialog;

  /// The line the daemon sent with [dialog], from the CLI's one table
  /// (cli/src/lib/dialogLines.ts), so this window draws a kind it has never
  /// heard of (#5694). Null when none was kept: a daemon from before #5694
  /// sends the kind alone.
  final String? dialogLine;

  /// This wait in one line: the question's words, or the dialog's line. A
  /// dial's needs-you row with no words reads "done" (#5479), so a dialog sent
  /// with no line still says Needs you.
  String get line => dialog == null ? prompt : dialogLine ?? _needsYou;

  /// [line] as a list draws it, made once: in one line, with nothing that
  /// could redraw what stands beside it (#5745).
  late final String oneLine = _oneLine(line);

  /// The rows of Claude Code's own menu at a usage limit, where this is that one: as the daemon tells it
  /// (cli/src/cable/limitMenu.ts), by its question and its first two rows, as an agent's own question may
  /// be in the same words. The rows after them vary by account (#6018: `Upgrade your plan`, `Switch to
  /// usage credits`, `Add funds to continue with usage credits`): they are named in the answer, never
  /// picked.
  List<String>? get limitMenu => switch (options) {
    [final stop, final wait, ...]
        when options.length <= _limitMenuRows &&
            prompt == 'What do you want to do?' &&
            _limitStop.hasMatch(stop) &&
            wait.startsWith('Wait here, then continue') =>
      options,
    _ => null,
  };

  /// Same question, same agent — used to keep [since] across the re-announce
  /// that follows a reconnect, so reattaching does not reset every clock.
  bool sameAs(PendingQuestion other) =>
      other.requestId == requestId && other.agentId == agentId;

  PendingQuestion withSince(DateTime value) => PendingQuestion(
    machineId: machineId,
    agentId: agentId,
    requestId: requestId,
    answerKey: answerKey,
    prompt: prompt,
    options: options,
    multi: multi,
    since: value,
    dialog: dialog,
    dialogLine: dialogLine,
  );

  /// Build from a `commander_question` payload, or null if it carries nothing
  /// answerable. The daemon sends `questions` as a list but a pane-derived
  /// dialog is always exactly one — take the first and ignore the rest rather
  /// than inventing a queue no engine currently produces.
  static PendingQuestion? fromPayload({
    required String machineId,
    required String agentId,
    required Map<String, dynamic> payload,
    required DateTime now,
  }) {
    final requestId = payload['requestId'];
    if (requestId is! String || requestId.isEmpty) return null;
    final questions = payload['questions'];
    if (questions is! List) return null;
    if (questions.isEmpty) {
      // An engine's own dialog: a code the daemon checked, and its line.
      final dialog = payload['dialog'];
      if (dialog is! String || !_dialogCode.hasMatch(dialog)) return null;
      return PendingQuestion(
        machineId: machineId,
        agentId: agentId,
        requestId: requestId,
        answerKey: '',
        prompt: '',
        options: const [],
        multi: false,
        since: now,
        dialog: dialog,
        dialogLine: _sentLine(payload['line']),
      );
    }
    final first = questions.first;
    if (first is! Map) return null;

    final prompt = (first['q'] ?? first['key'] ?? '').toString().trim();
    if (prompt.isEmpty) return null;
    final rawOptions = first['options'];
    final options = rawOptions is List
        ? rawOptions
              .map((option) => option.toString().trim())
              .where((option) => option.isNotEmpty)
              .toList(growable: false)
        : const <String>[];

    return PendingQuestion(
      machineId: machineId,
      agentId: agentId,
      requestId: requestId,
      answerKey: (first['key'] ?? prompt).toString(),
      prompt: prompt,
      options: options,
      multi: first['multi'] == true,
      since: now,
    );
  }
}
