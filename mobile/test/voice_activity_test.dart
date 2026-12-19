import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_activity.dart';

/// The take's own voice test (#5734): what a phone's microphone hands over at the start of a take
/// must not teach it a floor under the room, and a person speaking fluently from the first frame
/// must not teach it a floor inside their speech.
void main() {
  /// Audio at 16 kHz mono, built a 20 ms frame at a time.
  final random = math.Random(5734);

  Uint8List frames(List<double> levels, {bool noise = false}) {
    final out = ByteData(levels.length * 640);
    for (var f = 0; f < levels.length; f++) {
      final db = levels[f];
      final amplitude = db <= -100 ? 0.0 : 32768 * math.pow(10, db / 20);
      for (var i = 0; i < 320; i++) {
        final value = noise
            ? (random.nextDouble() * 2 - 1) * amplitude * math.sqrt(3)
            : (i.isEven ? amplitude : -amplitude);
        out.setInt16(
          (f * 320 + i) * 2,
          value.round().clamp(-32768, 32767),
          Endian.little,
        );
      }
    }
    return out.buffer.asUint8List();
  }

  List<double> steady(int ms, double db) => List.filled(ms ~/ 20, db);

  /// Feeds [pcm] a tenth of a second at a time; the seconds at which the line was up.
  List<double> run(VoiceActivity voice, Uint8List pcm) {
    final shown = <double>[];
    for (var at = 0; at < pcm.length; at += 3200) {
      voice.add(
        Uint8List.sublistView(pcm, at, math.min(at + 3200, pcm.length)),
      );
      if (voice.noWordsYet) shown.add((at + 3200) / 32000);
    }
    return shown;
  }

  test('zeros as the mic opens, then a fan: nothing for 10 s', () {
    final voice = VoiceActivity();
    final shown = run(
      voice,
      Uint8List.fromList([
        ...frames(steady(300, -100)),
        ...frames(steady(10000, -50), noise: true),
      ]),
    );
    expect(shown, isEmpty);
    expect(voice.heardVoice, isFalse);
  });

  test('a fade-in as the mic opens, then a fan: nothing for 10 s', () {
    final voice = VoiceActivity();
    final fade = [for (var f = 0; f < 15; f++) -90.0 + 40 * f / 14];
    final shown = run(
      voice,
      Uint8List.fromList([
        ...frames(steady(100, -100)),
        ...frames(fade),
        ...frames(steady(10000, -50), noise: true),
      ]),
    );
    expect(shown, isEmpty);
    expect(voice.heardVoice, isFalse);
  });

  test('fluent speech from the first frame, no words back: said at about '
      '3 s', () {
    final voice = VoiceActivity();
    final shown = run(voice, frames(_viS2));
    expect(shown, isNotEmpty);
    expect(shown.first, inInclusiveRange(2.9, 3.3));
  });

  test('a café from the first frame: nothing for 10 s', () {
    final voice = VoiceActivity();
    expect(run(voice, frames(steady(10000, -40), noise: true)), isEmpty);
  });
}

/// The 20 ms frame levels, in dBFS, of a real Vietnamese clip spoken at a normal level with few
/// pauses (5.9 s, `vi_s2.wav`): the envelope of fluent speech, without the audio.
const List<double> _viS2 = [
  -28,
  -20,
  -12,
  -12,
  -13,
  -14,
  -14,
  -15,
  -15,
  -18,
  -33,
  -69,
  -44,
  -28,
  -27,
  -29,
  -15,
  -14,
  -14,
  -14,
  -15,
  -15,
  -18,
  -25,
  -37,
  -62,
  -83,
  -42,
  -24,
  -14,
  -14,
  -14,
  -15,
  -16,
  -16,
  -18,
  -16,
  -16,
  -16,
  -17,
  -17,
  -18,
  -18,
  -17,
  -15,
  -14,
  -14,
  -14,
  -15,
  -16,
  -17,
  -18,
  -17,
  -23,
  -34,
  -52,
  -86,
  -82,
  -32,
  -15,
  -13,
  -14,
  -14,
  -15,
  -15,
  -16,
  -17,
  -18,
  -20,
  -21,
  -22,
  -22,
  -15,
  -15,
  -14,
  -15,
  -15,
  -16,
  -16,
  -16,
  -19,
  -31,
  -53,
  -82,
  -82,
  -29,
  -16,
  -14,
  -14,
  -14,
  -15,
  -15,
  -15,
  -16,
  -17,
  -17,
  -17,
  -18,
  -18,
  -16,
  -15,
  -14,
  -14,
  -15,
  -16,
  -18,
  -22,
  -36,
  -62,
  -79,
  -85,
  -88,
  -89,
  -39,
  -25,
  -13,
  -13,
  -13,
  -14,
  -15,
  -15,
  -15,
  -17,
  -22,
  -36,
  -57,
  -84,
  -75,
  -34,
  -14,
  -14,
  -15,
  -16,
  -15,
  -15,
  -15,
  -15,
  -16,
  -16,
  -17,
  -19,
  -22,
  -20,
  -14,
  -15,
  -15,
  -16,
  -16,
  -16,
  -17,
  -17,
  -18,
  -18,
  -20,
  -23,
  -26,
  -18,
  -15,
  -15,
  -15,
  -16,
  -17,
  -19,
  -22,
  -24,
  -31,
  -52,
  -68,
  -57,
  -26,
  -18,
  -16,
  -15,
  -15,
  -15,
  -15,
  -16,
  -16,
  -18,
  -21,
  -22,
  -23,
  -20,
  -14,
  -14,
  -15,
  -16,
  -16,
  -17,
  -17,
  -17,
  -17,
  -17,
  -16,
  -15,
  -16,
  -16,
  -16,
  -16,
  -16,
  -17,
  -16,
  -16,
  -16,
  -18,
  -17,
  -18,
  -18,
  -18,
  -18,
  -18,
  -17,
  -16,
  -15,
  -16,
  -16,
  -16,
  -17,
  -18,
  -17,
  -17,
  -16,
  -16,
  -16,
  -15,
  -15,
  -15,
  -15,
  -15,
  -16,
  -16,
  -15,
  -16,
  -15,
  -15,
  -16,
  -16,
  -15,
  -15,
  -15,
  -14,
  -15,
  -15,
  -15,
  -15,
  -16,
  -16,
  -16,
  -17,
  -17,
  -19,
  -21,
  -22,
  -24,
  -25,
  -16,
  -14,
  -14,
  -16,
  -15,
  -15,
  -15,
  -16,
  -16,
  -16,
  -17,
  -17,
  -17,
  -16,
  -14,
  -14,
  -14,
  -14,
  -14,
  -15,
  -15,
  -16,
  -16,
  -17,
  -16,
  -18,
  -18,
  -22,
  -27,
  -35,
  -61,
  -75,
  -88,
  -89,
  -89,
  -89,
  -89,
  -89,
  -89,
];
