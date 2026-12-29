import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_action_column.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/terminal/terminal_theme_store.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestFailure;
import 'package:xterm/xterm.dart' show TerminalView;

import 'chat/chat_fixture.dart'
    show expectReadable, lookApp, lookStore, themeLight;
import 'sharing/fake_shared_dial.dart' as shared;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart';

/// The agent page for another account's agent (#5592), control by control as the Desktop's shared
/// pane offers it (spec, "What another account's agent offers"): `read` watches only; `write`
/// types, pastes and attaches only while it controls, takes by a tap or ⏎ and never by arriving
/// or a scroll; neither offers anything that acts on the owner's harness, a mic or answer bands.
/// Both show it as chat too (#5676): its transcript, read through the window, and a composer only
/// while it may type. The page runs over the real app, its window carried by the account's own
/// computer `m` (Task 7's fake dial), the owner's terminal answering behind it.
void main() {
  // Show chat is remembered per agent: in memory here, and back to the terminal after each test.
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setShowsChat('om', 'x', false));

  Map<String, Object?> grant({
    String permission = 'write',
    String? name,
    String engine = 'claude',
  }) => {
    'id': 'grant-x',
    'agentId': 'x',
    'name': name ?? 'Fix x',
    'engine': engine,
    'expiresAt': '2027-01-15T00:00:00.000Z',
    'permission': permission,
  };

  Machine annMac(Map<String, Object?> grant, {String owner = 'Ann'}) =>
      Machine.fromJson({
        'machineId': 'om',
        'name': 'Ann Mac',
        'authMode': 'remote',
        'status': 'running',
        'shared': true,
        'ownerName': owner,
        'shares': [grant],
      });

  /// Claude Code asking, as a keyframe draws it.
  const question =
      '\x1b[H\x1b[2J Do you want to proceed?\r\n'
      '❯ 1. Yes\r\n  2. No\r\n\r\n Esc to cancel · Enter to select';

  /// Every row the Desktop never gives another account's agent, whatever its grant.
  const neverRows = [
    'Copy last reply',
    'Find in terminal',
    'Branches and pull requests',
    'Interrupt',
    'Model',
    'Change agent',
    'Fork',
    'Clone',
    'Rename',
    'Restart',
    'Stop after it finishes',
    'Stop this harness',
    'Delete this harness',
    'Release control',
    'Close shared harness',
    'Remove',
    'Comments',
    'Watch',
    'Viewer',
    'Share',
  ];

  const away = 'Waiting for the owner to reconnect.';
  const studio = <String, dynamic>{'kind': 'desktop', 'name': 'Studio'};
  const paused = 'Typing is paused. Tap here to take control.';
  const ignored = 'Keys are ignored — tap here to take control.';

  late ViewerRig rig;
  late List<shared.ScriptedConn> windows;
  late VoiceInputController voice;
  late ValueNotifier<String> language;

  List<Map<String, dynamic>> opensOf(shared.ScriptedConn conn) => [
    for (final (type, payload) in conn.frames)
      if (type == 'terminal_open') payload,
  ];

  TerminalSession session() => rig.app.paneOfAgent('om', 'x')!.session!;

  /// The owner's terminal answering the last open through the window: [watching] while [heldBy]
  /// drives it, and its first screen.
  Future<void> ready(
    WidgetTester tester, {
    bool watching = false,
    Map<String, dynamic>? heldBy,
    String screen = 'prompt> ',
  }) async {
    final conn = windows.last;
    final open = opensOf(conn).last;
    final streamId = newStreamId();
    unawaited(
      conn.event('terminal_ready', {
        'requestId': open['requestId'],
        'agentId': 'x',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
        if (watching) 'readOnly': true,
        'heldBy': ?heldBy,
      }),
    );
    await tester.pump();
    unawaited(
      conn.onBinary(
        encodeTerminalLocal(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.keyframe,
            streamId: streamId,
            seq: 0,
            bytes: Uint8List.fromList(utf8.encode(screen)),
            compressed: false,
            cols: 80,
            rows: 24,
          ),
        )!,
      ),
    );
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// Pat's phone, his own computer `m` on, opening Ann's `x` shared with [permission]: the
  /// computer carries it, [relayRead] its relay's word, and the page shows it, its terminal live
  /// unless [live] is false.
  Future<void> openShared(
    WidgetTester tester, {
    String permission = 'write',
    bool relayRead = false,
    String? name,
    String engine = 'claude',
    String owner = 'Ann',
    bool live = true,
    bool watching = false,
    Map<String, dynamic>? heldBy,
    String screen = 'prompt> ',
  }) async {
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final dial = shared.FakeSharedDial();
    windows = [];
    rig = viewerApp(
      sharedWindowDial:
          (
            machineId, {
            required onEvent,
            required onStatus,
            required onBinary,
          }) {
            final conn = dial(
              machineId,
              onEvent: onEvent,
              onStatus: onStatus,
              onBinary: onBinary,
            );
            windows.add(conn as shared.ScriptedConn);
            return conn;
          },
    );
    rig.app
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.onShares = () async => [
      annMac(
        grant(permission: permission, name: name, engine: engine),
        owner: owner,
      ),
    ];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    unawaited(rig.app.bootstrap());
    await tester.pump();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await tester.pump();
    expect(rig.app.isSharedMachine('om'), isTrue);
    language = ValueNotifier('en');
    voice = VoiceInputController(
      transcriber: FakeTranscriber().call,
      recorder: FakeVoiceRecorder(),
      language: language,
    );
    unawaited(rig.app.selectAgent('om', 'x'));
    await tester.pump();
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: rig.app,
          machineId: 'om',
          agentId: 'x',
          voice: voice,
        ),
      ),
    );
    await tester.pump();
    if (!live) return;
    windows.last.up();
    await tester.pump();
    windows.last.answer(readOnly: relayRead);
    await tester.pump(const Duration(milliseconds: 100));
    await ready(tester, watching: watching, heldBy: heldBy, screen: screen);
  }

  /// The page, the app and every timer they left, gone inside the test.
  Future<void> leave(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox.shrink());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
    voice.dispose();
    language.dispose();
  }

  Future<void> openSheet(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await tester.pumpAndSettle();
  }

  /// A tap on the prompt: the page anchors the last line at the foot of the screen, so a short
  /// screen's first row is its prompt.
  Future<void> tapTerminal(WidgetTester tester) async {
    await tester.tapAt(
      tester.getTopLeft(find.byType(TerminalView)) + const Offset(100, 8),
    );
    await tester.pump(const Duration(milliseconds: 300));
  }

  void expectNoneOf(List<String> rows) {
    for (final row in rows) {
      expect(find.text(row), findsNothing, reason: row);
    }
  }

  Map<String, dynamic> chatEvent(String type, [String? content]) => {
    'type': type,
    'payload': {'content': ?content},
  };

  /// `Show chat` tapped in the sheet, and the owner's answer to the chat's read: two rows.
  Future<void> showChat(WidgetTester tester) async {
    await openSheet(tester);
    await tester.tap(find.text('Show chat'));
    // Not settled: the chat's spinner turns until its read is answered.
    await tester.pump(const Duration(milliseconds: 500));
    final read = windows.last.requests.lastWhere(
      (request) => request.type == 'observer_chat_read',
    );
    read.answer.complete({
      'requestId': 'r1',
      'events': [
        chatEvent('user_message', 'fix the build'),
        chatEvent('text_delta', 'Done.'),
      ],
      'more': false,
    });
    await tester.pump();
  }

  TextField composerField(WidgetTester tester) => tester.widget<TextField>(
    find.descendant(
      of: find.byType(ChatComposer),
      matching: find.byType(TextField),
    ),
  );

  testWidgets('read: watch only, every row the Desktop gives a read grant', (
    tester,
  ) async {
    await openShared(tester, permission: 'read', screen: question);
    final conn = windows.single;

    // The bar: its name, `<engine> · <owner>`, Live, View only.
    expect(find.text('Fix x'), findsOneWidget);
    expect(find.text('claude · Ann'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);
    expect(find.text('View only'), findsOneWidget);
    // Nothing to type with, nothing to say it with, no chat, no answer to tap.
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);
    expect(find.text(paused), findsNothing);

    // A tap takes nothing; a key goes nowhere.
    final opens = opensOf(conn).length;
    await tapTerminal(tester);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump(const Duration(milliseconds: 300));
    expect(opensOf(conn), hasLength(opens));
    expect(conn.bytes, isEmpty);
    expect(find.text(ignored), findsNothing);

    await openSheet(tester);
    expect(find.text('Paste from clipboard'), findsNothing);
    expect(find.text('Show chat'), findsOneWidget);
    expectNoneOf(neverRows);
    await leave(tester);
  });

  testWidgets('write, controlling: every row the Desktop gives, and no other', (
    tester,
  ) async {
    await openShared(tester, screen: question);
    final conn = windows.single;
    expect(session().acceptsInput, isTrue);

    expect(find.text('Fix x'), findsOneWidget);
    expect(find.text('claude · Ann'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);
    expect(find.text('View only'), findsNothing);
    // Keys, paste, a picture and a file, as the Desktop's guest pane has them.
    final dock = tester.widget<TerminalInputDock>(
      find.byType(TerminalInputDock),
    );
    expect(dock.onPaste, isNotNull);
    expect(dock.onPickImage, isNotNull);
    expect(dock.onTakePhoto, isNotNull);
    expect(dock.onPickFile, isNotNull);
    // No mic, no chat, and the question is answered by typing: no band, no line.
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);
    expect(dock.questionOpen, isFalse);

    // Typing its number answers it.
    session().terminal.textInput('1');
    await tester.pump(const Duration(milliseconds: 100));
    expect(conn.bytes, isNotEmpty);

    await openSheet(tester);
    expect(find.text('Paste from clipboard'), findsOneWidget);
    expect(find.text('Show chat'), findsOneWidget);
    expectNoneOf(neverRows);
    await leave(tester);
  });

  testWidgets('write, watching: the band\'s words; a key is not sent and the '
      'line says so; a tap takes', (tester) async {
    await openShared(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Studio'},
    );
    final conn = windows.single;
    expect(session().watching, isTrue);
    expect(find.text('Studio took control of this terminal'), findsOneWidget);
    expect(find.text(paused), findsOneWidget);
    expect(find.text('View only'), findsNothing);

    // A typed key goes nowhere, and the line says how to type.
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump();
    expect(conn.bytes, isEmpty);
    expect(find.text(ignored), findsOneWidget);

    // Paste is not offered while another holds it.
    await openSheet(tester);
    expect(find.text('Paste from clipboard'), findsNothing);
    await tester.tapAt(const Offset(10, 10));
    await tester.pumpAndSettle();

    // A tap takes.
    final opens = opensOf(conn).length;
    await tapTerminal(tester);
    expect(opensOf(conn), hasLength(opens + 1));
    expect(opensOf(conn).last['takeover'], isTrue);
    await leave(tester);
  });

  // Desktop `terminal_panel.dart` `_ControlBanner.title`: `busy` while the take is in flight.
  testWidgets('write, watching: a take in flight says Taking control…', (
    tester,
  ) async {
    await openShared(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Studio'},
    );
    final conn = windows.single;

    final opens = opensOf(conn).length;
    await tapTerminal(tester);
    expect(opensOf(conn), hasLength(opens + 1));
    expect(find.text('Taking control…'), findsOneWidget);
    expect(find.text('Studio took control of this terminal'), findsNothing);
    expect(find.text(paused), findsNothing);

    await ready(tester);
    expect(session().acceptsInput, isTrue);
    expect(find.text('Taking control…'), findsNothing);
    await leave(tester);
  });

  testWidgets('write, watching with the key bar up: a key on it is ignored, '
      'and the line says so', (tester) async {
    await openShared(tester);
    final conn = windows.single;
    // A tap on the terminal it controls asks for the keyboard; a hardware keyboard's never rises,
    // and the key bar stays for `esc`.
    await tapTerminal(tester);
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('esc'), findsOneWidget);

    // Studio takes the terminal: this phone watches it.
    unawaited(
      conn.event('terminal_closed', {
        'streamId': session().streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': studio,
      }),
    );
    await tester.pump();
    await ready(tester, watching: true, heldBy: studio);
    expect(find.text('Studio took control of this terminal'), findsOneWidget);
    expect(find.text(paused), findsOneWidget);

    final sent = conn.bytes.length;
    await tester.tap(find.text('esc'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(conn.bytes, hasLength(sent));
    expect(find.text(ignored), findsOneWidget);
    await leave(tester);
  });

  testWidgets('write, watching: keys ignored, then the holder lets go: the '
      'line starts over', (tester) async {
    await openShared(tester, watching: true, heldBy: studio);
    final conn = windows.single;
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump();
    expect(find.text(ignored), findsOneWidget);

    unawaited(
      conn.event('terminal_free', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': session().streamId,
      }),
    );
    await tester.pump();

    expect(find.text('Nobody controls this terminal'), findsOneWidget);
    expect(find.text(paused), findsOneWidget);
    expect(find.text(ignored), findsNothing);
    await leave(tester);
  });

  testWidgets('write, watching: a scroll reads back, and takes nothing', (
    tester,
  ) async {
    await openShared(
      tester,
      watching: true,
      // A history to scroll back through.
      screen: [for (var i = 0; i < 80; i++) 'line $i'].join('\r\n'),
    );
    final conn = windows.single;
    final opens = opensOf(conn).length;

    await tester.drag(find.byType(TerminalView), const Offset(0, 200));
    await tester.pump(const Duration(seconds: 2));

    expect(opensOf(conn), hasLength(opens));
    await leave(tester);
  });

  testWidgets('write, watching: ⏎ takes', (tester) async {
    await openShared(tester, watching: true);
    final conn = windows.single;
    expect(
      find.text('Another app took control of this terminal'),
      findsOneWidget,
    );
    final opens = opensOf(conn).length;

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump(const Duration(milliseconds: 300));

    expect(opensOf(conn), hasLength(opens + 1));
    expect(opensOf(conn).last['takeover'], isTrue);
    await leave(tester);
  });

  // Desktop `terminal_panel.dart` `_ControlBanner.title`: `free` (the session's `holderLeft`) says
  // nobody controls it, before any taker's name.
  testWidgets('write, watching: the holder lets go: nobody controls it; a tap '
      'takes', (tester) async {
    await openShared(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Studio'},
    );
    final conn = windows.single;
    expect(find.text('Studio took control of this terminal'), findsOneWidget);

    unawaited(
      conn.event('terminal_free', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': session().streamId,
      }),
    );
    await tester.pump();

    expect(find.text('Nobody controls this terminal'), findsOneWidget);
    expect(
      find.text('Another app took control of this terminal'),
      findsNothing,
    );
    expect(find.text(paused), findsOneWidget);

    final opens = opensOf(conn).length;
    await tapTerminal(tester);
    expect(opensOf(conn), hasLength(opens + 1));
    expect(opensOf(conn).last['takeover'], isTrue);
    await leave(tester);
  });

  testWidgets('write a computer carries read only: View only, no keys', (
    tester,
  ) async {
    await openShared(tester, relayRead: true);

    expect(find.text('View only'), findsOneWidget);
    expect(find.byType(TerminalInputDock), findsNothing);
    final opens = opensOf(windows.single).length;
    await tapTerminal(tester);
    expect(opensOf(windows.single), hasLength(opens));
    await leave(tester);
  });

  // #5676: Chat for another account's agent, as for one's own, with what a guest may do in it.
  testWidgets(
    'read: Show chat shows the transcript, and nothing to type with',
    (tester) async {
      await openShared(tester, permission: 'read');
      await showChat(tester);

      expect(find.byType(ChatTranscriptView), findsOneWidget);
      expect(find.text('fix the build'), findsOneWidget);
      expect(find.text('Done.'), findsOneWidget);
      expect(find.byType(ChatComposer), findsNothing);
      expect(find.byType(TerminalInputDock), findsNothing);
      expect(find.byType(TerminalActionColumn), findsNothing);

      // Back to the terminal from the same sheet.
      await openSheet(tester);
      expect(find.text('Show chat'), findsNothing);
      await tester.tap(find.text('Show terminal'));
      await tester.pump(const Duration(milliseconds: 500));
      expect(find.byType(ChatTranscriptView), findsNothing);
      await leave(tester);
    },
  );

  // The owner's Share reads only Claude Code's and Codex's turns: another engine's agent has no Chat to show.
  testWidgets('an engine other than Claude Code and Codex: no Show chat, and '
      'its terminal though chat was chosen', (tester) async {
    await chatViewStore.setShowsChat('om', 'x', true);
    await openShared(tester, engine: 'opencode');
    await tester.pump(const Duration(milliseconds: 500));

    expect(find.byType(TerminalView), findsOneWidget);
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.byType(ChatNotice), findsNothing);
    expect([
      for (final request in windows.single.requests)
        if (request.type == 'observer_chat_read') request,
    ], isEmpty);

    await openSheet(tester);
    expect(find.text('Show chat'), findsNothing);
    expect(find.text('Show terminal'), findsNothing);
    await leave(tester);
  });

  testWidgets('codex: Show chat', (tester) async {
    await openShared(tester, engine: 'codex');
    await openSheet(tester);
    expect(find.text('Show chat'), findsOneWidget);
    await leave(tester);
  });

  testWidgets('write: a composer with no Stop, chip, + or mic, the agent at '
      'work or not', (tester) async {
    await openShared(tester);
    await showChat(tester);
    unawaited(
      windows.single.event('observer_chat_events', {
        'agentId': 'x',
        'events': [chatEvent('turn_started')],
      }),
    );
    await tester.pump();

    final composer = tester.widget<ChatComposer>(find.byType(ChatComposer));
    expect(composer.working, isTrue);
    expect(composer.onStop, isNull);
    expect(composer.onAttach, isNull);
    expect(composer.model, isNull);
    expect(composer.onModel, isNull);
    expect(composer.mic, isNull);
    expect(composer.commands, isNull);
    expect(composer.sheetCommands, isEmpty);
    expect(find.text('Ask anything'), findsOneWidget);
    expect(find.byTooltip('Stop'), findsNothing);
    expect(find.byTooltip('Attach'), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);
    await leave(tester);
  });

  testWidgets('write: a message goes as the chat\'s send; a refusal flashes '
      'its words and keeps the text', (tester) async {
    await openShared(tester);
    await showChat(tester);
    final conn = windows.single;
    List<shared.ScriptedRequest> sends() => [
      for (final request in conn.requests)
        if (request.type == 'observer_chat_send') request,
    ];

    await tester.enterText(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      ),
      'ship it',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    expect(sends().single.payload, {'agentId': 'x', 'content': 'ship it'});
    sends().single.answer.complete({'requestId': 'r', 'ok': true});
    await tester.pump();
    expect(composerField(tester).controller!.text, isEmpty);
    // Never typed into the terminal.
    expect(conn.bytes, isEmpty);

    await tester.enterText(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      ),
      'again',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    sends().last.answer.completeError(
      WsRequestFailure(
        responseType: 'observer_chat_send_result',
        code: 'VIEW_ONLY',
      ),
    );
    await tester.pump();
    expect(find.text('✗ View only'), findsOneWidget);
    // In the chat's own style, not the terminal's line.
    expect(
      tester.widget<Text>(find.text('✗ View only')).style?.color,
      Theme.of(tester.element(find.text('✗ View only'))).colorScheme.error,
    );
    expect(composerField(tester).controller!.text, 'again');
    await tester.pump(const Duration(seconds: 2));
    expect(find.text('✗ View only'), findsNothing);
    await leave(tester);
  });

  /// [label] tapped in the sheet, the chat it shows read already.
  Future<void> inMenu(WidgetTester tester, String label) async {
    await openSheet(tester);
    await tester.tap(find.text(label));
    await tester.pump(const Duration(milliseconds: 500));
  }

  Finder box() => find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(TextField),
  );

  testWidgets('write: typed words and their caret stay through Show terminal', (
    tester,
  ) async {
    await openShared(tester);
    await showChat(tester);
    await tester.enterText(box(), 'half a thought');
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: 'half a thought',
        selection: TextSelection.collapsed(offset: 6),
      ),
    );
    await tester.pump();
    await inMenu(tester, 'Show terminal');
    expect(find.byType(ChatComposer), findsNothing);
    await inMenu(tester, 'Show chat');
    expect(composerField(tester).controller!.text, 'half a thought');
    expect(composerField(tester).controller!.selection.extentOffset, 6);
    await leave(tester);
  });

  for (final (went, typed, left) in [
    (true, '', ''),
    (true, ' and this', 'and this'),
    (false, '', 'ship it'),
    (false, ' and this', 'ship it and this'),
  ]) {
    testWidgets('write: "ship it" ${went ? 'goes' : 'is refused'} while the '
        'terminal shows, "$typed" typed since: "$left" is left', (
      tester,
    ) async {
      await openShared(tester);
      await showChat(tester);
      await tester.enterText(box(), 'ship it');
      await tester.pump();
      await tester.tap(find.byTooltip('Send'));
      await tester.pump();
      await tester.enterText(box(), 'ship it$typed');
      await inMenu(tester, 'Show terminal');
      final send = windows.single.requests.singleWhere(
        (request) => request.type == 'observer_chat_send',
      );
      if (went) {
        send.answer.complete({'requestId': 'r', 'ok': true});
      } else {
        send.answer.completeError(
          WsRequestFailure(
            responseType: 'observer_chat_send_result',
            code: 'VIEW_ONLY',
          ),
        );
      }
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));
      await inMenu(tester, 'Show chat');
      expect(composerField(tester).controller!.text, left);
      expect(rig.app.sentMessages.line('om', 'x'), isNull);
      await leave(tester);
    });
  }

  for (final chatOpen in [true, false]) {
    testWidgets('write: typed words outlast a window that ended, and go with '
        'the grant, the ${chatOpen ? 'chat' : 'terminal'} showing', (
      tester,
    ) async {
      await openShared(tester);
      await showChat(tester);
      await tester.enterText(box(), 'half a thought');
      await tester.pump();
      if (!chatOpen) await inMenu(tester, 'Show terminal');
      // Her agent stopped: the grant is still in the shares.
      unawaited(
        windows.single.event(sharedWindowClosed, {'code': 'SHARING_ENDED'}),
      );
      await tester.pump();
      await tester.tap(find.text('Retry'));
      await tester.pump();
      windows.last.up();
      await tester.pump();
      windows.last.answer(readOnly: false);
      await tester.pump(const Duration(milliseconds: 100));
      await ready(tester);
      if (!chatOpen) await inMenu(tester, 'Show chat');
      expect(composerField(tester).controller!.text, 'half a thought');
      if (!chatOpen) await inMenu(tester, 'Show terminal');

      rig.api.onShares = () async => const [];
      rig.api.sharesChanged();
      unawaited(rig.app.refreshMachines());
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('Sharing ended'), findsOneWidget);
      expect(rig.app.sentMessages.box('om', 'x'), isEmpty);
      await leave(tester);
    });
  }

  testWidgets("one's own chat: a message that did not go flashes no line over "
      'it', (tester) async {
    // Pat's own `a` on `m`, beside the shared one, as chat; its terminal never answers the take.
    await openShared(tester, live: false);
    await chatViewStore.setShowsChat('m', 'a', true);
    addTearDown(() => chatViewStore.setShowsChat('m', 'a', false));
    unawaited(rig.app.selectAgent('m', 'a'));
    await tester.pump();
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: rig.app,
          machineId: 'm',
          agentId: 'a',
          voice: voice,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 500));

    await tester.enterText(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      ),
      'ship it',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    // The take waits 6 s for the terminal, then gives up.
    for (var i = 0; i < 62; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(composerField(tester).controller!.text, 'ship it');
    expect(find.text('✗ not sent'), findsNothing);
    await leave(tester);
  });

  testWidgets("one's own chat: no words while the mic records, and its line "
      'over the composer (#5803)', (tester) async {
    await openShared(tester);
    final recorder = FakeVoiceRecorder();
    final backend = FakeVoiceStreamBackend();
    final voice = VoiceInputController(
      transcriber: (FakeTranscriber()..fails = true).call,
      recorder: recorder,
      language: language,
      stream: backend.dial,
    );
    addTearDown(voice.dispose);
    await chatViewStore.setShowsChat('m', 'a', true);
    addTearDown(() => chatViewStore.setShowsChat('m', 'a', false));
    unawaited(rig.app.selectAgent('m', 'a'));
    await tester.pump();
    await tester.pumpWidget(
      MaterialApp(
        home: TerminalPage(
          notifier: rig.app,
          machineId: 'm',
          agentId: 'a',
          voice: voice,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 500));

    // The terminal under the chat takes input.
    rig.app.paneOfAgent('m', 'a')!.session!
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream'
      ..notifyListeners();
    await tester.pump();
    await tester.tap(find.byType(ChatMicButton));
    await tester.pump();
    await tester.pump();
    recorder.speak(600);
    backend.socket.partial('một hai', isFinal: true, end: 0.3);
    await tester.pump();
    expect(find.textContaining('một hai'), findsNothing);
    expect(find.text('listening…'), findsNothing);

    // The stream fails and so does the batch: the take is kept, and its line stands over the
    // composer.
    backend.socket.say({'type': 'error', 'code': 'UPSTREAM_FAILED'});
    await tester.tap(find.byType(ChatMicButton));
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();
    }
    final line = find.text('audio is kept · tap the mic to send');
    expect(line, findsOneWidget);
    expect(
      tester.getRect(line).bottom,
      lessThanOrEqualTo(tester.getRect(find.byType(ChatComposer)).top),
    );

    // VoiceOver is offered the swipe down as Delete.
    final semantics = tester.ensureSemantics();
    await tester.pump();
    expect(
      tester
          .getSemantics(find.byType(ChatMicButton))
          .getSemanticsData()
          .customSemanticsActionIds,
      contains(
        CustomSemanticsAction.getIdentifier(
          const CustomSemanticsAction(label: 'Delete'),
        ),
      ),
    );
    semantics.dispose();

    // A swipe down on the mic deletes the kept take, and its line.
    await tester.drag(find.byType(ChatMicButton), const Offset(0, 60));
    await tester.pump();
    expect(voice.kept, isNull);
    expect(line, findsNothing);
    await leave(tester);
  });

  testWidgets('a question on the screen: read-only in the chat; Answer in '
      'terminal shows the terminal, and raises no keyboard', (tester) async {
    await openShared(tester, screen: question);
    await showChat(tester);
    // The watcher reads the screen once its output settles.
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.text('Do you want to proceed?'), findsOneWidget);
    expect(find.text('Answer in terminal'), findsOneWidget);
    expect(find.text('1. Yes'), findsNothing);
    expect(tester.testTextInput.hasAnyClients, isFalse);

    await tester.tap(find.text('Answer in terminal'));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.byType(TerminalView), findsOneWidget);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    expect(find.text('esc'), findsNothing);
    expect(windows.single.bytes, isEmpty);
    await leave(tester);
  });

  testWidgets('access removed with the chat open: its words in the chat\'s '
      'place, and nothing to type with', (tester) async {
    await openShared(tester);
    await showChat(tester);

    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}),
    );
    await tester.pump();

    expect(
      find.descendant(
        of: find.byType(ChatNotice),
        matching: find.text('Access removed'),
      ),
      findsOneWidget,
    );
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.text('fix the build'), findsNothing);
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);
    await leave(tester);
  });

  testWidgets('the chat opened before its window answers: nothing failed or '
      'asked; one read once live; away, the cover\'s words', (tester) async {
    await chatViewStore.setShowsChat('om', 'x', true);
    await openShared(tester, live: false);
    List<shared.ScriptedRequest> reads() => [
      for (final request in windows.last.requests)
        if (request.type == 'observer_chat_read') request,
    ];
    Finder notice(String words) => find.descendant(
      of: find.byType(ChatNotice),
      matching: find.text(words),
    );

    // Its computer still dialled: the chat's spinner, and nothing to retry.
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.text("Couldn't load the chat."), findsNothing);
    expect(find.text('Retry'), findsNothing);
    expect(reads(), isEmpty);
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);

    windows.last.up();
    await tester.pump();
    windows.last.answer(readOnly: false);
    await tester.pump(const Duration(milliseconds: 100));
    expect(reads(), hasLength(1));
    reads().single.answer.complete({
      'requestId': 'r1',
      'events': [chatEvent('user_message', 'fix the build')],
      'more': false,
    });
    await tester.pump();
    expect(find.text('fix the build'), findsOneWidget);

    // The owner goes out of reach: the terminal's cover's words, in the chat's place.
    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
    );
    await tester.pump();
    expect(notice(away), findsOneWidget);
    expect(find.text('fix the build'), findsNothing);
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.text('Retry'), findsNothing);

    // None of the account's computers on: its words too.
    unawaited(windows.single.event('node_status', {'online': false}));
    await tester.pump();
    expect(notice('One of your computers must be on'), findsOneWidget);
    expect(reads(), hasLength(1));
    await leave(tester);
  });

  testWidgets('owner away over a screen, the chat open: its words once, in the '
      'chat\'s place', (tester) async {
    await openShared(tester);
    await showChat(tester);

    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
    );
    await tester.pump();

    // The terminal's line under it says nothing over the chat's.
    expect(find.text(away), findsOneWidget);
    expect(
      find.descendant(of: find.byType(ChatNotice), matching: find.text(away)),
      findsOneWidget,
    );
    await leave(tester);
  });

  testWidgets("away and back, the chat open: its rows, and no Reconnecting… of "
      "one's own chats, though no line is proved", (tester) async {
    await openShared(tester);
    await showChat(tester);
    final asked = Completer<Map<String, dynamic>>();
    rig.conn('m').answers['terminal_capabilities'] = (_) => asked.future;
    rig.app
      ..handleAppPaused()
      ..handleAppResumed();

    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(seconds: 1));
      expect(rig.app.lineProved('m'), isFalse);
      expect(find.text('fix the build'), findsOneWidget);
      expect(find.text('Reconnecting…'), findsNothing);
    }
    asked.complete(capabilities());
    await leave(tester);
  });

  testWidgets('owner away: Reconnecting, and the Desktop\'s line', (
    tester,
  ) async {
    await openShared(tester);

    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
    );
    await tester.pump();

    expect(find.text('Reconnecting'), findsOneWidget);
    expect(find.text(away), findsOneWidget);
    expect(find.textContaining('harness start'), findsNothing);
    await leave(tester);
  });

  // Desktop `shared_terminal_watch.dart`: while the owner's harness is not running the pane asks
  // for it again every 10 s, politely, its label `Not running` across the asks; it stops once it
  // runs, in a pocket and once the pane closes.
  testWidgets('not running: asked for again every 10 s until it runs', (
    tester,
  ) async {
    await openShared(tester);
    final conn = windows.single;
    unawaited(
      conn.event('terminal_closed', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': session().streamId,
        'reason': 'pane exited',
      }),
    );
    await tester.pump();
    expect(find.text('Not running'), findsOneWidget);
    expect(find.textContaining('This view reconnects'), findsOneWidget);
    final opens = opensOf(conn).length;

    await tester.pump(const Duration(seconds: 9));
    expect(opensOf(conn), hasLength(opens));
    await tester.pump(const Duration(seconds: 1));
    expect(opensOf(conn), hasLength(opens + 1));
    expect(opensOf(conn).last['takeover'], isFalse);
    // Asking is no answer: the label does not flash Live.
    expect(find.text('Not running'), findsOneWidget);

    // Still not running: refused, and asked again 10 s on.
    unawaited(
      conn.event('terminal_error', {
        'protocolVersion': TerminalSession.protocolVersion,
        'requestId': opensOf(conn).last['requestId'],
        'code': 'AGENT_NOT_FOUND',
        'message': 'not running',
      }),
    );
    await tester.pump();
    expect(find.text('Not running'), findsOneWidget);
    await tester.pump(const Duration(seconds: 10));
    expect(opensOf(conn), hasLength(opens + 2));

    // In a pocket: nothing; back in front, at once, then every 10 s.
    unawaited(
      conn.event('terminal_error', {
        'protocolVersion': TerminalSession.protocolVersion,
        'requestId': opensOf(conn).last['requestId'],
        'code': 'AGENT_NOT_FOUND',
        'message': 'not running',
      }),
    );
    await tester.pump();
    rig.app.handleAppPaused();
    await tester.pump(const Duration(minutes: 1));
    expect(opensOf(conn), hasLength(opens + 2));
    rig.app.handleAppResumed();
    await tester.pump();
    expect(opensOf(conn), hasLength(opens + 3));

    // The owner starts it again: Live, and nothing more is asked.
    await ready(tester);
    expect(find.text('Live'), findsOneWidget);
    // Past a whole period; short of the session's own resync, which this owner never answers.
    await tester.pump(const Duration(seconds: 15));
    expect(opensOf(conn), hasLength(opens + 3));
    await leave(tester);
  });

  testWidgets('not running: a closed pane asks nothing more', (tester) async {
    await openShared(tester);
    final conn = windows.single;
    final pane = rig.app.paneOfAgent('om', 'x')!;
    unawaited(
      conn.event('terminal_closed', {
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': session().streamId,
        'reason': 'pane exited',
      }),
    );
    await tester.pump();
    final opens = opensOf(conn).length;

    await tester.pumpWidget(const SizedBox.shrink());
    await rig.app.closePane(pane.id);
    await tester.pump(const Duration(minutes: 1));
    expect(opensOf(conn), hasLength(opens));
    expect(conn.closed, isTrue);
    await leave(tester);
  });

  testWidgets('no computer of the account on: the cover says so', (
    tester,
  ) async {
    await openShared(tester, live: false);
    expect(find.text('Fix x'), findsOneWidget);

    // The account's computer goes away: nothing else of the account can carry it.
    unawaited(windows.single.event('node_status', {'online': false}));
    await tester.pump();

    expect(
      rig.app.sharedWindowStatus(rig.app.paneOfAgent('om', 'x')!),
      SharedWindowStatus.noComputer,
    );
    expect(find.text('One of your computers must be on'), findsOneWidget);
    expect(find.textContaining('harness start'), findsNothing);
    await leave(tester);
  });

  testWidgets('access removed: the bar says so; Retry opens it again', (
    tester,
  ) async {
    await openShared(tester);

    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}),
    );
    await tester.pump();

    expect(find.text('Sharing ended'), findsOneWidget);
    expect(find.text('Access removed'), findsOneWidget);
    expect(find.text('Remove'), findsNothing);
    expect(session().acceptsInput, isFalse);

    await tester.tap(find.text('Retry'));
    await tester.pump();
    expect(windows, hasLength(2));
    await leave(tester);
  });

  testWidgets('the last grant on the machine taken back while on screen: '
      'Sharing ended, and still nothing of an own agent', (tester) async {
    await openShared(tester);
    expect(find.text('Live'), findsOneWidget);

    // The owner takes back the only grant on her computer: the shares no longer name it.
    rig.api.onShares = () async => const [];
    rig.api.sharesChanged();
    unawaited(rig.app.refreshMachines());
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(rig.app.isSharedMachine('om'), isFalse);

    expect(find.text('Sharing ended'), findsOneWidget);
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);
    await openSheet(tester);
    expectNoneOf(neverRows);
    await leave(tester);
  });

  testWidgets('the shared bar sits under the names, from the left edge, the '
      'whole width', (tester) async {
    await openShared(tester);

    final title = tester.getRect(find.byKey(const ValueKey('terminal-title')));
    final bar = tester.getRect(
      find
          .ancestor(of: find.text('Live'), matching: find.byType(ColoredBox))
          .first,
    );
    // On the title's ground, as the Desktop's bar sits under its header: across the page, and
    // straight under the names, above the fade into the terminal.
    expect(bar.left, 0);
    expect(bar.width, title.width);
    expect(bar.top, title.bottom);
    // Its words start where the names do.
    expect(
      tester.getTopLeft(find.text('Live')).dx,
      greaterThan(tester.getTopLeft(find.text('Fix x')).dx),
    );
    expect(
      tester.getTopLeft(find.text('Live')).dx,
      lessThan(tester.getTopLeft(find.text('Fix x')).dx + 20),
    );
    await leave(tester);
  });

  testWidgets("in a light app the shared bar over the chat is the app's, on "
      "the title's ground", (tester) async {
    terminalThemeStore.value = TerminalThemeChoice.light;
    addTearDown(() => terminalThemeStore.value = TerminalThemeChoice.fallback);
    await openShared(tester, permission: 'read', relayRead: true);
    await showChat(tester);
    await tester.pumpWidget(
      lookApp(
        lookStore(themeLight),
        TerminalLook(
          child: TerminalPage(
            notifier: rig.app,
            machineId: 'om',
            agentId: 'x',
            voice: voice,
          ),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 500));

    expect(find.byType(ChatTranscriptView), findsOneWidget);
    for (final words in ['Live', 'View only']) {
      await expectReadable(tester, find.text(words));
    }
    final bar = find.ancestor(
      of: find.text('Live'),
      matching: find.byType(ColoredBox),
    );
    expect(
      tester.widget<ColoredBox>(bar.first).color,
      HarnessPalette.paper.background,
    );
    await leave(tester);
  });

  testWidgets('160-character names with a bidi mark show as one plain line', (
    tester,
  ) async {
    await openShared(
      tester,
      name: '\u202Efix ${'a' * 160}',
      owner: '\u202EAnn ${'b' * 160}',
    );

    for (final start in ['fix a', 'claude · Ann b']) {
      final shown = tester
          .widgetList<Text>(find.byType(Text))
          .where((text) => (text.data ?? '').startsWith(start))
          .single;
      expect(shown.data, isNot(contains('\u202E')));
      expect(shown.maxLines, 1);
      expect(shown.overflow, TextOverflow.ellipsis);
    }
    await leave(tester);
  });
}
