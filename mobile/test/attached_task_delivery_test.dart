import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/attached_task_delivery.dart';
import 'package:harness_mobile/state/harness_attachments.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'viewer_app_fixture.dart';

// The desktop's `test/harness_attachments_test.dart`, carried with the code it tests
// (`state/attached_task_delivery.dart`): the same waits and the same order on the phone.

HarnessAttachment _file(String name, [int size = 4]) =>
    HarnessAttachment(name, Uint8List(size));

const _codexComposer =
    '\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\r\n'
    '\r\n  GPT-6-Astra · /tmp/work\r\n  ? for shortcuts';

/// Records what a harness's terminal was handed, in order.
class _RecordingSession extends TerminalSession {
  _RecordingSession()
    : super(
        machineId: 'box',
        agentId: 'a1',
        agentName: 'Weather',
        engineId: 'claude',
        send: (_, _) async => true,
        sendBinary: (_) async => true,
      ) {
    status = TerminalSessionStatus.controlling;
    streamId = 's1';
  }

  final calls = <String>[];

  @override
  Future<UploadEnd> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    calls.add('file:$filename');
    return UploadEnd.pasted;
  }

  @override
  Future<bool> pasteText(String text) async {
    calls.add('paste:$text');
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
  Future<void> reopen({bool force = false}) async {
    calls.add('reopen:$force');
    watching = false;
    notifyListeners();
  }
}

/// A harness's terminal on a computer that reads the app's marks (#6217): each file is recorded with whether it is the
/// app's put, and every other frame goes out as the session sends it.
class _MarkingSession extends TerminalSession {
  _MarkingSession(this.calls)
    : super(
        machineId: 'box',
        agentId: 'a1',
        agentName: 'Weather',
        engineId: 'claude',
        send: (type, payload) async {
          if (type == 'message') {
            calls.add('message:${payload['content']}:${payload['marksPuts']}');
          }
          return true;
        },
        sendBinary: (frame) async {
          calls.add('${frame.kind.name}:${utf8.decode(frame.bytes)}');
          return true;
        },
        marksPutsAvailable: () => true,
      ) {
    status = TerminalSessionStatus.controlling;
    streamId = 's1';
  }

  final List<String> calls;

  @override
  Future<UploadEnd> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    calls.add('file:$filename${app ? ':app' : ''}');
    return UploadEnd.pasted;
  }
}

AppNotifier _app({
  String launch = 'ready',
  bool canPasteFiles = true,
  String? engine,
}) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
  );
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
      expect(files.files.last.bytes.length, 8);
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

    test("New Agent with files: each space is the app's paste, the task carries marksPuts", () async {
      final app = _app();
      addTearDown(app.dispose);
      final calls = <String>[];
      final session = _MarkingSession(calls);
      app.adoptSessionForTest(session);
      final problem = await deliverAttachedTask(
        app,
        machineId: 'box',
        agentId: 'a1',
        files: [_file('shot.png'), _file('notes.md')],
        task: 'Summarise these',
      );
      expect(problem, isNull);
      expect(calls, [
        'file:shot.png:app',
        '${TerminalBinaryKind.appPaste.name}: ',
        'file:notes.md:app',
        '${TerminalBinaryKind.appPaste.name}: ',
        'message:Summarise these:true',
      ]);
    });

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

    // The harness opened; a guest of a write-shared harness drives it, and only Take control
    // takes from one (#5035). Saying it "did not open in time" would send the person looking
    // for a fault that is not there.
    testWidgets('says a guest holds the terminal when the wait ends', (
      tester,
    ) async {
      final app = _app();
      addTearDown(app.dispose);
      final session = _RecordingSession()
        ..watching = true
        ..heldBy = const TerminalClientDescriptor(kind: 'guest', name: 'Dana');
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
      await tester.pump();
      expect(session.calls, isEmpty);
      expect(
        problem,
        'A guest controls the harness. Attach the files in its pane.',
      );
    });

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

  // A real session on a machine that answers a polite open as a watcher (`noTakeover`): the take
  // is the open the daemon gets, not a fake's word for it.
  group('Start with files on a terminal another app holds', () {
    const desktop = {'kind': 'desktop', 'name': 'Studio'};
    const guest = {'kind': 'guest', 'name': 'Dana'};

    List<Map<String, dynamic>> opens(ViewerRig rig) => rig.conn('m').opens;

    List<Map<String, dynamic>> framesOf(ViewerRig rig, String type) => [
      for (final (sent, payload) in rig.conn('m').frames)
        if (sent == type) payload,
    ];

    /// Real time passing until [done], in small steps: the delivery waits out its settle
    /// ([kAttachedTaskSettle]) on a real timer before it hands anything over.
    Future<void> until(bool Function() done) async {
      for (var i = 0; i < 500 && !done(); i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
      expect(done(), isTrue, reason: 'never got there');
    }

    /// The phone's live terminal, taken by the desktop.
    Future<TerminalSession> takenByDesktop(ViewerRig rig) async {
      final session = await openAgent(rig, 'm', 'a');
      await push(rig, 'm', 'terminal_closed', {
        'streamId': session.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': desktop,
      });
      await settle();
      expect(session.status, TerminalSessionStatus.takenOver);
      return session;
    }

    /// Start with files, handing `a` one file. The pane is closed at the end, which ends a
    /// delivery still waiting.
    void startWithFiles(ViewerRig rig) {
      unawaited(
        deliverAttachedTask(
          rig.app,
          machineId: 'm',
          agentId: 'a',
          files: [_file('shot.png')],
          task: 'Look',
        ),
      );
      addTearDown(() async {
        final pane = rig.app.paneOfAgent('m', 'a');
        if (pane != null) await rig.app.closePane(pane.id);
      });
    }

    test('a watched terminal is asked for with a takeover', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      final session = await takenByDesktop(rig);
      // The machine coming back shows the agent without claiming it: the phone watches.
      await rig.app.selectAgent('m', 'a', intent: AttachIntent.automatic);
      await settle();
      await push(rig, 'm', 'terminal_ready', {
        'requestId': opens(rig).last['requestId'],
        'agentId': 'a',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': newStreamId(),
        'readOnly': true,
        'heldBy': desktop,
      });
      expect(session.watching, isTrue);
      final before = opens(rig).length;

      startWithFiles(rig);
      await settle();

      expect(opens(rig), hasLength(before + 1));
      expect(opens(rig).last.containsKey('takeover'), isFalse);
      final streamId = await answerOpen(rig, session);
      expect(session.acceptsInput, isTrue);

      // The machine takes the file, then the task.
      await until(
        () => framesOf(rig, 'terminal_chunked_upload_begin').isNotEmpty,
      );
      expect(framesOf(rig, 'terminal_chunked_upload_begin').single, {
        'streamId': streamId,
        'uploadKind': 'file',
        'totalBytes': 4,
        'filename': 'shot.png',
      });
      await push(rig, 'm', 'terminal_chunked_upload_begin_result', {
        'streamId': streamId,
        'accepted': true,
      });
      await until(() => rig.conn('m').binaries.isNotEmpty);
      await push(rig, 'm', 'terminal_chunked_upload_progress', {
        'streamId': streamId,
        'bytesWritten': 4,
        'totalBytes': 4,
      });
      await push(rig, 'm', 'terminal_paste_file_result', {
        'streamId': streamId,
      });
      await until(() => framesOf(rig, 'message').isNotEmpty);
      expect(framesOf(rig, 'message').single, {
        'content': 'Look',
        'agentId': 'a',
        'engine': 'claude',
        'mode': 'auto',
      });
    });

    test('a terminal taken from the phone is asked for again', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      final session = await takenByDesktop(rig);
      final before = opens(rig).length;

      startWithFiles(rig);
      await settle();

      expect(opens(rig), hasLength(before + 1));
      expect(opens(rig).last.containsKey('takeover'), isFalse);
      await answerOpen(rig, session);
      expect(session.acceptsInput, isTrue);
    });

    test('the take leaves the person on the agent they moved to', () async {
      final rig = await signedInWith({
        'm': ['a', 'b'],
      });
      addTearDown(rig.app.dispose);
      final session = await takenByDesktop(rig);
      await openAgent(rig, 'm', 'b');
      expect(rig.app.focusedPane?.agentId, 'b');

      startWithFiles(rig);
      await settle();

      final takes = [
        for (final open in opens(rig))
          if (open['agentId'] == 'a') open,
      ];
      expect(takes.last.containsKey('takeover'), isFalse);
      expect(session.status, TerminalSessionStatus.opening);
      expect(rig.app.focusedPane?.agentId, 'b');
      expect(rig.app.machineStates['m']?.activeAgentId, 'b');
    });

    // A guest of a write-shared harness is taken from only by Take control (#5035): the files
    // wait, and the timeout tells the person.
    test('a guest keeps the terminal', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      final opening = rig.app.selectAgent(
        'm',
        'a',
        intent: AttachIntent.automatic,
      );
      await settle();
      final session = rig.app.paneOfAgent('m', 'a')!.session!;
      session.reportViewport(80, 24);
      await opening;
      await push(rig, 'm', 'terminal_ready', {
        'requestId': opens(rig).last['requestId'],
        'agentId': 'a',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': newStreamId(),
        'readOnly': true,
        'heldBy': guest,
      });
      expect(session.heldByGuest, isTrue);
      final before = opens(rig).length;

      startWithFiles(rig);
      await settle();

      expect(opens(rig), hasLength(before));
      expect(session.heldByGuest, isTrue);
    });

    // Taken by nobody named, it may be a guest's: Start with files asks politely, and an answer
    // naming the guest leaves them the terminal (#5358).
    Future<void> askedPolitelyThenGuest(
      ViewerRig rig,
      TerminalSession session,
    ) async {
      expect(session.status, TerminalSessionStatus.takenOver);
      expect(session.takenOverBy, isNull);
      final before = opens(rig).length;

      startWithFiles(rig);
      await settle();

      expect(opens(rig), hasLength(before + 1));
      expect(opens(rig).last['takeover'], isFalse);
      await push(rig, 'm', 'terminal_ready', {
        'requestId': opens(rig).last['requestId'],
        'agentId': 'a',
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': newStreamId(),
        'readOnly': true,
        'heldBy': guest,
      });
      await settle();
      expect(opens(rig), hasLength(before + 1));
      expect(session.heldByGuest, isTrue);
    }

    test(
      'a terminal whose polite open was refused is asked for politely',
      () async {
        final rig = await signedInWith({
          'm': ['a'],
        });
        addTearDown(rig.app.dispose);
        final opening = rig.app.selectAgent(
          'm',
          'a',
          intent: AttachIntent.automatic,
        );
        await settle();
        final session = rig.app.paneOfAgent('m', 'a')!.session!;
        session.reportViewport(80, 24);
        await opening;
        await push(rig, 'm', 'terminal_error', {
          'requestId': opens(rig).last['requestId'],
          'code': 'CONTROL_LEASE_HELD',
        });
        await settle();

        await askedPolitelyThenGuest(rig, session);
      },
    );

    test('a terminal taken by nobody named is asked for politely', () async {
      final rig = await signedInWith({
        'm': ['a'],
      });
      addTearDown(rig.app.dispose);
      final session = await openAgent(rig, 'm', 'a');
      await push(rig, 'm', 'terminal_closed', {
        'streamId': session.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
      });
      await settle();

      await askedPolitelyThenGuest(rig, session);
    });
  });

  test('a machine whose CLI cannot paste files cannot take attachments', () {
    final app = _app(canPasteFiles: false);
    addTearDown(app.dispose);
    expect(canAttachFiles(app, 'box'), isFalse);
    expect(canAttachFiles(app, 'nowhere'), isFalse);
  });
}
