import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/phone/agents_list_page.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/find_models.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/terminal_action_column.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'sharing/fake_shared_dial.dart' as shared;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// A tab another account shared, on the phone, clicked through as a person does (#5592): the phone
/// shell over the real API client and an in-process backend, the account's own computer `m` played
/// by its socket, and the window to the owner's agent by Task 7's fake dial, the owner's terminal
/// answering behind it.
///
/// Pat signs in on this phone, his own computer `m` running `Notes`. Ann shares her tab "Launch"
/// with him: on her computer `om`, `Plan launch` (Can view) and `Fix login` (Can control), placed on
/// Pat's desk by one of his desktops in her order, `Plan launch` first.
void main() {
  // memberDeskTabId of Ann's tab, as `shared_tab_test.dart` derives it.
  const launchId = '184d7473a93163bdad62494806ed222b';

  Map<String, Object?> grant(String agentId, String name, String permission) =>
      {
        'id': 'grant-$agentId',
        'agentId': agentId,
        'name': name,
        'engine': 'claude',
        'ownerPublicKey': '${'A' * 43}=',
        'expiresAt': '2027-01-15T00:00:00.000Z',
        'permission': permission,
      };

  /// `/api/harness-shares`: Ann's computer, [status] as the backend's presence says, and her two
  /// grants; `Fix login` under [fixLogin].
  Map<String, Object?> shares({
    String status = 'running',
    String fixLogin = 'write',
  }) => {
    'machines': [
      {
        'machineId': 'om',
        'name': 'Ann Mac',
        'authMode': 'remote',
        'status': status,
        'shared': true,
        'ownerName': 'Ann',
        // The backend's order, not the desk's.
        'shares': [
          grant('x', 'Fix login', fixLogin),
          grant('y', 'Plan launch', 'read'),
        ],
      },
    ],
  };

  final desk = {
    'revision': 3,
    'tabs': [
      {
        'id': 'w',
        'name': 'Work',
        'nameIsCustom': true,
        'panes': [
          {'machineId': 'm', 'agentId': 'a'},
        ],
      },
      {
        'id': launchId,
        'name': 'Launch',
        'nameIsCustom': true,
        'panes': [
          {'machineId': 'om', 'agentId': 'y'},
          {'machineId': 'om', 'agentId': 'x'},
        ],
      },
    ],
  };

  /// Claude Code asking, as a keyframe draws it.
  const question =
      '\x1b[H\x1b[2J Do you want to proceed?\r\n'
      '❯ 1. Yes\r\n  2. No\r\n\r\n Esc to cancel · Enter to select';

  const away = 'Waiting for the owner to reconnect.';
  const ignored = 'Keys are ignored — tap here to take control.';

  late ViewerRig rig;
  late _Backend backend;
  late shared.FakeSharedDial dial;
  late List<shared.ScriptedConn> windows;

  /// Lets the app's microtasks and zero-length timers run, on the test's clock.
  Future<void> flush(WidgetTester tester) async {
    for (var i = 0; i < 20; i++) {
      await tester.pump(Duration.zero);
    }
  }

  /// Frames at a person's pace: animations, the debounced attach, the open.
  Future<void> frames(WidgetTester tester) async {
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 150));
    }
  }

  /// Pat's phone launched over [storage] (by default, last on `Notes`), signed in, `m` up, the
  /// desk read, and the shell on screen. The shares answer when [sharesAnswer] does.
  Future<void> launch(
    WidgetTester tester, {
    MemoryKeyValueStore? storage,
    Future<Object> Function()? sharesAnswer,
  }) async {
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    dial = shared.FakeSharedDial();
    windows = [];
    rig = viewerApp(
      storage:
          storage ??
          (MemoryKeyValueStore()
            ..values['phone_last_agent_v1'] = jsonEncode({
              'machineId': 'm',
              'agentId': 'a',
            })),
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
    backend = _Backend({
      '/api/auth/me': () async => {
        'user': {'id': 'u1', 'email': 'pat@example.com', 'name': 'Pat'},
      },
      '/api/machines': () async => {
        'machines': [
          {
            'machineId': 'm',
            'authMode': 'remote',
            'name': 'Pat Mac',
            'status': 'online',
          },
        ],
      },
      '/api/harness-shares': sharesAnswer ?? () async => shares(),
      '/api/desk': () async => desk,
    });
    rig.app.api = ApiClient(
      config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
      session: AuthSession(storage: MemoryKeyValueStore()),
      auth: _Tokens(),
      httpClientAdapter: backend,
    );
    final own = rig.conn('m').answers;
    own['agents_list'] = (_) => {
      'agents': [agentJson('a', name: 'Notes')],
    };
    own['terminal_capabilities'] = (_) => capabilities();
    unawaited(rig.app.bootstrap());
    await flush(tester);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await flush(tester);
    unawaited(rig.app.deskSyncForTest());
    await flush(tester);
    await tester.pumpWidget(MaterialApp(home: PhoneShell(notifier: rig.app)));
    await frames(tester);
  }

  /// The shell, the app and every timer they left, gone inside the test.
  Future<void> shutDown(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  TerminalPage onScreen(WidgetTester tester) =>
      tester.widget<TerminalPage>(find.byType(TerminalPage).first);

  String shown(WidgetTester tester) {
    final page = onScreen(tester);
    return '${page.machineId}/${page.agentId}';
  }

  /// Find swiped in from the terminal, as a person pulls it.
  Future<void> openFind(WidgetTester tester) async {
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byType(TerminalSearchOverlay), findsOneWidget);
  }

  Finder chip(String name) => find.descendant(
    of: find.byType(DeskTabFilterBar),
    matching: find.text(name),
  );

  DeskTabFilterChoice choice(WidgetTester tester, String name) => tester
      .widget<DeskTabFilterBar>(find.byType(DeskTabFilterBar))
      .choices
      .singleWhere((choice) => choice.name == name);

  /// [name]'s row in Find, not its name on the terminal behind it.
  Finder row(String name) => find.descendant(
    of: find.byType(TerminalSearchOverlay),
    matching: find.text(name, findRichText: true),
  );

  /// The rows Find lists, top to bottom.
  List<String> listed(WidgetTester tester) {
    final names = [
      for (final name in ['Notes', 'Plan launch', 'Fix login'])
        if (row(name).evaluate().isNotEmpty) name,
    ];
    double top(String name) => tester.getTopLeft(row(name).first).dy;
    return names..sort((a, b) => top(a).compareTo(top(b)));
  }

  /// A row tapped: Find closes and the shell opens the agent.
  Future<void> openFrom(WidgetTester tester, String name) async {
    await tester.tap(row(name).first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await frames(tester);
    expect(find.byType(TerminalSearchOverlay), findsNothing);
  }

  List<Map<String, dynamic>> opensOf(shared.ScriptedConn conn) => [
    for (final (type, payload) in conn.frames)
      if (type == 'terminal_open') payload,
  ];

  /// What reached the owner through [conn]: the text of every keystroke and paste sent.
  String sent(shared.ScriptedConn conn) => [
    for (final bytes in conn.bytes)
      if (decodeTerminalLocal(bytes) case final frame?
          when frame.kind == TerminalBinaryKind.input ||
              frame.kind == TerminalBinaryKind.paste)
        utf8.decode(frame.bytes),
  ].join();

  TerminalSession session() => rig.app.paneOfAgent('om', 'x')!.session!;

  /// The owner's terminal answering the last open through the window: [watching] while [heldBy]
  /// drives it, [readOnly] for a read share, and its first screen.
  Future<void> ownerAnswers(
    WidgetTester tester, {
    bool watching = false,
    bool readOnly = false,
    Map<String, dynamic>? heldBy,
    String screen = 'prompt> ',
  }) async {
    final conn = windows.last;
    final open = opensOf(conn).last;
    final streamId = newStreamId();
    unawaited(
      conn.event('terminal_ready', {
        'requestId': open['requestId'],
        'agentId': open['agentId'],
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': streamId,
        if (watching || readOnly) 'readOnly': true,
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

  /// The account's own computer `m` carrying the window it was dialled for: up, and the share open
  /// there, [relayRead] its relay's word.
  Future<void> carried(WidgetTester tester, {bool relayRead = false}) async {
    windows.last.up();
    await tester.pump();
    windows.last.answer(readOnly: relayRead);
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// [name] in Ann's tab, opened from Find as a person does, and carried by `m`.
  Future<void> openShared(
    WidgetTester tester,
    String name, {
    bool relayRead = false,
  }) async {
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();
    await openFrom(tester, name);
    await carried(tester, relayRead: relayRead);
  }

  /// A tap on the prompt, where a person types: the page anchors the screen's last line, the
  /// cursor's here, at the foot of the phone's screen.
  Future<void> tapTerminal(WidgetTester tester) async {
    final foot = tester.view.physicalSize.height / tester.view.devicePixelRatio;
    final at = Offset(40, foot - 8);
    final terminal = tester.renderObject(find.byType(TerminalView).first);
    expect(
      tester.hitTestOnBinding(at).path.map((entry) => entry.target),
      contains(terminal),
    );
    await tester.tapAt(at);
    await tester.pump(const Duration(milliseconds: 300));
  }

  Future<void> openSheet(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await tester.pumpAndSettle();
  }

  /// Nothing on screen that acts on the owner's harness: no Stop, no Interrupt, no close.
  void expectNothingStops() {
    for (final words in ['Stop', 'Interrupt', 'Close shared harness']) {
      expect(find.textContaining(words), findsNothing, reason: words);
    }
  }

  /// What the software keyboard holds: the buffer the terminal last handed it ([handed]), and what
  /// was typed into it since.
  Map<String, dynamic>? handed;
  late String keyboard;

  /// [text] typed on the software keyboard: added to what it holds, as an IME adds a key.
  Future<void> type(WidgetTester tester, String text) async {
    final state = tester.testTextInput.editingState!;
    if (!identical(state, handed)) {
      handed = state;
      keyboard = state['text'] as String;
    }
    keyboard += text;
    tester.testTextInput.updateEditingValue(
      TextEditingValue(
        text: keyboard,
        selection: TextSelection.collapsed(offset: keyboard.length),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// The clipboard holding [text], as Flutter's [Clipboard] reads it.
  void clipboardHolds(WidgetTester tester, String text) {
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      switch (call.method) {
        case 'Clipboard.hasStrings':
          return {'value': true};
        case 'Clipboard.getData':
          return {'text': text};
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
  }

  /// The software keyboard up, as the platform reports it: the key bar rides on it.
  Future<void> raiseKeyboard(WidgetTester tester) async {
    tester.view.viewInsets = const FakeViewPadding(bottom: 900);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
  }

  testWidgets(
    "Find: the shared tab's chip, its agents in the desktop's order",
    (tester) async {
      await launch(tester);
      expect(shown(tester), 'm/a');

      await openFind(tester);
      expect(chip('Launch'), findsOneWidget);
      expect(choice(tester, 'Launch').count, 2);
      await tester.tap(chip('Launch'));
      await tester.pump();

      // Ann's order on the desk, not the backend's.
      expect(listed(tester), ['Plan launch', 'Fix login']);
      await shutDown(tester);
    },
  );

  testWidgets(
    "Home on the shared tab opens its first agent in the desktop's order",
    (tester) async {
      // The phone was last in Ann's tab, no agent of it remembered.
      await launch(
        tester,
        storage: MemoryKeyValueStore()..values['phone_last_tab_v1'] = launchId,
      );

      // `Plan launch`, the tab's first on the desk; the backend lists `Fix login` first.
      expect(shown(tester), 'om/y');
      expect(dial.dialled, ['m']);
      await shutDown(tester);
    },
  );

  testWidgets(
    "another account's agent opens through one of your computers, never the owner's",
    (tester) async {
      await launch(tester);
      await openShared(tester, 'Fix login');

      expect(shown(tester), 'om/x');
      expect(dial.dialled, ['m']);
      expect(windows.single.payloadsOf(sharedWindowOpen), [
        {'machineId': 'om', 'shareId': 'grant-x'},
      ]);
      // The phone opens no socket of its own to Ann's computer.
      expect(rig.conns.keys, isNot(contains('om')));

      await ownerAnswers(tester);
      expect(find.text('Fix login'), findsWidgets);
      expect(find.text('claude · Ann'), findsOneWidget);
      expect(find.text('Live'), findsOneWidget);
      await shutDown(tester);
    },
  );

  testWidgets('Can control: a tap takes; typing, an answer, a paste and esc '
      'reach the owner; nothing stops it', (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    final window = windows.single;
    await ownerAnswers(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Ann Mac'},
      screen: question,
    );
    expect(find.text('View only'), findsNothing);
    expect(find.text('Ann Mac took control of this terminal'), findsOneWidget);

    // Before the tap a typed key reaches no one, and the line says how to type.
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump();
    expect(window.bytes, isEmpty);
    expect(find.text(ignored), findsOneWidget);

    // A tap takes.
    await tapTerminal(tester);
    expect(opensOf(window).last['takeover'], isTrue);
    await ownerAnswers(tester, screen: question);
    expect(session().acceptsInput, isTrue);
    expect(find.text(ignored), findsNothing);

    // The question is answered by typing its number: no band, no mic, no chat.
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);
    // A second tap, on the terminal now held, raises the keyboard.
    await tapTerminal(tester);
    await type(tester, '1');
    expect(sent(window), '1');

    // Typing `ok` and sending it.
    await type(tester, 'ok');
    await tester.testTextInput.receiveAction(TextInputAction.newline);
    await tester.pump(const Duration(milliseconds: 100));
    expect(sent(window), '1ok\r');

    // A paste, from the sheet.
    clipboardHolds(tester, 'git status');
    await openSheet(tester);
    expectNothingStops();
    await tester.tap(find.text('Paste from clipboard'));
    await tester.pumpAndSettle();
    expect(sent(window), endsWith('git status'));

    // The key bar's esc is a key, typed while controlling.
    await raiseKeyboard(tester);
    await tester.tap(find.text('esc'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(sent(window), endsWith('\x1b'));

    expectNothingStops();
    await shutDown(tester);
  });

  testWidgets('Can view: View only; no input, a tap takes nothing, keys go '
      'nowhere', (tester) async {
    await launch(tester);
    await openShared(tester, 'Plan launch', relayRead: true);
    final window = windows.single;
    await ownerAnswers(tester, readOnly: true, screen: question);

    expect(find.text('View only'), findsOneWidget);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);
    expect(find.textContaining('tap an answer'), findsNothing);

    final opens = opensOf(window).length;
    await tapTerminal(tester);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump(const Duration(milliseconds: 300));
    expect(opensOf(window), hasLength(opens));
    expect(window.bytes, isEmpty);
    expect(find.text(ignored), findsNothing);

    await openSheet(tester);
    expect(find.text('Paste from clipboard'), findsNothing);
    expectNothingStops();
    await shutDown(tester);
  });

  testWidgets('the owner switches to Can view: View only, and nothing more '
      'reaches the owner', (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    final window = windows.single;
    await ownerAnswers(tester);
    expect(session().acceptsInput, isTrue);
    await tapTerminal(tester);
    await type(tester, 'ok');
    expect(sent(window), 'ok');

    // The owner's daemon takes write back, and the backend says the shares changed.
    unawaited(window.event('terminal_closed', {'code': 'WRITE_REMOVED'}));
    await tester.pump();
    await ownerAnswers(tester, readOnly: true);
    backend.routes['/api/harness-shares'] = () async =>
        shares(fixLogin: 'read');
    unawaited(push(rig, 'm', 'machines_changed', {'reason': 'harness_shares'}));
    await flush(tester);
    await frames(tester);

    expect(
      backend.asked.where((path) => path == '/api/harness-shares'),
      hasLength(2),
    );
    // Read already: the window stays as it is.
    expect(windows, hasLength(1));
    expect(find.text('View only'), findsOneWidget);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    final opens = opensOf(window).length;
    await tapTerminal(tester);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
    await tester.pump(const Duration(milliseconds: 300));
    expect(opensOf(window), hasLength(opens));
    expect(sent(window), 'ok');
    await shutDown(tester);
  });

  testWidgets("holding another account's agent in Find offers nothing", (
    tester,
  ) async {
    await launch(tester);
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();

    await tester.longPress(row('Fix login').first);
    await frames(tester);

    // The Desktop's shared pane has no Stop or Delete, and the owner's harness is not this
    // account's to take off a list.
    for (final words in [
      'Stop Harness…',
      'Delete Harness…',
      'Remove from this list',
    ]) {
      expect(find.text(words), findsNothing, reason: words);
    }
    await shutDown(tester);
  });

  testWidgets(
    "New Harness over another account's agent starts on your own computer",
    (tester) async {
      await launch(tester);
      await openShared(tester, 'Fix login');
      await ownerAnswers(tester);
      expect(shown(tester), 'om/x');

      await openFind(tester);
      await tester.tap(
        find
            .descendant(
              of: find.byType(TerminalSearchOverlay),
              matching: find.textContaining('New Harness', findRichText: true),
            )
            .first,
      );
      await frames(tester);

      // The owner's computer is never this account's to start a harness on: the command's own pick.
      expect(
        tester.widget<NewAgentPage>(find.byType(NewAgentPage)).machineId,
        'm',
      );
      expect(tester.takeException(), isNull);
      await shutDown(tester);
    },
  );

  testWidgets("no models over another account's agent", (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    await ownerAnswers(tester);

    await openFind(tester);
    await tester.enterText(
      find
          .descendant(
            of: find.byType(TerminalSearchOverlay),
            matching: find.byType(TextField),
          )
          .first,
      ':',
    );
    await frames(tester);

    // The models are the owner's machine's, run on the owner's account: not this one's to pick.
    expect(find.byType(FindModels), findsNothing);
    expect(tester.takeException(), isNull);
    await shutDown(tester);
  });

  testWidgets("the Harnesses list holds the account's own agents only", (
    tester,
  ) async {
    await launch(tester);
    await tester.pumpWidget(
      MaterialApp(home: AgentsListPage(notifier: rig.app)),
    );
    await frames(tester);

    // Another account's agents are in Find and Home only (Decision 8).
    expect(find.text('Notes', findRichText: true), findsOneWidget);
    expect(find.text('Fix login', findRichText: true), findsNothing);
    expect(find.text('Plan launch', findRichText: true), findsNothing);
    expect(find.textContaining('Ann Mac', findRichText: true), findsNothing);
    await shutDown(tester);
  });

  testWidgets("another account's agent in Find: its machine, no colon with no "
      'project after it', (tester) async {
    await launch(tester);
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();

    Finder inFind(Finder finder) => find.descendant(
      of: find.byType(TerminalSearchOverlay),
      matching: finder,
    );
    expect(inFind(find.text('Ann Mac', findRichText: true)), findsWidgets);
    expect(
      inFind(find.textContaining('Ann Mac:', findRichText: true)),
      findsNothing,
    );
    await shutDown(tester);
  });

  testWidgets("dimmed while the owner's computer is offline", (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    await ownerAnswers(tester);

    // Ann's computer sleeps: its window says so, and so do the shares.
    unawaited(
      windows.single.event(sharedWindowClosed, {'code': 'OWNER_OFFLINE'}),
    );
    backend.routes['/api/harness-shares'] = () async =>
        shares(status: 'offline');
    unawaited(push(rig, 'm', 'machines_changed', {'reason': 'harness_shares'}));
    await flush(tester);
    await tester.pump();
    expect(find.text('Reconnecting'), findsOneWidget);
    expect(find.text(away), findsOneWidget);

    await openFind(tester);
    await tester.tap(chip('All'));
    await tester.pump();
    final tty = Tty.of(tester.element(find.byType(DeskTabFilterBar)));
    expect(choice(tester, 'Launch').count, 0);
    expect(choice(tester, 'Launch').loading, isFalse);
    expect(tester.widget<Text>(chip('Launch')).style?.color, tty.dim);

    await tester.tap(chip('Launch'));
    await tester.pump();
    expect(
      find.text(
        'Nothing in Launch can be reached right now.',
        findRichText: true,
      ),
      findsOneWidget,
    );
    expect(listed(tester), isEmpty);
    await shutDown(tester);
  });

  testWidgets('one of your computers must be on: the cover, then live again', (
    tester,
  ) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    await ownerAnswers(tester);

    // Pat's computer goes offline: the relay says so on both its connections.
    unawaited(push(rig, 'm', 'node_status', {'online': false}));
    unawaited(windows.single.event('node_status', {'online': false}));
    await flush(tester);
    await tester.pump();
    expect(shown(tester), 'om/x');
    expect(find.text('One of your computers must be on'), findsOneWidget);
    expect(find.textContaining('harness start'), findsNothing);

    // It comes back: the window is carried again, and the agent is live.
    unawaited(push(rig, 'm', 'node_status', {'online': true}));
    await flush(tester);
    expect(windows, hasLength(2));
    await carried(tester);
    await ownerAnswers(tester);
    expect(find.text('One of your computers must be on'), findsNothing);
    expect(find.text('Live'), findsOneWidget);
    await shutDown(tester);
  });

  testWidgets(
    'after a cold start the shared tab is loading, not dimmed, until the shares answer',
    (tester) async {
      final held = Completer<Object>();
      await launch(
        tester,
        storage: MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'm',
            'agentId': 'a',
          })
          ..values['phone_last_tab_v1'] = launchId,
        sharesAnswer: () => held.future,
      );
      expect(shown(tester), 'm/a');

      await openFind(tester);
      final unreachable = find.text(
        'Nothing in Launch can be reached right now.',
        findRichText: true,
      );
      expect(unreachable, findsNothing);
      await tester.tap(chip('All'));
      await tester.pump();
      final tty = Tty.of(tester.element(find.byType(DeskTabFilterBar)));
      expect(choice(tester, 'Launch').loading, isTrue);
      expect(tester.widget<Text>(chip('Launch')).style?.color, isNot(tty.dim));

      held.complete(shares());
      await flush(tester);
      await tester.tap(chip('Launch'));
      await tester.pump();
      expect(listed(tester), ['Plan launch', 'Fix login']);
      await openFrom(tester, 'Fix login');
      await carried(tester);
      await ownerAnswers(tester);
      expect(shown(tester), 'om/x');
      expect(find.text('Live'), findsOneWidget);
      await shutDown(tester);
    },
  );
}

class _Tokens implements AccessTokenSource {
  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async =>
      'synthetic-token';
}

/// The backend's routes answered in-process, after the real API client's serialization and
/// authentication: a path it has no answer for answers empty, as a route with nothing to say.
class _Backend implements HttpClientAdapter {
  _Backend(this.routes);

  /// Path → its answer; a test replaces one to change what the backend says.
  final Map<String, Future<Object> Function()> routes;

  /// Every path asked, in order.
  final asked = <String>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
    asked.add(options.uri.path);
    final data = await routes[options.uri.path]?.call() ?? <String, Object?>{};
    return ResponseBody.fromString(
      jsonEncode({'success': true, 'data': data}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
