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

  static const notTranscribed = "Couldn't transcribe · tap the mic again";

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
