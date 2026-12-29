import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'viewer_app_fixture.dart';

/// A machine whose relay session has gone stale: the transport still calls
/// itself connected, and every request into it runs out its clock.
///
/// This is the shape of the real failure — a relayed machine's own Harness
/// restarting drops its in-memory session without ever closing the socket, so
/// nothing fires `onDone` and no screen goes wrong. Measured on a phone at 16
/// minutes of a frozen agent list, with the desk tab holding those agents
/// drawn as an empty tab.
///
/// The agent list is a 5-minute safety net now, too far apart to notice that in
/// time, so a silence watch does: a machine the relay has carried nothing from
/// for 2 minutes gets a small probe, and two probe timeouts in a row redial it.
void main() {
  final epoch = DateTime.utc(2026, 12, 14, 12);

  /// A signed-in phone whose one machine, `m`, is connected at 0:00, on a fake clock the agent
  /// list and the silence watch both read. The machine-list re-reads are put a day off, so nothing
  /// but the list and the watch talks to `m`.
  ViewerRig phone(FakeAsync async) {
    final rig = viewerApp();
    rig.app.syncClock = () => async.getClock(epoch).now();
    rig.conns['m'] = _P2pConn(clock: () => rig.app.syncClock());
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    rig.app
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.app.bootstrap();
    async.flushMicrotasks();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    async.flushMicrotasks();
    return rig;
  }

  /// To [time] since the test began.
  void at(FakeAsync async, Duration time) => async.elapse(time - async.elapsed);

  Duration minutes(int m, [int s = 0]) => Duration(minutes: m, seconds: s);

  /// The relay carrying a push from `m` now.
  void pushFrom(ViewerRig rig) =>
      rig.conn('m').heardOverRelay = rig.app.syncClock();

  /// Every request to `m` runs out its clock, as on a stale session.
  void stale(ScriptedConn conn) {
    Future<Map<String, dynamic>> timesOut(String type) async {
      await Future<void>.delayed(conn.timeouts[type]!);
      throw WsRequestTimeout(type);
    }

    conn.answers['agents_list'] = (_) => timesOut('agents_list');
    conn.answers['terminal_capabilities'] = (_) =>
        timesOut('terminal_capabilities');
  }

  /// The probes' outcomes in turn; past the last, each probe is answered.
  void probesGo(ScriptedConn conn, List<_Probe> outcomes) {
    conn.answers['terminal_capabilities'] = (_) async {
      final next = outcomes.isEmpty ? _Probe.answered : outcomes.removeAt(0);
      switch (next) {
        case _Probe.answered:
          return capabilities();
        case _Probe.timesOut:
          await Future<void>.delayed(AppNotifier.staleProbeTimeout);
          throw const WsRequestTimeout('terminal_capabilities');
        case _Probe.refused:
          throw refusal('BUSY');
      }
    };
  }

  /// The silence watch's own timers: one per machine it watches.
  int watches(FakeAsync async) => async.pendingTimers
      .where(
        (timer) =>
            timer.isPeriodic &&
            timer.duration == AppNotifier.silenceCheckInterval,
      )
      .length;

  group('the silence watch', () {
    test('a relay session gone stale is redialled within 3 min 20 s of its '
        'last frame', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');

        at(async, minutes(1, 1));
        pushFrom(rig);
        stale(conn);

        at(async, minutes(4, 19));
        expect(conn.redials, 0);
        at(async, minutes(4, 21));
        expect(conn.redials, 1);
        expect(rig.app.stateOf('m')!.nodeOnline, isFalse);

        // Up again, and still stale a minute on: dialled again, not left on one attempt.
        rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
        at(async, minutes(5, 21));
        expect(conn.redials, 2);

        rig.app.dispose();
      });
    });

    test('a machine that pushes gets no probe', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;

        for (var t = 90; t <= 3600; t += 90) {
          at(async, Duration(seconds: t));
          pushFrom(rig);
        }

        expect(conn.payloadsOf('terminal_capabilities').length, before);
        expect(conn.redials, 0);

        rig.app.dispose();
      });
    });

    test('a quiet machine that answers is probed at most 30 times an hour', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;

        at(async, const Duration(hours: 1));

        final probes = conn.payloadsOf('terminal_capabilities').length - before;
        expect(probes, inInclusiveRange(1, 30));
        expect(conn.redials, 0);

        rig.app.dispose();
      });
    });

    test('one timeout sends the second probe at once; its answer starts the '
        'count over', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        int probes() =>
            conn.payloadsOf('terminal_capabilities').length - before;
        final outcomes = [
          _Probe.timesOut,
          _Probe.answered,
          _Probe.timesOut,
          _Probe.answered,
        ];
        probesGo(conn, outcomes);

        at(async, minutes(2, 9));
        expect(probes(), 1);
        at(async, minutes(2, 10));
        expect(
          probes(),
          2,
          reason: 'the second probe goes as the first times out',
        );
        expect(conn.redials, 0);

        // One more timeout later is one, not the second of two.
        at(async, const Duration(hours: 1));
        expect(outcomes, isEmpty);
        expect(conn.redials, 0);
        expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

        rig.app.dispose();
      });
    });

    test('a frame heard after the probe went is a slow machine, not a stale '
        'one', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        stale(conn);

        at(async, minutes(2));
        expect(conn.payloadsOf('terminal_capabilities').length, before + 1);
        at(async, minutes(2, 5));
        pushFrom(rig);

        at(async, minutes(2, 30));
        expect(conn.payloadsOf('terminal_capabilities').length, before + 1);
        expect(conn.redials, 0);

        rig.app.dispose();
      });
    });

    test('a failure other than a timeout starts the count over', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        probesGo(conn, [
          _Probe.timesOut,
          _Probe.refused,
          _Probe.timesOut,
          _Probe.answered,
        ]);

        at(async, minutes(3, 11));
        expect(conn.payloadsOf('terminal_capabilities').length, before + 4);
        expect(conn.redials, 0);
        expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

        rig.app.dispose();
      });
    });

    test('one probe in flight per machine', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        stale(conn);
        at(async, const Duration(seconds: 30));
        conn.heardOverRelay = null;

        rig.app.checkSilenceForTest('m');
        rig.app.checkSilenceForTest('m');
        async.flushMicrotasks();

        expect(conn.payloadsOf('terminal_capabilities').length, before + 1);

        rig.app.dispose();
      });
    });

    test('the probe asks with protocolVersion, and its answer changes no '
        'terminal state', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        conn.answers['terminal_capabilities'] = (_) => {'available': false};

        at(async, minutes(2));

        final probes = conn.payloadsOf('terminal_capabilities');
        expect(probes, hasLength(before + 1));
        // A write guest's path answers nothing without it, and the healthy session would be
        // redialled every few minutes.
        expect(probes.last, {
          'protocolVersion': TerminalSession.protocolVersion,
        });
        expect(
          conn.timeouts['terminal_capabilities'],
          AppNotifier.staleProbeTimeout,
        );
        expect(rig.app.stateOf('m')!.terminalCapabilityAvailable, isTrue);

        rig.app.dispose();
      });
    });

    test('in a pocket nothing is checked; a probe that timed out there sends '
        'no second one', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        int probes() =>
            conn.payloadsOf('terminal_capabilities').length - before;
        stale(conn);

        at(async, minutes(2));
        expect(probes(), 1);
        at(async, minutes(2, 5));
        rig.app.handleAppPaused();

        at(async, minutes(3));
        expect(probes(), 1, reason: 'no second probe from a pocket');
        expect(conn.redials, 0);
        at(async, minutes(63));
        expect(probes(), 1);
        expect(conn.redials, 0);

        // Back, the line is asked at once, and dialled anew as it does not answer: long before the
        // watch's first look.
        rig.app.handleAppResumed();
        at(async, minutes(63, 2));
        expect(probes(), 2);
        expect(conn.redials, 0);
        at(async, minutes(63, 3));
        expect(probes(), 2);
        expect(conn.redials, 1);

        rig.app.dispose();
      });
    });

    test('a pocket\'s timeout is forgotten once the relay is heard again; a '
        'later silence needs two timeouts of its own', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        int probes() =>
            conn.payloadsOf('terminal_capabilities').length - before;
        // The second is the return's own question.
        final outcomes = [
          _Probe.timesOut,
          _Probe.answered,
          _Probe.timesOut,
          _Probe.answered,
        ];
        probesGo(conn, outcomes);

        // The first probe times out in a pocket: one counted.
        at(async, minutes(2));
        expect(probes(), 1);
        at(async, minutes(2, 5));
        rig.app.handleAppPaused();
        at(async, minutes(10));
        rig.app.handleAppResumed();

        // Back in front, a push: the watch finds the relay heard.
        at(async, minutes(10, 30));
        pushFrom(rig);
        at(async, minutes(12, 59));
        expect(probes(), 2);

        // The relay goes quiet; one slow probe is one timeout, not the second of two.
        at(async, minutes(13, 10));
        expect(probes(), 4, reason: 'the timeout sends a second probe');
        expect(outcomes, isEmpty);
        expect(conn.redials, 0);
        expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

        rig.app.dispose();
      });
    });

    test('a heard time after now counts as silence', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        final before = conn.payloadsOf('terminal_capabilities').length;
        stale(conn);
        at(async, const Duration(seconds: 30));
        // The phone's clock set back a day after this frame was heard.
        conn.heardOverRelay = rig.app.syncClock().add(const Duration(days: 1));

        at(async, minutes(1));
        expect(conn.payloadsOf('terminal_capabilities').length, before + 1);
        at(async, minutes(1, 20));
        expect(conn.redials, 1, reason: 'a frame from the future is no answer');

        rig.app.dispose();
      });
    });

    group('the watch stops with the list', () {
      void stopsWith(void Function(ViewerRig rig) stop) {
        fakeAsync((async) {
          final rig = phone(async);
          final conn = rig.conn('m');
          expect(watches(async), 1);
          final before = conn.payloadsOf('terminal_capabilities').length;

          stop(rig);
          async.flushMicrotasks();
          // At once, not at its next look.
          expect(watches(async), 0);
          at(async, const Duration(hours: 1));

          expect(watches(async), 0);
          expect(conn.payloadsOf('terminal_capabilities').length, before);

          rig.app.dispose();
        });
      }

      test('a socket that drops', () {
        stopsWith(
          (rig) => rig.app.connectionStatusForTest(
            'm',
            ConnectionStatus.reconnecting,
          ),
        );
      });

      test('a machine that leaves the account', () {
        stopsWith((rig) {
          rig.api.onMachines = () async => const [];
          rig.app.refreshMachines();
        });
      });

      test('a sign-out', () {
        stopsWith((rig) => rig.app.logout());
      });
    });
  });

  group('the agent list', () {
    test('two list timeouts in a row no longer redial', () {
      fakeAsync((async) {
        final rig = phone(async);
        final conn = rig.conn('m');
        conn.answers['agents_list'] = (_) =>
            throw const WsRequestTimeout('agents_list');

        rig.app.syncAgentsForTest('m');
        async.flushMicrotasks();
        rig.app.syncAgentsForTest('m');
        async.flushMicrotasks();

        // Stale detection is the silence watch's: a list that times out is only a list.
        expect(conn.redials, 0);
        expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

        rig.app.dispose();
      });
    });

    // A list read times out; whether its machine is slow or gone is told by what the machine
    // sealed since the list was asked, over the relay or the P2P link.
    group('a list read that times out', () {
      /// A reload of `m`'s list that answers nothing for 10 s; 5 s in, [heard] runs.
      ViewerRig reloadTimesOut(
        FakeAsync async,
        void Function(ViewerRig rig) heard,
      ) {
        final rig = phone(async);
        rig.conn('m').answers['agents_list'] = (_) async {
          await Future<void>.delayed(const Duration(seconds: 5));
          heard(rig);
          await Future<void>.delayed(const Duration(seconds: 5));
          throw const WsRequestTimeout('agents_list');
        };
        rig.app.reloadMachineData('m');
        async.elapse(const Duration(seconds: 11));
        return rig;
      }

      test('with a relay frame heard after it was asked, the machine is slow, '
          'not gone', () {
        fakeAsync((async) {
          final rig = reloadTimesOut(async, pushFrom);

          expect(rig.conn('m').redials, 0);
          expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

          rig.app.dispose();
        });
      });

      test('with only P2P bytes heard after it was asked, the machine is '
          'slow, not gone', () {
        fakeAsync((async) {
          final rig = reloadTimesOut(
            async,
            (rig) =>
                (rig.conn('m') as _P2pConn).heardOverP2p = rig.app.syncClock(),
          );

          // The machine answers by either path (owner, 2026-10-01); a stale relay session behind
          // it is the silence watch's to find.
          expect(rig.conn('m').redials, 0);
          expect(rig.app.stateOf('m')!.nodeOnline, isTrue);

          rig.app.dispose();
        });
      });
    });
  });
}

/// What one probe of the silence watch meets.
enum _Probe { answered, timesOut, refused }

/// `m`'s socket, whose machine may also stream a terminal over the P2P link: bytes that way move
/// [WsConn.lastHeardFromMachineAt] and never [WsConn.lastHeardOverRelayAt], as on a real socket.
class _P2pConn extends ScriptedConn {
  _P2pConn({super.clock});

  DateTime? heardOverP2p;

  @override
  bool get canForceReconnect => true;

  @override
  DateTime? get lastHeardFromMachineAt {
    final relay = heardOverRelay;
    final p2p = heardOverP2p;
    if (relay == null || p2p == null) return relay ?? p2p;
    return p2p.isAfter(relay) ? p2p : relay;
  }
}
