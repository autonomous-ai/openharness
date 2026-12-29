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

  /// A take that came back with no words, the second transcriber's try included: nothing is kept,
  /// and the next tap is a new take.
  static const nothingHeard = 'No words heard';

  /// The microphone opened but delivered silence — a muted input, or a
  /// simulator the Mac has not given its microphone to. Speaking again will not
  /// help, so the notice does not suggest it.
  static const noSound = 'No sound from the mic · check its input';

  /// The take's words could not be had: its audio is kept, and a tap on the mic sends it (#5723).
  static const notTranscribed = 'Audio is kept · tap the mic to send';

  /// The upload moved all along and still ran out of time: the take is kept.
  static const slow = 'Slow connection · tap the mic to send';

  /// Nothing reached the backend: the take is kept, and a tap on the mic sends it.
  static const offline = 'Offline · tap the mic to send';

  /// Something outside the app ended the take — a call, the app left, the
  /// screen locked, the mic taken away. Nothing was sent, and a tap on the mic sends it.
  static const interrupted = 'Take interrupted · tap the mic to send';

  /// The microphone failed to hand the take over: its audio is gone, and nothing was sent.
  static const lost = 'Take lost · nothing was sent';

  /// The take is sent again by itself: an empty one to the backend's second
  /// transcriber, or one whose upload failed in a way that passes. The row says
  /// why the mic is still busy.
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
