import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../auth/auth_session.dart';
import '../core/config.dart';
import '../core/models.dart';
import '../logging/http_log.dart';
import '../viewer/device_ack.dart';
import '../viewer/device_log.dart';
import '../viewer/device_log_sync.dart'
    show DeviceLogAppendAnswer, DeviceLogFetched;
import '../viewer/direct_auth_api.dart' show DirectAuthException;
import 'access_token_source.dart';
import 'bearer_auth_interceptor.dart';
import 'multipart_body.dart';

/// Authenticated control-plane REST client for the phone.
class ApiClient {
  Future<Map<String, dynamic>> productUsageReport(
    Map<String, dynamic> report,
  ) async {
    final response = await _dio.post(
      '/api/product-usage/report',
      data: report,
      options: Options(
        receiveTimeout: const Duration(seconds: 5),
        sendTimeout: const Duration(seconds: 5),
      ),
    );
    return Map<String, dynamic>.from(unwrapApiResponse(response) as Map);
  }

  Future<void> productUsageFeedback(String answer, String receipt) async {
    final response = await _dio.post(
      '/api/product-usage/feedback',
      data: {'answer': answer, 'id': receipt},
    );
    final result = unwrapApiResponse(response);
    if (result is! Map || result['accepted'] != true) {
      throw StateError('Feedback was not accepted');
    }
  }

  Future<Map<String, dynamic>> productUsageSettings({bool? enabled}) async {
    final response = enabled == null
        ? await _dio.get(
            '/api/product-usage/settings',
            options: Options(receiveTimeout: const Duration(seconds: 5)),
          )
        : await _dio.post(
            '/api/product-usage/settings',
            data: {'enabled': enabled},
          );
    return Map<String, dynamic>.from(unwrapApiResponse(response) as Map);
  }

  /// The account's experiments, one choice for all its computers (backend/src/routes/experimentalSettings.ts): what
  /// each is set to, which the server offers, and whose they are.
  Future<Map<String, dynamic>> experimentalSettings() async {
    final response = await _dio.get('/api/experimental-settings');
    return Map<String, dynamic>.from(unwrapApiResponse(response) as Map);
  }

  /// Sets [feature] for [accountId], and answers as [experimentalSettings] does. The server refuses another account's.
  Future<Map<String, dynamic>> setExperimentalSetting(
    String accountId,
    String feature,
    bool enabled,
  ) async {
    final response = await _dio.patch(
      '/api/experimental-settings',
      data: {'accountId': accountId, 'feature': feature, 'enabled': enabled},
    );
    return Map<String, dynamic>.from(unwrapApiResponse(response) as Map);
  }

  final AppConfig config;
  final AuthSession session;
  final AccessTokenSource? auth;

  /// An in-process transport for tests; authentication and serialization still run.
  final HttpClientAdapter? httpClientAdapter;
  late final Dio _dio = _buildDio();

  final DateTime Function() _clock;

  ApiClient({
    required this.config,
    required this.session,
    this.auth,
    this.httpClientAdapter,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  Dio _buildDio() {
    // In-memory subclasses override requests; every real API call requires auth.
    final source =
        auth ?? (throw StateError('API calls require an access token source'));
    final dio = attachHttpLog(
      Dio(
        BaseOptions(
          baseUrl: config.apiBaseUrl,
          connectTimeout: const Duration(seconds: 15),
          receiveTimeout: const Duration(seconds: 30),
          // Let the API wrapper turn HTTP failures into short, user-facing
          // ApiExceptions. Transport failures still surface as DioExceptions.
          validateStatus: (status) =>
              status != null && status >= 200 && status < 600,
        ),
      ),
    );
    dio.interceptors.add(
      BearerAuthInterceptor(source, dio, autonomousEnv: config.autonomousEnv),
    );
    final adapter = httpClientAdapter;
    if (adapter != null) dio.httpClientAdapter = adapter;
    return dio;
  }

  // -- auth --
  Future<Map<String, dynamic>?> me() async {
    final res = await _dio.get('/api/auth/me');
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  /// Saves the signed-in person's own account name (`PATCH /api/auth/me`, task #2655, the route #2917 added) and
  /// answers the profile as [me] does. The backend checks the name and says why it refused in words; one from before
  /// the route answers 404.
  Future<Map<String, dynamic>?> updateMe({required String name}) async {
    final res = await _dio.patch('/api/auth/me', data: {'name': name});
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  // -- machines --
  Future<List<Machine>> machines() async {
    final res = await _dio.get('/api/machines');
    final data = unwrapApiResponse(res) as Map<String, dynamic>;
    final list = data['machines'] as List<dynamic>? ?? [];
    return list
        .map((e) => Machine.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  // -- harnesses other accounts share with this one, as the desktop reads them --

  /// How long a read of `/api/harness-shares` stands for, unless a push says they changed
  /// ([sharesChanged]): the desktop's, riding the app's 15-minute machine read.
  static const sharesReadInterval = Duration(minutes: 15);

  /// How long a failed shares read waits before the next, the last answer standing in meanwhile:
  /// every machine read would otherwise read them again at once.
  static const sharesRetryDelays = [
    Duration(minutes: 1),
    Duration(minutes: 2),
    Duration(minutes: 5),
  ];

  /// The most grants kept: the backend's own `take`, so a backend that sent more is cut there.
  static const _sharesKept = 1000;

  int _accountRevision = 0;
  List<Machine> _sharedMachines = const [];
  Future<List<Machine>>? _sharesReading;

  /// [_sharesAsked] when [_sharesReading] began: a push after it is not covered by its answer.
  int _sharesReadingAsked = 0;

  /// When the last shares read that answered started; null while none has for this account.
  DateTime? _sharesReadAt;
  int _sharesFailures = 0;
  DateTime? _sharesRetryAt;

  /// The last failed read's error, thrown again while its wait lasts and nothing has answered.
  Object? _sharesFailure;

  /// Pushes saying the shares changed, and how many of them the last answered read covers.
  int _sharesAsked = 0;
  int _sharesAnswered = 0;

  /// A push said a harness shared with this account was invited or taken back: the next
  /// [harnessShares] reads them again, once any wait after a failure is over.
  void sharesChanged() => _sharesAsked++;

  bool _sharesDue(DateTime now) {
    final retryAt = _sharesRetryAt;
    if (retryAt != null && now.isBefore(retryAt)) return false;
    final readAt = _sharesReadAt;
    return readAt == null ||
        _sharesAsked > _sharesAnswered ||
        now.difference(readAt) >= sharesReadInterval;
  }

  /// The shares belong to the account that read them: forgotten at sign-out, and a read still in
  /// flight answers nothing for the next account.
  void resetAccountCache() {
    ++_accountRevision;
    _sharedMachines = const [];
    _sharesReading = null;
    _sharesReadAt = null;
    _sharesRetryAt = null;
    _sharesFailures = 0;
    _sharesFailure = null;
    _sharesAnswered = _sharesAsked;
  }

  void _requireAccount(int revision) {
    if (revision != _accountRevision) {
      throw StateError('Account changed while reading shares.');
    }
  }

  /// The machines of other accounts holding harnesses shared with this one, each with its grants,
  /// in memory only. Read at most once in [sharesReadInterval] unless [sharesChanged]; a failed
  /// read gives the last answer and waits [sharesRetryDelays], or throws while there is none. A
  /// refused session always throws. Calls while a read is in flight join it, unless a push came
  /// since it began: theirs reads again once it ends.
  Future<List<Machine>> harnessShares() {
    final behind = _sharesReading;
    if (behind != null && _sharesReadingAsked == _sharesAsked) return behind;
    final account = _accountRevision;
    late final Future<List<Machine>> reading;
    reading =
        (behind == null
                ? _readShares()
                // One read at a time, so an older answer never lands after a newer one.
                : behind.then<void>((_) {}, onError: (Object _) {}).then((_) {
                    _requireAccount(account);
                    return _readShares();
                  }))
            .whenComplete(() {
              if (identical(_sharesReading, reading)) _sharesReading = null;
            });
    _sharesReadingAsked = _sharesAsked;
    return _sharesReading = reading;
  }

  Future<List<Machine>> _readShares() async {
    final account = _accountRevision;
    final now = _clock();
    if (!_sharesDue(now)) {
      if (_sharesReadAt == null) throw _sharesFailure!;
      return _sharedMachines;
    }
    final asked = _sharesAsked;
    try {
      final res = await _dio.get('/api/harness-shares');
      _requireAccount(account);
      // A backend from before shared harnesses has none to name.
      final shared = res.statusCode == 404
          ? const <Machine>[]
          : _sharedRows(unwrapApiResponse(res) as Map<String, dynamic>);
      _sharedMachines = shared;
      _sharesReadAt = now;
      _sharesAnswered = asked;
      _sharesFailures = 0;
      _sharesRetryAt = null;
      _sharesFailure = null;
      return shared;
    } catch (error) {
      _requireAccount(account);
      if (_refusedSession(error)) rethrow;
      _sharesRetryAt = _clock().add(
        sharesRetryDelays[_sharesFailures < sharesRetryDelays.length
            ? _sharesFailures
            : sharesRetryDelays.length - 1],
      );
      _sharesFailures++;
      if (_sharesReadAt == null) {
        _sharesFailure = error;
        rethrow;
      }
      return _sharedMachines;
    }
  }

  /// Each row as another account's machine, whatever it says; a row that does not read as one (no
  /// machine, or a field of the wrong type), or with no grant left once malformed ones and those
  /// past [_sharesKept] go, is not kept.
  List<Machine> _sharedRows(Map<String, dynamic> body) {
    var room = _sharesKept;
    final kept = <Machine>[];
    for (final row in body['machines'] as List? ?? const []) {
      final Machine machine;
      try {
        machine = Machine.fromJson({
          ...Map<String, dynamic>.from(row as Map),
          'shared': true,
        });
      } catch (_) {
        // That row alone: one account's bad row costs no other its shares.
        continue;
      }
      final shares = machine.shares.take(room).toList();
      if (shares.isEmpty) continue;
      room -= shares.length;
      kept.add(machine.copyWith(shares: List.unmodifiable(shares)));
    }
    return List.unmodifiable(kept);
  }

  Future<String?> renameMachine({
    required String machineId,
    required String name,
  }) async {
    final res = await _dio.patch(
      '/api/machines/$machineId',
      data: {'name': name},
      options: Options(headers: {'x-adapter-local': '1'}),
    );
    final data = unwrapApiResponse(res) as Map<String, dynamic>;
    return data['name'] as String?;
  }

  Future<void> deleteMachine({required String machineId}) async {
    final res = await _dio.delete(
      '/api/machines/$machineId',
      options: Options(headers: {'x-adapter-local': '1'}),
    );
    unwrapApiResponse(res);
  }

  // -- the account's device key log (viewer/device_log_sync.dart) --

  /// `GET /api/device-keys?since=` — the log from [since]; null when there is none to read (an older
  /// backend, signed out, or unreachable).
  ///
  /// [self]: this app's own key, which the backend counts as used just now (an older one ignores it).
  Future<DeviceLogFetched?> deviceKeys(int since, {String? self}) async {
    try {
      final res = await _dio.get(
        '/api/device-keys',
        queryParameters: {'since': since, 'self': ?self},
      );
      if (res.statusCode != 200) return null;
      final data = unwrapApiResponse(res);
      if (data is! Map) return null;
      final acct = data['acct'],
          head = DevLogHead.fromJson(data['head']),
          entries = data['entries'];
      if (acct is! String || head == null || entries is! List) return null;
      return (acct: acct, head: head, entries: entries.cast<Object?>());
    } catch (_) {
      return null;
    }
  }

  /// `POST /api/device-keys` — append one entry this phone signed. Null when the backend could not
  /// be reached; a refusal comes back as its code (`STALE_HEAD` with the current head).
  Future<DeviceLogAppendAnswer?> appendDeviceKey(DevLogEntry entry) async {
    try {
      final res = await _dio.post(
        '/api/device-keys',
        data: {'entry': entry.toJson()},
      );
      final body = res.data;
      if (body is! Map) return null;
      final data = body['data'];
      final head = data is Map ? DevLogHead.fromJson(data['head']) : null;
      if (res.statusCode == 200) return (head: head, error: null);
      final error = body['error'];
      final code = error is Map && error['code'] is String
          ? error['code'] as String
          : 'HTTP_${res.statusCode}';
      return (head: head, error: code);
    } catch (_) {
      return null;
    }
  }

  /// `GET /api/device-keys/acks?since=` — the acknowledgements ("It's mine" said on another device,
  /// `viewer/device_ack.dart`) of keys added after entry [since], unchecked: the device log judges each.
  /// Null when there are none to read (a backend from before them, signed out, or unreachable). A short
  /// deadline: while it runs, the read of the log that asked holds back what it says is new.
  Future<List<Object?>?> deviceAcks(int since) async {
    try {
      final res = await _dio.get(
        '/api/device-keys/acks',
        queryParameters: {'since': since},
        options: Options(receiveTimeout: const Duration(seconds: 5)),
      );
      if (res.statusCode != 200) return null;
      final data = unwrapApiResponse(res);
      final acks = data is Map ? data['acks'] : null;
      return acks is List ? acks.cast<Object?>() : null;
    } catch (_) {
      return null;
    }
  }

  /// `POST /api/device-keys/acks` — share this phone's "It's mine" for a device with the account's
  /// other devices. False when the backend did not keep it (or predates it).
  Future<bool> postDeviceAck(DevAck ack) async {
    try {
      final res = await _dio.post(
        '/api/device-keys/acks',
        data: {'ack': ack.toJson()},
      );
      return res.statusCode == 200;
    } catch (_) {
      return false;
    }
  }

  /// `GET /api/device-keys/seen` — when each key last opened a session, `{pub: ms}`; empty when it
  /// cannot be read. A hint for offering to remove apps not used in a long while.
  Future<Map<String, int>> deviceKeysSeen() async {
    try {
      final res = await _dio.get('/api/device-keys/seen');
      if (res.statusCode != 200) return const {};
      final data = unwrapApiResponse(res);
      final seen = data is Map ? data['seen'] : null;
      return {
        if (seen is Map)
          for (final e in seen.entries)
            if (e.key is String && e.value is int)
              e.key as String: e.value as int,
      };
    } catch (_) {
      return const {};
    }
  }

  // -- signing a computer in by its QR (backend routes/qrSignIn.ts) --

  /// What is asking to sign in: `{label, kind, country?, ipHint?, sameNetwork, status}`.
  Future<Map<String, dynamic>> signInLookup(String code) async {
    final res = await _dio.post('/api/auth/qr/lookup', data: {'code': code});
    return Map<String, dynamic>.from(unwrapApiResponse(res) as Map);
  }

  Future<void> approveSignIn(String code) async {
    unwrapApiResponse(
      await _dio.post('/api/auth/qr/approve', data: {'code': code}),
    );
  }

  Future<void> denySignIn(String code) async {
    unwrapApiResponse(
      await _dio.post('/api/auth/qr/deny', data: {'code': code}),
    );
  }

  /// A sign-in already approved for this account, for a device with no screen to show a QR on:
  /// `{ticket, expiresIn}`. Handed to the device over its setup hotspot; it spends it once it is
  /// on the person's Wi-Fi (`harness login --ticket`).
  Future<Map<String, dynamic>> boxTicket() async {
    final res = await _dio.post('/api/auth/box/ticket', data: const {});
    return Map<String, dynamic>.from(unwrapApiResponse(res) as Map);
  }

  // -- the desk: the account's tabs, the same on every computer --

  /// `{revision, tabs}` as the backend holds it (its `routes/desk.ts`); null on
  /// a backend that predates the desk (404) or a session it will not take
  /// (401) — the phone then has no tabs to show and swipes the whole account,
  /// as it did before the desk existed.
  Future<Map<String, dynamic>?> desk() async {
    final res = await _dio.get('/api/desk');
    if (res.statusCode == 404 || res.statusCode == 401) return null;
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  /// Apply [ops] to the desk; answers the desk as it is afterwards. Null under
  /// the same two conditions as [desk].
  Future<Map<String, dynamic>?> deskOps(List<Map<String, dynamic>> ops) async {
    final res = await _dio.post(
      '/api/desk/ops',
      data: {'ops': ops},
      options: Options(headers: {'x-adapter-local': '1'}),
    );
    if (res.statusCode == 404 || res.statusCode == 401) return null;
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  // -- the zoo: the account's daemons and eggs (daemons/README.md), its own document --

  /// `{revision, zoo}` (the backend's `routes/zoo.ts`); null on a backend that
  /// predates the zoo (404) or a session it will not take (401) — the phone
  /// then draws no daemon at all.
  Future<Map<String, dynamic>?> zoo() async {
    final res = await _dio.get('/api/zoo');
    if (res.statusCode == 404 || res.statusCode == 401) return null;
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  /// Apply [ops] in order; answers `{revision, zoo, hatched, grants,
  /// levelUps}`. Null under the same two conditions as [zoo].
  Future<Map<String, dynamic>?> zooOps(List<Map<String, dynamic>> ops) async {
    final res = await _dio.post(
      '/api/zoo/ops',
      data: {'ops': ops},
      options: Options(headers: {'x-adapter-local': '1'}),
    );
    if (res.statusCode == 404 || res.statusCode == 401) return null;
    return unwrapApiResponse(res) as Map<String, dynamic>?;
  }

  // -- voice (backend only: the viewer's own SSO session signs it) --

  /// A take's upload with no byte moving for this long is given up. The system takes up to about 1 MB ahead of the
  /// network, so a slow upload that moves shows in jumps: at 200 kbit/s it was silent for up to 16 s, longer on a
  /// slower link.
  static const uploadStall = Duration(seconds: 60);

  /// The longest a take's upload may run while it moves: the backend ends a request at 5 minutes.
  static const uploadLimit = Duration(minutes: 4, seconds: 30);

  static const _stalled = 'stalled';

  /// The words in one WAV recording, in [lang] — `POST /api/voice/stt`, the
  /// endpoint the dial's recordings reach through the CLI, called here with the
  /// token this viewer already holds.
  ///
  /// [lang] must be one the backend serves (`VOICE_WAV_LANGS` in the backend's
  /// `lib/deepgramWav.ts`); anything else is transcribed as English there.
  ///
  /// The answer's `fallback` says the backend offers a second transcriber for this clip; with
  /// [fallback] the clip goes to that one first (`fallback=1`). [cancel] stops the upload, and
  /// the backend's work on it, once nobody waits for the words.
  ///
  /// The upload ends when no byte moves for [uploadStall] (a send timeout, which may pass), and
  /// after [uploadLimit] of moving ([VoiceUploadSlowException]).
  Future<({String transcript, bool fallback})> transcribeVoice(
    Uint8List wav, {
    required String lang,
    bool fallback = false,
    CancelToken? cancel,
  }) async {
    if (cancel?.cancelError case final calledOff?) throw calledOff;
    final body = multipartFileBody(
      field: 'file',
      filename: 'voice.wav',
      fileContentType: 'audio/wav',
      file: wav,
      boundary: 'harness-${DateTime.now().microsecondsSinceEpoch}',
    );
    // The backend waits on the transcription provider before it answers. The second transcriber
    // gets 90 s on a five-minute clip before the backend falls through to the first, so that call
    // waits longer.
    final answerWait = Duration(minutes: fallback ? 3 : 2);
    // A token of its own: the caller reads its own, cancelled, as the take called off.
    final upload = CancelToken();
    final calledOff = cancel?.whenCancel.asStream().listen(
      (error) => upload.cancel(error.error),
    );
    Timer? stall;
    Timer? limit;
    // A 401 sends the body again: its first bytes start both once more.
    void moved(int sent, int total) {
      stall?.cancel();
      if (sent < total) {
        limit ??= Timer(
          uploadLimit,
          () => upload.cancel(const VoiceUploadSlowException()),
        );
      } else {
        limit?.cancel();
        limit = null;
      }
      // The last bytes are handed over before they have left, and nothing tells when they do. Only
      // this timer gets the answer's own wait then: the limit is on the upload, and has ended.
      final wait = sent < total ? uploadStall : uploadStall + answerWait;
      stall = Timer(wait, () => upload.cancel(_stalled));
    }

    final Response res;
    try {
      res = await _dio.post(
        '/api/voice/stt',
        queryParameters: {'lang': lang, if (fallback) 'fallback': '1'},
        data: body.bytes,
        cancelToken: upload,
        onSendProgress: moved,
        options: Options(
          contentType: body.contentType,
          receiveTimeout: answerWait,
        ),
      );
    } on DioException catch (error) {
      if (error.error case final VoiceUploadSlowException slow) throw slow;
      if (!identical(error.error, _stalled)) rethrow;
      throw DioException.sendTimeout(
        timeout: uploadStall,
        requestOptions: error.requestOptions,
      );
    } finally {
      stall?.cancel();
      limit?.cancel();
      unawaited(calledOff?.cancel());
    }
    if (res.statusCode == 429) throw _voiceLimit(res);
    // A 401 that stood only because the refresh, or the second sending, failed on the way.
    if (res.requestOptions.extra[BearerAuthInterceptor.retryErrorKey]
        case final Object error) {
      throw error is DioException
          ? error
          : DioException(requestOptions: res.requestOptions, error: error);
    }
    final data = unwrapApiResponse(res) as Map<String, dynamic>;
    return (
      transcript: (data['transcript'] as String? ?? '').trim(),
      fallback: data['fallback'] == true,
    );
  }
}

/// `/api/voice/stt`'s 429, read from its envelope: `RATE_LIMITED`, or `DAILY_VOICE_LIMIT_REACHED`
/// with its `resetAt`.
VoiceLimitException _voiceLimit(Response res) {
  final body = res.data;
  final error = body is Map ? body['error'] : null;
  final details = error is Map ? error : const {};
  final message = details['message'];
  final reset = details['resetAt'];
  return VoiceLimitException(
    message is String && message.isNotEmpty ? message : 'Request failed (429)',
    daily: details['code'] == 'DAILY_VOICE_LIMIT_REACHED',
    resetAt: reset is String ? DateTime.tryParse(reset) : null,
  );
}

/// The session itself refused, which waiting will not mend: the backend's 401 after the token was
/// refreshed, or a session gone for good before the request left.
bool _refusedSession(Object error) =>
    error is ApiException && error.status == 401 ||
    error is DioException &&
        error.error is DirectAuthException &&
        (error.error as DirectAuthException).signedOut;

class ApiException implements Exception {
  final String message;
  final int? status;
  ApiException(this.message, {this.status});
  @override
  String toString() => message;
}

/// `/api/voice/stt`'s 429: the voice limits said no, a final answer the take is not kept for — the
/// per-minute count of clips, or the day's voice spent ([daily], until [resetAt]).
class VoiceLimitException extends ApiException {
  VoiceLimitException(super.message, {required this.daily, this.resetAt})
    : super(status: 429);

  final bool daily;
  final DateTime? resetAt;
}

/// A take's upload moved all along and still ran out of time ([ApiClient.uploadLimit]): sent again
/// at once it would again.
class VoiceUploadSlowException implements Exception {
  const VoiceUploadSlowException();

  @override
  String toString() => 'the upload ran out of time';
}

/// Unwraps the backend's `{success, data, error}` envelope, which both legs
/// speak: the CLI's loopback server mirrors it, and the viewer's own auth calls
/// (`viewer/direct_auth_api.dart`) read it straight from the backend.
dynamic unwrapApiResponse(Response res) {
  final body = res.data;
  if (body is Map && body['success'] == true) {
    return body['data'];
  }
  final error = body is Map ? body['error'] : null;
  final serverMessage = error is Map ? error['message'] : null;
  throw ApiException(
    serverMessage is String && serverMessage.isNotEmpty
        ? serverMessage
        : 'Request failed (${res.statusCode})',
    status: res.statusCode,
  );
}

/// A short explanation of a failed request to the Harness backend.
String describeApiError(Object error) {
  if (error is ApiException) return error.message;
  if (error is DioException) {
    switch (error.type) {
      case DioExceptionType.connectionError:
        return 'could not reach Harness. Check your connection and try again.';
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        final limit = error.requestOptions.receiveTimeout?.inSeconds;
        return 'Harness did not answer'
            '${limit == null ? '' : ' within ${limit}s'}. Try again in a moment.';
      case DioExceptionType.badResponse:
        return 'Harness answered '
            '${error.response?.statusCode ?? 'with an error'}.';
      case DioExceptionType.badCertificate:
      case DioExceptionType.cancel:
      case DioExceptionType.transformTimeout:
      case DioExceptionType.unknown:
        return error.message ?? error.error?.toString() ?? 'request failed';
    }
  }
  return '$error';
}
