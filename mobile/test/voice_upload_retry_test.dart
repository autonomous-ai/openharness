import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart' show ApiClient;
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_notice.dart';
import 'package:harness_mobile/viewer/direct_auth_api.dart'
    show DirectAuthException;

import 'voice_fakes.dart';

/// A take whose upload fails is sent again by itself (#6297): when, for how long, what calls it
/// off, and what a take kept after it sends.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late FakeVoiceRecorder recorder;
  late FakeTranscriber batch;
  late FakeVoiceStreamBackend backend;
  late ValueNotifier<String> language;
  late VoiceInputController voice;
  late List<String> delivered;

  DioException failure(DioExceptionType type) => DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: type,
  );
  final offline = failure(DioExceptionType.connectionError);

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

  /// A second of speech, its first [confirmedMs] confirmed as [confirmed], then the stream lost.
  void speak(FakeAsync async, {String confirmed = '', int confirmedMs = 0}) {
    unawaited(voice.startListening());
    async.flushMicrotasks();
    recorder.speak(1000);
    if (confirmedMs > 0) {
      backend.socket.partial(confirmed, isFinal: true, end: confirmedMs / 1000);
    }
    async.flushMicrotasks();
    backend.socket.drop();
    async.flushMicrotasks();
  }

  /// A take whose first upload has just failed offline.
  void failOnce(FakeAsync async) {
    speak(async);
    batch.error = offline;
    unawaited(voice.submit(deliver));
    async.flushMicrotasks();
    expect(batch.calls, hasLength(1));
    expect(voice.tryingAgain, isTrue);
  }

  /// [ms] of audio as a WAV.
  int wav(int ms) => 44 + ms * 32;

  group('tried again by itself', () {
    test('after 2, 5 and 10 s, its line all along, then kept', () {
      fakeAsync((async) {
        failOnce(async);
        for (final (wait, calls) in [(2, 2), (5, 3), (10, 4)]) {
          async.elapse(Duration(seconds: wait, milliseconds: -1));
          expect(batch.calls, hasLength(calls - 1));
          expect(voice.tryingAgain, isTrue);
          async.elapse(const Duration(milliseconds: 1));
          expect(batch.calls, hasLength(calls));
        }
        expect(voice.status, VoiceInputStatus.idle);
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        async.elapse(const Duration(minutes: 5));
        expect(batch.calls, hasLength(4));
        expect(delivered, isEmpty);
      });
    });

    test('its line stays through an upload, and its words go once', () {
      fakeAsync((async) {
        failOnce(async);
        batch.error = null;
        final answer = batch.pending = Completer<String>();
        async.elapse(const Duration(seconds: 30));
        expect(batch.calls, hasLength(2));
        expect(voice.tryingAgain, isTrue);
        answer.complete('chạy lại các test');
        async.elapse(allTries);
        expect(delivered, ['chạy lại các test']);
        expect(batch.calls, hasLength(2));
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
      });
    });

    test("the second transcriber's call too", () {
      fakeAsync((async) {
        unawaited(voice.startListening());
        async.flushMicrotasks();
        recorder.speak(1000);
        batch.error = offline;
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        backend.socket.done('');
        async.flushMicrotasks();
        batch
          ..error = null
          ..replies.add('nghe được');
        async.elapse(const Duration(seconds: 2));
        expect(batch.calls.map((call) => call.fallback), [true, true]);
        expect(delivered, ['nghe được']);
      });
    });

    test("a tap's retry too", () {
      fakeAsync((async) {
        failOnce(async);
        async.elapse(allTries);
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(voice.tryingAgain, isTrue);
        batch
          ..error = null
          ..replies.add('xin chào');
        async.elapse(const Duration(seconds: 2));
        expect(delivered, ['xin chào']);
        expect(batch.calls, hasLength(6));
      });
    });
  });

  group('which failures', () {
    late FakeUploads uploads;

    /// A take through the app's own client, and what became of it once every try is over.
    void run(void Function() expectations) {
      fakeAsync((async) {
        final own = VoiceInputController(
          transcriber: uploads.transcribe,
          recorder: recorder,
          language: language,
        );
        unawaited(own.startListening());
        async.flushMicrotasks();
        recorder.speak(1000);
        unawaited(own.submit(deliver));
        async.elapse(const Duration(minutes: 1));
        voice.dispose();
        voice = own;
        expectations();
      });
    }

    setUp(() => uploads = FakeUploads());

    Never dropped() => throw const HttpException('Connection reset');

    for (final (name, answer) in <(String, ResponseBody Function(int))>[
      for (final status in [408, 500, 502, 503, 504]) ...[
        (
          '$status',
          (_) => FakeUploads.reply(status, FakeUploads.refusal('STT_FAILED')),
        ),
        (
          'a gateway page, $status',
          (_) => FakeUploads.reply(status, '<html>$status</html>'),
        ),
      ],
      ('a connection dropped', (_) => dropped()),
      for (final type in [
        DioExceptionType.connectionError,
        DioExceptionType.connectionTimeout,
        DioExceptionType.sendTimeout,
        DioExceptionType.receiveTimeout,
      ])
        (type.name, (_) => throw failure(type)),
    ]) {
      test('$name is tried again', () {
        uploads.answer = (upload) => upload == 0
            ? answer(0)
            : FakeUploads.reply(200, FakeUploads.words('xin chào'));
        run(() {
          expect(uploads.uploads, hasLength(2));
          expect(delivered, ['xin chào']);
        });
      });
    }

    for (final (name, status, body) in [
      ('400', 400, FakeUploads.refusal('BAD_REQUEST')),
      ('413', 413, FakeUploads.refusal('PAYLOAD_TOO_LARGE')),
      ('415', 415, FakeUploads.refusal('UNSUPPORTED_AUDIO')),
      ('a reply of another shape', 200, '<html>hello</html>'),
    ]) {
      test('$name is not: kept at once', () {
        uploads.answer = (_) => FakeUploads.reply(status, body);
        run(() {
          expect(uploads.uploads, hasLength(1));
          expect(voice.kept?.why, VoiceKeptWhy.failed);
          expect(voice.notice, 'Audio is kept · tap the mic to send');
        });
      });
    }

    test('a limit is not: nothing kept', () {
      uploads.answer = (_) =>
          FakeUploads.reply(429, FakeUploads.refusal('RATE_LIMITED'));
      run(() {
        expect(uploads.uploads, hasLength(1));
        expect(voice.kept, isNull);
        expect(delivered, isEmpty);
      });
    });

    const unreachable = DirectAuthException('offline', unreachable: true);

    test('a sign-in that reached nothing is, and its line says offline', () {
      uploads.tokens.fails = unreachable;
      run(() {
        expect(uploads.uploads, isEmpty);
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        expect(voice.notice, VoiceNotice.offline);
      });
    });

    test('a 401 whose refresh reached nothing is', () {
      uploads
        ..tokens.refreshFails = unreachable
        ..answer = (_) =>
            FakeUploads.reply(401, FakeUploads.refusal('INVALID_TOKEN'));
      run(() {
        expect(uploads.uploads, hasLength(4));
        expect(voice.kept?.why, VoiceKeptWhy.offline);
      });
    });

    test('a 401 whose second sending dropped is', () {
      uploads.answer = (upload) => switch (upload) {
        0 => FakeUploads.reply(401, FakeUploads.refusal('INVALID_TOKEN')),
        1 => dropped(),
        _ => FakeUploads.reply(200, FakeUploads.words('xin chào')),
      };
      run(() {
        expect(uploads.uploads, hasLength(3));
        expect(delivered, ['xin chào']);
      });
    });

    test('a 401 that stands is not', () {
      uploads.answer = (_) =>
          FakeUploads.reply(401, FakeUploads.refusal('INVALID_TOKEN'));
      run(() {
        // The bearer's own second sending, and no more.
        expect(uploads.uploads, hasLength(2));
        expect(voice.kept?.why, VoiceKeptWhy.failed);
      });
    });

    test('a sign-in that is gone is not', () {
      uploads.tokens.fails = const DirectAuthException('out', signedOut: true);
      run(() {
        expect(uploads.uploads, isEmpty);
        expect(voice.kept?.why, VoiceKeptWhy.failed);
      });
    });

    test(
      'out of time while moving is not, and says the connection is slow',
      () {
        // 32 chunks, each inside the stall: 6 minutes in all.
        uploads.pace = (_, _) =>
            Future<void>.delayed(const Duration(milliseconds: 11250));
        fakeAsync((async) {
          final own = VoiceInputController(
            transcriber: uploads.transcribe,
            recorder: recorder,
            language: language,
          );
          unawaited(own.startListening());
          async.flushMicrotasks();
          recorder.speak(1000);
          unawaited(own.submit(deliver));
          async.elapse(const Duration(minutes: 4, seconds: 29));
          expect(own.status, VoiceInputStatus.transcribing);
          async.elapse(const Duration(minutes: 1));
          expect(own.kept?.why.name, 'slow');
          expect(own.notice, 'Slow connection · tap the mic to send');
          expect(uploads.uploads, isEmpty);
          own.dispose();
        });
      },
    );
  });

  group('what calls it off', () {
    for (final (moment, uploading) in [
      ('a wait', false),
      ('an upload', true),
    ]) {
      void toThere(FakeAsync async) {
        failOnce(async);
        if (!uploading) return;
        batch
          ..error = null
          ..pending = Completer<String>();
        async.elapse(const Duration(seconds: 2));
        expect(batch.calls, hasLength(2));
      }

      void expectOver(FakeAsync async) {
        final calls = batch.calls.length;
        batch.error = null;
        batch.pending?.complete('không gửi');
        async.elapse(const Duration(minutes: 1));
        expect(batch.calls, hasLength(calls));
        expect(batch.calls.last.cancel.isCancelled, isTrue);
        expect(delivered, isEmpty);
        expect(voice.kept, isNull);
        expect(voice.status, VoiceInputStatus.idle);
        expect(voice.notice, isNull);
        expect(async.pendingTimers, isEmpty);
      }

      test('a swipe down during $moment', () {
        fakeAsync((async) {
          toThere(async);
          voice.clear();
          expectOver(async);
        });
      });

      test('signing out during $moment', () {
        fakeAsync((async) {
          toThere(async);
          VoiceInputController.forgetKeptTakes();
          expectOver(async);
        });
      });

      test(
        'the mic is busy during $moment: nothing starts a take or drops it',
        () {
          fakeAsync((async) {
            toThere(async);
            unawaited(voice.startListening());
            unawaited(voice.startHold(deliver));
            unawaited(voice.finishHold(deliver));
            unawaited(voice.stopListening());
            unawaited(voice.submit(deliver));
            unawaited(voice.submitText('một việc khác', deliver));
            unawaited(voice.retryKept(deliver));
            voice.deleteKept();
            async.flushMicrotasks();
            expect(recorder.starts, 1);
            expect(voice.tryingAgain, isTrue);
            expect(batch.calls, hasLength(uploading ? 2 : 1));

            batch
              ..error = null
              ..pending ??= Completer<String>()
              ..pending!.complete('xin chào');
            async.elapse(allTries);
            expect(delivered, ['xin chào']);
          });
        },
      );

      for (final state in [
        AppLifecycleState.hidden,
        AppLifecycleState.paused,
      ]) {
        test('not the app ${state.name} during $moment: sent once', () {
          fakeAsync((async) {
            toThere(async);
            voice.didChangeAppLifecycleState(state);
            async.flushMicrotasks();
            expect(voice.tryingAgain, isTrue);
            voice.didChangeAppLifecycleState(AppLifecycleState.resumed);
            batch
              ..error = null
              ..pending ??= Completer<String>()
              ..pending!.complete('xin chào');
            async.elapse(const Duration(minutes: 1));
            expect(delivered, ['xin chào']);
            expect(voice.kept, isNull);
          });
        });
      }

      test(
        'the keyboard during $moment keeps the take, and a tap sends it',
        () {
          fakeAsync((async) {
            toThere(async);
            final calls = batch.calls.length;
            String? typed;
            unawaited(voice.takeTranscript().then((text) => typed = text));
            async.elapse(const Duration(minutes: 1));
            expect(typed, isEmpty);
            expect(batch.calls, hasLength(calls));
            expect(voice.kept, isNotNull);
            expect(voice.notice, 'Audio is kept · tap the mic to send');

            batch
              ..error = null
              ..pending = null
              ..replies.add('xin chào');
            unawaited(voice.retryKept(deliver));
            async.flushMicrotasks();
            expect(delivered, ['xin chào']);
          });
        },
      );
    }

    for (final (moment, toThere) in <(String, void Function())>[
      ('the mic lets go', () => recorder.stopGate = Completer<void>()),
      ('its stream finishes', () {}),
      (
        'its first upload runs',
        () {
          backend.socket.drop();
          batch.pending = Completer<String>();
        },
      ),
    ]) {
      test('the keyboard while $moment keeps the take, with nothing sent, and '
          'a tap sends it', () {
        fakeAsync((async) {
          unawaited(voice.startListening());
          async.flushMicrotasks();
          recorder.speak(1000);
          toThere();
          final gate = recorder.stopGate;
          async.flushMicrotasks();
          unawaited(voice.submit(deliver));
          async.flushMicrotasks();
          expect(voice.status, VoiceInputStatus.transcribing);
          final calls = batch.calls.length;

          String? typed;
          unawaited(voice.takeTranscript().then((text) => typed = text));
          gate?.complete();
          async.flushMicrotasks();
          expect(typed, isEmpty);
          expect(voice.kept, isNotNull);
          async.elapse(const Duration(minutes: 1));
          expect(voice.kept, isNotNull);
          expect(batch.calls, hasLength(calls));
          expect(delivered, isEmpty);

          batch
            ..pending = null
            ..replies.add('xin chào');
          unawaited(voice.retryKept(deliver));
          async.flushMicrotasks();
          expect(delivered, ['xin chào']);
        });
      });
    }

    test('the keyboard, asked for while a take records, does not wait out the '
        'tries, and the take stays kept', () {
      fakeAsync((async) {
        speak(async);
        batch.error = offline;
        String? typed;
        unawaited(voice.takeTranscript().then((text) => typed = text));
        async.flushMicrotasks();
        expect(typed, isEmpty);
        expect(batch.calls, hasLength(1));
        expect(voice.kept?.why, VoiceKeptWhy.offline);
      });
    });
  });

  group('a take kept after its stream confirmed words', () {
    void failAll(FakeAsync async) {
      batch.error = offline;
      unawaited(voice.submit(deliver));
      async.elapse(allTries);
      expect(voice.kept, isNotNull);
      batch.error = null;
    }

    void tap(FakeAsync async) {
      unawaited(voice.retryKept(deliver));
      async.flushMicrotasks();
    }

    test('sends the audio after them, in its own language', () {
      fakeAsync((async) {
        speak(async, confirmed: 'một hai', confirmedMs: 400);
        failAll(async);
        language.value = 'en';
        batch.replies.add('ba bốn');
        tap(async);
        expect(batch.calls.last.bytes, wav(600));
        expect(batch.calls.last.lang, 'vi');
        expect(delivered, ['một hai ba bốn']);
      });
    });

    test('joins Japanese with no space', () {
      fakeAsync((async) {
        language.value = 'ja';
        speak(async, confirmed: 'テストを', confirmedMs: 400);
        failAll(async);
        batch.replies.add('もう一度');
        tap(async);
        expect(delivered, ['テストをもう一度']);
      });
    });

    test('holds them through a tap that fails', () {
      fakeAsync((async) {
        speak(async, confirmed: 'một hai', confirmedMs: 400);
        failAll(async);
        batch.error = offline;
        tap(async);
        async.elapse(allTries);
        batch
          ..error = null
          ..replies.add('ba bốn');
        tap(async);
        expect(batch.calls.last.bytes, wav(600));
        expect(delivered, ['một hai ba bốn']);
      });
    });

    test('ended from outside: the same', () {
      fakeAsync((async) {
        speak(async, confirmed: 'một hai', confirmedMs: 400);
        recorder.interrupt();
        async.flushMicrotasks();
        expect(voice.kept?.why, VoiceKeptWhy.interrupted);
        language.value = 'en';
        batch.replies.add('ba bốn');
        tap(async);
        expect(batch.calls.single.bytes, wav(600));
        expect(batch.calls.single.lang, 'vi');
        expect(delivered, ['một hai ba bốn']);
      });
    });

    test('nothing said after them: they are its words, with no upload', () {
      fakeAsync((async) {
        speak(async, confirmed: 'một hai', confirmedMs: 1000);
        recorder.interrupt();
        async.flushMicrotasks();
        tap(async);
        expect(batch.calls, isEmpty);
        expect(delivered, ['một hai']);
      });
    });

    test('a stream done with no words confirmed nothing: the whole take', () {
      fakeAsync((async) {
        unawaited(voice.startListening());
        async.flushMicrotasks();
        recorder.speak(1000);
        backend.socket.partial('ừm', isFinal: true, end: 0.4);
        async.flushMicrotasks();
        batch.error = offline;
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        backend.socket.done('');
        async.elapse(allTries);
        batch
          ..error = null
          ..replies.add('một hai ba bốn');
        tap(async);
        expect(batch.calls.last.bytes, wav(1000));
        expect(delivered, ['một hai ba bốn']);
      });
    });
  });

  group("the upload's own ends", () {
    late FakeUploads uploads;
    setUp(() => uploads = FakeUploads());

    /// 100 chunks of a take going up; what became of it lands in the record.
    ({List<Object> ended, CancelToken cancel}) send() {
      final run = (ended: <Object>[], cancel: CancelToken());
      unawaited(
        uploads
            .transcribe(
              Uint8List(100 * 1024 - 300),
              'vi',
              fallback: false,
              cancel: run.cancel,
            )
            .then(run.ended.add, onError: (Object e) => run.ended.add(e)),
      );
      return run;
    }

    Future<void> every(int ms) =>
        Future<void>.delayed(Duration(milliseconds: ms));

    /// Chunk after chunk each 100 ms, then no more.
    Future<void> stallsAt(int chunk, int at) =>
        chunk < at ? every(100) : Completer<void>().future;

    Matcher timeout() => isA<DioException>().having(
      (e) => e.type,
      'type',
      DioExceptionType.sendTimeout,
    );

    test('one that moves steadily for 4 minutes goes through', () {
      fakeAsync((async) {
        uploads.pace = (_, _) => every(2400);
        final run = send();
        async.elapse(const Duration(minutes: 4, seconds: 1));
        expect(run.ended.single, (
          transcript: 'chạy lại các test',
          fallback: false,
        ));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('one that goes in jumps, silent for 45 s, goes through', () {
      fakeAsync((async) {
        uploads.pace = (_, chunk) => every(chunk == 50 ? 45000 : 100);
        final run = send();
        async.elapse(const Duration(minutes: 1));
        expect(run.ended.single, (
          transcript: 'chạy lại các test',
          fallback: false,
        ));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('one that stalls ends in its time, as an error that passes', () {
      fakeAsync((async) {
        uploads.pace = (_, chunk) => stallsAt(chunk, 10);
        final run = send();
        async.elapse(ApiClient.uploadStall + const Duration(milliseconds: 900));
        expect(run.ended, isEmpty);
        async.elapse(const Duration(milliseconds: 200));
        expect(run.ended.single, timeout());
        expect(run.cancel.isCancelled, isFalse);
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('one whose last bytes never leave ends too', () {
      fakeAsync((async) {
        uploads.pace = (_, chunk) => stallsAt(chunk, 99);
        final run = send();
        async.elapse(
          ApiClient.uploadStall + const Duration(minutes: 2, seconds: 10),
        );
        expect(run.ended.single, timeout());
      });
    });

    test('one still moving after 4.5 minutes ends, and not as a stall', () {
      fakeAsync((async) {
        uploads.pace = (_, _) => every(3000);
        final run = send();
        async.elapse(const Duration(minutes: 4, seconds: 29));
        expect(run.ended, isEmpty);
        async.elapse(const Duration(seconds: 2));
        expect(run.ended.single, isNot(isA<DioException>()));
        expect(run.cancel.isCancelled, isFalse);
        async.elapse(const Duration(seconds: 3));
        expect(async.pendingTimers, isEmpty);
      });
    });

    test(
      'after a 401 the second sending has its own stall and 4.5 minutes',
      () {
        ResponseBody answer(int upload) => upload == 0
            ? FakeUploads.reply(401, FakeUploads.refusal('INVALID_TOKEN'))
            : FakeUploads.reply(200, FakeUploads.words('xin chào'));
        fakeAsync((async) {
          uploads
            ..answer = answer
            ..pace = (_, _) => every(2400);
          final run = send();
          async.elapse(const Duration(minutes: 8, seconds: 1));
          expect(run.ended.single, (transcript: 'xin chào', fallback: false));
          expect(async.pendingTimers, isEmpty);
        });
        uploads = FakeUploads();
        fakeAsync((async) {
          uploads
            ..answer = answer
            ..pace = (upload, chunk) =>
                upload == 0 ? every(100) : stallsAt(chunk, 10);
          final run = send();
          async.elapse(ApiClient.uploadStall + const Duration(seconds: 12));
          expect(run.ended.single, timeout());
        });
      },
    );

    test('an answer that takes its 2 minutes is no stall', () {
      fakeAsync((async) {
        uploads.answer = (_) async {
          await every(119000);
          return FakeUploads.reply(200, FakeUploads.words('xin chào'));
        };
        final run = send();
        async.elapse(const Duration(minutes: 2));
        expect(run.ended.single, (transcript: 'xin chào', fallback: false));
      });
    });

    test('called off by the caller, it ends as called off', () {
      fakeAsync((async) {
        uploads.pace = (_, _) => every(1000);
        final run = send();
        async.elapse(const Duration(seconds: 5));
        run.cancel.cancel();
        async.elapse(const Duration(seconds: 1));
        expect(
          run.ended.single,
          isA<DioException>().having(
            (e) => e.type,
            'type',
            DioExceptionType.cancel,
          ),
        );
        expect(async.pendingTimers, isEmpty);
      });
    });
  });
}
