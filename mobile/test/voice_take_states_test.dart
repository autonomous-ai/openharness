import 'dart:async';

import 'package:dio/dio.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_notice.dart';

import 'voice_fakes.dart';

/// What a take says while it runs, and what becomes of one that cannot be sent (#5723): the live
/// lines, the kept take and its Retry, Copy, Delete and Undo, and the takes ended from outside.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late FakeVoiceRecorder recorder;
  late FakeTranscriber batch;
  late FakeVoiceStreamBackend backend;
  late ValueNotifier<String> language;
  late VoiceInputController voice;
  late List<String> delivered;

  setUp(() {
    recorder = FakeVoiceRecorder();
    batch = FakeTranscriber();
    backend = FakeVoiceStreamBackend();
    language = ValueNotifier('vi');
    voice = VoiceInputController(
      transcriber: batch.call,
      recorder: recorder,
      language: language,
      stream: backend.dial,
    );
    delivered = [];
  });

  tearDown(() {
    voice.dispose();
    language.dispose();
  });

  Future<bool> deliver(String text) async {
    delivered.add(text);
    return true;
  }

  void start(FakeAsync async) {
    unawaited(voice.startListening());
    async.flushMicrotasks();
  }

  /// [ms] of audio, a tenth of a second at a time, as the microphone hands it over.
  void speak(FakeAsync async, int ms, {int amplitude = 9000, double? noise}) {
    for (var spoken = 0; spoken < ms; spoken += 100) {
      recorder.speak(100, amplitude: amplitude, noise: noise);
      async.elapse(const Duration(milliseconds: 100));
    }
  }

  final offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );

  group('while a take runs', () {
    test('a voice with no words is said at 3 s and at 6 s, timed from the '
        'last word, so it works mid-take', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2900);
        expect(voice.liveLine, isNull);
        speak(async, 200);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        speak(async, 3000);
        expect(voice.liveLine, VoiceNotice.noWordsKept);

        backend.socket.partial('một hai');
        async.flushMicrotasks();
        expect(voice.liveLine, isNull);

        // Mid-take: a word, then voice with nothing new.
        speak(async, 3100);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        voice.clear();
      });
    });

    test('in Japanese, written with no spaces, new words are text that '
        'grows', () {
      fakeAsync((async) {
        language.value = 'ja';
        start(async);
        speak(async, 2000);
        backend.socket.partial('こんにちは');
        async.flushMicrotasks();
        speak(async, 2000);
        backend.socket.partial('こんにちは世界');
        async.flushMicrotasks();
        speak(async, 2000);
        expect(voice.liveLine, isNull);
        speak(async, 1100);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        voice.clear();
      });
    });

    test('3 s under the silence peak is no sound from the mic, until a voice '
        'comes', () {
      fakeAsync((async) {
        start(async);
        speak(async, 3100, amplitude: 0);
        expect(voice.liveLine, VoiceNotice.noSound);
        speak(async, 100);
        expect(voice.liveLine, isNull);
        voice.clear();
      });
    });

    /// Room noise for [ms], a tenth of a second at a time, the line checked after each.
    void think(FakeAsync async, int ms, double dbfs) {
      for (var spent = 0; spent < ms; spent += 100) {
        recorder.room(100, dbfs);
        async.elapse(const Duration(milliseconds: 100));
        expect(voice.liveLine, isNull, reason: 'thinking at ${spent}ms');
      }
    }

    for (final (room, dbfs) in [('a quiet room', -60.0), ('a café', -40.0)]) {
      test('10 s of thinking in $room, from the start: no line, and still '
          'listening…', () {
        fakeAsync((async) {
          start(async);
          think(async, 10000, dbfs);
          expect(voice.heardVoice, isFalse);
          voice.clear();
        });
      });

      test('10 s of thinking in $room, mid-take: no line, and the words '
          'stay', () {
        fakeAsync((async) {
          start(async);
          for (var i = 0; i < 4; i++) {
            speak(async, 700, noise: dbfs);
            backend.socket.partial('một hai ba bốn'.substring(0, 3 + i * 3));
            async.flushMicrotasks();
          }
          think(async, 10000, dbfs);
          expect(voice.words.unsettled, isNotEmpty);
          voice.clear();
        });
      });
    }

    test('a fan before the first word: nothing within 5 s', () {
      fakeAsync((async) {
        start(async);
        think(async, 5000, -50);
        voice.clear();
      });
    });

    test('quiet speech in a quiet room, no words back: said by about 3 s', () {
      fakeAsync((async) {
        start(async);
        speak(async, 3100, amplitude: 500, noise: -60);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        expect(voice.heardVoice, isTrue);
        voice.clear();
      });
    });

    test('speech in a café, no words back: said at 3 s', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2900, noise: -40);
        expect(voice.liveLine, isNull);
        speak(async, 200, noise: -40);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        voice.clear();
      });
    });

    test('a take that goes silent after speech never says no sound', () {
      fakeAsync((async) {
        start(async);
        speak(async, 1000);
        for (var spent = 0; spent < 10000; spent += 100) {
          speak(async, 100, amplitude: 0);
          expect(voice.liveLine, isNot(VoiceNotice.noSound));
        }
        expect(voice.liveLine, isNull);
        voice.clear();
      });
    });

    test('a quiet room from the start is no dead mic', () {
      fakeAsync((async) {
        start(async);
        think(async, 5000, -70);
        voice.clear();
      });
    });

    test('at 48 kHz, 3 s of voice is 3 s of audio', () {
      fakeAsync((async) {
        recorder.rate = 48000;
        start(async);
        speak(async, 2900);
        expect(voice.liveLine, isNull);
        speak(async, 200);
        expect(voice.liveLine, VoiceNotice.noWordsYet);
        voice.clear();
      });
    });

    test('a quiet but live mic gets no "no sound" at the stop, and sends '
        'nothing', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2000, amplitude: 20);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.notice, isNot(VoiceNotice.noSound));
        expect(voice.notice, isNull);
        expect(delivered, isEmpty);
        expect(batch.calls, isEmpty);
      });
    });

    test('a mic dead from the start says so at the stop', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2000, amplitude: 0);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.notice, VoiceNotice.noSound);
      });
    });

    test('a socket lost mid-take says so at once', () {
      fakeAsync((async) {
        start(async);
        speak(async, 300);
        backend.socket.drop();
        async.flushMicrotasks();
        expect(voice.liveLine, VoiceNotice.livePaused);
        expect(voice.status, VoiceInputStatus.listening);
        voice.clear();
      });
    });
  });

  group('live words that never start', () {
    test('a sign-in that cannot be had: paused, at once', () {
      fakeAsync((async) {
        backend.tokenFails = true;
        start(async);
        expect(voice.liveLine, VoiceNotice.livePaused);
        voice.clear();
      });
    });

    test('an upgrade that never comes: paused once it is given up, with no '
        'buffer to say so', () {
      fakeAsync((async) {
        backend.readyAtOnce = false;
        start(async);
        var told = 0;
        voice.addListener(() => told++);
        async.elapse(const Duration(seconds: 3));
        expect(voice.liveLine, VoiceNotice.livePaused);
        expect(told, greaterThan(0), reason: 'the page is told');
        voice.clear();
      });
    });

    test('a ready that never comes: paused once it is given up', () {
      fakeAsync((async) {
        backend.neverReady = true;
        start(async);
        async.elapse(const Duration(seconds: 4));
        expect(voice.liveLine, VoiceNotice.livePaused);
        voice.clear();
      });
    });

    test('too many takes says so while the take runs, not paused', () {
      fakeAsync((async) {
        backend.refusals.add(429);
        start(async);
        expect(voice.liveLine, VoiceNotice.tooManyTakes);
        voice.clear();
      });
    });

    test('a spent day says when it comes back while the take runs', () {
      fakeAsync((async) {
        start(async);
        backend.socket.say({
          'type': 'error',
          'code': 'DAILY_VOICE_LIMIT_REACHED',
          'resetAt': DateTime(2026, 12, 20, 7).toUtc().toIso8601String(),
        });
        async.flushMicrotasks();
        expect(voice.liveLine, 'Voice limit reached · resets 07:00');
        voice.clear();
      });
    });
  });

  group('a take that cannot be sent is kept', () {
    test('offline: what was heard and the whole take kept, nothing sent; '
        'Retry sends its words once', () {
      fakeAsync((async) {
        start(async);
        speak(async, 300);
        backend.socket.partial('Sửa lỗi đăng nhập,', isFinal: true, end: 0.3);
        async.flushMicrotasks();
        backend.socket.drop();
        speak(async, 500);
        batch.error = offline;

        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        expect(delivered, isEmpty);
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        expect(voice.kept?.words, 'Sửa lỗi đăng nhập,');
        expect(voice.notice, VoiceNotice.offline);
        // The line stays while the take is kept.
        async.elapse(VoiceInputController.noticeLinger * 2);
        expect(voice.notice, VoiceNotice.offline);

        batch
          ..error = null
          ..replies.add('Sửa lỗi đăng nhập, rồi chạy lại các bài test.');
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();

        // The whole take, again: 0.8 s under a 44-byte header.
        expect(batch.calls.last.bytes, 44 + 800 * 32);
        expect(delivered, ['Sửa lỗi đăng nhập, rồi chạy lại các bài test.']);
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
      });
    });

    test("couldn't transcribe: kept; Delete takes it and its line away", () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
        batch.fails = true;
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        expect(voice.kept?.why, VoiceKeptWhy.failed);
        expect(voice.notice, VoiceNotice.notTranscribed);

        voice.deleteKept();
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
        expect(delivered, isEmpty);
      });
    });

    test('a Retry that fails again keeps the take for another', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.error = offline;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        expect(voice.status, VoiceInputStatus.idle);
        expect(delivered, isEmpty);
      });
    });

    test('too many takes keeps the take, with no batch', () {
      fakeAsync((async) {
        backend.refusals.add(429);
        start(async);
        speak(async, 500);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        expect(batch.calls, isEmpty);
        expect(voice.kept?.why, VoiceKeptWhy.refused);
        expect(voice.notice, VoiceNotice.tooManyTakes);
      });
    });

    test('a new take replaces the kept one', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.fails = true;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.kept, isNotNull);

        start(async);
        expect(voice.kept, isNull);
        voice.clear();
      });
    });

    test('signing out stops a Retry on its way: nothing sent, nothing kept '
        'again', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.error = offline;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.kept, isNotNull);

        batch.error = null;
        final answer = batch.pending = Completer<String>();
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(voice.retrying, isTrue);

        VoiceInputController.forgetKeptTakes();
        expect(batch.calls.last.cancel.isCancelled, isTrue);
        answer.complete('đã đăng xuất');
        async.flushMicrotasks();

        expect(delivered, isEmpty);
        expect(voice.kept, isNull);
        expect(voice.status, VoiceInputStatus.idle);
        expect(voice.transcript, isEmpty);
      });
    });

    test('signing out while a called-off take is still leaving the mic '
        'keeps nothing of it', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        final gate = recorder.stopGate = Completer<void>();
        voice.cancel();
        async.flushMicrotasks();

        VoiceInputController.forgetKeptTakes();
        gate.complete();
        async.flushMicrotasks();
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
      });
    });

    test('signing out during a transcription sends nothing', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        backend.socket.drop();
        final answer = batch.pending = Completer<String>();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        VoiceInputController.forgetKeptTakes();
        answer.complete('không gửi');
        async.flushMicrotasks();
        expect(delivered, isEmpty);
        expect(voice.kept, isNull);
        expect(voice.transcript, isEmpty);
      });
    });

    test('signing out forgets words held from a send that failed', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        backend.socket.partial('giữ lại', isFinal: true, end: 0.6);
        async.flushMicrotasks();
        unawaited(voice.submit((_) async => false));
        backend.socket.done('giữ lại');
        async.flushMicrotasks();
        expect(voice.transcript, 'giữ lại');

        VoiceInputController.forgetKeptTakes();
        expect(voice.transcript, isEmpty);
      });
    });

    test('signing out forgets every kept take', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.fails = true;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.kept, isNotNull);

        VoiceInputController.forgetKeptTakes();
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
      });
    });
  });

  group('called off', () {
    test('Undo brings the take back, and Send sends it once', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        backend.socket.partial('không', isFinal: true, end: 0.4);
        async.flushMicrotasks();

        voice.cancel();
        async.flushMicrotasks();
        expect(backend.socket.said, ['close']);
        expect(voice.undoable, isTrue);
        expect(voice.notice, VoiceNotice.cancelled);

        voice.undo();
        expect(voice.kept?.why, VoiceKeptWhy.back);
        expect(voice.kept?.words, 'không');
        expect(voice.notice, VoiceNotice.back);

        batch.replies.add('không gửi');
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(delivered, ['không gửi']);
        expect(voice.kept, isNull);
      });
    });

    test("Undo's window ends after 5 s, and the take goes with it", () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        voice.cancel();
        async.flushMicrotasks();
        expect(voice.undoable, isTrue);

        async.elapse(VoiceInputController.noticeLinger);
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
        expect(delivered, isEmpty);
      });
    });

    test('a take called off while it is heard again is kept for Undo', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        backend.socket.drop();
        batch.offersFallback = true;
        final first = batch.pending = Completer<String>();
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        // The first answer is empty; the second try is held open.
        batch.pending = Completer<String>();
        first.complete('');
        async.flushMicrotasks();
        expect(voice.tryingAgain, isTrue);

        voice.cancel();
        async.flushMicrotasks();
        expect(batch.calls.last.cancel.isCancelled, isTrue);
        expect(voice.undoable, isTrue);
        expect(delivered, isEmpty);
      });
    });
  });

  test('a Retry called off in its long wait keeps the take for Undo', () {
    fakeAsync((async) {
      start(async);
      speak(async, 500);
      batch.error = offline;
      backend.socket.drop();
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(voice.kept?.why, VoiceKeptWhy.offline);

      batch
        ..error = null
        ..offersFallback = true;
      final first = batch.pending = Completer<String>();
      unawaited(voice.retryKept(deliver));
      async.flushMicrotasks();
      batch.pending = Completer<String>();
      first.complete('');
      async.flushMicrotasks();
      expect(voice.tryingAgain, isTrue);

      voice.cancel();
      async.flushMicrotasks();
      expect(voice.undoable, isTrue);
      voice.undo();
      expect(voice.kept?.why, VoiceKeptWhy.back);
      expect(delivered, isEmpty);
    });
  });

  group('a cancel after an earlier take', () {
    /// Cancels the take now running and checks the mic stopped, and the kept take is this one's.
    void expectCancelStopsTheMic(FakeAsync async, {required int stopsBefore}) {
      speak(async, 700);
      voice.cancel();
      async.flushMicrotasks();
      expect(recorder.stops, stopsBefore + 1, reason: 'the mic is stopped');
      expect(recorder.recording, isFalse);
      expect(voice.undoable, isTrue);
      expect(voice.kept!.length, const Duration(milliseconds: 700));
    }

    test('a take cleared while its mic stops leaves nothing behind', () {
      fakeAsync((async) {
        start(async);
        speak(async, 400);
        recorder.stopGate = Completer<void>();
        final gate = recorder.stopGate!;
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        voice.clear();
        gate.complete();
        async.flushMicrotasks();

        start(async);
        expectCancelStopsTheMic(async, stopsBefore: 1);
      });
    });

    test('a silent take leaves nothing behind', () {
      fakeAsync((async) {
        start(async);
        speak(async, 400, amplitude: 0);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.notice, VoiceNotice.noSound);

        start(async);
        expectCancelStopsTheMic(async, stopsBefore: 1);
      });
    });

    test('a cancel while listening stops the mic, and nothing more is kept '
        'from it', () {
      fakeAsync((async) {
        start(async);
        expectCancelStopsTheMic(async, stopsBefore: 0);
        recorder.speak(500);
        async.elapse(const Duration(seconds: 3));
        expect(voice.kept!.length, const Duration(milliseconds: 700));
        expect(voice.liveLine, isNull);
      });
    });
  });

  group('a microphone whose stop throws is cancelled', () {
    test('on a cancel while it records', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        recorder.stopThrows = true;
        voice.cancel();
        async.flushMicrotasks();
        expect(recorder.cancels, 1);
        expect(voice.kept, isNull);
      });
    });

    test('at the stop of a take', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        recorder.stopThrows = true;
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(recorder.cancels, 1);
        expect(delivered, isEmpty);
      });
    });
  });

  test("an old take's stop that fails late leaves the new take's mic on", () {
    fakeAsync((async) {
      start(async);
      speak(async, 600);
      final gate = recorder.stopGate = Completer<void>();
      voice.cancel();
      async.flushMicrotasks();

      // A new take, while the old one is still leaving the mic.
      start(async);
      expect(voice.status, VoiceInputStatus.listening);
      recorder.stopThrows = true;
      gate.complete();
      async.flushMicrotasks();

      expect(recorder.cancels, 0);
      expect(recorder.recording, isTrue);
      final before = backend.socket.audioBytes;
      speak(async, 300);
      expect(backend.socket.audioBytes, before + 300 * 32);
      voice.clear();
    });
  });

  test("an old take's late error leaves a Retry's audio in hand", () {
    fakeAsync((async) {
      // A: its stop held, then dropped.
      start(async);
      speak(async, 400);
      final gate = recorder.stopGate = Completer<void>();
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      voice.clear();

      // B: offline, kept, and retried; its Retry held open.
      start(async);
      speak(async, 600);
      backend.socket.drop();
      batch.error = offline;
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(voice.kept?.why, VoiceKeptWhy.offline);
      batch.error = null;
      batch.pending = Completer<String>();
      unawaited(voice.retryKept(deliver));
      async.flushMicrotasks();
      expect(voice.retrying, isTrue);

      // A's stop fails, late.
      recorder.stopThrows = true;
      gate.complete();
      async.flushMicrotasks();

      // Called off now, the Retry still keeps B for Undo.
      voice.cancel();
      async.flushMicrotasks();
      expect(voice.undoable, isTrue);
      expect(voice.kept!.length, const Duration(milliseconds: 600));
    });
  });

  test('a partial revised shorter, then grown back, is no new word', () {
    fakeAsync((async) {
      start(async);
      speak(async, 500);
      backend.socket.partial('một hai ba');
      async.flushMicrotasks();
      speak(async, 2000);
      backend.socket.partial('một hai');
      async.flushMicrotasks();
      backend.socket.partial('một hai bà');
      async.flushMicrotasks();
      speak(async, 1100);
      expect(voice.liveLine, VoiceNotice.noWordsYet);
      voice.clear();
    });
  });

  group('ended from outside', () {
    void expectKeptAfterOutsideEnd() {
      expect(voice.status, VoiceInputStatus.idle);
      expect(voice.kept?.why, VoiceKeptWhy.interrupted);
      expect(voice.kept?.words, 'một hai');
      expect(voice.notice, VoiceNotice.interrupted);
      expect(recorder.stops, 1);
      expect(recorder.cancels, 0);
      expect(backend.socket.said, ['close']);
      expect(delivered, isEmpty);
    }

    void heardSomething(FakeAsync async) {
      start(async);
      speak(async, 500);
      backend.socket.partial('một hai', isFinal: true, end: 0.4);
      async.flushMicrotasks();
    }

    for (final state in [AppLifecycleState.hidden, AppLifecycleState.paused]) {
      test(
        'the app ${state.name}: a call, the background, the screen locked',
        () {
          fakeAsync((async) {
            heardSomething(async);
            voice.didChangeAppLifecycleState(state);
            async.flushMicrotasks();
            expectKeptAfterOutsideEnd();
          });
        },
      );
    }

    test('the system takes the microphone', () {
      fakeAsync((async) {
        heardSomething(async);
        recorder.interrupt();
        async.flushMicrotasks();
        expectKeptAfterOutsideEnd();
      });
    });

    test('the microphone stops delivering: a headset pulled out', () {
      fakeAsync((async) {
        heardSomething(async);
        async.elapse(VoiceInputController.stallAfter);
        async.flushMicrotasks();
        expectKeptAfterOutsideEnd();
      });
    });

    test('a pretend take is only dropped', () {
      fakeAsync((async) {
        unawaited(voice.startListening(pretend: () => 'fix it'));
        async.elapse(const Duration(seconds: 1));
        voice.didChangeAppLifecycleState(AppLifecycleState.paused);
        expect(voice.status, VoiceInputStatus.idle);
        expect(voice.kept, isNull);
        expect(delivered, isEmpty);
      });
    });
  });
}
