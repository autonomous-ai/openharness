import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';

import '../logging/app_log.dart';

/// Waits on this computer where a sign-in page returns to, for the one redirect that is that page's own (#5661).
///
/// The engine's login runs on another computer, and its page returns to `http://localhost:PORT/…`, which in the browser
/// here is this computer. Any page in that browser, and any program here, can call the port meanwhile: the redirect is
/// told by the page's `state`, which only the engine and the sign-in page know, and everything else is turned away
/// within a bound of size, time and number.
class RedirectCatcher {
  RedirectCatcher._(this._redirect, this._state, this._ports) {
    for (final port in _ports) {
      port.listen(_called, onError: (_) {});
    }
  }

  final Uri _redirect;
  final String _state;
  final List<ServerSocket> _ports;

  /// Who is connected, the first first.
  final _callers = <_Caller>[];
  final _caught = Completer<String>();
  bool _over = false, _closed = false;

  /// How long one request may take, its answer included.
  @visibleForTesting
  static Duration patience = const Duration(seconds: 10);

  /// How many may be connected. One more takes the place of the first: a page that opens many keeps the redirect out
  /// no longer than that.
  static const _mostCallers = 32;

  /// No address or no support for it, by each system's number: this computer has no IPv6.
  static const _noIpv6 = {47, 49, 97, 99, 10047, 10049};

  /// Waits where [page] returns to. Null when it can't be caught here: the page returns elsewhere, or its port is taken.
  static Future<RedirectCatcher?> listen(Uri page) async {
    final state = _once(page.query, 'state');
    final redirect = _loopback(_once(page.query, 'redirect_uri'));
    if (state == null || redirect == null) return null;
    final ports = <ServerSocket>[];
    // Both loopbacks: a browser may try `localhost` as either.
    for (final address in [
      InternetAddress.loopbackIPv4,
      InternetAddress.loopbackIPv6,
    ]) {
      final ipv6 = address.type == InternetAddressType.IPv6;
      try {
        ports.add(
          await ServerSocket.bind(address, redirect.port, v6Only: ipv6),
        );
      } on SocketException catch (error) {
        if (ipv6 && _noIpv6.contains(error.osError?.errorCode)) continue;
        // Another program may hold it, and the browser could bring the code there.
        for (final port in ports) {
          await port.close();
        }
        appLog.info('sign-in', 'port ${redirect.port} is taken');
        return null;
      }
    }
    appLog.debug('sign-in', 'waiting on port ${redirect.port}');
    return RedirectCatcher._(redirect, state, ports);
  }

  /// The whole redirect, once. Never completes after [close].
  Future<String> get caught => _caught.future;

  /// Frees both ports at once, and hangs up on whoever is connected.
  Future<void> close() {
    _over = _closed = true;
    for (final caller in [..._callers]) {
      caller.hangUp();
    }
    return _closePorts();
  }

  Future<void> _closePorts() =>
      Future.wait([for (final port in _ports) port.close()]);

  void _called(Socket socket) {
    if (_over) return socket.destroy();
    if (_callers.length >= _mostCallers) _callers.first.hangUp();
    _callers.add(_Caller(socket, patience, _asked, _callers.remove));
  }

  /// [line], the first of [caller]'s request, or null for one too long.
  void _asked(_Caller caller, String? line) {
    final query = _over ? null : _ownQuery(line);
    if (query == null) return caller.answer('404 Not Found', '');
    _over = true;
    for (final other in [..._callers]) {
      if (other != caller) other.hangUp();
    }
    final signedIn =
        _once(query, 'code') != null && _once(query, 'error') == null;
    caller.answer('200 OK', signedIn ? _signedIn : _notSignedIn);
    appLog.debug('sign-in', 'caught on port ${_redirect.port}');
    unawaited(
      _closePorts().then((_) {
        if (!_closed) _caught.complete('$_redirect?$query');
      }),
    );
  }

  /// The query of a `GET` on the page's own path whose `state` is the page's, as it was sent; null for anything else.
  String? _ownQuery(String? line) {
    final target = line == null ? null : _getLine.firstMatch(line)?[1];
    if (target == null) return null;
    final at = target.indexOf('?');
    if (at < 0 || target.substring(0, at) != _redirect.path) return null;
    final query = target.substring(at + 1);
    return _once(query, 'state') == _state ? query : null;
  }

  static final _getLine = RegExp(r'^GET ([\x21\x22\x24-\x7e]+) HTTP/1\.[01]$');

  /// [name]'s value in [query]: null unless it is there once, and not empty.
  static String? _once(String query, String name) {
    try {
      final values = Uri(query: query).queryParametersAll[name];
      return values?.length == 1 && values!.single.isNotEmpty
          ? values.single
          : null;
    } on FormatException {
      return null;
    }
  }

  /// [text] when it is a plain address on this computer, its port named.
  static Uri? _loopback(String? text) {
    final uri = text == null ? null : Uri.tryParse(text);
    return uri != null &&
            uri.scheme == 'http' &&
            (uri.host == 'localhost' || uri.host == '127.0.0.1') &&
            uri.userInfo.isEmpty &&
            uri.hasPort &&
            uri.port > 0 &&
            uri.port < 65536 &&
            uri.path.startsWith('/') &&
            !uri.hasQuery &&
            !uri.hasFragment
        ? uri
        : null;
  }
}

final _signedIn = _page('Signed in.', 'Return to Tim to finish.');
final _notSignedIn = _page('Not signed in.', 'Return to Tim.');

/// Its icon is named empty, or the browser asks this port for one, which by then is anyone's.
String _page(String title, String next) =>
    '<!doctype html><html lang="en"><meta charset="utf-8">'
    '<meta name="viewport" content="width=device-width,initial-scale=1">'
    '<link rel="icon" href="data:,"><title>Tim</title>'
    '<body style="font:16px system-ui,sans-serif;text-align:center;padding:4em 1em">'
    '<h1 style="font-weight:600">$title</h1><p>$next</p></body></html>';

/// One connection: its request read to the end of its head, its first line alone kept, and answered once.
class _Caller {
  _Caller(this._socket, Duration patience, this._asked, this._gone) {
    _patience = Timer(patience, hangUp);
    // A browser that went away is no fault.
    unawaited(_socket.done.then((_) {}, onError: (_) {}));
    _reading = _socket.listen(_read, onDone: hangUp, onError: (_) => hangUp());
  }

  final Socket _socket;
  final void Function(_Caller caller, String? line) _asked;
  final void Function(_Caller caller) _gone;
  late final Timer _patience;
  late final StreamSubscription<Uint8List> _reading;

  /// The first line's bytes, and the whole head's.
  static const _longestLine = 16 * 1024, _longestHead = 128 * 1024;

  final _line = BytesBuilder();
  bool _lineEnded = false, _answered = false;
  int _head = 0, _inLine = 0;

  void _read(Uint8List bytes) {
    // What comes after the head is read and dropped, so that the answer is not lost to it.
    if (_answered) return;
    for (final byte in bytes) {
      if (++_head > _longestHead) return _ask(null);
      if (byte == 0x0a) {
        if (_lineEnded && _inLine == 0) {
          return _ask(latin1.decode(_line.takeBytes()));
        }
        _lineEnded = true;
        _inLine = 0;
      } else if (byte != 0x0d) {
        _inLine++;
        if (_lineEnded) continue;
        if (_inLine > _longestLine) return _ask(null);
        _line.addByte(byte);
      }
    }
  }

  void _ask(String? line) {
    _answered = true;
    _line.clear();
    _asked(this, line);
  }

  /// Says [page] under [status], and lets the other end hang up.
  void answer(String status, String page) {
    final body = utf8.encode(page);
    _socket.add([
      ...ascii.encode(
        'HTTP/1.1 $status\r\n'
        'Content-Type: text/html; charset=utf-8\r\n'
        'Content-Length: ${body.length}\r\n'
        'Cache-Control: no-store\r\n'
        'Referrer-Policy: no-referrer\r\n'
        'Connection: close\r\n\r\n',
      ),
      ...body,
    ]);
    unawaited(_socket.close().then((_) {}, onError: (_) {}));
  }

  void hangUp() {
    _patience.cancel();
    unawaited(_reading.cancel());
    _socket.destroy();
    _gone(this);
  }
}
