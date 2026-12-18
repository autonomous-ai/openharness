import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/terminal_action_column.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestFailure;
import 'package:xterm/xterm.dart' show TerminalView;

import 'sharing/fake_shared_dial.dart' as shared;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// Another account's agent shown as chat on the phone, clicked through as a person does, for both
/// grants (#5676): the phone shell over the real API client and an in-process backend, the
/// account's own computer `m` carrying the window to the owner's agent (Task 7's fake dial), the
/// owner's terminal and chat answering behind it.
///
/// Pat signs in on this phone, his own computer `m` running `Notes`. Ann shares her tab "Launch"
/// with him: on her computer `om`, `Fix login` (Can control) and `Plan launch` (Can view).
void main() {
  // Show chat is remembered per agent: in memory here, and back to the terminal after each test.
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() async {
    await chatViewStore.setShowsChat('om', 'x', false);
    await chatViewStore.setShowsChat('om', 'y', false);
  });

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

  final shares = {
    'machines': [
      {
        'machineId': 'om',
        'name': 'Ann Mac',
        'authMode': 'remote',
        'status': 'running',
        'shared': true,
        'ownerName': 'Ann',
        'shares': [
          grant('x', 'Fix login', 'write'),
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

  late ViewerRig rig;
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

  /// Pat's phone launched last on `Notes`, signed in, `m` up, the desk read, and the shell on
  /// screen.
  Future<void> launch(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1170, 2532);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final dial = shared.FakeSharedDial();
    windows = [];
    rig = viewerApp(
      storage: MemoryKeyValueStore()
        ..values['phone_last_agent_v1'] = jsonEncode({
          'machineId': 'm',
          'agentId': 'a',
        }),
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
    rig.app.api = ApiClient(
      config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
      session: AuthSession(storage: MemoryKeyValueStore()),
      auth: _Tokens(),
      httpClientAdapter: _Backend({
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
        '/api/harness-shares': () async => shares,
        '/api/desk': () async => desk,
      }),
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

  List<Map<String, dynamic>> opensOf(shared.ScriptedConn conn) => [
    for (final (type, payload) in conn.frames)
      if (type == 'terminal_open') payload,
  ];

  List<shared.ScriptedRequest> asked(shared.ScriptedConn conn, String type) => [
    for (final request in conn.requests)
      if (request.type == type) request,
  ];

  TerminalSession session(String agentId) =>
      rig.app.paneOfAgent('om', agentId)!.session!;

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

  /// [name] in Ann's tab, opened from Find as a person does, and carried by `m`, [relayRead] its
  /// relay's word.
  Future<void> openShared(
    WidgetTester tester,
    String name, {
    bool relayRead = false,
  }) async {
    await tester.dragFrom(
      tester.getCenter(find.byType(TerminalPage).first) - const Offset(120, 0),
      const Offset(300, 0),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(
      find.descendant(
        of: find.byType(DeskTabFilterBar),
        matching: find.text('Launch'),
      ),
    );
    await tester.pump();
    await tester.tap(
      find
          .descendant(
            of: find.byType(TerminalSearchOverlay),
            matching: find.text(name, findRichText: true),
          )
          .first,
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await frames(tester);
    expect(find.byType(TerminalSearchOverlay), findsNothing);
    windows.last.up();
    await tester.pump();
    windows.last.answer(readOnly: relayRead);
    await tester.pump(const Duration(milliseconds: 100));
  }

  Future<void> openSheet(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
    await tester.pumpAndSettle();
  }

  Map<String, dynamic> chatEvent(
    String type, [
    Map<String, dynamic> payload = const {},
  ]) => {'type': type, 'payload': payload};

  /// `Show chat` tapped in the sheet: the chat asks its read on the window.
  Future<shared.ScriptedRequest> tapShowChat(WidgetTester tester) async {
    await openSheet(tester);
    await tester.tap(find.text('Show chat'));
    // Not settled: the chat's spinner turns until its read is answered.
    await tester.pump(const Duration(milliseconds: 500));
    return asked(windows.last, 'observer_chat_read').single;
  }

  /// `Show chat`, and the owner's answer to its read: the turn since the grant began.
  Future<void> showChat(WidgetTester tester) async {
    final read = await tapShowChat(tester);
    read.answer.complete({
      'requestId': 'r1',
      'events': [
        chatEvent('user_message', {'content': 'fix the build'}),
        chatEvent('text_delta', {'content': 'Done.'}),
      ],
      'more': false,
    });
    await tester.pump();
  }

  Finder composerField() => find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(TextField),
  );

  String composerText(WidgetTester tester) =>
      tester.widget<TextField>(composerField()).controller!.text;

  testWidgets('Can control: read the chat, follow it live, send once in '
      'control; a refusal keeps the words; write taken back takes the '
      'composer', (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    final window = windows.single;
    // Ann's Mac holds the terminal: this phone watches until it sends.
    await ownerAnswers(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Ann Mac'},
    );

    await showChat(tester);
    expect(asked(window, 'observer_chat_read').single.payload, {
      'agentId': 'x',
    });
    expect(find.byType(ChatTranscriptView), findsOneWidget);
    expect(find.text('fix the build'), findsOneWidget);
    expect(find.text('Done.'), findsOneWidget);

    // The owner's agent runs a tool and answers: both land live.
    unawaited(
      window.event('observer_chat_events', {
        'agentId': 'x',
        'events': [
          chatEvent('tool_start', {
            'id': 't1',
            'tool': 'Bash',
            'input': 'npm test',
          }),
          chatEvent('tool_end', {'id': 't1', 'tool': 'Bash', 'isError': false}),
          chatEvent('text_delta', {'content': 'All green.'}),
        ],
      }),
    );
    await tester.pump();
    expect(find.text('npm test'), findsOneWidget);
    expect(find.text('All green.'), findsOneWidget);

    // A message: the phone takes the terminal first, as a typed key needs.
    final opens = opensOf(window).length;
    await tester.enterText(composerField(), 'ship it');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    expect(opensOf(window), hasLength(opens + 1));
    expect(opensOf(window).last['takeover'], isTrue);
    expect(asked(window, 'observer_chat_send'), isEmpty);
    await ownerAnswers(tester);
    expect(session('x').acceptsInput, isTrue);
    await tester.pump(const Duration(milliseconds: 200));

    expect(asked(window, 'observer_chat_send').single.payload, {
      'agentId': 'x',
      'content': 'ship it',
    });
    asked(
      window,
      'observer_chat_send',
    ).single.answer.complete({'requestId': 'r2', 'ok': true});
    await tester.pump();
    expect(composerText(tester), isEmpty);
    // The chat's send, never keys typed into the terminal.
    expect(window.bytes, isEmpty);

    // Refused by the owner: its words flash, and the message stays to send again.
    await tester.enterText(composerField(), 'again');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    asked(window, 'observer_chat_send').last.answer.completeError(
      WsRequestFailure(
        responseType: 'observer_chat_send_result',
        code: 'VIEW_ONLY',
      ),
    );
    await tester.pump();
    expect(find.text('✗ View only'), findsOneWidget);
    expect(composerText(tester), 'again');

    // Ann takes Can control back: nothing to type with, and the chat stays.
    unawaited(window.event('terminal_closed', {'code': 'WRITE_REMOVED'}));
    await tester.pump();
    await ownerAnswers(tester, readOnly: true);
    await tester.pump(const Duration(seconds: 2));
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byType(ChatTranscriptView), findsOneWidget);
    for (final row in ['fix the build', 'Done.', 'npm test', 'All green.']) {
      expect(find.text(row), findsOneWidget, reason: row);
    }
    await shutDown(tester);
  });

  testWidgets('Can view: the chat to read, nothing to type or speak with; a '
      'question read only, answered in the terminal', (tester) async {
    await launch(tester);
    await openShared(tester, 'Plan launch', relayRead: true);
    final window = windows.single;
    await ownerAnswers(tester, readOnly: true, screen: question);

    await showChat(tester);
    expect(asked(window, 'observer_chat_read').single.payload, {
      'agentId': 'y',
    });
    expect(find.text('fix the build'), findsOneWidget);
    expect(find.text('Done.'), findsOneWidget);
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byTooltip('Send'), findsNothing);
    expect(find.byTooltip('Stop'), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);

    // The watcher reads the question off the screen once its output settles.
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Do you want to proceed?'), findsOneWidget);
    expect(find.text('1. Yes'), findsNothing);
    await tester.tap(find.text('Answer in terminal'));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.byType(TerminalView), findsWidgets);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    expect(window.bytes, isEmpty);
    await shutDown(tester);
  });

  testWidgets('access removed: its words take the chat\'s place, and the '
      'conversation is let go of', (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    final window = windows.single;
    await ownerAnswers(tester);
    await showChat(tester);
    final chat = rig.app.chatConversations.sharedOf('om', 'x')!;
    expect(chat.items, isNotEmpty);

    unawaited(window.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}));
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
    expect(rig.app.chatConversations.sharedOf('om', 'x'), isNull);
    expect(chat.items, isEmpty);
    await shutDown(tester);
  });

  testWidgets('an owner on an older Harness: the chat says to update it, and '
      'the terminal is still offered', (tester) async {
    await launch(tester);
    await openShared(tester, 'Fix login');
    await ownerAnswers(tester);

    final read = await tapShowChat(tester);
    read.answer.completeError(
      WsRequestFailure(
        responseType: 'observer_chat_read_result',
        code: 'UNSUPPORTED',
      ),
    );
    await tester.pump();
    expect(find.text("Update Harness on the owner's computer"), findsOneWidget);
    expect(find.text('Retry'), findsNothing);

    await openSheet(tester);
    expect(find.text('Show terminal'), findsOneWidget);
    await shutDown(tester);
  });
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

  final Map<String, Future<Object> Function()> routes;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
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
