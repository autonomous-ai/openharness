import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:xterm/xterm.dart';

import 'keymap_host_test.dart' show key;
import 'swarm_state_test.dart' show createApp;

/// A harness shared with write permission (#5035): the owner's band names who
/// holds the terminal, a pane a guest holds is taken back only by Take
/// control, and the guest's own pane takes nothing by itself and pastes
/// within the share's bound.
void main() {
  late AppNotifier app;
  late List<({String type, Map<String, dynamic> payload})> sent;
  late List<TerminalBinaryFrame> input;
  late TerminalSession session;

  /// Another tile of the same app, taken by another desktop: what a gesture
  /// on the tile under test does to the rest of the app.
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
    int focusRequest = 0,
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
                focusRequest: focusRequest,
                sharedGuest: sharedGuest,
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

  testWidgets('does not take a guest-held pane on focus', (tester) async {
    await pump(tester);
    watchGuest(session);
    takeOverOther();
    await tester.pump();

    await tester.tapAt(tester.getCenter(find.byType(TerminalView)));
    await tester.pump();
    await pump(tester, focusRequest: 1);
    expect(opens(), isEmpty);
    expect(opensOther(), isEmpty, reason: 'no app-wide retake either');

    await tester.tap(takeControl);
    await tester.pump();
    expect(opens(), hasLength(1));
    expect(opens().single['takeover'], isTrue);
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

  testWidgets('guest mode takes only on Take control', (tester) async {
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
    await tester.tapAt(tester.getCenter(find.byType(TerminalView)));
    await tester.pump();
    await pump(tester, target: guest, sharedGuest: true, focusRequest: 1);
    expect(guestOpens(), isEmpty);
    expect(opensOther(), isEmpty);

    await tester.tap(takeControl);
    await tester.pump();
    expect(guestOpens(), hasLength(1));
    expect(guestOpens().single['takeover'], isTrue);
    expect(opensOther(), isEmpty, reason: 'the owner\'s panes stay theirs');
    await finish(tester);
    guest.dispose();
  });

  testWidgets('refuses a paste too long for a shared harness', (tester) async {
    String? clipboard;
    var imageReads = 0;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    const imageChannel = MethodChannel('harness/clipboard_image');
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.getData') {
        return clipboard == null ? null : {'text': clipboard};
      }
      return null;
    });
    messenger.setMockMethodCallHandler(imageChannel, (_) async {
      imageReads++;
      return base64Decode(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      );
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      messenger.setMockMethodCallHandler(imageChannel, null);
    });
    final frames = <TerminalBinaryFrame>[];
    final guest = sessionFor(
      'shared',
      'agent',
      engineId: 'claude',
      onSend: (_, _) {},
      frames: frames,
    )..streamId = 'stream-guest';
    addTearDown(guest.dispose);
    await pump(tester, target: guest, sharedGuest: true);

    // 32 KiB of UTF-8, counted in bytes: each é is two.
    final limit = 'é' * (32 * 1024 ~/ 2);
    clipboard = '${limit}a';
    await key(tester, LogicalKeyboardKey.keyV, cmd: true);
    await tester.pump(const Duration(milliseconds: 20));
    expect(find.text('Paste is too long for a shared harness.'), findsOne);
    expect(frames, isEmpty);

    clipboard = limit;
    await key(tester, LogicalKeyboardKey.keyV, cmd: true);
    await tester.pump(const Duration(milliseconds: 20));
    expect(
      utf8.decode([for (final frame in frames) ...frame.bytes]),
      contains(limit),
    );

    // An image would be read here and sent; an empty clipboard would hand
    // Ctrl+V to the owner's agent, which reads the owner's clipboard.
    frames.clear();
    clipboard = null;
    await key(tester, LogicalKeyboardKey.keyV, cmd: true);
    await tester.pump(const Duration(milliseconds: 20));
    expect(imageReads, 0);
    expect(frames, isEmpty);
    await finish(tester);
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
}
