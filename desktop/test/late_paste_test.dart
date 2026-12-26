// What comes after ⌘V while the clipboard's owner is late (#6256). The read is off the main thread, so the app takes
// keys meanwhile: they wait behind the paste, and without it no line is sent.
import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/clipboard/native_clipboard.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';

import 'keymap_host_test.dart' show key;
import 'support/late_field_read.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show mount;

final _unread = find.text('Could not read the clipboard. Try Paste again.');

void main() {
  late AppNotifier app;
  late TerminalSession session;

  /// What left for the machine, in its order.
  late List<String> sent;
  late List<Completer<Object?>> reads;

  setUp(() {
    sent = [];
    reads = [];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) {
          if (call.method != 'Clipboard.getData') return null;
          reads.add(Completer());
          return reads.last.future;
        });
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null);
  });

  void pane(
    String description,
    Future<void> Function(WidgetTester tester) body, {
    TargetPlatform platform = TargetPlatform.macOS,
  }) => testWidgets(description, (tester) async {
    // Made in here: its sends run on the test's clock.
    app = createApp();
    app.stateOf('m')!.terminalPasteRawAvailable = true;
    session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a0',
            agentName: 'a0',
            engineId: 'claude',
            send: (type, payload) async {
              if (type == 'message') sent.add('message ${payload['content']}');
              return true;
            },
            sendBinary: (frame) async {
              final paste = frame.kind == TerminalBinaryKind.paste;
              final bytes = utf8.decode(frame.bytes);
              if (!paste && sent.isNotEmpty && sent.last.startsWith('keys ')) {
                sent.last += bytes;
              } else {
                sent.add('${paste ? 'paste' : 'keys'} $bytes');
              }
              return true;
            },
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-a0';
    await mount(tester, app, session);
    await body(tester);
    await tester.pumpWidget(const SizedBox());
    session.dispose();
    app.dispose();
  }, variant: TargetPlatformVariant.only(platform));

  Future<void> paste(WidgetTester tester) => key(
    tester,
    LogicalKeyboardKey.keyV,
    cmd: debugDefaultTargetPlatformOverride == TargetPlatform.macOS,
    ctrl: debugDefaultTargetPlatformOverride != TargetPlatform.macOS,
    shift: debugDefaultTargetPlatformOverride == TargetPlatform.linux,
  );
  Future<void> enter(WidgetTester tester) =>
      key(tester, LogicalKeyboardKey.enter);
  Future<void> wait(WidgetTester tester, [int ms = 20]) =>
      tester.pump(Duration(milliseconds: ms));
  Future<void> answer(WidgetTester tester, String? text) async {
    reads.last.complete(text == null ? null : {'text': text});
    await wait(tester);
  }

  Future<void> giveUp(WidgetTester tester) async {
    reads.last.completeError(PlatformException(code: NativeClipboard.timedOut));
    await wait(tester);
  }

  pane('a word and Enter go after a paste that is answered at 1 s', (
    tester,
  ) async {
    await paste(tester);
    session.terminal.textInput(' word');
    await enter(tester);
    await wait(tester, 1000);
    expect(sent, isEmpty);
    await answer(tester, 'late');
    expect(sent, ['paste late', 'keys  word\r']);
    session.terminal.textInput('next');
    await wait(tester);
    expect(sent.last, 'keys  word\rnext');
  });

  pane('an older machine gets them in the same order', (tester) async {
    app.stateOf('m')!.terminalPasteRawAvailable = false;
    await paste(tester);
    session.terminal.textInput(' word');
    await enter(tester);
    await answer(tester, 'late');
    expect(sent, ['keys late word\r']);
  });

  pane('a paste given up on lets the word go, and nothing from Enter on', (
    tester,
  ) async {
    await paste(tester);
    session.terminal.textInput(' word');
    await enter(tester);
    session.terminal.textInput('more');
    await wait(tester, 2000);
    expect(sent, isEmpty);
    await giveUp(tester);
    expect(sent, ['keys  word']);
    expect(_unread, findsOneWidget);
    await enter(tester);
    await wait(tester);
    expect(sent, ['keys  word\r']);
  });

  for (final (name, data) in const [
    ('Ctrl-J', '\n'),
    ('Ctrl-D', '\x04'),
    ('Ctrl-O', '\x0f'),
    // Codex sends a message on it.
    ('Tab', '\t'),
  ]) {
    pane('$name does not go without its paste either', (tester) async {
      await paste(tester);
      session.terminal.textInput('word');
      session.terminal.textInput(data);
      session.terminal.textInput('more');
      await giveUp(tester);
      expect(sent, ['keys word']);
    });
  }

  for (final (name, press, data) in [
    (
      'Ctrl-C',
      (WidgetTester tester) => key(tester, LogicalKeyboardKey.keyC, ctrl: true),
      '\x03',
    ),
    (
      'Esc',
      (WidgetTester tester) => key(tester, LogicalKeyboardKey.escape),
      '\x1b',
    ),
  ]) {
    for (final late in ['answered', 'given up on']) {
      pane('$name goes at once and drops a paste later $late', (tester) async {
        await paste(tester);
        session.terminal.textInput('word');
        await enter(tester);
        await press(tester);
        await wait(tester);
        expect(sent, ['keys word$data']);
        session.terminal.textInput('new');
        await enter(tester);
        await wait(tester);
        expect(sent, ['keys word${data}new\r']);
        late == 'answered'
            ? await answer(tester, 'late')
            : await giveUp(tester);
        expect(sent, ['keys word${data}new\r']);
        expect(_unread, findsNothing);
      });
    }
  }

  pane('after Esc the next paste is its own', (tester) async {
    await paste(tester);
    await key(tester, LogicalKeyboardKey.escape);
    await paste(tester);
    expect(reads, hasLength(2));
    reads.first.complete({'text': 'dropped'});
    await wait(tester);
    session.terminal.textInput('word');
    await answer(tester, 'second');
    expect(sent, ['keys \x1b', 'paste second', 'keys word']);
  });

  pane('a composer message goes after the paste, among the keys', (
    tester,
  ) async {
    await paste(tester);
    session.terminal.textInput('a');
    final message = session.sendComposerText('hello');
    session.terminal.textInput('b');
    await wait(tester);
    expect(sent, isEmpty);
    await answer(tester, 'late');
    expect(await message, isTrue);
    expect(sent, ['paste late', 'keys a', 'message hello', 'keys b']);
  });

  pane('a composer message is kept, not sent, when the paste is given up on', (
    tester,
  ) async {
    await paste(tester);
    final message = session.sendComposerText('hello');
    session.terminal.textInput('b');
    await giveUp(tester);
    expect(await message, isFalse);
    expect(sent, isEmpty);
  });

  pane('a held ⌘V is one paste, and one after a word is its own', (
    tester,
  ) async {
    for (var repeat = 0; repeat < 3; repeat++) {
      await paste(tester);
    }
    session.terminal.textInput(' and ');
    for (var repeat = 0; repeat < 3; repeat++) {
      await paste(tester);
    }
    await enter(tester);
    expect(reads, hasLength(1));
    await answer(tester, 'one');
    expect(sent, ['paste one', 'keys  and ']);
    expect(reads, hasLength(2));
    await answer(tester, 'two');
    expect(sent, ['paste one', 'keys  and ', 'paste two', 'keys \r']);
  });

  pane('a paste given up on takes the one that waited with it', (tester) async {
    await paste(tester);
    session.terminal.textInput('word');
    await paste(tester);
    session.terminal.textInput('more');
    await enter(tester);
    await giveUp(tester);
    expect(reads, hasLength(1));
    expect(sent, ['keys wordmore']);
  });

  pane('an empty clipboard holds nothing back', (tester) async {
    session.engineId = 'terminal';
    await paste(tester);
    session.terminal.textInput('ls');
    await enter(tester);
    await answer(tester, null);
    expect(sent, ['keys ls\r']);
  });

  pane('a quick clipboard: ⌘V and Enter are the paste and the Enter', (
    tester,
  ) async {
    await paste(tester);
    reads.last.complete({'text': 'quick'});
    await tester.idle();
    await enter(tester);
    await wait(tester);
    expect(sent, ['paste quick', 'keys \r']);
  });

  pane('the terminal answers a program while a paste is read', (tester) async {
    TerminalBinaryFrame frame(TerminalBinaryKind kind, int seq, String text) =>
        TerminalBinaryFrame(
          kind: kind,
          streamId: 'stream-a0',
          seq: seq,
          bytes: utf8.encode(text),
          compressed: false,
          cols: 80,
          rows: 24,
        );
    await session.handleBinary(frame(TerminalBinaryKind.keyframe, 0, r'$ '));
    await paste(tester);
    await enter(tester);
    // Asks what terminal this is, as programs do when they start.
    await session.handleBinary(frame(TerminalBinaryKind.output, 1, '\x1b[c'));
    await wait(tester);
    expect(sent.single, startsWith('keys \x1b['));
    expect(sent.single, isNot(contains('\r')));
    await giveUp(tester);
    expect(sent.single, isNot(contains('\r')));
  });

  pane('what waited never reaches the stream that comes next', (tester) async {
    await paste(tester);
    session.terminal.textInput('word');
    await enter(tester);
    final message = session.sendComposerText('hello');
    session.transportLost();
    expect(await message, isFalse);
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-a1';
    session.terminal.textInput('new');
    await answer(tester, 'late');
    expect(sent, ['keys new']);
  });

  for (final platform in [TargetPlatform.linux, TargetPlatform.windows]) {
    pane('$platform reads as before, and nothing waits', (tester) async {
      await paste(tester);
      session.terminal.textInput('word');
      await wait(tester);
      expect(sent, ['keys word']);
      await answer(tester, 'late');
      expect(sent, ['keys word', 'paste late']);
    }, platform: platform);
  }

  testWidgets('Enter in the composer sends nothing while its paste is read', (
    tester,
  ) async {
    final read = lateFieldRead();
    final outbound = <String>[];
    app = createApp();
    session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a0',
            agentName: 'a0',
            engineId: 'claude',
            send: (type, payload) async {
              if (type == 'message') outbound.add('${payload['content']}');
              return true;
            },
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-a0';
    await mount(tester, app, session, composerVisible: true);
    final field = find.descendant(
      of: find.byType(TerminalComposer),
      matching: find.byType(TextField),
    );
    await tester.enterText(field, 'look at ');
    final reading = NativeClipboard.readText();
    await key(tester, LogicalKeyboardKey.enter);
    expect(outbound, isEmpty);
    expect(tester.widget<TextField>(field).controller!.text, 'look at ');
    read.complete('late');
    await reading;
    await key(tester, LogicalKeyboardKey.enter);
    expect(outbound, ['look at']);
    await tester.pumpWidget(const SizedBox());
    session.dispose();
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
}
