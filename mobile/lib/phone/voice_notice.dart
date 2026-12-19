/// The one line voice input shows when it cannot do what was asked.
///
/// ⚠️ **One line on the narrowest phone: 40 characters at most.** Each is said
/// on the status line above the mic at `TtySize.meta` — about 42 cells across a
/// 360pt screen — and a full sentence there was cut mid-word ("tap the mic to
/// try agai…"). What went wrong, then ` · ` and what to do, as
/// `not sent · tap the mic again` says it.
abstract final class VoiceNotice {
  static const unavailable = 'No mic access · allow it in Settings';

  static const couldNotStart = "Mic couldn't start · tap to try again";

  static const nothingHeard = "Didn't catch that · tap the mic again";

  /// The microphone opened but delivered silence — a muted input, or a
  /// simulator the Mac has not given its microphone to. Speaking again will not
  /// help, so the notice does not suggest it.
  static const noSound = 'No sound from the mic · check its input';

  /// The take's words could not be had: its audio is kept, for Retry (#5723).
  static const notTranscribed = "Couldn't transcribe · audio kept";

  /// Nothing reached the backend: the take is kept whole, for Retry once back.
  static const offline = 'Offline · the whole take is kept';

  /// A take transcribed to no words: its audio is kept, for Retry.
  static const noWordsHeard = 'No words heard · audio is kept';

  /// Something outside the app ended the take — a call, the app left, the
  /// screen locked, the mic taken away. Nothing was sent.
  static const interrupted = 'Take interrupted · audio is kept';

  /// The take was called off: Undo brings it back while this shows.
  static const cancelled = 'Cancelled';

  /// A take called off and brought back with Undo, waiting to be sent.
  static const back = 'Back · not sent';

  // While a take runs (#5723): said at once, cleared when they stop being true.

  /// The live words stopped: the socket is gone, the take still records.
  static const livePaused = 'Live words paused · still recording';

  /// A voice for 3 s, from the last word, with no new word.
  static const noWordsYet = 'Hearing you · no words yet';

  /// The same at 6 s.
  static const noWordsKept = 'No words yet · audio is kept';

  /// An empty take gone up again, to the backend's second transcriber: the
  /// backend's 110 s budget, inside the call's 3-minute receive timeout, so the
  /// row says why the mic is still busy.
  static const tryingAgain = 'Trying again · audio is kept';

  static const notSent = "Not sent · terminal isn't taking input";

  /// The backend's per-minute limit, shared by every take: a final answer, as
  /// the batch path would be refused the same way.
  static const tooManyTakes = 'Too many takes · wait a minute';

  /// The day's voice is spent, until [resetAt] (local time, 24-hour).
  static String limitReached(DateTime? resetAt) {
    if (resetAt == null) return 'Voice limit reached for today';
    final local = resetAt.toLocal();
    String two(int value) => value.toString().padLeft(2, '0');
    return 'Voice limit reached · resets ${two(local.hour)}:${two(local.minute)}';
  }
}
