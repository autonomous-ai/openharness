import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/local_key_value_store.dart';
import 'package:harness_mobile/phone/voice_recorder.dart';
import 'package:harness_mobile/phone/voice_stream.dart';
import 'package:harness_mobile/phone/voice_wav.dart';

/// Longer than every wait of an upload tried again by itself: 2, 5 and 10 s.
const allTries = Duration(seconds: 18);

/// A microphone the test talks into: [captured] is what the next [stop] hands
/// back — speech-loud unless a test says otherwise — and [pendingPermission]
/// holds a permission prompt open. [speak] hands the take live audio, as the
/// microphone's buffers arrive; a take spoken into stops as a WAV of it.
class FakeVoiceRecorder implements VoiceRecorder {
  bool permitted = true;
  Completer<bool>? pendingPermission;
  VoiceTake? captured = (
    wav: Uint8List.fromList([1, 2, 3, 4]),
    length: const Duration(seconds: 2),
    peak: 9000,
  );

  /// How often the phone's microphone question was asked for.
  int asks = 0;
  int starts = 0;
  int stops = 0;
  int cancels = 0;
  bool recording = false;

  @override
  Future<bool> allowed() {
    asks++;
    return pendingPermission?.future ?? Future.value(permitted);
  }

  void Function(Uint8List pcm)? _onPcm;
  void Function()? _onInterrupted;
  final BytesBuilder _spoken = BytesBuilder();

  /// The system takes the microphone: a call answered, Siri.
  void interrupt() => _onInterrupted?.call();

  /// [ms] of 16 kHz mono audio peaking at [amplitude]: speech-loud by default, silence at 0.
  void speak(int ms, {int amplitude = 9000}) {
    final samples = ms * rate ~/ 1000;
    final pcm = ByteData(samples * 2);
    for (var i = 0; i < samples; i++) {
      pcm.setInt16(i * 2, i.isEven ? amplitude : -amplitude, Endian.little);
    }
    final bytes = pcm.buffer.asUint8List();
    _spoken.add(bytes);
    _onPcm?.call(bytes);
  }

  /// The rate this microphone records at, mono.
  static const rate = 16000;

  @override
  Future<void> start(
    void Function(Uint8List pcm) onPcm, {
    void Function()? onInterrupted,
  }) async {
    starts++;
    recording = true;
    _onPcm = onPcm;
    _onInterrupted = onInterrupted;
    _spoken.clear();
  }

  /// Holds the next [stop] open until completed: the microphone letting go.
  Completer<void>? stopGate;

  /// The next [stop] throws, as the plugin can.
  bool stopThrows = false;

  @override
  Future<VoiceTake?> stop() async {
    stops++;
    if (stopGate case final gate?) {
      stopGate = null;
      await gate.future;
    }
    if (stopThrows) {
      stopThrows = false;
      throw Exception('the audio engine failed');
    }
    recording = false;
    _onPcm = null;
    if (_spoken.isEmpty) return captured;
    final pcm = _spoken.takeBytes();
    return (
      wav: wavFromPcm16(pcm, sampleRate: rate, channels: 1),
      length: Duration(milliseconds: pcm.length * 500 ~/ rate),
      peak: pcm16Peak(pcm),
    );
  }

  @override
  Future<void> cancel() async {
    cancels++;
    recording = false;
    _onPcm = null;
    _spoken.clear();
  }

  @override
  Future<void> dispose() async {}
}

/// The backend's `/api/voice/stt`: answers each recording with the next of
/// [replies], or with [pending] held open until the test completes it — every
/// answer offering the second transcriber when [offersFallback] says so. A
/// held call its token cancels fails as Dio fails it.
class FakeTranscriber {
  final List<String> replies = [];
  final List<({int bytes, String lang, bool fallback, CancelToken cancel})>
  calls = [];
  Completer<String>? pending;
  bool fails = false;
  bool offersFallback = false;

  /// Thrown by the next calls, as Dio throws: a connection error for a phone with no network.
  Object? error;

  Future<({String transcript, bool fallback})> call(
    Uint8List wav,
    String lang, {
    required bool fallback,
    required CancelToken cancel,
  }) async {
    calls.add((
      bytes: wav.length,
      lang: lang,
      fallback: fallback,
      cancel: cancel,
    ));
    if (fails) throw Exception('HTTP 502');
    if (error case final error?) throw error;
    final held = pending;
    final words = held != null
        ? await Future.any([
            held.future,
            cancel.whenCancel.then<String>((error) => throw error),
          ])
        : replies.isEmpty
        ? ''
        : replies.removeAt(0);
    return (transcript: words, fallback: offersFallback);
  }
}

/// The backend's `/api/voice-stream-ws`, one [FakeVoiceSocket] a dial: [refusals] answers the
/// next dials' upgrades with those statuses, and [tokens] records each sign-in asked for.
class FakeVoiceStreamBackend {
  final List<FakeVoiceSocket> sockets = [];
  final List<int> refusals = [];
  final List<({bool force, String? failed})> tokens = [];

  /// Upgrades are accepted, and `ready` said, as soon as a socket is dialled.
  bool readyAtOnce = true;

  /// Upgrades are accepted, but `ready` never comes.
  bool neverReady = false;

  /// The sign-in cannot be had.
  bool tokenFails = false;

  FakeVoiceSocket get socket => sockets.last;

  VoiceStreamDial get dial => (
    url: (lang) =>
        Uri.parse('wss://test.invalid/api/voice-stream-ws?lang=$lang'),
    token: (force, failed) async {
      tokens.add((force: force, failed: failed));
      if (tokenFails) throw Exception('signed out');
      return force ? 'fresh-token' : 'token-${tokens.length}';
    },
    connect: (url, token) {
      final socket = FakeVoiceSocket(url, token);
      sockets.add(socket);
      if (refusals.isNotEmpty) {
        socket.refuse(refusals.removeAt(0));
      } else if (neverReady) {
        socket.accept();
      } else if (readyAtOnce) {
        socket
          ..accept()
          ..say({'type': 'ready', 'model': 'test'});
      }
      return socket;
    },
  );
}

/// One socket to [FakeVoiceStreamBackend]: what the phone sent, and the backend's side to drive.
class FakeVoiceSocket implements VoiceSocket {
  FakeVoiceSocket(this.url, this.token);

  final Uri url;
  final String token;
  final Completer<void> _ready = Completer<void>();
  final StreamController<Object?> _frames = StreamController<Object?>();
  final List<Object> sent = [];
  bool closed = false;

  /// The text frames' types, in order: `finalize`, `close`.
  List<String> get said => [
    for (final frame in sent)
      if (frame is String) (jsonDecode(frame) as Map)['type'] as String,
  ];

  /// Every audio frame sent.
  List<Uint8List> get audio => [
    for (final frame in sent)
      if (frame is Uint8List) frame,
  ];

  int get audioBytes => audio.fold(0, (sum, frame) => sum + frame.length);

  void accept() {
    if (!_ready.isCompleted) _ready.complete();
  }

  void refuse(int status) {
    if (!_ready.isCompleted) _ready.completeError(VoiceSocketRefused(status));
  }

  void say(Map<String, Object?> frame) => _frames.add(jsonEncode(frame));

  void partial(String text, {bool isFinal = false, double end = 0}) => say({
    'type': 'partial',
    'text': text,
    'final': isFinal,
    'start': 0,
    'end': end,
  });

  void done(String text, {bool partial = false}) => say({
    'type': 'done',
    'text': text,
    'ms': 300,
    if (partial) 'partial': true,
  });

  /// The connection goes, with nothing said.
  void drop() => unawaited(_frames.close());

  @override
  Future<void> get ready => _ready.future;

  @override
  Stream<Object?> get frames => _frames.stream;

  @override
  void send(Object frame) {
    if (closed) throw StateError('socket closed');
    sent.add(frame);
  }

  @override
  void close() {
    closed = true;
    unawaited(_frames.close());
  }
}

class MemoryKeyValueStore implements LocalKeyValueStore {
  final Map<String, String> values = {};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}

/// `/api/voice/stt` behind the app's own client, in memory: [answer] replies to each upload once
/// its body is in, [pace] says how long each chunk of it takes to go, and a send timeout is kept
/// as Dio's own adapter keeps it.
class FakeUploads implements HttpClientAdapter {
  final uploads = <({String lang, bool fallback, int bytes})>[];
  FutureOr<ResponseBody> Function(int upload) answer = (_) =>
      reply(200, words('chạy lại các test'));
  Future<void> Function(int upload, int chunk)? pace;

  /// The sign-in: a failure for as long as it is set, asked for by force or at all.
  final tokens = FakeTokens();

  late final ApiClient api = ApiClient(
    config: const AppConfig(
      apiBaseUrl: 'https://api.invalid',
      autonomousEnv: 'stag',
    ),
    session: AuthSession(storage: MemoryKeyValueStore()),
    httpClientAdapter: this,
    auth: tokens,
  );

  Future<({String transcript, bool fallback})> transcribe(
    Uint8List wav,
    String lang, {
    required bool fallback,
    required CancelToken cancel,
  }) =>
      api.transcribeVoice(wav, lang: lang, fallback: fallback, cancel: cancel);

  static Object words(String transcript, {bool fallback = false}) => {
    'success': true,
    'data': {'transcript': transcript, 'fallback': fallback},
  };

  static Object refusal(String code) => {
    'success': false,
    'error': {'code': code, 'message': 'a server message'},
  };

  static ResponseBody reply(int status, Object body) => ResponseBody.fromString(
    body is String ? body : jsonEncode(body),
    status,
    headers: {
      Headers.contentTypeHeader: [
        body is String ? 'text/html' : Headers.jsonContentType,
      ],
    },
  );

  var _count = 0;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final upload = _count++;
    var bytes = 0;
    Future<void> body() async {
      var chunk = 0;
      await for (final part in requestStream!) {
        bytes += part.length;
        await pace?.call(upload, chunk++);
      }
    }

    final limit = options.sendTimeout;
    await (limit == null
        ? body()
        : body().timeout(
            limit,
            onTimeout: () => throw DioException.sendTimeout(
              timeout: limit,
              requestOptions: options,
            ),
          ));
    uploads.add((
      lang: options.uri.queryParameters['lang']!,
      fallback: options.uri.queryParameters['fallback'] == '1',
      bytes: bytes,
    ));
    return answer(upload);
  }

  @override
  void close({bool force = false}) {}
}

class FakeTokens implements AccessTokenSource {
  Object? fails;
  Object? refreshFails;

  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async {
    if (force ? refreshFails ?? fails : fails case final error?) throw error;
    return force ? 'fresh' : 'token';
  }
}
