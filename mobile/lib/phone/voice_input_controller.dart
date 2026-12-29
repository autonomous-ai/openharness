import 'dart:async';
import 'dart:io' show IOException;

import 'package:dio/dio.dart' show CancelToken, DioException, DioExceptionType;
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart'
    show AppLifecycleState, WidgetsBinding, WidgetsBindingObserver;

import 'package:harness_mobile/api/api_client.dart'
    show ApiException, VoiceLimitException, VoiceUploadSlowException;
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/terminal/question_pane.dart'
    show QuestionPaneView;
import 'package:harness_mobile/viewer/direct_auth_api.dart'
    show DirectAuthException;

import 'voice_language_store.dart';
import 'voice_mic_mode.dart';
import 'voice_notice.dart';
import 'voice_recorder.dart';
import 'voice_stream.dart';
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

/// Voice input for one agent: what is being recorded, and what has been heard
/// and not yet sent.
///
/// A take streams to the backend's `/api/voice-stream-ws` while it is spoken, so
/// its final text is one round trip after the stop (#5723). Nothing of it shows
/// while it is spoken (#5803): the mic's face, and a line only when something
/// went wrong. When the stream cannot give it, the take falls back in
/// the order of design §3: the confirmed words stay, the audio after them goes to
/// `/api/voice/stt`, and an empty answer goes once to the second transcriber. An upload that fails
/// in a way that passes is sent again by itself ([tryAgainAfter]).
/// Each take's words join the transcript when it ends, and are sent once.
///
/// Held by `AgentVoices`, not by a page: opening another agent must not drop
/// what was said to this one. What is SENT goes to whichever page's mic is
/// pressed, and to its agent once that page is gone ([leavePage]).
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
      voice.forget();
    }
  }

  /// The kept take goes, and with it a Retry or a transcription on its way: its words must not be
  /// sent, nor the take kept again, once the session that said them is gone.
  ///
  /// ⚠️ **The take is bumped whatever it is doing, idle included**: a take ended from outside a
  /// moment ago may still be leaving the mic ([_keepFromMic]), and must keep nothing of the old
  /// session when it lands. Words held from a send that failed go too.
  void forget() {
    _abandonTake();
    _heard = '';
    _kept = null;
    _setStatus(
      _status == VoiceInputStatus.unavailable
          ? VoiceInputStatus.unavailable
          : VoiceInputStatus.idle,
      notice: _status == VoiceInputStatus.unavailable ? _notice : null,
    );
  }

  /// The loudest sample of a dead mic: digital silence, give or take a bit. A take with no sample
  /// above it from its start says at its stop that no sound reaches the mic; any sound at all, and
  /// a silent take is a quiet room with nothing said into it (#5734).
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

  /// How long an upload that failed in a way that passes waits before each further try.
  static const tryAgainAfter = [
    Duration(seconds: 2),
    Duration(seconds: 5),
    Duration(seconds: 10),
  ];

  /// Why [setAside] cancels an upload, told apart from a take called off.
  static const _setAside = 'set aside';

  final VoiceTranscriber transcriber;
  final VoiceRecorder _recorder;

  /// Where takes stream. Null, a take goes whole to the batch path at its stop.
  final VoiceStreamDial? _dial;

  /// The take being streamed.
  VoiceStream? _stream;

  /// The take's mic has delivered nothing above [deadPeak] since it started.
  bool _dead = true;

  /// Ends the take as cut off when the microphone stops delivering; armed by its first buffer.
  Timer? _stall;

  /// The one take kept on this phone ([kept]).
  VoiceKept? _kept;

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

  bool get isSending => _isSending;

  VoiceInputStatus get status => _status;
  String get transcript => _heard;
  String? get notice => _notice;

  /// The last take whose words were lost on the way or that was cut off, with its audio, in memory
  /// only (design §1): a tap on the mic sends what is left of it again without speaking again
  /// ([retryKept]). Gone once sent, on a swipe down ([deleteKept]), when a new take starts, at
  /// sign-out, or with the app.
  VoiceKept? get kept => _kept;

  /// What ran in an agent's pane as the words in hand were begun there, or first sent there from another's page
  /// ([beginWords]): they are meant for that, however long they are spoken, heard out or held.
  final meantFor = <({String machineId, String agentId}), String>{};

  /// The agent whose page the last take was let go of on, and the question open there: words that wait to be sent again
  /// are still for that one.
  ({String machineId, String agentId, QuestionPaneView? asked})? saidTo;

  /// The words in hand are for an agent, not for a search or a form: as they were begun ([beginWords]), then as they
  /// were last sent.
  bool forAgent = false;

  /// How words reach the agent once its page went ([leavePage]); null for a send tapped since.
  Future<bool> Function(String text)? _away;

  /// Something said to an agent is in hand: no other field may take it.
  bool get holdsAgentWords => forAgent && (!isIdle || _kept != null);

  /// Its audio is in memory: a take kept, or with the backend.
  bool get holdsAudio =>
      _kept != null || _status == VoiceInputStatus.transcribing;

  /// The agent's page went. A take still recorded ends with it, as does one for a search or a form over that page;
  /// what else is in hand stays, and its words go by [send].
  /// Nobody is told: the page is being torn down.
  void leavePage(Future<bool> Function(String text) send) {
    _away = send;
    if (_recording || _status == VoiceInputStatus.transcribing && !forAgent) {
      _abandonTake();
      _status = VoiceInputStatus.idle;
      _notice = null;
    }
  }

  /// What became of an earlier take while its agent's page was away.
  void say(String line) => _setStatus(_status, notice: line);

  /// The take is with the backend's second transcriber, or waits or goes up again after an upload
  /// that failed — the one wait a swipe down on the mic can call off, as it can a take being
  /// recorded: it can run for minutes.
  bool get tryingAgain =>
      _status == VoiceInputStatus.transcribing &&
      _notice == VoiceNotice.tryingAgain;

  /// How loud the microphone is right now, 0…1 — what the waveform beside the
  /// mic draws while a take is recorded. Silence from a recorder that has no
  /// meter (see [VoiceLevelMeter]).
  late final ValueListenable<double> level = switch (_recorder) {
    final VoiceLevelMeter meter => meter.level,
    _ => _silence,
  };

  static final ValueListenable<double> _silence = ValueNotifier(0);

  /// Runs from the moment a take starts recording until it ends.
  Stopwatch? _takeClock;

  /// Nothing being recorded, heard or sent — the mic at rest. A refused
  /// microphone is at rest too: nothing is in flight.
  bool get isIdle =>
      (_status == VoiceInputStatus.idle ||
          _status == VoiceInputStatus.unavailable) &&
      _heard.isEmpty &&
      !_isSending;

  /// Drops the take in progress, the words held from a send that failed, the kept take, and the
  /// notice — a swipe down on the mic, a hold slid off it. A send already on its way is not
  /// recalled.
  void clear() {
    if (_disposed) return;
    _abandonTake();
    _heard = '';
    _kept = null;
    _setStatus(VoiceInputStatus.idle);
  }

  /// Deletes the kept take, audio and all.
  void deleteKept() {
    if (_kept == null) return;
    _dropKept();
  }

  /// The keyboard comes up: one input at a time. A take with the backend stops there and is kept, for a tap on the mic,
  /// and one still recorded is dropped. A kept take and words held stay.
  void setAside() {
    if (_status == VoiceInputStatus.transcribing) _upload?.cancel(_setAside);
    dropRecording();
  }

  /// Ends a take still recorded, and nothing else.
  void dropRecording() {
    if (_recording) _dropTake();
  }

  /// The microphone is open for a take, or opening.
  bool get _recording =>
      _status == VoiceInputStatus.starting ||
      _status == VoiceInputStatus.listening;

  /// The take in progress goes; words held from an earlier one stay.
  void _dropTake() {
    _abandonTake();
    _setStatus(VoiceInputStatus.idle);
  }

  static bool _calledOff(Object error) =>
      error is DioException &&
      CancelToken.isCancel(error) &&
      error.error != _setAside;

  /// Transcribes what the stream had not confirmed of the kept take, through the batch path — and
  /// sends its words, as a finished take is sent. A failure keeps it, for another try; no words
  /// keep nothing.
  Future<void> retryKept(
    Future<bool> Function(String text) deliver, {
    bool forAgent = true,
  }) async {
    final kept = _kept;
    if (kept == null || _isSending || _disposed) return;
    if (_status != VoiceInputStatus.idle &&
        _status != VoiceInputStatus.unavailable) {
      return;
    }
    final take = ++_take;
    _away = null;
    this.forAgent = forAgent;
    _kept = null;
    _setStatus(VoiceInputStatus.transcribing);
    final cancel = _upload = CancelToken();
    try {
      final words = await _words(
        kept._recording,
        kept._stream,
        kept._language,
        cancel,
        take,
      );
      if (take != _take) return;
      if (words.isEmpty) {
        _setStatus(VoiceInputStatus.idle, notice: VoiceNotice.nothingHeard);
        return;
      }
      _heard = _joinWords(_heard, words);
      _setStatus(VoiceInputStatus.idle);
      await _sendHeard(deliver);
    } catch (error) {
      if (_calledOff(error)) return;
      appLog.warn('voice', 'retry failed', error: error);
      if (take != _take) return;
      // A limit is a final answer, at a retry as at a stop: said, and nothing kept.
      if (error is VoiceLimitException) {
        _setStatus(
          VoiceInputStatus.idle,
          notice: _limitLine(error.daily, error.resetAt),
        );
        return;
      }
      _keep(kept._recording, kept._stream, kept._language, _whyKept(error));
    }
  }

  /// Keeps [recording] as the one kept take, with the line that says why.
  void _keep(
    VoiceTake recording,
    VoiceStream? stream,
    String language,
    VoiceKeptWhy why,
  ) {
    _kept = VoiceKept._(recording, stream, language, why: why);
    _setStatus(
      _status == VoiceInputStatus.unavailable
          ? VoiceInputStatus.unavailable
          : VoiceInputStatus.idle,
      notice: why.line,
    );
  }

  /// The take still on the microphone, stopped and kept, when it carried a voice. Its audio arrives
  /// a moment later: a take started meanwhile owns the mic, and this keeps nothing then.
  void _keepFromMic(VoiceStream? stream, VoiceKeptWhy why) {
    final take = _take;
    final language = _language.value;
    unawaited(
      _recorder.stop().then(
        (recording) {
          if (take != _take || _disposed) return;
          if (recording == null || recording.peak < silencePeak) return;
          _keep(recording, stream, language, why);
        },
        onError: (Object error) {
          appLog.warn('voice', 'kept take lost', error: error);
          // A stop that failed may have left the mic on — this take's only: the recorder runs its
          // calls in order, so a cancel for an old take would land on a new take's mic.
          if (take != _take || _disposed) return;
          unawaited(_recorder.cancel());
          // Its audio is gone with the failed stop: said, with nothing to send.
          _setStatus(_status, notice: VoiceNotice.lost);
        },
      ),
    );
  }

  void _dropKept() {
    final kept = _kept;
    if (kept == null) return;
    _kept = null;
    if (_notice == kept.why.line) _notice = null;
    _restartNoticeTimer();
    _notify();
  }

  /// Something outside the app ended the take: a call, the app left, the screen locked, the mic
  /// taken away. What was heard and the audio stay as the kept take; nothing is sent by itself.
  void _endFromOutside() {
    if (_status != VoiceInputStatus.listening) return;
    final stream = _stream;
    _report(stream, 'interrupted', _takeClock?.elapsed);
    _abandonTake(stopMic: false);
    _heard = '';
    // Its line comes with the kept take: a take that carried no voice keeps nothing to send.
    _setStatus(VoiceInputStatus.idle);
    _keepFromMic(stream, VoiceKeptWhy.interrupted);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused) {
      _endFromOutside();
    }
  }

  /// Starts a take. The phone's microphone question comes here, at the tap, and nowhere before it:
  /// the first session's terminal mic too listens like any other (owner, 2026-12-24).
  Future<void> startListening() async {
    if (_isSending || _disposed) return;
    if (_status != VoiceInputStatus.idle &&
        _status != VoiceInputStatus.unavailable) {
      return;
    }
    final take = ++_take;
    _dead = true;
    // A new take replaces the kept one: one take is kept at most.
    _kept = null;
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
    return VoiceStream(dial, lang: _language.value);
  }

  void _closeStream() {
    _stream?.close();
    _stream = null;
  }

  /// One buffer of the take, as the microphone delivered it: streamed, and listened to for any
  /// sound at all.
  void _onPcm(int take, Uint8List pcm) {
    if (take != _take) return;
    _stream?.push(pcm);
    _stall?.cancel();
    _stall = Timer(stallAfter, () {
      if (take == _take) _endFromOutside();
    });
    if (_dead && pcm16Peak(pcm) > deadPeak) _dead = false;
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
  Future<void> startHold(Future<bool> Function(String text) deliver) async {
    _holdReleased = false;
    await startListening();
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
    clear();
  }

  /// Whether the thumb has come up while a hold's [startListening] is still on
  /// its way to `listening`. See [startHold].
  bool _holdReleased = false;

  /// A first-task chip takes the same send and feedback path as spoken words.
  /// Never replaces an unfinished voice take. A refused microphone is no take: the chip still sends.
  Future<void> submitText(
    String text,
    Future<bool> Function(String) deliver,
  ) async {
    if (!isIdle) return;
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
  Future<void> submit(
    Future<bool> Function(String text) deliver, {
    bool forAgent = true,
  }) async {
    if (_isSending || _status == VoiceInputStatus.transcribing) return;
    _away = null;
    this.forAgent = forAgent;
    if (_status == VoiceInputStatus.listening &&
        await _transcribeTake() == _Take.failed) {
      return;
    }
    await _sendHeard(deliver);
  }

  /// By [_away] where the page went meanwhile.
  Future<void> _sendHeard(Future<bool> Function(String text) deliver) async {
    final text = transcript.trim();
    if (text.isEmpty || _isSending) return;
    _isSending = true;
    _setStatus(VoiceInputStatus.idle);
    var sent = false;
    try {
      sent = await (_away ?? deliver)(text);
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
      // Signed out meanwhile, no words are left to send.
      notice: _heard.isEmpty ? null : VoiceNotice.notSent,
    );
  }

  /// Everything heard — the take still being recorded included, once it is
  /// transcribed — emptied out of here, for the keyboard to carry on from.
  ///
  /// Nothing while a send is on its way: those words are already the message,
  /// and handing them to the keyboard too would put them in the prompt twice.
  ///
  /// The keyboard does not wait out the tries of an upload that failed, and a take with the backend
  /// or kept stays kept. Words that cannot be typed now, as [canType] says once they are here, stay
  /// held for the mic.
  Future<String> takeTranscript({bool Function()? canType}) async {
    if (_isSending) return '';
    if (_status == VoiceInputStatus.listening) {
      _keyboardWaits = true;
      try {
        await _transcribeTake();
      } finally {
        _keyboardWaits = false;
      }
    }
    if (_status == VoiceInputStatus.transcribing) setAside();
    final text = transcript;
    if (text.isNotEmpty && canType?.call() == false) return '';
    _heard = '';
    if (_kept == null && _status != VoiceInputStatus.transcribing) clear();
    return text;
  }

  /// [takeTranscript] is waiting for the take's words.
  bool _keyboardWaits = false;

  @override
  void dispose() {
    _alive.remove(this);
    WidgetsBinding.instance.removeObserver(this);
    _kept = null;
    _abandonTake();
    _noticeLimit?.cancel();
    _disposed = true;
    unawaited(_recorder.dispose());
    super.dispose();
  }

  /// Ends the take, and adds what it heard to the transcript.
  Future<_Take> _transcribeTake() async {
    final take = _take;
    final language = _language.value;
    _takeLimit?.cancel();
    _takeClock?.stop();
    // Before anything is waited for: the keyboard, or a take called off, stops it wherever it is.
    final cancel = _upload = CancelToken();
    _setStatus(VoiceInputStatus.transcribing);
    final stream = _stream;
    _stall?.cancel();
    // Out here, for the failure below to keep.
    VoiceTake? recording;
    try {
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
          notice: _dead ? VoiceNotice.noSound : null,
        );
        return _Take.failed;
      }
      if (cancel.cancelError case final error?) throw error;
      final heard = await _hear(recording, stream, language, cancel, take);
      _report(stream, heard.end, recording.length);
      if (identical(_stream, stream)) _stream = null;
      final words = heard.words;
      // The count, never the words: a transcript is what someone said.
      appLog.info('voice', 'stt[$language]: ${words.length} chars');
      if (take != _take) return _Take.failed;
      // A limit, or no words after the second try: said, and nothing kept — a tap on the mic is a
      // new take.
      if (heard.refusal != null || words.isEmpty) {
        _setStatus(
          VoiceInputStatus.idle,
          notice: heard.refusal ?? VoiceNotice.nothingHeard,
        );
        return _Take.failed;
      }
      _heard = _joinWords(_heard, words);
      _setStatus(VoiceInputStatus.idle);
      return _Take.heard;
    } catch (error) {
      // A take called off stopped its own upload: no failure, and no notice below.
      if (_calledOff(error)) return _Take.failed;
      final why = _whyKept(error);
      _report(
        stream,
        why == VoiceKeptWhy.offline ? 'offline' : 'error',
        _takeClock?.elapsed,
      );
      if (identical(_stream, stream)) _closeStream();
      // ⚠️ Every throwable, not only [Exception]: a reply of an unexpected shape
      // fails as a TypeError, and one that escaped would leave the status on
      // `transcribing` — the mic busy, for good, until the pager is closed.
      appLog.warn('voice', 'stt[$language] failed', error: error);
      // Below the check: a take started since owns what is in hand now.
      if (take != _take) return _Take.failed;
      if (error is VoiceLimitException) {
        // The batch path's limits, as the stream's: a final answer, and nothing kept.
        _setStatus(
          VoiceInputStatus.idle,
          notice: _limitLine(error.daily, error.resetAt),
        );
      } else if (recording == null) {
        // The mic's stop failed: there is no audio to keep, nor to transcribe again.
        _setStatus(VoiceInputStatus.idle, notice: VoiceNotice.lost);
      } else {
        _keep(recording, stream, language, why);
      }
      return _Take.failed;
    }
  }

  /// The line for the backend's voice limits: the per-minute count, or the day's voice spent.
  static String _limitLine(bool daily, DateTime? resetAt) =>
      daily ? VoiceNotice.limitReached(resetAt) : VoiceNotice.tooManyTakes;

  static VoiceKeptWhy _whyKept(Object error) => switch (error) {
    VoiceUploadSlowException() => VoiceKeptWhy.slow,
    // Nothing reached the backend: no connection, or none in time, the sign-in's included.
    DioException(
      type: DioExceptionType.connectionError ||
          DioExceptionType.connectionTimeout,
    ) ||
    DioException(
      error: DirectAuthException(unreachable: true),
    ) => VoiceKeptWhy.offline,
    _ => VoiceKeptWhy.failed,
  };

  /// Whether an upload that failed with [error] may go through a moment later.
  static bool _passes(Object error) => switch (error) {
    ApiException(status: 408 || 500 || 502 || 503 || 504) => true,
    DioException(
      type: DioExceptionType.connectionError ||
          DioExceptionType.connectionTimeout ||
          DioExceptionType.sendTimeout ||
          DioExceptionType.receiveTimeout,
    ) ||
    // A connection dropped on the way, or a sign-in that reached nothing.
    DioException(
      error: IOException() || DirectAuthException(unreachable: true),
    ) => true,
    _ => false,
  };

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
      final words = await _words(recording, null, language, cancel, take);
      return (words: words, end: 'batch', refusal: null);
    }
    final end = await Future.any([
      stream.finish(),
      cancel.whenCancel.then<VoiceStreamEnd>((error) => throw error),
    ]);
    // Called off while the stream finished: nothing more goes up for it.
    if (take != _take) return (words: '', end: 'cancel', refusal: null);
    switch (end) {
      case VoiceStreamDone(:final text) when text.isNotEmpty:
        return (words: text, end: 'done', refusal: null);
      case VoiceStreamDone():
        // A whole done with no words, for a take that carried speech: the whole take to the
        // backend's second transcriber, since the stream has tried the first already.
        if (take == _take) {
          _setStatus(
            VoiceInputStatus.transcribing,
            notice: VoiceNotice.tryingAgain,
          );
        }
        final answer = await _send(
          recording.wav,
          language,
          fallback: true,
          cancel: cancel,
        );
        return (words: answer.transcript, end: 'again', refusal: null);
      case VoiceStreamRefused(:final daily, :final resetAt):
        return (words: '', end: 'error', refusal: _limitLine(daily, resetAt));
      case VoiceStreamFailed():
        final words = await _words(recording, stream, language, cancel, take);
        return (words: words, end: 'batch', refusal: null);
    }
  }

  /// The words of a take whose [stream] gave no whole answer: what it confirmed, then the audio
  /// after that through the batch path.
  Future<String> _words(
    VoiceTake recording,
    VoiceStream? stream,
    String language,
    CancelToken cancel,
    int take,
  ) async {
    if (stream == null) return _batch(recording.wav, language, cancel, take);
    final VoiceStreamFailed(:confirmed, :confirmedMs) = stream.heard;
    final rest = _audioAfter(recording.wav, confirmedMs);
    final words = rest == null
        ? ''
        : await _batch(rest, language, cancel, take);
    return stream.join(confirmed, words);
  }

  /// One upload, and by itself up to three more after an error that passes ([tryAgainAfter]).
  Future<({String transcript, bool fallback})> _send(
    Uint8List wav,
    String language, {
    required bool fallback,
    required CancelToken cancel,
  }) async {
    for (var tries = 0; ; tries++) {
      try {
        return await transcriber(
          wav,
          language,
          fallback: fallback,
          cancel: cancel,
        );
      } catch (error) {
        if (cancel.isCancelled ||
            _keyboardWaits ||
            tries == tryAgainAfter.length ||
            !_passes(error)) {
          rethrow;
        }
        appLog.warn('voice', 'stt[$language] tried again', error: error);
      }
      _setStatus(
        VoiceInputStatus.transcribing,
        notice: VoiceNotice.tryingAgain,
      );
      final waited = Completer<void>();
      final wait = Timer(tryAgainAfter[tries], waited.complete);
      await Future.any([waited.future, cancel.whenCancel]);
      wait.cancel();
      if (cancel.cancelError case final error?) throw error;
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
    var answer = await _send(wav, language, fallback: false, cancel: cancel);
    if (answer.transcript.isEmpty && answer.fallback && take == _take) {
      appLog.info('voice', 'stt[$language]: empty, asking the fallback');
      _setStatus(
        VoiceInputStatus.transcribing,
        notice: VoiceNotice.tryingAgain,
      );
      answer = await _send(wav, language, fallback: true, cancel: cancel);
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

  /// Ends the take in progress, whatever it was doing. [stopMic] false leaves the microphone to the
  /// caller, which stops it to keep the audio.
  void _abandonTake({bool stopMic = true}) {
    _take++;
    _report(_stream, 'cancel', _takeClock?.elapsed);
    _closeStream();
    _stall?.cancel();
    _upload?.cancel();
    _upload = null;
    _takeLimit?.cancel();
    _takeClock?.stop();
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
  /// the mic is still busy, for as long as the second transcriber or the further tries take.
  void _restartNoticeTimer() {
    _noticeLimit?.cancel();
    _noticeLimit = null;
    if (_disposed ||
        _notice == null ||
        _status == VoiceInputStatus.unavailable ||
        _status == VoiceInputStatus.transcribing) {
      return;
    }
    // ⚠️ **A kept take's line stays while it is kept**: it is the mic's retry face's reason, not
    // news.
    if (_kept != null) return;
    _noticeLimit = Timer(noticeLinger, () {
      _noticeLimit = null;
      // Only if it is still the same notice: anything that has set another one
      // since owns the row now, and has its own timer running for it.
      if (_notice == null || _disposed) return;
      _notice = null;
      _notify();
    });
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }
}

/// Why a take is kept ([VoiceInputController.kept]), and the line that says so. Each is sent by a
/// tap on the mic.
enum VoiceKeptWhy {
  /// Its words could not be had.
  failed(VoiceNotice.notTranscribed),

  /// Its upload moved, and ran out of time.
  slow(VoiceNotice.slow),

  /// Nothing reached the backend.
  offline(VoiceNotice.offline),

  /// Ended from outside the app.
  interrupted(VoiceNotice.interrupted);

  const VoiceKeptWhy(this.line);
  final String line;
}

/// The one take kept on this phone: why, and, private to the controller, its audio — a few
/// megabytes at most, never written anywhere — its language, and its closed stream, which holds
/// the words it confirmed.
class VoiceKept {
  VoiceKept._(
    this._recording,
    this._stream,
    this._language, {
    required this.why,
  });

  final VoiceTake _recording;
  final VoiceStream? _stream;
  final String _language;
  final VoiceKeptWhy why;
}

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
