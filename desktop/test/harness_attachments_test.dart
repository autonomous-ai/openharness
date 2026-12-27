import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/attached_task_delivery.dart';
import 'package:harness/state/harness_attachments.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';

HarnessAttachment _file(String name, [int size = 4]) =>
    HarnessAttachment(name, Uint8List(size));

const _codexComposer =
    '\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\r\n'
    '\r\n  GPT-6-Astra · /tmp/work\r\n  ? for shortcuts';

const _codexUpdateFinished =
    '🎉 Update ran successfully! Please restart Codex.';
const _codexAutoRelaunch = 'harness: Codex updated. Continuing startup…';

/// A ready Codex 0.154 as captured in its pane (2026-10-18): the update box
/// is only news, and the footer is a status line with no shortcut hint.
const _codex154Ready =
    '╭─────────────────────────────────────────╮\r\n'
    '│ ✨ Update available! 0.154.0 -> 0.163.0 │\r\n'
    '╰─────────────────────────────────────────╯\r\n'
    '╭─────────────────────────────────────╮\r\n'
    '│ >_ OpenAI Codex (v0.154.0)          │\r\n'
    '╰─────────────────────────────────────╯\r\n'
    '\r\n⚠ 1 MCP startup issue · ctrl + t for details\r\n'
    '\r\n\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\r\n'
    '\r\n  gpt-5.5 default · ~/harnesses/worktrees/autonomous-harness/fix';

/// Codex 0.154's question about hooks it has not seen, before any chat.
const _codexHooksReview =
    '  Hooks need review\r\n'
    '  3 hooks are new or changed.\r\n'
    '\r\n› 1. Review hooks\r\n'
    '  2. Trust all and continue\r\n'
    '  3. Continue without trusting (hooks won\'t run)\r\n'
    '\r\n  Press enter to confirm or esc to go back';

/// Records what a harness's terminal was handed, in order.
class _RecordingSession extends TerminalSession {
  _RecordingSession({
    this.refuse = const {},
    super.agentId = 'a1',
    List<Map<String, dynamic>>? opens,
  }) : super(
         machineId: 'box',
         agentName: 'Weather',
         engineId: 'claude',
         send: (type, payload) async {
           if (type == 'terminal_open') opens?.add(payload);
           return true;
         },
         sendBinary: (_) async => true,
       ) {
    status = TerminalSessionStatus.controlling;
    streamId = 's1';
  }

  final calls = <String>[];

  /// Those of [calls] the app put in itself, not a person (#6217).
  final apps = <String>[];

  /// Files this terminal fails to take.
  final Set<String> refuse;

  @override
  Future<bool> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    calls.add('file:$filename');
    if (app) apps.add('file:$filename');
    return !refuse.contains(filename);
  }

  @override
  Future<bool> pasteText(String text) async {
    calls.add('paste:$text');
    return true;
  }

  @override
  Future<bool> appPaste(String text) async {
    calls.add('paste:$text');
    apps.add('paste:$text');
    return true;
  }

  /// The engine the last message was meant for.
  String? meantFor;

  @override
  Future<bool> sendComposerText(String text, {String? engine}) async {
    meantFor = engine;
    calls.add('send:$text');
    return true;
  }

  /// "Take control": the daemon answers by handing this window the lease.
  @override
  Future<void> reopen({bool force = false, bool redial = true}) async {
    calls.add('reopen:$force');
    status = TerminalSessionStatus.controlling;
    streamId ??= 's2';
    watching = false;
    notifyListeners();
  }
}

AppNotifier _app({
  String launch = 'ready',
  bool canPasteFiles = true,
  String? engine,
}) {
  final app = AppNotifier(config: AppConfig.dev, authSession: AuthSession());
  app.machineStates['box'] =
      MachineState(
          const Machine(
            machineId: 'box',
            name: 'Box',
            authMode: MachineAuthMode.remote,
          ),
        )
        ..terminalPasteFileAvailable = canPasteFiles
        ..terminalPasteRawAvailable = true
        ..terminalCapabilityAvailable = true
        ..agents = [
          Agent(
            id: 'a1',
            name: 'Weather',
            launchState: launch,
            engine: engine,
            terminalAvailable: true,
          ),
          const Agent(id: 'a2', name: 'Tide', terminalAvailable: true),
        ];
  return app;
}

/// The machine says [engine] runs in `a1`'s pane now.
Future<void> _runs(AppNotifier app, String engine) =>
    app.handleEventForTest('box', {
      'type': 'agent_synced',
      'payload': {
        'agent': {
          'id': 'a1',
          'name': 'Weather',
          'engine': engine,
          'status': 'active',
          'launch': {'state': 'ready'},
          'terminal': {'available': true},
        },
      },
    });

void main() {
  group('HarnessAttachments', () {
    test('keeps one file per name and refuses what is over the limit', () {
      final files = HarnessAttachments();
      expect(files.add([_file('a.png'), _file('b.txt')]), isNull);
      expect(files.add([_file('a.png', 8)]), isNull);
      expect(files.files.map((f) => f.name), ['b.txt', 'a.png']);
      expect(files.files.last.size, 8);
      final problem = files.add([
        _file('huge.mov', HarnessAttachments.maxBytes + 1),
      ]);
      expect(problem, contains('huge.mov'));
      expect(files.files, hasLength(2));
      files.remove(files.files.first);
      expect(files.files.map((f) => f.name), ['a.png']);
    });
  });

  group('deliverAttachedTask', () {
    testWidgets('rechecks Codex readiness and follows a replacement keyframe', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write(_codexComposer);
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(const Duration(milliseconds: 400));
      // The old composer has scrolled away. It cannot make installer output
      // ready, including during the interval originally reserved for settling.
      session.terminal.write('${'\r\n' * 40}Updating Codex via installer…');
      await tester.pump(kAttachedTaskSettle);
      expect(session.calls, isEmpty);
      expect(problem, 'pending');
      final oldTerminal = session.terminal;
      session.terminal = Terminal();
      session.notifyListeners();
      oldTerminal.write('\u001b[2J\u001b[H$_codexComposer');
      await tester.pump(kAttachedTaskSettle);
      expect(session.calls, isEmpty);
      session.terminal.write(_codexComposer);
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls, ['file:shot.png', 'paste: ', 'send:Look']);
    });

    testWidgets('stops waiting if the updating Codex pane is closed', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write('Update available!\r\n› 1. Update now');
      final pane = app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      expect(problem, 'pending');
      app.panes.remove(pane);
      app.notifyListeners();
      await tester.pump();
      expect(problem, contains('did not open in time'));
      expect(session.calls, isEmpty);
      session.dispose();
    });

    testWidgets('delivers after the launcher restarts an updated Codex', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write('Updating Codex via installer…');
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      expect(problem, 'pending');

      // The Codex process exits after writing the notice. Its launcher sees
      // that output and starts the replacement process in the same pane.
      session.terminal.write('\r\n$_codexUpdateFinished');
      await tester.pump(kAttachedTaskSettle);
      expect(problem, 'pending');
      expect(session.calls, isEmpty);

      session.terminal.write('\r\n$_codexAutoRelaunch\r\n$_codexComposer');
      await tester.pump(kAttachedTaskSettle);
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls, ['file:shot.png', 'paste: ', 'send:Look']);
    });

    testWidgets('times out once when an updated Codex never starts', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.resize(40, 24);
      session.terminal.write('Updating Codex via installer…');
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      expect(problem, 'pending');

      // The notice wraps at this width. Seeing it again or seeing the retry
      // announcement later must not reset the new startup deadline.
      session.terminal.write('\r\n$_codexUpdateFinished');
      await tester.pump(kAttachedTaskOpenTimeout - const Duration(seconds: 1));
      expect(problem, 'pending');
      session.notifyListeners();
      session.terminal.write(
        '\r\n$_codexAutoRelaunch\r\n'
        'harness: codex exited (1). This pane is a shell now — run codex again, or stop the pane.',
      );
      await tester.pump(const Duration(seconds: 2));
      expect(problem, contains('Restart Codex'));
      expect(session.calls, isEmpty);
    });

    testWidgets(
      'keeps the task and image queued through a Codex startup update',
      (tester) async {
        final app = _app(engine: 'codex');
        addTearDown(app.dispose);
        final session = _RecordingSession();
        session.terminal.write(
          'Update available!\r\n› 1. Update now\r\n  2. Skip\r\n'
          'Press enter to continue',
        );
        app.adoptSessionForTest(session);
        String? problem = 'pending';
        unawaited(
          deliverAttachedTask(
            app,
            machineId: 'box',
            agentId: 'a1',
            files: [_file('shot.png')],
            task: 'Fix the problem in this image',
          ).then((value) => problem = value),
        );
        // The updater is a running Codex process with an input-capable terminal,
        // but no conversation yet. Nothing may be pasted into its update menu.
        await tester.pump(
          kAttachedTaskOpenTimeout + const Duration(seconds: 30),
        );
        expect(session.calls, isEmpty);
        expect(problem, 'pending');
        app.notifyListeners(); // Rediscovery during installation is not readiness.
        await tester.pump(const Duration(seconds: 30));
        expect(session.calls, isEmpty);
        session.terminal.write(
          '\u001b[2J\u001b[HUpdating Codex via installer…',
        );
        await tester.pump(const Duration(seconds: 10));
        expect(session.calls, isEmpty);
        // A new empty chat is usable before its first session ID arrives. Only
        // terminal output changes here; no agent inventory notification is sent.
        session.terminal.write('\u001b[2J\u001b[H$_codexComposer');
        await tester.pump(
          kAttachedTaskSettle + const Duration(milliseconds: 10),
        );
        await tester.pump();
        expect(problem, isNull);
        expect(session.calls, [
          'file:shot.png',
          'paste: ',
          'send:Fix the problem in this image',
        ]);
        app.notifyListeners();
        await tester.pump(const Duration(seconds: 1));
        expect(session.calls, hasLength(3));
      },
    );

    testWidgets('hands a ready Codex 0.154 its picture and task', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write(_codex154Ready);
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('pasted-image.png')],
          task: 'hi',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls, ['file:pasted-image.png', 'paste: ', 'send:hi']);
    });

    testWidgets('pastes nothing into a Codex question and gives up in time', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write(_codexHooksReview);
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('pasted-image.png')],
          task: 'hi',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      await tester.pump();
      expect(session.calls, isEmpty);
      expect(problem, contains('did not open in time'));
    });

    testWidgets('waits for the Codex composer when the pane uses »', (
      tester,
    ) async {
      final app = _app(engine: 'codex');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      session.terminal.write(
        'Hooks need review\r\n» 1. Review hooks\r\n'
        'Press enter to confirm',
      );
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskSettle);
      expect(problem, 'pending');
      expect(session.calls, isEmpty);

      final composer = _codex154Ready.replaceFirst('›', '»');
      session.terminal.write('\u001b[2J\u001b[H$composer');
      await tester.pump(kAttachedTaskSettle);
      await tester.pump(kAttachedTaskOpenTimeout);
      expect(problem, isNull);
      expect(session.calls, ['file:shot.png', 'paste: ', 'send:Look']);
    });

    test('files first, each followed by a space, then the task', () async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession();
      app.adoptSessionForTest(session);
      final problem = await deliverAttachedTask(
        app,
        machineId: 'box',
        agentId: 'a1',
        files: [_file('shot.png'), _file('notes.md')],
        task: 'Summarise these',
      );
      expect(problem, isNull);
      expect(session.calls, [
        'file:shot.png',
        'paste: ',
        'file:notes.md',
        'paste: ',
        'send:Summarise these',
      ]);
    });

    // The files and the space after each are the app's own puts: the task goes in with them, and waits for anyone
    // else's words in the box (#6217).
    test("New Agent with files: each space is the app's", () async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession();
      app.adoptSessionForTest(session);
      final problem = await deliverAttachedTask(
        app,
        machineId: 'box',
        agentId: 'a1',
        files: [_file('shot.png'), _file('notes.md')],
        task: 'Summarise these',
      );
      expect(problem, isNull);
      expect(session.apps, [
        'file:shot.png',
        'paste: ',
        'file:notes.md',
        'paste: ',
      ]);
    });

    test(
      'a file that did not arrive is logged by its place, not its name',
      () async {
        final previousLog = appLog;
        final stream = LogStream();
        appLog = StreamAppLog(stream);
        addTearDown(() => appLog = previousLog);
        final app = _app();
        addTearDown(app.dispose);
        final session = _RecordingSession(refuse: {'zebra-orchard.pdf'});
        app.adoptSessionForTest(session);
        final problem = await deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png'), _file('zebra-orchard.pdf')],
          task: 'Summarise these',
        );
        expect(
          problem,
          'Could not attach zebra-orchard.pdf. Attach it in the pane.',
        );
        expect(
          stream.entries.where(
            (e) => e.message == 'file 2 of 2 did not reach a1',
          ),
          hasLength(1),
        );
        expect(
          stream.entries.where((e) => e.message.contains('zebra-orchard')),
          isEmpty,
        );
      },
    );

    testWidgets('waits for the engine to be ready before handing anything', (
      tester,
    ) async {
      final app = _app(launch: 'starting');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(const Duration(seconds: 5));
      expect(session.calls, isEmpty);
      app.machineStates['box']!.agents = [
        const Agent(id: 'a1', name: 'Weather'),
      ];
      app.notifyListeners();
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls.first, 'file:shot.png');
    });

    test('takes control of a pane that opened as a watcher', () async {
      final app = _app();
      addTearDown(app.dispose);
      // Another window on the account (the Mac's own app) holds the terminal.
      final session = _RecordingSession()..watching = true;
      app.adoptSessionForTest(session);
      final problem = await deliverAttachedTask(
        app,
        machineId: 'box',
        agentId: 'a1',
        files: [_file('shot.png')],
        task: 'Look',
      );
      expect(problem, isNull);
      expect(session.calls, [
        'reopen:true',
        'file:shot.png',
        'paste: ',
        'send:Look',
      ]);
    });

    // Taken at once, as Take control takes it (#5327, the phone's #5322): another window took the
    // pane and said who, so it has no stream left, and was never asked for.
    testWidgets('takes a pane another window took from this one', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession()
        ..status = TerminalSessionStatus.takenOver
        ..streamId = null
        ..takenOverBy = const TerminalClientDescriptor(
          kind: 'desktop',
          name: 'MacBook Pro',
        );
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls, [
        'reopen:true',
        'file:shot.png',
        'paste: ',
        'send:Look',
      ]);
    });

    // A polite open refused with `CONTROL_LEASE_HELD` names no holder, who may
    // be a guest: the take asks first, and a guest keeps it (#5358).
    testWidgets('asks for a pane nobody named took, and leaves a guest it', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      app.machineStates['box']!.terminalNoTakeoverAvailable = true;
      final opens = <Map<String, dynamic>>[];
      final session = TerminalSession(
        machineId: 'box',
        agentId: 'a1',
        agentName: 'Weather',
        engineId: 'claude',
        send: (type, payload) async {
          if (type == 'terminal_open') opens.add(payload);
          return true;
        },
        sendBinary: (_) async => true,
      );
      app.adoptSessionForTest(session);
      session.takeover = false;
      await session.open();
      await session.handleFrame('terminal_error', {
        'requestId': opens.last['requestId'],
        'code': 'CONTROL_LEASE_HELD',
      });
      expect(session.status, TerminalSessionStatus.takenOver);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));

      expect(opens, hasLength(2));
      expect(opens.last['takeover'], isFalse);

      // The answer names a guest: the pane watches her, and takes nothing.
      await session.handleFrame('terminal_ready', {
        'requestId': opens.last['requestId'],
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': 's2',
        'agentId': 'a1',
        'readOnly': true,
        'heldBy': const {'kind': 'guest', 'name': 'Lan'},
      });
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: 's2',
          seq: 0,
          bytes: Uint8List(0),
          compressed: false,
          cols: 80,
          rows: 24,
        ),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));

      expect(opens.where((open) => open['takeover'] == true), isEmpty);
      expect(
        problem,
        'A guest controls the harness. Attach the files in its pane.',
      );
      await session.close();
    });

    // A watcher is `opening` from its `terminal_ready` until its first screen: the take sends its
    // open then too, rather than spending itself on an open never sent (#5358).
    testWidgets('takes a watcher before its first screen', (tester) async {
      final app = _app();
      addTearDown(app.dispose);
      final opens = <Map<String, dynamic>>[];
      final session = TerminalSession(
        machineId: 'box',
        agentId: 'a1',
        agentName: 'Weather',
        engineId: 'claude',
        send: (type, payload) async {
          if (type == 'terminal_open') opens.add(payload);
          return true;
        },
        sendBinary: (_) async => true,
      );
      final pane = app.adoptSessionForTest(session);
      session.takeover = false;
      await session.open();
      await session.handleFrame('terminal_ready', {
        'requestId': opens.last['requestId'],
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': 's1',
        'agentId': 'a1',
        'readOnly': true,
        'heldBy': const {'kind': 'desktop', 'name': 'MacBook Pro'},
      });
      expect(session.status, TerminalSessionStatus.opening);
      expect(session.watching, isTrue);
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));

      expect(opens, hasLength(2));
      expect(opens.last['takeover'], isTrue);

      // Nobody answers the take: closing the pane ends the wait.
      await app.closePane(pane.id);
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
    });

    // Its pane is a terminal then, which would run the task (#6067).
    testWidgets('a task whose agent ends in the wait is still meant for it', (
      tester,
    ) async {
      final app = _app(engine: 'claude');
      addTearDown(app.dispose);
      final session = _RecordingSession();
      app.adoptSessionForTest(session);
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ),
      );
      await _runs(app, 'terminal');
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(session.engineId, 'terminal');
      expect(session.calls.last, 'send:Look');
      expect(session.meantFor, 'claude');
    });

    testWidgets('takes the terminal without moving focus', (tester) async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession()..watching = true;
      app.adoptSessionForTest(session);
      // The person has moved on to another harness by now.
      final other = app.adoptSessionForTest(_RecordingSession(agentId: 'a2'));
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(session.calls.first, 'reopen:true');
      expect(app.focusedPaneId, other.id);
      expect(app.stateOf('box')!.activeAgentId, isNull);
    });

    testWidgets('takes a pane in another tab, and stays on this one', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession()..watching = true;
      app.adoptSessionForTest(session);
      // The person opened another tab while the harness started.
      app.newSwarm(name: 'Other');
      final here = app.activeSwarmId;
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls.first, 'reopen:true');
      expect(app.activeSwarmId, here);
    });

    testWidgets('takes the pane once its machine can open it again', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      app.machineStates['box']!.nodeOnline = false;
      final session = _RecordingSession()..watching = true;
      app.adoptSessionForTest(session);
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(const Duration(seconds: 5));
      expect(session.calls, isEmpty);
      app.machineStates['box']!.nodeOnline = true;
      app.notifyListeners();
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls.first, 'reopen:true');
    });

    // A watcher whose stream died names a holder from before: a guest may have taken the terminal
    // since. The take waits for the reconnect to say who holds it now.
    testWidgets('takes a dead watcher only once its stream is live again', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      final opens = <Map<String, dynamic>>[];
      final session = _RecordingSession(opens: opens);
      app.adoptSessionForTest(session);
      // The daemon answers the latest open: watching, held by another of the
      // person's apps.
      Future<void> answerAsWatcher(String streamId) async {
        await session.handleFrame('terminal_ready', {
          'requestId': opens.last['requestId'],
          'protocolVersion': TerminalSession.protocolVersion,
          'streamId': streamId,
          'agentId': 'a1',
          'readOnly': true,
          'heldBy': const {'kind': 'desktop', 'name': 'MacBook Pro'},
        });
        await session.handleBinary(
          TerminalBinaryFrame(
            kind: TerminalBinaryKind.keyframe,
            streamId: streamId,
            seq: 0,
            bytes: Uint8List(0),
            compressed: false,
            cols: 80,
            rows: 24,
          ),
        );
      }

      await session.open();
      await answerAsWatcher('s2');
      expect(session.watching, isTrue);
      session.transportLost();
      String? problem = 'pending';
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(const Duration(seconds: 5));
      expect(session.calls, isEmpty);
      // The reconnect answers.
      await session.open();
      await answerAsWatcher('s3');
      await tester.pump(kAttachedTaskSettle + const Duration(milliseconds: 10));
      await tester.pump();
      expect(problem, isNull);
      expect(session.calls.where((call) => call.startsWith('reopen')), [
        'reopen:true',
      ]);
      await session.close();
    });

    // Only Take control on the page takes from a guest of a write-shared harness (#5035).
    for (final (how, guestHolds) in <(String, void Function(TerminalSession))>[
      (
        'drives',
        (session) => session
          ..watching = true
          ..heldBy = const TerminalClientDescriptor(kind: 'guest', name: 'Lan'),
      ),
      (
        'took',
        (session) => session
          ..status = TerminalSessionStatus.takenOver
          ..streamId = null
          ..takenOverBy = const TerminalClientDescriptor(
            kind: 'guest',
            name: 'Lan',
          ),
      ),
    ]) {
      testWidgets(
        'leaves a terminal a guest $how with the guest, and says so',
        (tester) async {
          final app = _app();
          addTearDown(app.dispose);
          final session = _RecordingSession();
          guestHolds(session);
          app.adoptSessionForTest(session);
          String? problem;
          unawaited(
            deliverAttachedTask(
              app,
              machineId: 'box',
              agentId: 'a1',
              files: [_file('shot.png')],
              task: 'Look',
            ).then((value) => problem = value),
          );
          await tester.pump(
            kAttachedTaskOpenTimeout + const Duration(seconds: 1),
          );
          await tester.pump();
          expect(session.calls, isEmpty);
          expect(
            problem,
            'A guest controls the harness. Attach the files in its pane.',
          );
        },
      );
    }

    testWidgets('gives up with a message when the harness never opens', (
      tester,
    ) async {
      final app = _app(launch: 'starting');
      addTearDown(app.dispose);
      String? problem;
      unawaited(
        deliverAttachedTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          files: [_file('shot.png')],
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      await tester.pump();
      expect(problem, contains('did not open in time'));
    });
  });

  group('deliverTask', () {
    // A terminal refuses a message that names no engine, and would run one that names `terminal` (#6067).
    for (final (what, before, named) in [
      ('its agent', 'claude', 'claude'),
      ('none where the agent is not known', null, null),
      ('none where the agent has ended already', 'terminal', null),
    ]) {
      testWidgets('names $what, whatever its pane has become', (tester) async {
        final app = _app(engine: before);
        addTearDown(app.dispose);
        final messages = <Map<String, dynamic>>[];
        app.adoptSessionForTest(
          TerminalSession(
              machineId: 'box',
              agentId: 'a1',
              agentName: 'Weather',
              engineId: before,
              send: (type, payload) async {
                if (type == 'message') messages.add(payload);
                return true;
              },
              sendBinary: (_) async => true,
            )
            ..status = TerminalSessionStatus.controlling
            ..streamId = 's1',
        );
        unawaited(
          deliverTask(app, machineId: 'box', agentId: 'a1', task: 'Look'),
        );
        await _runs(app, 'terminal');
        await tester.pump(
          kAttachedTaskSettle + const Duration(milliseconds: 10),
        );
        await tester.pump();
        expect(messages.single['content'], 'Look');
        expect(messages.single['engine'], named);
        expect(messages.single.containsKey('engine'), named != null);
      });
    }

    testWidgets('leaves a guest\'s terminal with the guest, and says so', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession()
        ..watching = true
        ..heldBy = const TerminalClientDescriptor(kind: 'guest', name: 'Lan');
      app.adoptSessionForTest(session);
      String? problem;
      unawaited(
        deliverTask(
          app,
          machineId: 'box',
          agentId: 'a1',
          task: 'Look',
        ).then((value) => problem = value),
      );
      await tester.pump(kAttachedTaskOpenTimeout + const Duration(seconds: 1));
      await tester.pump();
      expect(session.calls, isEmpty);
      expect(problem, 'A guest controls the harness. Nothing was sent.');
    });
  });

  test('a machine whose CLI cannot paste files cannot take attachments', () {
    final app = _app(canPasteFiles: false);
    addTearDown(app.dispose);
    expect(canAttachFiles(app, 'box'), isFalse);
    expect(canAttachFiles(app, 'nowhere'), isFalse);
  });
}
