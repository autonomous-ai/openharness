/// One Account picker for Codex (#5898): a computer's accounts by name, System default first, never a folder. The
/// agent still starts in the picked account's folder, which that computer's folder list says by the account's id.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/codex_profiles.dart';
import 'package:harness/core/engine_availability.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/project_folder.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/widgets/new_agent_dialog.dart';
import 'package:harness/widgets/new_harness_form.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/agent_picker.dart';
import 'support/launch_menu.dart';

typedef _Json = Map<String, dynamic>;

const _work = '/made/up/accounts/codex';

class _Daemon extends WsConn {
  _Daemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final created = <_Json>[];

  /// Holds the folder list's answer while it is set.
  Completer<void>? folders;
  bool supportsCodexHome = true;

  /// Work's sign-in, as the roster says it: `in`, or `out` once signed out.
  String workState = 'in';

  /// Work is one of the computer's accounts: false once it was removed.
  bool workListed = true;

  /// Work was paused in Settings ▸ Accounts.
  bool workPaused = false;

  /// Personal was added, with its folder; Spare too, which the folder list doesn't have.
  bool personal = false, spare = false;

  /// How many times the folder list was asked for.
  int folderReads = 0;

  /// The folder list can't be read.
  bool foldersFail = false;

  /// A Harness CLI from before the accounts list.
  bool accountsUnsupported = false;

  /// The account Settings ▸ Accounts starts new agents on, and where each one's folder is.
  String newAgents = 'codex-default';
  static const _homes = {'codex-work': _work, 'codex-spare': '/made/up/spare'};

  @override
  bool get isReady => true;

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    switch (type) {
      case 'accounts_list' when accountsUnsupported:
        return {'error': 'UNSUPPORTED'};
      case 'accounts_list' when payload['newAgents'] == true:
        return {
          'engines': [
            {
              'engine': 'codex',
              'newAgents': newAgents,
              'newAgentsHome': _homes[newAgents],
            },
            {
              'engine': 'claude',
              'newAgents': 'claude-default',
              'newAgentsHome': null,
            },
          ],
        };
      case 'accounts_list':
        return {
          'engines': [
            {
              'engine': 'codex',
              'accounts': [
                {
                  'id': 'codex-default',
                  'key': 'a',
                  'state': 'in',
                  'inUse': true,
                },
                if (workListed)
                  {
                    'id': 'codex-work',
                    'key': 'b',
                    'number': 1,
                    'name': 'Work',
                    'state': workState,
                    if (workPaused) 'paused': true,
                  },
                if (personal)
                  {
                    'id': 'codex-personal',
                    'number': 2,
                    'name': 'Personal',
                    'state': 'in',
                  },
                if (spare)
                  {
                    'id': 'codex-spare',
                    'number': 3,
                    'name': 'Spare',
                    'state': 'in',
                  },
              ],
              'newAgents': newAgents,
            },
          ],
        };
      // Folder labels unlike the accounts' names: what the rows say comes from the accounts. The last is a folder
      // linked by hand, which is no account.
      case 'codex_profiles_list':
        folderReads++;
        await folders?.future;
        if (foldersFail) return {'error': 'CODEX_PROFILES_FAILED'};
        return {
          'profiles': [
            {
              'id': 'codex-default',
              'path': '/made/up/.codex',
              'label': '.codex',
              'default': true,
            },
            {'id': 'codex-work', 'path': _work, 'label': 'codex'},
            if (personal)
              {
                'id': 'codex-personal',
                'path': '/made/up/personal',
                'label': 'personal',
              },
            {'id': 'linked', 'path': '/made/up/linked', 'label': 'linked'},
          ],
        };
      case 'engines_probe':
        return {
          'engines': [
            {
              'engine': 'codex',
              'installed': true,
              'supportsCodexHome': supportsCodexHome,
            },
            {'engine': 'claude', 'installed': true},
          ],
        };
      case 'agent_create':
        created.add({...payload});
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
      case 'dsh_list':
        return {'dsh': <Object?>[]};
      case 'fs_list_dir':
        return {'path': '/made/up', 'entries': <Object?>[]};
    }
    return const {};
  }
}

class _App extends AppNotifier {
  _App(_Daemon daemon, [LocalKeyValueStore? storage])
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => daemon,
        paneLayoutStore: storage == null
            ? null
            : PaneLayoutStore(storage: storage),
      );

  @override
  Future<String> prepareLocalProjectFolder(
    ProjectFolderRequest request, {
    String label = 'harness',
  }) async => '/made/up/project';
}

/// Its last agent, as a store that answers it late says: [preference] is read.
class _LateStore implements LocalKeyValueStore {
  final preference = Completer<String?>();
  @override
  Future<String?> read(String key) async =>
      key == 'new_agent_engine' ? await preference.future : null;
  @override
  Future<void> write(String key, String value) async {}
  @override
  Future<void> delete(String key) async {}
}

_App _app(_Daemon daemon, [LocalKeyValueStore? storage]) {
  final app = _App(daemon, storage)..hasNavigationRail = false;
  app.gitProjectReaderForTest = (_, _) async => {'isGit': false};
  const machine = Machine(
    machineId: 'm',
    name: 'Studio',
    authMode: MachineAuthMode.remote,
    status: 'online',
  );
  app.machines = [machine];
  app.machineStates['m'] = MachineState(machine)
    ..nodeOnline = true
    ..localOnly = true
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..connectionStatus = ConnectionStatus.connected
    ..engines.replace([
      EngineAvailability(
        engine: 'codex',
        installed: true,
        supportsCodexHome: daemon.supportsCodexHome,
      ),
      const EngineAvailability(engine: 'claude', installed: true),
    ]);
  return app;
}

/// Nothing on screen is a folder, nor a way to link or refresh one.
void _expectNoFolders() {
  expect(find.textContaining('/made/up'), findsNothing);
  expect(find.text('linked'), findsNothing);
  expect(find.text('Link profile folder…'), findsNothing);
  expect(find.text('Refresh profiles'), findsNothing);
  expect(find.text('Add'), findsNothing);
}

final _accountField = find.byKey(const Key('new-agent-codex-account-field'));
final _create = find.byKey(const ValueKey('create-agent-submit'));
final _start = find.byKey(const ValueKey('new-harness-field-start'));

/// New agent on Codex, with its settings open.
Future<void> _openNewAgent(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () => showNewAgentDialog(
              context,
              app,
              'm',
              source: 'machine_row',
              initialFolder: '/work',
            ),
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  await chooseAgent(tester, 'codex');
  await tester.pumpAndSettle();
  await expandNewAgentAdvanced(tester);
}

Future<void> _openNewHarness(
  WidgetTester tester,
  NewHarnessController box,
) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: NewHarnessForm(
          controller: box,
          desktop: true,
          onClose: () {},
          onCreated: () {},
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  await openLaunchRow(tester, 'profile');
  await tester.pumpAndSettle();
}

Future<void> _pick(WidgetTester tester, String account) async {
  await tester.ensureVisible(_accountField);
  await tester.tap(_accountField);
  await tester.pumpAndSettle();
  await tester.tap(find.text(account).last);
  await tester.pumpAndSettle();
}

void main() {
  late _Daemon daemon;
  late _App app;
  setUp(() {
    daemon = _Daemon();
    app = _app(daemon);
  });
  tearDown(() => app.dispose());

  // On this computer, and on another of the person's own, connected: the folder list is that computer's.
  for (final local in [true, false]) {
    final where = local ? 'this computer' : 'another computer';
    testWidgets('New Harness picks a Codex account by its name on $where', (
      tester,
    ) async {
      app.machineStates['m']!.localOnly = local;
      final box = NewHarnessController(
        app,
        machineId: 'm',
        engine: 'codex',
        folder: '/work',
      )..useDesktopChoices(true);
      addTearDown(box.dispose);
      await _openNewHarness(tester, box);
      _expectNoFolders();
      // Once in the list, once as the Account row's answer.
      expect(find.text('System default'), findsNWidgets(2));
      expect(find.text('Work'), findsOneWidget);
      await tester.tap(find.text('Work'));
      await tester.pumpAndSettle();
      expect(box.profileLabel, 'Work');
      // The closed form names the account, never its folder.
      _expectNoFolders();
      expect(find.text('Work'), findsOneWidget);
      await startHarness(tester);
      await tester.pumpAndSettle();
      expect(daemon.created.single['codexHome'], _work);
    });

    testWidgets('New agent picks a Codex account by its name on $where', (
      tester,
    ) async {
      app.machineStates['m']!.localOnly = local;
      await _openNewAgent(tester, app);
      expect(find.text('Account: System default'), findsOneWidget);
      await tester.ensureVisible(_accountField);
      await tester.tap(_accountField);
      await tester.pumpAndSettle();
      _expectNoFolders();
      expect(find.text('System default'), findsWidgets);
      expect(find.text('Work'), findsOneWidget);
      await tester.tap(find.text('Work'));
      await tester.pumpAndSettle();
      _expectNoFolders();
      expect(find.text('Account: Work'), findsOneWidget);
      await tester.tap(_create);
      await tester.pumpAndSettle();
      expect(daemon.created.single['codexHome'], _work);
    });
  }

  // A signed-out account looks as the Desktop's account picker shows one (the Models menu's accounts,
  // `SwarmSearchController.modelUseReason`): there, but greyed and not picked, with why: Not signed in.
  testWidgets('New Harness shows a signed-out Codex account, never picks it', (
    tester,
  ) async {
    daemon.workState = 'out';
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    expect(find.text('Work'), findsOneWidget);
    expect(find.text('Not signed in'), findsOneWidget);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    expect(box.profileLabel, isNot('Work'));
    expect(box.error, 'Not signed in');
    await startHarness(tester);
    await tester.pumpAndSettle();
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  testWidgets('New agent shows a signed-out Codex account, never picks it', (
    tester,
  ) async {
    daemon.workState = 'out';
    await _openNewAgent(tester, app);
    await tester.ensureVisible(_accountField);
    await tester.tap(_accountField);
    await tester.pumpAndSettle();
    expect(find.text('Work'), findsOneWidget);
    expect(find.text('Not signed in'), findsOneWidget);
    await tester.tap(find.text('Work'), warnIfMissed: false);
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Account: System default'), findsOneWidget);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  // A paused account is kept off every next account, never off the person's own pick (#5904): it is offered and
  // picked, and says Paused, as its row in Settings ▸ Accounts does.
  testWidgets(
    'New Harness says a paused Codex account is Paused, and picks it',
    (tester) async {
      daemon.workPaused = true;
      final box = NewHarnessController(
        app,
        machineId: 'm',
        engine: 'codex',
        folder: '/work',
      )..useDesktopChoices(true);
      addTearDown(box.dispose);
      await _openNewHarness(tester, box);
      expect(find.text('Paused'), findsOneWidget);
      await tester.tap(find.text('Work'));
      await tester.pumpAndSettle();
      expect(box.profileLabel, 'Work');
      await startHarness(tester);
      await tester.pumpAndSettle();
      expect(daemon.created.single['codexHome'], _work);
    },
  );

  testWidgets('New agent says a paused Codex account is Paused, and picks it', (
    tester,
  ) async {
    daemon.workPaused = true;
    await _openNewAgent(tester, app);
    await tester.ensureVisible(_accountField);
    await tester.tap(_accountField);
    await tester.pumpAndSettle();
    expect(find.text('Paused'), findsOneWidget);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    expect(find.text('Account: Work'), findsOneWidget);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], _work);
  });

  // Nor one whose folder is gone: greyed as Settings and the Models menu grey an account nobody can use, with their why.
  testWidgets('New Harness greys a Codex account whose folder is gone', (
    tester,
  ) async {
    daemon.workState = 'missing';
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    expect(find.text('Folder not found'), findsOneWidget);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    expect(box.profileLabel, isNot('Work'));
    expect(box.error, 'Folder not found');
  });

  testWidgets('New agent greys a Codex account whose folder is gone', (
    tester,
  ) async {
    daemon.workState = 'missing';
    await _openNewAgent(tester, app);
    await tester.ensureVisible(_accountField);
    await tester.tap(_accountField);
    await tester.pumpAndSettle();
    expect(find.text('Folder not found'), findsOneWidget);
    await tester.tap(find.text('Work'), warnIfMissed: false);
    await tester.pumpAndSettle();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(find.text('Account: System default'), findsOneWidget);
  });

  // An account picked, then signed out or removed, here or from another computer, starts nothing: the form says why,
  // in the list's words, and asks the computer again as Start is pressed.
  Future<NewHarnessController> pickWorkInNewHarness(WidgetTester tester) async {
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    expect(box.profileLabel, 'Work');
    return box;
  }

  const signedOut = 'Not signed in. Choose an account.';
  const removed = 'This account is unavailable. Choose an account.';

  testWidgets('New Harness starts nothing on an account signed out since', (
    tester,
  ) async {
    await pickWorkInNewHarness(tester);
    daemon.workState = 'out';
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(find.text(signedOut), findsOneWidget);
    await tester.tap(_start, warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(daemon.created, isEmpty);
  });

  testWidgets('New Harness starts nothing on an account removed since', (
    tester,
  ) async {
    await pickWorkInNewHarness(tester);
    daemon.workListed = false;
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(find.text(removed), findsOneWidget);
    await tester.tap(_start, warnIfMissed: false);
    await tester.pumpAndSettle();
    expect(daemon.created, isEmpty);
  });

  testWidgets('New Harness asks the accounts again as Start is pressed', (
    tester,
  ) async {
    await pickWorkInNewHarness(tester);
    daemon.workState = 'out';
    await startHarness(tester);
    await tester.pumpAndSettle();
    expect(daemon.created, isEmpty);
    // Said under the form, and in the Account list it opens on.
    expect(find.text(signedOut), findsWidgets);
  });

  testWidgets('New agent creates nothing on an account signed out since', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    await _pick(tester, 'Work');
    daemon.workState = 'out';
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(find.text('Account: Work'), findsOneWidget);
    expect(find.text(signedOut), findsOneWidget);
    expect(tester.widget<FilledButton>(_create).onPressed, isNull);
  });

  testWidgets('New agent creates nothing on an account removed since', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    await _pick(tester, 'Work');
    daemon.workListed = false;
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(find.text(removed), findsOneWidget);
    expect(tester.widget<FilledButton>(_create).onPressed, isNull);
  });

  testWidgets('New agent asks the accounts again as Create is pressed', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    await _pick(tester, 'Work');
    daemon.workState = 'out';
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created, isEmpty);
    expect(find.text(signedOut), findsOneWidget);
  });

  // Start again opens New agent on the form a failed start came from, its account too.
  testWidgets('Start again on an account signed out since creates nothing', (
    tester,
  ) async {
    daemon.workState = 'out';
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showNewAgentDialog(
                context,
                app,
                'm',
                source: 'clone_pane',
                initialDraft: const NewHarnessDraft(
                  machineId: 'm',
                  engine: 'codex',
                  advancedOpen: true,
                  project: NewHarnessProject.folder('/work'),
                  task: '',
                  permissionMode: 'default',
                  profile: LocalCodexProfile(_work, 'Work', id: 'codex-work'),
                  profileChosen: true,
                ),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('Account: Work'), findsOneWidget);
    expect(find.text(signedOut), findsOneWidget);
    expect(tester.widget<FilledButton>(_create).onPressed, isNull);
  });

  // An account added while New Harness is open, here or from another computer, is offered: its folder is read once.
  testWidgets('New Harness offers an account added while it is open', (
    tester,
  ) async {
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    expect(find.text('Personal'), findsNothing);
    final reads = daemon.folderReads;
    daemon.personal = true;
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(find.text('Personal'), findsOneWidget);
    expect(daemon.folderReads, reads + 1);
    await tester.tap(find.text('Personal'));
    await tester.pumpAndSettle();
    await startHarness(tester);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], '/made/up/personal');
  });

  testWidgets('New Harness reads the folders once for an account with none', (
    tester,
  ) async {
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    final reads = daemon.folderReads;
    daemon.spare = true;
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    await openLaunchRow(tester, 'profile');
    await tester.pumpAndSettle();
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(daemon.folderReads, reads + 1);
    expect(find.text('Spare'), findsNothing);
  });

  testWidgets('New agent offers an account added while it is open', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    final reads = daemon.folderReads;
    daemon.personal = true;
    await app.accounts.refresh('m');
    await tester.pumpAndSettle();
    expect(daemon.folderReads, reads + 1);
    await _pick(tester, 'Personal');
    expect(find.text('Account: Personal'), findsOneWidget);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], '/made/up/personal');
  });

  testWidgets('New Harness tries the accounts again from the list', (
    tester,
  ) async {
    daemon.foldersFail = true;
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    expect(find.text('Work'), findsNothing);
    expect(
      find.textContaining('Could not load accounts on Studio.'),
      findsWidgets,
    );
    daemon.foldersFail = false;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    expect(find.text('Try again'), findsNothing);
    expect(find.textContaining('Could not load accounts'), findsNothing);
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    expect(box.profileLabel, 'Work');
  });

  testWidgets('New agent waits for the accounts before it can create', (
    tester,
  ) async {
    daemon.folders = Completer();
    await _openNewAgent(tester, app);
    final focus = tester
        .widget<EditableText>(
          find.descendant(
            of: find.byKey(const Key('new-agent-task')),
            matching: find.byType(EditableText),
          ),
        )
        .focusNode;
    focus.requestFocus();
    await tester.pump();
    expect(focus.hasPrimaryFocus, isTrue);
    expect(tester.widget<FilledButton>(_create).onPressed, isNull);
    daemon.folders!.complete();
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(_create).onPressed, isNotNull);
    expect(
      focus.hasPrimaryFocus,
      isTrue,
      reason: 'A late account lookup must not steal keyboard focus',
    );
  });

  // The last agent read late, and the same as the one shown, leaves the accounts as they are: Create waits on nothing.
  testWidgets('a late identical agent preference keeps Create usable', (
    tester,
  ) async {
    final store = _LateStore();
    final late = _app(daemon, store);
    addTearDown(late.dispose);
    late.machineStates['m']!.engines.replace(const [
      EngineAvailability(
        engine: 'codex',
        installed: true,
        supportsCodexHome: true,
      ),
    ]);
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => showNewAgentDialog(
                context,
                late,
                'm',
                source: 'machine_row',
                initialFolder: '/work',
              ),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(_create).onPressed, isNotNull);
    store.preference.complete('codex');
    await tester.pumpAndSettle();
    expect(tester.widget<FilledButton>(_create).onPressed, isNotNull);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['engine'], 'codex');
  });

  testWidgets('New agent keeps System default when picked, settings hidden', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    await _pick(tester, 'Work');
    await _pick(tester, 'System default');
    final settings = find.byKey(const Key('new-agent-advanced'));
    await tester.tap(settings);
    await tester.pumpAndSettle();
    expect(_accountField, findsNothing);
    await tester.tap(settings);
    await tester.pumpAndSettle();
    expect(find.text('Account: System default'), findsOneWidget);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  testWidgets('New agent forgets the account for another agent', (
    tester,
  ) async {
    await _openNewAgent(tester, app);
    await _pick(tester, 'Work');
    await chooseAgent(tester, 'claude');
    await tester.pumpAndSettle();
    expect(_accountField, findsNothing);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['engine'], 'claude');
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  testWidgets('New agent on an older CLI says to update it', (tester) async {
    daemon.supportsCodexHome = false;
    app.machineStates['m']!.engines.replace(const [
      EngineAvailability(engine: 'codex', installed: true),
      EngineAvailability(engine: 'claude', installed: true),
    ]);
    await _openNewAgent(tester, app);
    expect(_accountField, findsNothing);
    expect(
      find.text('Update Harness CLI on Studio to choose an account.'),
      findsOneWidget,
    );
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  // A Harness CLI from before the accounts list has none to offer: both say so, as an older one without account folders
  // does.
  testWidgets('New Harness on a CLI without accounts says to update it', (
    tester,
  ) async {
    daemon.accountsUnsupported = true;
    final box = NewHarnessController(
      app,
      machineId: 'm',
      engine: 'codex',
      folder: '/work',
    )..useDesktopChoices(true);
    addTearDown(box.dispose);
    await _openNewHarness(tester, box);
    expect(
      find.text('Update Harness CLI on Studio to choose an account.'),
      findsOneWidget,
    );
    expect(find.text('Work'), findsNothing);
  });

  testWidgets('New agent on a CLI without accounts says to update it', (
    tester,
  ) async {
    daemon.accountsUnsupported = true;
    await _openNewAgent(tester, app);
    expect(_accountField, findsNothing);
    expect(
      find.text('Update Harness CLI on Studio to choose an account.'),
      findsOneWidget,
    );
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single.keys, isNot(contains('codexHome')));
  });

  // Unpicked, the field names the account Create starts on, Settings ▸ Accounts' for new agents, by the computer's
  // accounts alone: also when the folders did not load, or that account has none listed.
  testWidgets('New agent names the account it starts on when folders fail', (
    tester,
  ) async {
    daemon
      ..newAgents = 'codex-work'
      ..foldersFail = true;
    await _openNewAgent(tester, app);
    expect(find.text('Could not load accounts.'), findsOneWidget);
    expect(find.text('Account: Work'), findsOneWidget);
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], _work);
  });

  testWidgets('New agent tries the accounts again and picks one', (
    tester,
  ) async {
    daemon.foldersFail = true;
    await _openNewAgent(tester, app);
    daemon.foldersFail = false;
    await tester.tap(find.text('Try again'));
    await tester.pumpAndSettle();
    await _pick(tester, 'Work');
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], _work);
  });

  testWidgets('New agent names an account in use that has no folder listed', (
    tester,
  ) async {
    daemon
      ..spare = true
      ..newAgents = 'codex-spare';
    await _openNewAgent(tester, app);
    expect(find.text('Account: Spare'), findsOneWidget);
    await tester.ensureVisible(_accountField);
    await tester.tap(_accountField);
    await tester.pumpAndSettle();
    expect(find.text('Spare'), findsNothing);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    await tester.tap(_create);
    await tester.pumpAndSettle();
    expect(daemon.created.single['codexHome'], '/made/up/spare');
  });
}
