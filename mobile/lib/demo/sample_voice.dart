import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data' show BytesBuilder;

import 'package:dio/dio.dart'
    show DioException, DioExceptionType, RequestOptions;
import 'package:flutter/foundation.dart';

import 'package:harness_mobile/phone/voice_recorder.dart';
import 'package:harness_mobile/phone/voice_stream.dart';
import 'package:harness_mobile/phone/voice_wav.dart';

/// A microphone that records nothing.
///
/// Sample mode has no speech service to send audio to, so there is no reason to open the real
/// microphone — or to ask for it. A take here is a moving meter and quiet buffers shaped like a
/// voice; what it "said" is [SampleTranscriber]'s to decide.
class SampleVoiceRecorder implements VoiceRecorder, VoiceLevelMeter {
  SampleVoiceRecorder({required this.every});

  /// Where the meter's clock comes from — the sample's, so leaving it stops the meter.
  final Timer Function(Duration period, void Function() run) every;

  final ValueNotifier<double> _level = ValueNotifier(0);
  final Random _random = Random(7);
  Timer? _meter;
  int _beats = 0;

  /// The take's audio, kept as a real microphone's is: what a failed take's Retry sends.
  final BytesBuilder _pcm = BytesBuilder(copy: false);

  /// The beats of room tone before the voice starts, as [SampleTranscriber.lead] waits before the
  /// first word: the card reads `listening…`, then `hearing you…`.
  static final int _quietBeats =
      SampleTranscriber.lead.inMilliseconds ~/ _beat.inMilliseconds;

  static const _beat = Duration(milliseconds: 90);

  @override
  ValueListenable<double> get level => _level;

  @override
  Future<bool> allowed() async => true;

  @override
  ({int rate, int channels}) get format => (rate: 16000, channels: 1);

  @override
  Future<void> start(
    void Function(Uint8List pcm) onPcm, {
    VoidCallback? onInterrupted,
  }) async {
    _beats = 0;
    _pcm.clear();
    _meter?.cancel();
    _meter = every(_beat, () {
      _beats++;
      final voiced = _beats > _quietBeats;
      // Speech-shaped: a syllable's rise and fall, with some breath in it.
      final syllable = (sin(_beats * 0.9) + 1) / 2;
      _level.value = voiced
          ? 0.15 + 0.6 * syllable * (0.6 + 0.4 * _random.nextDouble())
          : 0.04;
      // A quiet room before the voice, as a real mic hears one, and a short breath every fourth
      // beat, as speech has between syllables.
      final buffer = _buffer(
        !voiced
            ? 10
            : _beats % 4 == 0
            ? 30
            : 3000,
      );
      _pcm.add(buffer);
      onPcm(buffer);
    });
  }

  /// One beat of 16 kHz mono audio, every sample at [amplitude].
  static Uint8List _buffer(int amplitude) {
    final pcm = ByteData(_beat.inMilliseconds * 32);
    for (var at = 0; at < pcm.lengthInBytes; at += 2) {
      pcm.setInt16(at, at % 4 == 0 ? amplitude : -amplitude, Endian.little);
    }
    return pcm.buffer.asUint8List();
  }

  @override
  Future<VoiceTake?> stop() async {
    _halt();
    final pcm = _pcm.takeBytes();
    return (
      wav: wavFromPcm16(pcm, sampleRate: 16000, channels: 1),
      length: Duration(milliseconds: max(1200, _beats * 90)),
      peak: 12000,
    );
  }

  @override
  Future<void> cancel() async {
    _halt();
    _pcm.clear();
  }

  void _halt() {
    _meter?.cancel();
    _meter = null;
    _level.value = 0;
  }

  @override
  Future<void> dispose() async {
    _halt();
    _level.dispose();
  }
}

/// What the sample's voice takes are heard to say: believable things to tell a coding agent, in
/// turn — or an answer, when the harness on screen is asking something.
///
/// Heard as a real take is: streamed ([stream]), the words arriving while the take runs and the
/// newest settling as more come, the final words half a second after the stop. In Vietnamese a take
/// is the design's sample (#5723): a short request, then a long one whose older lines scroll away.
class SampleTranscriber {
  SampleTranscriber({required this.after, required this.answering});

  /// The sample's clock: words arrive, and [transcribe] answers, on it.
  final Timer Function(Duration delay, void Function() run) after;

  /// Whether the harness on screen has a question open.
  final bool Function() answering;

  static const phrases = [
    'run the tests and fix whatever fails',
    'show me the diff',
    "what's left on this branch?",
    'add a test for the expired token case',
    'commit this with a good message',
  ];

  static const answers = ['yes', 'no, run it against a copy first'];

  /// The design's Vietnamese sample, short then long (`phone-voice-5723.html`).
  static const vietnamese = [
    'Sửa lỗi đăng nhập trên trang web, rồi chạy lại các bài test và báo cho tôi kết quả nhé.',
    'Được rồi, mình muốn đổi cách trang đăng nhập xử lý khi token hết hạn. Hiện tại người dùng '
        'bị đẩy ra ngoài giữa chừng và mất hết những gì họ đang gõ. Thay vào đó hãy làm mới token '
        'ở nền, giữ nguyên trang, và chỉ hỏi đăng nhập lại khi làm mới thất bại hai lần liên tiếp. '
        'Nhớ viết test cho trường hợp mạng chậm, trường hợp hai tab cùng làm mới một lúc, và trường '
        'hợp máy chủ trả về lỗi năm trăm. Xong thì chạy toàn bộ test, đừng đẩy lên nhánh chính, chỉ '
        'mở một PR nháp và gửi link cho mình.',
  ];

  /// How a word may first come back before it settles, as live speech results rewrite in place.
  static const misheard = {
    'nhập': 'nhạp',
    'kết': 'kế',
    'test': 'tét',
    'token': 'tô-ken',
    'lỗi': 'lối',
    'nháp': 'náp',
    'tab': 'táp',
  };

  /// Before the first word: the room, then the voice.
  static const lead = Duration(milliseconds: 1200);

  /// Between words: about four a second, as speech runs.
  static const wordGap = Duration(milliseconds: 240);

  int _phrase = 0;
  int _answer = 0;
  int _vietnamese = 0;

  /// How long a take takes to come back.
  static const delay = Duration(milliseconds: 700);

  /// The next takes' faults, in order, one a take: for a walk-through of the failure states
  /// (`integration_test/voice_captions_failures_demo_test.dart`). Empty, every take is heard.
  @visibleForTesting
  static final List<SampleFault> faults = [];

  /// The fault of the take now streaming.
  SampleFault? _fault;

  Future<({String transcript, bool fallback})> transcribe({
    bool fallback = false,
  }) {
    final done = Completer<({String transcript, bool fallback})>();
    switch (_fault) {
      case SampleFault.dropped:
        after(delay, () => done.completeError(_offline));
      case SampleFault.failed:
        after(delay, () => done.completeError(Exception('HTTP 502')));
      case SampleFault.noWords when fallback:
        // The second transcriber takes its time: long enough to read its line on the card.
        final words = _next('en');
        after(
          secondTry,
          () => done.complete((transcript: words, fallback: false)),
        );
      case _:
        final words = _next('en');
        after(delay, () => done.complete((transcript: words, fallback: false)));
    }
    return done.future;
  }

  /// How long a scripted second try runs.
  static const secondTry = Duration(seconds: 6);

  static final _offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );

  /// Where the sample's takes stream: no backend, the next of its words played as partials.
  late final VoiceStreamDial stream = (
    url: (lang) => Uri(
      scheme: 'wss',
      host: 'sample.invalid',
      path: '/api/voice-stream-ws',
      queryParameters: {'lang': lang},
    ),
    token: (_, _) async => '',
    connect: (url, _) => _SampleVoiceSocket(
      _next(url.queryParameters['lang'] ?? 'en').split(' '),
      after,
      _fault = faults.isEmpty ? null : faults.removeAt(0),
    ),
  );

  String _next(String lang) {
    if (answering()) return answers[_answer++ % answers.length];
    if (lang == 'vi') return vietnamese[_vietnamese++ % vietnamese.length];
    return phrases[_phrase++ % phrases.length];
  }
}

/// One sample take's socket: `ready`, then a word every [SampleTranscriber.wordGap] — the newest
/// open, sometimes misheard, until a comma, a full stop or a fifth word settles them — and at
/// `finalize` the open words settled and a whole `done`, half a second after the stop.
///
/// ⚠️ **The `done` is the whole script, however early the take stopped.** Nobody spoke: a sample
/// take is heard as a whole sentence, as it always was, and a tap before the first word must not
/// come back as nothing.
class _SampleVoiceSocket implements VoiceSocket {
  _SampleVoiceSocket(this._words, this._after, this._fault) {
    _timers.add(_after(const Duration(milliseconds: 150), _ready));
  }

  final List<String> _words;

  /// What goes wrong with this take, if anything ([SampleTranscriber.faults]).
  final SampleFault? _fault;
  final Timer Function(Duration delay, void Function() run) _after;
  final StreamController<Object?> _frames = StreamController<Object?>();
  final List<Timer> _timers = [];

  /// Words heard so far, and where the open ones start.
  int _heard = 0;
  int _open = 0;
  bool _finalizing = false;

  @override
  Future<void> get ready async {}

  @override
  Stream<Object?> get frames => _frames.stream;

  void _say(Map<String, Object?> frame) {
    if (!_frames.isClosed) _frames.add(jsonEncode(frame));
  }

  void _ready() {
    _say({'type': 'ready', 'model': 'sample'});
    switch (_fault) {
      case SampleFault.noWords:
        return;
      case SampleFault.failed:
        _timers.add(
          _after(
            const Duration(milliseconds: 300),
            () => _say({'type': 'error', 'code': 'UPSTREAM_FAILED'}),
          ),
        );
        return;
      case SampleFault.dropped:
        // A few words, then the connection goes.
        _timers.add(
          _after(SampleTranscriber.lead + SampleTranscriber.wordGap * 6, close),
        );
      case null:
        break;
    }
    for (var i = 0; i < _words.length; i++) {
      _timers.add(
        _after(SampleTranscriber.lead + SampleTranscriber.wordGap * i, _hear),
      );
    }
  }

  void _hear() {
    if (_finalizing || _heard >= _words.length) return;
    _heard++;
    final word = _words[_heard - 1];
    final settles =
        word.endsWith(',') || word.endsWith('.') || _heard - _open >= 5;
    if (settles) return _settle();
    final open = _words.sublist(_open, _heard);
    final bare = word.replaceAll(RegExp(r'[,.]'), '');
    if (SampleTranscriber.misheard[bare] case final wrong?) {
      open[open.length - 1] = word.replaceFirst(bare, wrong);
    }
    _partial(open.join(' '), isFinal: false);
  }

  void _settle() {
    if (_heard == _open) return;
    _partial(_words.sublist(_open, _heard).join(' '), isFinal: true);
    _open = _heard;
  }

  void _partial(String text, {required bool isFinal}) => _say({
    'type': 'partial',
    'text': text,
    'final': isFinal,
    'start': 0,
    'end': _heard * SampleTranscriber.wordGap.inMilliseconds / 1000,
  });

  @override
  void send(Object frame) {
    if (frame is! String) return;
    final type = (jsonDecode(frame) as Map)['type'];
    if (type == 'finalize' && !_finalizing && _fault == SampleFault.noWords) {
      _finalizing = true;
      _timers.add(
        _after(
          const Duration(milliseconds: 500),
          () => _say({'type': 'done', 'text': '', 'ms': 300}),
        ),
      );
    } else if (type == 'finalize' && !_finalizing) {
      _finalizing = true;
      _timers.add(
        _after(const Duration(milliseconds: 300), () {
          _settle();
          _timers.add(
            _after(
              const Duration(milliseconds: 200),
              () => _say({'type': 'done', 'text': _words.join(' '), 'ms': 300}),
            ),
          );
        }),
      );
    } else if (type == 'close') {
      close();
    }
  }

  @override
  void close() {
    for (final timer in _timers) {
      timer.cancel();
    }
    _timers.clear();
    unawaited(_frames.close());
  }
}

/// What goes wrong with a scripted sample take ([SampleTranscriber.faults]).
enum SampleFault {
  /// The voice is heard and no words come: "no words yet", then the second try's wait.
  noWords,

  /// A few words, then the connection drops: "live words paused", then offline at the stop.
  dropped,

  /// The stream fails and so does the batch: "couldn't transcribe".
  failed,
}
