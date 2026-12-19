import 'dart:async';
import 'dart:convert';
import 'dart:io' as io;

import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'package:harness_mobile/ws/ws_conn.dart' show AccessTokenProvider;

/// One socket to the backend's streaming speech route: what [VoiceStream] needs of a WebSocket.
///
/// A seam rather than `WebSocketChannel` itself, for the two places that are not a real socket:
/// a test's fake, and sample mode's scripted speech (`lib/demo/sample_voice.dart`).
abstract interface class VoiceSocket {
  /// Completes once the upgrade is through. Fails with [VoiceSocketRefused] when the backend
  /// answered the upgrade with an HTTP status.
  Future<void> get ready;

  /// The backend's text frames, then done when the socket closes.
  Stream<Object?> get frames;

  /// A text frame (a [String]) or audio (a [Uint8List]).
  void send(Object frame);

  void close();
}

/// Opens a [VoiceSocket] to [url], with [token] as its first subprotocol.
typedef VoiceSocketConnect = VoiceSocket Function(Uri url, String token);

/// The backend refused the upgrade with this HTTP [status]: 401 a token to refresh, 429 the
/// per-minute limit.
class VoiceSocketRefused implements Exception {
  const VoiceSocketRefused(this.status);

  final int status;

  @override
  String toString() => 'voice stream refused: HTTP $status';
}

/// Where a take streams, and how: the route for a language, the account's sign-in, the socket.
typedef VoiceStreamDial = ({
  Uri Function(String lang) url,
  AccessTokenProvider token,
  VoiceSocketConnect connect,
});

/// The account's backend route for a take in [lang]: counted as the phone's voice
/// (`surface=rest`), at the rate the phone records.
Uri voiceStreamUrl({
  required String wsBaseUrl,
  required String autonomousEnv,
  required String lang,
}) => Uri.parse('$wsBaseUrl/api/voice-stream-ws').replace(
  queryParameters: {
    'lang': lang,
    'sr': '${VoiceStream.sampleRate}',
    'autonomousEnv': autonomousEnv,
    'surface': 'rest',
  },
);

/// [VoiceSocket] over `dart:io`'s WebSocket.
///
/// ⚠️ **`IOWebSocketChannel`, not `WebSocketChannel.connect`.** The second goes through
/// `package:web_socket`, which rethrows a refused upgrade with its message only, and the HTTP
/// status is what decides between a token refresh (401), a final answer (429) and the batch path.
VoiceSocket ioVoiceSocket(Uri url, String token) => _ChannelSocket(
  IOWebSocketChannel.connect(
    url,
    protocols: [token],
    connectTimeout: VoiceStream.openWait,
  ),
);

class _ChannelSocket implements VoiceSocket {
  _ChannelSocket(this._channel);

  final WebSocketChannel _channel;

  @override
  Future<void> get ready => _channel.ready.catchError((Object error) {
    if (refusedStatus(error) case final status?) {
      throw VoiceSocketRefused(status);
    }
    throw error;
  });

  @override
  Stream<Object?> get frames => _channel.stream;

  @override
  void send(Object frame) => _channel.sink.add(frame);

  @override
  void close() => unawaited(_channel.sink.close().catchError((Object _) {}));
}

/// The HTTP status a refused upgrade carried, or null for any other failure.
@visibleForTesting
int? refusedStatus(Object error) {
  final inner = error is WebSocketChannelException ? error.inner : error;
  return inner is io.WebSocketException ? inner.httpStatusCode : null;
}

/// How a streamed take ended, as the controller acts on it (design §3).
sealed class VoiceStreamEnd {
  const VoiceStreamEnd();
}

/// A whole `done`: these are the take's words. Empty, for speech that was heard, the whole take
/// goes to the backend's second transcriber.
final class VoiceStreamDone extends VoiceStreamEnd {
  const VoiceStreamDone(this.text);
  final String text;
}

/// The stream gave no final it can trust: [confirmed] stays, and the audio after [confirmedMs]
/// goes to `/api/voice/stt`.
final class VoiceStreamFailed extends VoiceStreamEnd {
  const VoiceStreamFailed(this.confirmed, this.confirmedMs);
  final String confirmed;
  final int confirmedMs;
}

/// A final answer, with no batch, which would be refused the same way: the per-minute limit (a
/// 429 before the upgrade), or the day's voice spent ([daily], with when it comes back).
final class VoiceStreamRefused extends VoiceStreamEnd {
  const VoiceStreamRefused({required this.daily, this.resetAt});
  final bool daily;
  final DateTime? resetAt;
}

/// One take streamed to the backend as it is spoken (#5723, design §2): the words show while the
/// person talks, and the final text is one `finalize` round trip after the stop.
///
/// The phone's twin of the daemon's `cli/src/cable/voiceStream.ts`. Opened at the take's start;
/// audio waits for `ready`. A 401 before the upgrade earns one forced token refresh and one
/// reconnect, the only one: a socket lost mid-take is not reopened, and the take's rest goes to the
/// batch path at the stop ([VoiceStreamFailed]). No words and no audio reach a log.
class VoiceStream {
  VoiceStream(this._dial, {required this.lang, this.onChange})
    : _joiner = lang == 'ja' ? '' : ' ' {
    _clock.start();
    unawaited(_connect());
  }

  /// What the phone records at, and the route is told: 16 kHz mono 16-bit, 32 bytes a millisecond.
  static const sampleRate = 16000;

  /// The upgrade's wait, token included.
  static const openWait = Duration(seconds: 3);

  /// From the upgrade to `ready`: the backend gives Deepgram 3 s to open, and says so past them.
  static const readyWait = Duration(seconds: 4);

  /// From `finalize` to a whole `done`; the backend's own finalize wait is 2 s.
  static const doneWait = Duration(milliseconds: 2500);

  /// The largest audio frame sent: the route refuses one past 16 KB.
  static const frameBytes = 8192;

  final VoiceStreamDial _dial;
  final String lang;

  /// The words heard changed, or the socket was lost mid-take.
  final VoidCallback? onChange;

  /// How words are joined: Japanese is written without spaces.
  final String _joiner;

  _Phase _phase = _Phase.opening;
  VoiceSocket? _socket;
  StreamSubscription<Object?>? _frames;
  String? _tokenUsed;
  bool _refreshed = false;
  Timer? _opening;
  Timer? _final;
  bool _finishing = false;
  bool _closed = false;
  Completer<VoiceStreamEnd>? _end;
  VoiceStreamRefused? _refusal;

  /// Audio that came before `ready`: the backend refuses audio before it. Bounded by the open and
  /// ready waits, seven seconds at most.
  final List<Uint8List> _queue = [];

  String _confirmed = '';
  int _confirmedMs = 0;
  String _interim = '';

  // The take's measures (design §5): numbers only.
  final Stopwatch _clock = Stopwatch();
  int? _openMs;

  /// When the first audio came: the first word is counted from here.
  int? _firstAudioMs;
  int? _firstWordMs;
  int? _finishMs;
  int? _finalMs;
  int _partials = 0;
  bool _lost = false;

  /// The words the backend confirmed: they no longer change.
  String get settled => _confirmed;

  /// The newest words, which may still change.
  String get unsettled => _interim;

  /// The socket went while the take was still being recorded: its live words stopped there.
  bool get lost => _lost;

  /// No live words are coming: the socket failed to open, was lost, or was refused.
  bool get down => _phase == _Phase.gone && !_closed;

  /// The backend's limits said no: a final answer, said as such.
  VoiceStreamRefused? get refusal => _refusal;

  /// Two parts of one take's words, in the take's language.
  String join(String first, String second) => [
    first.trim(),
    second.trim(),
  ].where((part) => part.isNotEmpty).join(_joiner);

  /// The microphone's next buffer.
  void push(Uint8List pcm) {
    if (_closed || _finishing || pcm.isEmpty) return;
    _firstAudioMs ??= _clock.elapsedMilliseconds;
    switch (_phase) {
      case _Phase.live:
        _sendAudio(pcm);
      case _Phase.opening:
        _queue.add(pcm);
      case _Phase.done || _Phase.gone:
        break;
    }
  }

  /// The take has stopped and all its audio is pushed: its words, once.
  Future<VoiceStreamEnd> finish() {
    final end = _end;
    if (end != null) return end.future;
    final finished = _end = Completer<VoiceStreamEnd>();
    _finishing = true;
    _finishMs = _clock.elapsedMilliseconds;
    if (_refusal case final refusal?) {
      _settle(refusal);
    } else if (_phase == _Phase.gone) {
      _settle(VoiceStreamFailed(_confirmed, _confirmedMs));
    } else {
      // Before `ready`, [_ready] sends it behind the queued audio.
      if (_phase == _Phase.live) _sendText('finalize');
      _final = Timer(doneWait, () {
        _final = null;
        _takeOver();
      });
    }
    return finished.future;
  }

  /// The take is called off: the backend ends its stream, unpaid past the confirmed words.
  ///
  /// A [finish] still waiting is answered as failed, so nothing waits on a take nobody wants, nor
  /// keeps its audio.
  void close() {
    if (_closed) return;
    _closed = true;
    _leave();
    _final?.cancel();
    _queue.clear();
    _settle(VoiceStreamFailed(_confirmed, _confirmedMs));
  }

  bool _reported = false;

  /// The take's one measures line (design §5), once: numbers only, never words or audio. [end] is
  /// how its words came: `done`, `batch`, `again`, `offline`, `error`, or `cancel`.
  String? measuresLine(String end, Duration length) {
    if (_reported) return null;
    _reported = true;
    String ms(int? value) => value == null ? '-' : '$value';
    return 'stream open=${ms(_openMs)} first=${ms(_firstWordMs)} '
        'final=${ms(_finalMs)} partials=$_partials end=$end '
        'take=${length.inMilliseconds}ms lost=${_lost ? 1 : 0}';
  }

  Future<void> _connect() async {
    _opening = Timer(openWait, () {
      _opening = null;
      _takeOver();
    });
    final String token;
    try {
      token = await _dial.token(_refreshed, _refreshed ? _tokenUsed : null);
    } catch (_) {
      return _takeOver();
    }
    if (_phase != _Phase.opening || _closed) return;
    _tokenUsed = token;
    final VoiceSocket socket;
    try {
      socket = _socket = _dial.connect(_dial.url(lang), token);
    } catch (_) {
      return _takeOver();
    }
    try {
      await socket.ready;
    } catch (error) {
      if (!identical(_socket, socket)) return;
      _socket = null;
      socket.close();
      final status = error is VoiceSocketRefused ? error.status : null;
      if (status == 401 && !_refreshed && _phase == _Phase.opening) {
        _refreshed = true;
        _opening?.cancel();
        return _connect();
      }
      if (status == 429) return _refuse(const VoiceStreamRefused(daily: false));
      return _takeOver();
    }
    if (!identical(_socket, socket) || _phase != _Phase.opening || _closed) {
      socket.close();
      return;
    }
    _opening?.cancel();
    _opening = Timer(readyWait, () {
      _opening = null;
      _takeOver();
    });
    _frames = socket.frames.listen(
      _frame,
      onDone: () => _socketClosed(socket),
      onError: (Object _) => _socketClosed(socket),
      cancelOnError: true,
    );
  }

  void _socketClosed(VoiceSocket socket) {
    if (!identical(_socket, socket)) return;
    _socket = null;
    _takeOver();
  }

  void _frame(Object? data) {
    if (data is! String) return;
    final Object? decoded;
    try {
      decoded = jsonDecode(data);
    } on FormatException {
      return _takeOver();
    }
    if (decoded is! Map) return _takeOver();
    final type = decoded['type'];
    if (type == 'ready' && _phase == _Phase.opening) return _ready();
    if (type == 'partial' && _phase == _Phase.live) return _partial(decoded);
    if (type == 'done' && _phase == _Phase.live) {
      if (!_finishing || decoded['partial'] == true) return _takeOver();
      _phase = _Phase.done;
      _leave();
      final text = decoded['text'];
      return _settle(VoiceStreamDone(text is String ? text.trim() : ''));
    }
    if (type == 'error') {
      // A spent day only: the batch route would be refused the same way. A quota the backend could
      // not read is the batch route's to read again.
      if (decoded['code'] == 'DAILY_VOICE_LIMIT_REACHED') {
        final reset = decoded['resetAt'];
        return _refuse(
          VoiceStreamRefused(
            daily: true,
            resetAt: reset is String ? DateTime.tryParse(reset) : null,
          ),
        );
      }
      return _takeOver();
    }
  }

  void _ready() {
    _phase = _Phase.live;
    _opening?.cancel();
    _opening = null;
    _openMs = _clock.elapsedMilliseconds;
    for (final pcm in _queue) {
      _sendAudio(pcm);
    }
    _queue.clear();
    if (_finishing) _sendText('finalize');
  }

  void _partial(Map<dynamic, dynamic> frame) {
    _partials++;
    final text = frame['text'] is String
        ? (frame['text'] as String).trim()
        : '';
    final end = frame['end'];
    // From the first audio, as the daemon counts it: what the person waited for a word.
    if (text.isNotEmpty) {
      _firstWordMs ??= _clock.elapsedMilliseconds - (_firstAudioMs ?? 0);
    }
    if (frame['final'] == true) {
      if (text.isNotEmpty) _confirmed = join(_confirmed, text);
      if (end is num && end.isFinite && end >= 0) {
        final ms = (end * 1000).round();
        if (ms > _confirmedMs) _confirmedMs = ms;
      }
      _interim = '';
    } else {
      _interim = text;
    }
    onChange?.call();
  }

  /// The stream gave no final it can trust: close it, hear nothing more from it, and leave the
  /// take's rest to the batch path at the stop.
  void _takeOver() {
    if (_phase == _Phase.done || _phase == _Phase.gone || _closed) return;
    final wasLive = _phase == _Phase.live;
    _phase = _Phase.gone;
    _leave();
    _final?.cancel();
    _final = null;
    _queue.clear();
    if (_finishing) {
      _settle(VoiceStreamFailed(_confirmed, _confirmedMs));
    } else {
      // Mid-take, or before the live words ever started: the line says so at once. Lost when it
      // was live, for the measures.
      if (wasLive) _lost = true;
      onChange?.call();
    }
  }

  void _refuse(VoiceStreamRefused refusal) {
    if (_phase == _Phase.done || _phase == _Phase.gone || _closed) return;
    _phase = _Phase.gone;
    _refusal = refusal;
    _leave();
    _final?.cancel();
    _final = null;
    _queue.clear();
    if (_finishing) {
      _settle(refusal);
    } else {
      onChange?.call();
    }
  }

  void _settle(VoiceStreamEnd end) {
    final waiting = _end;
    if (waiting == null || waiting.isCompleted) return;
    _final?.cancel();
    _final = null;
    if (_finishMs case final from?) {
      _finalMs = _clock.elapsedMilliseconds - from;
    }
    waiting.complete(end);
  }

  /// Stops hearing the socket; an open one is told `close` first, so the backend ends its stream.
  void _leave() {
    _opening?.cancel();
    _opening = null;
    final socket = _socket;
    _socket = null;
    unawaited(_frames?.cancel());
    _frames = null;
    if (socket == null) return;
    if (_phase != _Phase.done) {
      try {
        socket.send(jsonEncode({'type': 'close'}));
      } catch (_) {
        // Its close says so.
      }
    }
    socket.close();
  }

  void _sendText(String type) {
    try {
      _socket?.send(jsonEncode({'type': type}));
    } catch (_) {
      // A socket that cannot send is closing, and its close decides.
    }
  }

  void _sendAudio(Uint8List pcm) {
    final socket = _socket;
    if (socket == null) return;
    try {
      for (var from = 0; from < pcm.length; from += frameBytes) {
        final to = from + frameBytes < pcm.length
            ? from + frameBytes
            : pcm.length;
        socket.send(Uint8List.sublistView(pcm, from, to));
      }
    } catch (_) {
      // As [_sendText].
    }
  }
}

enum _Phase { opening, live, done, gone }
