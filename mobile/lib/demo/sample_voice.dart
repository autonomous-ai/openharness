import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'package:harness_mobile/phone/voice_recorder.dart';
import 'package:harness_mobile/phone/voice_stream.dart';

/// A microphone that records nothing.
///
/// Sample mode has no speech service to send audio to, so there is no reason to open the real
/// microphone — or to ask for it. A take here is a moving meter and a few bytes; what it "said"
/// is [SampleTranscriber]'s to decide.
class SampleVoiceRecorder implements VoiceRecorder, VoiceLevelMeter {
  SampleVoiceRecorder({required this.every});

  /// Where the meter's clock comes from — the sample's, so leaving it stops the meter.
  final Timer Function(Duration period, void Function() run) every;

  final ValueNotifier<double> _level = ValueNotifier(0);
  final Random _random = Random(7);
  Timer? _meter;
  int _beats = 0;

  @override
  ValueListenable<double> get level => _level;

  @override
  Future<bool> allowed() async => true;

  /// Hands the take no buffers: nobody speaks, and the sample's stream hears none.
  @override
  Future<void> start(
    void Function(Uint8List pcm) onPcm, {
    VoidCallback? onInterrupted,
  }) async {
    _beats = 0;
    _meter?.cancel();
    _meter = every(const Duration(milliseconds: 90), () {
      _beats++;
      // Speech-shaped: a syllable's rise and fall, with some breath in it.
      final syllable = (sin(_beats * 0.9) + 1) / 2;
      _level.value = 0.15 + 0.6 * syllable * (0.6 + 0.4 * _random.nextDouble());
    });
  }

  @override
  Future<VoiceTake?> stop() async {
    _halt();
    final length = Duration(milliseconds: max(1200, _beats * 90));
    return (wav: Uint8List(44), length: length, peak: 12000);
  }

  @override
  Future<void> cancel() async => _halt();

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
/// Heard as a real take is: streamed ([stream]), its words in a whole `done` a moment after the
/// stop; [transcribe] is the batch path a kept take goes back through.
class SampleTranscriber {
  SampleTranscriber({required this.after, required this.answering});

  /// The sample's clock: [transcribe] and the stream answer a moment later, the way a real
  /// backend would.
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

  int _phrase = 0;
  int _answer = 0;

  /// How long a take takes to come back.
  static const delay = Duration(milliseconds: 700);

  Future<({String transcript, bool fallback})> transcribe() {
    final done = Completer<({String transcript, bool fallback})>();
    final words = _next();
    after(delay, () => done.complete((transcript: words, fallback: false)));
    return done.future;
  }

  String _next() => answering()
      ? answers[_answer++ % answers.length]
      : phrases[_phrase++ % phrases.length];

  /// Where the sample's takes stream: no backend, the next of its words said whole at `finalize`.
  late final VoiceStreamDial stream = (
    url: (lang) => Uri(
      scheme: 'wss',
      host: 'sample.invalid',
      path: '/api/voice-stream-ws',
      queryParameters: {'lang': lang},
    ),
    token: (_, _) async => '',
    connect: (_, _) => _SampleVoiceSocket(this),
  );
}

/// One sample take's socket: `ready` at once, and at `finalize` the take's words, whole, a moment
/// later. Its words are read at the stop, as [SampleTranscriber.transcribe] reads them.
class _SampleVoiceSocket implements VoiceSocket {
  _SampleVoiceSocket(this._transcriber) {
    _say({'type': 'ready', 'model': 'sample'});
  }

  final SampleTranscriber _transcriber;
  final StreamController<Object?> _frames = StreamController<Object?>();
  Timer? _done;

  @override
  Future<void> get ready async {}

  @override
  Stream<Object?> get frames => _frames.stream;

  void _say(Map<String, Object?> frame) {
    if (!_frames.isClosed) _frames.add(jsonEncode(frame));
  }

  @override
  void send(Object frame) {
    if (frame is! String) return;
    final type = (jsonDecode(frame) as Map)['type'];
    if (type == 'finalize' && _done == null) {
      final words = _transcriber._next();
      _done = _transcriber.after(
        SampleTranscriber.delay,
        () => _say({'type': 'done', 'text': words, 'ms': 300}),
      );
    } else if (type == 'close') {
      close();
    }
  }

  @override
  void close() {
    _done?.cancel();
    unawaited(_frames.close());
  }
}
