// A watched pane a guest held, whose stream then ended (#5348).
//
// Nobody watches a stream that is gone, so nothing here knows who holds its
// terminal now: the guest, most likely. A gesture aimed elsewhere (a click in
// another pane, a tab switched to) must not take it from them, and a person's
// own open of the pane asks first: it takes only once the answer names a
// holder who is not a guest.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

class _Conn extends WsConn {
  _Conn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final opens = <Map<String, dynamic>>[];

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (type == 'terminal_open') opens.add(payload);
    return true;
  }
}

/// How a watched stream ends.
enum _End { daemonCloses, linkLost, terminalFails }

const _dana = {'kind': 'guest', 'name': 'Dana'};
const _macBookPro = {'kind': 'desktop', 'name': 'MacBook Pro'};

void main() {
  late _Conn conn;

  /// [noTakeover]: whether machine `m`'s daemon can open a terminal without
  /// taking it from whoever holds it.
  AppNotifier rig({bool noTakeover = true}) {
    conn = _Conn();
    final app = createApp(connectionForTest: (_) => conn);
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true
      ..terminalNoTakeoverAvailable = noTakeover
      ..agents = [
        const Agent(id: 'a0', name: 'A0', terminalAvailable: true),
        const Agent(id: 'a1', name: 'A1', terminalAvailable: true),
      ];
    return app;
  }

  Iterable<Map<String, dynamic>> opensOf(String agentId) =>
      conn.opens.where((open) => open['agentId'] == agentId);

  Iterable<Map<String, dynamic>> forcedOf(String agentId) =>
      opensOf(agentId).where((open) => open['takeover'] == true);

  /// What each of [agentId]'s opens claimed, in order.
  List<Object?> claims(String agentId) =>
      opensOf(agentId).map((open) => open['takeover']).toList();

  /// Machine `m` says `a0` is ready, as it does when its link comes back: an
  /// automatic attach of every tile still waiting.
  Future<void> machineAnswers(AppNotifier app) => app.handleEventForTest('m', {
    'type': 'agent_synced',
    'payload': {
      'agent': {
        'id': 'a0',
        'name': 'A0',
        'terminal': {'available': true},
      },
    },
  });

  /// The daemon answers [session]'s latest open with [streamId], and draws it.
  Future<void> answer(
    TerminalSession session,
    String streamId, [
    Map<String, dynamic> extra = const {},
  ]) async {
    await session.handleFrame('terminal_ready', {
      'requestId': opensOf(session.agentId).last['requestId'],
      'protocolVersion': 3,
      'streamId': streamId,
      'agentId': session.agentId,
      ...extra,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: streamId,
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('screen')),
        compressed: false,
        cols: 80,
        rows: 24,
      ),
    );
  }

  /// The daemon refuses [session]'s latest open, a polite one: another client
  /// holds the terminal, and the refusal does not say who.
  Future<void> refuse(TerminalSession session) =>
      session.handleFrame('terminal_error', {
        'requestId': opensOf(session.agentId).last['requestId'],
        'code': 'CONTROL_LEASE_HELD',
      });

  /// `a0`'s tile, with nothing opened yet.
  TerminalSession adopted(AppNotifier app) {
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a0',
      agentName: 'A0',
      engineId: 'codex',
      send: conn.sendTerminalFrame,
      sendBinary: (_) async => true,
      resyncTimeout: const Duration(hours: 1),
    )..keepWatchingAfterTakeover = (by) => by?.kind == 'guest';
    app.adoptSessionForTest(session);
    return session;
  }

  /// `a0` on screen, controlled here, and taken by [takenBy].
  Future<TerminalSession> takenBy(
    AppNotifier app,
    Map<String, String> takenBy,
  ) async {
    final session = adopted(app);
    await session.open();
    await answer(session, 's1');
    await session.handleFrame('terminal_closed', {
      'streamId': 's1',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': takenBy,
    });
    return session;
  }

  /// `a0` on screen, watching Dana: a guest of the shared harness took its
  /// terminal, and the pane kept showing what she does.
  Future<TerminalSession> watchingDana(AppNotifier app) async {
    final session = await takenBy(app, _dana);
    await answer(session, 's2', {'readOnly': true, 'heldBy': _dana});
    expect(session.heldByGuest, isTrue);
    conn.opens.clear();
    return session;
  }

  Future<void> end(TerminalSession session, _End how) async {
    switch (how) {
      case _End.daemonCloses:
        await session.handleFrame('terminal_closed', {
          'streamId': session.streamId,
          'reason': 'tmux pane/control client closed',
        });
      case _End.linkLost:
        session.transportLost();
      case _End.terminalFails:
        await session.handleFrame('terminal_error', {
          'streamId': session.streamId,
          'code': 'TERMINAL_RUNTIME_UNAVAILABLE',
        });
    }
  }

  Future<void> finish(WidgetTester tester, AppNotifier app) async {
    app.dispose();
    // The pane-retry sweep armed by the end above falls due on a disposed
    // app, not at teardown.
    await tester.pump(const Duration(seconds: 20));
  }

  for (final how in _End.values) {
    testWidgets(
      'a click in another pane leaves a closed guest pane alone (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        await end(session, how);

        await app.retakeTakenOverPanes();
        await tester.pump();

        expect(opensOf('a0'), isEmpty);
        await finish(tester, app);
      },
    );

    testWidgets(
      'a tab arrival leaves a closed guest pane alone (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        final tab = app.activeSwarmId;
        await end(session, how);

        app.newSwarm();
        app.selectSwarm(tab);
        await tester.pump();

        expect(forcedOf('a0'), isEmpty);
        await finish(tester, app);
      },
    );

    // A person's own gestures on the closed pane: nobody here can see who
    // holds its terminal now, so each asks before it takes.
    testWidgets('a pick on a closed guest pane asks politely (${how.name})', (
      tester,
    ) async {
      final app = rig();
      final session = await watchingDana(app);
      await end(session, how);

      await app.selectAgent('m', 'a0');
      await tester.pump();

      expect(claims('a0'), [false]);
      await finish(tester, app);
    });

    testWidgets(
      'Reconnect on a closed guest pane asks politely too (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        await end(session, how);

        await app.selectAgent('m', 'a0', takeControl: true);
        await tester.pump();

        expect(claims('a0'), [false]);
        await finish(tester, app);
      },
    );

    testWidgets(
      'Start with files on a closed guest pane asks politely too (${how.name})',
      (tester) async {
        final app = rig();
        final session = await watchingDana(app);
        await end(session, how);

        expect(
          await app.takeControlOf(app.panes.single),
          isTrue,
          reason: 'an open was sent',
        );
        await tester.pump();

        expect(claims('a0'), [false]);
        await finish(tester, app);
      },
    );
  }

  /// A person picked `a0` after Dana's watched stream closed.
  Future<(AppNotifier, TerminalSession)> picked(WidgetTester tester) async {
    final app = rig();
    final session = await watchingDana(app);
    await end(session, _End.daemonCloses);
    await app.selectAgent('m', 'a0');
    await tester.pump();
    return (app, session);
  }

  testWidgets('the polite answer naming the guest leaves her the terminal', (
    tester,
  ) async {
    final (app, session) = await picked(tester);

    await answer(session, 's3', {'readOnly': true, 'heldBy': _dana});
    await tester.pump();

    expect(claims('a0'), [false], reason: 'nothing took it from Dana');
    expect(session.heldByGuest, isTrue);
    await finish(tester, app);
  });

  testWidgets('the polite answer naming a desktop takes it, once', (
    tester,
  ) async {
    final (app, session) = await picked(tester);

    await answer(session, 's3', {'readOnly': true, 'heldBy': _macBookPro});
    await tester.pump();
    expect(claims('a0'), [false, true]);

    // The take lost a race: the pane watches, and asks no more.
    await answer(session, 's4', {'readOnly': true, 'heldBy': _macBookPro});
    await tester.pump();
    expect(claims('a0'), [false, true]);
    expect(session.watching, isTrue);
    await finish(tester, app);
  });

  testWidgets('a second gesture while the arrival is out sends nothing more', (
    tester,
  ) async {
    final (app, session) = await picked(tester);

    await app.selectAgent('m', 'a0');
    await app.selectAgent('m', 'a0', takeControl: true);
    expect(await app.takeControlOf(app.panes.single), isFalse);
    await app.retakeTakenOverPanes();
    await machineAnswers(app);
    await tester.pump();
    expect(claims('a0'), [false], reason: 'the first pick\'s open only');

    // None of them rewrote what that open claims: its answer still decides.
    await answer(session, 's3', {'readOnly': true, 'heldBy': _macBookPro});
    await tester.pump();
    expect(claims('a0'), [false, true]);
    await finish(tester, app);
  });

  testWidgets('a reconnect does not carry an unanswered pick', (tester) async {
    final (app, session) = await picked(tester);

    session.transportLost();
    await machineAnswers(app);
    await tester.pump();
    expect(claims('a0'), [false, false], reason: 'the machine reattached it');

    await answer(session, 's3', {'readOnly': true, 'heldBy': _macBookPro});
    await tester.pump();

    expect(forcedOf('a0'), isEmpty, reason: 'nobody here asked since');
    expect(session.watching, isTrue);
    await finish(tester, app);
  });

  testWidgets('a pick while the sweep reopens never takes from the guest', (
    tester,
  ) async {
    final app = rig();
    final session = await watchingDana(app);
    await end(session, _End.daemonCloses);
    await tester.pump(const Duration(milliseconds: 1100));
    expect(claims('a0'), [false], reason: 'the sweep reopened it politely');

    await app.selectAgent('m', 'a0');
    await tester.pump();
    await answer(session, 's3', {'readOnly': true, 'heldBy': _dana});
    await tester.pump();

    expect(forcedOf('a0'), isEmpty);
    expect(session.heldByGuest, isTrue);
    await finish(tester, app);
  });

  testWidgets('a machine without noTakeover takes on the pick, as today', (
    tester,
  ) async {
    final app = rig(noTakeover: false);
    final session = await watchingDana(app);
    await end(session, _End.daemonCloses);

    await app.selectAgent('m', 'a0');
    await tester.pump();

    expect(claims('a0'), [true]);
    await finish(tester, app);
  });

  for (final (gesture, act) in <(String, Future<void> Function(AppNotifier))>[
    ('a pick', (app) => app.selectAgent('m', 'a0')),
    ('Take control', (app) => app.selectAgent('m', 'a0', takeControl: true)),
    ('Start with files', (app) => app.takeControlOf(app.panes.single)),
    ('a click elsewhere', (app) => app.retakeTakenOverPanes()),
  ]) {
    testWidgets('$gesture on a pane another desktop took stays forced', (
      tester,
    ) async {
      final app = rig();
      final session = await takenBy(app, _macBookPro);
      expect(session.status, TerminalSessionStatus.takenOver);
      conn.opens.clear();

      await act(app);
      await tester.pump();

      expect(claims('a0'), [true]);
      await finish(tester, app);
    });
  }

  // Taken, with no taker named (#5358): a polite open refused with
  // `CONTROL_LEASE_HELD`, which names no holder, or a takeover that did not
  // say who. The holder may be a guest, so a gesture not aimed at the pane
  // asks first, and only Take control on it takes it at once.
  group('a pane nobody named took (#5358)', () {
    /// `a0`'s polite open, refused.
    Future<TerminalSession> refused(AppNotifier app) async {
      final session = adopted(app)..takeover = false;
      await session.open();
      await refuse(session);
      return session;
    }

    for (final (source, take)
        in <(String, Future<TerminalSession> Function(AppNotifier))>[
          ('a polite open refused', refused),
          ('a takeover naming nobody', (app) => takenBy(app, const {})),
        ]) {
      /// `a0` taken by nobody named, and nothing asked since.
      Future<AppNotifier> unnamed() async {
        final app = rig();
        final session = await take(app);
        expect(session.status, TerminalSessionStatus.takenOver);
        expect(session.takenOverBy, isNull);
        conn.opens.clear();
        return app;
      }

      testWidgets('a pick asks politely ($source)', (tester) async {
        final app = await unnamed();

        await app.selectAgent('m', 'a0');
        await tester.pump();

        expect(claims('a0'), [false]);
        await finish(tester, app);
      });

      testWidgets(
        'Start with files asks politely, and says it sent ($source)',
        (tester) async {
          final app = await unnamed();

          expect(
            await app.takeControlOf(app.panes.single),
            isTrue,
            reason: 'an open was sent',
          );
          await tester.pump();

          expect(claims('a0'), [false]);
          await finish(tester, app);
        },
      );

      testWidgets('Take control takes it ($source)', (tester) async {
        final app = await unnamed();

        await app.selectAgent('m', 'a0', takeControl: true);
        await tester.pump();

        expect(claims('a0'), [true]);
        await finish(tester, app);
      });
    }

    /// A person picked `a0` after its polite open was refused.
    Future<(AppNotifier, TerminalSession)> pickedAfterRefusal(
      WidgetTester tester,
    ) async {
      final app = rig();
      final session = await refused(app);
      conn.opens.clear();
      await app.selectAgent('m', 'a0');
      await tester.pump();
      return (app, session);
    }

    testWidgets('the polite answer naming the guest leaves her the terminal', (
      tester,
    ) async {
      final (app, session) = await pickedAfterRefusal(tester);

      await answer(session, 's2', {'readOnly': true, 'heldBy': _dana});
      await tester.pump();

      expect(claims('a0'), [false], reason: 'nothing took it from Dana');
      expect(session.heldByGuest, isTrue);
      await finish(tester, app);
    });

    testWidgets('the polite answer naming a desktop takes it, once', (
      tester,
    ) async {
      final (app, session) = await pickedAfterRefusal(tester);

      await answer(session, 's2', {'readOnly': true, 'heldBy': _macBookPro});
      await tester.pump();
      expect(claims('a0'), [false, true]);

      // The take lost a race: the pane watches, and asks no more.
      await answer(session, 's3', {'readOnly': true, 'heldBy': _macBookPro});
      await tester.pump();
      expect(claims('a0'), [false, true]);
      await finish(tester, app);
    });

    // An older `noTakeover` CLI refuses every polite open while someone holds
    // the terminal: one open per gesture, and no retry asks on its own.
    testWidgets('a daemon refusing again leaves the pane as it is', (
      tester,
    ) async {
      final (app, session) = await pickedAfterRefusal(tester);

      await refuse(session);
      await tester.pump(const Duration(seconds: 3));

      expect(claims('a0'), [false]);
      expect(session.status, TerminalSessionStatus.takenOver);
      await finish(tester, app);
    });

    testWidgets(
      'a second gesture while its arrival is out sends nothing more',
      (tester) async {
        final (app, session) = await pickedAfterRefusal(tester);

        await app.selectAgent('m', 'a0');
        await app.selectAgent('m', 'a0', takeControl: true);
        expect(await app.takeControlOf(app.panes.single), isFalse);
        await app.retakeTakenOverPanes();
        await tester.pump();
        expect(claims('a0'), [false], reason: 'the pick\'s open only');

        // None of them rewrote what that open claims: its answer still decides.
        await answer(session, 's2', {'readOnly': true, 'heldBy': _macBookPro});
        await tester.pump();
        expect(claims('a0'), [false, true]);
        await finish(tester, app);
      },
    );

    testWidgets('a machine without noTakeover takes on the pick, as today', (
      tester,
    ) async {
      final app = rig(noTakeover: false);
      await takenBy(app, const {});
      conn.opens.clear();

      await app.selectAgent('m', 'a0');
      await tester.pump();

      expect(claims('a0'), [true]);
      await finish(tester, app);
    });
  });

  /// A person put `a1` on screen in a new tile. It has never had a stream, so
  /// nobody here has seen who holds its terminal either.
  Future<TerminalSession> newTile(WidgetTester tester, AppNotifier app) async {
    // Not awaited: the attach waits up to 2 s for the tile to measure itself.
    unawaited(app.addAgentToSwarm('m', 'a1'));
    await tester.pump(const Duration(seconds: 3));
    return app.paneOfAgent('m', 'a1')!.session!;
  }

  testWidgets('a new tile asks politely while a guest holds the terminal', (
    tester,
  ) async {
    final app = rig();
    final session = await newTile(tester, app);
    expect(claims('a1'), [false]);

    await answer(session, 's1', {'readOnly': true, 'heldBy': _dana});
    await tester.pump();

    expect(claims('a1'), [false], reason: 'nothing took it from Dana');
    expect(session.heldByGuest, isTrue);
    await finish(tester, app);
  });

  testWidgets('a new tile takes from a desktop once answered', (tester) async {
    final app = rig();
    final session = await newTile(tester, app);

    await answer(session, 's1', {'readOnly': true, 'heldBy': _macBookPro});
    await tester.pump();

    expect(claims('a1'), [false, true]);
    await finish(tester, app);
  });

  testWidgets('a new tile on a daemon without noTakeover takes at once', (
    tester,
  ) async {
    final app = rig(noTakeover: false);
    await newTile(tester, app);

    expect(claims('a1'), [true]);
    await finish(tester, app);
  });
}
