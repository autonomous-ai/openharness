import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'support/engine_input.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
);

class _HeldImage extends DropItemFile {
  _HeldImage() : super.fromData(_png, name: 'fixture.png');
  final reading = Completer<void>();
  final release = Completer<Uint8List>();

  @override
  Stream<Uint8List> openRead([int? start, int? end]) {
    if (!reading.isCompleted) reading.complete();
    return Stream.fromFuture(release.future);
  }
}

void drop(DropTarget target, DropItem file) {
  target.onDragDone!(
    DropDoneDetails(
      files: [file],
      localPosition: const Offset(20, 20),
      globalPosition: const Offset(20, 20),
    ),
  );
}

/// A dropped file's path as this computer writes one: a real file's name is read from its path by the system's separator,
/// whatever name it is given, so '/work/one.txt' on Windows would be named by its whole path.
String _onThisComputer(String name) =>
    Platform.isWindows ? 'C:\\work\\$name' : '/work/$name';

DropItemFile _file(String path) => DropItemFile.fromData(
  utf8.encode('longer than the head that is read'),
  name: path.split('/').last,
  path: path,
);

/// A session whose computer takes every file it is sent: its path is in the box then.
class _TakesFiles extends TerminalSession {
  _TakesFiles(this.binaries)
    : super(
        machineId: 'm',
        agentId: 'a0',
        agentName: 'Session a0',
        engineId: 'claude',
        send: (_, _) async => true,
        sendBinary: (frame) async {
          binaries.add(frame);
          return true;
        },
      ) {
    status = TerminalSessionStatus.controlling;
    streamId = 'stream-a0';
  }

  final List<TerminalBinaryFrame> binaries;

  @override
  Future<bool> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    binaries.add(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.pasteFile,
        streamId: 'stream-a0',
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode(filename)),
        compressed: false,
      ),
    );
    return true;
  }
}

/// A pane on this computer whose paste is still being read.
class _LatePaste {
  _LatePaste._(this.app, this._target);

  static Future<_LatePaste> mounted(WidgetTester tester) async {
    final app = createApp(connected: true);
    app.machineStates['m']!.localOnly = true;
    final pane = _LatePaste._(app, tester.widget<DropTarget>);
    final id = app.adoptSessionForTest(pane.session).id;
    await mount(tester, app);
    pane._drop = find.byKey(ValueKey('pane-file-drop-$id'));
    unawaited(
      pane.session.readPaste(
        refused: () {},
        kept: () {},
        read: () => pane.read.future,
        deliver: (text) {
          unawaited(pane.session.pasteText(text! as String));
          return true;
        },
        unread: (_, _) {},
      ),
    );
    return pane;
  }

  final AppNotifier app;
  final DropTarget Function(Finder) _target;
  late final Finder _drop;
  final read = Completer<String?>();
  var left = '';
  late final session =
      TerminalSession(
          machineId: 'm',
          agentId: 'a0',
          agentName: 'a0',
          engineId: 'codex',
          send: (_, _) async => true,
          sendBinary: (frame) async {
            left += utf8.decode(frame.bytes);
            return true;
          },
        )
        ..status = TerminalSessionStatus.controlling
        ..streamId = 'stream-a0';

  void dropAll(List<DropItem> files) => _target(_drop).onDragDone!(
    DropDoneDetails(
      files: files,
      localPosition: const Offset(20, 20),
      globalPosition: const Offset(20, 20),
    ),
  );

  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }
}

void main() {
  const clipboard = MethodChannel('harness/clipboard_image');

  testWidgets('one image drop reaches only the visible pane across tabs', (
    tester,
  ) async {
    var writes = 0;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(clipboard, (
      _,
    ) async {
      writes++;
      return true;
    });
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        clipboard,
        null,
      ),
    );
    final app = createApp(connected: true);
    app.machineStates['m']!.localOnly = true;
    final firstInput = <TerminalBinaryFrame>[];
    final secondInput = <TerminalBinaryFrame>[];
    final first = app.adoptSessionForTest(terminal('a0', firstInput));
    await mount(tester, app);
    app.newSwarm(name: 'Second');
    final second = app.adoptSessionForTest(terminal('a1', secondInput));
    await tester.pump(const Duration(milliseconds: 100));
    final targets = tester
        .widgetList<DropTarget>(find.byType(DropTarget, skipOffstage: false))
        .toList();
    expect(targets, hasLength(2));
    expect(targets.where((target) => target.enable), hasLength(1));
    // Also exercise a callback queued before its tab became hidden.
    for (final target in targets) {
      drop(target, DropItemFile.fromData(_png, name: 'fixture.png'));
    }
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(writes, 1);
    expect(firstInput, isEmpty);
    expect(secondInput, hasLength(1));
    expect(app.focusedPane, same(second));
    app.selectSwarm(app.swarms.first.id);
    await tester.pump();
    expect(
      tester
          .widget<DropTarget>(
            find.byKey(ValueKey('pane-file-drop-${first.id}')),
          )
          .enable,
      isTrue,
    );
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  for (final change in ['tab', 'stream', 'readonly']) {
    testWidgets('an image still being read cannot cross a $change change', (
      tester,
    ) async {
      var writes = 0;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        clipboard,
        (_) async {
          writes++;
          return true;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          clipboard,
          null,
        ),
      );
      final app = createApp(connected: true);
      app.machineStates['m']!.localOnly = true;
      final input = <TerminalBinaryFrame>[];
      final session = terminal('a0', input);
      final pane = app.adoptSessionForTest(session);
      await mount(tester, app);
      final target = tester.widget<DropTarget>(
        find.byKey(ValueKey('pane-file-drop-${pane.id}')),
      );
      final file = _HeldImage();
      drop(target, file);
      await tester.pump();
      expect(file.reading.isCompleted, isTrue);
      switch (change) {
        case 'tab':
          app.newSwarm(name: 'Different work');
        case 'stream':
          session.streamId = 'replacement';
        case 'readonly':
          session.watching = true;
      }
      await tester.pump();
      file.release.complete(_png);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 100));
      expect(writes, 0);
      expect(input, isEmpty);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    });
  }

  for (final (name, files, last) in [
    (
      'files go',
      ['/work/one.txt', '/work/two.txt'],
      '/work/one.txt /work/two.txt ',
    ),
    ('a picture goes', [null], '\x16'),
  ]) {
    testWidgets(
      'dropped $name between the words around them, late paste or not',
      (tester) async {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          clipboard,
          (_) async => true,
        );
        addTearDown(
          () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            clipboard,
            null,
          ),
        );
        final pane = await _LatePaste.mounted(tester);
        pane.session.terminal.textInput('see ');
        pane.dropAll([
          for (final path in files)
            path == null
                ? DropItemFile.fromData(_png, name: 'fixture.png')
                : _file(path),
        ]);
        await tester.pump(const Duration(milliseconds: 100));
        pane.session.terminal.textInput(' now');
        pane.session.terminal.textInput('\r');
        await tester.pump(const Duration(milliseconds: 20));
        expect(pane.left, isEmpty);
        pane.read.complete('late ');
        for (var turn = 0; turn < 5; turn++) {
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(pane.left, 'late see $last now\r');
        await pane.close(tester);
      },
      variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    );
  }

  for (final (files, words) in [
    (['one.txt'], 'Could not attach one.txt. Drop it again.'),
    (['one.txt', 'two.txt'], 'Could not attach 2 files. Drop them again.'),
  ]) {
    testWidgets('${files.length} dropped behind a line that did not go: said', (
      tester,
    ) async {
      final pane = await _LatePaste.mounted(tester);
      pane.session.terminal.textInput('see');
      pane.session.terminal.textInput('\r');
      pane.dropAll([for (final name in files) _file(_onThisComputer(name))]);
      await tester.pump(const Duration(milliseconds: 20));
      pane.read.completeError(PlatformException(code: 'late'));
      await tester.pump(const Duration(milliseconds: 20));
      await tester.pump(const Duration(milliseconds: 20));
      expect(pane.left, 'see');
      expect(find.text(words), findsOneWidget);
      await pane.close(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  }

  // What is dropped on a pane is put there by the app, not typed by a person: on a computer that reads the marks, the
  // app's message goes in with it (#6217). On one that doesn't, all goes as today: no mark, no `put`, no `marksPuts`.
  for (final marks in [true, false]) {
    testWidgets(
      marks
          ? 'a picture or file dropped on a pane is the app\'s put, local or remote'
          : 'a picture or file dropped on a pane of a computer that reads no marks goes as today',
      (tester) async {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          clipboard,
          (_) async => true,
        );
        addTearDown(
          () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            clipboard,
            null,
          ),
        );
        final app = createApp(connected: true);
        final machine = app.machineStates['m']!
          ..marksPutsAvailable = marks
          ..terminalImagePasteAvailable = true
          ..terminalPasteFileAvailable = true;
        final binaries = <TerminalBinaryFrame>[];
        final begins = <Map<String, dynamic>>[];
        final messages = <Map<String, dynamic>>[];
        late final TerminalSession session;
        session =
            TerminalSession(
                machineId: 'm',
                agentId: 'a0',
                agentName: 'Session a0',
                engineId: 'codex',
                send: (type, payload) async {
                  if (type == 'message') messages.add(Map.of(payload));
                  if (type == 'terminal_chunked_upload_begin') {
                    begins.add(Map.of(payload));
                    // Only the announcement matters here.
                    scheduleMicrotask(
                      () => session.handleFrame(
                        'terminal_chunked_upload_begin_result',
                        {'streamId': payload['streamId'], 'accepted': false},
                      ),
                    );
                  }
                  return true;
                },
                sendBinary: (frame) async {
                  binaries.add(frame);
                  return true;
                },
              )
              ..status = TerminalSessionStatus.controlling
              ..streamId = 'stream-a0';
        final pane = app.adoptSessionForTest(session);
        await mount(tester, app);
        DropTarget target() => tester.widget<DropTarget>(
          find.byKey(ValueKey('pane-file-drop-${pane.id}')),
        );
        Future<void> dropped(DropItem item) async {
          drop(target(), item);
          await tester.pump(const Duration(milliseconds: 100));
          await tester.pump(const Duration(milliseconds: 100));
        }

        final picture = DropItemFile.fromData(_png, name: 'fixture.png');
        final file = DropItemFile.fromData(
          // Longer than the 16 bytes read to tell a picture.
          utf8.encode('notes for the release'),
          name: 'notes.md',
          path: '/work/notes.md',
        );

        machine.localOnly = true;
        await dropped(picture);
        await dropped(file);
        expect(
          [for (final f in binaries) (f.kind, utf8.decode(f.bytes))],
          [
            // Ctrl+V, for the engine to read the picture off this computer's clipboard.
            (
              marks ? TerminalBinaryKind.appInput : TerminalBinaryKind.input,
              '\x16',
            ),
            (
              marks ? TerminalBinaryKind.appPaste : TerminalBinaryKind.paste,
              '/work/notes.md',
            ),
            (
              marks ? TerminalBinaryKind.appPaste : TerminalBinaryKind.paste,
              ' ',
            ),
          ],
        );

        machine.localOnly = false;
        await dropped(picture);
        await dropped(file);
        expect(
          [for (final begin in begins) (begin['uploadKind'], begin['put'])],
          [('image', marks ? 'app' : null), ('file', marks ? 'app' : null)],
        );
        expect(
          begins.where((begin) => begin.containsKey('put')),
          hasLength(marks ? 2 : 0),
        );
        // The file the computer refused has no path in the box to stand apart from.
        expect(
          binaries.where((f) => f.kind == TerminalBinaryKind.appPaste),
          hasLength(marks ? 2 : 0),
        );
        await session.sendComposerText('look at this');
        await tester.pump();
        expect(messages.single.containsKey('marksPuts'), marks);
        await tester.pumpWidget(const SizedBox());
        app.dispose();
      },
    );
  }

  // A dropped file's path stands apart from what comes after it, as New Agent's files do: else the agent reads the
  // message's first word as part of the path ('list.txtlook at this').
  testWidgets("a dropped file's path is followed by a space, local or remote", (
    tester,
  ) async {
    final app = createApp(connected: true);
    final machine = app.machineStates['m']!
      ..marksPutsAvailable = true
      ..terminalPasteFileAvailable = true;
    final binaries = <TerminalBinaryFrame>[];
    final pane = app.adoptSessionForTest(_TakesFiles(binaries));
    await mount(tester, app);
    Future<void> dropped(List<DropItem> items) async {
      tester
          .widget<DropTarget>(find.byKey(ValueKey('pane-file-drop-${pane.id}')))
          .onDragDone!(
        DropDoneDetails(
          files: items,
          localPosition: const Offset(20, 20),
          globalPosition: const Offset(20, 20),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 100));
    }

    List<(TerminalBinaryKind, String)> puts() => [
      for (final f in binaries) (f.kind, utf8.decode(f.bytes)),
    ];

    machine.localOnly = true;
    final one = _onThisComputer('one.txt'), two = _onThisComputer('two.txt');
    await dropped([_file(one), _file(two)]);
    expect(puts(), [
      (TerminalBinaryKind.appPaste, one),
      (TerminalBinaryKind.appPaste, ' '),
      (TerminalBinaryKind.appPaste, two),
      (TerminalBinaryKind.appPaste, ' '),
    ]);

    binaries.clear();
    machine.localOnly = false;
    await dropped([_file(_onThisComputer('list.txt'))]);
    expect(puts(), [
      (TerminalBinaryKind.pasteFile, 'list.txt'),
      (TerminalBinaryKind.appPaste, ' '),
    ]);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  // The design of #6321: a file dropped while a Return is held for a letter on its way waits
  // behind it, as a paste does; the letter comes after both.
  testWidgets(
    'a Return held for a letter on its way goes before a dropped file',
    (tester) async {
      final app = createApp(connected: true);
      app.machineStates['m']!
        ..marksPutsAvailable = true
        ..terminalPasteFileAvailable = true;
      final binaries = <TerminalBinaryFrame>[];
      final pane = app.adoptSessionForTest(_TakesFiles(binaries));
      await mount(tester, app);
      await tester.tap(find.byType(TerminalView));
      await tester.pump(const Duration(milliseconds: 400));
      final platform = EngineInput(tester, 'macos', oneKeyAtATime: false);
      expect(
        await platform.press(LogicalKeyboardKey.keyA, character: 'a'),
        isFalse,
        reason: 'the input method types it',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      expect(binaries, isEmpty, reason: 'held for the letter');
      final one = _onThisComputer('one.txt');
      tester
          .widget<DropTarget>(find.byKey(ValueKey('pane-file-drop-${pane.id}')))
          .onDragDone!(
        DropDoneDetails(
          files: [_file(one)],
          localPosition: const Offset(20, 20),
          globalPosition: const Offset(20, 20),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 100));
      await platform.run();
      await tester.pump();
      expect(
        [for (final f in binaries) (f.kind, utf8.decode(f.bytes))],
        [
          (TerminalBinaryKind.input, '\r'),
          (TerminalBinaryKind.pasteFile, 'one.txt'),
          (TerminalBinaryKind.appPaste, ' '),
          (TerminalBinaryKind.input, 'a'),
        ],
      );
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets('zoomed-out panes do not register drop handlers', (tester) async {
    final app = createApp(connected: true);
    app.adoptSessionForTest(terminal('a0', []));
    app.adoptSessionForTest(terminal('a1', []));
    app.toggleZoomPane();
    await mount(tester, app);
    expect(
      tester
          .widgetList<DropTarget>(find.byType(DropTarget, skipOffstage: false))
          .where((target) => target.enable),
      hasLength(1),
    );
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
}
