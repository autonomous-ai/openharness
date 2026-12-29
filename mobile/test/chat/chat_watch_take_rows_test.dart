import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_file_send.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/box_attachments.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../app_lifecycle_fixture.dart';
import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

const _task = "the phone's made-up task";
const _ctrlK = '\x0b';

final _box = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(TextField),
);
final _mic = find.byType(ChatMicButton);

const _imagePicker = MethodChannel('plugins.flutter.io/image_picker');

/// A [WatchComputer] whose terminal shows Claude Code's empty prompt, and that takes a picture as the CLI's
/// terminalStreamManager.ts does, and a file the same way: the upload's begin accepted, its bytes confirmed, then pasted.
/// It records, among its opens and in order, the keys it is sent (`('input', …)`) and each upload's bytes
/// (`('paste', …)`) in [frames].
class _Computer extends WatchComputer {
  _Computer(
    Map<String, Map<String, dynamic>> answers,
    Map<String, dynamic>? Function(String, Map<String, dynamic>) respond,
  ) : super(screen: '❯ ', answers: answers, respond: respond);

  /// What was pasted that is no upload, as it went in.
  String put = '';

  /// Set, an upload's bytes don't go: the line drops them.
  bool pasteFails = false;

  /// Set, an upload's bytes arrive and the computer says nothing of them yet, until [answersPaste].
  bool holdsPaste = false;
  (String, TerminalBinaryKind)? _heldPaste;

  /// Says the upload it held is pasted, as an answer over the line comes: after this returns.
  void answersPaste() {
    final (stream, kind) = _heldPaste!;
    _heldPaste = null;
    unawaited(_pasted(stream, kind));
  }

  /// Set, an open that takes the terminal is held unanswered, as one still on its way over the line, until
  /// [answersTakes]. It is recorded in [frames] once it is answered.
  bool holdsTakes = false;
  final List<Map<String, dynamic>> _heldTakes = [];
  bool get takeHeld => _heldTakes.isNotEmpty;

  /// Answers the takes it held.
  Future<void> answersTakes() async {
    holdsTakes = false;
    for (final open in [..._heldTakes]) {
      await super.sendTerminalFrame('terminal_open', open);
    }
    _heldTakes.clear();
  }

  int _total = 0;

  /// The takes, the keys, the messages, the pastes and the watch opens, in order, a run of keys as one.
  List<String> get steps {
    final steps = <String>[];
    for (final (type, payload) in this.frames) {
      final step = switch (type) {
        'terminal_open' => payload['watch'] == true ? 'watch' : 'take',
        'input' => 'keys',
        'message' => 'message',
        'paste' => 'paste',
        _ => null,
      };
      if (step == null || (step == 'keys' && steps.lastOrNull == 'keys')) {
        continue;
      }
      steps.add(step);
    }
    return steps;
  }

  /// Every key sent, run together.
  String get keys => [
    for (final (type, payload) in this.frames)
      if (type == 'input') payload['text'] as String,
  ].join();

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (holdsTakes && type == 'terminal_open' && payload['watch'] != true) {
      _heldTakes.add(payload);
      return true;
    }
    final sent = await super.sendTerminalFrame(type, payload);
    if (type == 'terminal_chunked_upload_begin') {
      _total = payload['totalBytes'] as int;
      unawaited(
        _say('terminal_chunked_upload_begin_result', {
          'streamId': payload['streamId'],
          'accepted': true,
        }),
      );
    }
    return sent;
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    final frame = decodeTerminalLocal(bytes);
    if (frame == null) return true;
    switch (frame.kind) {
      case TerminalBinaryKind.input:
        this.frames.add(('input', {'text': utf8.decode(frame.bytes)}));
      case TerminalBinaryKind.imagePaste || TerminalBinaryKind.pasteFile:
        if (pasteFails) return false;
        this.frames.add(('paste', {'bytes': frame.bytes.length}));
        if (holdsPaste) {
          _heldPaste = (frame.streamId, frame.kind);
        } else {
          unawaited(_pasted(frame.streamId, frame.kind));
        }
      case TerminalBinaryKind.paste || TerminalBinaryKind.appPaste:
        // It takes the computer a moment to put in, and is dropped where its stream closed meanwhile.
        Timer(const Duration(milliseconds: 100), () {
          if (frame.streamId == streamId) put += utf8.decode(frame.bytes);
        });
      default:
    }
    return true;
  }

  Future<void> _pasted(String stream, TerminalBinaryKind kind) async {
    await _say('terminal_chunked_upload_progress', {
      'streamId': stream,
      'bytesWritten': _total,
      'totalBytes': _total,
    });
    await _say(
      kind == TerminalBinaryKind.pasteFile
          ? 'terminal_paste_file_result'
          : 'terminal_paste_image_result',
      {'streamId': stream},
    );
  }

  Future<void> _say(String type, Map<String, dynamic> payload) async {
    await Future<void>.delayed(Duration.zero);
    await app.handleMachineEventForTest('m', {
      'type': type,
      'payload': payload,
    });
  }
}

/// Agent `a`'s chat, opened by the app itself on a computer that lets a chat only watch, with a microphone the test
/// talks into, and a photo library and a file picker it answers for.
class _Phone {
  _Phone(this.tester, {bool firstTask = false})
    : chat = ChatPhone(
        tester,
        // A new session has no conversation yet.
        sessionId: firstTask ? null : 'session-a',
        line: (answers, respond) => _Computer(answers, respond),
      ) {
    if (firstTask) {
      // `a` is the onboarding's first session, its task in its prompt and not sent yet.
      chat.app.firstSessionLine = (
        machineId: 'm',
        agentId: 'a',
        text: OnboardingCopy.micSayWhat,
      );
    }
  }

  final WidgetTester tester;
  final ChatPhone chat;
  final ({
    VoiceInputController voice,
    FakeVoiceRecorder recorder,
    FakeTranscriber stt,
  })
  rig = edgeVoice();

  _Computer get computer => chat.conn as _Computer;
  AppNotifier get app => chat.app;
  TerminalSession get session => app.paneOfAgent('m', 'a')!.session!;

  /// The photo library, open until the test answers it: the path of the file picked, or null for a cancel.
  Completer<String?>? library;
  int picks = 0;

  /// The file picker, open until the test answers it: the file picked, or null for a cancel.
  Completer<XFile?>? files;
  int filePicks = 0;

  Future<void> open() async {
    await chat.readsComputer();
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      _imagePicker,
      (call) {
        picks++;
        return (library = Completer<String?>()).future;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        _imagePicker,
        null,
      ),
    );
    final restore = pickTerminalFile;
    addTearDown(() => pickTerminalFile = restore);
    pickTerminalFile = () {
      filePicks++;
      return (files = Completer<XFile?>()).future;
    };
    await show();
    unawaited(app.selectAgent('m', 'a'));
    await tester.pump();
    chat.session = session;
    // The open waits for the panel's measure, and falls back when the chat shows none.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(computer.steps, ['watch'], reason: 'the chat watches');
  }

  /// Agent `a`'s page, in front or beside the one that is ([isActive]).
  Future<void> show({bool isActive = true}) async {
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          key: const ValueKey('a'),
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: rig.voice,
          isActive: isActive,
        ),
      ),
    );
    await frames(tester);
  }

  Future<void> send(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await frames(tester);
  }

  Future<void> speak(String words) async {
    rig.stt.replies.add(words);
    await tester.tap(_mic);
    await tester.pump();
    expect(rig.voice.status, VoiceInputStatus.listening);
    await tester.tap(_mic);
    await frames(tester);
  }

  /// Chat UI's `+` ▸ Photos: the library opens, and nothing goes to the computer while it is up.
  Future<void> openLibrary() async {
    await tester.tap(find.byTooltip('Attach'));
    await frames(tester);
    await tester.tap(find.text('Photos'));
    await frames(tester);
    expect(picks, 1, reason: 'the library opened');
    expect(computer.steps, ['watch'], reason: 'nothing while it is up');
  }

  /// Chat UI's `+` ▸ Files: the picker opens, and nothing goes to the computer while it is up.
  Future<void> openFiles() async {
    await tester.tap(find.byTooltip('Attach'));
    await frames(tester);
    await tester.tap(find.text('Files'));
    await frames(tester);
    expect(filePicks, 1, reason: 'the picker opened');
    expect(computer.steps, ['watch'], reason: 'nothing while it is up');
  }

  /// The file picker closes on a small log, or on nothing ([cancel]). The log is a file on disk, as the picker's own
  /// copy is: the message box reads it at its turn, off the test's clock, until [done].
  Future<void> picksFile({bool cancel = false, bool Function()? done}) async {
    if (cancel) {
      files!.complete(null);
      await frames(tester);
      return;
    }
    final folder = Directory.systemTemp.createTempSync('chat_watch_rows_');
    addTearDown(() => folder.deleteSync(recursive: true));
    final log = File('${folder.path}/server.log')
      ..writeAsStringSync('log line');
    files!.complete(XFile(log.path));
    await _offTheClock(done ?? () => true);
  }

  /// The library closes on [path] (a file of this package), read and turned to a PNG off the test's clock, until [done].
  Future<void> picked(String? path, bool Function() done) async {
    library!.complete(path);
    await _offTheClock(done);
  }

  /// What was picked is read off the test's clock, until [done].
  Future<void> _offTheClock(bool Function() done) async {
    await tester.runAsync(() async {
      for (var i = 0; i < 200 && !done(); i++) {
        await tester.pump();
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
    });
    await frames(tester);
  }

  /// Time goes on, until [done] or [limit] tenths of a second: what the test expects then says which.
  Future<void> until(bool Function() done, {int limit = 100}) async {
    for (var i = 0; i < limit && !done(); i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// The pictures and files in the agent's message box.
  List<BoxAttachment> get attached =>
      app.sentMessages.attachments('m', 'a').items;

  /// The row's take is let go: the terminal is watched again.
  void watchedAgain() {
    expect(computer.opened.last['watch'], isTrue, reason: 'let go');
    expect(computer.takeovers, hasLength(1));
    expect(session.watchOnly, isTrue);
  }

  Future<void> close() => chat.close();
}

/// A chat that only watches the computer's terminal takes it for the first session's ready task and for a picture,
/// the rows whose keys a `message` can't carry, and lets go after (#6210): when the row is done, when it fails, and
/// when the app goes away in the middle of it. A picture takes only once its picker has closed on one.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  testWidgets("a first session's ready task takes the terminal and lets go", (
    tester,
  ) async {
    final phone = _Phone(tester, firstTask: true);
    await phone.open();

    await phone.send(_task);
    await phone.until(() => phone.computer.steps.length >= 5);
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'keys', 'message', 'watch']);
    expect(phone.computer.keys, contains(_ctrlK));
    expect(phone.computer.messages.single['content'], _task);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets(
    "a first session's ready task said to the mic takes and lets go",
    (tester) async {
      final phone = _Phone(tester, firstTask: true);
      await phone.open();

      await phone.speak(_task);
      await phone.until(() => phone.computer.steps.length >= 5);
      await frames(tester);

      expect(phone.computer.steps, [
        'watch',
        'take',
        'keys',
        'message',
        'watch',
      ]);
      expect(phone.computer.messages.single['content'], _task);
      phone.watchedAgain();
      await phone.close();
    },
  );

  testWidgets('a picture takes after the picker and lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.openLibrary();
    await phone.picked(
      'assets/app_icon.png',
      () => phone.computer.steps.length >= 4,
    );

    expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
    phone.watchedAgain();
    expect(find.byType(SnackBar), findsNothing);
    await phone.close();
  });

  testWidgets('a picker cancelled takes nothing', (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.openLibrary();
    await phone.picked(null, () => false);

    expect(phone.computer.steps, ['watch']);
    phone.computer.expectLeftAlone();
    expect(find.byType(SnackBar), findsNothing);
    await phone.close();
  });

  testWidgets("a picture that can't be read takes nothing", (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.openLibrary();
    await phone.picked(
      'pubspec.yaml',
      () => find.byType(SnackBar).evaluate().isNotEmpty,
    );

    expect(
      find.text("That file isn't an image this phone can read."),
      findsOne,
    );
    expect(phone.computer.steps, ['watch']);
    phone.computer.expectLeftAlone();
    await phone.close();
  });

  testWidgets('a picture whose paste fails lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    phone.computer.pasteFails = true;

    await phone.openLibrary();
    await phone.picked(
      'assets/app_icon.png',
      () => phone.computer.steps.length >= 3,
    );
    await phone.until(() => phone.computer.steps.last == 'watch');

    // The message box says it, on the picture itself (#6162).
    expect(phone.attached.single.state.failed, isTrue);
    expect(phone.computer.steps, ['watch', 'take', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets('the app going away during the paste lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    phone.computer.holdsPaste = true;
    phone.app.status = AppStatus.authenticated;
    final shell = ShellLifecycle(phone.app);
    addTearDown(shell.dispose);

    await phone.openLibrary();
    await phone.picked(
      'assets/app_icon.png',
      () => phone.computer.steps.contains('paste'),
    );
    expect(phone.computer.steps, ['watch', 'take', 'paste']);
    lifecycleTo(AppLifecycleState.paused);
    await tester.pump();

    expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
    // The paste runs out in the pocket, and the phone comes back.
    await tester.pump(const Duration(minutes: 3));
    lifecycleTo(AppLifecycleState.resumed);
    await tester.pump();
    await frames(tester);

    expect(phone.computer.steps.last, 'watch');
    phone.watchedAgain();
    expect(phone.session.watching, isTrue, reason: 'it only watches');
    await phone.close();
  });

  testWidgets(
    "a person arriving on the agent during a picture's paste leaves it the take",
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.computer.holdsPaste = true;

      await phone.openLibrary();
      await phone.picked(
        'assets/app_icon.png',
        () => phone.computer.steps.contains('paste'),
      );
      // The person arrives on the agent again, as a swipe back or a tap on its tile does.
      await phone.app.selectAgent('m', 'a');
      await frames(tester);
      expect(phone.computer.steps, [
        'watch',
        'take',
        'paste',
      ], reason: 'no watcher opened during the paste');

      phone.computer.answersPaste();
      await phone.until(
        () => phone.attached.single.state != AttachedState.onItsWay,
      );
      await phone.until(() => phone.computer.steps.last == 'watch');

      expect(phone.attached.single.state, AttachedState.there);
      expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
      phone.watchedAgain();
      await phone.close();
    },
  );

  testWidgets('a file takes after the picker and lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.openFiles();
    await phone.picksFile(done: () => phone.computer.steps.length >= 4);
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
    expect(phone.computer.put, ' ', reason: 'in before it lets go');
    final begin = phone.computer.frames
        .where((frame) => frame.$1 == 'terminal_chunked_upload_begin')
        .single
        .$2;
    expect(begin['uploadKind'], 'file');
    expect(begin['filename'], 'server.log');
    // On the stream the take gave: the computer's second.
    expect(begin['streamId'], '00000000-0000-4000-8000-000000000002');
    phone.watchedAgain();
    expect(find.byType(SnackBar), findsNothing);
    await phone.close();
  });

  testWidgets('a file picker cancelled takes nothing', (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.openFiles();
    await phone.picksFile(cancel: true);
    await tester.pump(const Duration(seconds: 1));

    expect(phone.computer.steps, ['watch']);
    phone.computer.expectLeftAlone();
    expect(find.byType(SnackBar), findsNothing);
    await phone.close();
  });

  testWidgets('a file whose upload fails lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    phone.computer.pasteFails = true;

    await phone.openFiles();
    await phone.picksFile(done: () => phone.computer.steps.length >= 3);
    await phone.until(() => phone.computer.steps.last == 'watch');

    // The message box says it, on the file itself (#6162).
    expect(phone.attached.single.state.failed, isTrue);
    expect(phone.computer.steps, ['watch', 'take', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets('the app going away during the upload lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    phone.computer.holdsPaste = true;
    phone.app.status = AppStatus.authenticated;
    final shell = ShellLifecycle(phone.app);
    addTearDown(shell.dispose);

    await phone.openFiles();
    await phone.picksFile(done: () => phone.computer.steps.contains('paste'));
    expect(phone.computer.steps, ['watch', 'take', 'paste']);
    lifecycleTo(AppLifecycleState.paused);
    await tester.pump();

    expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
    // The upload runs out in the pocket, and the phone comes back.
    await tester.pump(const Duration(minutes: 3));
    lifecycleTo(AppLifecycleState.resumed);
    await tester.pump();
    await frames(tester);

    expect(phone.computer.steps.last, 'watch');
    phone.watchedAgain();
    expect(phone.session.watching, isTrue, reason: 'it only watches');
    await phone.close();
  });
  testWidgets(
    "a first session's ready task said while the take is slow lets go of it",
    (tester) async {
      final phone = _Phone(tester, firstTask: true);
      await phone.open();
      phone.computer.holdsTakes = true;

      await phone.speak(_task);
      await phone.until(() => phone.computer.takeHeld);
      // Past the 6 s the page waits for its take: the words are not sent.
      await tester.pump(const Duration(seconds: 7));
      await frames(tester);
      // The take comes after all, as a slow line brings it.
      await phone.computer.answersTakes();
      await frames(tester);

      expect(phone.computer.messages, isEmpty);
      expect(phone.computer.takeovers, hasLength(1));
      expect(phone.session.watchOnly, isTrue, reason: 'let go');
      expect(phone.session.watching, isTrue, reason: 'it only watches');
      await phone.close();
    },
  );

  testWidgets("Stop while a picture's take is on its way leaves it the take", (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.chat.starts();
    await phone.chat.beats();
    expect(stopButton, findsOneWidget);
    phone.computer.holdsTakes = true;

    await phone.openLibrary();
    await phone.picked('assets/app_icon.png', () => phone.computer.takeHeld);
    await tester.tap(stopButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    await phone.computer.answersTakes();
    await phone.until(
      () => phone.attached.single.state != AttachedState.onItsWay,
    );
    await phone.until(() => phone.computer.steps.last == 'watch');

    expect(phone.computer.cancels, [
      {'agentId': 'a'},
    ]);
    expect(phone.attached.single.state, AttachedState.there);
    expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets(
    'a picture whose turn comes while its page is away is not sent, and goes '
    'again from the page',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      phone.computer.holdsTakes = true;

      // The first picture takes; the second waits its turn behind it.
      await phone.openLibrary();
      await phone.picked('assets/app_icon.png', () => phone.computer.takeHeld);
      await tester.tap(find.byTooltip('Attach'));
      await frames(tester);
      await tester.tap(find.text('Photos'));
      await frames(tester);
      await phone.picked(
        'assets/app_icon.png',
        () => phone.attached.length == 2,
      );

      // A swipe to the agent beside it, and the first one's take comes.
      await phone.show(isActive: false);
      await phone.computer.answersTakes();
      await phone.until(() => phone.computer.steps.last == 'watch');
      // The agent reads the first one off its clipboard; then the second's turn comes, read off the test's clock.
      await tester.pump(const Duration(seconds: 1));
      await phone._offTheClock(
        () => phone.attached.every(
          (item) => item.state != AttachedState.onItsWay,
        ),
      );

      expect(phone.attached.map((item) => item.state), [
        AttachedState.there,
        AttachedState.notSent,
      ]);
      expect(phone.computer.steps, ['watch', 'take', 'paste', 'watch']);

      // Back on the page: its Try again takes for it alone and lets go.
      await phone.show();
      await tester.tap(find.byIcon(LucideIcons.rotateCcw));
      await phone._offTheClock(
        () => phone.attached.last.state != AttachedState.onItsWay,
      );
      await phone.until(() => phone.computer.steps.last == 'watch');

      expect(phone.attached.last.state, AttachedState.there);
      expect(phone.computer.steps, [
        'watch',
        'take',
        'paste',
        'watch',
        'take',
        'paste',
        'watch',
      ]);
      await phone.close();
    },
  );
}
