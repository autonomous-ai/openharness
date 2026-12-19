import 'dart:async';
import 'dart:math';

import 'package:dio/dio.dart' show CancelToken, DioException, DioExceptionType;
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart'
    show AppLifecycleState, WidgetsBinding, WidgetsBindingObserver;

import 'package:harness_mobile/logging/app_log.dart';

import 'voice_language_store.dart';
import 'voice_mic_mode.dart';
import 'voice_notice.dart';
import 'voice_recorder.dart';
import 'voice_stream.dart';
import 'voice_activity.dart';
import 'voice_wav.dart';

/// Turns one WAV recording into the words in it — `ApiClient.transcribeVoice`: the batch path,
/// which a streamed take falls back to.
typedef VoiceTranscriber =
    Future<({String transcript, bool fallback})> Function(
      Uint8List wav,
      String lang, {
      required bool fallback,
      required CancelToken cancel,
    });

enum VoiceInputStatus {
  /// Not recording. What was heard so far stays.
  idle,

  /// Waiting on the microphone permission prompt, or the microphone opening.
  starting,

  /// Recording.
  listening,

  /// The recording is with the backend, and its words are not back yet.
  transcribing,

  /// The microphone was refused: the keyboard is the only way in until the
  /// person allows it in Settings.
  unavailable,
}

/// Voice input for one pager of terminal pages: what is being recorded, and what
/// has been heard and not yet sent.
///
/// A take streams to the backend's `/api/voice-stream-ws` while it is spoken, so
/// its words show as they come ([words]), and its final text is one round trip
/// after the stop (#5723). When the stream cannot give it, the take falls back in
/// the order of design §3: the confirmed words stay, the audio after them goes to
/// `/api/voice/stt`, and an empty answer goes once to the second transcriber.
/// Each take's words join the transcript when it ends, and are sent once.
///
/// Owned by `AgentSwipeHost`, not by a page, for the reason the keyboard is one
/// screen-wide fact in `terminal_page.dart`: swiping to the next agent must not
/// drop what was said. What is SENT goes to whichever page's mic is pressed.
class VoiceInputController extends ChangeNotifier with WidgetsBindingObserver {
  VoiceInputController({
    required this.transcriber,
    VoiceRecorder? recorder,
    ValueListenable<String>? language,
    VoiceStreamDial? stream,
  }) : _recorder = recorder ?? MicVoiceRecorder(),
       _language = language ?? voiceLanguageStore,
       _dial = stream {
    _alive.add(this);
    WidgetsBinding.instance.addObserver(this);
  }

  /// Every controller alive, for [forgetKeptTakes].
  static final Set<VoiceInputController> _alive = {};

  /// Signing out: every kept take goes, as the account's other data does (design §1).
  static void forgetKeptTakes() {
    for (final voice in _alive) {
      voice._forgetKept();
    }
  }

  /// The kept take goes, and with it a Retry or a transcription on its way: its words must not be
  /// sent, nor the take kept again, once the session that said them is gone.
  ///
  /// ⚠️ **The take is bumped whatever it is doing, idle included**: a take called off a moment ago
  /// may still be leaving the mic ([_keepFromMic]), and must keep nothing of the old session when
  /// it lands. Words held from a send that failed go too.
  void _forgetKept() {
    _abandonTake();
    _heard = '';
    _words = _noWords;
    if (_status != VoiceInputStatus.idle &&
        _status != VoiceInputStatus.unavailable) {
      _setStatus(VoiceInputStatus.idle);
    }
    _dropKept();
    _notify();
  }

  /// How long a dead mic — nothing but [deadPeak] from the take's start — runs before the line
  /// says no sound reaches it. A voice heard, or any sound at all, and it never says so: silence is
  /// someone thinking (#5734).
  static const noSoundAfter = Duration(seconds: 3);

  /// The loudest sample of a dead mic: digital silence, give or take a bit.
  static const deadPeak = 2;

  /// A take whose microphone stops delivering for this long has been ended from outside: a
  /// headset pulled out stops the audio engine with no event of its own.
  static const stallAfter = Duration(seconds: 2);

  /// Below this, a take is silence rather than quiet speech: digital zero, or
  /// the hiss of an input nobody is speaking into. Speech peaks in the
  /// thousands. Caught here, it is a clear notice instead of an upload that
  /// comes back empty and reads as "didn't catch that".
  static const silencePeak = 64;

  /// The longest one take runs before it ends by itself. The backend takes
  /// 25 MB; five minutes of 16 kHz mono is under 10.
  static const maxTake = Duration(minutes: 5);

  /// Under this, a take is a slip of the thumb rather than a sentence.
  ///
  /// ⚠️ **Push-to-talk needs this and tap-to-toggle never did.** Two taps are
  /// hard to do inside a third of a second; a press and release is the easiest
  /// thing in the world, and every accidental brush of the button used to go all
  /// the way to the backend and come back empty — reported as "Didn't catch
  /// that", which blames the speaking rather than the length. Caught here it is
  /// silent: nothing was said, so nothing is announced.
  ///
  /// ⚠️ **Zero in [VoiceMicMode.tapToToggle], and that is the point of reading
  /// the mode rather than a constant.** A tap mode take is bounded by two
  /// deliberate taps, so there is no brush to protect against — while a short
  /// answer that IS the message ("yes", "stop", "ok") runs well under a third of
  /// a second, and this dropped it in silence: nothing sent, nothing said about
  /// it, a mic that read as broken.
  static Duration get minTake =>
      micHoldsToTalk ? const Duration(milliseconds: 350) : Duration.zero;

  /// How long a notice stays on the row before it clears itself.
  ///
  /// These lines report something that has already finished — a take that came
  /// back empty, a send that did not land — and the row they sit in is the one
  /// that otherwise names the machine and what the mic is doing. Left up, a
  /// notice holds that space against the thing it is there for, long after the
  /// person has read it and moved on.
  ///
  /// Five seconds: long enough to read a sentence twice, short enough that the
  /// row is back to itself before the next take is spoken.
  static const noticeLinger = Duration(seconds: 5);

  final VoiceTranscriber transcriber;
  final VoiceRecorder _recorder;

  /// Where takes stream. Null, a take goes whole to the batch path at its stop.
  final VoiceStreamDial? _dial;

  /// The take being streamed.
  VoiceStream? _stream;

  /// The take's words as they are heard, for the captions card; its final words once it ends.
  VoiceWords _words = _noWords;

  /// Whether the take carries a voice that no words came for, judged against the take itself.
  VoiceActivity _activity = VoiceActivity();

  /// A pretend take counts as heard from its start: there is no audio to judge.
  bool _heardVoice = false;

  /// Audio time, in ms, of a dead mic from the take's start; null once any sound came.
  int? _deadFor = 0;

  /// The longest text the take has heard: what tells a new word from a revised one.
  int _heardLength = 0;

  /// Ends the take as cut off when the microphone stops delivering; armed by its first buffer.
  Timer? _stall;

  /// The take's audio once the recorder has handed it over, until the take is done with it: what
  /// a take called off mid-transcription is kept from.
  VoiceTake? _recording;

  /// The one take kept on this phone ([kept]).
  VoiceKept? _kept;

  /// A kept take is being transcribed again ([retryKept]).
  bool _retrying = false;

  /// Runs while a take is with the second transcriber, for the card's line.
  Stopwatch? _againClock;

  /// A code from `voiceLanguages`, read as a take starts, for its stream, and again for the batch
  /// path at its stop.
  final ValueListenable<String> _language;

  VoiceInputStatus _status = VoiceInputStatus.idle;
  String _heard = '';
  String? _notice;
  bool _isSending = false;
  bool _disposed = false;
  Timer? _takeLimit;

  /// The take's uploads to the backend, which [_abandonTake] stops: a take nobody waits for
  /// must not keep minutes of audio going up, nor the backend transcribing it.
  CancelToken? _upload;

  /// Clears [notice] once [noticeLinger] has passed — see [_restartNoticeTimer].
  Timer? _noticeLimit;

  /// Bumped by everything that abandons a take, so a recording or a
  /// transcription still in flight from it lands nowhere — above all after
  /// [clear], where words arriving late would bring back what was dropped.
  int _take = 0;

  /// The take in progress is a pretend one ([startListening]'s `pretend`), and this is what it will
  /// be heard as.
  String? Function()? _pretending;
  final ValueNotifier<double> _pretendLevel = ValueNotifier(0);
  Timer? _pretendMeter;
  final Random _pretendRandom = Random(7);

  /// Whether the take in progress is a pretend one: listening, with no microphone open.
  bool get pretending => _pretending != null;

  bool get isSending => _isSending;

  /// The take's words: those the backend confirmed, then the newest, which may still change. Its
  /// final words, all settled, once it has ended; empty before a take's first word.
  VoiceWords get words => _words;

  /// The take has carried a voice: the card reads `hearing you…` rather than `listening…`.
  bool get heardVoice => _heardVoice || _activity.heardVoice;

  /// The language takes are heard in, as its code: the card's tag.
  String get language => _language.value;

  VoiceInputStatus get status => _status;
  String get transcript => _heard;
  String? get notice => _notice;

  /// The last take that failed, was cut off or was called off, with its audio, in memory only
  /// (design §1): Retry transcribes it again without speaking again. Gone once sent, on Delete,
  /// when Undo's window ends, when a new take starts, at sign-out, or with the app.
  VoiceKept? get kept => _kept;

  /// A take just called off: [undo] brings it back while its line shows.
  bool get undoable => _kept?.why == VoiceKeptWhy.cancelled;

  /// [kept] is being transcribed again.
  bool get retrying => _retrying && _status == VoiceInputStatus.transcribing;

  /// How long the second transcriber has had the take.
  Duration get waitedAgain => _againClock?.elapsed ?? Duration.zero;

  /// What is true of the take while it records, said at once and gone when it stops being true:
  /// the live words paused, no sound reaching the mic, or a voice with no words.
  String? get liveLine {
    if (_status != VoiceInputStatus.listening || _pretending != null) {
      return null;
    }
    if (_stream?.refusal case final refusal?) {
      return refusal.daily
          ? VoiceNotice.limitReached(refusal.resetAt)
          : VoiceNotice.tooManyTakes;
    }
    if (_stream?.down ?? false) return VoiceNotice.livePaused;
    if ((_deadFor ?? 0) >= noSoundAfter.inMilliseconds) {
      return VoiceNotice.noSound;
    }
    if (_stream == null) return null;
    if (_activity.noWordsKept) return VoiceNotice.noWordsKept;
    if (_activity.noWordsYet) return VoiceNotice.noWordsYet;
    return null;
  }

  /// An empty take is with the backend's second transcriber — the one wait a swipe down on the
  /// mic can call off, as it can a take being recorded: it runs as long as the backend's 110 s
  /// budget, inside the call's 3-minute receive timeout.
  bool get tryingAgain =>
      _status == VoiceInputStatus.transcribing &&
      _notice == VoiceNotice.tryingAgain;

  /// How loud the microphone is right now, 0…1 — what the waveform beside the
  /// mic draws while a take is recorded. Silence from a recorder that has no
  /// meter (see [VoiceLevelMeter]).
  ///
  /// ⚠️ **One object for the controller's life.** A widget adds its listener here as it mounts and
  /// takes it off as it goes, and the take may have changed from recorded to pretend in between:
  /// handing out whichever meter was live left the listener on the other.
  late final ValueListenable<double> level = _TakeLevel(
    recorded: switch (_recorder) {
      final VoiceLevelMeter meter => meter.level,
      _ => _silence,
    },
    pretended: _pretendLevel,
    pretending: () => _pretending != null,
  );

  static final ValueListenable<double> _silence = ValueNotifier(0);

  /// How long the take being recorded has run; zero before the first one.
  ///
  /// ⚠️ Kept here rather than by the widget that shows it: this controller is
  /// shared by every page of the pager, and a page swiped to mid-take has to
  /// show the take's time, not the time since that page appeared.
  Duration get takeLength => _takeClock?.elapsed ?? Duration.zero;

  /// Runs from the moment a take starts recording until it ends.
  Stopwatch? _takeClock;

  /// Nothing being recorded, heard or sent — the mic at rest. A refused
  /// microphone is at rest too: nothing is in flight.
  bool get isIdle =>
      (_status == VoiceInputStatus.idle ||
          _status == VoiceInputStatus.unavailable) &&
      _heard.isEmpty &&
      !_isSending;

  /// Drops the take in progress, the words held from a send that failed, and
  /// the notice. A send already on its way is not recalled.
  void clear() {
    if (_disposed) return;
    _abandonTake();
    _heard = '';
    _words = _noWords;
    _kept = null;
    _setStatus(VoiceInputStatus.idle);
  }

  /// The person calls the take off — a swipe down on the mic, a hold slid off it. Nothing is sent;
  /// the take is kept for [undo] while its line shows, with what was heard of it.
  void cancel() {
    if (_disposed) return;
    final listening =
        _status == VoiceInputStatus.listening && _pretending == null;
    // ⚠️ **The audio in hand only while it is transcribed.** Recording, the take's audio is still on
    // the mic, which has to be stopped to keep it — an older take's audio left here kept that
    // instead and left the mic running.
    final recording = _status == VoiceInputStatus.transcribing
        ? _recording
        : null;
    final heard = _wordsSoFar;
    // Not [clear]: that throws the microphone's audio away, and this keeps it.
    _abandonTake(stopMic: !listening);
    _heard = '';
    _words = _noWords;
    _kept = null;
    _setStatus(VoiceInputStatus.idle);
    if (recording != null) {
      _keep(recording, heard, VoiceKeptWhy.cancelled);
    } else if (listening) {
      _keepFromMic(heard, VoiceKeptWhy.cancelled);
    }
  }

  /// Brings back the take just called off, to be sent or deleted.
  void undo() {
    final kept = _kept;
    if (kept == null || kept.why != VoiceKeptWhy.cancelled) return;
    _keep(kept._recording, kept.words, VoiceKeptWhy.back);
  }

  /// Deletes the kept take, audio and all.
  void deleteKept() {
    if (_kept == null) return;
    _dropKept();
  }

  /// Transcribes the kept take again, whole, through the batch path — and sends its words, as a
  /// finished take is sent. A failure keeps it, for another try.
  Future<void> retryKept(Future<bool> Function(String text) deliver) async {
    final kept = _kept;
    if (kept == null || _isSending || _disposed) return;
    if (_status != VoiceInputStatus.idle &&
        _status != VoiceInputStatus.unavailable) {
      return;
    }
    final take = ++_take;
    _retrying = true;
    // In hand, as a take's audio is while it is transcribed: called off now, it is kept for Undo.
    _recording = kept._recording;
    _words = (settled: kept.words, unsettled: '');
    _setStatus(VoiceInputStatus.transcribing);
    final cancel = _upload = CancelToken();
    try {
      final language = _language.value;
      final words = await _batch(kept._recording.wav, language, cancel, take);
      if (take != _take) return;
      _retrying = false;
      _recording = null;
      if (words.isEmpty) {
        _keep(kept._recording, kept.words, VoiceKeptWhy.empty);
        return;
      }
      _kept = null;
      _heard = _joinWords(_heard, words);
      _words = (settled: words, unsettled: '');
      _setStatus(VoiceInputStatus.idle);
      await submit(deliver);
    } catch (error) {
      if (error is DioException && CancelToken.isCancel(error)) return;
      appLog.warn('voice', 'retry failed', error: error);
      if (take != _take) return;
      _retrying = false;
      _recording = null;
      _keep(
        kept._recording,
        kept.words,
        _offline(error) ? VoiceKeptWhy.offline : VoiceKeptWhy.failed,
      );
    }
  }

  /// What the take has heard so far, settled or not.
  String get _wordsSoFar => _joinWords(_words.settled, _words.unsettled);

  /// Keeps [recording] as the one kept take, with [heard] and the line that says why.
  void _keep(
    VoiceTake recording,
    String heard,
    VoiceKeptWhy why, {
    String? line,
  }) {
    final kept = _kept = VoiceKept._(
      recording,
      words: heard,
      why: why,
      line: line ?? why.line,
    );
    _setStatus(
      _status == VoiceInputStatus.unavailable
          ? VoiceInputStatus.unavailable
          : VoiceInputStatus.idle,
      notice: kept.line,
    );
  }

  /// The take still on the microphone, stopped and kept, when it carried a voice. Its audio arrives
  /// a moment later: a take started meanwhile owns the mic, and this keeps nothing then.
  void _keepFromMic(String heard, VoiceKeptWhy why) {
    final take = _take;
    unawaited(
      _recorder.stop().then(
        (recording) {
          if (take != _take || _disposed) return;
          if (recording == null || recording.peak < silencePeak) return;
          _keep(recording, heard, why);
        },
        onError: (Object error) {
          appLog.warn('voice', 'kept take lost', error: error);
          // A stop that failed may have left the mic on — this take's only: the recorder runs its
          // calls in order, so a cancel for an old take would land on a new take's mic.
          if (take == _take) unawaited(_recorder.cancel());
        },
      ),
    );
  }

  void _dropKept() {
    final kept = _kept;
    if (kept == null) return;
    _kept = null;
    if (_notice == kept.line) _notice = null;
    _restartNoticeTimer();
    _notify();
  }

  /// Something outside the app ended the take: a call, the app left, the screen locked, the mic
  /// taken away. What was heard and the audio stay as the kept take; nothing is sent by itself.
  void _endFromOutside() {
    if (_status != VoiceInputStatus.listening) return;
    if (_pretending != null) {
      clear();
      return;
    }
    final heard = _wordsSoFar;
    _report(_stream, 'interrupted', _takeClock?.elapsed);
    _abandonTake(stopMic: false);
    _heard = '';
    _setStatus(VoiceInputStatus.idle, notice: VoiceNotice.interrupted);
    _keepFromMic(heard, VoiceKeptWhy.interrupted);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      _endFromOutside();
    }
  }

  /// Starts a take.
  ///
  /// With [pretend], and while it has something to say, the take opens no microphone and asks for no
  /// permission: it shows as listening, its meter moving as if somebody spoke, and when it ends it is
  /// heard as what [pretend] says then. The first session's mic (owner, 2026-10-23): speaking there
  /// sends the task in the prompt, whatever was said — a microphone permission prompt in the middle
  /// of the onboarding costs it more than the words are worth. [pretend] saying null — the first
  /// send has gone, or a question is open — makes it an ordinary recording.
  Future<void> startListening({String? Function()? pretend}) async {
    if (_isSending || _disposed) return;
    if (_status != VoiceInputStatus.idle &&
        _status != VoiceInputStatus.unavailable) {
      return;
    }
    final take = ++_take;
    _words = _noWords;
    _heardVoice = false;
    _activity = VoiceActivity();
    _deadFor = 0;
    _heardLength = 0;
    _recording = null;
    // A new take replaces the kept one: one take is kept at most.
    _kept = null;
    if (pretend != null && pretend() != null) {
      _startPretending(pretend);
      return;
    }
    _setStatus(VoiceInputStatus.starting);
    if (!await _micAllowed()) {
      if (take != _take) return;
      _setStatus(VoiceInputStatus.unavailable, notice: VoiceNotice.unavailable);
      return;
    }
    // Closed, cleared or stopped while the permission prompt was up.
    if (take != _take) return;
    // Opened before the microphone, so the socket's handshake runs while the mic opens.
    final stream = _stream = _openStream();
    try {
      await _recorder.start(
        (pcm) => _onPcm(take, pcm),
        onInterrupted: () {
          if (take == _take) _endFromOutside();
        },
      );
    } on Exception {
      if (take != _take) return;
      _closeStream();
      _setStatus(VoiceInputStatus.idle, notice: VoiceNotice.couldNotStart);
      return;
    }
    if (take != _take) {
      stream?.close();
      unawaited(_recorder.cancel());
      return;
    }
    _takeLimit = Timer(maxTake, _reachLimit);
    _takeClock = Stopwatch()..start();
    _setStatus(VoiceInputStatus.listening);
  }

  VoiceStream? _openStream() {
    final dial = _dial;
    if (dial == null) return null;
    late final VoiceStream stream;
    stream = VoiceStream(
      dial,
      lang: _language.value,
      onChange: () {
        if (!identical(_stream, stream)) return;
        _words = (settled: stream.settled, unsettled: stream.unsettled);
        // New words: the "no words" lines are timed from here. Counted as text that grows, not as
        // words between spaces, which Japanese is written without.
        final length = _wordsSoFar.length;
        // The longest heard, not the last: a partial revised shorter that grows back is no new word.
        if (length > _heardLength) _activity.heardText();
        _heardLength = max(_heardLength, length);
        _notify();
      },
    );
    return stream;
  }

  void _closeStream() {
    _stream?.close();
    _stream = null;
  }

  /// One buffer of the take, as the microphone delivered it: streamed, listened to for a voice,
  /// and timed for the live lines, in audio time (16 kHz mono: 32 bytes a millisecond).
  void _onPcm(int take, Uint8List pcm) {
    if (take != _take) return;
    _stream?.push(pcm);
    _stall?.cancel();
    _stall = Timer(stallAfter, () {
      if (take == _take) _endFromOutside();
    });
    final line = liveLine;
    final heard = heardVoice;
    // Timed in the format the mic really records in, which may not be the 16 kHz asked for.
    final format = _recorder.format;
    if (_activity.sampleRate != format.rate ||
        _activity.channels != format.channels) {
      _activity = VoiceActivity(
        sampleRate: format.rate,
        channels: format.channels,
      );
    }
    _activity.add(pcm);
    if (_deadFor case final dead?) {
      final bytesPerMs = format.rate * format.channels * 2 ~/ 1000;
      _deadFor = pcm16Peak(pcm) > deadPeak
          ? null
          : dead + pcm.length ~/ bytesPerMs;
    }
    if (heard != heardVoice || line != liveLine) _notify();
  }

  /// [maxTake] has passed: the take ends and is transcribed, its words kept for the next send.
  void _reachLimit() => unawaited(stopListening());

  /// Ends the take and transcribes it.
  Future<void> stopListening() async {
    if (_status == VoiceInputStatus.starting) {
      _abandonTake();
      _setStatus(VoiceInputStatus.idle);
      return;
    }
    if (_status == VoiceInputStatus.listening) await _transcribeTake();
  }

  /// A push-to-talk hold has begun. Pairs with [finishHold].
  ///
  /// ⚠️ **Exists because a hold cannot be expressed as start-then-stop, and
  /// trying broke hold-to-talk outright.** [startListening] takes two awaits to
  /// reach [VoiceInputStatus.listening] — the permission check, then the
  /// microphone actually opening, which is hundreds of milliseconds of hardware
  /// on a real phone. A release landing inside that window found the status on
  /// `starting` and abandoned the take, while the `startListening` still in
  /// flight went on to open the microphone and set `listening` — a recording
  /// nobody was holding and nothing would stop, whose audio then joined the NEXT
  /// take. What came back was the tail of one sentence glued to the head of
  /// another, which transcribes to nothing and reads as "Didn't catch that".
  ///
  /// So the hold is a fact of its own, held here, and the release is applied to
  /// whatever state the start has reached by then — including a start that has
  /// not finished yet, which [_holdReleased] makes it check for itself.
  Future<void> startHold(
    Future<bool> Function(String text) deliver, {
    String? Function()? pretend,
  }) async {
    _holdReleased = false;
    await startListening(pretend: pretend);
    // Let go while the microphone was still opening: the take that just became
    // live has no thumb on it, so it is ended and sent from here — the release
    // could not do it itself, because at that moment there was no take to end.
    if (_holdReleased && _status == VoiceInputStatus.listening) {
      _holdReleased = false;
      await submit(deliver);
    }
  }

  /// A push-to-talk hold has ended, and what was said should be sent.
  ///
  /// Returns at once when the microphone is still opening — [startHold] is
  /// mid-flight and owns the take, and this call has already recorded that the
  /// thumb is up, which is what makes it finish and send as soon as there is
  /// something to send.
  Future<void> finishHold(Future<bool> Function(String text) deliver) async {
    _holdReleased = true;
    if (_status == VoiceInputStatus.starting) return;
    _holdReleased = false;
    await submit(deliver);
  }

  /// Drops a push-to-talk take without sending it — the thumb slid off the
  /// button.
  ///
  /// ⚠️ Clears the flag as well, and that is not tidying: leaving it set would
  /// let a [startHold] still in flight reach its own send branch and deliver the
  /// very take this just threw away. [clear] bumps the take counter, so the
  /// recording itself is already abandoned; this closes the other half.
  void cancelHold() {
    _holdReleased = false;
    cancel();
  }

  /// Whether the thumb has come up while a hold's [startListening] is still on
  /// its way to `listening`. See [startHold].
  bool _holdReleased = false;

  /// A first-task chip takes the same send and feedback path as spoken words.
  /// Never replaces an unfinished voice take.
  Future<void> submitText(
    String text,
    Future<bool> Function(String) deliver,
  ) async {
    if (_isSending ||
        _status != VoiceInputStatus.idle ||
        transcript.isNotEmpty) {
      return;
    }
    _heard = text;
    await submit(deliver);
  }

  /// Sends everything heard, and empties the transcript once it is sent — kept
  /// when delivery fails, so nothing said has to be said twice.
  ///
  /// Send while still talking ends the take first: one tap finishes the
  /// sentence and sends it. A take that FAILED sends nothing, rather than the
  /// half of the message that was heard before it.
  ///
  /// ⚠️ A take too short to be speech is not a failure: nothing was said in it,
  /// so nothing is missing. That is the retry face held to talk — a quick tap
  /// on it has to send the words kept from the send that did not land, and it
  /// used to be dropped with the tap, leaving no way to send them but saying
  /// something new.
  Future<void> submit(Future<bool> Function(String text) deliver) async {
    if (_isSending || _status == VoiceInputStatus.transcribing) return;
    if (_status == VoiceInputStatus.listening &&
        await _transcribeTake() == _Take.failed) {
      return;
    }
    final text = transcript.trim();
    if (text.isEmpty || _isSending) return;
    _isSending = true;
    _setStatus(VoiceInputStatus.idle);
    var sent = false;
    try {
      sent = await deliver(text);
    } catch (error) {
      // Reported below exactly like a refusal: the words stay, Send stays live.
      // ⚠️ Every throwable, not only [Exception]: anything that escaped here
      // would leave [isSending] set, and the mic busy for the pager's life.
      // The type only: what failed to send is what someone said.
      appLog.warn('voice', 'send failed: ${error.runtimeType}');
    }
    _isSending = false;
    if (sent) _heard = '';
    _setStatus(
      VoiceInputStatus.idle,
      notice: sent ? null : VoiceNotice.notSent,
    );
  }

  /// Everything heard — the take still being recorded included, once it is
  /// transcribed — emptied out of here, for the keyboard to carry on from.
  ///
  /// Nothing while a send is on its way: those words are already the message,
  /// and handing them to the keyboard too would put them in the prompt twice.
  ///
  /// Nothing for a pretend take either: nothing was said in it, and what it stands for is the
  /// prompt's own text, already there.
  Future<String> takeTranscript() async {
    if (_isSending) return '';
    if (_pretending != null) {
      clear();
      return '';
    }
    if (_status == VoiceInputStatus.listening) await _transcribeTake();
    final text = transcript;
    clear();
    return text;
  }

  @override
  void dispose() {
    _alive.remove(this);
    WidgetsBinding.instance.removeObserver(this);
    _kept = null;
    _abandonTake();
    _noticeLimit?.cancel();
    _pretendLevel.dispose();
    _disposed = true;
    unawaited(_recorder.dispose());
    super.dispose();
  }

  /// Ends the take, and adds what it heard to the transcript.
  Future<_Take> _transcribeTake() async {
    final take = _take;
    _takeLimit?.cancel();
    _takeClock?.stop();
    if (_pretending case final heard?) {
      final length = _takeClock?.elapsed ?? Duration.zero;
      _stopPretending();
      // A brushed button, as with a recording: nothing to send.
      if (length < minTake) {
        _setStatus(VoiceInputStatus.idle);
        return _Take.tap;
      }
      String words;
      try {
        words = (heard() ?? '').trim();
      } catch (error) {
        appLog.warn('voice', 'pretend take unread', error: error);
        words = '';
      }
      // The prompt as it stands, and nothing held from an earlier send that failed: that was the same
      // task, and joined it would be sent twice.
      _heard = words;
      _words = (settled: words, unsettled: '');
      _setStatus(
        VoiceInputStatus.idle,
        notice: words.isEmpty ? VoiceNotice.nothingHeard : null,
      );
      return words.isEmpty ? _Take.failed : _Take.heard;
    }
    _setStatus(VoiceInputStatus.transcribing);
    final stream = _stream;
    _stall?.cancel();
    try {
      final VoiceTake? recording;
      try {
        recording = await _recorder.stop();
      } catch (_) {
        // A stop that failed may have left the mic on — this take's only, as in [_keepFromMic].
        if (take == _take) unawaited(_recorder.cancel());
        rethrow;
      }
      // Again once the mic has let go: a late buffer must not arm it for a take that is over.
      _stall?.cancel();
      if (take != _take) return _Take.failed;
      appLog.info(
        'voice',
        recording == null
            ? 'take: no audio captured'
            : 'take: ${recording.length.inMilliseconds}ms '
                  '${recording.wav.length}B peak=${recording.peak}',
      );
      // Too short to be speech — a brushed button. Silent on purpose: there is
      // no failure to report, and a notice would be the app talking back about
      // something the person did not mean to do.
      if (recording != null && recording.length < minTake) {
        _closeStream();
        _setStatus(VoiceInputStatus.idle);
        return _Take.tap;
      }
      if (recording == null || recording.peak < silencePeak) {
        _closeStream();
        // A mic dead from the start says so. A live one that only heard a quiet room had nothing
        // said into it: nothing to send, and nothing to say about it (#5734).
        _setStatus(
          VoiceInputStatus.idle,
          notice: _deadFor != null ? VoiceNotice.noSound : null,
        );
        return _Take.failed;
      }
      // In hand while it is transcribed, and only then: what a take called off now is kept from.
      _recording = recording;
      final language = _language.value;
      final cancel = _upload = CancelToken();
      final heard = await _hear(recording, stream, language, cancel, take);
      _report(stream, heard.end, recording.length);
      if (identical(_stream, stream)) _stream = null;
      final words = heard.words;
      // The count, never the words: a transcript is what someone said.
      appLog.info('voice', 'stt[$language]: ${words.length} chars');
      if (take != _take) return _Take.failed;
      _recording = null;
      _againClock = null;
      if (heard.refusal case final refusal?) {
        _keep(recording, _wordsSoFar, VoiceKeptWhy.refused, line: refusal);
        return _Take.failed;
      }
      if (words.isEmpty) {
        _keep(recording, '', VoiceKeptWhy.empty);
        return _Take.failed;
      }
      _heard = _joinWords(_heard, words);
      _words = (settled: words, unsettled: '');
      _setStatus(VoiceInputStatus.idle);
      return _Take.heard;
    } catch (error) {
      _againClock = null;
      final recording = _recording;
      // A take called off stopped its own upload: no failure, and no notice below.
      if (error is DioException && CancelToken.isCancel(error)) {
        return _Take.failed;
      }
      final offline = _offline(error);
      _report(stream, offline ? 'offline' : 'error', _takeClock?.elapsed);
      if (identical(_stream, stream)) _closeStream();
      // ⚠️ Every throwable, not only [Exception]: a reply of an unexpected shape
      // fails as a TypeError, and one that escaped would leave the status on
      // `transcribing` — the mic busy, for good, until the pager is closed.
      appLog.warn('voice', 'stt[${_language.value}] failed', error: error);
      // Below the check: a take started since owns what is in hand now.
      if (take != _take) return _Take.failed;
      _recording = null;
      if (recording == null) {
        _setStatus(VoiceInputStatus.idle, notice: VoiceNotice.notTranscribed);
      } else {
        _keep(
          recording,
          _wordsSoFar,
          offline ? VoiceKeptWhy.offline : VoiceKeptWhy.failed,
        );
      }
      return _Take.failed;
    }
  }

  /// Nothing reached the backend: no connection, or none in time.
  static bool _offline(Object error) =>
      error is DioException &&
      (error.type == DioExceptionType.connectionError ||
          error.type == DioExceptionType.connectionTimeout);

  /// The take's words, in the fallback order of design §3, and how they came (`end`, for its
  /// measures line). [refusal] is a final answer's notice: nothing goes to the batch path then,
  /// which would be refused the same way.
  Future<({String words, String end, String? refusal})> _hear(
    VoiceTake recording,
    VoiceStream? stream,
    String language,
    CancelToken cancel,
    int take,
  ) async {
    if (stream == null) {
      final words = await _batch(recording.wav, language, cancel, take);
      return (words: words, end: 'batch', refusal: null);
    }
    final end = await stream.finish();
    // Called off while the stream finished: nothing more goes up for it.
    if (take != _take) return (words: '', end: 'cancel', refusal: null);
    switch (end) {
      case VoiceStreamDone(:final text) when text.isNotEmpty:
        return (words: text, end: 'done', refusal: null);
      case VoiceStreamDone():
        // A whole done with no words, for a take that carried speech: the whole take to the
        // backend's second transcriber, since the stream has tried the first already.
        if (take == _take) {
          _againClock = Stopwatch()..start();
          _setStatus(
            VoiceInputStatus.transcribing,
            notice: VoiceNotice.tryingAgain,
          );
        }
        final answer = await transcriber(
          recording.wav,
          language,
          fallback: true,
          cancel: cancel,
        );
        return (words: answer.transcript, end: 'again', refusal: null);
      case VoiceStreamRefused(:final daily, :final resetAt):
        return (
          words: '',
          end: 'error',
          refusal: daily
              ? VoiceNotice.limitReached(resetAt)
              : VoiceNotice.tooManyTakes,
        );
      case VoiceStreamFailed(:final confirmed, :final confirmedMs):
        final rest = _audioAfter(recording.wav, confirmedMs);
        final words = rest == null
            ? ''
            : await _batch(rest, language, cancel, take);
        return (
          words: stream.join(confirmed, words),
          end: 'batch',
          refusal: null,
        );
    }
  }

  /// One recording through `/api/voice/stt`; an empty answer the backend offers again goes once
  /// more, to its second transcriber — as the daemon's `again` does for the devices.
  Future<String> _batch(
    Uint8List wav,
    String language,
    CancelToken cancel,
    int take,
  ) async {
    var answer = await transcriber(
      wav,
      language,
      fallback: false,
      cancel: cancel,
    );
    if (answer.transcript.isEmpty && answer.fallback && take == _take) {
      appLog.info('voice', 'stt[$language]: empty, asking the fallback');
      _againClock = Stopwatch()..start();
      _setStatus(
        VoiceInputStatus.transcribing,
        notice: VoiceNotice.tryingAgain,
      );
      answer = await transcriber(wav, language, fallback: true, cancel: cancel);
    }
    return answer.transcript;
  }

  /// The streamed take's one measures line (design §5), once.
  void _report(VoiceStream? stream, String end, Duration? length) {
    final line = stream?.measuresLine(end, length ?? Duration.zero);
    if (line != null) appLog.info('voice', line);
  }

  Future<bool> _micAllowed() async {
    try {
      return await _recorder.allowed();
    } on Exception {
      return false;
    }
  }

  /// A pretend take: listening at once, with no microphone to open, and a meter shaped like speech —
  /// a syllable's rise and fall, with some breath in it.
  ///
  /// The card shows its words as if they were heard: a word about every quarter second, the newest
  /// open until the next comes.
  void _startPretending(String? Function() heard) {
    _pretending = heard;
    _heardVoice = true;
    final said = _pretendWords(heard);
    var beats = 0;
    var shown = 0;
    _pretendMeter = Timer.periodic(const Duration(milliseconds: 90), (_) {
      beats++;
      final syllable = (sin(beats * 0.9) + 1) / 2;
      _pretendLevel.value =
          0.15 + 0.6 * syllable * (0.6 + 0.4 * _pretendRandom.nextDouble());
      final count = min(said.length, beats * 90 ~/ _pretendWordMs + 1);
      if (count == shown) return;
      shown = count;
      final open = count < said.length ? 1 : 0;
      _words = (
        settled: said.take(count - open).join(' '),
        unsettled: said.skip(count - open).take(open).join(' '),
      );
      _notify();
    });
    _takeLimit = Timer(maxTake, _reachLimit);
    _takeClock = Stopwatch()..start();
    _setStatus(VoiceInputStatus.listening);
  }

  /// How long a pretend word takes to say: about four a second, as speech runs.
  static const _pretendWordMs = 240;

  static List<String> _pretendWords(String? Function() heard) {
    try {
      return (heard() ?? '').trim().split(RegExp(r'\s+'))
        ..removeWhere((word) => word.isEmpty);
    } catch (_) {
      return const [];
    }
  }

  void _stopPretending() {
    _pretending = null;
    _pretendMeter?.cancel();
    _pretendMeter = null;
    _pretendLevel.value = 0;
  }

  /// Ends the take in progress, whatever it was doing. [stopMic] false leaves the microphone to the
  /// caller, which stops it to keep the audio.
  void _abandonTake({bool stopMic = true}) {
    _take++;
    _report(_stream, 'cancel', _takeClock?.elapsed);
    _closeStream();
    _stall?.cancel();
    _recording = null;
    _retrying = false;
    _againClock = null;
    _upload?.cancel();
    _upload = null;
    _takeLimit?.cancel();
    _takeClock?.stop();
    if (_pretending != null) {
      _stopPretending();
      return;
    }
    if (stopMic &&
        (_status == VoiceInputStatus.starting ||
            _status == VoiceInputStatus.listening)) {
      unawaited(_recorder.cancel());
    }
  }

  void _setStatus(VoiceInputStatus status, {String? notice}) {
    _status = status;
    _notice = notice;
    _restartNoticeTimer();
    _notify();
  }

  /// Starts the countdown that clears [notice], or stops it when there is none.
  ///
  /// ⚠️ **Restarted on EVERY status change, not only on the ones that carry a
  /// notice.** A timer from a previous notice would otherwise still be running,
  /// and it would clear whatever notice happens to be showing when it fires —
  /// cutting a fresh one short by however long the old one had already been up.
  ///
  /// ⚠️ **[VoiceInputStatus.unavailable] keeps its notice indefinitely.** That
  /// one is not a report of something that just happened; it is the standing
  /// reason the mic cannot be used, and the row is the only place that says so.
  /// Everything else is transient and goes.
  ///
  /// ⚠️ **So does [VoiceNotice.tryingAgain] stay, while the take is transcribing.** It says why
  /// the mic is still busy, for as long as the second transcriber takes — the backend's 110 s
  /// budget, inside the call's 3-minute receive timeout.
  void _restartNoticeTimer() {
    _noticeLimit?.cancel();
    _noticeLimit = null;
    if (_disposed ||
        _notice == null ||
        _status == VoiceInputStatus.unavailable ||
        _status == VoiceInputStatus.transcribing) {
      return;
    }
    // ⚠️ **A kept take's line stays while it is kept**: it is the card's reason, not news. Except a
    // take just called off: its line is Undo's window, and the take goes with it.
    final kept = _kept;
    if (kept != null && kept.why != VoiceKeptWhy.cancelled) return;
    _noticeLimit = Timer(noticeLinger, () {
      _noticeLimit = null;
      // Only if it is still the same notice: anything that has set another one
      // since owns the row now, and has its own timer running for it.
      if (_notice == null || _disposed) return;
      _notice = null;
      if (_kept?.why == VoiceKeptWhy.cancelled) _kept = null;
      _notify();
    });
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }
}

/// [VoiceInputController.level]: the recorder's meter, or the pretend one while a pretend take is on —
/// one listenable whichever it is, so a listener added and taken off lands on the same two.
class _TakeLevel implements ValueListenable<double> {
  _TakeLevel({
    required this.recorded,
    required this.pretended,
    required this.pretending,
  });

  final ValueListenable<double> recorded;
  final ValueListenable<double> pretended;
  final bool Function() pretending;

  @override
  double get value => pretending() ? pretended.value : recorded.value;

  @override
  void addListener(VoidCallback listener) {
    recorded.addListener(listener);
    pretended.addListener(listener);
  }

  @override
  void removeListener(VoidCallback listener) {
    recorded.removeListener(listener);
    pretended.removeListener(listener);
  }
}

/// Why a take is kept ([VoiceInputController.kept]), and the line that says so.
enum VoiceKeptWhy {
  /// Its words could not be had.
  failed(VoiceNotice.notTranscribed),

  /// It was heard, and came back with no words.
  empty(VoiceNotice.noWordsHeard),

  /// Nothing reached the backend.
  offline(VoiceNotice.offline),

  /// The backend's limits said no: the line is theirs.
  refused(VoiceNotice.tooManyTakes),

  /// Ended from outside the app.
  interrupted(VoiceNotice.interrupted),

  /// Called off, in Undo's window.
  cancelled(VoiceNotice.cancelled),

  /// Called off, then brought back with Undo.
  back(VoiceNotice.back);

  const VoiceKeptWhy(this.line);
  final String line;

  /// A tap on the mic sends it: tries again a take whose words were lost on the way, as Retry does,
  /// or sends one brought back with Undo, as Send does. After no words or a limit, a tap is a new
  /// take, as tap-to-talk always is; Retry stays on the card.
  bool get sendsOnTap =>
      this == failed || this == offline || this == interrupted || this == back;
}

/// The one take kept on this phone: what was heard of it and, private to the controller, its
/// audio — a few megabytes at most, never written anywhere.
class VoiceKept {
  VoiceKept._(
    this._recording, {
    required this.words,
    required this.why,
    required this.line,
  });

  final VoiceTake _recording;

  /// What the stream heard before the take failed or ended: what Copy copies.
  final String words;
  final VoiceKeptWhy why;

  /// The status line that says why it is kept.
  final String line;

  Duration get length => _recording.length;
}

/// A take's words as the captions card shows them: [settled] no longer change, [unsettled] may.
typedef VoiceWords = ({String settled, String unsettled});

const VoiceWords _noWords = (settled: '', unsettled: '');

/// The audio in [wav] after its first [ms], as a WAV of its own; null when nothing after them
/// carries a voice. Cut on a whole sample, at the rate the header states.
Uint8List? _audioAfter(Uint8List wav, int ms) {
  const header = 44;
  if (wav.length <= header) return null;
  final format = ByteData.sublistView(wav);
  final channels = format.getUint16(22, Endian.little);
  final rate = format.getUint32(24, Endian.little);
  final block = channels * 2;
  final from = header + (ms * rate ~/ 1000) * block;
  if (from >= wav.length) return null;
  final pcm = Uint8List.sublistView(wav, from);
  if (pcm16Peak(pcm) < VoiceInputController.silencePeak) return null;
  return wavFromPcm16(pcm, sampleRate: rate, channels: channels);
}

String _joinWords(String first, String second) =>
    [first.trim(), second.trim()].where((part) => part.isNotEmpty).join(' ');

/// How a take ended, as [VoiceInputController.submit] needs to know it.
enum _Take {
  /// Its words joined the transcript.
  heard,

  /// Too short to be speech — a tap, with nothing said and so nothing lost.
  tap,

  /// Something was meant and did not arrive: silence, nothing transcribed, an
  /// upload that failed, or a take abandoned mid-flight.
  failed,
}
