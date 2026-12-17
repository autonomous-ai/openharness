import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/viewer/direct_auth_api.dart'
    show DirectAuthException;

import '../voice_fakes.dart' show MemoryKeyValueStore;

/// The harnesses other accounts share with this one, read from `/api/harness-shares` as the desktop
/// reads them (`desktop/lib/api/api_client.dart`): the real client over an in-process backend,
/// counting its GETs under a fake clock.
void main() {
  late _Backend backend;
  late _Tokens tokens;
  late DateTime now;
  late ApiClient api;

  setUp(() {
    backend = _Backend();
    tokens = _Tokens();
    now = DateTime.utc(2026, 12, 17, 9);
    api = ApiClient(
      config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
      session: AuthSession(storage: MemoryKeyValueStore()),
      auth: tokens,
      httpClientAdapter: backend,
      clock: () => now,
    );
  });

  int gets() => backend.paths.where((p) => p == '/api/harness-shares').length;
  List<String> ids(List<Machine> machines) => [
    for (final m in machines) m.machineId,
  ];

  test('reads each row: machine, owner and grants, names made plain', () async {
    backend.serve([
      _row(
        'om',
        name: '\u202EAnn\nMac',
        ownerName: 'Ann\u200B',
        shares: [
          _grant(
            '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
            'x',
            name: 'Fix\u2066 login\r',
            permission: 'write',
          ),
          _grant('7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a', 'y'),
          _grant(
            '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f',
            'z',
            permission: 'WRITE',
          ),
        ],
      ),
    ]);

    final [m] = await api.harnessShares();

    expect(
      (m.machineId, m.shared, m.name, m.ownerName),
      ('om', true, 'Ann Mac', 'Ann'),
    );
    expect(
      [
        for (final s in m.shares)
          (s.id, s.agentId, s.name, s.engine, s.permission, s.canWrite),
      ],
      [
        (
          '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
          'x',
          'Fix login',
          'claude',
          'write',
          true,
        ),
        (
          '7d1e2f3a-4b5c-4d6e-8f9a-0b1c2d3e4f5a',
          'y',
          'Fix login',
          'claude',
          'read',
          false,
        ),
        (
          '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f',
          'z',
          'Fix login',
          'claude',
          'read',
          false,
        ),
      ],
    );
    expect(m.shares.first.expiresAt, DateTime.utc(2027, 1, 15));
    expect(m.shares.first.ownerPublicKey, '${'A' * 43}=');
  });

  test(
    'a grant\'s engine is made plain, being another account\'s too',
    () async {
      backend.serve([
        _row('om', shares: [_grant('g1', 'x', engine: '\u202Eco\u200Bdex\n')]),
      ]);

      final [m] = await api.harnessShares();

      expect(m.shares.single.engine, 'codex');
    },
  );

  test('every row is another account\'s, whether it says so or not', () async {
    backend.serve([
      {..._row('om', name: 'Ann\u0007Mac', ownerName: 'Ann\u202D')}
        ..remove('shared'),
    ]);

    final [m] = await api.harnessShares();

    expect((m.shared, m.name, m.ownerName), (true, 'Ann Mac', 'Ann'));
  });

  test('a malformed grant or row is skipped, the rest kept', () async {
    final good = _grant('g2', 'y');
    backend.serve([
      'not a row',
      {..._row('nameless')}..remove('machineId'),
      _row(
        'om',
        shares: [
          {..._grant('g0', 'w')}..remove('id'),
          {..._grant('g1', 'x'), 'id': 7},
          {..._grant('g3', 'v')}..remove('agentId'),
          {..._grant('g4', 'u'), 'expiresAt': 'soon'},
          {..._grant('g5', 't'), 'name': null},
          'not a grant',
          good,
        ],
      ),
      // Nothing left of it to show: no machine without a harness.
      _row(
        'on',
        shares: [
          {..._grant('g6', 's')}..remove('id'),
        ],
      ),
    ]);

    final shared = await api.harnessShares();

    expect(
      [
        for (final m in shared)
          '${m.machineId}: ${[for (final s in m.shares) s.id].join(', ')}',
      ],
      ['om: g2'],
    );
  });

  test(
    'a row with a field of the wrong type is skipped, the rest kept',
    () async {
      backend.serve([
        {..._row('n'), 'name': 7},
        {..._row('s'), 'status': true},
        {
          ..._row('k'),
          'sessionKind': const ['team'],
        },
        _row('om'),
      ]);

      expect(ids(await api.harnessShares()), ['om']);
    },
  );

  test(
    'reads at most once in 15 minutes unless a push says the shares changed',
    () async {
      backend.serve([_row('om')]);
      expect(ids(await api.harnessShares()), ['om']);

      backend.serve([_row('om2')]);
      now = now.add(const Duration(minutes: 14, seconds: 59));
      expect(ids(await api.harnessShares()), ['om']);
      expect(gets(), 1);

      api.sharesChanged();
      expect(ids(await api.harnessShares()), ['om2']);
      expect(gets(), 2);
      await api.harnessShares();
      expect(gets(), 2);

      now = now.add(const Duration(minutes: 15));
      await api.harnessShares();
      expect(gets(), 3);
    },
  );

  test(
    'a failed read keeps the last answer and waits 1, 2, then 5 minutes',
    () async {
      backend.serve([_row('om')]);
      await api.harnessShares();

      // Each step: the time since the last failed read, whether this call reads, and what it answers.
      backend.fail(500);
      now = now.add(const Duration(minutes: 15));
      expect(ids(await api.harnessShares()), ['om']);
      expect(gets(), 2);

      Future<void> after(Duration wait, {required int reads}) async {
        now = now.add(wait - const Duration(seconds: 1));
        expect(ids(await api.harnessShares()), ['om']);
        expect(gets(), reads - 1, reason: 'not yet, ${wait.inMinutes} min');
        now = now.add(const Duration(seconds: 1));
        expect(ids(await api.harnessShares()), ['om']);
        expect(gets(), reads, reason: 'after ${wait.inMinutes} min');
      }

      await after(const Duration(minutes: 1), reads: 3);
      // A push waits for the wait to end, as the desktop's does.
      api.sharesChanged();
      await after(const Duration(minutes: 2), reads: 4);
      await after(const Duration(minutes: 5), reads: 5);
      await after(const Duration(minutes: 5), reads: 6);

      backend.serve([_row('om2')]);
      now = now.add(const Duration(minutes: 5));
      expect(ids(await api.harnessShares()), ['om2']);
      expect(gets(), 7);
      // Answered: the next read is 15 minutes on, not 1.
      now = now.add(const Duration(minutes: 14));
      await api.harnessShares();
      expect(gets(), 7);
    },
  );

  test('a failure before any answer throws, until a read answers', () async {
    backend.fail(500);
    await expectLater(api.harnessShares(), throwsA(isA<ApiException>()));
    expect(gets(), 1);

    // Inside the wait there is no answer to stand in: the failure again, with no read.
    now = now.add(const Duration(seconds: 59));
    await expectLater(api.harnessShares(), throwsA(isA<ApiException>()));
    expect(gets(), 1);

    backend.serve([_row('om')]);
    now = now.add(const Duration(seconds: 1));
    expect(ids(await api.harnessShares()), ['om']);
    expect(gets(), 2);
  });

  test(
    'a refused session is thrown, never covered by the last answer',
    () async {
      backend.serve([_row('om')]);
      await api.harnessShares();

      api.sharesChanged();
      backend.fail(401);
      await expectLater(
        api.harnessShares(),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 401)),
      );

      tokens.signedOut = true;
      await expectLater(
        api.harnessShares(),
        throwsA(
          isA<DioException>().having(
            (e) => e.error,
            'error',
            isA<DirectAuthException>(),
          ),
        ),
      );

      // Neither waits as a failed read does: signed in again, the shares are read at once.
      tokens.signedOut = false;
      backend.serve([_row('om2')]);
      expect(ids(await api.harnessShares()), ['om2']);
    },
  );

  test('404 reads as no shares', () async {
    backend.fail(404);
    expect(await api.harnessShares(), isEmpty);
    await api.harnessShares();
    expect(gets(), 1);
  });

  test('two reads at once make one GET', () async {
    backend.serve([_row('om')]);
    backend.holding = true;
    final first = api.harnessShares();
    final second = api.harnessShares();
    await pumpEventQueue();
    expect(gets(), 1);

    backend.release();
    expect(ids(await first), ['om']);
    expect(ids(await second), ['om']);
    expect(gets(), 1);
  });

  test(
    'a push while a read is in flight reads again once it ends, never joins it',
    () async {
      backend.serve([_row('om')]);
      backend.holding = true;
      final first = api.harnessShares();
      await pumpEventQueue();

      // Its answer may predate what the push says changed.
      api.sharesChanged();
      final second = api.harnessShares();
      await pumpEventQueue();
      expect(gets(), 1, reason: 'one read at a time');

      backend.release();
      expect(ids(await first), ['om']);
      backend.serve([_row('om2')]);
      await pumpEventQueue();
      expect(gets(), 2);
      backend.release();
      expect(ids(await second), ['om2']);

      // Both covered: nothing more to read.
      backend.holding = false;
      expect(ids(await api.harnessShares()), ['om2']);
      expect(gets(), 2);
    },
  );

  test('a read in flight across resetAccountCache is dropped', () async {
    backend.serve([_row('om')]);
    backend.holding = true;
    final before = api.harnessShares();
    await pumpEventQueue();

    api.resetAccountCache();
    final after = api.harnessShares();
    await pumpEventQueue();
    expect(gets(), 2, reason: 'the new account reads its own');

    backend.release();
    await expectLater(before, throwsStateError);
    // The dropped read ending leaves the new account's read in flight, still joined.
    final joined = api.harnessShares();
    await pumpEventQueue();
    expect(gets(), 2);

    backend.serve([_row('om2')]);
    backend.release();
    expect(ids(await after), ['om2']);
    expect(ids(await joined), ['om2']);

    backend.holding = false;
    expect(ids(await api.harnessShares()), ['om2']);
    expect(gets(), 2);
  });

  test('keeps at most 1,000 grants', () async {
    List<Map<String, Object?>> grants(String prefix, int count) => [
      for (var i = 0; i < count; i++) _grant('$prefix$i', '$prefix-agent-$i'),
    ];
    backend.serve([
      _row('a', shares: grants('a', 700)),
      _row('b', shares: grants('b', 500)),
      _row('c', shares: grants('c', 1)),
    ]);

    final shared = await api.harnessShares();

    expect(
      [for (final m in shared) (m.machineId, m.shares.length)],
      [('a', 700), ('b', 300)],
    );
    expect(shared.last.shares.last.id, 'b299');
  });
}

Map<String, Object?> _grant(
  String id,
  String agentId, {
  String name = 'Fix login',
  String engine = 'claude',
  String? permission,
}) => {
  'id': id,
  'agentId': agentId,
  'name': name,
  'engine': engine,
  'ownerPublicKey': '${'A' * 43}=',
  'expiresAt': '2027-01-15T00:00:00.000Z',
  'permission': ?permission,
};

/// One row as `backend/src/routes/harnessShares.ts` answers it.
Map<String, Object?> _row(
  String machineId, {
  String name = 'Ann Mac',
  String ownerName = 'Ann',
  List<Object?>? shares,
}) => {
  'machineId': machineId,
  'name': name,
  'authMode': 'remote',
  'status': 'running',
  'shared': true,
  'ownerName': ownerName,
  'shares':
      shares ??
      [
        _grant(
          '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
          'x',
          permission: 'write',
        ),
      ],
};

class _Tokens implements AccessTokenSource {
  bool signedOut = false;

  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async {
    if (signedOut) {
      throw const DirectAuthException('Not signed in.', signedOut: true);
    }
    return 'synthetic-token';
  }
}

/// The backend in-process, after the real client's authentication and serialization: every GET is
/// counted, answered with what it serves when the request is answered, and held while [holding].
class _Backend implements HttpClientAdapter {
  final paths = <String>[];
  var _status = 200;
  Object? _body = {
    'success': true,
    'data': {'machines': <Object?>[]},
  };

  bool holding = false;
  final _held = <Completer<void>>[];

  void serve(List<Object?> machines) {
    _status = 200;
    _body = {
      'success': true,
      'data': {'machines': machines},
    };
  }

  void fail(int status) {
    _status = status;
    _body = {
      'success': false,
      'error': {'message': 'Request failed', 'code': 'E$status'},
    };
  }

  /// Lets the oldest held request through.
  void release() => _held.removeAt(0).complete();

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
    paths.add(options.uri.path);
    if (holding) {
      final gate = Completer<void>();
      _held.add(gate);
      await gate.future;
    }
    return ResponseBody.fromString(
      jsonEncode(_body),
      _status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
