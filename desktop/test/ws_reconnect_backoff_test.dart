import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart' show ConnectionStatus;
import 'package:harness/ws/ws_conn.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

/// How long the fake backend takes to answer or drop a socket.
const _latency = Duration(milliseconds: 50);

/// A backend socket that answers after [_latency]: either the machine's
/// `connected` and then a drop ([readyFirst]), or a close straight away.
class _Socket implements WebSocketChannel {
  _Socket({
    required this.closeWith,
    required this.readyFirst,
    this.closeReasonWith,
    this.upFor = _latency,
  });

  final int closeWith;
  final bool readyFirst;

  /// The reason its close gives, as the daemon's relay names one (`MACHINE_OFFLINE`).
  final String? closeReasonWith;

  /// How long a socket that came up stays up before the drop. Null stays up until the test drops it.
  final Duration? upFor;
  final _down = StreamController<dynamic>();
  late final _sink = _Sink(this);
  int? _closeCode;
  String? _closeReason;

  @override
  Future<void> get ready => Future<void>.delayed(_latency);
  @override
  Stream<dynamic> get stream => _down.stream;
  @override
  WebSocketSink get sink => _sink;
  @override
  int? get closeCode => _closeCode;
  @override
  String? get closeReason => _closeReason;

  void _selected(String machineId) {
    Timer(_latency, () {
      if (readyFirst) {
        _down.add(
          jsonEncode({
            'type': 'connected',
            'payload': {'machineId': machineId},
          }),
        );
      }
      final up = readyFirst ? upFor : _latency;
      if (up != null) Timer(up, () => _drop(closeWith, closeReasonWith));
    });
  }

  void _drop(int code, [String? reason]) {
    if (_down.isClosed) return;
    _closeCode = code;
    _closeReason = reason;
    unawaited(_down.close());
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Sink implements WebSocketSink {
  _Sink(this._socket);
  final _Socket _socket;

  @override
  void add(dynamic data) {
    final frame = jsonDecode(data as String) as Map<String, dynamic>;
    if (frame['type'] == 'machine_select') {
      _socket._selected((frame['payload'] as Map)['machineId'] as String);
    }
  }

  @override
  Future<void> close([int? closeCode, String? closeReason]) async =>
      _socket._drop(closeCode ?? 1000);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// A [WsConn] to the backend whose every socket is a [_Socket].
class _Rig {
  _Rig({
    required int closeWith,
    bool readyFirst = false,
    Random? random,
    bool refreshFails = false,
    Duration Function()? now,
  }) {
    conn = WsConn(
      wsBaseUrl: 'wss://backend.test',
      autonomousEnv: 'prod',
      machineId: 'm1',
      accessTokenProvider: (force, _) async {
        if (force) {
          refreshes++;
          if (refreshFails) throw StateError('refresh failed');
          token = 'tok-$refreshes';
        }
        return token;
      },
      onAuthFailure: authFailures.add,
      onEvent: (_) {},
      onStatus: statuses.add,
      random: random,
      openSocket: (uri, protocols) {
        dials.add(protocols?.single);
        dialedAt.add(now?.call() ?? Duration.zero);
        final hold = holdNextFor;
        holdNextFor = null;
        return _Socket(
          closeWith: closeWith,
          readyFirst: readyFirst,
          upFor: hold ?? _latency,
        );
      },
    );
  }

  late final WsConn conn;
  final dials = <String?>[];
  final dialedAt = <Duration>[];

  /// Keeps the next socket up this long before it is dropped.
  Duration? holdNextFor;
  final authFailures = <String>[];
  final statuses = <ConnectionStatus>[];
  var token = 'tok-0';
  var refreshes = 0;
}

/// A [WsConn] to this computer's daemon for a relayed machine, whose relay answers every select
/// with [refuseReason] until the test sets [accept]: then the machine says `connected`, and the
/// socket stays up until the test drops it.
class _LocalRig {
  _LocalRig(FakeAsync async) {
    conn = WsConn(
      wsBaseUrl: 'wss://unused.test',
      autonomousEnv: 'prod',
      machineId: 'm1',
      accessTokenProvider: (_, _) async => 'unused',
      onAuthFailure: (_) {},
      onEvent: (_) {},
      onStatus: (_) {},
      transportKind: WsTransportKind.localPlaintext,
      localWsUri: Uri.parse('ws://127.0.0.1:1/api/local-ws'),
      allowLocalTcpFixture: true,
      openSocket: (uri, protocols) {
        dialedAt.add(async.elapsed);
        final socket = accept
            ? _Socket(closeWith: 1000, readyFirst: true, upFor: null)
            : _Socket(
                closeWith: 1011,
                readyFirst: false,
                closeReasonWith: refuseReason,
              );
        sockets.add(socket);
        return socket;
      },
    );
  }

  late final WsConn conn;
  final dialedAt = <Duration>[];
  final sockets = <_Socket>[];
  var accept = false;
  var refuseReason = 'MACHINE_OFFLINE';

  /// The gaps between consecutive dials from the [from]th on.
  List<Duration> gapsFrom(int from) => [
    for (var i = from + 1; i < dialedAt.length; i++)
      dialedAt[i] - dialedAt[i - 1],
  ];
}

void main() {
  for (final (name, random) in [
    ('any', null),
    ('the shortest', _Fixed(0)),
    ('the longest', _Fixed(1)),
  ]) {
    test('a socket that comes up and is dropped again redials only a handful of times a minute '
        '($name jitter)', () {
      fakeAsync((async) {
        final rig = _Rig(closeWith: 1006, readyFirst: true, random: random);
        unawaited(rig.conn.connect());
        async.elapse(const Duration(minutes: 1));
        expect(rig.dials.length, lessThanOrEqualTo(8));

        // Steady state: after the first minute the pace is the 30 s ceiling, give or take jitter.
        final before = rig.dials.length;
        async.elapse(const Duration(minutes: 5));
        expect(rig.dials.length - before, inInclusiveRange(9, 20));
        unawaited(rig.conn.close());
      });
    });
  }

  test('a socket that closes before it is up redials only a handful of times a minute', () {
    fakeAsync((async) {
      final rig = _Rig(closeWith: 1013);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(minutes: 1));
      expect(rig.dials.length, lessThanOrEqualTo(8));
      unawaited(rig.conn.close());
    });
  });

  test('a connection that stayed up for a minute retries its next drop promptly again', () {
    fakeAsync((async) {
      final rig = _Rig(
        closeWith: 1006,
        readyFirst: true,
        now: () => async.elapsed,
      );
      unawaited(rig.conn.connect());
      // Back off to the 30 s ceiling first, then let the next socket stay up for two minutes.
      async.elapse(const Duration(minutes: 3));
      rig.holdNextFor = const Duration(minutes: 2);
      final healthy = rig.dials.length;
      async.elapse(const Duration(minutes: 3));
      expect(rig.dials.length, greaterThan(healthy + 1));
      final gap = rig.dialedAt[healthy + 1] - rig.dialedAt[healthy];
      // Up two minutes, then at most the first step's second, not the 15-30 s ceiling.
      expect(gap, lessThan(const Duration(minutes: 2, seconds: 2)));
      unawaited(rig.conn.close());
    });
  });

  test('a short-lived connection keeps backing off', () {
    fakeAsync((async) {
      final rig = _Rig(
        closeWith: 1006,
        readyFirst: true,
        now: () => async.elapsed,
      );
      unawaited(rig.conn.connect());
      async.elapse(const Duration(minutes: 3));
      rig.holdNextFor = const Duration(seconds: 20);
      final brief = rig.dials.length;
      async.elapse(const Duration(minutes: 2));
      final gap = rig.dialedAt[brief + 1] - rig.dialedAt[brief];
      expect(gap, greaterThan(const Duration(seconds: 20 + 15)));
      unawaited(rig.conn.close());
    });
  });

  test('reconnect delays are jittered, so many tabs dropped at once do not return together', () {
    final delays = {
      for (var seed = 0; seed < 20; seed++)
        reconnectDelay(4, Random(seed)).inMilliseconds,
    };
    expect(delays.length, greaterThan(10));
    for (final delay in delays) {
      // The fourth attempt waits between half of 8 s and 8 s.
      expect(delay, inInclusiveRange(4000, 8000));
    }
  });

  test('reconnect delays double and stop at 30 s', () {
    Duration low(int attempt) => reconnectDelay(attempt, _Fixed(0));
    Duration high(int attempt) => reconnectDelay(attempt, _Fixed(1));
    expect(low(1), const Duration(milliseconds: 500));
    expect(high(1), const Duration(seconds: 1));
    expect(low(2), const Duration(seconds: 1));
    expect(high(3), const Duration(seconds: 4));
    expect(low(6), const Duration(seconds: 15));
    expect(high(6), const Duration(seconds: 30));
    expect(high(40), const Duration(seconds: 30));
    expect(low(40), const Duration(seconds: 15));
  });

  test(
    '4401 refreshes once; a refused fresh token stops and asks for sign-in',
    () {
      fakeAsync((async) {
        final rig = _Rig(closeWith: 4401);
        unawaited(rig.conn.connect());
        async.elapse(const Duration(minutes: 1));
        expect(rig.refreshes, 1);
        expect(rig.dials, ['tok-0', 'tok-1']);
        expect(rig.authFailures, hasLength(1));
        expect(rig.conn.isClosed, isTrue);
        expect(rig.statuses.last, ConnectionStatus.disconnected);
      });
    },
  );

  test(
    '4401 after a refreshed token served a working connection refreshes again',
    () {
      fakeAsync((async) {
        final rig = _Rig(closeWith: 4401, readyFirst: true);
        unawaited(rig.conn.connect());
        async.elapse(const Duration(minutes: 1));
        // Each socket was up before the backend said the token expired: never a sign-out, and
        // never a refresh loop either.
        expect(rig.authFailures, isEmpty);
        expect(rig.refreshes, greaterThanOrEqualTo(2));
        expect(rig.dials.length, lessThanOrEqualTo(8));
        unawaited(rig.conn.close());
      });
    },
  );

  // #5297: a list read that lands while a wake's dial is in flight, before the relay answers, must
  // still read the machine as parked, or it sets the machine online and its tiles flip once more.
  test('a parked connection reads parked through its own dials until a socket connects', () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isTrue);

      rig.conn.listed(online: true);
      async.flushMicrotasks();
      expect(rig.dialedAt, hasLength(2));
      async.elapse(const Duration(milliseconds: 10));
      expect(rig.conn.isParked, isTrue, reason: 'the dial is in flight');
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isTrue, reason: 'the relay parked it again');

      rig.accept = true;
      rig.conn.listed(online: true);
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isFalse);
      expect(rig.conn.isReady, isTrue);

      final dials = rig.dialedAt.length;
      rig.conn.listed(online: true);
      async.elapse(const Duration(seconds: 1));
      expect(rig.dialedAt, hasLength(dials), reason: 'it is up: no dial');
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  test('a close for another reason ends the park', () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isTrue);

      rig.refuseReason = 'rejected';
      rig.conn.listed(online: true);
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isFalse);
      final dials = rig.dialedAt.length;
      async.elapse(const Duration(seconds: 60));
      expect(rig.dialedAt.length, greaterThan(dials), reason: 'its backoff');
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  // #5297: a park that ends on another close forgets the list's word, or the machine's next park
  // would hold its rechecks at 30 s on a word no list has said since.
  test("a close for another reason forgets the list's word", () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isParked, isTrue);

      rig.refuseReason = 'rejected';
      rig.conn.listed(online: true);
      for (var i = 0; i < 1000 && rig.conn.isParked; i++) {
        async.elapse(const Duration(milliseconds: 1));
      }
      expect(rig.conn.isParked, isFalse, reason: 'the wake was rejected');

      rig.refuseReason = 'MACHINE_OFFLINE';
      final rejected = rig.dialedAt.length;
      for (var i = 0; i < 60000 && !rig.conn.isParked; i++) {
        async.elapse(const Duration(milliseconds: 1));
      }
      expect(rig.conn.isParked, isTrue, reason: 'its backoff parked again');
      final parkedBy = rig.dialedAt.length - 1;
      expect(parkedBy, greaterThanOrEqualTo(rejected));

      async.elapse(const Duration(minutes: 4));
      expect(
        [for (final gap in rig.gapsFrom(parkedBy).take(3)) gap.inSeconds],
        [30, 60, 120],
      );
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  // #5297: while the list says a parked machine is online its recheck stays at 30 s; the daemon's
  // own relay backoff decides when a dial actually reaches the relay. A machine the list says is
  // off goes back to the waits that double.
  test('while the list says online a parked connection rechecks every 30 s, and once it says '
      'offline the waits double again', () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      rig.conn.listed(online: true);
      async.flushMicrotasks();
      final first = rig.dialedAt.length - 1;
      expect(rig.dialedAt[first], const Duration(seconds: 1));
      async.elapse(const Duration(seconds: 300));

      final gaps = rig.gapsFrom(first);
      expect([for (final gap in gaps) gap.inSeconds], everyElement(30));
      expect(gaps, hasLength(greaterThanOrEqualTo(8)));
      for (var i = first; i < rig.dialedAt.length; i++) {
        final window = rig.dialedAt.where(
          (at) =>
              at >= rig.dialedAt[i] &&
              at < rig.dialedAt[i] + const Duration(seconds: 60),
        );
        expect(window.length, lessThanOrEqualTo(2));
      }

      rig.conn.listed(online: false);
      final offline = rig.dialedAt.length;
      async.elapse(const Duration(minutes: 5));
      expect(
        [for (final gap in rig.gapsFrom(offline).take(2)) gap.inSeconds],
        [60, 120],
      );
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  test("a connect forgets the list's word", () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      rig.conn.listed(online: true);
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isReady, isFalse);

      // The park's own recheck finds it back.
      rig.accept = true;
      async.elapse(const Duration(seconds: 31));
      expect(rig.conn.isReady, isTrue);

      rig.accept = false;
      final dropAt = async.elapsed;
      rig.sockets.last._drop(1011, 'MACHINE_OFFLINE');
      final dropped = rig.dialedAt.length;
      async.elapse(const Duration(minutes: 4));
      final next = rig.dialedAt.sublist(dropped).take(3).toList();
      expect(next, hasLength(3));
      expect(
        [
          (next[0] - dropAt).inSeconds,
          (next[1] - next[0]).inSeconds,
          (next[2] - next[1]).inSeconds,
        ],
        [30, 60, 120],
      );
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  // #5297: the Desktop reads the list while a machine is up too; that word must not carry into
  // the machine's next outage and hold its rechecks at 30 s.
  test('a list read while connected does not hold the next outage at 30 s', () {
    fakeAsync((async) {
      final rig = _LocalRig(async)..accept = true;
      unawaited(rig.conn.connect());
      async.elapse(const Duration(seconds: 1));
      expect(rig.conn.isReady, isTrue);
      rig.conn.listed(online: true);
      async.flushMicrotasks();

      rig.accept = false;
      final dropAt = async.elapsed;
      rig.sockets.last._drop(1011, 'MACHINE_OFFLINE');
      final dropped = rig.dialedAt.length;
      async.elapse(const Duration(minutes: 4));
      final next = rig.dialedAt.sublist(dropped).take(3).toList();
      expect(next, hasLength(3));
      expect(
        [
          (next[0] - dropAt).inSeconds,
          (next[1] - next[0]).inSeconds,
          (next[2] - next[1]).inSeconds,
        ],
        [30, 60, 120],
      );
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });

  // #5297: a recheck counts itself before it dials; a list that says online while that dial is
  // in flight must still start the waits over.
  test('a list that says online while a recheck is in flight keeps the next recheck at 30 s', () {
    fakeAsync((async) {
      final rig = _LocalRig(async);
      unawaited(rig.conn.connect());
      async.elapse(
        const Duration(seconds: 31),
      ); // recheck 1 parked again: next in 60 s
      for (var i = 0; i < 20000 && rig.dialedAt.length < 3; i++) {
        async.elapse(const Duration(milliseconds: 10));
      }
      expect(rig.dialedAt, hasLength(3));
      expect(rig.conn.isParked, isTrue);
      rig.conn.listed(online: true); // recheck 2's dial is in flight
      async.elapse(const Duration(seconds: 1));
      final dials = rig.dialedAt.length;
      expect(dials, 3, reason: 'parked again, no dial yet');
      async.elapse(const Duration(seconds: 31));
      expect(rig.dialedAt, hasLength(dials + 1));
      unawaited(rig.conn.close());
      async.flushMicrotasks();
    });
  });
}

class _Fixed implements Random {
  _Fixed(this.value);
  final double value;
  @override
  double nextDouble() => value;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
