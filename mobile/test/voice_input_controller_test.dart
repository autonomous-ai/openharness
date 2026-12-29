import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_notice.dart';

import 'voice_fakes.dart';

void main() {
  // The controller watches the app's lifecycle: a take ends when the app is left.
  TestWidgetsFlutterBinding.ensureInitialized();
  late FakeVoiceRecorder recorder;
  late FakeTranscriber backend;
  late ValueNotifier<String> language;
  late VoiceInputController voice;

  setUp(() {
    recorder = FakeVoiceRecorder();
    backend = FakeTranscriber();
    language = ValueNotifier('en');
    voice = VoiceInputController(
      transcriber: backend.call,
      recorder: recorder,
      language: language,
    );
  });

  tearDown(() {
    voice.dispose();
    language.dispose();
  });

  test('a take that reaches its limit ends there, its words kept for the '
      'next send', () {
    fakeAsync((async) {
      backend.replies.add('a long thought');
      unawaited(voice.startListening());
      async.flushMicrotasks();

      async.elapse(VoiceInputController.maxTake);
      async.flushMicrotasks();

      expect(recorder.stops, 1);
      expect(voice.status, VoiceInputStatus.idle);
      expect(voice.transcript, 'a long thought');
    });
  });

  test('at rest until the mic is pressed', () async {
    expect(voice.isIdle, isTrue);
    expect(recorder.starts, 0);

    await voice.startListening();

    expect(voice.status, VoiceInputStatus.listening);
    expect(recorder.recording, isTrue);
    expect(voice.isIdle, isFalse);
  });

  test('an empty take leaves the mic at rest again', () async {
    await voice.startListening();

    await voice.stopListening();

    expect(voice.isIdle, isTrue, reason: 'the take came back empty');
  });

  test('stopping sends the take to the backend and keeps its words', () async {
    backend.replies.add('fix the failing test');
    await voice.startListening();

    await voice.stopListening();

    expect(backend.calls.single.lang, 'en');
    expect(voice.transcript, 'fix the failing test');
    expect(voice.status, VoiceInputStatus.idle);
  });

  test(
    'the words wait for the backend: nothing shows mid-transcription',
    () async {
      backend.pending = Completer<String>();
      await voice.startListening();

      final stopping = voice.stopListening();
      await Future<void>.delayed(Duration.zero);
      expect(voice.status, VoiceInputStatus.transcribing);
      expect(voice.transcript, isEmpty);

      backend.pending!.complete('run the tests');
      await stopping;
      expect(voice.transcript, 'run the tests');
    },
  );

  test('a second take adds to what the first one heard', () async {
    backend.replies.addAll(['run the tests', 'then commit']);
    await voice.startListening();
    await voice.stopListening();

    await voice.startListening();
    await voice.stopListening();

    expect(voice.transcript, 'run the tests then commit');
  });

  test('a refused microphone says so, and the next press asks again', () async {
    recorder.permitted = false;
    await voice.startListening();

    expect(voice.status, VoiceInputStatus.unavailable);
    expect(voice.notice, VoiceNotice.unavailable);

    recorder.permitted = true;
    await voice.startListening();
    expect(voice.status, VoiceInputStatus.listening);
  });

  test('clearing while the permission prompt is up records nothing', () async {
    recorder.pendingPermission = Completer<bool>();
    final opening = voice.startListening();
    expect(voice.status, VoiceInputStatus.starting);

    voice.clear();
    recorder.pendingPermission!.complete(true);
    await opening;

    expect(recorder.starts, 0);
    expect(voice.status, VoiceInputStatus.idle);
  });

  test('a failed transcription says so and adds nothing', () async {
    backend.fails = true;
    await voice.startListening();

    await voice.stopListening();

    expect(voice.transcript, isEmpty);
    expect(voice.notice, VoiceNotice.notTranscribed);
  });

  test('an empty transcript comes back as a notice, not a message, and '
      'nothing is kept', () async {
    await voice.startListening();

    await voice.stopListening();

    expect(voice.transcript, isEmpty);
    expect(voice.notice, VoiceNotice.nothingHeard);
    expect(voice.kept, isNull);
  });

  test('a silent microphone is said so, and nothing is uploaded', () async {
    recorder.captured = (
      wav: Uint8List(44),
      length: const Duration(seconds: 3),
      peak: 0,
    );
    await voice.startListening();

    await voice.stopListening();

    expect(backend.calls, isEmpty);
    expect(voice.notice, VoiceNotice.noSound);
  });

  test('a take with no audio at all is said so too', () async {
    recorder.captured = null;
    await voice.startListening();

    await voice.stopListening();

    expect(backend.calls, isEmpty);
    expect(voice.notice, VoiceNotice.noSound);
  });

  group('an empty take the backend offers to hear again', () {
    setUp(() => backend.offersFallback = true);

    test('goes up once more to the second transcriber, and its words are sent '
        'once', () async {
      backend.replies.addAll(['', 'xin chào']);
      await voice.startListening();

      final delivered = <String>[];
      await voice.submit((text) async {
        delivered.add(text);
        return true;
      });

      expect(backend.calls.map((call) => call.fallback), [false, true]);
      expect(backend.calls.last.bytes, backend.calls.first.bytes);
      expect(delivered, ['xin chào']);
      expect(voice.notice, isNull);
    });

    test('empty again is nothing heard, and not tried a third time', () async {
      await voice.startListening();

      await voice.stopListening();

      expect(backend.calls, hasLength(2));
      expect(voice.transcript, isEmpty);
      expect(voice.notice, VoiceNotice.nothingHeard);
    });

    /// Stops the take with the first answer empty, and returns the second
    /// upload held open, the stop still waiting on it.
    Future<(Future<void>, Completer<String>)> heardAgain(
      Future<void> Function() end,
    ) async {
      final first = backend.pending = Completer<String>();
      await voice.startListening();
      final ending = end();
      await Future<void>.delayed(Duration.zero);
      final again = backend.pending = Completer<String>();
      first.complete('');
      await Future<void>.delayed(Duration.zero);
      expect(backend.calls.map((call) => call.fallback), [false, true]);
      expect(voice.status, VoiceInputStatus.transcribing);
      return (ending, again);
    }

    test('says it is trying again for as long as that runs, and stops when it '
        'answers', () {
      fakeAsync((async) {
        final first = backend.pending = Completer<String>();
        unawaited(voice.startListening());
        async.flushMicrotasks();
        unawaited(voice.stopListening());
        async.flushMicrotasks();
        expect(voice.notice, isNull);

        final again = backend.pending = Completer<String>();
        first.complete('');
        async.flushMicrotasks();
        expect(voice.notice, VoiceNotice.tryingAgain);

        // The second transcriber's whole deadline, well past [noticeLinger].
        async.elapse(const Duration(seconds: 90));
        expect(voice.status, VoiceInputStatus.transcribing);
        expect(voice.notice, VoiceNotice.tryingAgain);

        again.complete('ship it');
        async.flushMicrotasks();
        expect(voice.notice, isNull);
        expect(voice.transcript, 'ship it');
      });
    });

    test('a page left while it is heard again sends nothing, and nothing '
        'throws', () async {
      final delivered = <String>[];
      final (submitting, again) = await heardAgain(
        () => voice.submit((text) async {
          delivered.add(text);
          return true;
        }),
      );

      voice.dispose();
      expect(backend.calls.last.cancel.isCancelled, isTrue);
      again.complete('never mind');
      await submitting;
      expect(delivered, isEmpty);

      // A fresh one for tearDown to dispose: this one is gone with its page.
      voice = VoiceInputController(
        transcriber: backend.call,
        recorder: recorder,
        language: language,
      );
    });

    test('a second upload that fails is not transcribed', () async {
      final (stopping, again) = await heardAgain(voice.stopListening);

      again.completeError(Exception('HTTP 502'));
      await stopping;

      expect(voice.transcript, isEmpty);
      expect(voice.notice, VoiceNotice.notTranscribed);
    });

    test('a take dropped while it is heard again sends nothing', () async {
      final delivered = <String>[];
      final (submitting, again) = await heardAgain(
        () => voice.submit((text) async {
          delivered.add(text);
          return true;
        }),
      );

      voice.clear();
      expect(backend.calls.last.cancel.isCancelled, isTrue);
      again.complete('never mind');
      await submitting;

      expect(delivered, isEmpty);
      expect(voice.transcript, isEmpty);
      expect(voice.isIdle, isTrue);
      expect(voice.notice, isNull);
    });

    test('a silent take is still said so, and nothing is uploaded', () async {
      recorder.captured = (
        wav: Uint8List(44),
        length: const Duration(seconds: 3),
        peak: VoiceInputController.silencePeak - 1,
      );
      await voice.startListening();

      await voice.stopListening();

      expect(backend.calls, isEmpty);
      expect(voice.notice, VoiceNotice.noSound);
    });
  });

  test('an empty take the backend does not offer to hear again is nothing '
      'heard, after one upload', () async {
    await voice.startListening();

    await voice.stopListening();

    expect(backend.calls.single.fallback, isFalse);
    expect(voice.notice, VoiceNotice.nothingHeard);
  });

  test('send hands over everything heard and empties the transcript', () async {
    backend.replies.add('open a PR');
    await voice.startListening();
    await voice.stopListening();

    final delivered = <String>[];
    await voice.submit((text) async {
      delivered.add(text);
      return true;
    });

    expect(delivered, ['open a PR']);
    expect(voice.transcript, isEmpty);
  });

  test('send mid-sentence ends the take and sends it with the rest', () async {
    backend.replies.addAll(['open a PR', 'for this branch']);
    await voice.startListening();
    await voice.stopListening();
    await voice.startListening();

    final delivered = <String>[];
    await voice.submit((text) async {
      delivered.add(text);
      return true;
    });

    expect(recorder.stops, 2);
    expect(delivered, ['open a PR for this branch']);
  });

  test('a take that fails mid-send sends none of the message', () async {
    backend.replies.add('delete the');
    await voice.startListening();
    await voice.stopListening();
    await voice.startListening();
    backend.fails = true;

    var delivered = false;
    await voice.submit((_) async => delivered = true);

    expect(delivered, isFalse);
    expect(voice.transcript, 'delete the');
    expect(voice.notice, VoiceNotice.notTranscribed);
  });

  test('a send that fails keeps the words for another try', () async {
    backend.replies.add('deploy');
    await voice.startListening();
    await voice.stopListening();

    await voice.submit((_) async => false);

    expect(voice.transcript, 'deploy');
    expect(voice.notice, VoiceNotice.notSent);
    expect(voice.isSending, isFalse);
  });

  test(
    'the retry face, held again after a take fails, sends none of the message',
    () async {
      backend.replies.add('deploy');
      await voice.startListening();
      await voice.stopListening();
      await voice.submit((_) async => false);
      backend.fails = true;
      var delivered = false;

      await voice.startHold((_) async => delivered = true);
      await voice.finishHold((_) async => delivered = true);

      expect(delivered, isFalse, reason: 'what was just said is missing');
      expect(voice.transcript, 'deploy');
    },
  );

  test('clearing mid-transcription drops the words when they arrive', () async {
    backend.pending = Completer<String>();
    await voice.startListening();
    final stopping = voice.stopListening();
    await Future<void>.delayed(Duration.zero);

    voice.clear();
    expect(backend.calls.single.cancel.isCancelled, isTrue);
    backend.pending!.complete('never mind');
    await stopping;

    expect(voice.transcript, isEmpty);
    expect(voice.isIdle, isTrue);
    expect(voice.notice, isNull, reason: 'a call called off is no failure');
  });

  test('clearing while recording throws the recording away', () async {
    await voice.startListening();

    voice.clear();

    expect(recorder.cancels, 1);
    expect(backend.calls, isEmpty);
  });

  test(
    'handing over to the keyboard transcribes the take in progress',
    () async {
      backend.replies.addAll(['rename the', 'module']);
      await voice.startListening();
      await voice.stopListening();
      await voice.startListening();

      expect(await voice.takeTranscript(), 'rename the module');
      expect(voice.transcript, isEmpty);
    },
  );

  test('words the terminal cannot take are held, not handed over', () async {
    backend.replies.add('ship it');
    await voice.startListening();
    await voice.stopListening();

    expect(await voice.takeTranscript(canType: () => false), isEmpty);
    expect(voice.transcript, 'ship it');
    expect(await voice.takeTranscript(canType: () => true), 'ship it');
  });

  test('words already on their way are not handed to the keyboard', () async {
    backend.replies.add('ship it');
    await voice.startListening();
    await voice.stopListening();
    final delivery = Completer<bool>();
    final sending = voice.submit((_) => delivery.future);
    await Future<void>.delayed(Duration.zero);

    expect(await voice.takeTranscript(), isEmpty);

    delivery.complete(true);
    await sending;
  });

  test('a take is heard in the language chosen by the time it ends', () async {
    backend.replies.add('xin chào');
    await voice.startListening();

    language.value = 'vi';
    await voice.stopListening();

    expect(backend.calls.single.lang, 'vi');
  });
}
