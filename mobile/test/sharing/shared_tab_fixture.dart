import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/phone_shell.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../viewer_app_fixture.dart';
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'fake_shared_dial.dart' as shared;

// A tab another account shared, on the phone, as the click-throughs drive it (#5592, #5676): Pat's
// phone and Ann's tab "Launch" ([SharedTabPhone]).

/// memberDeskTabId of Ann's tab, as `shared_tab_test.dart` derives it.
const launchId = '184d7473a93163bdad62494806ed222b';

Map<String, Object?> grant(String agentId, String name, String permission) => {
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

const desk = {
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

List<Map<String, dynamic>> opensOf(shared.ScriptedConn conn) => [
  for (final (type, payload) in conn.frames)
    if (type == 'terminal_open') payload,
];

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

/// [name]'s row in Find, not its name on the terminal behind it.
Finder row(String name) => find.descendant(
  of: find.byType(TerminalSearchOverlay),
  matching: find.text(name, findRichText: true),
);

/// A row tapped: Find closes and the shell opens the agent.
Future<void> openFrom(WidgetTester tester, String name) async {
  await tester.tap(row(name).first);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
  await frames(tester);
  expect(find.byType(TerminalSearchOverlay), findsNothing);
}

Future<void> openSheet(WidgetTester tester) async {
  await tester.tap(find.byKey(const ValueKey('terminal-title')).first);
  await tester.pumpAndSettle();
}

/// Pat's phone: the phone shell over the real API client and an in-process backend, the account's
/// own computer `m` played by its socket, and the window to the owner's agent by
/// [shared.FakeSharedDial], the owner's terminal answering behind it.
///
/// Pat signs in on this phone, his own computer `m` running `Notes`. Ann shares her tab "Launch"
/// with him: on her computer `om`, `Plan launch` (Can view) and `Fix login` (Can control), placed on
/// Pat's desk by one of his desktops in her order, `Plan launch` first.
class SharedTabPhone {
  late ViewerRig rig;
  late SharedTabBackend backend;
  late shared.FakeSharedDial dial;

  /// Every connection a window dialled, in order.
  late List<shared.ScriptedConn> windows;

  /// Pat's phone launched over [storage] (by default, last on `Notes`), signed in, his
  /// [computers] up (id → name, in the machine list's order; `m` runs `Notes`), the desk read, and
  /// the shell on screen. The shares answer when [sharesAnswer] does.
  Future<void> launch(
    WidgetTester tester, {
    MemoryKeyValueStore? storage,
    Future<Object> Function()? sharesAnswer,
    Map<String, String> computers = const {'m': 'Pat Mac'},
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
    backend = SharedTabBackend({
      '/api/auth/me': () async => {
        'user': {'id': 'u1', 'email': 'pat@example.com', 'name': 'Pat'},
      },
      '/api/machines': () async => {
        'machines': [
          for (final MapEntry(key: machineId, value: name) in computers.entries)
            {
              'machineId': machineId,
              'authMode': 'remote',
              'name': name,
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
    for (final machineId in computers.keys.where((id) => id != 'm')) {
      final answers = rig.conn(machineId).answers;
      answers['agents_list'] = (_) => {'agents': const <Object>[]};
      answers['terminal_capabilities'] = (_) => capabilities();
    }
    unawaited(rig.app.bootstrap());
    await flush(tester);
    for (final machineId in computers.keys) {
      rig.app.connectionStatusForTest(machineId, ConnectionStatus.connected);
    }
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

  /// The account's own computer the window last dialled (`m` first) carrying it: up, and the share
  /// open there, [relayRead] its relay's word and [chat] its word on Chat
  /// ([shared.ScriptedConn.answer]).
  Future<void> carried(
    WidgetTester tester, {
    bool relayRead = false,
    bool? chat = true,
  }) async {
    windows.last.up();
    await tester.pump();
    windows.last.answer(readOnly: relayRead, chat: chat);
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// [name] in Ann's tab, opened from Find as a person does, and carried by `m`.
  Future<void> openShared(
    WidgetTester tester,
    String name, {
    bool relayRead = false,
    bool? chat = true,
  }) async {
    await openFind(tester);
    await tester.tap(chip('Launch'));
    await tester.pump();
    await openFrom(tester, name);
    await carried(tester, relayRead: relayRead, chat: chat);
  }
}

class _Tokens implements AccessTokenSource {
  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async =>
      'synthetic-token';
}

/// The backend's routes answered in-process, after the real API client's serialization and
/// authentication: a path it has no answer for answers empty, as a route with nothing to say.
class SharedTabBackend implements HttpClientAdapter {
  SharedTabBackend(this.routes);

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
