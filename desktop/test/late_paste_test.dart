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
import 'support/engine_input.dart';
import 'support/late_field_read.dart';
import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show mount;

final _unread = find.text('Could not read the clipboard. Try Paste again.');
final _lost = find.text(
  'Could not read the clipboard. Some of what you typed was not sent.',
);
final _notPasted = find.text('Nothing was pasted. Try Paste again.');
final _kept = find.text('Not sent: the picture is still on its way.');
// A paste a key dropped: not known yet what it held, or known to be a picture.
final _dropped = find.text('Not pasted. Paste it again.');
final _pictureDropped = find.text('Picture not sent. Paste it again.');

const _pictures = MethodChannel('harness/clipboard_image');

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

  /// The machine's side of a picture's upload: [wire] each way, or no answer at all while it is null.
  Duration? wire;
  String? refusal;
  late List<String> controls;
  var uploading = 0, uploaded = 0;

  Future<void> machineSays(String type, Map<String, dynamic> payload) async {
    final wait = wire, stream = session.streamId;
    if (wait == null) return;
    await Future<void>.delayed(wait);
    await session.handleFrame(type, {'streamId': stream, ...payload});
  }

  void onUpload(String type, Map<String, dynamic> payload) {
    controls.add(type);
    if (type == 'terminal_chunked_upload_cancel') uploading = 0;
    if (type != 'terminal_chunked_upload_begin') return;
    uploading = payload['totalBytes'] as int;
    uploaded = 0;
    unawaited(
      machineSays('terminal_chunked_upload_begin_result', {
        'accepted': refusal == null,
        'reason': ?refusal,
      }),
    );
  }

  Future<void> onChunk(TerminalBinaryFrame frame) async {
    final wait = wire;
    if (wait == null) return;
    uploaded += frame.bytes.length;
    final total = uploading, got = uploaded;
    unawaited(
      machineSays('terminal_chunked_upload_progress', {
        'bytesWritten': got,
        'totalBytes': total,
      }),
    );
    if (got < total) return;
    await Future<void>.delayed(wait);
    // Cancelled on its way.
    if (uploading == 0) return;
    sent.add('picture $total');
    unawaited(
      machineSays('terminal_paste_image_result', {'outcome': 'clipboard'}),
    );
  }

  setUp(() {
    wire = Duration.zero;
    refusal = null;
    controls = [];
    uploading = uploaded = 0;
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
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(_pictures, null);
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
              if (type.startsWith('terminal_chunked_upload')) {
                onUpload(type, payload);
              }
              if (type != 'message') return true;
              if (linkUp) sent.add('message ${payload['content']}');
              return linkUp;
            },
            sendBinary: (frame) async {
              if (frame.kind == TerminalBinaryKind.imagePaste) {
                unawaited(onChunk(frame));
                if (link > Duration.zero) await Future<void>.delayed(link);
                return true;
              }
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

  /// [words] are on the screen, and no other drop's words come behind them once that snackbar is gone: a second one
  /// queues out of sight while the first is shown.
  Future<void> saidOnce(WidgetTester tester, Finder words) async {
    expect(words, findsOneWidget);
    ScaffoldMessenger.of(tester.element(words)).removeCurrentSnackBar();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.textContaining('Paste it again.'), findsNothing);
  }

  Future<void> giveUp(WidgetTester tester) async {
    reads.last.completeError(PlatformException(code: NativeClipboard.timedOut));
    await wait(tester);
  }

  group('keys held for a letter on its way (#6292)', () {
    // Keys that reach the app before their letter's text, as on Linux, with the Mac's chords.
    Future<EngineInput> letterOnItsWay(WidgetTester tester) async {
      await tester.tap(find.byType(TerminalView));
      // Past the tap's wait for a second one.
      await tester.pump(const Duration(milliseconds: 400));
      final platform = EngineInput(tester, 'macos', oneKeyAtATime: false);
      expect(
        await platform.press(LogicalKeyboardKey.keyA, character: 'a'),
        isFalse,
        reason: 'the input method types it',
      );
      return platform;
    }

    pane('a Return held for it goes before a paste pressed after it', (
      tester,
    ) async {
      final platform = await letterOnItsWay(tester);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      expect(sent, isEmpty, reason: 'held for the letter');
      await paste(tester);
      expect(sent, ['keys \r'], reason: 'a paste waits for nothing typed');
      await platform.run();
      await answer(tester, 'late');
      expect(sent, ['keys \r', 'paste late', 'keys a']);
    });

    pane('⌘⌫ goes after it', (tester) async {
      final platform = await letterOnItsWay(tester);
      await key(tester, LogicalKeyboardKey.backspace, cmd: true);
      expect(sent, isEmpty, reason: 'held for the letter');
      await platform.run();
      await wait(tester);
      expect(sent, ['keys a\x15']);
    });
  });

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
    expect(_lost, findsOneWidget);
    expect(_unread, findsNothing);
    await enter(tester);
    await wait(tester);
    expect(sent, ['keys  word\r']);
  });

  pane('a paste given up on after words alone loses none, and says so', (
    tester,
  ) async {
    await paste(tester);
    session.terminal.textInput(' word');
    await giveUp(tester);
    expect(sent, ['keys  word']);
    expect(_unread, findsOneWidget);
    // What is lost at the next one is said too, after it.
    await paste(tester);
    await enter(tester);
    await giveUp(tester);
    await tester.pumpAndSettle();
    expect(_lost, findsNothing);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(_lost, findsOneWidget);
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
        // Told once, the moment the key dropped it, and not as a picture: what it held was not known.
        expect(_pictureDropped, findsNothing);
        await saidOnce(tester, _dropped);
      });
    }

    pane('$name drops a ⌘V pressed again while it is read, and says so once', (
      tester,
    ) async {
      await paste(tester);
      await paste(tester);
      await paste(tester);
      await press(tester);
      await wait(tester);
      expect(sent, ['keys $data']);
      await saidOnce(tester, _dropped);
    });

    pane('$name with no paste waiting says nothing', (tester) async {
      session.terminal.textInput('word');
      await press(tester);
      await wait(tester);
      expect(sent, ['keys word$data']);
      expect(_dropped, findsNothing);
      expect(_pictureDropped, findsNothing);
    });

    pane('$name after a paste went says nothing', (tester) async {
      await paste(tester);
      await answer(tester, 'text');
      await press(tester);
      await wait(tester);
      expect(sent, ['paste text', 'keys $data']);
      expect(_dropped, findsNothing);
    });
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

  /// A pane on another computer, whose agent takes pictures: its clipboard is read once for text or picture.
  void picturePane(
    String description,
    Future<void> Function(WidgetTester tester) body, {
    TargetPlatform platform = TargetPlatform.macOS,
  }) => pane(description, platform: platform, (tester) async {
    app.stateOf('m')!.terminalImagePasteAvailable = true;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(_pictures, (
      _,
    ) {
      reads.add(Completer());
      return reads.last.future;
    });
    await body(tester);
  });
  Future<void> picture(WidgetTester tester, int bytes, {int mark = 1}) async {
    reads.last.complete(Uint8List(bytes)..[0] = mark);
    await tester.pump();
  }

  Future<void> settle(WidgetTester tester, [int turns = 60]) async {
    for (var turn = 0; turn < turns; turn++) {
      await wait(tester);
    }
  }

  for (final (name, bytes, ms) in const [
    ('small', 3, 0),
    ('small', 3, 60),
    ('1 MB', 1 << 20, 20),
    ('3 MB', 3 << 20, 60),
  ]) {
    picturePane('a word and Enter go after a $name picture, $ms ms each way', (
      tester,
    ) async {
      wire = Duration(milliseconds: ms);
      link = Duration(milliseconds: ms ~/ 20);
      await paste(tester);
      session.terminal.textInput('two');
      await enter(tester);
      await wait(tester, 1000);
      await picture(tester, bytes);
      session.terminal.textInput('more');
      await settle(tester, 150);
      expect(sent, ['picture $bytes', 'keys two\rmore']);
    });

    picturePane('a message goes after a $name picture, $ms ms each way', (
      tester,
    ) async {
      final box = session.sent = _Sent();
      wire = Duration(milliseconds: ms);
      link = Duration(milliseconds: ms ~/ 20);
      await paste(tester);
      await picture(tester, bytes);
      final message = session.sendComposerText('hello');
      session.terminal.textInput('b');
      await settle(tester, 150);
      expect(await message, isTrue);
      expect(sent, ['picture $bytes', 'message hello', 'keys b']);
      await session.sendComposerText('next');
      expect(box.attached, [true, false]);
    });
  }

  for (final how in ['refused', 'rejected']) {
    picturePane('a $how picture lets the word go, and nothing from Enter on', (
      tester,
    ) async {
      if (how == 'refused') refusal = 'upload too large';
      await paste(tester);
      session.terminal.textInput('two');
      final message = session.sendComposerText('hello');
      session.terminal.textInput('more');
      if (how == 'rejected') wire = null;
      await picture(tester, 3);
      if (how == 'rejected') {
        await wait(tester, 500);
        expect(sent, isEmpty);
        await session.handleFrame('terminal_error', {
          'streamId': session.streamId,
          'code': 'TERMINAL_CHUNKED_UPLOAD_INVALID',
        });
      }
      await settle(tester, 5);
      expect(sent, ['keys two']);
      expect(await message, isFalse);
      expect(_notPasted, findsOneWidget);
    });
  }

  /// A picture whose upload has run for longer than anything waits behind it.
  Future<void> slowPicture(WidgetTester tester) async {
    wire = null;
    await paste(tester);
    await picture(tester, 3);
    await wait(tester, 5000);
    await wait(tester);
  }

  /// Its machine answers at last.
  Future<void> pictureArrives(WidgetTester tester) async {
    wire = Duration.zero;
    unawaited(
      machineSays('terminal_chunked_upload_begin_result', {'accepted': true}),
    );
    await settle(tester, 5);
  }

  picturePane(
    'words wait 5 s of a slow upload, and Enter until it is through',
    (tester) async {
      wire = null;
      await paste(tester);
      await wait(tester, 1500);
      await picture(tester, 3);
      session.terminal.textInput('two');
      await enter(tester);
      await wait(tester, 4900);
      expect(sent, isEmpty);
      expect(_kept, findsNothing);
      await wait(tester, 100);
      await wait(tester);
      expect(sent, ['keys two']);
      expect(_kept, findsOneWidget);
      await enter(tester);
      session.terminal.textInput('b');
      expect(await session.sendComposerText('hello'), isFalse);
      await wait(tester);
      expect(sent, ['keys twob']);
      expect(_kept, findsOneWidget);
      await pictureArrives(tester);
      await enter(tester);
      await wait(tester);
      expect(sent, ['keys twob', 'picture 3', 'keys \r']);
      expect(_notPasted, findsNothing);
    },
  );

  picturePane('a slow upload with no Enter says nothing', (tester) async {
    wire = null;
    await paste(tester);
    await picture(tester, 3);
    session.terminal.textInput('two');
    await wait(tester, 5000);
    await wait(tester);
    expect(sent, ['keys two']);
    expect(_kept, findsNothing);
    await pictureArrives(tester);
    expect(_notPasted, findsNothing);
  });

  picturePane('a message behind a slow upload is back in its box, not sent', (
    tester,
  ) async {
    wire = null;
    final box = session.sent = _Sent();
    await paste(tester);
    await picture(tester, 3);
    final message = session.sendComposerText('hello');
    await wait(tester, 5000);
    expect(await message, isFalse);
    await tester.pump();
    expect(_kept, findsOneWidget);
    await pictureArrives(tester);
    expect(await session.sendComposerText('hello'), isTrue);
    expect(sent, ['picture 3', 'message hello']);
    expect(box.attached, [true, true]);
  });

  picturePane('text pasted behind a slow upload goes with the words', (
    tester,
  ) async {
    wire = null;
    await paste(tester);
    await picture(tester, 3);
    session.terminal.textInput('a ');
    await paste(tester);
    reads.last.complete('text');
    session.terminal.textInput(' b');
    await enter(tester);
    await wait(tester, 5000);
    await settle(tester, 3);
    expect(sent, ['keys a ', 'paste text', 'keys  b']);
    expect(_kept, findsOneWidget);
    await pictureArrives(tester);
  });

  for (final (name, press, data) in [
    ('Ctrl-C', () => session.terminal.textInput('\x03'), '\x03'),
    ('Esc', () => session.terminal.textInput('\x1b'), '\x1b'),
    ('Cancel', () => unawaited(session.cancelUpload()), ''),
  ]) {
    picturePane('$name ends a slow upload, and Enter goes again', (
      tester,
    ) async {
      await slowPicture(tester);
      session.terminal.textInput('a');
      press();
      await enter(tester);
      await wait(tester);
      expect(sent, ['keys a$data\r']);
      expect(controls.last, 'terminal_chunked_upload_cancel');
      expect(_kept, findsNothing);
      expect(_notPasted, findsNothing);
      // A key's drop is told; the overlay's own Cancel is the person's choice and says nothing.
      expect(_dropped, findsNothing);
      data.isEmpty
          ? expect(_pictureDropped, findsNothing)
          : await saidOnce(tester, _pictureDropped);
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
    picturePane('$name drops a picture on its way, and says so once', (
      tester,
    ) async {
      wire = null;
      await paste(tester);
      await picture(tester, 3);
      await wait(tester, 100);
      await press(tester);
      await wait(tester);
      expect(sent, ['keys $data']);
      expect(controls.last, 'terminal_chunked_upload_cancel');
      expect(_dropped, findsNothing);
      await saidOnce(tester, _pictureDropped);
    });

    picturePane('$name before the clipboard is read says Not pasted', (
      tester,
    ) async {
      await paste(tester);
      await press(tester);
      await wait(tester);
      await picture(tester, 3);
      await settle(tester, 5);
      expect(sent, ['keys $data']);
      expect(_pictureDropped, findsNothing);
      await saidOnce(tester, _dropped);
    });

    picturePane('$name after a held ⌘V of a picture that went says nothing', (
      tester,
    ) async {
      await paste(tester);
      await picture(tester, 3);
      // Held: the same ⌘V again while the picture is on its way, its clipboard read once that is through.
      await paste(tester);
      await settle(tester, 5);
      expect(sent, ['picture 3']);
      await press(tester);
      await wait(tester);
      expect(sent, ['picture 3', 'keys $data']);
      expect(find.textContaining('Paste it again.'), findsNothing);
      await picture(tester, 3);
      await settle(tester, 5);
      expect(sent, ['picture 3', 'keys $data']);
    });

    picturePane(
      '$name drops a slow picture and a paste behind it, and says so once',
      (tester) async {
        await slowPicture(tester);
        await paste(tester);
        await press(tester);
        await wait(tester);
        expect(sent, ['keys $data']);
        expect(controls.last, 'terminal_chunked_upload_cancel');
        // A picture went: that is what is said, once for both.
        expect(_dropped, findsNothing);
        await saidOnce(tester, _pictureDropped);
        // The paste behind it is answered late, and goes nowhere.
        await picture(tester, 3, mark: 2);
        await settle(tester, 5);
        expect(sent, ['keys $data']);
        expect(find.textContaining('Paste it again.'), findsNothing);
      },
    );
  }

  picturePane('a slow upload that fails says so, and Enter goes again', (
    tester,
  ) async {
    await slowPicture(tester);
    await session.handleFrame('terminal_error', {
      'streamId': session.streamId,
      'code': 'TERMINAL_CHUNKED_UPLOAD_INVALID',
    });
    await wait(tester);
    expect(_notPasted, findsOneWidget);
    await enter(tester);
    await wait(tester);
    expect(sent, ['keys \r']);
  });

  picturePane('Enter goes again when the stream of a slow upload ends', (
    tester,
  ) async {
    await slowPicture(tester);
    session.transportLost();
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-a1';
    await enter(tester);
    await settle(tester, 3);
    expect(sent, ['keys \r']);
    expect(_kept, findsNothing);
  });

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
    // The pane's own button on the upload.
    ('Cancel', (WidgetTester tester) => session.cancelUpload(), ''),
  ]) {
    picturePane('$name goes at once while a picture uploads, and stops it', (
      tester,
    ) async {
      wire = const Duration(milliseconds: 200);
      await paste(tester);
      await picture(tester, 3);
      session.terminal.textInput('two');
      await enter(tester);
      await wait(tester, 100);
      await press(tester);
      await wait(tester);
      expect(sent, ['keys two$data']);
      expect(controls.last, 'terminal_chunked_upload_cancel');
      session.terminal.textInput('new');
      await enter(tester);
      await settle(tester);
      expect(sent, ['keys two${data}new\r']);
      expect(_notPasted, findsNothing);
    });
  }

  picturePane('off the Mac nothing waits, and Cancel says nothing', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 200);
    link = const Duration(milliseconds: 100);
    session.terminal.textInput('x');
    await wait(tester);
    await paste(tester);
    // No text, so the picture is asked for.
    reads.last.complete(null);
    await tester.pump();
    await picture(tester, 3);
    expect(controls, contains('terminal_chunked_upload_begin'));
    session.terminal.textInput('two');
    await wait(tester, 150);
    expect(sent, ['keys xtwo']);
    await session.cancelUpload();
    await settle(tester);
    expect(sent, ['keys xtwo']);
    expect(_notPasted, findsNothing);
  }, platform: TargetPlatform.windows);

  picturePane('⌘V again while a picture uploads: the same one goes once', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 200);
    await paste(tester);
    await picture(tester, 3);
    await paste(tester);
    await paste(tester);
    await enter(tester);
    await settle(tester);
    await picture(tester, 3);
    await settle(tester);
    expect(sent, ['picture 3', 'keys \r']);
  });

  picturePane('text copied and pasted while a picture uploads goes after it', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 200);
    await paste(tester);
    await picture(tester, 3);
    await paste(tester);
    await enter(tester);
    await settle(tester);
    reads.last.complete('text');
    await settle(tester);
    expect(sent, ['picture 3', 'paste text', 'keys \r']);
  });

  picturePane('another picture pasted while one uploads goes after it', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 100);
    await paste(tester);
    await picture(tester, 3);
    await paste(tester);
    await enter(tester);
    await picture(tester, 3, mark: 2);
    await settle(tester);
    expect(sent, ['picture 3', 'picture 3', 'keys \r']);
  });

  picturePane('a paste behind an upload is what was copied at its ⌘V', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 200);
    await paste(tester);
    await picture(tester, 3);
    session.terminal.textInput('a');
    await paste(tester);
    expect(reads, hasLength(2));
    reads.last.complete('text');
    await enter(tester);
    await settle(tester);
    expect(reads, hasLength(2));
    expect(sent, ['picture 3', 'keys a', 'paste text', 'keys \r']);
  });

  picturePane(
    'a paste made while a picture is read is read before it uploads',
    (tester) async {
      wire = const Duration(milliseconds: 200);
      await paste(tester);
      session.terminal.textInput('a');
      await paste(tester);
      expect(reads, hasLength(1));
      await picture(tester, 3);
      await tester.pump();
      expect(sent, isEmpty);
      expect(reads, hasLength(2));
      reads.last.complete('text');
      await enter(tester);
      await settle(tester);
      expect(sent, ['picture 3', 'keys a', 'paste text', 'keys \r']);
    },
  );

  picturePane('the same picture pasted again after a word goes again', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 100);
    await paste(tester);
    await picture(tester, 3);
    session.terminal.textInput('a');
    await paste(tester);
    await picture(tester, 3);
    await settle(tester);
    expect(sent, ['picture 3', 'keys a', 'picture 3']);
  });

  picturePane('Cancel lets text pasted behind the picture go', (tester) async {
    wire = const Duration(milliseconds: 200);
    await paste(tester);
    await picture(tester, 3);
    await paste(tester);
    reads.last.complete('text');
    await wait(tester);
    await session.cancelUpload();
    await settle(tester);
    expect(sent, ['paste text']);
  });

  picturePane('Cancel of a dropped file leaves the paste being read', (
    tester,
  ) async {
    wire = null;
    final file = session.pasteFile('a.txt', Uint8List(3));
    await paste(tester);
    session.terminal.textInput('two');
    await enter(tester);
    await session.cancelUpload();
    expect(await file, isFalse);
    await wait(tester);
    expect(sent, isEmpty);
    reads.last.complete('text');
    await settle(tester, 3);
    expect(sent, ['paste text', 'keys two\r']);
  });

  testWidgets('words that wait as the link is lost and the pane closes', (
    tester,
  ) async {
    final closing =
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
      closing.readPaste(
        read: () => Completer<String?>().future,
        deliver: (_) => true,
        refused: () {},
        kept: () {},
        unread: (_, _) {},
      ),
    );
    closing.terminal.textInput('two');
    closing
      ..transportLost()
      ..dispose();
    await tester.pump();
    expect(tester.takeException(), isNull);
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  picturePane('text pasted behind a refused picture goes with the words', (
    tester,
  ) async {
    refusal = 'upload too large';
    wire = const Duration(milliseconds: 100);
    await paste(tester);
    await picture(tester, 3);
    session.terminal.textInput('a ');
    await paste(tester);
    reads.last.complete('text');
    session.terminal.textInput(' b');
    await enter(tester);
    await settle(tester);
    expect(sent, ['keys a ', 'paste text', 'keys  b']);
    expect(_notPasted, findsOneWidget);
  });

  // The machine answers in line: the first one's answer comes before the second one's begin is answered.
  picturePane('the answer to a picture dropped by Esc is not the next one\'s', (
    tester,
  ) async {
    wire = null;
    Future<void> says(String type, Map<String, dynamic> payload) async {
      await session.handleFrame(type, {
        'streamId': session.streamId,
        ...payload,
      });
      await wait(tester);
    }

    await paste(tester);
    await picture(tester, 3);
    await says('terminal_chunked_upload_begin_result', {'accepted': true});
    session.terminal.textInput('\x1b');
    await paste(tester);
    await picture(tester, 5);
    await enter(tester);
    await says('terminal_chunked_upload_progress', {
      'bytesWritten': 3,
      'totalBytes': 3,
    });
    expect(session.uploadProgress!.bytesWritten, 0);
    await says('terminal_paste_image_result', {'outcome': 'clipboard'});
    expect(sent, ['keys \x1b']);
    await says('terminal_chunked_upload_begin_result', {'accepted': true});
    await says('terminal_chunked_upload_progress', {
      'bytesWritten': 5,
      'totalBytes': 5,
    });
    expect(sent, ['keys \x1b']);
    await says('terminal_paste_image_result', {'outcome': 'clipboard'});
    expect(sent, ['keys \x1b\r']);
  });

  for (final (error, name) in [
    (StateError('broken'), 'an error'),
    (PlatformException(code: 'broken'), "a platform's error"),
  ]) {
    for (final seconds in [1, 6]) {
      pane('an upload that ends in $name after $seconds s is one that failed', (
        tester,
      ) async {
        var refused = 0, kept = 0, unread = 0;
        unawaited(
          session.readPaste(
            read: () async => Uint8List(3),
            deliver: (_) async {
              await Future<void>.delayed(Duration(seconds: seconds));
              throw error;
            },
            refused: () => refused++,
            kept: () => kept++,
            unread: (_, _) => unread++,
          ),
        );
        await tester.pump();
        session.terminal.textInput('two');
        await enter(tester);
        session.terminal.textInput('more');
        await wait(tester, 5000);
        await wait(tester, 1000);
        await wait(tester);
        expect(sent, ['keys two']);
        expect((refused, kept, unread), (1, seconds > 5 ? 1 : 0, 0));
        await enter(tester);
        await wait(tester);
        expect(sent, ['keys two\r']);
      });
    }
  }

  pane('a paste that breaks as it is handed over leaves nothing waiting', (
    tester,
  ) async {
    final read = Completer<Object?>();
    final pasted = expectLater(
      session.readPaste(
        read: () => read.future,
        deliver: (_) => throw StateError('broken'),
        refused: () {},
        kept: () {},
        unread: (_, _) {},
      ),
      throwsStateError,
    );
    bool? went;
    unawaited(session.sendComposerText('hello').then((it) => went = it));
    read.complete('late');
    await pasted;
    await wait(tester);
    expect(went, isFalse);
    await enter(tester);
    await wait(tester);
    expect(sent, ['keys \r']);
  });

  for (final code in ['TERMINAL_PASTE_IMAGE_FAILED', null]) {
    picturePane(
      'words behind a picture are said not to have gone: ${code ?? 'link lost'}',
      (tester) async {
        wire = null;
        await paste(tester);
        await picture(tester, 3);
        session.terminal.textInput('two');
        code == null
            ? session.transportLost()
            : await session.handleFrame('terminal_error', {
                'streamId': session.streamId,
                'code': code,
              });
        await wait(tester);
        expect(sent, isEmpty);
        expect(session.inputNotSent, isTrue);
      },
    );
  }

  picturePane('nothing goes when the stream ends while a picture uploads', (
    tester,
  ) async {
    wire = const Duration(milliseconds: 200);
    await paste(tester);
    await picture(tester, 3);
    final message = session.sendComposerText('hello');
    session.terminal.textInput('two');
    session.transportLost();
    session
      ..status = TerminalSessionStatus.controlling
      ..streamId = 'stream-a1';
    await settle(tester);
    expect(await message, isFalse);
    expect(sent.where((one) => !one.startsWith('picture')), isEmpty);
  });

  for (var seed = 0; seed < 40; seed++) {
    picturePane('mix $seed with pictures leaves in its order', (tester) async {
      final random = Random(seed);
      link = Duration(milliseconds: const [0, 1, 3, 20][random.nextInt(4)]);
      wire = Duration(milliseconds: const [0, 5, 20, 60][random.nextInt(4)]);
      final made = StringBuffer();
      final copied = <Object>[];
      final messages = <Future<bool>>[];
      var answered = 0;
      Future<void> answerOne() async {
        if (answered == reads.length) return;
        reads[answered].complete(copied[answered++]);
        await tester.pump();
      }

      for (var step = 0; step < 14; step++) {
        switch (random.nextInt(6)) {
          case 0:
            session.terminal.textInput('v');
            final bytes = random.nextInt(300000) + 1;
            final isPicture = random.nextBool();
            made.write('v<paste>');
            copied.add(isPicture ? Uint8List(bytes) : 'text $step');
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
        if (random.nextInt(3) == 0) await wait(tester, random.nextInt(40));
      }
      for (var turn = 0; turn < 200; turn++) {
        await answerOne();
        await wait(tester, random.nextInt(30));
      }
      expect(answered, copied.length);
      expect(await Future.wait(messages), everyElement(isTrue));
      final left = [
        for (final one in sent)
          one.startsWith('keys ')
              ? one.substring(5)
              : one.startsWith('message ')
              ? '<$one>'
              : '<paste>',
      ].join();
      expect(left, made.toString());
      expect(
        [
          for (final one in sent)
            if (one.startsWith('p')) one,
        ],
        unorderedEquals([
          for (final one in copied)
            one is Uint8List ? 'picture ${one.length}' : 'paste $one',
        ]),
      );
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
        refused: () {},
        kept: () {},
        read: () => read.future,
        deliver: (_) => true,
        unread: (_, _) {},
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
        refused: () {},
        kept: () {},
        read: () => Completer<String?>().future,
        deliver: (_) => true,
        unread: (_, _) {},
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
    testWidgets(
      '$platform: only a Mac read of files or a picture holds Enter back',
      (tester) async {
        final read = Completer<Object?>();
        final messenger =
            TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
        const channel = MethodChannel('harness/clipboard_image');
        messenger.setMockMethodCallHandler(channel, (_) => read.future);
        addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
        final picture = NativeClipboard.readImagePng();
        expect(NativeClipboard.reading, platform == TargetPlatform.macOS);
        final files = NativeClipboard.readFilePaths();
        expect(NativeClipboard.reading, platform == TargetPlatform.macOS);
        read.complete(null);
        await files;
        await picture;
        expect(NativeClipboard.reading, isFalse);
      },
      variant: TargetPlatformVariant.only(platform),
    );
  }
}
