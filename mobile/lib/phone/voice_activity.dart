import 'dart:math' as math;
import 'dart:typed_data';

/// Whether a take carries a voice that no words have come for, judged against the take itself
/// (#5734): the "no words yet" lines must not show for an ordinary pause in a noisy room.
///
/// The audio is read in 20 ms frames, each as its level in dBFS. Two levels are learnt from the
/// take as it runs, each a percentile over a fixed histogram of 1 dB buckets (bounded memory,
/// however long the take):
///  - the **noise floor**: the [floorPercentile] of every frame so far, known once [floorAfter] of
///    audio has come;
///  - the **speaking level**: the [speakingPercentile] of the frames in the [speakingSpan] before
///    each new text, once words have come.
///
/// A frame is voice when it is [aboveFloor] over the floor and at least [absoluteMinimum]; once
/// words have come, it must also be within [belowSpeaking] of the speaking level. A voice frame
/// carries over [hangover], across the short gaps inside speech. Where the floor and the speech
/// cannot be told apart, nothing is voice: a late line is better than a false one.
///
/// "No words yet" holds when, since the last new text, at least [windowFrames] (3 s) have passed
/// and [voicedNeeded] (2.4 s) of the last 3 s were voice; "audio is kept" when that still holds
/// at 6 s, with [keptVoicedNeeded] (4.8 s) of voice since the last new text.
class VoiceActivity {
  /// 20 ms of 16 kHz mono 16-bit.
  static const frameBytes = 640;

  static const floorPercentile = 0.10;
  static const floorAfter = 25; // frames: 0.5 s
  static const speakingPercentile = 0.80;
  static const speakingSpan = 75; // frames: 1.5 s
  static const speakingAfter = 25; // frames: 0.5 s of speaking known
  /// Above the floor, for a voice. Measured (#5734): quiet speech peaking at about 500 of 32,767
  /// in a quiet room (−60 dBFS) has most of its frames 8–12 dB over the room, so 12 missed it; 9
  /// still finds it, while 10 s of room noise from −60 to −35 dBFS, before or after words, never
  /// shows the line at 8 or 9. The higher of the two, as a false line is worse than a late one.
  static const aboveFloor = 9.0;

  /// Within this of the take's speaking level, once words have come.
  static const belowSpeaking = 10.0;

  /// The least a frame is for a voice, whatever the floor: where the floor is digital silence, a
  /// quiet room's noise (−60 dBFS, its frames within a dB or two of that) stays under it, and
  /// quiet speech (frames from −52 to −48 dBFS, measured) goes over it.
  static const absoluteMinimum = -54.0;

  static const hangover = 10; // frames: 200 ms
  static const windowFrames = 150; // 3 s
  static const voicedNeeded = 120; // 2.4 s
  static const keptFrames = 300; // 6 s
  static const keptVoicedNeeded = 240; // 4.8 s

  static const _lowest = -100;
  static const _buckets = 100;

  final List<int> _all = List.filled(_buckets, 0);
  int _allCount = 0;
  final List<int> _speaking = List.filled(_buckets, 0);
  int _speakingCount = 0;

  /// The levels of the last [speakingSpan] frames, and how many of them are not yet in the
  /// speaking histogram.
  final Float64List _recent = Float64List(speakingSpan);
  int _recentNext = 0;
  int _recentFresh = 0;

  /// Whether each of the last [windowFrames] frames since the last new text was voice.
  final Uint8List _window = Uint8List(windowFrames);
  int _sinceText = 0;
  int _windowVoiced = 0;
  int _voicedSinceText = 0;
  int _hang = 0;

  /// Bytes of a frame not yet complete.
  final Uint8List _carry = Uint8List(frameBytes);
  int _carried = 0;

  /// A frame of this take has been voice: the card reads `hearing you…`.
  bool get heardVoice => _heardVoice;
  bool _heardVoice = false;

  /// A voice for 3 s since the last new text.
  bool get noWordsYet =>
      _sinceText >= windowFrames && _windowVoiced >= voicedNeeded;

  /// The same at 6 s.
  bool get noWordsKept =>
      noWordsYet &&
      _sinceText >= keptFrames &&
      _voicedSinceText >= keptVoicedNeeded;

  /// The noise floor in dBFS, once known.
  double? get floor => _allCount < floorAfter
      ? null
      : _percentile(_all, _allCount, floorPercentile);

  /// The take's speaking level in dBFS, once words have come.
  double? get speakingLevel => _speakingCount < speakingAfter
      ? null
      : _percentile(_speaking, _speakingCount, speakingPercentile);

  /// The microphone's next buffer of 16-bit PCM.
  void add(Uint8List pcm) {
    var at = 0;
    if (_carried > 0) {
      final take = math.min(frameBytes - _carried, pcm.length);
      _carry.setRange(_carried, _carried + take, pcm);
      _carried += take;
      at = take;
      if (_carried < frameBytes) return;
      _frame(_carry);
      _carried = 0;
    }
    for (; at + frameBytes <= pcm.length; at += frameBytes) {
      _frame(Uint8List.sublistView(pcm, at, at + frameBytes));
    }
    if (at < pcm.length) {
      _carry.setRange(0, pcm.length - at, pcm, at);
      _carried = pcm.length - at;
    }
  }

  /// New text came: the frames just before it were speech, and the timer starts again.
  void heardText() {
    final fresh = math.min(_recentFresh, speakingSpan);
    for (var i = 1; i <= fresh; i++) {
      final level = _recent[(_recentNext - i) % speakingSpan];
      _speaking[_bucket(level)]++;
      _speakingCount++;
    }
    _recentFresh = 0;
    _window.fillRange(0, windowFrames, 0);
    _sinceText = 0;
    _windowVoiced = 0;
    _voicedSinceText = 0;
  }

  void _frame(Uint8List frame) {
    final level = _level(frame);
    final voice = _isVoice(level);
    _all[_bucket(level)]++;
    _allCount++;
    _recent[_recentNext] = level;
    _recentNext = (_recentNext + 1) % speakingSpan;
    _recentFresh++;
    if (voice) _heardVoice = true;
    final counted = voice || _hang > 0;
    _hang = voice ? hangover : math.max(0, _hang - 1);
    final slot = _sinceText % windowFrames;
    if (_sinceText >= windowFrames) _windowVoiced -= _window[slot];
    _window[slot] = counted ? 1 : 0;
    if (counted) {
      _windowVoiced++;
      _voicedSinceText++;
    }
    _sinceText++;
  }

  bool _isVoice(double level) {
    final floor = this.floor;
    if (floor == null) return false;
    var threshold = math.max(floor + aboveFloor, absoluteMinimum);
    final speaking = speakingLevel;
    if (speaking != null) {
      threshold = math.max(threshold, speaking - belowSpeaking);
    }
    return level >= threshold;
  }

  static double _level(Uint8List frame) {
    final data = ByteData.sublistView(frame);
    var sum = 0.0;
    final count = frame.length ~/ 2;
    for (var at = 0; at + 1 < frame.length; at += 2) {
      final sample = data.getInt16(at, Endian.little);
      sum += sample * sample;
    }
    final rms = math.sqrt(sum / count);
    if (rms < 1) return _lowest.toDouble();
    return math.max(_lowest.toDouble(), 20 * math.log(rms / 32768) / math.ln10);
  }

  static int _bucket(double level) =>
      (level - _lowest).floor().clamp(0, _buckets - 1);

  static double _percentile(List<int> histogram, int count, double p) {
    final rank = (p * count).ceil().clamp(1, count);
    var seen = 0;
    for (var bucket = 0; bucket < _buckets; bucket++) {
      seen += histogram[bucket];
      if (seen >= rank) return (_lowest + bucket).toDouble();
    }
    return 0;
  }
}
