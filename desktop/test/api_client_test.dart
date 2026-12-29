import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/e2ee/primitives.dart' show hmacSha256;
import 'package:harness/ws/daemon_pipe_record.dart';
import 'package:harness/ws/local_daemon_transport.dart';
import 'package:harness/ws/trusted_pipe.dart';
import 'package:harness/ws/windows_pipe.dart';

/// The daemon's pipe: it proves itself, takes the request, and closes with no answer.
class _DroppingPipe implements PipeStream {
  _DroppingPipe(this.token);

  final Uint8List token;
  final _out = StreamController<Uint8List>();

  @override
  Stream<Uint8List> get input => _out.stream;

  @override
  Future<void> close() async {
    if (!_out.isClosed) unawaited(_out.close());
  }

  @override
  void add(List<int> bytes) {
    final text = utf8.decode(bytes);
    if (text.startsWith('POST')) return unawaited(close());
    final auth = RegExp(
      'x-harness-auth: (.*)\r\n',
      caseSensitive: false,
    ).firstMatch(text)?.group(1);
    if (auth == null) return;
    final proof = [
      for (final b in hmacSha256(token, [
        0,
        ...utf8.encode(auth.substring(0, 64)),
      ]))
        b.toRadixString(16).padLeft(2, '0'),
    ].join();
    _out.add(
      utf8.encode(
        'HTTP/1.1 200 OK\r\nx-harness-proof: $proof\r\ncontent-length: 2\r\n\r\n{}',
      ),
    );
  }
}

void main() {
  // Deliberately plain tests: no widget binding's HTTP override to hide the
  // account-lifecycle fixture's inherited calls into the real local daemon.
  for (final url in [
    AppConfig.dev.localCliBaseUrl,
    'http://localhost:18473',
    'http://[::1]:18473',
    AppConfig.defaultApiUrl,
  ]) {
    test(
      'test API refuses live reads and writes before opening HTTP: $url',
      () async {
        var clients = 0;
        await HttpOverrides.runZoned(
          () async {
            final api = ApiClient(
              config: AppConfig(
                apiBaseUrl: AppConfig.defaultApiUrl,
                localCliBaseUrl: url,
              ),
              session: AuthSession(),
            );
            final blocked = isA<DioException>().having(
              (error) => error.error.toString(),
              'reason',
              contains('access to live services is disabled'),
            );
            await expectLater(api.desk(), throwsA(blocked));
            await expectLater(
              api.deskOps([
                {'op': 'seed', 'tabs': []},
              ]),
              throwsA(blocked),
            );
            expect(clients, 0);
          },
          createHttpClient: (_) {
            clients++;
            throw StateError('A test attempted to open a real HTTP client');
          },
        );
      },
    );
  }

  ApiClient over(LocalDaemonTransport transport) => ApiClient(
    config: const AppConfig(
      apiBaseUrl: 'http://127.0.0.1:1',
      localCliBaseUrl: 'http://127.0.0.1:28999',
    ),
    session: AuthSession(),
    localTransport: transport,
  );

  // Dart has no such socket on Windows: the daemon's pipe is there instead.
  test('a removal cut off on the daemon’s own socket is not confirmed; one it never got is not asked for', () async {
    final dir = Directory('/tmp').createTempSync('b');
    final path = '${dir.path}/d.sock';
    final server = await HttpServer.bind(
      InternetAddress(path, type: InternetAddressType.unix),
      0,
    );
    var asked = 0;
    server.listen((request) async {
      await request.drain<void>();
      asked++;
      (await request.response.detachSocket(writeHeaders: false)).destroy();
    });
    ApiClient overSocket() =>
        over(LocalDaemonTransport(candidate: () => path)..useSocket());
    expect(await overSocket().daemonRemoveDevice('k'), 'UNCONFIRMED');
    expect(asked, 1);
    await server.close(force: true);
    // The daemon stops while the request is still being written.
    final stopping = await ServerSocket.bind(
      InternetAddress('${dir.path}/s.sock', type: InternetAddressType.unix),
      0,
    );
    stopping.listen(
      (socket) => socket.listen((_) => socket.destroy(), onError: (_) {}),
    );
    final cutOff = over(
      LocalDaemonTransport(candidate: () => '${dir.path}/s.sock')..useSocket(),
    );
    expect(await cutOff.daemonRemoveDevice('k' * 5000000), 'UNCONFIRMED');
    await stopping.close();
    expect(await overSocket().daemonRemoveDevice('k'), 'UNAVAILABLE');
    // The log keeps such a failure's words: never where the socket is.
    await expectLater(
      overSocket().machines(),
      throwsA(
        predicate((Object e) => !'$e'.contains(dir.path), 'names no path'),
      ),
    );
    dir.deleteSync(recursive: true);
  }, skip: Platform.isWindows);

  test('a removal cut off on the daemon’s own pipe is not confirmed; one it never got is not asked for', () async {
    final token = Uint8List.fromList(List.generate(32, (i) => i));
    ApiClient overPipe(PipeStream Function() dial) => over(
      LocalDaemonTransport(
        trustedPipe: TrustedPipe(
          lookup: () => DaemonPipeRecord(
            pipePath: r'\\.\pipe\harness-' + 'a' * 32,
            pipeId: 'a' * 32,
            token: token,
          ),
          dial: (_) async => dial(),
        ),
      ),
    );
    expect(
      await overPipe(() => _DroppingPipe(token)).daemonRemoveDevice('k'),
      'UNCONFIRMED',
    );
    expect(
      await overPipe(() => throw const PipeAbsent('p')).daemonRemoveDevice('k'),
      'UNAVAILABLE',
    );
  });

  test('a removal nobody answered for is not confirmed; one never asked for, or refused, says why', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    (int, String)? answer = (503, 'GATEWAY_UNAVAILABLE');
    String? detail;
    server.listen((request) async {
      await request.drain<void>();
      if (answer case (final status, final error)?) {
        // Nothing is kept for the next call: one sent on a connection that has just ended may have been
        // heard, so it is not one the daemon never got.
        request.response
          ..persistentConnection = false
          ..statusCode = status
          ..headers.contentType = ContentType.json
          ..write(jsonEncode({'error': error, 'detail': ?detail}));
        await request.response.close();
      } else {
        // Asked for, and then no answer.
        (await request.response.detachSocket(writeHeaders: false)).destroy();
      }
    });
    final api = ApiClient(
      config: AppConfig(
        apiBaseUrl: 'http://127.0.0.1:1',
        localCliBaseUrl: 'http://127.0.0.1:${server.port}',
      ),
      session: AuthSession(),
    );
    expect(await api.daemonRemoveDevice('k'), 'UNCONFIRMED');
    answer = (504, 'UNCONFIRMED');
    expect(await api.daemonRemoveDevice('k'), 'UNCONFIRMED');
    answer = null;
    expect(await api.daemonRemoveDevice('k'), 'UNCONFIRMED');
    // A busy backend is no answer for now.
    detail = 'RATE_LIMITED';
    answer = (409, 'REFUSED');
    expect(await api.daemonRemoveDevice('k'), 'UNCONFIRMED');
    detail = 'FORBIDDEN';
    expect(await api.daemonRemoveDevice('k'), 'REFUSED');
    answer = (409, 'NOT_ACTIVE');
    expect(await api.daemonRemoveDevice('k'), 'NOT_ACTIVE');
    await server.close(force: true);
    expect(await api.daemonRemoveDevice('k'), 'UNAVAILABLE');
  });

  test(
    'account experiment writes include identity and the local proxy header',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final seen = <(String, String, String?, String)>[];
      final snapshot = {
        'accountId': 'account-a',
        'revision': 1,
        'features': {'focus_bar_creature': false, 'share_button': true},
      };
      final subscription = server.listen((request) async {
        seen.add((
          request.method,
          request.uri.path,
          request.headers.value('x-adapter-local'),
          await utf8.decoder.bind(request).join(),
        ));
        request.response
          ..headers.contentType = ContentType.json
          ..write(jsonEncode({'success': true, 'data': snapshot}));
        await request.response.close();
      });
      try {
        final api = ApiClient(
          config: AppConfig(
            apiBaseUrl: 'http://unused.invalid',
            localCliBaseUrl: 'http://127.0.0.1:${server.port}',
          ),
          session: AuthSession(),
        );
        expect(await api.experimentalSettings(), snapshot);
        expect(
          await api.setExperimentalSetting('account-a', 'share_button', true),
          snapshot,
        );
        expect(seen, [
          ('GET', '/api/experimental-settings', null, ''),
          (
            'PATCH',
            '/api/experimental-settings',
            '1',
            jsonEncode({
              'accountId': 'account-a',
              'feature': 'share_button',
              'enabled': true,
            }),
          ),
        ]);
      } finally {
        await subscription.cancel();
        await server.close(force: true);
      }
    },
  );

  test(
    'Agent Messages: 404 is a daemon without them, 401 and 503 are a moment',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      var status = 200;
      final seen = <(String, String, String?, String)>[];
      final subscription = server.listen((request) async {
        seen.add((
          request.method,
          request.uri.path,
          request.headers.value('x-adapter-local'),
          await utf8.decoder.bind(request).join(),
        ));
        request.response
          ..statusCode = status
          ..headers.contentType = ContentType.json
          ..write(
            jsonEncode(
              status == 200
                  ? {
                      'success': true,
                      'data': {'revision': 1, 'machines': [], 'tabs': []},
                    }
                  : {
                      'success': false,
                      'error': {'message': 'Not now'},
                    },
            ),
          );
        await request.response.close();
      });
      try {
        final api = ApiClient(
          config: AppConfig(
            apiBaseUrl: 'http://unused.invalid',
            localCliBaseUrl: 'http://127.0.0.1:${server.port}',
          ),
          session: AuthSession(),
        );
        expect(await api.readAgentMessageTabs(), {
          'revision': 1,
          'machines': [],
          'tabs': [],
        });
        expect(seen.last.$1, 'GET');
        expect(seen.last.$2, '/api/agent-messages');
        status = 404;
        expect(await api.readAgentMessageTabs(), isNull);
        for (final transient in [401, 503]) {
          status = transient;
          await expectLater(
            api.readAgentMessageTabs(),
            throwsA(
              isA<ApiException>().having((e) => e.status, 'status', transient),
            ),
          );
        }
      } finally {
        await subscription.cancel();
        await server.close(force: true);
      }
    },
  );

  test('machine request hits the local CLI proxy, not the backend, with no credential', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final paths = <String>[];
    final hadAuthHeaders = <bool>[];
    final subscription = server.listen((request) async {
      paths.add(request.uri.path);
      hadAuthHeaders.add(request.headers.value('authorization') != null);
      request.response
        ..statusCode = HttpStatus.ok
        ..headers.contentType = ContentType.json
        ..write(
          jsonEncode({
            'success': true,
            'data': {
              'machines': [
                {
                  'machineId': 'machine-1',
                  'computerId': '0123456789abcdef0123456789abcdef',
                  'authMode': 'remote',
                  'status': 'online',
                },
              ],
            },
          }),
        );
      await request.response.close();
    });

    try {
      final api = ApiClient(
        config: AppConfig(
          apiBaseUrl: 'http://unused.invalid',
          localCliBaseUrl: 'http://127.0.0.1:${server.port}',
        ),
        session: AuthSession(),
      );
      final machines = await api.machines();

      expect(paths, ['/api/machines', '/api/harness-shares']);
      expect(hadAuthHeaders, [false, false]);
      expect(machines.single.machineId, 'machine-1');
      expect(machines.single.computerId, '0123456789abcdef0123456789abcdef');
    } finally {
      await subscription.cancel();
      await server.close(force: true);
    }
  });

  test('review writes carry the local header the CLI requires; reads do not need it', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final seen = <(String, String, String?)>[];
    final subscription = server.listen((request) async {
      seen.add((
        request.method,
        request.uri.path,
        request.headers.value('x-adapter-local'),
      ));
      await utf8.decoder.bind(request).join();
      request.response
        ..statusCode = HttpStatus.ok
        ..headers.contentType = ContentType.json
        ..write(
          jsonEncode({
            'success': true,
            'data': {'ok': true},
          }),
        );
      await request.response.close();
    });
    try {
      final api = ApiClient(
        config: AppConfig(
          apiBaseUrl: 'http://unused.invalid',
          localCliBaseUrl: 'http://127.0.0.1:${server.port}',
        ),
        session: AuthSession(),
      );
      await api.storeRatings();
      await api.putStoreReview('autonomous/typst', rating: 5, title: ' Great ');
      await api.deleteStoreReview('autonomous/typst');
      expect(seen, [
        ('GET', '/api/store/ratings', null),
        ('PUT', '/api/store/harnesses/autonomous/typst/review', '1'),
        ('DELETE', '/api/store/harnesses/autonomous/typst/review', '1'),
      ]);
    } finally {
      await subscription.cancel();
      await server.close(force: true);
    }
  });

  test('shared discovery keeps offline grants through outages, clears revoked entries and supports older daemons', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    var shareStatus = 200;
    var shares = <Map<String, dynamic>>[
      {
        'machineId': 'shared',
        'shared': true,
        'authMode': 'remote',
        'status': 'offline',
        'ownerName': 'D',
        'name': 'Studio',
        'shares': [
          {
            'id': 'grant',
            'agentId': 'agent',
            'name': 'Climate dashboard',
            'engine': 'codex',
            'expiresAt': '2027-01-01T00:00:00Z',
          },
        ],
      },
      {
        'machineId': 'owned',
        'shared': true,
        'authMode': 'remote',
        'shares': [],
      },
    ];
    server.listen((request) async {
      final sharing = request.uri.path == '/api/harness-shares';
      request.response.statusCode = sharing ? shareStatus : 200;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'success': shareStatus == 200 || !sharing,
          'data': {
            'machines': sharing
                ? shares
                : [
                    {
                      'machineId': 'owned',
                      'authMode': 'remote',
                      'name': 'This computer',
                    },
                  ],
          },
          'error': {'code': 'UNAVAILABLE', 'message': 'Temporary outage'},
        }),
      );
      await request.response.close();
    });
    try {
      var now = DateTime(2026, 10, 28, 12);
      final api = ApiClient(
        config: AppConfig(
          apiBaseUrl: 'http://unused.invalid',
          localCliBaseUrl: 'http://127.0.0.1:${server.port}',
        ),
        session: AuthSession(),
        clock: () => now,
      );
      final first = await api.machines();
      expect(first.map((m) => m.machineId), ['owned', 'shared']);
      final shared = first.last;
      expect(shared.isShared, isTrue);
      expect(shared.status, 'offline');
      expect(shared.ownerName, 'D');
      expect(shared.sharedHarnesses.single.agentId, 'agent');
      expect(
        shared.copyWith(name: 'Updated').sharedHarnesses.single.id,
        'grant',
      );
      // An outage keeps the grants last read, and is not a stale list that recovery reads again.
      api.sharesChanged();
      shareStatus = 503;
      expect((await api.machines()).last.machineId, 'shared');
      expect(api.lastMachinesStale, isFalse);
      // Taken back: read once the wait after the outage is over.
      now = now.add(ApiClient.sharesRetryDelays.first);
      shareStatus = 200;
      shares = [];
      expect((await api.machines()).map((m) => m.machineId), ['owned']);
      expect(api.lastMachinesStale, isFalse);
      api.sharesChanged();
      shareStatus = 404;
      expect((await api.machines()).single.machineId, 'owned');
      expect(api.lastMachinesStale, isFalse);
      api.sharesChanged();
      shareStatus = 401;
      await expectLater(api.machines(), throwsA(isA<ApiException>()));
    } finally {
      await server.close(force: true);
    }
  });

  test('shares are read again after 15 minutes, not 5, unless a push says they changed', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    var sharesReads = 0;
    server.listen((request) async {
      if (request.uri.path == '/api/harness-shares') sharesReads++;
      request.response.headers.contentType = ContentType.json;
      request.response.write(
        jsonEncode({
          'success': true,
          'data': {'machines': []},
        }),
      );
      await request.response.close();
    });
    try {
      final t0 = DateTime(2026, 12, 14, 12);
      var now = t0;
      final api = ApiClient(
        config: AppConfig(
          apiBaseUrl: 'http://unused.invalid',
          localCliBaseUrl: 'http://127.0.0.1:${server.port}',
        ),
        session: AuthSession(),
        clock: () => now,
      );
      await api.machines();
      expect(sharesReads, 1);
      now = t0.add(const Duration(minutes: 5));
      await api.machines();
      expect(sharesReads, 1);
      now = t0.add(const Duration(minutes: 14, seconds: 59));
      await api.machines();
      expect(sharesReads, 1);
      now = t0.add(const Duration(minutes: 15));
      await api.machines();
      expect(sharesReads, 2);
      // A push that the shares changed reads them at the next machine read, whatever the interval.
      api.sharesChanged();
      now = t0.add(const Duration(minutes: 16));
      await api.machines();
      expect(sharesReads, 3);
    } finally {
      await server.close(force: true);
    }
  });

  group('describeApiError', () {
    final options = RequestOptions(
      path: '/api/machines',
      receiveTimeout: const Duration(seconds: 30),
    );
    test('names the leg that failed instead of quoting Dio', () {
      expect(
        describeApiError(
          DioException(
            requestOptions: options,
            type: DioExceptionType.receiveTimeout,
            message:
                'The request took longer than 0:00:30.000000 to receive data.',
          ),
        ),
        'the local Harness service did not answer within 30s — the Harness '
        'backend is probably slow right now. Retry in a moment.',
      );
      expect(
        describeApiError(
          DioException(
            requestOptions: options,
            type: DioExceptionType.connectionError,
          ),
        ),
        startsWith('the local Harness service is not answering on its port.'),
      );
    });
    test(
      'passes the backend sentence the daemon forwarded straight through',
      () {
        expect(
          describeApiError(
            ApiException(
              'The Harness backend did not answer GET /api/machines within 20s. Try again in a moment.',
              status: 504,
            ),
          ),
          'The Harness backend did not answer GET /api/machines within 20s. Try again in a moment.',
        );
        expect(describeApiError(StateError('odd')), 'Bad state: odd');
      },
    );
  });

  test('only transient connection and gateway errors qualify for recovery', () {
    for (final status in [502, 503, 504]) {
      expect(
        isTransientApiError(ApiException('unavailable', status: status)),
        isTrue,
      );
    }
    for (final status in [400, 401, 403, 404]) {
      expect(
        isTransientApiError(ApiException('refused', status: status)),
        isFalse,
      );
    }
    final options = RequestOptions(path: '/api/machines');
    expect(
      isTransientApiError(
        DioException(
          requestOptions: options,
          type: DioExceptionType.connectionTimeout,
        ),
      ),
      isTrue,
    );
    expect(
      isTransientApiError(
        DioException(requestOptions: options, type: DioExceptionType.cancel),
      ),
      isFalse,
    );
    expect(isTransientApiError(StateError('invalid response')), isFalse);
  });
}
