import 'dart:convert';
import 'dart:io';

import 'package:file_selector/file_selector.dart' show XFile;
import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/gestures.dart' show HitTestResult;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/engine_availability.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/agent_swipe_list.dart';
import 'package:harness_mobile/phone/terminal_file_send.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_input_scope.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../picture_loads.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart' show FakeVoiceRecorder;
import 'chat_fixture.dart' show answer, chatEvent;

/// What a box shows, as it is read aloud.
const onItsWay = 'Picture. On its way',
    there = 'Picture',
    notSent = 'Picture. Not sent, try again',
    unknown = "Picture. May still be in the agent's prompt";

const pictureLeft =
    "The picture may still be in the agent's prompt. Check before adding it again.";
const fileLeft =
    "The file may still be in the agent's prompt. Check before adding it again.";

/// A 1×1 PNG.
final onePixel = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

const _imagePicker = MethodChannel('plugins.flutter.io/image_picker');

/// The phone's chats with the agents `a` and `b` of the computer `m`, which takes pictures and files. What is picked is a
/// real file in a folder of the test's own, and each upload is answered when the test says so.
class AttachPhone {
  AttachPhone(
    this.tester, {
    this.size = largePhone,
    this.brightness = Brightness.dark,
    this.wrap,
  }) {
    conn = EdgeConn(
      {
        'agents_list': {
          'agents': [
            for (final id in ['a', 'b'])
              agentJson(id, sessionId: 'session-$id'),
          ],
        },
      },
      (type, _) => switch (type) {
        'session_get' => {'events': page, 'hasMore': false},
        'session_tail' => {
          'rows': const <Object>[],
          'hasMore': false,
          'total': 0,
          'now': tester.binding.clock.now().millisecondsSinceEpoch,
        },
        'models_list' => {
          'commands': [
            for (var i = 1; i <= commands; i++)
              {'name': 'command-$i', 'description': 'What it does'},
          ],
        },
        _ => null,
      },
    )..handshaken = true;
    (conn.capabilities['features']! as Map)
      ..['imagePaste'] = true
      ..['pasteFile'] = true
      ..['messageOutcome'] = true;
    app = edgeApp(agents: [edgeAgent('a'), edgeAgent('b')], conn: conn)
      ..syncClock = tester.binding.clock.now;
    app.stateOf('m')!
      ..terminalImagePasteAvailable = true
      ..terminalPasteFileAvailable = true
      ..messageOutcomeAvailable = true;
  }

  final WidgetTester tester;
  final Phone size;
  final Brightness brightness;

  /// From the next [show] on.
  double textScale = 1;

  /// Put around the app, for a picture of it.
  final Widget Function(Widget app)? wrap;

  late final EdgeConn conn;
  late final AppNotifier app;
  late final Directory _folder;
  final _voice = edgeVoice();

  /// The chat as `session_get` answers it next.
  List<Map<String, dynamic>> page = [
    chatEvent('user_message', {'content': 'Fix the header'}),
    answer('Fixed.'),
  ];

  /// What was typed in the terminals.
  final keys = <String>[];

  /// What stands in `a`'s prompt, one after another: a file's path, what the app pastes, a message's words.
  String prompt = '';

  /// Whether the line takes a message.
  bool takesMessages = true;

  /// How many `/` commands the agent has.
  int commands = 0;

  /// What the system's picker of pictures answers with: a path on the phone, or null for a person who backed out.
  Future<String?> Function() picker = () async => null;

  final _box = find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(TextField),
  );

  Future<void> open() async {
    setPhone(tester, size);
    _folder = Directory.systemTemp.createTempSync('chat-attached-');
    addTearDown(() => _folder.deleteSync(recursive: true));
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          ..setMockMethodCallHandler(_imagePicker, (_) => picker());
    addTearDown(() => messenger.setMockMethodCallHandler(_imagePicker, null));
    final files = pickTerminalFile;
    addTearDown(() => pickTerminalFile = files);
    await chatViewStore.setChatByDefault(true);
    for (final id in ['b', 'a']) {
      await openTerminal(id);
    }
    await show('a');
    expect(find.text('Fix the header'), findsOneWidget);
    expect(shown, isEmpty);
  }

  TerminalSession session([String id = 'a']) =>
      app.paneOfAgent('m', id)!.session!;

  Future<void> openTerminal(String id) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: id,
      agentName: id,
      engineId: 'claude',
      send: (type, payload) async {
        if (type == 'message') {
          if (!takesMessages) return false;
          if (id == 'a') prompt += payload['content'] as String;
        }
        return conn.sendTerminalFrame(type, payload);
      },
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.add(utf8.decode(frame.bytes));
        }
        if (id == 'a' &&
            (frame.kind == TerminalBinaryKind.appPaste ||
                frame.kind == TerminalBinaryKind.paste)) {
          prompt += utf8.decode(frame.bytes);
        }
        return true;
      },
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
  }

  /// The page of [agentId], in place of the one that was there.
  Future<void> show(String agentId, {bool isActive = true}) => _showPage(
    TerminalPage(
      key: ValueKey(agentId),
      notifier: app,
      machineId: 'm',
      agentId: agentId,
      voice: _voice.voice,
      isActive: isActive,
    ),
  );

  /// The two agents side by side, as the phone's home shows them, `a` in front.
  Future<void> showPager() => _showPage(
    VoiceInputScope(
      create: () => VoiceInputController(
        transcriber: _voice.stt.call,
        recorder: FakeVoiceRecorder(),
        language: ValueNotifier('en'),
      ),
      child: AgentSwipeHost(
        notifier: app,
        machineId: 'm',
        agentId: 'a',
        neighbours: AgentSwipeList([
          for (final agent in app.stateOf('m')!.agents)
            AgentEntry(machine: app.stateOf('m')!, agent: agent),
        ]),
      ),
    ),
  );

  /// To the agent beside this one, by a finger on the conversation.
  Future<void> swipe({required bool back}) async {
    await tester.fling(
      find.byType(ChatTranscriptView),
      Offset(back ? 250 : -250, 0),
      1500,
    );
    await frames(tester, count: 8);
  }

  Future<void> _showPage(Widget page) async {
    final screen = phoneApp(page, textScale: textScale, brightness: brightness);
    await tester.pumpWidget(wrap?.call(screen) ?? screen);
    await frames(tester);
  }

  /// [bytes] as the file [name] on the phone, where a picker leaves what was picked.
  File file(String name, [List<int>? bytes]) =>
      File('${_folder.path}/$name')..writeAsBytesSync(bytes ?? onePixel);

  /// `+`, and [way] in its sheet.
  Future<void> attach(String way) async {
    await tester.tap(find.byTooltip('Attach'));
    await frames(tester);
    await tester.tap(find.text(way));
    await frames(tester);
  }

  /// `+`, Photos, and a picture there.
  Future<void> pickPicture([
    String name = 'photo.png',
    List<int>? bytes,
  ]) async {
    final path = file(name, bytes).path;
    picker = () async => path;
    await attach('Photos');
  }

  /// `+`, Files, and the file [name] there.
  Future<void> pickFile(String name, {String says = 'a line'}) async {
    final path = file(name, utf8.encode(says)).path;
    pickTerminalFile = () async => XFile(path);
    await attach('Files');
  }

  List<Map<String, dynamic>> get uploads => [
    for (final (type, payload) in conn.frames)
      if (type == 'terminal_chunked_upload_begin') payload,
  ];

  /// Real time, a frame after each step, until [done]: a picked copy is read, and a picture made a PNG, outside the
  /// test's clock, which goes on by [each] step.
  Future<void> until(
    bool Function() done,
    String what, {
    Duration? each,
  }) async {
    for (var i = 0; i < 300 && !done(); i++) {
      await _realTime(each);
    }
    expect(done(), isTrue, reason: what);
  }

  Future<void> _realTime([Duration? each]) async {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 10)),
    );
    await tester.pump(each);
  }

  /// The one whose turn it is was not sent, as its terminal is not back within 6 s: [was] is all shown before.
  Future<void> waitsInVain(List<String> was) async {
    expect(shown, was);
    final since = tester.binding.clock.now();
    await until(
      () => !listEquals(shown, was),
      'the one whose turn it is waited',
      each: const Duration(milliseconds: 100),
    );
    expect(
      tester.binding.clock.now().difference(since),
      greaterThanOrEqualTo(const Duration(seconds: 6)),
    );
  }

  /// The [count]th upload is asked for.
  Future<void> begins(int count) =>
      until(() => uploads.length >= count, 'upload $count begins');

  /// Time for a copy to be read and sent, if one were to be: there are [count] uploads still.
  Future<void> beginsNoMoreThan(int count) async {
    for (var i = 0; i < 10; i++) {
      await _realTime();
    }
    expect(uploads, hasLength(count));
  }

  Future<void> _says(
    String type, [
    Map<String, dynamic> payload = const {},
  ]) async {
    final session = this.session();
    await session.handleFrame(type, {'streamId': session.streamId, ...payload});
    await tester.pump();
  }

  /// The computer takes the upload: its one piece leaves the phone.
  Future<void> accepts() =>
      _says('terminal_chunked_upload_begin_result', {'accepted': true});

  Future<void> refuses() =>
      _says('terminal_chunked_upload_begin_result', {'accepted': false});

  /// The computer pressed the paste key.
  Future<void> pastes() {
    final upload = uploads.last;
    if (upload['uploadKind'] == 'image') {
      return _says('terminal_paste_image_result');
    }
    prompt += '/drops/${upload['filename']}';
    return _says('terminal_paste_file_result');
  }

  /// The computer answers with an error, once all of it had left the phone.
  Future<void> fails() =>
      _says('terminal_error', {'code': 'TERMINAL_CHUNKED_UPLOAD_INVALID'});

  /// A picture picked, and its paste key pressed.
  Future<void> putThere([String name = 'photo.png']) async {
    final before = uploads.length;
    await pickPicture(name);
    await tester.pump(const Duration(seconds: 1));
    await begins(before + 1);
    await accepts();
    await pastes();
    expect(shown, contains(there));
  }

  /// A picture picked, or the file [file], which its computer refuses.
  Future<void> putNotSent({String? file}) async {
    final before = uploads.length;
    await (file == null ? pickPicture('not-sent.png') : pickFile(file));
    await tester.pump(const Duration(seconds: 1));
    await begins(before + 1);
    await refuses();
  }

  /// A picture picked, of which nobody can say whether it was pasted.
  Future<void> putUnknown() async {
    final before = uploads.length;
    await pickPicture('unknown.png');
    await tester.pump(const Duration(seconds: 1));
    await begins(before + 1);
    await accepts();
    await fails();
  }

  /// The computer refuses the last message sent, for [why].
  Future<void> refusesMessage(String why) => hears('message_outcome', {
    'messageId': messages.last['messageId'],
    'state': 'refused',
    'message': why,
  });

  /// The computer finds Claude signed out: the box takes no words until it is signed in.
  Future<void> signsOut() async {
    app.stateOf('m')!.engines.replace([
      const EngineAvailability(
        engine: 'claude',
        installed: true,
        signedIn: false,
      ),
    ]);
    app.notifyListeners();
    await frames(tester);
  }

  static final _what = RegExp(r'^(Picture|\S+\.(md|txt))(\. .+)?$');

  Finder _items(bool Function(String label) wanted) => find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byWidgetPredicate(
      (widget) => widget is Semantics && wanted(widget.properties.label ?? ''),
    ),
  );

  /// The pictures and files over the words, in their order, as they are read aloud.
  List<String> get shown => [
    for (final element in _items(_what.hasMatch).evaluate())
      (element.widget as Semantics).properties.label!,
  ];

  Finder item(String label) => _items((said) => said == label);

  Finder get remove => item('Remove');
  Finder get tryAgain => item('Try again');

  /// What a finger at [point] presses: the item, or the cross, by its place in [presses]; null for neither.
  int? pressedAt(Offset point) {
    final result = HitTestResult();
    tester.binding.hitTestInView(result, point, tester.view.viewId);
    final areas = [
      for (final element in presses.evaluate()) element.renderObject,
    ];
    for (final entry in result.path) {
      final i = areas.indexOf(
        entry.target is RenderObject ? entry.target as RenderObject : null,
      );
      if (i >= 0) return i;
    }
    return null;
  }

  /// The pictures, the files and their crosses: all in the row that can be pressed.
  Finder get presses =>
      _items((said) => _what.hasMatch(said) || said == 'Remove');

  Finder get spinners => find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(CircularProgressIndicator),
  );

  /// Send, while a press on it waits.
  Finder get sendTurns => find.descendant(
    of: find.byTooltip('Waiting to send'),
    matching: find.byType(CircularProgressIndicator),
  );

  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload,
  ];

  List<Object?> get sentTexts => [for (final m in messages) m['content']];

  String get boxText => tester.widget<TextField>(_box).controller!.text;

  Future<void> type(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
  }

  /// [text] by the keyboard, with the cursor [at], or after it; then the time a field takes to scroll to it.
  Future<void> typeAt(String text, [int? at]) async {
    await tester.showKeyboard(_box);
    tester.testTextInput.updateEditingValue(
      TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: at ?? text.length),
      ),
    );
    await frames(tester);
  }

  /// The words' cursor, from the top of what shows of them, and the height of that.
  (Rect, double) get cursor {
    final field = tester.state<EditableTextState>(
      find.descendant(of: _box, matching: find.byType(EditableText)),
    );
    final words = field.renderEditable;
    return (
      words.getLocalRectForCaret(field.textEditingValue.selection.extent),
      words.size.height,
    );
  }

  Future<void> tapSend() async {
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump();
  }

  Future<void> speak(String words) async {
    _voice.stt.replies.add(words);
    final mic = find.byType(ChatMicButton);
    await tester.tap(mic);
    await tester.pump();
    await tester.tap(mic);
    await frames(tester);
  }

  /// [label] tapped in the agent's menu.
  Future<void> inMenu(String label) async {
    await tester.tap(find.byKey(const ValueKey('terminal-title')));
    await frames(tester);
    await tester.tap(find.text(label));
    await frames(tester);
  }

  /// The computer says it of agent `a`.
  Future<void> hears(
    String type,
    Map<String, dynamic> payload, {
    bool replay = false,
  }) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      if (replay) 'replay': true,
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': payload,
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  Future<void> drops() async {
    app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    await tester.pump(const Duration(milliseconds: 100));
  }

  Future<void> returns() async {
    app.connectionStatusForTest('m', ConnectionStatus.connected);
    await frames(tester);
    await goLive(session());
    session().status = TerminalSessionStatus.controlling;
    await frames(tester);
  }

  /// Takes the page down and runs its clocks out.
  Future<void> close() async {
    await picturesLoaded(tester);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}
