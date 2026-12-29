// A page a harness's pane opened on this phone (Claude Code's `/login`) returns to the phone's own localhost: only its
// own redirect, the one with the page's `state`, goes back to the computer (#5897).
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/accounts/redirect_catcher.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/phone/browser_handoff.dart';
import 'package:harness_mobile/state/app_state.dart';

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

String _page(int port, {String? state = 'st4te'}) =>
    'https://claude.com/cai/oauth/authorize'
    '?redirect_uri=http%3A%2F%2Flocalhost%3A$port%2Fcallback'
    '${state == null ? '' : '&state=$state'}';

/// What [port] answers to a `GET` of [target], whole, once it has hung up.
Future<String> _get(int port, String target) async {
  final socket = await Socket.connect(_v4, port);
  unawaited(socket.done.then((_) {}, onError: (_) {}));
  socket.write('GET $target HTTP/1.1\r\nHost: localhost\r\n\r\n');
  final answer = await socket
      .fold<List<int>>([], (all, part) => all..addAll(part))
      .catchError((_) => <int>[]);
  socket.destroy();
  return latin1.decode(answer);
}

/// The computer: it takes every redirect handed back to it.
class _App extends AppNotifier {
  _App()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      );

  final handedBack = <(String, String)>[];
  final _handed = Completer<void>();

  /// Once the first redirect is handed back.
  Future<void> get handed => _handed.future;

  @override
  Future<Map<String, dynamic>> browserCallback(
    String machineId,
    String url,
  ) async {
    handedBack.add((machineId, url));
    if (!_handed.isCompleted) _handed.complete();
    return {'ok': true};
  }
}

/// The handoff, its in-app browser faked: the pages it opened and how often it was closed.
class _Phone {
  /// [opens]: whether the in-app browser opens.
  _Phone({bool opens = true}) {
    handoff = BrowserHandoff(
      app,
      say: (_) {},
      open: (page) async {
        opened.add(page);
        return opens;
      },
      closeBrowser: () async => closed++,
    );
    addTearDown(handoff.dispose);
  }

  final app = _App();
  final opened = <Uri>[];
  var closed = 0;
  late final BrowserHandoff handoff;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test("a pane's redirect without its page's state is not taken", () async {
    final phone = _Phone();
    final port = await _freePort();
    await phone.handoff.open('m', _page(port));

    for (final target in ['/callback?code=c&state=other', '/callback?code=c']) {
      expect(
        await _get(port, target),
        startsWith('HTTP/1.1 404 '),
        reason: target,
      );
    }
    await pumpEventQueue();
    expect(phone.app.handedBack, isEmpty);
    expect(phone.closed, 0, reason: 'the browser is still open');
  });

  test(
    "a pane's redirect with its page's state goes to the computer, once",
    () async {
      final phone = _Phone();
      final port = await _freePort();
      await phone.handoff.open('m', _page(port));

      expect(
        await _get(port, '/callback?code=c&state=st4te'),
        startsWith('HTTP/1.1 200 '),
      );
      await phone.app.handed;
      await pumpEventQueue();
      expect(phone.closed, 1);
      expect(phone.app.handedBack, [
        ('m', 'http://localhost:$port/callback?code=c&state=st4te'),
      ]);
      await expectLater(
        Socket.connect(_v4, port),
        throwsA(isA<SocketException>()),
        reason: 'a second caller is refused',
      );
    },
  );

  test(
    'a page that carries no state is not listened for, and still opens',
    () async {
      final phone = _Phone();
      final port = await _freePort();
      final page = _page(port, state: null);
      await phone.handoff.open('m', page);

      expect(phone.opened, [Uri.parse(page)]);
      await expectLater(
        Socket.connect(_v4, port),
        throwsA(isA<SocketException>()),
      );
    },
  );

  test("a second page takes the first one's place, on its port too", () async {
    final phone = _Phone();
    final port = await _freePort();
    // As a program that opens its page twice at once: neither waits for the other.
    unawaited(phone.handoff.open('m', _page(port)));
    await phone.handoff.open('m', _page(port, state: 'n3xt'));

    expect(
      await _get(port, '/callback?code=c&state=st4te'),
      startsWith('HTTP/1.1 404 '),
    );
    expect(
      await _get(port, '/callback?code=c&state=n3xt'),
      startsWith('HTTP/1.1 200 '),
    );
    await phone.app.handed;
    expect(phone.app.handedBack, [
      ('m', 'http://localhost:$port/callback?code=c&state=n3xt'),
    ]);
  });

  // A port left bound would refuse the next sign-in's redirect on this phone.
  test('a page that does not open frees its port', () async {
    final phone = _Phone(opens: false);
    final port = await _freePort();
    await phone.handoff.open('m', _page(port));

    final next = await RedirectCatcher.listen(Uri.parse(_page(port)));
    expect(next, isNotNull);
    await next!.close();
  });

  test('dispose frees the port', () async {
    final phone = _Phone();
    final port = await _freePort();
    await phone.handoff.open('m', _page(port));
    await phone.handoff.dispose();

    final next = await RedirectCatcher.listen(Uri.parse(_page(port)));
    expect(next, isNotNull);
    await next!.close();
  });
}
