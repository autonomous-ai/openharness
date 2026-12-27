// What New Harness does once its start made the agent, for a start from a
// repository (#5664): the form is gone long before the clone ends, so the
// choices it remembers, the files, the task and the Finder wait for the agent.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/github_repository.dart';
import 'package:harness/shared/widgets/app_choice_picker.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/attached_task_delivery.dart';
import 'package:harness/state/harness_attachments.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_session.dart';

import 'clone_pane_test.dart' show startFromRepository;
import 'support/desk_api.dart';
import 'support/no_accounts.dart';
import 'support/slow_clone_machine.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show MemoryStore, createApp;

/// What the new agent's terminal was handed, in order.
class _Terminal extends TerminalSession {
  _Terminal(String agentId)
    : super(
        machineId: 'm',
        agentId: agentId,
        agentName: agentId,
        engineId: 'claude',
        send: (_, _) async => true,
        sendBinary: (_) async => true,
      ) {
    status = TerminalSessionStatus.controlling;
    streamId = 'stream-$agentId';
  }

  final calls = <String>[];

  @override
  Future<bool> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    calls.add('file:$filename');
    return true;
  }

  @override
  Future<bool> pasteText(String text) async => true;

  @override
  Future<bool> sendComposerText(String text, {String? engine}) async {
    calls.add('send:$text');
    return true;
  }
}

/// [SlowCloneMachine], whose start in a folder makes the agent `here` at once.
class _Machine extends SlowCloneMachine {
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (type == 'accounts_list') noAccounts();
    if (type == 'agent_create' && payload['projectSource'] != 'remote') {
      asked.add((type, Map.of(payload)));
      return Future.value(_created(payload['creationId'], 'here'));
    }
    return super.request(type, payload: payload, timeout: timeout);
  }
}

const _delivered = ['file:shot.png', 'send:Read the picture'];

Future<(AppNotifier, SlowCloneMachine)> _desktop(
  WidgetTester tester, {
  DeskApi? desk,
  String agent = 'a0',
}) async {
  final machine = _Machine();
  final app = createApp(
    store: MemoryStore(),
    connectionForTest: (_) => machine,
  );
  if (desk != null) app.api = desk;
  app.machineStates['m']!
    ..nodeOnline = null
    ..terminalPasteFileAvailable = true
    ..terminalPasteRawAvailable = true;
  app.adoptSessionForTest(terminal(agent, []));
  if (desk != null) await app.deskStartForTest();
  await tester.pump();
  return (app, machine);
}

/// Ends the test: the windows close in its body, and their timers run out.
Future<void> _quit(
  WidgetTester tester,
  List<(AppNotifier, SlowCloneMachine)> desktops,
) async {
  await tester.pumpWidget(const SizedBox());
  for (final (_, machine) in desktops) {
    machine.endClones();
  }
  await tester.pump();
  for (final (app, _) in desktops) {
    app.dispose();
  }
  await tester.pump(const Duration(minutes: 3));
}

/// Start on a repository in the New Harness box, which closes at once.
Future<List<String>> _start(
  WidgetTester tester,
  AppNotifier app, {
  String repository = 'owner/big-repo',
  String? harnessId,
  bool files = true,
}) async {
  final problems = <String>[];
  final attached = HarnessAttachments(onDeliveryProblem: problems.add);
  if (files) attached.add([HarnessAttachment('shot.png', Uint8List(4))]);
  final box = NewHarnessController(
    app,
    machineId: 'm',
    draft: NewHarnessDraft(
      machineId: 'm',
      engine: 'claude',
      harnessId: harnessId,
      project: NewHarnessProject.clone(GitHubRepository.parse(repository)!),
      task: 'Read the picture',
      permissionMode: 'full',
      worktree: false,
    ),
    attachments: attached,
  );
  await tester.pump();
  final outcome = await box.create();
  expect(outcome, NewHarnessOutcome.created, reason: '${box.error}');
  box.dispose();
  await tester.pump();
  return problems;
}

Map<String, dynamic> _created(Object? creationId, [String id = 'big']) => {
  'creationId': creationId,
  'state': 'created',
  'agent': {
    'id': id,
    'name': id,
    'engine': 'claude',
    'terminalAvailable': true,
    'project': {'cwd': '/home/dev/big-repo', 'name': 'big-repo'},
  },
};

/// The machine's answer to the [n]th clone: its agent [id] is made.
Future<void> _makes(
  WidgetTester tester,
  SlowCloneMachine machine, {
  int n = 0,
  String id = 'big',
}) async {
  final (create, clone) = machine.clones[n];
  clone.complete(_created(create['creationId'], id));
  await tester.pump();
  await tester.pump();
}

/// [agentId]'s terminal opens in its tile; what it is handed.
Future<_Terminal> _opens(
  WidgetTester tester,
  AppNotifier app, [
  String agentId = 'big',
]) async {
  final session = _Terminal(agentId);
  app.allPanes.firstWhere((pane) => pane.agentId == agentId).session = session;
  app.notifyListeners();
  await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
  await tester.pump();
  return session;
}

TerminalPane _tile(AppNotifier app) =>
    app.allPanes.firstWhere((pane) => pane.clone != null);

Future<void> _sync(WidgetTester tester, AppNotifier app) async {
  await tester.pump();
  await app.deskFlushForTest();
  await app.deskFetchForTest();
  await tester.pump();
}

/// The machine's answer to the [n]th clone: it failed.
Future<void> _fails(
  WidgetTester tester,
  SlowCloneMachine machine, {
  int n = 0,
}) async {
  final (create, clone) = machine.clones[n];
  clone.complete({
    'creationId': create['creationId'],
    'state': 'failed',
    'failure': {'code': 'CLONE_UNREACHABLE'},
  });
  await tester.pump();
}

/// A dialog opened or closed is drawn; a terminal connecting beside it turns
/// for as long as it waits, so nothing here settles.
Future<void> _press(WidgetTester tester, Finder button) async {
  await tester.ensureVisible(button);
  await tester.tap(button);
  for (var frame = 0; frame < 4; frame++) {
    await tester.pump(const Duration(milliseconds: 200));
  }
}

final _chooseFolder = find.byKey(const Key('clone-pane-choose-folder'));
final _retry = find.byKey(const Key('clone-pane-retry'));
final _submit = find.byKey(const ValueKey('create-agent-submit'));
final _file = find.byKey(const ValueKey('new-harness-attachment:shot.png'));

String _task(WidgetTester tester) => tester
    .widget<TextField>(find.byKey(const Key('new-agent-task')))
    .controller!
    .text;

bool _picked(WidgetTester tester, String choice) =>
    tester.widget<AppChoiceTile>(find.byKey(Key(choice))).selected;

void main() {
  testWidgets('the New Harness box: the files and the task reach the agent '
      'after the clone, once, and the next New Harness offers the choices', (
    tester,
  ) async {
    final (app, machine) = await _desktop(tester);
    final problems = await _start(tester, app);
    expect(machine.clones.single.$1.containsKey('prompt'), isFalse);
    expect(app.agentPreference.successfulLaunch, isNull);
    await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 5));
    expect(problems, isEmpty, reason: 'nothing is lost while it clones');

    await _makes(tester, machine);
    final session = await _opens(tester, app);
    expect(session.calls, _delivered);
    expect(problems, isEmpty);

    final next = NewHarnessController(app, machineId: 'm')
      ..useDesktopChoices(true);
    await tester.pump();
    expect((next.engine, next.mode), ('claude', 'full'));
    next.dispose();
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('the New Harness dialog: the next one offers the choices once '
      'the clone made its agent', (tester) async {
    final (app, machine) = await _desktop(tester);
    await mount(tester, app);
    await startFromRepository(tester);
    expect(app.agentPreference.successfulLaunch, isNull);
    await _makes(tester, machine);
    final create = machine.clones.single.$1;
    final launch = app.agentPreference.successfulLaunch!;
    expect(launch.engine, create['engine']);
    expect(launch.permissionMode, create['permissionMode']);
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('a terminal that never opens is said as today', (tester) async {
    final (app, machine) = await _desktop(tester);
    final problems = await _start(tester, app);
    await _makes(tester, machine);
    await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
    expect(problems, [
      'The harness did not open in time. Attach the files in its pane.',
    ]);
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('Finder opens beside the chat once the clone made it', (
    tester,
  ) async {
    final (app, machine) = await _desktop(tester);
    app.machineStates['m']!.localOnly = true;
    await _start(tester, app, harnessId: 'finder', files: false);
    expect(app.allPanes.where((pane) => pane.isFinder), isEmpty);
    await _makes(tester, machine);
    final finder = app.allPanes.singleWhere((pane) => pane.isFinder);
    expect(finder.ownerAgentId, 'big');
    expect(finder.finderRoot, '/home/dev/big-repo');
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('after a Retry in the same tile the files and the task reach '
      'its agent', (tester) async {
    final (app, machine) = await _desktop(tester);
    final problems = await _start(tester, app);
    final (create, clone) = machine.clones.single;
    clone.complete({
      'creationId': create['creationId'],
      'state': 'failed',
      'failure': {'code': 'CLONE_UNREACHABLE'},
    });
    await tester.pump();
    expect(app.agentPreference.successfulLaunch, isNull);
    app.retryClonePane(_tile(app).id);
    await tester.pump();
    await _makes(tester, machine, n: 1);
    expect((await _opens(tester, app)).calls, _delivered);
    expect(app.agentPreference.successfulLaunch?.engine, 'claude');
    expect(problems, isEmpty);
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('a cancelled clone remembers and hands over nothing', (
    tester,
  ) async {
    final (app, machine) = await _desktop(tester);
    final problems = await _start(tester, app);
    unawaited(app.closePane(_tile(app).id));
    final (create, clone) = machine.clones.single;
    clone.complete({
      'creationId': create['creationId'],
      'state': 'failed',
      'failure': {'code': 'CLONE_CANCELLED'},
    });
    await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
    expect(app.agentPreference.successfulLaunch, isNull);
    expect(problems, isEmpty);
    await _quit(tester, [(app, machine)]);
  });

  for (final files in [true, false]) {
    testWidgets(
      'Choose folder after a failed clone ${files ? 'with' : 'without'} '
      'files keeps what the person chose and typed, closed or started',
      (tester) async {
        final (app, machine) = await _desktop(tester);
        await mount(tester, app);
        final problems = await _start(tester, app, files: files);
        await _fails(tester, machine);
        final tile = _tile(app);

        void filled() {
          expect(_picked(tester, 'new-agent-project-browse'), isTrue);
          expect(_task(tester), 'Read the picture');
          expect(_file, files ? findsOneWidget : findsNothing);
          expect(app.allPanes, contains(tile), reason: 'the tile stays');
        }

        await _press(tester, _chooseFolder);
        filled();
        // Closed without a start, and with the words changed: nothing is lost.
        await tester.enterText(find.byKey(const Key('new-agent-task')), 'No');
        if (files) {
          await _press(
            tester,
            find.descendant(
              of: _file,
              matching: find.byTooltip('Remove shot.png'),
            ),
          );
          expect(_file, findsNothing);
        }
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pump(const Duration(milliseconds: 400));
        expect(_submit, findsNothing);
        expect(_tile(app), same(tile));

        await _press(tester, _chooseFolder);
        filled();
        await _press(tester, find.byKey(const Key('new-agent-project-browse')));
        await _press(
          tester,
          find.widgetWithText(FilledButton, 'Select this folder'),
        );
        await _press(tester, _submit);
        final create = machine.asked
            .where((asked) => asked.$1 == 'agent_create')
            .last
            .$2;
        expect(create['cwd'], '/home/dev');
        expect(
          (create['engine'], create['permissionMode']),
          ('claude', 'full'),
        );
        expect(create['prompt'], files ? isNull : 'Read the picture');
        expect(app.allPanes, isNot(contains(tile)));
        expect(
          [for (final pane in app.activeSwarm.panes) pane.agentId],
          ['a0', 'here'],
        );
        final session = await _opens(tester, app, 'here');
        await tester.pump(
          kAttachedTaskOpenTimeout + const Duration(seconds: 1),
        );
        expect(session.calls, files ? _delivered : isEmpty);
        expect(machine.clones, hasLength(1));
        expect(problems, isEmpty);
        await _quit(tester, [(app, machine)]);
      },
    );
  }

  testWidgets('Choose folder: the agent takes the place the tile had', (
    tester,
  ) async {
    final (app, machine) = await _desktop(tester);
    await mount(tester, app);
    await _start(tester, app);
    await _fails(tester, machine);
    app.adoptSessionForTest(terminal('a1', []));
    await tester.pump();
    await _press(tester, _chooseFolder);
    await _press(tester, find.byKey(const Key('new-agent-project-browse')));
    await _press(
      tester,
      find.widgetWithText(FilledButton, 'Select this folder'),
    );
    await _press(tester, _submit);
    expect(
      [for (final pane in app.activeSwarm.panes) pane.agentId],
      ['a0', 'here', 'a1'],
    );
    await _quit(tester, [(app, machine)]);
  });

  testWidgets('Choose folder with files on a machine that cannot take them '
      'says so and starts nothing', (tester) async {
    final (app, machine) = await _desktop(tester);
    await mount(tester, app);
    await _start(tester, app);
    await _fails(tester, machine);
    await _press(tester, _chooseFolder);
    await _press(tester, find.byKey(const Key('new-agent-project-browse')));
    await _press(
      tester,
      find.widgetWithText(FilledButton, 'Select this folder'),
    );
    app.machineStates['m']!.terminalPasteFileAvailable = false;
    await _press(tester, _submit);
    expect(find.textContaining('to attach files, or remove them'), findsOne);
    expect(machine.asked.where((a) => a.$1 == 'agent_create'), hasLength(1));
    expect(_tile(app).clone, isNotNull);
    await _quit(tester, [(app, machine)]);
  });

  group('another Desktop fills the tile first:', () {
    late DeskApi desk;
    late AppNotifier a, b;
    late SlowCloneMachine ma, mb;

    Future<void> two(WidgetTester tester) async {
      desk = DeskApi();
      (a, ma) = await _desktop(tester, desk: desk);
      a.persistLayoutForTest();
      await _sync(tester, a);
      (b, mb) = await _desktop(tester, desk: desk, agent: 'b0');
    }

    testWidgets('the files and the task reach the agent from the window that '
        'pressed Start, once, and only it remembers the choices', (
      tester,
    ) async {
      await two(tester);
      final problems = await _start(tester, a);
      await _sync(tester, a);
      await _sync(tester, b);
      final tile = _tile(a);
      mb.statuses.last.$2.complete(_created(ma.clones.single.$1['creationId']));
      await tester.pump();
      await _sync(tester, b);
      await _sync(tester, a);
      expect(tile.agentId, 'big', reason: 'taken from the desk');

      await _makes(tester, ma);
      final session = await _opens(tester, a);
      expect(session.calls, _delivered);
      expect(a.agentPreference.successfulLaunch?.engine, 'claude');
      expect(b.agentPreference.successfulLaunch, isNull);
      await tester.pump(const Duration(minutes: 1));
      expect(session.calls, _delivered);
      expect(problems, isEmpty);
      await _quit(tester, [(a, ma), (b, mb)]);
    });

    testWidgets("a clone cancelled there as another start's agent takes its "
        'tile hands that agent nothing', (tester) async {
      await two(tester);
      final problems = await _start(tester, a);
      await _sync(tester, a);
      await _sync(tester, b);
      final tile = _tile(a);
      final cancelled = _tile(b).id;
      mb.statuses.last.$2.complete({
        'creationId': ma.clones.single.$1['creationId'],
        'state': 'cancelled',
      });
      await tester.pump();
      expect(b.allPanes.where((pane) => pane.id == cancelled), isEmpty);
      await b.addAgentToSwarm('m', 'a7', swarmId: a.activeSwarmId);
      await _sync(tester, b);
      await _sync(tester, a);
      expect(tile.agentId, 'a7', reason: 'the arriving agent took the tile');

      final (create, clone) = ma.clones.single;
      clone.complete({
        'creationId': create['creationId'],
        'state': 'cancelled',
      });
      await tester.pump();
      final session = await _opens(tester, a, 'a7');
      expect(session.calls, isEmpty);
      expect(a.allPanes, contains(tile));
      expect(a.agentPreference.successfulLaunch, isNull);
      expect(problems, isEmpty);
      await _quit(tester, [(a, ma), (b, mb)]);
    });

    testWidgets('and retries it: when that fails too, Retry here opens New '
        'Harness with what was typed here', (tester) async {
      await two(tester);
      final problems = await _start(tester, a);
      await _sync(tester, a);
      await _sync(tester, b);
      await _fails(tester, ma);
      mb.statuses.last.$2.complete({
        'creationId': ma.clones.single.$1['creationId'],
        'state': 'failed',
        'failure': {'code': 'CLONE_UNREACHABLE'},
      });
      await tester.pump();
      b.selectSwarm(a.activeSwarmId);
      await mount(tester, b);
      await _press(tester, _retry);
      expect(_task(tester), isEmpty, reason: 'B never had it');
      expect(_file, findsNothing);
      await _press(tester, _submit);
      await tester.pumpWidget(const SizedBox());
      await _sync(tester, b);
      await _sync(tester, a);
      final second = _tile(a).clone!.creationId;
      expect(second, mb.clones.single.$1['creationId']);
      ma.statuses.last.$2.complete({
        'creationId': second,
        'state': 'failed',
        'failure': {'code': 'CLONE_UNREACHABLE'},
      });
      await tester.pump();

      await mount(tester, a);
      await _press(tester, _retry);
      expect(_picked(tester, 'new-agent-project-git'), isTrue);
      expect(_task(tester), 'Read the picture');
      expect(_file, findsOneWidget);
      await _press(tester, _submit);
      expect(ma.clones, hasLength(2));
      await _makes(tester, ma, n: 1);
      expect((await _opens(tester, a)).calls, _delivered);
      expect(
        '${desk.doc.tabs.map((t) => t.toJson())}',
        isNot(contains('Read')),
      );
      expect('${desk.batches}', isNot(contains('shot.png')));
      expect(problems, isEmpty);
      await _quit(tester, [(a, ma), (b, mb)]);
    });
  });
}
