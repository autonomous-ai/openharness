import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_notice.dart';

import 'voice_fakes.dart';

/// A take streamed while it is spoken, and the fallback order when the stream cannot give its words
/// (#5723, design §3): the words are sent once, whichever way they came.
void main() {
  // The controller watches the app's lifecycle: a take ends when the app is left.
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

  /// Starts a take and lets the socket open.
  void start(FakeAsync async) {
    unawaited(voice.startListening());
    async.flushMicrotasks();
  }

  test('the take streams while it is spoken, and the whole done is sent '
      'once, with no upload', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(1400);
      async.flushMicrotasks();
      expect(backend.socket.audioBytes, 1400 * 32);

      backend.socket
        ..partial('Sửa lối')
        ..partial('Sửa lỗi đăng nhập,', isFinal: true, end: 0.3)
        ..partial('rồi chạy');
      async.flushMicrotasks();

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(backend.socket.said, ['finalize']);
      backend.socket.done('Sửa lỗi đăng nhập, rồi chạy lại.');
      async.flushMicrotasks();

      expect(delivered, ['Sửa lỗi đăng nhập, rồi chạy lại.']);
      expect(batch.calls, isEmpty);
      expect(voice.transcript, isEmpty);
    });
  });

  test('a stream that fails keeps its confirmed words and sends only the '
      'audio after them to the batch path', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(1000);
      backend.socket.partial('một hai', isFinal: true, end: 0.25);
      async.flushMicrotasks();
      backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
      async.flushMicrotasks();
      recorder.speak(500);
      batch.replies.add('ba bốn');

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(batch.calls, hasLength(1));
      // 1.5 s spoken, the first 0.25 s confirmed: the rest, under a 44-byte header.
      expect(batch.calls.single.bytes, 44 + (1500 - 250) * 32);
      expect(batch.calls.single.fallback, isFalse);
      expect(delivered, ['một hai ba bốn']);
    });
  });

  /// A second spoken, `một hai` confirmed to 0.25 s, the stream lost, half a second more spoken, and
  /// the stream open again.
  void loseAndReopen(FakeAsync async) {
    start(async);
    recorder.speak(1000);
    backend.socket
      ..partial('một hai', isFinal: true, end: 0.25)
      ..drop();
    async.flushMicrotasks();
    recorder.speak(500);
    async.elapse(const Duration(seconds: 1));
    expect(backend.sockets, hasLength(2));
    expect(backend.socket.audioBytes, (1500 - 250) * 32);
  }

  test('a stream lost and opened again while the take is spoken: the words of '
      'both are sent once, with no upload', () {
    fakeAsync((async) {
      loseAndReopen(async);
      backend.socket.partial('ba', isFinal: true, end: 0.5);
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(backend.socket.said, ['finalize']);
      backend.socket.done('ba bốn');
      async.flushMicrotasks();

      expect(delivered, ['một hai ba bốn']);
      expect(batch.calls, isEmpty);
    });
  });

  test('a stream opened again that is done only in part: the audio after the '
      'last word either confirmed goes to the batch path', () {
    fakeAsync((async) {
      loseAndReopen(async);
      backend.socket.partial('ba', isFinal: true, end: 0.5);
      batch.replies.add('bốn năm');
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      backend.socket.done('ba bốn', partial: true);
      async.flushMicrotasks();

      // 1.5 s spoken; the second stream began at 0.25 s and confirmed half a second more.
      expect(batch.calls.single.bytes, 44 + (1500 - 750) * 32);
      expect(delivered, ['một hai ba bốn năm']);
    });
  });

  test('a spent day met by a stream opened again keeps the take: its words, '
      'and the rest by the batch path', () {
    fakeAsync((async) {
      loseAndReopen(async);
      backend.socket.say({
        'type': 'error',
        'code': 'DAILY_VOICE_LIMIT_REACHED',
      });
      batch.replies.add('ba bốn');
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(batch.calls.single.bytes, 44 + (1500 - 250) * 32);
      expect(delivered, ['một hai ba bốn']);
    });
  });

  test('signing out while a lost stream waits to open again dials nothing', () {
    fakeAsync((async) {
      loseAndReopen(async);
      backend.socket.drop();
      async.flushMicrotasks();

      VoiceInputController.forgetKeptTakes();
      expect(async.pendingTimers, isEmpty);
      async.elapse(const Duration(minutes: 1));
      expect(backend.sockets, hasLength(2));
      expect(batch.calls, isEmpty);
    });
  });

  test('an empty batch answer the backend offers again goes to the second '
      'transcriber, once', () {
    fakeAsync((async) {
      backend.refusals.add(503);
      start(async);
      recorder.speak(800);
      batch
        ..offersFallback = true
        ..replies.addAll(['', 'nghe được']);

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(batch.calls.map((call) => call.fallback), [false, true]);
      expect(delivered, ['nghe được']);
    });
  });

  test('a whole done with no words, for speech that was heard, sends the '
      'whole take to the second transcriber', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(2000);
      async.flushMicrotasks();
      batch.replies.add('xin chào');

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      backend.socket.done('');
      async.flushMicrotasks();

      expect(batch.calls, hasLength(1));
      expect(batch.calls.single.fallback, isTrue);
      expect(batch.calls.single.bytes, 44 + 2000 * 32);
      expect(delivered, ['xin chào']);
    });
  });

  test('a take whose confirmed words cover it all asks the batch path '
      'nothing', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(600);
      backend.socket.partial('xong', isFinal: true, end: 0.6);
      async.flushMicrotasks();
      backend.socket.drop();
      async.flushMicrotasks();

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(batch.calls, isEmpty);
      expect(delivered, ['xong']);
    });
  });

  test('too many takes is a final answer: no batch, nothing sent', () {
    fakeAsync((async) {
      backend.refusals.add(429);
      start(async);
      recorder.speak(800);

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(batch.calls, isEmpty);
      expect(delivered, isEmpty);
      expect(voice.notice, VoiceNotice.tooManyTakes);
    });
  });

  test("a spent day says when it comes back, and sends nothing", () {
    fakeAsync((async) {
      start(async);
      final reset = DateTime(2026, 12, 20, 7, 5);
      backend.socket.say({
        'type': 'error',
        'code': 'DAILY_VOICE_LIMIT_REACHED',
        'resetAt': reset.toUtc().toIso8601String(),
      });
      recorder.speak(800);
      async.flushMicrotasks();

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(batch.calls, isEmpty);
      expect(delivered, isEmpty);
      expect(voice.notice, 'Voice limit reached · resets 07:05');
      expect(voice.notice!.length, lessThanOrEqualTo(40));
    });
  });

  test('a take called off closes its stream, and sends nothing', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(800);
      backend.socket.partial('không gửi', isFinal: true, end: 0.5);
      async.flushMicrotasks();

      voice.clear();
      async.flushMicrotasks();

      expect(backend.socket.said, ['close']);
      expect(backend.socket.closed, isTrue);
      expect(batch.calls, isEmpty);
      expect(delivered, isEmpty);
    });
  });

  test('a take called off while its last words come sends nothing, and asks '
      'the batch path nothing', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(800);
      unawaited(voice.submit(deliver));
      async.flushMicrotasks();
      expect(backend.socket.said, ['finalize']);

      voice.clear();
      async.elapse(const Duration(seconds: 3));

      expect(batch.calls, isEmpty);
      expect(delivered, isEmpty);
      expect(voice.status, VoiceInputStatus.idle);
    });
  });

  test('a silent take closes its stream and says so', () {
    fakeAsync((async) {
      start(async);
      recorder.speak(800, amplitude: 0);
      async.flushMicrotasks();

      unawaited(voice.submit(deliver));
      async.flushMicrotasks();

      expect(backend.socket.said, ['close']);
      expect(batch.calls, isEmpty);
      expect(voice.notice, VoiceNotice.noSound);
    });
  });
}
