import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'swarm_state_test.dart' show createApp;

/// A harness shared with write permission (#5035): the owner's band names who
/// holds the terminal, and a click in a pane takes it as Take control does,
/// on both sides, where focus alone takes nothing (#5082). Its pastes and
/// drops are in shared_harness_panel_test.dart.
void main() {
  late AppNotifier app;
  late List<({String type, Map<String, dynamic> payload})> sent;
  late List<TerminalBinaryFrame> input;
  late TerminalSession session;

  /// Another tile of the same app, which [takeOverOther] has another client
  /// take without saying who: what a gesture on the tile under test does to
  /// the rest of the app.
  late TerminalSession other;
  late List<String> sentOther;

  const dana = {'kind': 'guest', 'name': 'Dana'};

  TerminalSession sessionFor(
    String machineId,
    String agentId, {
    required void Function(String type, Map<String, dynamic> payload) onSend,
    List<TerminalBinaryFrame>? frames,
    String engineId = 'codex',
  }) => TerminalSession(
    machineId: machineId,
    agentId: agentId,
    agentName: 'Session $agentId',
    engineId: engineId,
    send: (type, payload) async {
      onSend(type, Map<String, dynamic>.from(payload));
      return true;
    },
    sendBinary: (frame) async {
      frames?.add(frame);
      return true;
    },
  )..status = TerminalSessionStatus.controlling;

  setUp(() {
    app = createApp();
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true;
    sent = [];
    input = [];
    session = sessionFor(
      'm',
      'a0',
      onSend: (type, payload) => sent.add((type: type, payload: payload)),
      frames: input,
    )..streamId = 'stream-a0';
    app.adoptSessionForTest(session);
    sentOther = [];
    other = sessionFor('m', 'a1', onSend: (type, _) => sentOther.add(type))
      ..streamId = 'stream-a1';
    app.adoptSessionForTest(other);
    app.focusPane(app.paneOfAgent('m', 'a0')!.id);
  });

  var finished = false;
  Future<void> finish(WidgetTester tester) async {
    // A tap into a live terminal arms xterm's double-tap recognizer; let it
    // lapse before the binding checks for stray timers.
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    finished = true;
  }

  tearDown(() {
    if (!finished) app.dispose();
    finished = false;
  });

  Future<void> pump(
    WidgetTester tester, {
    TerminalSession? target,
    bool sharedGuest = false,
    bool readOnly = false,
    int focusRequest = 0,
    bool visible = true,
  }) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 900,
              height: 400,
              child: TerminalPanel(
                notifier: app,
                session: target ?? session,
                focused: true,
                visible: visible,
                focusRequest: focusRequest,
                sharedGuest: sharedGuest,
                readOnly: readOnly,
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
  }

  List<Map<String, dynamic>> opens() => [
    for (final frame in sent)
      if (frame.type == 'terminal_open') frame.payload,
  ];
  List<String> opensOther() =>
      sentOther.where((t) => t == 'terminal_open').toList();

  void takeOverOther() {
    other.handleFrame('terminal_closed', {
      'streamId': 'stream-a1',
      'code': 'TERMINAL_TAKEN_OVER',
      'reason': 'Another client connected to this terminal.',
    });
  }

  /// The owner's pane, watching while a guest of the share types.
  void watchGuest(TerminalSession target) {
    target
      ..watching = true
      ..heldBy = TerminalClientDescriptor.fromJson(dana)
      ..notifyListeners();
  }

  final takeControl = find.widgetWithText(FilledButton, 'Take control');
  final taking = find.text('Taking control…');
  Future<void> click(WidgetTester tester) =>
      tester.tapAt(tester.getCenter(find.byType(TerminalView)));

  testWidgets('names who holds a watched pane', (tester) async {
    await pump(tester);
    session.keepWatchingAfterTakeover = (by) => by?.kind == 'guest';
    await session.handleFrame('terminal_closed', {
      'streamId': 'stream-a0',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': dana,
    });
    await tester.pump();
    expect(session.rewatching, isTrue);
    // The pane reopens to watch: the band stays up, never a flash of a
    // writable terminal the guest is typing into.
    expect(takeControl, findsOneWidget);
    expect(find.text('Taking control…'), findsNothing);
    // It names the taker the daemon named, before the watcher's answer does.
    expect(find.text('Dana took control of this terminal'), findsOneWidget);

    await session.handleFrame('terminal_ready', {
      'requestId': opens().last['requestId'],
      'protocolVersion': 3,
      'streamId': 'stream-a0-2',
      'agentId': 'a0',
      'readOnly': true,
      'heldBy': dana,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: 'stream-a0-2',
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('Dana typing')),
        compressed: false,
        cols: 60,
        rows: 20,
      ),
    );
    await tester.pump();
    expect(session.status, TerminalSessionStatus.controlling);
    expect(find.text('Dana took control of this terminal'), findsOneWidget);
    expect(takeControl, findsOneWidget);

    await session.handleFrame('terminal_free', {'streamId': 'stream-a0-2'});
    await tester.pump();
    expect(find.text('Nobody controls this terminal'), findsOneWidget);
    expect(takeControl, findsOneWidget);
    await finish(tester);
  });

  /// The owner's [gesture] on a pane Dana holds: focus alone takes nothing,
  /// the gesture sends one open that asks for the terminal, the band says so,
  /// and the app's other taken panes come back with it.
  Future<void> ownerTakesGuestPane(
    WidgetTester tester,
    Future<void> Function() gesture,
  ) async {
    await pump(tester);
    watchGuest(session);
    takeOverOther();
    await tester.pump();

    // ⌘1–9, a tab switched to: not aimed at this pane.
    await pump(tester, focusRequest: 1);
    expect(opens(), isEmpty);
    expect(opensOther(), isEmpty, reason: 'no app-wide retake either');

    await gesture();
    await tester.pump();
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isTrue);
    expect(taking, findsOneWidget);
    expect(takeControl, findsNothing);
    expect(opensOther(), hasLength(1), reason: 'one gesture, the whole app');
    await finish(tester);
  }

  testWidgets(
    'Take control takes a guest-held pane, focus does not',
    (tester) => ownerTakesGuestPane(tester, () => tester.tap(takeControl)),
  );

  testWidgets(
    'a click takes a guest-held pane, focus does not',
    (tester) => ownerTakesGuestPane(tester, () => click(tester)),
  );

  /// Another client takes [session] on a machine that can open politely:
  /// [takenBy], or without it a client that did not say who.
  Future<void> takeOver(
    WidgetTester tester, {
    Map<String, String>? takenBy,
  }) async {
    app.stateOf('m')!.terminalNoTakeoverAvailable = true;
    await session.handleFrame('terminal_closed', {
      'streamId': 'stream-a0',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': ?takenBy,
    });
    await tester.pump();
    expect(session.status, TerminalSessionStatus.takenOver);
  }

  /// [gesture], aimed at a pane another client took without saying who, on a
  /// machine that can open politely: a gesture elsewhere only asks for it, and
  /// this one takes it at once (#5358). The app-wide retake that runs with it
  /// leaves this pane to it, or its polite open would go out first.
  Future<void> takesPaneNobodyNamed(
    WidgetTester tester,
    Future<void> Function() gesture,
  ) async {
    await pump(tester);
    await takeOver(tester);
    expect(session.takenOverBy, isNull);

    await gesture();
    await tester.pump();
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isTrue);
    expect(taking, findsOneWidget);
    await finish(tester);
  }

  testWidgets(
    'Take control on a pane nobody named took takes it',
    (tester) => takesPaneNobodyNamed(tester, () => tester.tap(takeControl)),
  );

  testWidgets(
    'a click in a pane nobody named took takes it',
    (tester) => takesPaneNobodyNamed(tester, () => click(tester)),
  );

  // Focus that is not a click (⌘1–9, ⌘], a tab switched to) is a pick, not
  // aimed at the pane: one taken by nobody named may be a guest's (#5358).
  testWidgets('focus by key on a pane nobody named took asks politely', (
    tester,
  ) async {
    await pump(tester);
    await takeOver(tester);
    takeOverOther();

    await pump(tester, focusRequest: 1);
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isFalse);
    expect(taking, findsOneWidget, reason: 'the band waits on the answer');
    expect(opensOther(), hasLength(1), reason: 'one gesture, the whole app');
    await finish(tester);
  });

  testWidgets('a pane nobody named took, shown again, asks politely', (
    tester,
  ) async {
    await pump(tester, visible: false);
    await takeOver(tester);

    await pump(tester, visible: true);
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isFalse);
    await finish(tester);
  });

  testWidgets('focus by key on a pane another desktop took takes it', (
    tester,
  ) async {
    await pump(tester);
    await takeOver(tester, takenBy: {'kind': 'desktop', 'name': 'MacBook Pro'});

    await pump(tester, focusRequest: 1);
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isTrue);
    await finish(tester);
  });

  testWidgets('a click on a pane reopening to watch is Take control', (
    tester,
  ) async {
    await pump(tester);
    session.keepWatchingAfterTakeover = (by) => by?.kind == 'guest';
    await session.handleFrame('terminal_closed', {
      'streamId': 'stream-a0',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': dana,
    });
    takeOverOther();
    await tester.pump();
    expect(session.rewatching, isTrue);
    expect(opens(), hasLength(1), reason: 'the open that watches Dana');

    await pump(tester, focusRequest: 1);
    expect(opens(), hasLength(1));
    expect(opensOther(), isEmpty);

    // As a press: the app's other panes come back, and the open already out
    // stays a watcher's (a take is not carried into it).
    await click(tester);
    await tester.pump();
    expect(opens(), hasLength(1));
    expect(opensOther(), hasLength(1));

    await session.handleFrame('terminal_ready', {
      'requestId': opens().last['requestId'],
      'protocolVersion': 3,
      'streamId': 'stream-a0-2',
      'agentId': 'a0',
      'readOnly': true,
      'heldBy': dana,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: 'stream-a0-2',
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode('Dana typing')),
        compressed: false,
        cols: 60,
        rows: 20,
      ),
    );
    await tester.pump();
    expect(session.heldByGuest, isTrue);
    await click(tester);
    await tester.pump();
    expect(opens(), hasLength(2));
    expect(opens().last['takeover'], isTrue);
    expect(taking, findsOneWidget);
    await finish(tester);
  });

  testWidgets('⏎ on a guest-held pane takes control', (tester) async {
    await pump(tester);
    watchGuest(session);
    await tester.pump();

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isTrue);
    await finish(tester);
  });

  /// A Can control guest's [gesture] on its pane while the owner's Mac holds
  /// it: focus alone takes nothing; the gesture takes the guest's own stream
  /// and never the guest's app panes; a click once it holds takes nothing.
  Future<void> guestTakesSharedPane(
    WidgetTester tester,
    Future<void> Function() gesture,
  ) async {
    final guestSent = <({String type, Map<String, dynamic> payload})>[];
    final guest = sessionFor(
      'shared',
      'agent',
      onSend: (type, payload) => guestSent.add((type: type, payload: payload)),
    )..streamId = 'stream-guest';
    guest
      ..watching = true
      ..heldBy = const TerminalClientDescriptor(
        kind: 'desktop',
        name: 'MacBook Pro',
      );
    takeOverOther();
    List<Map<String, dynamic>> guestOpens() => [
      for (final frame in guestSent)
        if (frame.type == 'terminal_open') frame.payload,
    ];

    await pump(tester, target: guest, sharedGuest: true);
    expect(find.text('MacBook Pro took control of this terminal'), findsOne);
    await pump(tester, target: guest, sharedGuest: true, focusRequest: 1);
    expect(guestOpens(), isEmpty);
    expect(opensOther(), isEmpty);

    await gesture();
    await tester.pump();
    expect(guestOpens(), hasLength(1));
    expect(guestOpens().single['takeover'], isTrue);
    expect(taking, findsOneWidget);
    expect(opensOther(), isEmpty, reason: 'the owner\'s panes stay theirs');

    guest
      ..status = TerminalSessionStatus.controlling
      ..notifyListeners();
    await tester.pump();
    await click(tester);
    await tester.pump();
    expect(guestOpens(), hasLength(1), reason: 'it holds the terminal');
    expect(opensOther(), isEmpty);
    await finish(tester);
    guest.dispose();
  }

  testWidgets(
    'a guest takes its pane on Take control, not on focus',
    (tester) => guestTakesSharedPane(tester, () => tester.tap(takeControl)),
  );

  testWidgets(
    'a guest\'s click takes its pane, focus does not',
    (tester) => guestTakesSharedPane(tester, () => click(tester)),
  );

  // A watcher is `opening` from its `terminal_ready` until its first screen;
  // the band is up all that time, and its button sends the take (#5358).
  testWidgets('a guest\'s Take control on its pane before the first screen '
      'takes it', (tester) async {
    final guestSent = <({String type, Map<String, dynamic> payload})>[];
    final guest = sessionFor(
      'shared',
      'agent',
      onSend: (type, payload) => guestSent.add((type: type, payload: payload)),
    )..streamId = 'stream-guest';
    guest
      ..watching = true
      ..heldBy = const TerminalClientDescriptor(
        kind: 'desktop',
        name: 'MacBook Pro',
      )
      ..status = TerminalSessionStatus.opening;
    List<Map<String, dynamic>> guestOpens() => [
      for (final frame in guestSent)
        if (frame.type == 'terminal_open') frame.payload,
    ];

    await pump(tester, target: guest, sharedGuest: true);
    await tester.tap(takeControl);
    await tester.pump();

    expect(guestOpens(), hasLength(1));
    expect(guestOpens().single['takeover'], isTrue);
    await finish(tester);
    guest.dispose();
  });

  testWidgets('a Can view guest\'s click takes nothing', (tester) async {
    final viewSent = <String>[];
    final view = sessionFor(
      'shared',
      'agent',
      onSend: (type, _) => viewSent.add(type),
    )..streamId = 'stream-view';
    view
      ..watching = true
      ..heldBy = const TerminalClientDescriptor(
        kind: 'desktop',
        name: 'MacBook Pro',
      );

    await pump(tester, target: view, readOnly: true);
    await click(tester);
    await tester.pump();
    expect(viewSent.where((t) => t == 'terminal_open'), isEmpty);
    expect(takeControl, findsNothing);
    await finish(tester);
    view.dispose();
  });
}
