import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_stream.dart';

import 'voice_fakes.dart';

/// The phone's streaming speech client against the backend's protocol (`voiceStreamWs.ts`): what it
/// sends, when, and what each way a stream can end becomes for the take (#5723, design §2 and §3).
void main() {
  late FakeVoiceStreamBackend backend;
  setUp(() {
    backend = FakeVoiceStreamBackend();
  });

  VoiceStream open({String lang = 'vi'}) =>
      VoiceStream(backend.dial, lang: lang);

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

  test('partials, then a whole done: the done is the take', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      final socket = backend.socket;
      socket.partial('Sửa lối');
      socket.partial('Sửa lỗi đăng nhập,', isFinal: true, end: 1.2);
      socket.partial('rồi chạy');
      async.flushMicrotasks();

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
      expect(
        line,
        endsWith('partials=3 end=done take=2000ms lost=0 reopened=0'),
      );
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
      async.elapse(const Duration(minutes: 1));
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

  test('a socket lost mid-take is counted; a stop while it waits to open again '
      'has what is confirmed, at once', () {
    fakeAsync((async) {
      final stream = open();
      async.flushMicrotasks();
      backend.socket.partial('một', isFinal: true, end: 0.5);
      async.flushMicrotasks();
      backend.socket.drop();
      async.flushMicrotasks();
      expect(stream.lost, isTrue);
      expect(
        stream.measuresLine('batch', Duration.zero),
        endsWith('lost=1 reopened=0'),
      );

      stream.push(audio(3200));
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect((end! as VoiceStreamFailed).confirmed, 'một');
      expect((end! as VoiceStreamFailed).confirmedMs, 500);
      expect(async.pendingTimers, isEmpty);
      async.elapse(const Duration(minutes: 1));
      expect(backend.sockets, hasLength(1));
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

  test('Japanese joins its confirmed words with no space, and keeps the open '
      'ones out', () {
    fakeAsync((async) {
      final stream = open(lang: 'ja');
      async.flushMicrotasks();
      backend.socket
        ..partial('こんにちは', isFinal: true, end: 1)
        ..partial('世界', isFinal: true, end: 2)
        ..partial('です');
      async.flushMicrotasks();
      backend.socket.drop();
      async.flushMicrotasks();
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      expect((end! as VoiceStreamFailed).confirmed, 'こんにちは世界');
    });
  });

  group('opened again while the take is recorded', () {
    /// The take's audio between two moments: every four bytes say where in it they are, so one
    /// missing, or sent twice, shows.
    Uint8List spoken(int fromMs, int toMs) {
      final pcm = ByteData((toMs - fromMs) * 32);
      for (var at = 0; at < pcm.lengthInBytes; at += 4) {
        pcm.setUint32(at, fromMs * 32 + at);
      }
      return pcm.buffer.asUint8List();
    }

    /// Talks from one moment of the take to another, a tenth of a second at a time.
    void talk(FakeAsync async, VoiceStream stream, int fromMs, int toMs) {
      for (var at = fromMs; at < toMs; at += 100) {
        stream.push(spoken(at, at + 100));
        async.elapse(const Duration(milliseconds: 100));
      }
    }

    /// [socket] was sent the take from one moment to another: all of it, once, in order.
    void expectSent(FakeVoiceSocket socket, int fromMs, int toMs) {
      final sent = BytesBuilder();
      socket.audio.forEach(sent.add);
      expect(sent.length, (toMs - fromMs) * 32);
      expect(listEquals(sent.takeBytes(), spoken(fromMs, toMs)), isTrue);
      expect(
        socket.audio.every((frame) => frame.length <= VoiceStream.frameBytes),
        isTrue,
      );
    }

    /// Stops the take: its end, when it has one by now.
    VoiceStreamEnd? stop(FakeAsync async, VoiceStream stream) {
      VoiceStreamEnd? end;
      unawaited(stream.finish().then((value) => end = value));
      async.flushMicrotasks();
      return end;
    }

    void expectHeard(VoiceStreamEnd? end, String confirmed, int confirmedMs) {
      expect(end, isA<VoiceStreamFailed>());
      final heard = end! as VoiceStreamFailed;
      expect(heard.confirmed, confirmed);
      expect(heard.confirmedMs, confirmedMs);
    }

    const aSecond = Duration(seconds: 1);
    const aMinute = Duration(minutes: 1);

    test('lost at 10 s: a second later, from the end of the last confirmed '
        'word, with no byte missing or sent twice', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 10000);
        expectSent(backend.socket, 0, 10000);
        backend.socket
          ..partial('một hai', isFinal: true, end: 7.25)
          ..partial('ba')
          ..drop();
        async.flushMicrotasks();

        backend.readyAtOnce = false;
        talk(async, stream, 10000, 10900);
        expect(backend.sockets, hasLength(1));
        talk(async, stream, 10900, 11500);
        expect(backend.sockets, hasLength(2));
        expect(backend.socket.audio, isEmpty, reason: 'nothing before ready');

        backend.socket
          ..accept()
          ..say({'type': 'ready'});
        async.flushMicrotasks();
        expectSent(backend.socket, 7250, 11500);
        talk(async, stream, 11500, 13000);
        expectSent(backend.socket, 7250, 13000);
        stream.close();
      });
    });

    for (final (how, before, after)
        in <(String, void Function(), void Function(FakeAsync))>[
          ('the sign-in fails', () => backend.tokenFails = true, (_) {}),
          ('its upgrade is refused', () => backend.refusals.add(503), (_) {}),
          (
            'its upgrade never comes',
            () => backend.readyAtOnce = false,
            (async) => async.elapse(VoiceStream.openWait),
          ),
          (
            'its ready never comes',
            () => backend.neverReady = true,
            (async) => async.elapse(VoiceStream.readyWait),
          ),
          ('its socket closes', () {}, (_) => backend.socket.drop()),
          (
            'it says an error',
            () {},
            (_) => backend.socket.say({
              'type': 'error',
              'code': 'VOICE_QUOTA_UNAVAILABLE',
            }),
          ),
          (
            'it says what cannot be read',
            () {},
            (_) => backend.socket.sayRaw('{'),
          ),
          (
            'it is done before the stop',
            () {},
            (_) => backend.socket.done('một'),
          ),
        ]) {
      test('when $how', () {
        fakeAsync((async) {
          before();
          final stream = open();
          async.flushMicrotasks();
          after(async);
          async.flushMicrotasks();
          backend
            ..tokenFails = false
            ..neverReady = false
            ..readyAtOnce = true;

          final dialled = backend.sockets.length;
          async.elapse(const Duration(milliseconds: 999));
          expect(backend.sockets, hasLength(dialled));
          async.elapse(const Duration(milliseconds: 1));
          expect(backend.sockets, hasLength(dialled + 1));
          stream.push(spoken(0, 100));
          expectSent(backend.socket, 0, 100);
          stream.close();
        });
      });
    }

    test('when the dial throws', () {
      fakeAsync((async) {
        final dial = backend.dial;
        var dials = 0;
        final stream = VoiceStream((
          url: dial.url,
          token: dial.token,
          connect: (url, token) => dials++ == 0
              ? throw const SocketException('no route')
              : dial.connect(url, token),
        ), lang: 'vi');
        async.elapse(aSecond);
        expect(backend.sockets, hasLength(1));
        stream.close();
      });
    });

    test('lost before any word: the old socket closed first, then all the '
        'audio again', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 1500);
        final first = backend.socket;
        first.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
        async.flushMicrotasks();
        expect(first.said, ['close']);
        expect(first.closed, isTrue);
        expect(backend.sockets, hasLength(1));

        talk(async, stream, 1500, 3000);
        expect(backend.sockets, hasLength(2));
        expectSent(first, 0, 1500);
        expectSent(backend.socket, 0, 3000);
        stream.close();
      });
    });

    /// Two losses: `một` confirmed to 1 s, then `hai` half a second into the second stream. The
    /// third stream is live, 4.5 s into the take.
    VoiceStream lostTwice(FakeAsync async) {
      final stream = open();
      talk(async, stream, 0, 1500);
      backend.socket
        ..partial('một', isFinal: true, end: 1)
        ..drop();
      async.flushMicrotasks();
      talk(async, stream, 1500, 2500);
      expect(backend.sockets, hasLength(2));
      expectSent(backend.socket, 1000, 2500);

      backend.socket
        ..partial('hai', isFinal: true, end: 0.5)
        ..drop();
      async.flushMicrotasks();
      expect(stream.heard.confirmed, 'một hai');
      expect(stream.heard.confirmedMs, 1500);
      talk(async, stream, 2500, 4500);
      expect(backend.sockets, hasLength(3));
      expectSent(backend.socket, 1500, 4500);
      return stream;
    }

    test('twice, then a whole done: the words of all three, once', () {
      fakeAsync((async) {
        final stream = lostTwice(async);
        backend.socket.partial('ba', isFinal: true, end: 0.75);
        async.flushMicrotasks();
        expect(stream.heard.confirmed, 'một hai ba');
        expect(stream.heard.confirmedMs, 2250);

        expect(stop(async, stream), isNull);
        expect(backend.socket.said, ['finalize']);
        backend.socket.done('ba bốn');
        final end = stop(async, stream);
        expect(end, isA<VoiceStreamDone>());
        expect((end! as VoiceStreamDone).text, 'một hai ba bốn');
        expect(
          stream.measuresLine('done', aSecond),
          endsWith('lost=1 reopened=2'),
        );
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('twice, then a partial done: what all three confirmed, and where it '
        'ends in the take', () {
      fakeAsync((async) {
        final stream = lostTwice(async);
        backend.socket.partial('ba', isFinal: true, end: 0.75);
        expect(stop(async, stream), isNull);
        backend.socket.done('ba bốn', partial: true);
        expectHeard(stop(async, stream), 'một hai ba', 2250);
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('Japanese joins the words of two streams with no space', () {
      fakeAsync((async) {
        final stream = open(lang: 'ja');
        talk(async, stream, 0, 1000);
        backend.socket
          ..partial('こんにちは', isFinal: true, end: 1)
          ..drop();
        async.elapse(aSecond);
        expect(backend.sockets, hasLength(2));
        stop(async, stream);
        backend.socket.done('世界');
        final end = stop(async, stream);
        expect((end! as VoiceStreamDone).text, 'こんにちは世界');
      });
    });

    test('after 1, 2, 4, 8 and 8 s, and never a sixth time', () {
      fakeAsync((async) {
        backend.refusals.addAll(List.filled(7, 503));
        final stream = open();
        async.flushMicrotasks();
        expect(backend.sockets, hasLength(1));
        for (final (tries, seconds) in [1, 2, 4, 8, 8].indexed) {
          async.elapse(Duration(milliseconds: seconds * 1000 - 1));
          expect(backend.sockets, hasLength(tries + 1));
          async.elapse(const Duration(milliseconds: 1));
          expect(backend.sockets, hasLength(tries + 2));
        }
        expect(async.pendingTimers, isEmpty);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(6));
        expect(stream.lost, isFalse, reason: 'it never opened');
        expectHeard(stop(async, stream), '', 0);
      });
    });

    test('five times in the take, however well each opened', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        for (final seconds in [1, 2, 4, 8, 8]) {
          backend.socket.drop();
          async.elapse(Duration(seconds: seconds));
        }
        expect(backend.sockets, hasLength(6));
        backend.socket.drop();
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(6));
        expect(
          stream.measuresLine('batch', aMinute),
          endsWith('lost=1 reopened=5'),
        );
        expectHeard(stop(async, stream), '', 0);
      });
    });

    for (final (limit, daily, meet) in <(String, bool, void Function())>[
      ('a 429', false, () => backend.refusals.add(429)),
      ('a spent day', true, () => backend.neverReady = true),
    ]) {
      test('$limit then is not dialled again, and what is confirmed stays: the '
          'batch path says whether the rest still fits', () {
        fakeAsync((async) {
          final stream = open();
          async.flushMicrotasks();
          backend.socket.partial('một', isFinal: true, end: 0.5);
          async.flushMicrotasks();
          meet();
          backend.socket.drop();
          async.elapse(aSecond);
          expect(backend.sockets, hasLength(2));
          if (daily) {
            backend.socket.say({
              'type': 'error',
              'code': 'DAILY_VOICE_LIMIT_REACHED',
              'resetAt': '2026-12-20T00:00:00.000Z',
            });
          }
          async.elapse(aMinute);
          expect(backend.sockets, hasLength(2));
          expect(async.pendingTimers, isEmpty);
          expectHeard(stop(async, stream), 'một', 500);
        });
      });
    }

    test('a whole done without words then is not trusted: what is confirmed '
        'stays, and the rest is looked at again', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        backend.socket
          ..partial('một', isFinal: true, end: 0.5)
          ..drop();
        async.elapse(aSecond);
        stop(async, stream);
        backend.socket.done('');
        expectHeard(stop(async, stream), 'một', 500);
      });
    });

    test('a 401 then earns the one forced refresh of the take', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        backend.refusals.add(401);
        backend.socket.drop();
        async.elapse(aSecond);
        expect(backend.sockets, hasLength(3));
        expect(backend.tokens.last, (force: true, failed: 'token-2'));
        expect(backend.socket.token, 'fresh-token');

        // The next one is a plain sign-in, and its 401 is the last word.
        backend.refusals.add(401);
        backend.socket.drop();
        async.elapse(const Duration(seconds: 2));
        expect(backend.sockets, hasLength(4));
        expect(backend.tokens.last, (force: false, failed: null));
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(4));
        expect(async.pendingTimers, isEmpty);
        expectHeard(stop(async, stream), '', 0);
      });
    });

    test('what the old socket still says is not heard', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        backend.socket
          ..partial('một', isFinal: true, end: 1)
          ..say({'type': 'error', 'code': 'UPSTREAM_SLOW'})
          ..partial('trễ', isFinal: true, end: 9)
          ..say({'type': 'error', 'code': 'DAILY_VOICE_LIMIT_REACHED'})
          ..drop();
        async.elapse(aSecond);
        expect(backend.sockets, hasLength(2));
        expect(stream.heard.confirmed, 'một');
        expect(stream.heard.confirmedMs, 1000);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(2));
        stream.close();
      });
    });

    test('an upgrade given up on opens nothing when it comes late', () {
      fakeAsync((async) {
        backend.readyAtOnce = false;
        final stream = open();
        async.elapse(VoiceStream.openWait);
        final late = backend.socket;
        async.elapse(aSecond);
        expect(backend.sockets, hasLength(2));
        late.accept();
        async.flushMicrotasks();
        stream.push(spoken(0, 100));
        backend.socket
          ..accept()
          ..say({'type': 'ready'});
        async.flushMicrotasks();
        expect(late.audio, isEmpty);
        expectSent(backend.socket, 0, 100);
        stream.close();
      });
    });

    for (final fails in [false, true]) {
      test('a sign-in given up on is not used when it '
          '${fails ? 'fails' : 'comes'} late', () {
        fakeAsync((async) {
          final dial = backend.dial;
          final tokens = <Completer<String>>[];
          final stream = VoiceStream((
            url: dial.url,
            token: (_, _) {
              tokens.add(Completer<String>());
              return tokens.last.future;
            },
            connect: dial.connect,
          ), lang: 'vi');
          async.elapse(VoiceStream.openWait + aSecond);
          expect(tokens, hasLength(2));
          if (fails) {
            tokens.first.completeError(Exception('signed out'));
          } else {
            tokens.first.complete('late');
          }
          async.flushMicrotasks();
          expect(backend.sockets, isEmpty);
          tokens.last.complete('second');
          async.flushMicrotasks();
          expect(backend.sockets.single.token, 'second');
          stream.close();
          expect(async.pendingTimers, isEmpty);
        });
      });
    }

    test('up to 60 s with no word confirmed goes again', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 59000);
        backend.socket.drop();
        async.flushMicrotasks();
        talk(async, stream, 59000, 60000);
        expect(backend.sockets, hasLength(2));
        expectSent(backend.socket, 0, 60000);
        stream.close();
      });
    });

    test('past 60 s it is not dialled again: the upload takes the rest', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 59100);
        backend.socket.partial('một', isFinal: true, end: 0.05);
        async.flushMicrotasks();
        backend.socket.drop();
        async.flushMicrotasks();
        expect(async.pendingTimers, hasLength(1), reason: 'to open again');
        talk(async, stream, 59100, 60100);
        expect(async.pendingTimers, isEmpty);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(1));
        expectHeard(stop(async, stream), 'một', 50);
      });
    });

    test('past 60 s while it opens, it is given up', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 59000);
        backend.readyAtOnce = false;
        backend.socket.drop();
        async.flushMicrotasks();
        talk(async, stream, 59000, 60000);
        expect(backend.sockets, hasLength(2));
        expect(backend.socket.closed, isFalse);
        talk(async, stream, 60000, 60100);
        expect(backend.socket.closed, isTrue);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(2));
        stream.close();
      });
    });

    test('a long silence harms no healthy stream: a word after it is one to '
        'open again from', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 70000);
        expectSent(backend.socket, 0, 70000);
        expect(backend.socket.closed, isFalse);
        backend.socket
          ..partial('một', isFinal: true, end: 68)
          ..drop();
        async.flushMicrotasks();
        talk(async, stream, 70000, 71000);
        expect(backend.sockets, hasLength(2));
        expectSent(backend.socket, 68000, 71000);

        expect(stop(async, stream), isNull);
        backend.socket.done('hai');
        final end = stop(async, stream);
        expect((end! as VoiceStreamDone).text, 'một hai');
      });
    });

    test('a long silence, then the stop: finalized as ever', () {
      fakeAsync((async) {
        final stream = open();
        talk(async, stream, 0, 70000);
        expect(stop(async, stream), isNull);
        expect(backend.socket.said, ['finalize']);
        backend.socket.done('một');
        final end = stop(async, stream);
        expect((end! as VoiceStreamDone).text, 'một');
        expect(backend.sockets, hasLength(1));
      });
    });

    test(
      'the stop before it is ready again has what is confirmed, at once',
      () {
        fakeAsync((async) {
          final stream = open();
          talk(async, stream, 0, 1000);
          backend.readyAtOnce = false;
          backend.socket
            ..partial('một', isFinal: true, end: 0.5)
            ..drop();
          async.elapse(aSecond);
          expect(backend.sockets, hasLength(2));
          backend.socket.accept();
          async.flushMicrotasks();
          expectHeard(stop(async, stream), 'một', 500);
          expect(backend.socket.closed, isTrue);
          expect(async.pendingTimers, isEmpty);
        });
      },
    );

    test('never after the stop', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        expect(stop(async, stream), isNull);
        backend.socket.drop();
        async.flushMicrotasks();
        expectHeard(stop(async, stream), '', 0);
        expect(async.pendingTimers, isEmpty);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(1));
        expect(stream.lost, isFalse);
      });
    });

    test('a take called off meanwhile dials nothing, and leaves no timer', () {
      fakeAsync((async) {
        final stream = open();
        async.flushMicrotasks();
        backend.socket.drop();
        async.flushMicrotasks();
        expect(async.pendingTimers, hasLength(1), reason: 'to open again');
        stream.close();
        expect(async.pendingTimers, isEmpty);
        async.elapse(aMinute);
        expect(backend.sockets, hasLength(1));
      });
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

    test(
      'one given up on before its upgrade is closed once that comes',
      () async {
        final asked = Completer<HttpRequest>();
        final slow = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        addTearDown(() => slow.close(force: true));
        slow.listen(asked.complete);
        final socket = ioVoiceSocket(
          Uri.parse('ws://127.0.0.1:${slow.port}/api/voice-stream-ws'),
          'token',
        );
        final request = await asked.future;
        socket.close();
        final upgraded = await WebSocketTransformer.upgrade(
          request,
          protocolSelector: (protocols) => protocols.first,
        );
        await upgraded.drain<void>();
        expect(upgraded.readyState, isNot(WebSocket.open));
      },
    );
  });
}
