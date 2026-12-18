// What New Harness does once its start made the agent, for a start from a
// repository (#5664): the form is gone long before the clone ends, so the
// choices it remembers, the files, the task and the Finder wait for the agent.
import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/github_repository.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/attached_task_delivery.dart';
import 'package:harness/state/harness_attachments.dart';
import 'package:harness/state/new_harness.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_session.dart';

import 'clone_pane_test.dart' show startFromRepository;
import 'support/desk_api.dart';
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
  Future<bool> pasteFile(String filename, Uint8List content) async {
    calls.add('file:$filename');
    return true;
  }

  @override
  Future<bool> pasteText(String text) async => true;

  @override
  Future<bool> sendComposerText(String text) async {
    calls.add('send:$text');
    return true;
  }
}

const _delivered = ['file:shot.png', 'send:Read the picture'];

Future<(AppNotifier, SlowCloneMachine)> _desktop(
  WidgetTester tester, {
  DeskApi? desk,
  String agent = 'a0',
}) async {
  final machine = SlowCloneMachine();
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
  });
}
