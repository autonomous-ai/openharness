import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../phone_edge/edge_fixture.dart';

/// A machine's socket as the app holds it, with what a stale-socket redial reads made settable:
/// whether it is up, whether it can dial again, when it last heard its machine, and how a question
/// down it ends. A redial is counted, never dialled.
class _HeldConn extends EdgeConn {
  bool ready = true;
  bool redials = true;
  DateTime? heard;

  /// When the relay last carried something from the machine ([WsConn.lastHeardOverRelayAt]).
  DateTime? heardOverRelay;
  int redialled = 0;
  int parkedRechecksPaused = 0;

  /// The line died under an open socket: every question runs out its time.
  bool dead = false;

  /// Thrown at every question instead of an answer.
  Object? refuses;

  /// How long each question was willing to wait for its answer.
  final List<Duration> waits = [];

  /// The questions a return asked, by their payloads.
  List<Map<String, dynamic>> get questions =>
      payloads['terminal_capabilities'] ?? const [];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'terminal_capabilities') waits.add(timeout);
    if (!dead && refuses == null) {
      return super.request(type, payload: payload, timeout: timeout);
    }
    (payloads[type] ??= []).add(payload);
    if (refuses case final refusal?) throw refusal;
    await Future<void>.delayed(timeout);
    throw WsRequestTimeout(type);
  }

  @override
  bool get isReady => ready;

  @override
  void pauseParkedRecheck() => parkedRechecksPaused++;

  @override
  bool get canForceReconnect => redials;

  @override
  DateTime? get lastHeardFromMachineAt => heard;

  @override
  DateTime? get lastHeardOverRelayAt => heardOverRelay;

  @override
  Future<void> forceReconnect() async => redialled++;
}

/// A socket that still calls itself open but brings nothing from its machine — Wi-Fi giving way to
/// 4G under a phone in a pocket — is dialled again, and the terminals on it are put back once the
/// new one is up: on the way back from the background (`handleAppResumed`), at once or as its
/// question goes unanswered, and when a terminal stream goes quiet with its socket quiet too
/// (`TerminalSession.onTransportSilent`).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late _HeldConn conn;
  late AppNotifier app;

  setUp(() {
    conn = _HeldConn();
    // Signed in, as a phone with terminals open is: a signed-out one has nothing to dial again.
    app = edgeApp(conn: conn)..status = AppStatus.authenticated;
    addTearDown(app.dispose);
  });

  /// A terminal on agent `a`, live and held.
  Future<TerminalSession> attached() => liveTerminal(app, 'a');

  /// The phone in a pocket and back at once, with [threshold] standing in for the half-minute the
  /// redial waits for: zero, any time away counts.
  void awayAndBack({Duration threshold = Duration.zero}) {
    app.resumeRedialAfter = threshold;
    app.handleAppPaused();
    app.handleAppResumed();
  }

  group('back from the background', () {
    test(
      'a socket that heard nothing while the phone was away is dialled '
      'again, and its terminal marked lost so the new socket puts it back',
      () async {
        final session = await attached();
        conn.heard = DateTime(2000);

        awayAndBack();

        expect(conn.redialled, 1);
        expect(session.status, TerminalSessionStatus.error);
        expect(session.errorMessage, 'Connection lost. Reconnecting…');
        // What the reconnect's `connected` reattaches first: the terminal on screen.
        expect(app.stateOf('m')!.pendingOfflineAgentId, 'a');
        // The phone's line went, not the machine: nothing reads "Offline".
        expect(app.stateOf('m')!.nodeOnline, isNot(false));
        // At once: asking it first would cost a dead line three seconds more.
        expect(conn.questions, isEmpty);
      },
    );

    test(
      'a socket that never heard its machine at all is dialled again too',
      () async {
        await attached();
        conn.heard = null;

        awayAndBack();

        expect(conn.redialled, 1);
      },
    );

    test('a glance at another app keeps the socket: shorter than the '
        "daemon's lease, nothing is dialled again", () async {
      final session = await attached();
      conn.heard = DateTime(2000);

      awayAndBack(threshold: const Duration(seconds: 30));

      expect(conn.redialled, 0);
      expect(session.status, TerminalSessionStatus.controlling);
    });

    test('a resume with no pause before it — the shell mounting at launch — '
        'dials nothing again', () async {
      await attached();
      conn.heard = DateTime(2000);
      app.resumeRedialAfter = Duration.zero;

      app.handleAppResumed();

      expect(conn.redialled, 0);
      expect(conn.questions, isEmpty);
    });

    test(
      'only the first pause counts: away is from when the phone left',
      () async {
        await attached();
        conn.heard = DateTime(2000);
        app.resumeRedialAfter = Duration.zero;
        app.handleAppPaused();
        app.handleAppPaused();
        app.handleAppResumed();
        // Spent by that resume: a second resume with no pause is a launch, not a return.
        app.handleAppResumed();

        expect(conn.redialled, 1);
      },
    );

    test('a socket mid-dial is left to its dial', () async {
      final session = await attached();
      conn
        ..heard = DateTime(2000)
        ..ready = false;

      awayAndBack();

      expect(conn.redialled, 0);
      expect(conn.questions, isEmpty);
      expect(session.status, TerminalSessionStatus.controlling);
    });

    test('a socket that cannot dial again is not taken down', () async {
      final session = await attached();
      conn
        ..heard = DateTime(2000)
        ..redials = false;

      awayAndBack();

      expect(conn.redialled, 0);
      expect(session.status, TerminalSessionStatus.controlling);
    });

    test(
      'a phone not signed in dials nothing again, and asks nothing',
      () async {
        await attached();
        conn.heard = DateTime(2000);
        app.status = AppStatus.unauthenticated;

        awayAndBack();
        awayAndBack(threshold: const Duration(seconds: 30));

        expect(conn.redialled, 0);
        expect(conn.questions, isEmpty);
      },
    );

    test('a terminal another app took stays taken while the socket is dialled '
        'again', () async {
      final session = await attached();
      await session.handleFrame('terminal_closed', {
        'streamId': session.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'reason': 'another client connected',
      });
      conn.heard = DateTime(2000);

      awayAndBack();

      expect(conn.redialled, 1);
      // Only the person's own retry may win it back — see `transportLost`.
      expect(session.status, TerminalSessionStatus.takenOver);
      expect(app.stateOf('m')!.pendingOfflineAgentId, isNull);
    });

    test('going to the background stops a socket waiting on a machine that is '
        'off from dialling it on its own', () {
      app.handleAppPaused();
      expect(conn.parkedRechecksPaused, 1);
      // The OS repeating itself pauses again: harmless, nothing is dialled.
      app.handleAppPaused();
      expect(conn.parkedRechecksPaused, 2);
      expect(conn.redialled, 0);
    });
  });

  // What a socket heard after the app left proves nothing: iOS lets an app run for some seconds
  // before it freezes it, and the line can die after. So each line that is up is asked.
  group('the question of a return', () {
    /// [attached], on a fake clock.
    TerminalSession terminal(FakeAsync async) {
      late final TerminalSession session;
      attached().then((opened) => session = opened);
      async.flushMicrotasks();
      return session;
    }

    /// Away and back at once, with a frame heard in the first second away.
    void awayWithAFrame({Duration threshold = Duration.zero}) {
      app.resumeRedialAfter = threshold;
      app.handleAppPaused();
      conn.heard = DateTime.now().add(const Duration(seconds: 1));
      app.handleAppResumed();
    }

    test('a frame in the first second away, then silence: dialled anew once '
        'the question goes unanswered for 3 s, and the terminal marked '
        'lost', () {
      fakeAsync((async) {
        final session = terminal(async);
        conn.dead = true;

        awayWithAFrame();
        async.elapse(const Duration(milliseconds: 2999));
        expect(conn.redialled, 0);
        expect(session.status, TerminalSessionStatus.controlling);

        async.elapse(const Duration(milliseconds: 1));
        expect(conn.redialled, 1);
        expect(session.status, TerminalSessionStatus.error);
        expect(session.errorMessage, 'Connection lost. Reconnecting…');
        expect(app.stateOf('m')!.pendingOfflineAgentId, 'a');
        expect(app.stateOf('m')!.nodeOnline, isNot(false));
      });
    });

    // The system keeps what came before the line died, and hands it over on the return.
    test('a frame from before the line died, read on the return, costs one '
        'question more', () {
      fakeAsync((async) {
        final session = terminal(async);
        conn.dead = true;

        awayWithAFrame();
        conn.heardOverRelay = DateTime.now();
        async.elapse(const Duration(milliseconds: 5999));
        expect(conn.waits, const [Duration(seconds: 3), Duration(seconds: 3)]);
        expect(conn.redialled, 0);
        expect(session.status, TerminalSessionStatus.controlling);

        async.elapse(const Duration(milliseconds: 1));
        expect(conn.redialled, 1);
        expect(session.status, TerminalSessionStatus.error);
        async.elapse(const Duration(seconds: 10));
        expect(conn.questions, hasLength(2));
      });
    });

    test("what the relay carried before the question, and what the terminal's "
        'own link carries after it, say nothing of the line', () {
      fakeAsync((async) {
        terminal(async);
        conn
          ..dead = true
          ..heardOverRelay = DateTime.now();

        awayAndBack(threshold: const Duration(seconds: 30));
        conn.heard = DateTime.now();
        async.elapse(const Duration(seconds: 3));

        expect(conn.questions, hasLength(1));
        expect(conn.redialled, 1);
      });
    });

    for (final (away, threshold) in [
      ('short', const Duration(seconds: 30)),
      ('long', Duration.zero),
    ]) {
      test('an answer keeps the line, terminal and all, after a $away look '
          'away', () {
        fakeAsync((async) {
          final session = terminal(async);

          awayWithAFrame(threshold: threshold);
          async.elapse(const Duration(seconds: 10));

          expect(conn.questions, [
            {'protocolVersion': TerminalSession.protocolVersion},
          ]);
          expect(conn.waits, [const Duration(seconds: 3)]);
          expect(conn.redialled, 0);
          expect(session.status, TerminalSessionStatus.controlling);
        });
      });
    }

    test("an older computer's error is an answer", () {
      fakeAsync((async) {
        final session = terminal(async);
        conn.refuses = const WsRequestFailure(
          responseType: 'terminal_capabilities_result',
          code: 'UNSUPPORTED',
        );

        awayWithAFrame();
        async.elapse(const Duration(seconds: 10));

        expect(conn.questions, hasLength(1));
        expect(conn.redialled, 0);
        expect(session.status, TerminalSessionStatus.controlling);
      });
    });

    test('a line that went under the question is left to its dial', () {
      fakeAsync((async) {
        final session = terminal(async);
        conn.refuses = Exception('WS disconnected');

        awayWithAFrame();
        async.elapse(const Duration(seconds: 10));

        expect(conn.questions, hasLength(1));
        expect(conn.redialled, 0);
        expect(session.status, TerminalSessionStatus.controlling);
      });
    });

    test('a line that came up meanwhile is not taken down for the question '
        'of the one before', () {
      fakeAsync((async) {
        terminal(async);
        conn.dead = true;

        awayWithAFrame();
        async.elapse(const Duration(seconds: 1));
        app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
        app.connectionStatusForTest('m', ConnectionStatus.connected);
        async.elapse(const Duration(seconds: 3));

        expect(conn.redialled, 0);
      });
    });

    test('a short look away on a line that heard nothing is asked too', () {
      fakeAsync((async) {
        terminal(async);
        conn
          ..heard = DateTime(2000)
          ..dead = true;

        awayAndBack(threshold: const Duration(seconds: 30));
        expect(conn.redialled, 0);
        async.elapse(const Duration(seconds: 3));

        expect(conn.redialled, 1);
      });
    });

    test('a machine with no terminal attached is asked, and dialled anew '
        'only as it does not answer', () {
      fakeAsync((async) {
        conn.heard = DateTime(2000);

        awayAndBack();
        async.elapse(const Duration(seconds: 3));
        expect(conn.questions, hasLength(1));
        expect(conn.redialled, 0);

        conn.dead = true;
        awayAndBack();
        expect(conn.redialled, 0);
        async.elapse(const Duration(seconds: 3));
        expect(conn.questions, hasLength(2));
        expect(conn.redialled, 1);
      });
    });

    test('paused again before the answer: nothing is dialled in the '
        'pocket', () {
      fakeAsync((async) {
        final session = terminal(async);
        conn.dead = true;

        awayWithAFrame();
        async.elapse(const Duration(seconds: 1));
        app.handleAppPaused();
        async.elapse(const Duration(minutes: 1));

        expect(conn.redialled, 0);
        expect(session.status, TerminalSessionStatus.controlling);
      });
    });

    test('three returns in a row leave one question that counts, and one '
        'dial', () {
      fakeAsync((async) {
        terminal(async);
        conn.dead = true;

        for (var back = 0; back < 3; back++) {
          awayWithAFrame();
          async.elapse(const Duration(seconds: 1));
        }
        expect(conn.questions, hasLength(3));
        // The first two run out here, two and one second after the third was asked.
        async.elapse(const Duration(milliseconds: 1999));
        expect(conn.redialled, 0);

        async.elapse(const Duration(milliseconds: 1));
        expect(conn.redialled, 1);
        async.elapse(const Duration(seconds: 10));
        expect(conn.redialled, 1);
      });
    });

    test('the app switcher alone asks nothing', () {
      fakeAsync((async) {
        terminal(async);
        conn.dead = true;
        app.resumeRedialAfter = Duration.zero;

        app.handleAppInactive();
        app.handleAppResumed();
        async.elapse(const Duration(seconds: 10));

        expect(conn.questions, isEmpty);
        expect(conn.redialled, 0);
      });
    });
  });

  group('a terminal stream and its socket gone quiet', () {
    /// A terminal the app opened itself, so it carries the app's own hooks.
    Future<TerminalSession> opened() async {
      app.stateOf('m')!.terminalCapabilityAvailable = true;
      await app.selectAgent('m', 'a');
      final session = app.paneOfAgent('m', 'a')?.session;
      expect(session, isNotNull, reason: 'the app opened a terminal');
      return session!;
    }

    test("the app's hook dials the socket again and marks the machine's "
        'terminals lost', () async {
      final session = await opened();

      expect(session.onTransportSilent!(), isTrue);

      expect(conn.redialled, 1);
      expect(session.status, TerminalSessionStatus.error);
      expect(session.errorMessage, 'Connection lost. Reconnecting…');
      expect(app.stateOf('m')!.nodeOnline, isNot(false));
    });

    test('its hook asks the socket the app holds when it last heard the '
        'machine', () async {
      final session = await opened();
      final heard = DateTime(2024, 5, 6);
      conn.heard = heard;

      expect(session.lastHeardFromMachine!(), heard);
    });

    test(
      'declined while the socket is mid-dial: nothing is taken down, and the '
      'stream keeps its own repair',
      () async {
        final session = await opened();
        final before = session.status;
        conn.ready = false;

        expect(session.onTransportSilent!(), isFalse);

        expect(conn.redialled, 0);
        expect(session.status, before);
      },
    );

    test('declined when the socket cannot dial again', () async {
      final session = await opened();
      conn.redials = false;

      expect(session.onTransportSilent!(), isFalse);
      expect(conn.redialled, 0);
    });
  });
}
