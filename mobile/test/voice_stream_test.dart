import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_stream.dart';

import 'voice_fakes.dart';

/// The phone's streaming speech client against the backend's protocol (`voiceStreamWs.ts`): what it
/// sends, when, and what each way a stream can end becomes for the take (#5723, design §2 and §3).
void main() {
  late FakeVoiceStreamBackend backend;
  late int changes;

  setUp(() {
    backend = FakeVoiceStreamBackend();
    changes = 0;
  });

  VoiceStream open({String lang = 'vi'}) =>
      VoiceStream(backend.dial, lang: lang, onChange: () => changes++);

  Uint8List audio(int bytes) => Uint8List(bytes);

  test('dials the route with the token as its subprotocol, and holds audio '
      'until ready', () {
    fakeAsync((async) {
      backend.readyAtOnce = false;
      final stream = open();
      async.flushMicrotasks();
      final socket = backend.socket;
      expect(socket.url.queryParameters['lang'], 'vi');
      expect(socket.token, 'token-1');

      stream.push(audio(3200));
      socket.accept();
      async.flushMicrotasks();
      stream.push(audio(3200));
      async.flushMicrotasks();
      expect(socket.audio, isEmpty, reason: 'nothing before ready');

      socket.say({'type': 'ready'});
      async.flushMicrotasks();
      expect(socket.audioBytes, 6400);
      stream.push(audio(3200));
      expect(socket.audioBytes, 9600);
    });
  });

  test('the backend URL counts the phone as rest, at 16 kHz', () {
    final url = voiceStreamUrl(
      wsBaseUrl: 'wss://api.example',
      autonomousEnv: 'stag',
      lang: 'vi',
    );
    expect(url.path, '/api/voice-stream-ws');
    expect(url.queryParameters, {
      'lang': 'vi',
      'sr': '16000',
      'autonomousEnv': 'stag',
      'surface': 'rest',
    });
  });

  test(
    'a frame past 8 KB goes in pieces: the route refuses one past 16 KB',
    () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        stream.push(audio(20000));
        expect(backend.socket.audio.map((frame) => frame.length), [
          8192,
          8192,
          3616,
        ]);
      });
    },
  );

  test('partials: confirmed words settle, the newest stay open, and a whole '
      'done is the take', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      final socket = backend.socket;
      socket.partial('Sửa lối');
      async.flushMicrotasks();
      expect((stream.settled, stream.unsettled), ('', 'Sửa lối'));

      socket.partial('Sửa lỗi đăng nhập,', isFinal: true, end: 1.2);
      socket.partial('rồi chạy');
      async.flushMicrotasks();
      expect(stream.settled, 'Sửa lỗi đăng nhập,');
      expect(stream.unsettled, 'rồi chạy');
      expect(changes, 3);

      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(socket.said, ['finalize']);
      socket.done('Sửa lỗi đăng nhập, rồi chạy lại.');
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamDone>());
      expect(
        (end! as VoiceStreamDone).text,
        'Sửa lỗi đăng nhập, rồi chạy lại.',
      );
      expect(socket.closed, isTrue);
      final line = stream.measuresLine('done', const Duration(seconds: 2))!;
      expect(line, contains('partials=3 end=done take=2000ms lost=0'));
      expect(line, isNot(contains('Sửa')), reason: 'numbers only');
      expect(stream.measuresLine('done', Duration.zero), isNull);
    });
  });

  test('a 401 earns one forced refresh and one reconnect', () {
    fakeAsync((async) {
      backend.refusals.add(401);
      final stream = open();
      async.flushMicrotasks();
      expect(backend.sockets, hasLength(2));
      expect(backend.tokens.last.force, isTrue);
      expect(backend.tokens.last.failed, 'token-1');
      expect(backend.socket.token, 'fresh-token');

      backend.socket.partial('xin chào', isFinal: true, end: 0.8);
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      backend.socket.done('xin chào');
      async.flushMicrotasks();
      expect((end! as VoiceStreamDone).text, 'xin chào');
    });
  });

  test('a second 401 goes to the batch path', () {
    fakeAsync((async) {
      backend.refusals.addAll([401, 401]);
      final stream = open();
      async.flushMicrotasks();
      expect(backend.sockets, hasLength(2));
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamFailed>());
    });
  });

  test('a 429 is a final answer: rate limited, no batch', () {
    fakeAsync((async) {
      backend.refusals.add(429);
      final stream = open();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamRefused>());
      expect((end! as VoiceStreamRefused).daily, isFalse);
      expect(backend.sockets, hasLength(1));
    });
  });

  test('any other refused upgrade goes to the batch path', () {
    fakeAsync((async) {
      backend.refusals.add(503);
      final stream = open();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamFailed>());
    });
  });

  test("a spent day is a final answer, with when it comes back", () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      backend.socket.say({
        'type': 'error',
        'code': 'DAILY_VOICE_LIMIT_REACHED',
        'resetAt': '2026-12-20T00:00:00.000Z',
      });
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      final refused = end! as VoiceStreamRefused;
      expect(refused.daily, isTrue);
      expect(refused.resetAt, DateTime.utc(2026, 12, 20));
    });
  });

  test('any other error keeps the confirmed words and where they end', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      backend.socket
        ..partial('một hai', isFinal: true, end: 1.25)
        ..partial('ba')
        ..say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      final failed = end! as VoiceStreamFailed;
      expect(failed.confirmed, 'một hai');
      expect(failed.confirmedMs, 1250);
    });
  });

  test('a socket lost mid-take says so at once, and is not reopened', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      backend.socket.partial('một', isFinal: true, end: 0.5);
      async.flushMicrotasks();
      final before = changes;
      backend.socket.drop();
      async.flushMicrotasks();
      expect(stream.lost, isTrue);
      expect(changes, before + 1);
      expect(stream.measuresLine('batch', Duration.zero), endsWith('lost=1'));

      stream.push(audio(3200));
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(backend.sockets, hasLength(1));
      expect((end! as VoiceStreamFailed).confirmedMs, 500);
    });
  });

  test('an upgrade that never comes is given up after 3 s', () {
    fakeAsync((async) {
      backend.readyAtOnce = false;
      final stream = open();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.elapse(const Duration(milliseconds: 2400));
      expect(end, isNull);
      async.elapse(const Duration(milliseconds: 700));
      expect(end, isA<VoiceStreamFailed>());
      expect(backend.socket.closed, isTrue);
    });
  });

  test('a ready that never comes is given up after 4 s', () {
    fakeAsync((async) {
      backend.readyAtOnce = false;
      final stream = open();
      async.flushMicrotasks();
      backend.socket.accept();
      async.elapse(const Duration(milliseconds: 3900));
      expect(backend.socket.closed, isFalse);
      async.elapse(const Duration(milliseconds: 200));
      expect(backend.socket.closed, isTrue);
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamFailed>());
    });
  });

  test('a done that never comes is given up 2.5 s after finalize', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.elapse(const Duration(milliseconds: 2400));
      expect(end, isNull);
      async.elapse(const Duration(milliseconds: 200));
      expect(end, isA<VoiceStreamFailed>());
      expect(backend.socket.said, ['finalize', 'close']);
    });
  });

  test('a done marked partial is not trusted', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      backend.socket.done('half', partial: true);
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamFailed>());
    });
  });

  test('finishing before ready sends finalize behind the queued audio', () {
    fakeAsync((async) {
      backend.readyAtOnce = false;
      final stream = open();
      async.flushMicrotasks();
      stream.push(audio(3200));
      unawaited(stream.finish());
      backend.socket
        ..accept()
        ..say({'type': 'ready'});
      async.flushMicrotasks();
      expect(backend.socket.sent.first, isA<Uint8List>());
      expect(backend.socket.said, ['finalize']);
    });
  });

  test('a take called off while it finishes is answered, so nothing waits on '
      'it', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      stream.close();
      async.flushMicrotasks();
      expect(end, isA<VoiceStreamFailed>());
    });
  });

  test('a take called off tells the backend close', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      stream.close();
      expect(backend.socket.said, ['close']);
      expect(backend.socket.closed, isTrue);
    });
  });

  test('Japanese joins its words with no space', () {
    fakeAsync((async) {
      final stream = open(lang: 'ja');
      async.flushMicrotasks();
      backend.socket
        ..partial('こんにちは', isFinal: true, end: 1)
        ..partial('世界', isFinal: true, end: 2);
      async.flushMicrotasks();
      expect(stream.settled, 'こんにちは世界');
    });
  });

  group('over a real socket', () {
    late HttpServer server;
    late int status;

    setUp(() async {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) {
        request.response.statusCode = status;
        unawaited(request.response.close());
      });
    });

    tearDown(() => server.close(force: true));

    for (final refused in [401, 429, 503]) {
      test('an upgrade refused with $refused says its status', () async {
        status = refused;
        final socket = ioVoiceSocket(
          Uri.parse('ws://127.0.0.1:${server.port}/api/voice-stream-ws'),
          'token',
        );
        await expectLater(
          socket.ready,
          throwsA(
            isA<VoiceSocketRefused>().having(
              (error) => error.status,
              'status',
              refused,
            ),
          ),
        );
        socket.close();
      });
    }
  });
}
