// What comes after ⌘V while the clipboard's owner is late (#6256). The read is off the main thread, so the app takes
// keys meanwhile: they wait behind the paste, and without it no line is sent.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/clipboard/native_clipboard.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/sent_messages.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'keymap_host_test.dart' show key;
import 'support/late_field_read.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show mount;

final _unread = find.text('Could not read the clipboard. Try Paste again.');
final _notPasted = find.text('Nothing was pasted. Try Paste again.');

class _Sent extends SentMessages {
  _Sent()
    : super(
        answers: (_) => false,
        asking: (_, _) => false,
        readEnd: (_, _) async => null,
      );
  final attached = <bool>[];

  @override
  String begin(
    String machineId,
    String agentId,
    String text, {
    bool attached = false,
  }) {
    this.attached.add(attached);
    return super.begin(machineId, agentId, text, attached: attached);
  }
}

void main() {
  late AppNotifier app;
  late TerminalSession session;

  /// What left for the machine, in its order.
  late List<String> sent;
  late List<Completer<Object?>> reads;

  /// How long the link takes to carry one key or paste.
  var link = Duration.zero;
  var linkUp = true;

  setUp(() {
    sent = [];
    reads = [];
    link = Duration.zero;
    linkUp = true;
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
              if (type != 'message') return true;
              if (linkUp) sent.add('message ${payload['content']}');
              return linkUp;
            },
            sendBinary: (frame) async {
              final paste = frame.kind == TerminalBinaryKind.paste;
              final bytes = utf8.decode(frame.bytes);
              if (!paste && sent.isNotEmpty && sent.last.startsWith('keys ')) {
                sent.last += bytes;
              } else {
                sent.add('${paste ? 'paste' : 'keys'} $bytes');
              }
              if (link > Duration.zero) await Future<void>.delayed(link);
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

  for (final ms in [0, 20]) {
    pane('a second paste stays behind single keys, on a link of $ms ms', (
      tester,
    ) async {
      link = Duration(milliseconds: ms);
      await paste(tester);
      for (final letter in ['a', 'b', 'c']) {
        session.terminal.textInput(letter);
      }
      await paste(tester);
      reads.last.complete({'text': 'one'});
      await tester.pump();
      // The owner has answered, so this read is quick.
      reads.last.complete({'text': 'two'});
      await tester.pump();
      await enter(tester);
      for (var turn = 0; turn < 10; turn++) {
        await wait(tester);
      }
      expect(sent, ['paste one', 'keys abc', 'paste two', 'keys \r']);
    });

    pane('a message stays before a second paste, on a link of $ms ms', (
      tester,
    ) async {
      link = Duration(milliseconds: ms);
      await paste(tester);
      session.terminal.textInput('a');
      final message = session.sendComposerText('hello');
      await paste(tester);
      reads.last.complete({'text': 'one'});
      await tester.pump();
      reads.last.complete({'text': 'two'});
      for (var turn = 0; turn < 10; turn++) {
        await wait(tester);
      }
      expect(await message, isTrue);
      expect(sent, ['paste one', 'keys a', 'message hello', 'paste two']);
    });
  }

  // Any mix of keys, Enter, messages and pastes, on any link and any clipboard, leaves in the order it was made.
  for (var seed = 0; seed < 40; seed++) {
    pane('mix $seed leaves in its order', (tester) async {
      final random = Random(seed);
      link = Duration(milliseconds: const [0, 1, 3, 20][random.nextInt(4)]);
      final made = StringBuffer();
      final messages = <Future<bool>>[];
      var pastes = 0, answered = 0;
      Future<void> answerOne() async {
        if (answered == reads.length) return;
        reads[answered++].complete({'text': '<paste>'});
        await tester.pump();
      }

      for (var step = 0; step < 14; step++) {
        switch (random.nextInt(6)) {
          case 0:
            // A held chord is one paste: something is between any two.
            session.terminal.textInput('v');
            made.write('v<paste>');
            pastes++;
            await paste(tester);
          case 1:
            made.write('\r');
            await enter(tester);
          case 2:
            made.write('<message $step>');
            messages.add(session.sendComposerText('$step'));
          default:
            made.write('$step ');
            session.terminal.textInput('$step ');
        }
        if (random.nextInt(4) == 0) await answerOne();
        if (random.nextInt(3) == 0) await wait(tester, random.nextInt(8));
      }
      for (var turn = 0; turn < 60; turn++) {
        await answerOne();
        await wait(tester, random.nextInt(30));
      }
      expect(answered, pastes);
      expect(await Future.wait(messages), everyElement(isTrue));
      final left = [
        for (final one in sent)
          one.startsWith('keys ')
              ? one.substring(5)
              : one.startsWith('paste ')
              ? one.substring(6)
              : '<$one>',
      ].join();
      expect(left, made.toString());
    });
  }

  pane('a message behind two pastes goes after both', (tester) async {
    await paste(tester);
    session.terminal.textInput('a');
    await paste(tester);
    final message = session.sendComposerText('hello');
    await answer(tester, 'one');
    expect(sent, ['paste one', 'keys a']);
    await answer(tester, 'two');
    expect(await message, isTrue);
    expect(sent, ['paste one', 'keys a', 'paste two', 'message hello']);
  });

  pane('a message is kept when the stream ends before its turn', (
    tester,
  ) async {
    link = const Duration(milliseconds: 50);
    await paste(tester);
    session.terminal.textInput('a');
    final message = session.sendComposerText('hello');
    reads.last.complete({'text': 'late'});
    await tester.pump();
    session.transportLost();
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-a1';
    await wait(tester, 200);
    expect(await message, isFalse);
    expect(sent, isNot(contains('message hello')));
  });

  pane('a message that waited takes the paste with it as attached', (
    tester,
  ) async {
    final box = session.sent = _Sent();
    await paste(tester);
    final message = session.sendComposerText('hello');
    await answer(tester, 'late');
    await message;
    await session.sendComposerText('next');
    expect(box.attached, [true, false]);
  });

  pane('Enter after a late paste is no attachment of the next message', (
    tester,
  ) async {
    final box = session.sent = _Sent();
    await paste(tester);
    await enter(tester);
    await answer(tester, 'late');
    await session.sendComposerText('next');
    expect(box.attached, [false]);
  });

  pane('Enter in the pane behind a message leaves it its paste', (
    tester,
  ) async {
    link = const Duration(milliseconds: 20);
    final box = session.sent = _Sent();
    await paste(tester);
    await answer(tester, 'quick');
    session.terminal.textInput('a');
    final message = session.sendComposerText('hello');
    await enter(tester);
    await wait(tester, 200);
    expect(await message, isTrue);
    expect(box.attached, [true]);
  });

  for (final (name, act, attached) in [
    ('an Enter behind the paste', ['enter'], false),
    ('a paste behind that Enter', ['enter', 'paste'], true),
  ]) {
    pane('a message waiting with $name knows what goes with it', (
      tester,
    ) async {
      final box = session.sent = _Sent();
      await paste(tester);
      for (final step in act) {
        await (step == 'enter' ? enter(tester) : paste(tester));
      }
      final message = session.sendComposerText('hello');
      await answer(tester, 'one');
      if (act.contains('paste')) await answer(tester, 'two');
      expect(await message, isTrue);
      expect(box.attached, [attached]);
    });
  }

  pane('a message that did not go leaves its paste to the next', (
    tester,
  ) async {
    final box = session.sent = _Sent();
    await paste(tester);
    await answer(tester, 'in the prompt');
    // One that waits, and is dropped with a second paste.
    await paste(tester);
    final waiting = session.sendComposerText('hello');
    await giveUp(tester);
    expect(await waiting, isFalse);
    // One that the link refuses.
    linkUp = false;
    expect(await session.sendComposerText('hello'), isFalse);
    linkUp = true;
    expect(await session.sendComposerText('hello'), isTrue);
    expect(box.attached, [true, true, true]);
  });

  pane('a message dropped with its paste leaves nothing to the next', (
    tester,
  ) async {
    final box = session.sent = _Sent();
    await paste(tester);
    final waiting = session.sendComposerText('hello');
    await key(tester, LogicalKeyboardKey.escape);
    expect(await waiting, isFalse);
    await session.sendComposerText('hello');
    expect(box.attached, [true, false]);
  });

  Future<Finder> writeInComposer(WidgetTester tester, String text) async {
    await mount(tester, app, session, composerVisible: true);
    final field = find.descendant(
      of: find.byType(TerminalComposer),
      matching: find.byType(TextField),
    );
    await tester.enterText(field, text);
    return field;
  }

  String textIn(WidgetTester tester, Finder field) =>
      tester.widget<TextField>(field).controller!.text;

  pane('a message leaves the box at Enter, however late it goes', (
    tester,
  ) async {
    session.sent = _Sent();
    await paste(tester);
    final field = await writeInComposer(tester, 'fix it');
    await enter(tester);
    expect(textIn(tester, field), isEmpty);
    await tester.enterText(field, 'and test');
    await answer(tester, 'late');
    expect(sent, ['paste late', 'message fix it']);
    expect(textIn(tester, field), 'and test');
    await enter(tester);
    await wait(tester);
    expect(sent.last, 'message and test');
  });

  pane('a message is back in its box when the paste is given up on', (
    tester,
  ) async {
    session.sent = _Sent();
    await paste(tester);
    final field = await writeInComposer(tester, 'fix it');
    await enter(tester);
    await giveUp(tester);
    expect(sent, isEmpty);
    expect(textIn(tester, field), 'fix it');
  });

  pane('a message is kept when the pane catches up before its turn', (
    tester,
  ) async {
    link = const Duration(milliseconds: 50);
    await paste(tester);
    session.terminal.textInput('a');
    final message = session.sendComposerText('hello');
    reads.last.complete({'text': 'late'});
    await tester.pump();
    session.status = TerminalSessionStatus.resyncing;
    await wait(tester, 200);
    expect(await message, isFalse);
    expect(sent, isNot(contains('message hello')));
  });

  pane('a read that breaks lets nothing wait for ever', (tester) async {
    final read = Completer<String?>();
    final pasted = expectLater(
      session.readPaste(
        read: () => read.future,
        deliver: (_) => true,
        unread: (_) {},
      ),
      throwsStateError,
    );
    final message = session.sendComposerText('hello');
    read.completeError(StateError('broken'));
    expect(await message, isFalse);
    await pasted;
    session.terminal.textInput('a');
    await wait(tester);
    expect(sent, ['keys a']);
  });

  pane('a pane that turned read-only gets nothing of it', (tester) async {
    await paste(tester);
    session.terminal.textInput('word');
    await enter(tester);
    await mount(tester, app, session, readOnly: true);
    await answer(tester, 'late');
    expect(sent, isEmpty);
    expect(_notPasted, findsNothing);
  });

  pane('a paste lost to a pane that catches up says so', (tester) async {
    await paste(tester);
    session.terminal.textInput('word');
    session.status = TerminalSessionStatus.resyncing;
    await answer(tester, 'late');
    expect(sent, isEmpty);
    expect(_notPasted, findsOneWidget);
  });

  pane('a paste given up on while the pane catches up says so', (tester) async {
    await paste(tester);
    session.terminal.textInput('word');
    session.status = TerminalSessionStatus.resyncing;
    await giveUp(tester);
    expect(sent, isEmpty);
    expect(_unread, findsOneWidget);
  });

  testWidgets('a message does not wait for ever on a pane that is gone', (
    tester,
  ) async {
    app = createApp();
    session =
        TerminalSession(
            machineId: 'm',
            agentId: 'a0',
            agentName: 'a0',
            engineId: 'claude',
            send: (_, _) async => true,
            sendBinary: (_) async => true,
          )
          ..status = TerminalSessionStatus.controlling
          ..streamId = 'stream-a0';
    unawaited(
      session.readPaste(
        read: () => Completer<String?>().future,
        deliver: (_) => true,
        unread: (_) {},
      ),
    );
    final message = session.sendComposerText('hello');
    session.dispose();
    expect(await message, isFalse);
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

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

  testWidgets(
    'Enter in the composer waits for its own paste and not for a pane\'s',
    (tester) async {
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
      final pane = NativeClipboard.forPane(NativeClipboard.readText);
      expect(NativeClipboard.reading, isFalse);
      final reading = NativeClipboard.readText();
      // The pane reads a paste of its own at the same time.
      await tester.tap(find.byType(TerminalView));
      await key(tester, LogicalKeyboardKey.keyV, cmd: true);
      expect(reads, hasLength(1));
      await tester.tap(field);
      await key(tester, LogicalKeyboardKey.enter);
      expect(outbound, isEmpty);
      expect(tester.widget<TextField>(field).controller!.text, 'look at ');
      read.complete('late');
      await reading;
      await pane;
      reads.last.complete(null);
      await tester.pump(const Duration(milliseconds: 400));
      await key(tester, LogicalKeyboardKey.enter);
      expect(outbound, ['look at']);
      await tester.pumpWidget(const SizedBox());
      session.dispose();
      app.dispose();
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  for (final platform in [TargetPlatform.macOS, TargetPlatform.linux]) {
    testWidgets('$platform: only a Mac read of files holds Enter back', (
      tester,
    ) async {
      final read = Completer<Object?>();
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      const channel = MethodChannel('harness/clipboard_image');
      messenger.setMockMethodCallHandler(channel, (_) => read.future);
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      final files = NativeClipboard.readFilePaths();
      expect(NativeClipboard.reading, platform == TargetPlatform.macOS);
      read.complete(null);
      await files;
      expect(NativeClipboard.reading, isFalse);
    }, variant: TargetPlatformVariant.only(platform));
  }
}
