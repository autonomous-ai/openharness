// Where a sign-in page returns on this computer: its own redirect is caught
// once, on either loopback, and nothing else that calls the port is (#5661).
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/redirect_catcher.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';

import 'support/real_home_guard.dart';

final _v4 = InternetAddress.loopbackIPv4, _v6 = InternetAddress.loopbackIPv6;

/// A port free on both loopbacks.
Future<int> _freePort() async {
  while (true) {
    final first = await ServerSocket.bind(_v4, 0);
    try {
      await (await ServerSocket.bind(_v6, first.port, v6Only: true)).close();
      return first.port;
    } on SocketException {
      // Taken on the other one: another port.
    } finally {
      await first.close();
    }
  }
}

Uri _page(
  int port, {
  String query = 'state=the-state',
  String? redirect,
}) => Uri.parse(
  'https://sign-in.example.invalid/oauth/authorize?client_id=made-up'
  '&redirect_uri=${Uri.encodeQueryComponent(redirect ?? 'http://localhost:$port/callback')}'
  '${query.isEmpty ? '' : '&$query'}',
);

/// What [port] answers to [request], whole, once it has hung up.
Future<String> _send(
  int port,
  String request, {
  InternetAddress? address,
}) async {
  final socket = await Socket.connect(address ?? _v4, port);
  // It may hang up while a request it will not read is still going.
  unawaited(socket.done.then((_) {}, onError: (_) {}));
  socket.write(request);
  final answer = BytesBuilder();
  try {
    await socket.forEach(answer.add);
  } on SocketException {
    // Hung up on: what came before it is the answer.
  }
  socket.destroy();
  return latin1.decode(answer.takeBytes());
}

String _get(String target, {String method = 'GET'}) =>
    '$method $target HTTP/1.1\r\nHost: localhost\r\n\r\n';

const _right = '/callback?code=made-up-code&state=the-state';

Future<bool> _isFree(InternetAddress address, int port) async {
  try {
    await (await ServerSocket.bind(
      address,
      port,
      v6Only: address == _v6,
    )).close();
    return true;
  } on SocketException {
    return false;
  }
}

/// A computer with no IPv6, whose loopback is not there to bind. A [RealHomeGuard], so the real
/// home stays guarded in its zone.
final class _NoIpv6 extends RealHomeGuard {
  final asked = <String>[];

  @override
  Future<ServerSocket> serverSocketBind(
    address,
    int port, {
    int backlog = 0,
    bool v6Only = false,
    bool shared = false,
  }) {
    asked.add((address as InternetAddress).address);
    if (address.type == InternetAddressType.IPv6) {
      final code = Platform.isWindows
          ? 10049
          : Platform.isMacOS
          ? 49
          : 99;
      throw SocketException(
        'Failed to create server socket',
        osError: OSError('Can\'t assign requested address', code),
      );
    }
    return super.serverSocketBind(
      address,
      port,
      backlog: backlog,
      v6Only: v6Only,
      shared: shared,
    );
  }
}

/// Does [then] at the first line logged.
class _OnLine implements AppLog {
  _OnLine(this.then);

  void Function()? then;

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) {
    final act = then;
    then = null;
    act?.call();
  }
}

void main() {
  Future<RedirectCatcher> listening(Uri page) async {
    final catcher = await RedirectCatcher.listen(page);
    addTearDown(() => catcher?.close());
    return catcher!;
  }

  for (final (name, address) in [('127.0.0.1', _v4), ('::1', _v6)]) {
    test(
      'the redirect is caught on $name, whole, and both ports close',
      () async {
        final port = await _freePort();
        final catcher = await listening(_page(port));

        final answer = await _send(port, _get(_right), address: address);

        expect(await catcher.caught, 'http://localhost:$port$_right');
        expect(answer, startsWith('HTTP/1.1 200 '));
        expect(answer, contains('Signed in.'));
        expect(answer, contains('Return to Tim to finish.'));
        expect(answer.toLowerCase(), contains('cache-control: no-store'));
        // The page's own address has the code, and is told to nobody.
        expect(answer.toLowerCase(), contains('referrer-policy: no-referrer'));
        expect(answer, isNot(contains('made-up-code')));
        expect(answer, isNot(contains('the-state')));
        expect(await _isFree(_v4, port), isTrue);
        expect(await _isFree(_v6, port), isTrue);
      },
    );
  }

  test('a page that returns to 127.0.0.1 is caught by that name', () async {
    final port = await _freePort();
    final catcher = await listening(
      _page(port, redirect: 'http://127.0.0.1:$port/auth/callback'),
    );
    const target = '/auth/callback?state=the-state&code=a%2Fb+c%3D';
    await _send(port, _get(target));
    expect(await catcher.caught, 'http://127.0.0.1:$port$target');
  });

  test('anything else is 404, and the right one after it is caught', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    final others = {
      'another state': _get('/callback?code=x&state=another'),
      'the state in another case': _get('/callback?code=x&state=The-State'),
      'two states': _get('/callback?code=x&state=the-state&state=the-state'),
      'one right, one not': _get('/callback?state=other&state=the-state'),
      'none': _get('/callback?code=x'),
      'no query': _get('/callback'),
      'another path': _get('/favicon.ico?state=the-state'),
      'a longer path': _get('/callback/?code=x&state=the-state'),
      'a whole address': _get('http://localhost:$port$_right'),
      'a fragment': _get('$_right#more'),
      'a query not in UTF-8': _get('$_right&more=%ff'),
      'HEAD': _get(_right, method: 'HEAD'),
      'OPTIONS': _get(_right, method: 'OPTIONS'),
      'POST':
          'POST $_right HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\n\r\nbody',
      'not HTTP': 'the-state\r\n\r\n',
    };
    for (final MapEntry(key: name, value: request) in others.entries) {
      final answer = await _send(port, request);
      expect(answer, startsWith('HTTP/1.1 404 '), reason: name);
      expect(answer, isNot(contains('Signed in')), reason: name);
    }

    expect(await _send(port, _get(_right)), contains('Signed in.'));
    expect(await catcher.caught, 'http://localhost:$port$_right');
  });

  test(
    'a page whose return is not one of its own here is not waited for',
    () async {
      final port = await _freePort();
      for (final page in [
        _page(port, query: ''),
        _page(port, query: 'state='),
        _page(port, query: 'state=one&state=two'),
        _page(port, query: 'state=%ff'),
        _page(
          port,
          query: 'state=s&redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fx',
        ),
        _page(port, redirect: 'https://localhost:$port/callback'),
        _page(port, redirect: 'http://example.invalid:$port/callback'),
        _page(
          port,
          redirect: 'http://localhost.example.invalid:$port/callback',
        ),
        _page(port, redirect: 'http://me@localhost:$port/callback'),
        _page(port, redirect: 'http://localhost/callback'),
        _page(port, redirect: 'http://localhost:0/callback'),
        _page(port, redirect: 'http://localhost:$port'),
        _page(port, redirect: 'http://localhost:$port/callback?more=1'),
        _page(port, redirect: 'http://localhost:$port/callback#more'),
        _page(
          port,
          redirect: 'https://code.example.invalid/oauth/code/callback',
        ),
        Uri.parse('https://sign-in.example.invalid/codex/device'),
      ]) {
        expect(await RedirectCatcher.listen(page), isNull, reason: '$page');
        expect(await _isFree(_v4, port), isTrue, reason: '$page');
      }
    },
  );

  for (final (name, held, other) in [
    ('127.0.0.1', _v4, _v6),
    ('::1', _v6, _v4),
  ]) {
    test(
      'a port another program holds on $name: nothing is waited on',
      () async {
        final port = await _freePort();
        final program = await ServerSocket.bind(
          held,
          port,
          v6Only: held == _v6,
        );
        addTearDown(program.close);

        expect(await RedirectCatcher.listen(_page(port)), isNull);
        expect(await _isFree(other, port), isTrue);
      },
    );
  }

  test('with no IPv6 here, 127.0.0.1 alone waits', () async {
    final port = await _freePort();
    final computer = _NoIpv6();
    final catcher = await IOOverrides.runWithIOOverrides(
      () => listening(_page(port)),
      computer,
    );
    expect(computer.asked, ['127.0.0.1', '::1']);
    expect(await _isFree(_v6, port), isTrue);

    await _send(port, _get(_right));
    expect(await catcher.caught, 'http://localhost:$port$_right');
  });

  test('a sign-in refused on its page is caught too, and says so', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    const refused = '/callback?error=access_denied&state=the-state';

    final answer = await _send(port, _get(refused));

    expect(answer, startsWith('HTTP/1.1 200 '));
    expect(answer, contains('Not signed in.'));
    expect(answer, contains('Return to Tim.'));
    expect(answer, isNot(contains('to finish')));
    expect(await catcher.caught, 'http://localhost:$port$refused');
  });

  test('the second of two is not caught', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    // Both are in before either asks.
    final first = await Socket.connect(_v4, port);
    final second = await Socket.connect(_v4, port);
    addTearDown(first.destroy);
    addTearDown(second.destroy);

    first.write(_get('/callback?code=first&state=the-state'));
    expect(await catcher.caught, contains('code=first'));

    unawaited(second.done.then((_) {}, onError: (_) {}));
    second.write(_get('/callback?code=second&state=the-state'));
    final answer = await second
        .fold<List<int>>([], (all, part) => all..addAll(part))
        .catchError((_) => <int>[]);
    expect(latin1.decode(answer), isNot(contains('Signed in')));
    expect(await catcher.caught, contains('code=first'));
  });

  test('closed, its ports are free and nothing is caught any more', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    var caught = false;
    unawaited(catcher.caught.then((_) => caught = true));
    final waiting = await Socket.connect(_v4, port);
    unawaited(waiting.done.then((_) {}, onError: (_) {}));
    expect(await _isFree(_v4, port), isFalse);
    expect(await _isFree(_v6, port), isFalse);

    await catcher.close();
    await catcher.close();

    expect(await _isFree(_v4, port), isTrue);
    expect(await _isFree(_v6, port), isTrue);
    // One that was in already is hung up on, whatever it then asks.
    waiting.write(_get(_right));
    final answer = await waiting
        .fold<List<int>>([], (all, part) => all..addAll(part))
        .catchError((_) => <int>[]);
    expect(answer, isEmpty);
    expect(caught, isFalse);
  });

  test('closed just as the redirect comes, it tells nobody', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    var caught = false;
    unawaited(catcher.caught.then((_) => caught = true));
    final previous = appLog;
    addTearDown(() => appLog = previous);
    // Its line is written before the ports have closed.
    final closed = Completer<void>();
    appLog = _OnLine(() => closed.complete(catcher.close()));

    await _send(port, _get(_right));
    await closed.future;
    await pumpEventQueue();
    expect(caught, isFalse);
  });

  group('a request that never ends', () {
    test(
      'a first line too long is refused, and the port still waits',
      () async {
        final port = await _freePort();
        final catcher = await listening(_page(port));

        final answer = await _send(port, 'GET $_right&more=${'x' * 1000000}');
        // Hung up on, with 404 where it got to read it.
        expect(answer, anyOf(isEmpty, startsWith('HTTP/1.1 404 ')));

        await _send(port, _get(_right));
        expect(await catcher.caught, 'http://localhost:$port$_right');
      },
    );

    test(
      'headers without end are refused, the right line first or not',
      () async {
        final port = await _freePort();
        final catcher = await listening(_page(port));
        var caught = false;
        unawaited(catcher.caught.then((_) => caught = true));

        final answer = await _send(
          port,
          'GET $_right HTTP/1.1\r\n${'X-More: ${'x' * 1000}\r\n' * 1000}',
        );
        expect(answer, anyOf(isEmpty, startsWith('HTTP/1.1 404 ')));
        expect(caught, isFalse);

        await _send(port, _get(_right));
        expect(await catcher.caught, 'http://localhost:$port$_right');
      },
    );

    test('one that stops half way is hung up on', () async {
      final patience = RedirectCatcher.patience;
      RedirectCatcher.patience = const Duration(milliseconds: 20);
      addTearDown(() => RedirectCatcher.patience = patience);
      final port = await _freePort();
      await listening(_page(port));

      // Ends only because the catcher hangs up.
      expect(await _send(port, 'GET $_right HTTP/1.1\r\nHost: local'), isEmpty);
    });

    test('many that say nothing keep no one out', () async {
      final patience = RedirectCatcher.patience;
      RedirectCatcher.patience = const Duration(hours: 1);
      addTearDown(() => RedirectCatcher.patience = patience);
      final port = await _freePort();
      final catcher = await listening(_page(port));
      final first = await Socket.connect(_v4, port);
      addTearDown(first.destroy);
      final gone = first.drain<void>().catchError((_) {});
      for (var i = 0; i < 40; i++) {
        final silent = await Socket.connect(_v4, port);
        addTearDown(silent.destroy);
      }
      // The one that came first made room.
      await gone;

      expect(await _send(port, _get(_right)), contains('Signed in.'));
      expect(await catcher.caught, 'http://localhost:$port$_right');
    });
  });

  test('a redirect that comes in pieces is caught', () async {
    final port = await _freePort();
    final catcher = await listening(_page(port));
    final socket = await Socket.connect(_v4, port);
    addTearDown(socket.destroy);
    socket.setOption(SocketOption.tcpNoDelay, true);
    for (final piece in [
      'GE',
      'T /callback?code=made-up',
      '-code&state=the-state',
    ]) {
      socket.write(piece);
      await socket.flush();
    }
    socket.write(' HTTP/1.1\r\nHost: localhost\r');
    await socket.flush();
    socket.write('\n\r\n');
    expect(await catcher.caught, 'http://localhost:$port$_right');
  });

  test('the log holds the port alone', () async {
    final lines = <String>[];
    final previousLog = appLog, previousPrint = debugPrint;
    final stream = LogStream();
    appLog = StreamAppLog(stream);
    debugPrint = (line, {wrapWidth}) => lines.add(line ?? '');
    addTearDown(() {
      appLog = previousLog;
      debugPrint = previousPrint;
    });
    final port = await _freePort();
    final catcher = await listening(_page(port));
    await _send(port, _get('/callback?code=x&state=another'));
    await _send(port, _get(_right));
    await catcher.caught;
    await catcher.close();

    final said = [
      ...lines,
      for (final entry in stream.entries)
        '${entry.message} ${entry.error ?? ''}',
    ].join('\n');
    expect(said, contains('$port'));
    for (final secret in ['made-up', 'state', 'callback', 'invalid', 'code']) {
      expect(said, isNot(contains(secret)));
    }
  });
}
