import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/demo/sample_voice.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';

/// Sample mode's takes go through the stream path as real ones do (#5723), though its mic hands
/// over no audio: the stream's `done` brings the next phrase at the stop, sent once, with nothing
/// to the batch path.
void main() {
  // The controller watches the app's lifecycle: a take ends when the app is left.
  TestWidgetsFlutterBinding.ensureInitialized();
  test("a sample take's phrase comes in the stream's done at the stop, and is "
      'sent once, with no batch', () {
    fakeAsync((async) {
      final transcriber = SampleTranscriber(
        after: Timer.new,
        answering: () => false,
      );
      final language = ValueNotifier('en');
      var batch = 0;
      final voice = VoiceInputController(
        transcriber: (_, _, {required fallback, required cancel}) {
          batch++;
          return transcriber.transcribe();
        },
        recorder: SampleVoiceRecorder(
          every: (period, run) => Timer.periodic(period, (_) => run()),
        ),
        language: language,
        stream: transcriber.stream,
      );
      final delivered = <String>[];
      Future<bool> deliver(String text) async {
        delivered.add(text);
        return true;
      }

      for (final phrase in SampleTranscriber.phrases.take(2)) {
        unawaited(voice.startListening());
        async.elapse(const Duration(seconds: 2));
        expect(voice.status, VoiceInputStatus.listening);
        unawaited(voice.submit(deliver));
        async.elapse(SampleTranscriber.delay);
        expect(delivered.last, phrase);
      }
      expect(delivered, hasLength(2));
      expect(batch, 0);

      voice.dispose();
      language.dispose();
    });
  });
}
