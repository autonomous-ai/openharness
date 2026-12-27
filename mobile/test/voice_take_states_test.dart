import 'dart:async';

import 'package:dio/dio.dart';
import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_action.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/phone/voice_notice.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// What becomes of a take that cannot be sent (#5723, #5803): the kept take, its Retry and its
/// Delete, a take called off, and the takes ended from outside. Nothing is said while a take runs.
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
  void speak(FakeAsync async, int ms, {int amplitude = 9000}) {
    for (var spoken = 0; spoken < ms; spoken += 100) {
      recorder.speak(100, amplitude: amplitude);
      async.elapse(const Duration(milliseconds: 100));
    }
  }

  final offline = DioException(
    requestOptions: RequestOptions(path: '/api/voice/stt'),
    type: DioExceptionType.connectionError,
  );

  group('at the stop', () {
    test('a quiet but live mic gets no "no sound", and sends nothing', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2000, amplitude: 20);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.notice, isNull);
        expect(delivered, isEmpty);
        expect(batch.calls, isEmpty);
      });
    });

    test('a mic dead from the start says so', () {
      fakeAsync((async) {
        start(async);
        speak(async, 2000, amplitude: 0);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        expect(voice.notice, VoiceNotice.noSound);
        expect(voice.kept, isNull);
      });
    });

    test('a socket lost mid-take says nothing while it records', () {
      fakeAsync((async) {
        start(async);
        speak(async, 300);
        backend.socket.drop();
        async.flushMicrotasks();
        expect(voice.notice, isNull);
        expect(voice.status, VoiceInputStatus.listening);
        voice.clear();
      });
    });
  });

  group('a take that cannot be sent is kept', () {
    test('offline: kept with its confirmed words, nothing sent; Retry sends '
        'the audio after them, and all its words once', () {
      fakeAsync((async) {
        start(async);
        speak(async, 300);
        backend.socket.partial('Sửa lỗi đăng nhập,', isFinal: true, end: 0.3);
        async.flushMicrotasks();
        backend.socket.drop();
        speak(async, 500);
        batch.error = offline;

        unawaited(voice.submit(deliver));
        async.elapse(allTries);

        expect(delivered, isEmpty);
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        expect(voice.notice, VoiceNotice.offline);
        // The line stays while the take is kept.
        async.elapse(VoiceInputController.noticeLinger * 2);
        expect(voice.notice, VoiceNotice.offline);

        batch
          ..error = null
          ..replies.add('rồi chạy lại các bài test.');
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();

        // 0.8 s spoken, the first 0.3 s confirmed.
        expect(batch.calls.last.bytes, 44 + 500 * 32);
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
        async.elapse(allTries);

        unawaited(voice.retryKept(deliver));
        async.elapse(allTries);
        expect(voice.kept?.why, VoiceKeptWhy.offline);
        expect(voice.status, VoiceInputStatus.idle);
        expect(delivered, isEmpty);
      });
    });

    test('a Retry that hears no words keeps nothing', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.error = offline;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.elapse(allTries);

        batch.error = null;
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(voice.kept, isNull);
        expect(voice.notice, VoiceNotice.nothingHeard);
        expect(delivered, isEmpty);
      });
    });

    test('too many takes keeps nothing, with no batch', () {
      fakeAsync((async) {
        backend.refusals.add(429);
        start(async);
        speak(async, 500);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();

        expect(batch.calls, isEmpty);
        expect(voice.kept, isNull);
        expect(voice.notice, VoiceNotice.tooManyTakes);
      });
    });

    test('no words after the second try keeps nothing', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        unawaited(voice.submit(deliver));
        async.flushMicrotasks();
        backend.socket.done('');
        async.flushMicrotasks();

        expect(batch.calls.single.fallback, isTrue);
        expect(voice.kept, isNull);
        expect(voice.notice, VoiceNotice.nothingHeard);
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
        async.elapse(allTries);
        expect(voice.kept, isNotNull);

        batch.error = null;
        final answer = batch.pending = Completer<String>();
        unawaited(voice.retryKept(deliver));
        async.flushMicrotasks();
        expect(voice.status, VoiceInputStatus.transcribing);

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

    test('signing out while an interrupted take is still leaving the mic '
        'keeps nothing of it', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        final gate = recorder.stopGate = Completer<void>();
        recorder.interrupt();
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
    test('while it records: the stream closed, nothing sent, nothing kept, '
        'no line', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        backend.socket.partial('không', isFinal: true, end: 0.4);
        async.flushMicrotasks();
        voice.clear();
        async.flushMicrotasks();
        expect(backend.socket.said, ['close']);
        expect(recorder.cancels, 1);
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
        async.elapse(VoiceInputController.noticeLinger);
        expect(delivered, isEmpty);
        expect(batch.calls, isEmpty);
      });
    });

    test('while it is heard again: nothing kept', () {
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

        voice.clear();
        async.flushMicrotasks();
        expect(batch.calls.last.cancel.isCancelled, isTrue);
        expect(voice.kept, isNull);
        expect(voice.notice, isNull);
        expect(delivered, isEmpty);
      });
    });

    test('a Retry in its long wait: nothing kept', () {
      fakeAsync((async) {
        start(async);
        speak(async, 500);
        batch.error = offline;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.elapse(allTries);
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

        voice.clear();
        async.flushMicrotasks();
        expect(voice.kept, isNull);
        expect(delivered, isEmpty);
      });
    });
  });

  group('an interruption after an earlier take', () {
    /// Interrupts the take now running and checks the mic stopped, and the kept take is this one's:
    /// its Retry sends 0.7 s of audio.
    void expectInterruptKeepsThisTake(
      FakeAsync async, {
      required int stopsBefore,
    }) {
      speak(async, 700);
      recorder.interrupt();
      async.flushMicrotasks();
      expect(recorder.stops, stopsBefore + 1, reason: 'the mic is stopped');
      expect(recorder.recording, isFalse);
      expect(voice.kept?.why, VoiceKeptWhy.interrupted);
      batch.fails = false;
      unawaited(voice.retryKept(deliver));
      async.flushMicrotasks();
      expect(batch.calls.last.bytes, 44 + 700 * 32);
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
        expectInterruptKeepsThisTake(async, stopsBefore: 1);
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
        expectInterruptKeepsThisTake(async, stopsBefore: 1);
      });
    });
  });

  group('a microphone whose stop throws is cancelled, and the take is said to '
      'be lost', () {
    test('on an interruption while it records', () {
      fakeAsync((async) {
        start(async);
        speak(async, 600);
        recorder.stopThrows = true;
        recorder.interrupt();
        async.flushMicrotasks();
        expect(recorder.cancels, 1);
        expect(voice.kept, isNull);
        expect(voice.notice, VoiceNotice.lost);
        expect(delivered, isEmpty);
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
        expect(voice.kept, isNull);
        expect(voice.notice, VoiceNotice.lost);
      });
    });
  });

  test("an old take's stop that fails late leaves the new take's mic on", () {
    fakeAsync((async) {
      start(async);
      speak(async, 600);
      final gate = recorder.stopGate = Completer<void>();
      recorder.interrupt();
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

  test("an old take's late error leaves a Retry to send its words, once", () {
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
      async.elapse(allTries);
      expect(voice.kept?.why, VoiceKeptWhy.offline);
      batch.error = null;
      final answer = batch.pending = Completer<String>();
      unawaited(voice.retryKept(deliver));
      async.flushMicrotasks();
      expect(voice.status, VoiceInputStatus.transcribing);

      // A's stop fails, late.
      recorder.stopThrows = true;
      gate.complete();
      async.flushMicrotasks();

      answer.complete('B');
      async.flushMicrotasks();
      expect(delivered, ['B']);
      expect(batch.calls.last.bytes, 44 + 600 * 32);
    });
  });

  group('a message that came back', () {
    test('is what the tap sends and the swipe down deletes, after a take kept '
        'or being recorded', () {
      fakeAsync((async) {
        final session =
            TerminalSession(
                machineId: 'm',
                agentId: 'a',
                agentName: 'a',
                engineId: 'claude',
                send: (_, _) async => true,
                sendBinary: (_) async => true,
              )
              ..status = TerminalSessionStatus.controlling
              ..streamId = 's';
        addTearDown(session.dispose);
        final said = <String>[];
        VoiceMicAction mic() =>
            voiceMicAction(voice, session, resend: () => said.add('again'));
        void swipe() =>
            voiceSwipeDown(voice, drop: () => said.add('deleted'))?.call();

        expect(mic().face, VoiceMicFace.retry);
        mic().onPressed!();
        swipe();
        expect(said, ['again', 'deleted']);

        // The take first: its own tap and swipe.
        start(async);
        expect(mic().face, VoiceMicFace.listening);
        speak(async, 500);
        batch.error = offline;
        backend.socket.drop();
        unawaited(voice.submit(deliver));
        async.elapse(allTries);
        expect(voice.kept, isNotNull);
        swipe();
        expect(voice.kept, isNull);
        expect(said, ['again', 'deleted']);

        // Nor under a mic still opening.
        final permission = recorder.pendingPermission = Completer<bool>();
        start(async);
        expect(mic().face, VoiceMicFace.starting);
        swipe();
        expect(said, ['again', 'deleted']);
        unawaited(voice.stopListening());
        permission.complete(true);
        async.flushMicrotasks();
        voice.clear();

        // Not into a terminal that takes no input.
        session.status = TerminalSessionStatus.takenOver;
        expect(mic().face, VoiceMicFace.retry);
        expect(mic().onPressed, isNull);

        // Chat's mic: there the text is in the box.
        expect(voiceMicAction(voice, session).face, VoiceMicFace.talk);
        expect(voiceSwipeDown(voice), isNull);
      });
    });
  });

  group('ended from outside', () {
    void expectKeptAfterOutsideEnd() {
      expect(voice.status, VoiceInputStatus.idle);
      expect(voice.kept?.why, VoiceKeptWhy.interrupted);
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
  });

  test('a send that fails after the sign-out leaves no line', () async {
    final voice = VoiceInputController(
      transcriber: FakeTranscriber().call,
      recorder: FakeVoiceRecorder(),
    );
    final answer = Completer<bool>();
    final sending = voice.submitText('run the tests', (_) => answer.future);
    VoiceInputController.forgetKeptTakes();
    answer.complete(false);
    await sending;
    expect(voice.notice, isNull);
    voice.dispose();
  });
}
