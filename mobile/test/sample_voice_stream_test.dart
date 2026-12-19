import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/demo/sample_voice.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_notice.dart';

/// Sample mode's takes stream as real ones do (#5723): the design's Vietnamese sample arrives word
/// by word, the newest open and sometimes misheard, and the whole sentence is sent at the stop.
void main() {
  // The controller watches the app's lifecycle: a take ends when the app is left.
  TestWidgetsFlutterBinding.ensureInitialized();
  test('a Vietnamese sample take: listening, words arriving, settled, sent', () {
    fakeAsync((async) {
      final transcriber = SampleTranscriber(
        after: Timer.new,
        answering: () => false,
      );
      final language = ValueNotifier('vi');
      final voice = VoiceInputController(
        transcriber: (_, _, {required fallback, required cancel}) =>
            transcriber.transcribe(),
        recorder: SampleVoiceRecorder(
          every: (period, run) => Timer.periodic(period, (_) => run()),
        ),
        language: language,
        stream: transcriber.stream,
      );
      final delivered = <String>[];

      unawaited(voice.startListening());
      async.elapse(const Duration(milliseconds: 600));
      expect(voice.heardVoice, isFalse, reason: 'the room, before the voice');
      expect(voice.words, (settled: '', unsettled: ''));

      async.elapse(const Duration(milliseconds: 1500));
      expect(voice.heardVoice, isTrue);
      // The fourth word, as first heard.
      expect(voice.words, (settled: '', unsettled: 'Sửa lỗi đăng nhạp'));

      // The eighth word, `rồi`, at 150 + 1200 + 7 × 240 ms.
      async.elapse(const Duration(milliseconds: 1000));
      expect(voice.words, (
        settled: 'Sửa lỗi đăng nhập trên trang web,',
        unsettled: 'rồi',
      ));

      unawaited(
        voice.submit((text) async {
          delivered.add(text);
          return true;
        }),
      );
      async.elapse(const Duration(milliseconds: 600));
      expect(delivered, [SampleTranscriber.vietnamese.first]);

      // The next take is the long one: its older lines scroll away on the card.
      unawaited(voice.startListening());
      async.elapse(const Duration(seconds: 30));
      final words = '${voice.words.settled} ${voice.words.unsettled}'
          .trim()
          .split(' ');
      expect(
        words,
        hasLength(SampleTranscriber.vietnamese.last.split(' ').length),
      );

      voice.dispose();
      language.dispose();
    });
  });

  test('scripted faults: no words then the second try, a dropped stream '
      'then offline, and a failed take', () {
    fakeAsync((async) {
      final transcriber = SampleTranscriber(
        after: Timer.new,
        answering: () => false,
      );
      final language = ValueNotifier('en');
      final voice = VoiceInputController(
        transcriber: (_, _, {required fallback, required cancel}) =>
            transcriber.transcribe(fallback: fallback),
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

      SampleTranscriber.faults.addAll([
        SampleFault.noWords,
        SampleFault.dropped,
        SampleFault.failed,
      ]);
      addTearDown(SampleTranscriber.faults.clear);

      // No words: a voice, and nothing back.
      unawaited(voice.startListening());
      async.elapse(const Duration(milliseconds: 4500));
      expect(voice.liveLine, VoiceNotice.noWordsYet);
      unawaited(voice.submit(deliver));
      async.elapse(const Duration(seconds: 2));
      expect(voice.tryingAgain, isTrue);
      async.elapse(SampleTranscriber.secondTry);
      expect(delivered, hasLength(1));

      // Dropped: words, then paused; offline at the stop.
      unawaited(voice.startListening());
      async.elapse(const Duration(milliseconds: 3200));
      expect(voice.words.settled + voice.words.unsettled, isNotEmpty);
      expect(voice.liveLine, VoiceNotice.livePaused);
      unawaited(voice.submit(deliver));
      async.elapse(const Duration(seconds: 1));
      expect(voice.kept?.why, VoiceKeptWhy.offline);
      voice.deleteKept();

      // Failed: the stream and the batch both.
      unawaited(voice.startListening());
      async.elapse(const Duration(milliseconds: 2500));
      unawaited(voice.submit(deliver));
      async.elapse(const Duration(seconds: 1));
      expect(voice.kept?.why, VoiceKeptWhy.failed);
      expect(delivered, hasLength(1));

      voice.dispose();
      language.dispose();
    });
  });
}
