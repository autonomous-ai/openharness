import 'dart:convert';

import '../terminal/question_pane.dart';

/// What a dialog kind may look like; anything else is no wait (#5479).
final _dialogCode = RegExp(r'^[a-z_]{1,32}$');

/// The first row of Claude Code's menu at a usage limit, in its words then and now.
final _limitStop = RegExp(r'^Stop and wait for (the )?limit to reset\b');

/// Its rows at most: stop, wait and the six other choices Claude Code 2.1.357 names.
const _limitMenuRows = 8;

/// The line a dialog's frame carries, kept only as 1 to 80 characters once
/// trimmed (counted by code point), else null: the daemon writes it, but the
/// phone draws it, so a malformed or overlong line never reaches the screen.
String? _sentLine(Object? line) {
  if (line is! String) return null;
  final trimmed = line.trim();
  final length = trimmed.runes.length;
  return length >= 1 && length <= 80 ? trimmed : null;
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
///
/// A dialog is the engine's own screen (a sign-in, a trust prompt), answered
/// in its terminal: it has no words, options or answer key here, only its
/// [dialog] kind and the line its daemon sent (#5694).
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
    this.card,
    this.single = false,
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

  /// The kind of the engine's own dialog, a code the daemon checked; null for
  /// a question.
  final String? dialog;

  /// The line the daemon sent with [dialog], kept under [_sentLine]'s rule;
  /// null when none was kept, as from a daemon before #5694.
  final String? dialogLine;

  /// The computer's own card of a command's permission (#6063, #6150), as the round dial shows it; null for any other
  /// question, and from a computer before 0.7.91, which sends none.
  final CommandCard? card;

  /// Whether the computer announced exactly one question: then one of its options is the whole answer to it. Of several
  /// (Claude Code's tabs), the one taken here is only the first.
  final bool single;

  /// What a row says: a question's words, or a dialog's line. A kind this phone
  /// has never heard of still shows its daemon's line, with no app release.
  String get line => dialog == null ? prompt : dialogLine ?? 'Needs you';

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

  /// Changes whenever what its card shows or its answer sends does, under the same [requestId] too: the computer keeps
  /// one id while it reads a question's answers again, and one of them may come in other words a moment later. An
  /// answer names its question back as it was told ([CommandCard.asked]), so a card drawn from older words is refused.
  late final String fingerprint = jsonEncode([
    requestId,
    answerKey,
    prompt,
    options,
    multi,
    dialog,
    dialogLine,
    single,
    card?.whole,
    card?.asked,
  ]);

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
    card: card,
    single: single,
  );

  /// Build from a `commander_question` payload, or null if it carries nothing
  /// to wait on. The daemon sends `questions` as a list but a pane-derived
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
      card: CommandCard._from(payload['permission'], first),
      single: questions.length == 1,
    );
  }

  /// Whether [card], read off the screen, is this question: by their answers and words, of which the computer may tell
  /// fewer answers, and longer ones: it reads each to its end. Of an approval it tells words of its own, and the answers
  /// alone say which it is.
  bool isOn(QuestionPaneView card) {
    final rows = card.rows.iterator;
    bool offered(String answer) {
      while (rows.moveNext()) {
        if (answer.startsWith(rows.current.label)) return true;
      }
      return false;
    }

    return options.every(offered) &&
        (asks(card.question) || card.rows.last.label.startsWith('No, '));
  }

  /// Whether a tap on a row of [view], read off the screen, is a whole answer to this question by the computer: no
  /// command's card, which is answered on its card; in this one's words ([asks]), an approval's too; and its answers,
  /// as many, in the same order, each the same but for blanks and wraps, none told cut. Then [isOn] holds too. Words
  /// read off the screen too: [asks] holds of none.
  bool isAnsweredBy(QuestionPaneView view) {
    String flat(String words) => words.replaceAll(RegExp(r'\s+'), ' ').trim();
    return card == null &&
        flat(view.question).isNotEmpty &&
        asks(view.question) &&
        view.rows.length == options.length &&
        view.rows.indexed.every(
          (row) => !row.$2.cut && flat(row.$2.label) == flat(options[row.$1]),
        );
  }

  /// Whether [question], read off the screen, is in this one's words: either may hold more of them.
  bool asks(String question) {
    String bare(String words) => words.replaceAll(RegExp(r'\s+'), '');
    final said = bare(prompt), read = bare(question);
    return read.contains(said) || said.contains(read);
  }
}

/// A command's permission as the computer reads it (cli `permissionCard`): whether it is sure it has the whole command,
/// and the question exactly as it was sent, which an answer names back so the computer checks it against its screen
/// before a key (`question_response`'s `expectedQuestions`).
class CommandCard {
  const CommandCard._({required this.whole, required this.asked});

  /// The computer's word: only a card it holds whole is answered yes here.
  final bool whole;

  /// `questions[0]` as it came.
  final Map<String, Object?> asked;

  /// What the computer says first of a card that isn't whole.
  static const notWhole = 'Not the whole command';

  /// What the computer says of a row it keeps for itself (cli questionController.ts `ON_COMPUTER`).
  static const onComputer = 'Answer it on the computer.';

  /// How the computer marks a row only the person at the computer answers (cli `offeredLabel`).
  static const _onComputer = ' (answer on the computer)';

  /// Whether [option] may be answered from here.
  static bool answersHere(String option) => !option.endsWith(_onComputer);

  static CommandCard? _from(Object? permission, Map<dynamic, dynamic> first) {
    if (permission is! Map || permission['command'] is! String) return null;
    final whole = permission['whole'];
    if (whole is! bool) return null;
    return CommandCard._(
      whole: whole,
      asked: Map<String, Object?>.unmodifiable(first.cast<String, Object?>()),
    );
  }
}
