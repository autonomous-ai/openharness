import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'agent_pager_fixture.dart';
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart';

/// The owner's phone on a harness shared with write permission (#5035): arriving on a pane a guest
/// holds (opening the app, a swipe) leaves it with the guest; the owner's own gesture on the page
/// (a tap, a scroll, a send) still takes it.
void main() {
  const guest = {'kind': 'guest', 'name': 'Dana'};
  const desktop = {'kind': 'desktop', 'name': 'Studio'};

  List<Map<String, dynamic>> opensFor(ViewerRig rig, String agentId) => [
    for (final open in rig.conn('m').opens)
      if (open['agentId'] == agentId) open,
  ];

  /// The machine answering the last open of [agentId] as a watcher of a terminal [heldBy] drives.
  Future<void> answerWatching(
    ViewerRig rig,
    String agentId,
    Map<String, dynamic> heldBy,
  ) => push(rig, 'm', 'terminal_ready', {
    'requestId': opensFor(rig, agentId).last['requestId'],
    'agentId': agentId,
    'protocolVersion': TerminalSession.protocolVersion,
    'streamId': newStreamId(),
    'readOnly': true,
    'heldBy': heldBy,
  });

  /// A person opening [agentId] with no pane for it yet: the open, sent once the panel has
  /// measured itself.
  Future<TerminalSession> arrive(ViewerRig rig, String agentId) async {
    final opening = rig.app.selectAgent('m', agentId);
    await settle();
    final session = rig.app.paneOfAgent('m', agentId)!.session!;
    session.reportViewport(80, 24);
    await opening;
    return session;
  }

  test('swiping onto a pane a guest holds does not take it', () async {
    final rig = await signedInWith({
      'm': ['a', 'b'],
    });
    addTearDown(rig.app.dispose);
    final session = await openAgent(rig, 'm', 'a');
    await openAgent(rig, 'm', 'b');
    // The guest takes `a`; the phone keeps watching it (M1).
    await push(rig, 'm', 'terminal_closed', {
      'streamId': session.streamId,
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': guest,
    });
    await settle();
    await answerWatching(rig, 'a', guest);
    expect(session.heldByGuest, isTrue);
    final before = opensFor(rig, 'a').length;

    await rig.app.selectAgent('m', 'a');
    await settle();

    expect(opensFor(rig, 'a'), hasLength(before));
    expect(session.watching, isTrue);
    expect(rig.app.focusedPane?.agentId, 'a');
  });

  test('an arrival takes a pane whose guest let it go', () async {
    final rig = await signedInWith({
      'm': ['a'],
    });
    addTearDown(rig.app.dispose);
    final session = await arrive(rig, 'a');
    await answerWatching(rig, 'a', guest);
    await settle();
    expect(session.heldByGuest, isTrue);
    // The guest closes their pane, or the owner moves them to Can view: the daemon tells the
    // watchers nobody holds the terminal now.
    await push(rig, 'm', 'terminal_free', {
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': session.streamId,
    });
    await settle();
    expect(session.heldByGuest, isFalse, reason: 'nobody holds it any more');
    final before = opensFor(rig, 'a').length;

    await rig.app.selectAgent('m', 'a');
    await settle();

    expect(opensFor(rig, 'a'), hasLength(before + 1));
    expect(opensFor(rig, 'a').last.containsKey('takeover'), isFalse);
  });

  test('picking a closed pane a guest held does not take it', () async {
    final rig = await signedInWith({
      'm': ['a'],
    });
    addTearDown(rig.app.dispose);
    final session = await arrive(rig, 'a');
    await answerWatching(rig, 'a', guest);
    await settle();
    expect(session.heldByGuest, isTrue);
    // The stream closes with no takeover, and nothing reopens it: the holder it named is
    // forgotten with it.
    await push(rig, 'm', 'terminal_closed', {'streamId': session.streamId});
    await settle();
    final before = opensFor(rig, 'a').length;

    await rig.app.selectAgent('m', 'a');
    await settle();

    expect(opensFor(rig, 'a'), hasLength(before + 1));
    expect(opensFor(rig, 'a').last['takeover'], isFalse);
  });

  // A watched stream that fails names no holder any more: a guest may have taken the terminal
  // since, and only the open that picking the pane sends can tell.
  group('picking a watched pane whose stream failed', () {
    Future<void> watchThenFail(
      ViewerRig rig,
      Future<void> Function(TerminalSession session) fail,
    ) async {
      // Shown without a claim (the machine coming back), so the phone watches the desktop.
      final opening = rig.app.selectAgent(
        'm',
        'a',
        intent: AttachIntent.automatic,
      );
      await settle();
      final session = rig.app.paneOfAgent('m', 'a')!.session!;
      session.reportViewport(80, 24);
      await opening;
      await answerWatching(rig, 'a', desktop);
      await settle();
      expect(session.watching, isTrue);
      await fail(session);
      await settle();
      expect(session.status, TerminalSessionStatus.error);
    }

    test('on a lost transport does not take it', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      await watchThenFail(
        rig,
        (_) => push(rig, 'm', 'terminal_transport_error', {
          'code': 'TERMINAL_RELAY_REJECTED',
        }),
      );
      final before = opensFor(rig, 'a').length;

      await rig.app.selectAgent('m', 'a');
      await settle();

      expect(opensFor(rig, 'a'), hasLength(before + 1));
      expect(opensFor(rig, 'a').last['takeover'], isFalse);
    });

    test('on a terminal error does not take it', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      await watchThenFail(
        rig,
        (session) => push(rig, 'm', 'terminal_error', {
          'streamId': session.streamId,
          'code': 'TERMINAL_ERROR',
        }),
      );
      final before = opensFor(rig, 'a').length;

      await rig.app.selectAgent('m', 'a');
      await settle();

      expect(opensFor(rig, 'a'), hasLength(before + 1));
      expect(opensFor(rig, 'a').last['takeover'], isFalse);
    });
  });

  group('opening the app on a pane', () {
    test('a guest holds does not take it', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);

      final session = await arrive(rig, 'a');
      expect(opensFor(rig, 'a').single['takeover'], isFalse);
      await answerWatching(rig, 'a', guest);
      await settle();

      expect(opensFor(rig, 'a'), hasLength(1));
      expect(session.watching, isTrue);
      expect(session.heldByGuest, isTrue);
    });

    test('another app of the owner holds takes it', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);

      await arrive(rig, 'a');
      await answerWatching(rig, 'a', desktop);
      await settle();

      expect(opensFor(rig, 'a'), hasLength(2));
      expect(opensFor(rig, 'a').last.containsKey('takeover'), isFalse);
    });

    test('whose stream died reopens it politely the same way', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      final session = await openAgent(rig, 'm', 'a');
      session.transportLost('gone');

      await rig.app.selectAgent('m', 'a');
      await settle();
      expect(opensFor(rig, 'a'), hasLength(2));
      expect(opensFor(rig, 'a').last['takeover'], isFalse);
      await answerWatching(rig, 'a', guest);
      await settle();

      expect(opensFor(rig, 'a'), hasLength(2));
      expect(session.heldByGuest, isTrue);
    });

    test('on a machine older than watching, takes it as before', () async {
      final rig = await signedInWith({
        'm': ['a'],
      }, noTakeover: false);
      addTearDown(rig.app.dispose);

      await arrive(rig, 'a');

      expect(opensFor(rig, 'a').single.containsKey('takeover'), isFalse);
    });
  });

  test('a machine coming back does not take a pane a desktop holds after an earlier arrival', () async {
    final rig = await signedInWith({
      'm': ['a'],
    });
    addTearDown(rig.app.dispose);
    final session = await openAgent(rig, 'm', 'a');
    // A person lands on the live page again: no open goes, so nothing answers the arrival.
    await rig.app.selectAgent('m', 'a');
    await settle();
    final before = opensFor(rig, 'a').length;
    // The stream dies, and the owner works on the desktop meanwhile.
    session.transportLost('gone');

    // The machine comes back: recovery shows the agent without claiming it.
    await rig.app.selectAgent('m', 'a', intent: AttachIntent.automatic);
    await settle();
    expect(opensFor(rig, 'a'), hasLength(before + 1));
    expect(opensFor(rig, 'a').last['takeover'], isFalse);
    await answerWatching(rig, 'a', desktop);
    await settle();

    expect(
      opensFor(rig, 'a'),
      hasLength(before + 1),
      reason: 'a recovery leaves the terminal with the desktop',
    );
    expect(session.watching, isTrue);
  });

  // Someone took the page and nobody named them: a polite open refused (`CONTROL_LEASE_HELD`
  // carries no holder), or a takeover that did not say who. It may be a guest, so a gesture not
  // aimed at the page asks politely and the answer decides; Take control on it still takes it.
  group('a page nobody named took (#5358)', () {
    /// Shown without a claim (the machine coming back), and that polite open refused.
    Future<void> refused(ViewerRig rig) async {
      final opening = rig.app.selectAgent(
        'm',
        'a',
        intent: AttachIntent.automatic,
      );
      await settle();
      rig.app.paneOfAgent('m', 'a')!.session!.reportViewport(80, 24);
      await opening;
      await push(rig, 'm', 'terminal_error', {
        'requestId': opensFor(rig, 'a').last['requestId'],
        'code': 'CONTROL_LEASE_HELD',
      });
    }

    /// The phone's live page, taken by an app that did not say who it is.
    Future<void> nameless(ViewerRig rig) async {
      final session = await openAgent(rig, 'm', 'a');
      await push(rig, 'm', 'terminal_closed', {
        'streamId': session.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
      });
    }

    /// A phone whose page `a` [source] left taken by nobody named.
    Future<(ViewerRig, TerminalSession)> takenBy(
      Future<void> Function(ViewerRig rig) source, {
      bool noTakeover = true,
    }) async {
      final rig = await signedInWith({
        'm': ['a'],
      }, noTakeover: noTakeover);
      addTearDown(rig.app.dispose);
      await source(rig);
      await settle();
      final session = rig.app.paneOfAgent('m', 'a')!.session!;
      expect(session.status, TerminalSessionStatus.takenOver);
      expect(session.takenOverBy, isNull);
      return (rig, session);
    }

    for (final (name, source) in [
      ('refused', refused),
      ('nameless', nameless),
    ]) {
      test('picking it asks politely ($name)', () async {
        final (rig, _) = await takenBy(source);
        final before = opensFor(rig, 'a').length;

        await rig.app.selectAgent('m', 'a');
        await settle();

        expect(opensFor(rig, 'a'), hasLength(before + 1));
        expect(opensFor(rig, 'a').last['takeover'], isFalse);
      });

      test('Take control takes it ($name)', () async {
        final (rig, _) = await takenBy(source);
        final before = opensFor(rig, 'a').length;

        await rig.app.selectAgent('m', 'a', intent: AttachIntent.takeControl);
        await settle();

        expect(opensFor(rig, 'a'), hasLength(before + 1));
        // A forced open carries no `takeover` key.
        expect(opensFor(rig, 'a').last.containsKey('takeover'), isFalse);
      });
    }

    group('picked after its polite open was refused', () {
      /// The refused page, picked: its polite open out. Returns the opens sent so far.
      Future<(ViewerRig, TerminalSession, int)> picked() async {
        final (rig, session) = await takenBy(refused);
        await rig.app.selectAgent('m', 'a');
        await settle();
        expect(opensFor(rig, 'a').last['takeover'], isFalse);
        return (rig, session, opensFor(rig, 'a').length);
      }

      test(
        'the polite answer naming the guest leaves her the terminal',
        () async {
          final (rig, session, sent) = await picked();

          await answerWatching(rig, 'a', guest);
          await settle();

          expect(opensFor(rig, 'a'), hasLength(sent));
          expect(session.heldByGuest, isTrue);
        },
      );

      test('the polite answer naming a desktop takes it, once', () async {
        final (rig, _, sent) = await picked();

        await answerWatching(rig, 'a', desktop);
        await settle();
        expect(opensFor(rig, 'a'), hasLength(sent + 1));
        expect(opensFor(rig, 'a').last.containsKey('takeover'), isFalse);

        // The take answered read only too: nothing asks again.
        await answerWatching(rig, 'a', desktop);
        await settle();
        expect(opensFor(rig, 'a'), hasLength(sent + 1));
      });

      test('a daemon refusing again leaves the page as it is', () async {
        final (rig, session, sent) = await picked();

        await push(rig, 'm', 'terminal_error', {
          'requestId': opensFor(rig, 'a').last['requestId'],
          'code': 'CONTROL_LEASE_HELD',
        });
        await settle();

        expect(session.status, TerminalSessionStatus.takenOver);
        expect(opensFor(rig, 'a'), hasLength(sent));
      });
    });

    test('on a machine older than watching, a pick takes as before', () async {
      final (rig, _) = await takenBy(nameless, noTakeover: false);

      await rig.app.selectAgent('m', 'a');
      await settle();

      expect(opensFor(rig, 'a').last.containsKey('takeover'), isFalse);
    });
  });

  group('the page of a pane a guest holds', () {
    late AppNotifier app;
    late TerminalSession session;
    late VoiceInputController voice;
    late ValueNotifier<String> language;
    late List<Map<String, dynamic>> opens;

    setUp(() {
      app = pagerApp(PagerConn());
      app.stateOf('m')!.terminalNoTakeoverAvailable = true;
      opens = [];
      session = TerminalSession(
        machineId: 'm',
        agentId: 'a',
        agentName: 'a',
        engineId: 'claude',
        send: (type, payload) async {
          if (type == 'terminal_open') opens.add(payload);
          return true;
        },
        sendBinary: (_) async => true,
      );
      app.adoptSessionForTest(session);
      language = ValueNotifier('en');
      voice = VoiceInputController(
        transcriber: FakeTranscriber().call,
        recorder: FakeVoiceRecorder(),
        language: language,
      );
    });

    tearDown(() {
      voice.dispose();
      language.dispose();
    });

    /// The page gone and the app with it, inside the test: the open the take sent keeps a
    /// watchdog timer, which a widget test fails on if it is still pending when its body ends.
    Future<void> leave(WidgetTester tester) async {
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(milliseconds: 200));
      app.dispose();
    }

    /// The page on a terminal [holder] drives, this phone watching it.
    Future<void> pumpHeldBy(
      WidgetTester tester,
      Map<String, dynamic> holder,
    ) async {
      session.status = TerminalSessionStatus.controlling;
      session.streamId = 's';
      session.terminal.write('output\r\n');
      session.watching = true;
      session.heldBy = TerminalClientDescriptor.fromJson(holder);
      // A phone's screen, so the terminal is on it to tap.
      tester.view.physicalSize = const Size(1170, 2532);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          home: TerminalPage(
            notifier: app,
            machineId: 'm',
            agentId: 'a',
            voice: voice,
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
    }

    /// The page on a terminal the guest drives.
    Future<void> pumpHeldByGuest(WidgetTester tester) async {
      await pumpHeldBy(tester, guest);
      expect(session.heldByGuest, isTrue);
    }

    testWidgets('names the guest, until they let go', (tester) async {
      await pumpHeldByGuest(tester);
      expect(find.text('Dana controls this terminal'), findsOneWidget);

      await session.handleFrame('terminal_free', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': 's',
      });
      await tester.pump();

      expect(find.textContaining('controls this terminal'), findsNothing);
      await leave(tester);
    });

    testWidgets('a long name is shortened', (tester) async {
      await pumpHeldBy(tester, {
        'kind': 'guest',
        'name': 'Dana Whitfield-Okonkwo of the Platform Team',
      });

      expect(
        find.text('Dana Whitfield-Okonkwo o… controls this terminal'),
        findsOneWidget,
      );
      await leave(tester);
    });

    testWidgets('names no desktop of the owner', (tester) async {
      await pumpHeldBy(tester, desktop);

      expect(find.textContaining('controls this terminal'), findsNothing);
      await leave(tester);
    });

    testWidgets('a tap takes it', (tester) async {
      await pumpHeldByGuest(tester);

      // On its output: the page anchors the terminal's last line at the foot of the screen, so
      // the rest of it runs on below the edge, where its centre is.
      await tester.tapAt(
        tester.getTopLeft(find.byType(TerminalView)) + const Offset(100, 8),
      );
      await tester.pump(const Duration(milliseconds: 300));

      expect(opens, hasLength(1));
      expect(opens.single.containsKey('takeover'), isFalse);
      await leave(tester);
    });

    testWidgets('a send takes it', (tester) async {
      await pumpHeldByGuest(tester);

      unawaited(session.voiceDeliver!('run the tests'));
      await tester.pump(const Duration(milliseconds: 300));

      expect(opens, hasLength(1));
      expect(opens.single.containsKey('takeover'), isFalse);
      await leave(tester);
    });
  });
}
