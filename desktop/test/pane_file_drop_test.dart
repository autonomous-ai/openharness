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
      '/work/one.txt/work/two.txt',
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
