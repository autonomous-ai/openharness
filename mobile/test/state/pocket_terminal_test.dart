import 'dart:async';
import 'dart:typed_data';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';

/// A terminal on a phone in a pocket (#5314). Android keeps the app running there, but it sends no
/// heartbeat any more, so the daemon closes the stream when its 30 s lease runs out — and the phone
/// hears it. Nothing reopens it in the pocket, where it would only expire again; on the way back it
/// reopens at once, as a socket redialled after a pocket does.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late EdgeConn conn;
  late AppNotifier app;
  late List<(String, Map<String, dynamic>)> sent;

  Map<String, dynamic> agentJson(String agentId) => <String, dynamic>{
    'id': agentId,
    'name': agentId,
    'engine': 'claude',
    'status': 'active',
    'project': <String, dynamic>{'name': 'web', 'cwd': '/code/web'},
    'terminal': <String, dynamic>{'available': true},
  };

  setUp(() {
    // The list the way back asks for still has the agent.
    conn = EdgeConn({
      'agents_list': {
        'agents': [agentJson('a')],
      },
    })..handshaken = true;
    app = edgeApp(conn: conn)..status = AppStatus.authenticated;
    // A CLI that opens a terminal without taking it: what an automatic attach needs.
    app.stateOf('m')!.terminalNoTakeoverAvailable = true;
    sent = [];
    addTearDown(app.dispose);
  });

  int opens() => sent.where((frame) => frame.$1 == 'terminal_open').length;

  /// The daemon ending the stream because no heartbeat kept its lease.
  Future<void> leaseRunsOut(TerminalSession session) => session.handleFrame(
    'terminal_closed',
    {'streamId': session.streamId, 'reason': 'heartbeat timeout'},
  );

  /// The machine's periodic re-send of an agent it has — the push that reattaches waiting tiles.
  Future<void> agentSynced(String agentId) =>
      app.handleMachineEventForTest('m', {
        'type': 'agent_synced',
        'agentId': agentId,
        'payload': <String, dynamic>{'agent': agentJson(agentId)},
      });

  /// The daemon's answer to the last open: the terminal itself, or only a watch of it while
  /// [heldBy] drives it.
  Future<void> answer(
    TerminalSession session, {
    Map<String, dynamic>? heldBy,
  }) => session.handleFrame('terminal_ready', {
    'requestId': conn.frames
        .lastWhere((f) => f.$1 == 'terminal_open')
        .$2['requestId'],
    'agentId': 'a',
    'protocolVersion': TerminalSession.protocolVersion,
    'streamId': 'stream-a',
    if (heldBy != null) 'readOnly': true,
    'heldBy': ?heldBy,
  });

  /// A terminal the app opened itself, so it carries the app's own hooks, answered by the daemon.
  Future<TerminalSession> opened({
    AttachIntent intent = AttachIntent.person,
    Map<String, dynamic>? heldBy,
  }) async {
    final selecting = app.selectAgent('m', 'a', intent: intent);
    final session = app.paneOfAgent('m', 'a')!.session!;
    // The pane measures itself, which is what the open waits for.
    session.reportViewport(80, 24);
    await selecting;
    await pumpEventQueue();
    await answer(session, heldBy: heldBy);
    await goLive(session);
    expect(session.status, TerminalSessionStatus.controlling);
    expect(session.watching, heldBy != null);
    expect(session.acceptsInput, heldBy == null);
    return session;
  }

  int beats() => sent.where((frame) => frame.$1 == 'terminal_alive').length;

  /// A live terminal on a fake clock, its five-second beat armed by the daemon's answer.
  TerminalSession beatingTerminal(FakeAsync async) {
    final session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'a',
      engineId: 'claude',
      send: (type, payload) async {
        sent.add((type, payload));
        return true;
      },
      sendBinary: (_) async => true,
    );
    app.adoptSessionForTest(session);
    session.open();
    async.flushMicrotasks();
    session.handleFrame('terminal_ready', {
      'requestId': sent.last.$2['requestId'],
      'agentId': 'a',
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': 'stream-a',
    });
    async.flushMicrotasks();
    unawaited(goLive(session));
    async.flushMicrotasks();
    expect(session.acceptsInput, isTrue, reason: 'the stream is live');
    return session;
  }

  /// A minute on [async], the daemon's sync frame every five seconds as a live stream has.
  void aMinute(FakeAsync async, TerminalSession session) {
    for (var seq = 1; seq <= 12; seq++) {
      async.elapse(const Duration(seconds: 5));
      unawaited(
        session.handleBinary(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.sync,
            streamId: 'stream-a',
            seq: seq,
            bytes: Uint8List(0),
            compressed: false,
          ),
        ),
      );
      async.flushMicrotasks();
    }
  }

  test('a stream its lease closed in a pocket stays closed there, and '
      'reopens at once on the way back', () async {
    final session = await liveTerminal(app, 'a', sent: sent);
    app.handleAppPaused();

    await leaseRunsOut(session);
    await agentSynced('a');
    await pumpEventQueue();
    expect(session.status, TerminalSessionStatus.closed);
    expect(opens(), 0, reason: 'a stream opened in a pocket only expires');

    app.handleAppResumed();
    // At once: the agent list the way back asks for reattaches too, but only once it is answered.
    expect(opens(), 1);
    await pumpEventQueue();
    expect(opens(), 1);
    expect(session.status, TerminalSessionStatus.opening);
  });

  test('a pane the person closed before the pocket stays closed on the way '
      'back', () async {
    await liveTerminal(app, 'a', sent: sent);
    await app.closePane(app.paneOfAgent('m', 'a')!.id);

    app.handleAppPaused();
    app.handleAppResumed();
    await pumpEventQueue();

    // A new pane's open would go out on the connection, not the closed session's.
    expect(conn.opens, 0);
    expect(app.paneOfAgent('m', 'a'), isNull);
  });

  // A short pocket races the daemon's 5 s lease sweep, and Android's Doze can hold the close back:
  // it lands after the way back, which reopened nothing, as the stream was still live then.
  test('a lease close that lands after the way back reopens the stream at '
      'once', () async {
    final session = await opened();
    app.handleAppPaused();
    app.handleAppResumed();
    await pumpEventQueue();
    conn.frames.clear();

    await leaseRunsOut(session);
    await pumpEventQueue();

    expect(conn.opens, 1);
    expect(conn.frames.single.$2['takeover'], false);
    expect(session.status, TerminalSessionStatus.opening);
  });

  test('a stream closed for another reason stays closed', () async {
    final session = await opened();
    conn.frames.clear();

    await session.handleFrame('terminal_closed', {
      'streamId': session.streamId,
      'reason': 'backend disconnected',
    });
    await pumpEventQueue();

    expect(conn.opens, 0);
    expect(session.status, TerminalSessionStatus.closed);
  });

  // A watcher beats too (#5319), so its lease lapses only in a pocket; the reopen claims nothing,
  // and its read-only answer opens nothing more.
  test('a watched stream its lease closed opens again, politely, '
      'once', () async {
    final session = await opened(
      intent: AttachIntent.automatic,
      heldBy: {'kind': 'desktop', 'name': 'Studio'},
    );
    conn.frames.clear();

    await leaseRunsOut(session);
    await pumpEventQueue();
    expect(conn.opens, 1);
    expect(conn.frames.single.$2['takeover'], false);

    await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
    await pumpEventQueue();

    expect(conn.opens, 1, reason: 'a read-only answer opens nothing more');
    expect(session.watching, isTrue);
  });

  // Picking the agent again on a live stream sends no open, so it arms nothing a later one spends.
  test('the reopen after a lease close takes nothing from a desktop', () async {
    final session = await opened();
    await app.selectAgent('m', 'a');
    await pumpEventQueue();
    conn.frames.clear();

    await leaseRunsOut(session);
    await pumpEventQueue();
    await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
    await pumpEventQueue();

    expect(conn.opens, 1, reason: 'the desktop took it meanwhile');
    expect(
      conn.frames
          .where((frame) => frame.$1 == 'terminal_open')
          .map((frame) => frame.$2['takeover']),
      everyElement(false),
    );
    expect(session.watching, isTrue);
  });

  // The same pick on a live stream, which then dies another way: nobody is at the phone when the
  // automatic reopen is answered.
  group('the reopen after a pick of a live stream takes nothing from a '
      'desktop', () {
    Future<void> expectOnePoliteOpen(TerminalSession session) async {
      await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
      await pumpEventQueue();

      expect(conn.opens, 1, reason: 'the desktop took it meanwhile');
      expect(
        conn.frames
            .lastWhere((frame) => frame.$1 == 'terminal_open')
            .$2['takeover'],
        false,
      );
      expect(session.watching, isTrue);
    }

    test('its socket dropped', () async {
      final session = await opened();
      await app.selectAgent('m', 'a');
      await pumpEventQueue();
      conn.frames.clear();

      session.transportLost();
      await agentSynced('a');
      await pumpEventQueue();

      await expectOnePoliteOpen(session);
    });

    test('the daemon lost its stream', () async {
      final session = await opened();
      await app.selectAgent('m', 'a');
      await pumpEventQueue();
      conn.frames.clear();

      await session.handleFrame('terminal_error', {
        'streamId': session.streamId,
        'code': 'TERMINAL_STREAM_NOT_FOUND',
      });
      await pumpEventQueue();

      await expectOnePoliteOpen(session);
    });

    // Answered, the open is spent: the stream drives the terminal before its first screen lands.
    test('picked between its answer and its first screen', () async {
      final selecting = app.selectAgent('m', 'a');
      final session = app.paneOfAgent('m', 'a')!.session!;
      session.reportViewport(80, 24);
      await selecting;
      await pumpEventQueue();
      await answer(session);
      expect(session.status, TerminalSessionStatus.opening);
      await app.selectAgent('m', 'a');
      await pumpEventQueue();
      await goLive(session);
      conn.frames.clear();

      session.transportLost();
      await agentSynced('a');
      await pumpEventQueue();

      await expectOnePoliteOpen(session);
    });

    // A tap on a dead terminal whose machine is away sends no open, so it claims nothing for the
    // reopen when the machine comes back.
    test('tapped while its machine is away', () async {
      final session = await opened();
      session.transportLost();
      app.stateOf('m')!.nodeOnline = false;
      await app.selectAgent('m', 'a');
      await pumpEventQueue();
      expect(session.status, TerminalSessionStatus.error);
      conn.frames.clear();

      app.stateOf('m')!.nodeOnline = true;
      await agentSynced('a');
      await pumpEventQueue();

      await expectOnePoliteOpen(session);
    });

    // A take on a watched terminal whose machine is away sends no open either.
    test('taken while its machine is away', () async {
      final session = await opened(
        intent: AttachIntent.automatic,
        heldBy: {'kind': 'desktop', 'name': 'Studio'},
      );
      app.stateOf('m')!.nodeOnline = false;
      await app.selectAgent('m', 'a', intent: AttachIntent.takeControl);
      await pumpEventQueue();
      expect(conn.opens, 1, reason: 'no open while the machine is away');
      conn.frames.clear();

      session.transportLost();
      app.stateOf('m')!.nodeOnline = true;
      await agentSynced('a');
      await pumpEventQueue();

      await expectOnePoliteOpen(session);
    });
  });

  Map<String, dynamic> lastOpen() =>
      conn.frames.lastWhere((frame) => frame.$1 == 'terminal_open').$2;

  /// A polite open sent and still out: the open an automatic attach makes.
  Future<TerminalSession> politeOpenOut() async {
    final selecting = app.selectAgent('m', 'a', intent: AttachIntent.automatic);
    final session = app.paneOfAgent('m', 'a')!.session!;
    session.reportViewport(80, 24);
    await selecting;
    await pumpEventQueue();
    expect(lastOpen()['takeover'], false);
    return session;
  }

  /// A polite open sent, then the person takes control before its answer.
  Future<TerminalSession> takenWhileOut() async {
    final session = await politeOpenOut();
    await app.selectAgent('m', 'a', intent: AttachIntent.takeControl);
    await pumpEventQueue();
    expect(conn.opens, 1, reason: 'the claim rides the open still out');
    return session;
  }

  /// A pick on a dead terminal: an arrival, its polite open out.
  Future<TerminalSession> pickedWhileOut() async {
    final session = await opened();
    session.transportLost();
    conn.frames.clear();
    await app.selectAgent('m', 'a');
    await pumpEventQueue();
    expect(conn.opens, 1, reason: 'the claim rides the open still out');
    return session;
  }

  // An automatic select sends no open of its own, so it leaves the claim on the person's open out:
  // the recovery after a dropped socket selects the agent the person just picked.
  test('an automatic select keeps the arrival on a pick whose open is '
      'out', () async {
    final session = await pickedWhileOut();
    await app.selectAgent('m', 'a', intent: AttachIntent.automatic);
    await pumpEventQueue();

    await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
    await pumpEventQueue();

    expect(conn.opens, 2);
    expect(lastOpen().containsKey('takeover'), isFalse);
    await answer(session);
    await goLive(session);
    expect(session.acceptsInput, isTrue);
  });

  // A take raised while a polite open is out rides no open: it is honoured when that open is
  // answered read-only, or it is lost: the next automatic reopen lowers it.
  group('a take while a polite open is out', () {
    for (final (label, heldBy) in [
      ('a desktop', <String, dynamic>{'kind': 'desktop', 'name': 'Studio'}),
      // A person's own take is the one gesture that takes from a guest (#5035).
      ('a guest', <String, dynamic>{'kind': 'guest', 'name': 'Dana'}),
    ]) {
      test('takes at once from $label', () async {
        final session = await takenWhileOut();

        await answer(session, heldBy: heldBy);
        await pumpEventQueue();

        expect(conn.opens, 2);
        expect(lastOpen().containsKey('takeover'), isFalse);

        await answer(session);
        await goLive(session);
        expect(session.acceptsInput, isTrue);
        expect(session.takeover, isFalse, reason: 'the take is spent');
      });
    }

    test('takes once', () async {
      final session = await takenWhileOut();
      await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
      await pumpEventQueue();

      await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
      await pumpEventQueue();

      expect(conn.opens, 2);
      expect(session.watching, isTrue);
    });
  });

  // A person's pick while a polite open is out is an arrival whatever the machine's capability
  // reads: that open's answer decides, and an arrival leaves a guest the terminal (#5035).
  test('a pick while a polite open is out leaves a guest the '
      'terminal', () async {
    final session = await politeOpenOut();
    // The capability read failed meanwhile, which reads as a CLI without polite opens.
    app.stateOf('m')!
      ..terminalCapabilityAvailable = false
      ..terminalNoTakeoverAvailable = false;
    await app.selectAgent('m', 'a');
    await pumpEventQueue();

    await answer(session, heldBy: {'kind': 'guest', 'name': 'Dana'});
    await pumpEventQueue();

    expect(conn.opens, 1);
    expect(session.watching, isTrue);
  });

  // A claim rides only the open a person's gesture sent. One whose open never answers is lowered
  // by the automatic reopen after it, which nobody at the phone asked for.
  group('a claim whose open is never answered takes nothing from a '
      'desktop', () {
    final desktop = <String, dynamic>{'kind': 'desktop', 'name': 'Studio'};

    Future<void> socketDrops(TerminalSession session) async {
      session.transportLost();
    }

    Future<void> openFails(TerminalSession session) => session.handleFrame(
      'terminal_error',
      {'requestId': lastOpen()['requestId'], 'code': 'TERMINAL_OPEN_FAILED'},
    );

    for (final (claim, raise) in [
      ('a take', takenWhileOut),
      ('a pick', pickedWhileOut),
    ]) {
      for (final (loss, lose) in [
        ('its socket dropped', socketDrops),
        ('its open failed', openFails),
      ]) {
        test('$claim, $loss', () async {
          final session = await raise();

          await lose(session);
          expect(session.status, TerminalSessionStatus.error);
          await agentSynced('a');
          await pumpEventQueue();
          await answer(session, heldBy: desktop);
          await pumpEventQueue();

          expect(conn.opens, 2);
          expect(lastOpen()['takeover'], false);
          expect(session.watching, isTrue);
        });
      }
    }

    // The session's own recovery is no gesture either. A take the daemon answered read only
    // keeps its claim up, so the reopen after a lost stream lowers it.
    test('a take answered read only, its stream lost', () async {
      final session = await opened(
        intent: AttachIntent.takeControl,
        heldBy: desktop,
      );
      conn.frames.clear();

      await session.handleFrame('terminal_error', {
        'streamId': session.streamId,
        'code': 'TERMINAL_STREAM_NOT_FOUND',
      });
      await pumpEventQueue();

      expect(conn.opens, 1);
      expect(lastOpen()['takeover'], false);
    });
  });

  // A take on a watcher sends a fresh forced open whatever the watcher's status: still opening
  // before its first screen, or resyncing. The Desktop sent nothing there and left the claim
  // raised for the next open nobody asked for (#5358); these pin the phone's rule.
  group('a take on a watcher sends its open (#5358)', () {
    Future<TerminalSession> beforeItsFirstScreen() async {
      final session = await politeOpenOut();
      await answer(session, heldBy: {'kind': 'desktop', 'name': 'Studio'});
      await pumpEventQueue();
      expect(session.status, TerminalSessionStatus.opening);
      expect(session.watching, isTrue);
      return session;
    }

    Future<TerminalSession> resyncing() async {
      final session = await beforeItsFirstScreen();
      await goLive(session);
      // Seq 1 never came: the gap asks the daemon for a fresh screen.
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.output,
          streamId: 'stream-a',
          seq: 2,
          bytes: Uint8List(0),
          compressed: false,
        ),
      );
      expect(session.status, TerminalSessionStatus.resyncing);
      expect(session.watching, isTrue);
      return session;
    }

    for (final (state, watcher) in [
      ('before its first screen', beforeItsFirstScreen),
      ('resyncing', resyncing),
    ]) {
      for (final (gesture, take) in <(String, Future<void> Function())>[
        ('Start with files', () => app.takeControlOf('m', 'a')),
        (
          'Take control',
          () => app.selectAgent('m', 'a', intent: AttachIntent.takeControl),
        ),
      ]) {
        test('$gesture takes it ($state)', () async {
          final session = await watcher();
          final before = conn.opens;

          await take();
          await pumpEventQueue();

          expect(conn.opens, before + 1);
          expect(
            lastOpen().containsKey('takeover'),
            isFalse,
            reason: 'a forced open',
          );
          await answer(session);
          await goLive(session);
          expect(session.acceptsInput, isTrue);
          expect(session.takeover, isFalse, reason: 'no claim is left raised');
        });
      }
    }
  });

  // An older CLI can only open a terminal by taking it, so nothing reopens one its lease closed
  // without a person: the beat is what keeps it.
  test('a machine that cannot open a terminal politely keeps its beat in a '
      'pocket', () {
    app.stateOf('m')!.terminalNoTakeoverAvailable = false;
    fakeAsync((async) {
      final session = beatingTerminal(async);
      app.handleAppPaused();
      sent.clear();

      aMinute(async, session);

      expect(beats(), 12);
    });
  });

  test('a terminal opened in a pocket beats only from the way back', () {
    fakeAsync((async) {
      app.handleAppPaused();
      unawaited(app.selectAgent('m', 'a'));
      async.flushMicrotasks();
      final session = app.paneOfAgent('m', 'a')!.session!;
      // The pane measures itself, which is what the open waits for.
      session.reportViewport(80, 24);
      async.flushMicrotasks();
      session.handleFrame('terminal_ready', {
        'requestId': conn.frames
            .lastWhere((f) => f.$1 == 'terminal_open')
            .$2['requestId'],
        'agentId': 'a',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': 'stream-a',
      });
      unawaited(goLive(session));
      async.flushMicrotasks();
      expect(session.acceptsInput, isTrue, reason: 'the stream is live');

      aMinute(async, session);
      int alive() =>
          conn.frames.where((frame) => frame.$1 == 'terminal_alive').length;
      expect(alive(), 0);

      app.handleAppResumed();
      async.flushMicrotasks();
      expect(alive(), 1);
    });
  });
}
