import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/clipboard/native_clipboard.dart';
import 'package:harness/core/codex_profiles.dart';
import 'package:harness/core/engine_availability.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/widgets/new_harness_form.dart';
import 'package:harness/ws/ws_conn.dart';

import 'keymap_host_test.dart' show MemoryKeymap, key;
import 'keymap_runtime_test.dart' as configured;
import 'support/late_field_read.dart';
import 'support/launch_menu.dart';
import 'support/mixed_agents.dart';
import 'swarm_screen_test.dart' show terminal;
import 'swarm_state_test.dart' show createApp;

class _Profiles extends WsConn {
  _Profiles(String machine)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machine,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final creates = <Map<String, dynamic>>[];
  int lists = 0;
  bool failProfiles = false;
  bool supportsProfiles = true;
  Completer<Map<String, dynamic>>? pendingProfiles;

  /// The machine's added Codex accounts, each with its folder by the same id.
  List<(String, String)> get _accounts => [
    ('$machineId-work', 'Work'),
    ('$machineId-personal', 'Personal'),
  ];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    switch (type) {
      case 'engines_probe':
        return {
          'engines': [
            {
              'engine': 'codex',
              'installed': true,
              'supportsCodexHome': supportsProfiles,
            },
            {'engine': 'claude', 'installed': true},
          ],
        };
      case 'dsh_list':
        return {'dsh': []};
      case 'fs_list_dir':
        return {'path': '/home/$machineId', 'entries': []};
      case 'accounts_list' when payload['newAgents'] == true:
        return {
          'engines': [
            {'engine': 'codex', 'newAgents': 'default', 'newAgentsHome': null},
          ],
        };
      case 'accounts_list':
        return {
          'engines': [
            {
              'engine': 'codex',
              'accounts': [
                {'id': 'default', 'state': 'in', 'inUse': true},
                for (final (id, name) in _accounts)
                  {'id': id, 'key': id, 'name': name, 'state': 'in'},
              ],
              'newAgents': 'default',
            },
          ],
        };
      case 'codex_profiles_list':
        lists++;
        if (pendingProfiles != null) return pendingProfiles!.future;
        return failProfiles
            ? {'error': 'UNREACHABLE'}
            : {
                'profiles': [
                  for (final (id, name) in _accounts)
                    {
                      'id': id,
                      'path': '/profiles/$machineId/${name.toLowerCase()}',
                      'label': name.toLowerCase(),
                    },
                ],
              };
      case 'agent_create':
        creates.add(Map.of(payload));
        return {
          'creationId': payload['creationId'],
          'state': 'created',
          'agent': {
            'id': 'made',
            'name': 'Made',
            'engine': payload['engine'],
            'terminalAvailable': true,
          },
        };
      default:
        return {};
    }
  }
}

void main() {
  setUp(() => newHarnessOpensInBox = true);
  tearDown(() => newHarnessOpensInBox = false);

  test(
    'a remembered agent missing from the catalog requires a replacement',
    () async {
      final connection = _Profiles('m');
      final app = createApp(
        connectionForTest: (_) => connection,
        connected: true,
      );
      addTearDown(app.dispose);
      await app.agentPreference.remember('claude', harnessId: 'retired/agent');
      final box = NewHarnessController(app, machineId: 'm', folder: '/work');
      addTearDown(box.dispose);
      await Future<void>.delayed(Duration.zero);
      expect(box.harnessId, 'retired/agent');
      expect(box.requiredChoice?.field, NewHarnessField.harness);
      expect(await box.create(), NewHarnessOutcome.failed);
      expect(box.error, contains('Choose an agent'));
      expect(box.harnessId, 'retired/agent');
      expect(connection.creates, isEmpty);
    },
  );

  for (final unavailable in [false, true]) {
    test(
      'an unverified or missing saved account requires a choice (lookup failed=$unavailable)',
      () async {
        final connection = _Profiles('m')..failProfiles = unavailable;
        final app = createApp(
          connectionForTest: (_) => connection,
          connected: true,
        );
        addTearDown(app.dispose);
        final box = NewHarnessController(
          app,
          machineId: 'm',
          draft: const NewHarnessDraft(
            machineId: 'm',
            engine: 'codex',
            project: NewHarnessProject.folder('/work'),
            task: '',
            permissionMode: 'full',
            profile: LocalCodexProfile('/profiles/m/removed', 'Removed'),
            profileChosen: true,
          ),
        );
        addTearDown(box.dispose);
        await Future<void>.delayed(Duration.zero);
        expect(await box.create(), NewHarnessOutcome.failed);
        expect(
          box.error,
          unavailable
              ? 'Could not check this account. Try again.'
              : 'This account is unavailable. Choose an account.',
        );
        expect(box.field, NewHarnessField.profile);
        expect(box.draft.profile?.path, '/profiles/m/removed');
        expect(connection.creates, isEmpty);
      },
    );
  }

  void setting(NewHarnessController box, String id) =>
      box.accept(box.options.singleWhere((row) => row.id == id));

  testWidgets('setup launches with the chosen account and approvals', (
    tester,
  ) async {
    final connection = _Profiles('m');
    final app = createApp(connectionForTest: (_) => connection);
    seedMixedAgents(app);
    app.machineStates['m']!.localOnly = true;
    app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
    await app.agentPreference.remember('codex');
    await app.projectHistory.select('m', '/work/openharness');
    addTearDown(app.dispose);
    final map = MemoryKeymap();
    addTearDown(map.dispose);
    app.adoptSessionForTest(terminal('a0', []));
    await configured.mount(tester, app, map);
    await key(tester, LogicalKeyboardKey.keyN, cmd: true);
    final box = tester
        .widget<NewHarnessForm>(find.byType(NewHarnessForm))
        .controller;
    await openLaunchRow(tester, 'approvals');
    await typeHarnessQuery(tester, 'read only');
    await key(tester, LogicalKeyboardKey.enter);
    expect(box.mode, 'readOnly');
    await openLaunchRow(tester, 'profile');
    await tester.pump(const Duration(milliseconds: 200));
    expect(connection.lists, greaterThanOrEqualTo(1));
    expect(box.draft.profile, isNull);
    await typeHarnessQuery(tester, 'Work');
    await key(tester, LogicalKeyboardKey.enter);
    expect(box.draft.profile!.path, '/profiles/m/work');
    expect(connection.creates, isEmpty);
    await startHarness(tester);
    expect(connection.creates.single['codexHome'], '/profiles/m/work');
    expect(connection.creates.single['permissionMode'], 'readOnly');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(milliseconds: 200));
  });

  for (final (what, method, paste) in [
    ('text', 'readText', NativeClipboard.readText),
    ('a picture', 'readImagePng', NativeClipboard.readImagePng),
  ]) {
    testWidgets('Enter does not start a harness while a paste is read: $what', (
      tester,
    ) async {
      final connection = _Profiles('m');
      final app = createApp(connectionForTest: (_) => connection);
      seedMixedAgents(app);
      app.machineStates['m']!.localOnly = true;
      app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
      await app.agentPreference.remember('codex');
      await app.projectHistory.select('m', '/work/openharness');
      addTearDown(app.dispose);
      final map = MemoryKeymap();
      addTearDown(map.dispose);
      app.adoptSessionForTest(terminal('a0', []));
      await configured.mount(tester, app, map);
      await key(tester, LogicalKeyboardKey.keyN, cmd: true);
      final read = lateFieldRead(method);
      final reading = paste();
      await startHarness(tester);
      expect(connection.creates, isEmpty);
      read.complete(null);
      await reading;
      await startHarness(tester);
      expect(connection.creates, hasLength(1));
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(milliseconds: 200));
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  }

  testWidgets('account discovery ignores replies from the previous machine', (
    tester,
  ) async {
    final local = _Profiles('m')..pendingProfiles = Completer();
    final remote = _Profiles('studio');
    final app = createApp(
      connectionForTest: (id) => id == 'm' ? local : remote,
    );
    seedMixedAgents(app);
    addTearDown(app.dispose);
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work/local',
    );
    addTearDown(box.dispose);
    await tester.pump(const Duration(milliseconds: 200));
    box.focusField(NewHarnessField.agent);
    box.setQuery('codex');
    box.focusField(NewHarnessField.profile);
    await tester.pump();
    expect(box.loadingProfiles, isTrue);
    box.back();
    expect(box.query, 'codex');
    box.back();
    box.focusField(NewHarnessField.machine);
    box.setQuery('Office');
    box.accept();
    await tester.pump(const Duration(milliseconds: 200));
    box.focusField(NewHarnessField.agent);
    box.focusField(NewHarnessField.profile);
    await tester.pump();
    expect(
      box.options
          .where((row) => row.profile != null)
          .every((row) => row.machineId == 'studio'),
      isTrue,
    );
    final stale = local.pendingProfiles!;
    local.pendingProfiles = null;
    // An id Office's accounts have too: taken there, Work would start in this computer's folder.
    stale.complete({
      'profiles': [
        {'id': 'studio-work', 'path': '/profiles/m/private', 'label': 'work'},
      ],
    });
    await tester.pump();
    expect(box.machineId, 'studio');
    expect(
      box.options.any((row) => row.profile?.path == '/profiles/m/private'),
      isFalse,
    );
    expect(box.draft.profile, isNull);
    box.setQuery('Work');
    box.accept();
    expect(box.draft.profile!.path, '/profiles/studio/work');
    box.back();
    box.focusField(NewHarnessField.machine);
    box.setQuery('M2');
    box.accept();
    expect(box.draft.profile, isNull);
    expect(box.project.folder, '/work/local');
    await tester.pump(const Duration(milliseconds: 200));
  });

  testWidgets(
    'accounts can retry and restore System default without creating',
    (tester) async {
      final connection = _Profiles('m')..failProfiles = true;
      final app = createApp(connectionForTest: (_) => connection);
      seedMixedAgents(app);
      addTearDown(app.dispose);
      final box = NewHarnessController(
        app,
        machineId: 'm',
        engine: 'codex',
        folder: '/work/local',
      );
      addTearDown(box.dispose);
      await tester.pump(const Duration(milliseconds: 200));
      box.focusField(NewHarnessField.agent);
      box.focusField(NewHarnessField.profile);
      await tester.pump();
      expect(box.error, 'Could not load accounts on M2. Try again.');
      connection.failProfiles = false;
      box.back();
      box.focusField(NewHarnessField.agent);
      box.focusField(NewHarnessField.profile);
      await tester.pump();
      expect(box.error, isNull);
      expect(connection.lists, 2);
      box.setQuery('Work');
      box.accept();
      expect(box.field, NewHarnessField.agent);
      expect(box.draft.profile!.path, '/profiles/m/work');
      box.setQuery('Claude');
      expect(box.engine, 'codex');
      box.back();
      expect(box.draft.profile!.path, '/profiles/m/work');
      box.focusField(NewHarnessField.agent);
      box.focusField(NewHarnessField.profile);
      setting(box, NewHarnessController.defaultProfileId);
      expect(box.draft.profile, isNull);
      expect(box.draft.profileChosen, isTrue);
      box.setQuery('claude');
      box.accept();
      expect(box.usesProfile, isFalse);
      box.focusField(NewHarnessField.agent);
      box.setQuery('Terminal');
      box.accept();
      expect(box.usesProfile, isFalse);
      expect(connection.creates, isEmpty);
    },
  );

  testWidgets('an older machine offers System default and explains support', (
    tester,
  ) async {
    final connection = _Profiles('m')..supportsProfiles = false;
    final app = createApp(connectionForTest: (_) => connection);
    seedMixedAgents(app);
    addTearDown(app.dispose);
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work/local',
    );
    addTearDown(box.dispose);
    await tester.pump(const Duration(milliseconds: 200));
    box.focusField(NewHarnessField.agent);
    box.focusField(NewHarnessField.profile);
    expect(box.profileHelp, contains('Update Harness CLI on M2'));
    expect(box.options.single.id, NewHarnessController.defaultProfileId);
    expect(connection.lists, 0);
    // A later capability response refreshes the open picker automatically.
    app.machineStates['m']!.engines.replace(const [
      EngineAvailability(
        engine: 'codex',
        installed: true,
        supportsCodexHome: true,
      ),
    ]);
    app.notifyListeners();
    await tester.pump(const Duration(milliseconds: 200));
    expect(connection.lists, 1);
    expect(box.profileHelp, isNull);
  });
}
