import 'dart:math' as math;
import 'dart:typed_data';

/// Whether a take carries a voice that no words have come for, judged against the take itself
/// (#5734): the "no words yet" lines must not show for someone thinking, in any room.
///
/// The audio is read in 20 ms frames, each as its level in dBFS. Two levels are learnt from the
/// take as it runs, in fixed histograms of 1 dB buckets (bounded memory, however long the take):
///
///  - the **noise floor**: the quietest stretch the take has had. Each half second of frames gives
///    its [floorPercentile]; the floor is the lowest of these that the next half second confirms
///    (the higher of each two in a row), so one short dip — a fade-in as the mic opens, a breath
///    between words — cannot drag it down, and long speech cannot raise it. Digital silence (under
///    [digitalSilence]) and the first [ignoredAtStart] frames, where a phone's mic hands over zeros
///    or a fade-in, are not the room and are left out.
///  - the **speaking level**: the [speakingPercentile] of the [speakingSpan] before each new text,
///    once words have come.
///
/// A frame is voice when it is [aboveFloor] over the floor and at least [absoluteMinimum]; once
/// words have come, it must also be within [belowSpeaking] of the speaking level. A voice frame
/// carries over [hangover], across the short gaps inside speech. Where the floor and the speech
/// cannot be told apart, nothing is voice: a late line is better than a false one.
///
/// "No words yet" holds when, since the last new text, at least [windowFrames] (3 s) have passed
/// and [voicedNeeded] (2.4 s) of the last 3 s are voice; "audio is kept" when that still holds at
/// 6 s, with [keptVoicedNeeded] (4.8 s) of voice since the last new text. Each time, the frames are
/// judged again against what the take has taught so far, so the line is not late by the time it
/// took to learn the floor.
class VoiceActivity {
  VoiceActivity({this.sampleRate = 16000, this.channels = 1})
    : frameBytes = sampleRate * channels * 2 ~/ 50 {
    _carry = Uint8List(frameBytes);
  }

  /// The format the microphone records in: a 20 ms frame is this many bytes.
  final int sampleRate;
  final int channels;
  final int frameBytes;

  static const floorPercentile = 0.10;
  static const block = 25; // frames: 0.5 s
  static const ignoredAtStart = 10; // frames: 200 ms
  static const digitalSilence = -90.0;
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

  /// The half second of frames being learnt from, and the low of the one before it.
  final List<int> _block = List.filled(_buckets, 0);
  int _blockCount = 0;
  double? _lastBlockLow;
  double? _floor;
  int _frames = 0;

  final List<int> _speaking = List.filled(_buckets, 0);
  int _speakingCount = 0;

  /// The levels of the frames since the last new text, the last [keptFrames] of them.
  final Float64List _levels = Float64List(keptFrames);
  int _sinceText = 0;

  bool _heardVoice = false;
  bool _noWordsYet = false;
  bool _noWordsKept = false;

  /// Bytes of a frame not yet complete.
  late final Uint8List _carry;
  int _carried = 0;

  /// A frame of this take has been voice: the card reads `hearing you…`.
  bool get heardVoice => _heardVoice;

  /// A voice for 3 s since the last new text.
  bool get noWordsYet => _noWordsYet;

  /// The same at 6 s.
  bool get noWordsKept => _noWordsKept;

  /// The noise floor in dBFS, once two half seconds of the room are known.
  double? get floor => _floor;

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
    final span = math.min(_sinceText, speakingSpan);
    for (var i = _sinceText - span; i < _sinceText; i++) {
      final level = _levels[i % keptFrames];
      if (level < digitalSilence) continue;
      _speaking[_bucket(level)]++;
      _speakingCount++;
    }
    _sinceText = 0;
    _noWordsYet = false;
    _noWordsKept = false;
  }

  void _frame(Uint8List frame) {
    final level = _level(frame);
    _frames++;
    if (_frames > ignoredAtStart && level >= digitalSilence) _learn(level);
    _levels[_sinceText % keptFrames] = level;
    _sinceText++;
    final threshold = _threshold();
    if (threshold == null) return;
    if (level >= threshold) _heardVoice = true;
    _noWordsYet =
        _sinceText >= windowFrames &&
        _voiced(windowFrames, threshold) >= voicedNeeded;
    _noWordsKept =
        _noWordsYet &&
        _sinceText >= keptFrames &&
        _voiced(keptFrames, threshold) >= keptVoicedNeeded;
  }

  void _learn(double level) {
    _block[_bucket(level)]++;
    if (++_blockCount < block) return;
    final low = _percentile(_block, _blockCount, floorPercentile);
    if (_lastBlockLow case final last?) {
      final confirmed = math.max(low, last);
      _floor = _floor == null ? confirmed : math.min(_floor!, confirmed);
    }
    _lastBlockLow = low;
    _block.fillRange(0, _buckets, 0);
    _blockCount = 0;
  }

  /// The least level a frame is voice at, or null while the room is not known.
  double? _threshold() {
    final floor = _floor;
    if (floor == null) return null;
    var threshold = math.max(floor + aboveFloor, absoluteMinimum);
    if (speakingLevel case final speaking?) {
      threshold = math.max(threshold, speaking - belowSpeaking);
    }
    return threshold;
  }

  /// The voice frames, with their hangover, among the last [count] since the last new text.
  int _voiced(int count, double threshold) {
    var voiced = 0;
    var hang = 0;
    for (var i = _sinceText - count; i < _sinceText; i++) {
      final voice = _levels[i % keptFrames] >= threshold;
      if (voice || hang > 0) voiced++;
      hang = voice ? hangover : math.max(0, hang - 1);
    }
    return voiced;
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
