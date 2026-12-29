import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/first_task.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/agent_swipe_list.dart';
import 'package:harness_mobile/phone/daemon_scope.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/terminal_title.dart';
import 'package:harness_mobile/phone/tty_controls.dart' show TtyFieldMic;
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_input_scope.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/terminal/terminal_theme.dart';
import 'package:harness_mobile/terminal/terminal_theme_store.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestFailure;
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import '../agent_pager_fixture.dart' show goLive;
import '../daemons/zoo_fixture.dart' show FakeZooBackend, ZooApi;
import '../phone_edge/edge_fixture.dart';
import '../sharing/fake_shared_dial.dart' as shared;
import '../sharing/shared_tab_fixture.dart' as tab;
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_fixture.dart';

/// Claude Code's dialogs, as a keyframe draws them: one a tap answers, and one it can't. The first's words are a line in
/// the test's wide letters, as "Do you want to proceed?" is on a phone: over the keyboard its card has "1. Yes" in full
/// sight, and "2. No" partly under its fade.
const _askYesNo =
    '\x1b[H\x1b[2J─────────────────────────────\r\n'
    ' Proceed?\r\n'
    '❯ 1. Yes\r\n  2. No\r\n\r\n Esc to cancel · Enter to select';
const _askSeveral =
    '\x1b[H\x1b[2J ─────────────────────────────\r\n'
    ' Which checks should run?\r\n'
    ' ❯ 1. [ ] Lint\r\n'
    '   2. [ ] Tests\r\n'
    '\r\n'
    ' Enter to select · Esc to cancel';

/// Codex with a question in its queue, over its composer.
const _queued =
    '\x1b[H\x1b[2J • Working (12s · esc to interrupt)\r\n\r\n'
    '• Queued follow-up inputs\r\n'
    '  ? 1 question\r\n'
    '    shift+← to answer\r\n\r\n'
    '› Ask Codex to do anything\r\n';

/// What says that a question goes on under its card's edge.
final _more = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byIcon(LucideIcons.chevronDown),
);

final _box = find
    .descendant(
      of: find.byType(ChatComposer),
      matching: find.byType(EditableText),
    )
    .hitTestable();

/// Whose the keyboard is, and whether it is asked for: the focus and the input connection, not the room the test gives
/// it.
enum _Holder { messageBox, terminal, nobody }

/// The keyboard over a chat, on any page.
class _Glass extends ChatGlass {
  _Glass(super.tester);

  _Holder get holder {
    if (!tester.testTextInput.isVisible) return _Holder.nobody;
    final at = FocusManager.instance.primaryFocus?.context;
    if (at?.findAncestorWidgetOfExactType<ChatComposer>() != null) {
      return _Holder.messageBox;
    }
    expect(at?.findAncestorWidgetOfExactType<TerminalView>(), isNotNull);
    return _Holder.terminal;
  }

  String get typed => tester.widget<EditableText>(_box).controller.text;

  /// The message box tapped, and the keyboard up over it.
  Future<void> openKeyboard() async {
    await tester.tap(_box);
    await tester.pump();
    expect(holder, _Holder.messageBox);
    raiseKeyboard(tester);
    await frames(tester);
    expect(holder, _Holder.messageBox);
  }

  Future<void> write(String text) async {
    await openKeyboard();
    await tester.enterText(_box, text);
    await tester.pump();
  }

  Future<void> tapSend() async {
    await tester.tap(find.byTooltip('Send').hitTestable());
    await frames(tester, count: 2, duration: const Duration(milliseconds: 20));
  }

  /// The system takes the keyboard down in steps, [during] halfway.
  Future<void> keyboardFalls([Future<void> Function()? during]) async {
    final full = tester.view.viewInsets.bottom;
    for (final part in [.8, .5]) {
      tester.view.viewInsets = FakeViewPadding(bottom: full * part);
      await tester.pump(const Duration(milliseconds: 16));
    }
    await during?.call();
    tester.view.viewInsets = FakeViewPadding(bottom: full * .2);
    await tester.pump(const Duration(milliseconds: 16));
    lowerKeyboard(tester);
    await frames(tester);
  }

  /// Nothing has the keyboard, and it stays away once it is down.
  Future<void> expectClosed() async {
    expect(holder, _Holder.nobody);
    await keyboardFalls();
    expect(holder, _Holder.nobody);
  }

  Offset get middle => tester.getCenter(list);

  /// A finger rests on [at] before it lets go: no tap, as the chat counts them, and still a press of a button.
  Future<void> pressSlowly(Finder at) async {
    final finger = await tester.startGesture(tester.getCenter(at));
    await tester.pump(const Duration(seconds: 1));
    await finger.up();
    await tester.pump(const Duration(milliseconds: 50));
  }

  /// The harness menu, from the title.
  Future<void> openMenu() async {
    await tester.tap(
      find.byKey(const ValueKey('terminal-title')).hitTestable(),
    );
    await frames(tester);
  }

  /// What was opened over the page goes.
  Future<void> goBack() async {
    Navigator.of(
      tester.element(find.byType(TerminalPage)),
      rootNavigator: true,
    ).pop();
    await frames(tester);
  }
}

/// The phone's own page over agents `a` and `b` of the computer `m`.
class _Phone extends _Glass {
  _Phone(
    super.tester, {
    required this.events,
    this.engine = 'claude',
    bool firstTask = false,
    this.marks = false,
  }) {
    conn = EdgeConn(
      {
        'agents_list': {
          'agents': [
            for (final id in ['a', 'b'])
              agentJson(
                id,
                engine: engine,
                sessionId: firstTask && id == 'a' ? null : 'session-$id',
              ),
          ],
        },
      },
      (type, _) =>
          type == 'session_get' ? {'events': events, 'hasMore': false} : null,
    )..handshaken = true;
    (conn.capabilities['features']! as Map)['messageOutcome'] = true;
    app = edgeApp(
      agents: [
        // A new session has no conversation yet.
        edgeAgent('a', engine: engine, conversation: !firstTask),
        edgeAgent('b', engine: engine),
      ],
      conn: conn,
    );
    app.stateOf('m')!.messageOutcomeAvailable = true;
    app.syncClock = tester.binding.clock.now;
  }

  /// The conversation, as the computer gives it when it is read.
  List<Map<String, dynamic>> events;
  final String engine;

  /// Whether the computer reads the app's marks on its own puts (#6217).
  final bool marks;
  late final EdgeConn conn;
  late final AppNotifier app;
  final ({
    VoiceInputController voice,
    FakeVoiceRecorder recorder,
    FakeTranscriber stt,
  })
  mic = edgeVoice();
  late VoiceInputController voice = mic.voice;
  final keys = StringBuffer();

  /// The keys the app typed itself, marked as its own.
  final appKeys = StringBuffer();

  /// The keys typed before each message, one that did not go too, since the one before it.
  final keysBefore = <String>[];
  int _keysSeen = 0;

  /// While false, a message can't leave the phone; while [leaving] is open, one is on its way out.
  bool goes = true;
  Completer<bool>? leaving;

  List<Object?> get sent => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload['content'],
  ];

  TerminalSession session(String id) => app.paneOfAgent('m', id)!.session!;

  Future<void> openTerminal(String id) async {
    final session = TerminalSession(
      machineId: 'm',
      agentId: id,
      agentName: id,
      engineId: engine,
      send: (type, payload) async {
        if (type == 'message') {
          keysBefore.add(keys.toString().substring(_keysSeen));
          _keysSeen = keys.length;
          if (!goes) return false;
        }
        conn.frames.add((type, payload));
        return type != 'message' || (await leaving?.future ?? true);
      },
      sendBinary: (frame) async {
        if (frame.kind == TerminalBinaryKind.input) {
          keys.write(utf8.decode(frame.bytes));
        } else if (frame.kind == TerminalBinaryKind.appInput) {
          appKeys.write(utf8.decode(frame.bytes));
        }
        return true;
      },
      marksPutsAvailable: () => marks,
    );
    app.adoptSessionForTest(session);
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
  }

  Future<void> show(Widget page) async {
    await tester.pumpWidget(phoneApp(page));
    await frames(tester);
  }

  Widget get page =>
      TerminalPage(notifier: app, machineId: 'm', agentId: 'a', voice: voice);

  /// The two agents side by side, as the phone's home shows them, with a voice of its own.
  Widget get pager => VoiceInputScope(
    create: () => voice = VoiceInputController(
      transcriber: mic.stt.call,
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
  );

  /// The agent's prompt with [typed] in it and the cursor after it, as the session writes output: OpenCode's box, or
  /// between the rules of Claude Code and Codex.
  void drawPrompt(String typed) {
    if (engine == 'opencode') {
      session('a').outputTicks.value++;
      session('a').terminal.write(
        '\x1b[H\x1b[2J  ┃\r\n  ┃  $typed\r\n  ┃\r\n  ┃  Build · Claude'
        '\x1b[2;${6 + typed.length}H',
      );
      return;
    }
    final rule = '─' * 40;
    session('a').outputTicks.value++;
    session('a').terminal.write(
      '\x1b[H\x1b[2J$rule\r\n❯ $typed\r\n$rule\x1b[2;${3 + typed.length}H',
    );
  }

  Future<void> asks(String screen) async {
    session('a').terminal.write(screen);
    await frames(tester);
  }

  Future<void> speak(String words) async {
    mic.stt.replies.add(words);
    final button = find.byType(ChatMicButton).hitTestable();
    await tester.tap(button);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
    await tester.tap(button);
    await frames(tester, count: 3, duration: const Duration(milliseconds: 20));
  }

  /// The mic tapped once, over the keyboard: somebody speaks.
  Future<void> beginToSpeak() async {
    await tester.tap(find.byType(ChatMicButton).hitTestable());
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);
  }

  /// The mic tapped twice, and what was said still on its way back as words.
  Future<Completer<String>> speakSlowly() async {
    final heard = mic.stt.pending = Completer<String>();
    final button = find.byType(ChatMicButton);
    await tester.tap(button);
    await tester.pump();
    await tester.tap(button);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.transcribing);
    return heard;
  }

  Future<void> event(String type, Map<String, dynamic> payload) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': payload,
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  Future<void> showsChat(bool chat) async {
    await chatViewStore.setShowsChat('m', 'a', chat);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

void main() {
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    resetKeyboardSession();
    await chatViewStore.setChatByDefault(true);
  });
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(
    WidgetTester tester, {
    int rows = 60,
    List<Map<String, dynamic>>? events,
    String engine = 'claude',
    Phone size = largePhone,
    bool firstTask = false,
    bool marks = false,
  }) async {
    setPhone(tester, size);
    final phone = _Phone(
      tester,
      events: events ?? chatRows(rows),
      engine: engine,
      firstTask: firstTask,
      marks: marks,
    );
    for (final id in ['b', 'a']) {
      await phone.openTerminal(id);
    }
    if (firstTask) {
      phone.app.firstSessionLine = (
        machineId: 'm',
        agentId: 'a',
        text: engine == 'opencode'
            ? OnboardingCopy.micSendIt
            : OnboardingCopy.micSayWhat,
      );
    }
    await phone.show(phone.page);
    return phone;
  }

  /// The rows of a chat that ends on a tool's line, with a link and a paragraph over it.
  final linked = [
    ...chatRows(20),
    answer('[the pull request](https://example.com/pull/1)'),
    chatEvent('user_message', {'content': 'some words of mine'}),
    chatEvent('tool_start', {
      'id': 'last',
      'tool': 'Bash',
      'input': {'command': 'last make'},
    }),
  ];
  final toolLine = find.text('last make');

  group('closes, what was typed kept, at', () {
    for (final (name, dy) in [('up', -120.0), ('down', 120.0)]) {
      testWidgets('a drag $name', (tester) async {
        final phone = await open(tester);
        await phone.write('half a tho');
        final finger = await tester.startGesture(phone.middle);
        await finger.moveBy(Offset(0, dy / 10));
        await tester.pump();
        expect(phone.holder, _Holder.messageBox, reason: 'not a drag yet');
        await finger.moveBy(Offset(0, dy));
        await tester.pump();
        await phone.expectClosed();
        await finger.up();
        await frames(tester);
        expect(phone.holder, _Holder.nobody);
        expect(phone.typed, 'half a tho');
        await phone.close();
      }, variant: phoneSystems);

      testWidgets('a drag $name on a chat shorter than the screen', (
        tester,
      ) async {
        final phone = await open(tester, rows: 2);
        await phone.write('half a tho');
        await tester.dragFrom(
          tester.getTopLeft(phone.list) + const Offset(200, 200),
          Offset(0, dy),
        );
        await tester.pump();
        await phone.expectClosed();
        expect(phone.typed, 'half a tho');
        await phone.close();
      }, variant: phoneSystems);
    }

    testWidgets('a drag from a finger that rested on the chat first', (
      tester,
    ) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      final finger = await tester.startGesture(tester.getCenter(toolLine));
      await tester.pump(const Duration(seconds: 1));
      expect(phone.holder, _Holder.messageBox);
      await finger.moveBy(const Offset(0, 60));
      await tester.pump();
      await phone.expectClosed();
      await finger.up();
      await phone.close();
    });

    testWidgets('a tap on empty ground', (tester) async {
      final phone = await open(tester, rows: 1);
      await phone.write('half a tho');
      await tester.tapAt(
        tester.getTopLeft(phone.list) + const Offset(200, 200),
      );
      await tester.pump();
      await phone.expectClosed();
      expect(phone.typed, 'half a tho');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('a tap on a tool line', (tester) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      await tester.tap(toolLine);
      await tester.pump();
      await phone.expectClosed();
      expect(phone.typed, 'half a tho');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('a slow press on a tool line, which opens it as a tap does', (
      tester,
    ) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      final given = find.widgetWithText(SelectableText, 'last make');
      expect(given, findsNothing);
      await phone.pressSlowly(toolLine);
      expect(given, findsOneWidget);
      await phone.expectClosed();
      expect(phone.typed, 'half a tho');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('a tap on words, and the terminal under the chat stays away', (
      tester,
    ) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      await tester.tap(find.text('some words of mine'));
      await tester.pump();
      await phone.keyboardFalls(() => phone.showsChat(false));
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    });

    testWidgets('a tap on a link, which opens at it', (tester) async {
      final opened = <Object?>[];
      const launcher = MethodChannel('plugins.flutter.io/url_launcher');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(launcher, (call) async {
        opened.add((call.arguments as Map)['url']);
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(launcher, null));
      final phone = await open(tester, events: linked);
      await phone.openKeyboard();
      await tester.tapAt(
        tester.getTopLeft(find.text('the pull request')) + const Offset(20, 8),
      );
      await tester.pump(const Duration(milliseconds: 400));
      expect(opened, ['https://example.com/pull/1']);
      await phone.keyboardFalls(() => phone.showsChat(false));
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

    testWidgets('a tap on ↓, which goes to the end at it', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.openKeyboard();
      await tester.tap(toEnd);
      await tester.pump();
      await phone.expectClosed();
      expect(phone.offset, 0);
      await phone.close();
    });

    testWidgets('a tap on an answer in full sight, which is given at it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      await phone.asks(_askYesNo);
      await tester.tap(find.text('1. Yes'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys.toString(), '1');
      await phone.expectClosed();
      expect(phone.typed, 'half a tho');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('a tap on an answer partly under the fade, which is given at '
        'the next one', (tester) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      await phone.asks(_askYesNo);
      expect(_more, findsOneWidget);
      await tester.tap(find.text('2. No'));
      await tester.pump(const Duration(milliseconds: 50));
      await phone.expectClosed();
      expect(phone.keys.toString(), isEmpty);
      expect(phone.typed, 'half a tho');

      // The keyboard down, the card is whole.
      expect(_more, findsNothing);
      await tester.tap(find.text('2. No'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys.toString(), '2');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets(
      'a drag on a question taller than its card, whose last answer is then '
      'reached and given',
      (tester) async {
        final phone = await open(tester, size: smallestPhone);
        await phone.write('half a tho');
        await phone.asks(
          '\x1b[H\x1b[2J${'─' * 40}\r\n Which one?\r\n❯ 1. Yes\r\n'
          '${[for (var i = 2; i < 8; i++) '  $i. Answer $i'].join('\r\n')}'
          '\r\n\r\n Esc to cancel · Enter to select',
        );
        final last = find.text('7. Answer 7');
        expect(last.hitTestable(), findsNothing);
        final words = find.text('Which one?');
        await tester.drag(words, const Offset(0, -40));
        await tester.pump();
        await phone.expectClosed();
        final card = find.ancestor(of: last, matching: find.byType(Scrollable));
        for (var i = 0; i < 5 && last.hitTestable().evaluate().isEmpty; i++) {
          await tester.drag(card.first, const Offset(0, -100));
          await frames(tester);
        }
        await tester.tap(last);
        await tester.pump(const Duration(milliseconds: 50));
        expect(phone.keys.toString(), '7');
        await phone.close();
      },
    );
  });

  group('is left as it is by', () {
    testWidgets('a long press on empty ground', (tester) async {
      final phone = await open(tester, rows: 1);
      await phone.write('half a tho');
      await tester.longPressAt(
        tester.getTopLeft(phone.list) + const Offset(200, 200),
      );
      await tester.pump();
      expect(phone.holder, _Holder.messageBox);
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('code scrolled sideways, there and back', (tester) async {
      final phone = await open(
        tester,
        events: [
          chatEvent('user_message', {'content': 'the command'}),
          answer('```\n${'a long command ' * 20}\n```'),
        ],
      );
      await phone.write('half a tho');
      final code = find.byWidgetPredicate(
        (widget) =>
            widget is SingleChildScrollView &&
            widget.scrollDirection == Axis.horizontal,
      );
      final finger = await tester.startGesture(tester.getCenter(code.first));
      for (final dx in [-30.0, -60.0, 60.0, 30.0]) {
        await finger.moveBy(Offset(dx, 0));
        await tester.pump();
      }
      await finger.up();
      await tester.pump();
      expect(phone.holder, _Holder.messageBox);
      await phone.close();
    }, variant: phoneSystems);
  });

  testWidgets('a long press selects words, and a drag then leaves them '
      'selected', (tester) async {
    // As on a phone: only then does text that loses the focus lose its selection.
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final phone = await open(tester, events: linked);
    await tester.longPress(find.text('some words of mine'));
    await tester.pump();
    Iterable<EditableTextState> selected() => tester
        .stateList<EditableTextState>(find.byType(EditableText))
        .where((text) => !text.textEditingValue.selection.isCollapsed);
    expect(selected(), hasLength(1));
    await tester.drag(toolLine, const Offset(0, 40));
    await frames(tester);
    expect(selected(), hasLength(1));
    await phone.close();
  }, variant: phoneSystems);

  testWidgets('selected words whose row leaves the chat do not give it back', (
    tester,
  ) async {
    final phone = await open(tester, events: linked);
    await phone.write('half a tho');
    await tester.longPress(find.text('some words of mine'));
    await tester.pump();
    await phone.keyboardFalls();
    phone.events = chatRows(3, 'later');
    final chat = tester
        .widget<ChatTranscriptView>(find.byType(ChatTranscriptView))
        .conversation;
    await chat.readNewest();
    await frames(tester);
    expect(find.text('some words of mine'), findsNothing);
    expect(phone.holder, _Holder.nobody);
    expect(phone.typed, 'half a tho');
    await phone.openKeyboard();
    await phone.close();
  }, variant: phoneSystems);

  group('on its way down', () {
    testWidgets('nothing brings it back: a keyframe, a new session, the way '
        'back to the terminal', (tester) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      await tester.tap(toolLine);
      await tester.pump();
      await phone.keyboardFalls(() async {
        await goLive(phone.session('a'));
        await tester.pump();
        expect(phone.holder, _Holder.nobody);
        await phone.openTerminal('a');
        await tester.pump();
        expect(phone.holder, _Holder.nobody);
        await phone.showsChat(false);
        expect(phone.holder, _Holder.nobody);
      });
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('nor does the terminal, shown as words selected in the chat '
        'took it from the message box', (tester) async {
      final phone = await open(tester, events: linked);
      await phone.write('half a tho');
      await tester.longPress(find.text('some words of mine'));
      await tester.pump();
      await phone.keyboardFalls(() => phone.showsChat(false));
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    });

    testWidgets('what is being said is kept', (tester) async {
      final phone = await open(tester);
      await phone.openKeyboard();
      final mic = find.byType(ChatMicButton);
      await tester.tap(mic);
      await tester.pump();
      await tester.drag(phone.list, const Offset(0, 60));
      await tester.pump();
      await phone.expectClosed();
      expect(phone.voice.status, VoiceInputStatus.listening);
      phone.mic.stt.replies.add('run the tests');
      await tester.tap(mic);
      await frames(tester);
      expect(phone.sent, ['run the tests']);
      await phone.close();
    });

    testWidgets('a tap on the message box has it again, and the terminal '
        'then keeps it as before', (tester) async {
      final phone = await open(tester, events: linked);
      await phone.openKeyboard();
      final full = tester.view.viewInsets.bottom;
      await tester.tap(toolLine);
      await tester.pump();
      expect(phone.holder, _Holder.nobody);
      tester.view.viewInsets = FakeViewPadding(bottom: full / 2);
      await tester.pump(const Duration(milliseconds: 16));
      await tester.tap(_box);
      await tester.pump();
      raiseKeyboard(tester);
      await frames(tester);
      expect(phone.holder, _Holder.messageBox);

      await phone.showsChat(false);
      await frames(tester);
      expect(phone.holder, _Holder.terminal);
      await phone.showsChat(true);
      await phone.expectClosed();
      final keys = phone.keys.toString();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys.toString(), keys);
      await phone.close();
    });
  });

  testWidgets('typing in the terminal, then Show chat: nothing typed reaches '
      'the terminal under it', (tester) async {
    final phone = await open(tester);
    await phone.openKeyboard();
    await phone.showsChat(false);
    await frames(tester);
    expect(phone.holder, _Holder.terminal);
    await phone.openMenu();
    await tester.tap(find.text('Show chat'));
    await frames(tester);
    await phone.expectClosed();
    final keys = phone.keys.toString();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump(const Duration(milliseconds: 50));
    expect(phone.keys.toString(), keys);
    await phone.close();
  }, variant: phoneSystems);

  testWidgets('Tab goes through the chat, and on to the message box', (
    tester,
  ) async {
    final phone = await open(tester, events: linked);
    T? around<T extends Widget>() => FocusManager.instance.primaryFocus?.context
        ?.findAncestorWidgetOfExactType<T>();
    await tester.longPress(find.text('some words of mine'));
    await tester.pump();
    expect(around<ChatTranscriptView>(), isNotNull);
    for (var i = 0; i < 60 && around<ChatComposer>() == null; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(around<ChatComposer>(), isNotNull);
    await phone.close();
  });

  testWidgets('a Theme switched while a message is typed keeps its words, the '
      'cursor, the keyboard and the lines being read', (tester) async {
    final phone = await open(tester);
    final look = lookStore(themeLight);
    await tester.pumpWidget(lookApp(look, phone.pager));
    await frames(tester);
    await phone.up(900);
    await phone.write('half a tho');
    final field = tester.state<EditableTextState>(_box);
    const caret = TextSelection.collapsed(offset: 4);
    field.widget.controller.selection = caret;
    await tester.pump();
    final was = phone.lines;

    for (final prefs in [themeDark, themeLight]) {
      look.value = prefs;
      await frames(tester);
      expect(tester.state(_box), same(field));
      expect(phone.typed, 'half a tho');
      expect(field.widget.controller.selection, caret);
      expect(phone.holder, _Holder.messageBox);
      phone.still(was);
      expect(field.widget.keyboardAppearance, AppTheme.brightness.value);
      await expectReadable(tester, wordsIn(find.byType(ChatComposer)));
    }

    // The terminal is dark in the light app, and the chat is as it was after it.
    await phone.showsChat(false);
    await frames(tester);
    final terminal = tester.element(find.byType(TerminalView));
    expect(TerminalLook.on(terminal), isTrue);
    expect(Theme.of(terminal).brightness, Brightness.dark);
    await phone.showsChat(true);
    await frames(tester);
    expect(phone.typed, 'half a tho');
    expect(
      tester.widget<EditableText>(_box).controller.selection,
      caret,
      reason: 'where it was left',
    );
    await expectReadable(tester, wordsIn(find.byType(ChatComposer)));
    await phone.close();
  });

  testWidgets("in a light app the mic's words over the message box are the "
      "chat's", (tester) async {
    final phone = await open(tester);
    await tester.pumpWidget(lookApp(lookStore(themeLight), phone.pager));
    await frames(tester);
    await phone.speak('');
    final said = find.byKey(const ValueKey('voice-status'));
    expect(TerminalLook.on(tester.element(said)), isFalse);
    await expectReadable(tester, said);
    await phone.close();
  });

  group('the header', () {
    final title = find.byKey(const ValueKey('terminal-title'));

    /// What the header over agent [id]'s page is drawn in, and the page's own ground round it.
    ({Color? page, Color? title, Color? name, Color? fade, Color? fadesTo})
    header(WidgetTester tester, [String id = 'a']) {
      Finder within(Finder of, Finder matching) => find
          .descendant(of: of, matching: matching, skipOffstage: false)
          .first;
      final page = find
          .byWidgetPredicate(
            (widget) => widget is TerminalPage && widget.agentId == id,
            skipOffstage: id == 'a',
          )
          .first;
      Finder all<T extends Widget>() => find.byType(T, skipOffstage: false);
      final header = within(page, all<TerminalTitle>());
      final names = within(
        header,
        find.byKey(const ValueKey('terminal-title'), skipOffstage: false),
      );
      BoxDecoration drawn(Finder box) =>
          tester.widget<DecoratedBox>(box).decoration as BoxDecoration;
      final fade = drawn(
        within(
          header,
          find.byWidgetPredicate(
            (widget) =>
                widget is DecoratedBox &&
                (widget.decoration as BoxDecoration).gradient != null,
            skipOffstage: false,
          ),
        ),
      ).gradient!.colors;
      return (
        page: tester
            .widget<Scaffold>(within(page, all<Scaffold>()))
            .backgroundColor,
        title: drawn(within(names, all<DecoratedBox>())).color,
        name: tester.widget<Text>(within(names, all<Text>())).style!.color,
        fade: fade.first,
        fadesTo: fade.last,
      );
    }

    /// The header all in [palette], as a terminal's page is in it.
    Matcher allIn(HarnessPalette palette) => equals((
      page: palette.background,
      title: palette.background,
      name: palette.foreground,
      fade: palette.background,
      fadesTo: palette.background.withValues(alpha: 0),
    ));

    /// The phone's clock, signal and battery, and its navigation bar, as last asked of it.
    Matcher barsOver(Brightness ground) => isA<SystemUiOverlayStyle>()
        .having((bars) => bars.statusBarBrightness, 'iOS', ground)
        .having(
          (bars) => {
            bars.statusBarIconBrightness,
            bars.systemNavigationBarIconBrightness,
          },
          'Android',
          {ground == Brightness.dark ? Brightness.light : Brightness.dark},
        );

    void useScheme(TerminalThemeChoice scheme) {
      terminalThemeStore.value = scheme;
      addTearDown(
        () => terminalThemeStore.value = TerminalThemeChoice.fallback,
      );
    }

    testWidgets("over a chat in a light app is the app's, down to the chat's "
        'ground, whatever scheme the terminal has', (tester) async {
      // A white ground, which no palette of the app has.
      useScheme(TerminalThemeChoice.light);
      final phone = await open(tester);
      final machine = phone.app.stateOf('m')!;
      machine.blockedAgents['b'] = PendingQuestion(
        machineId: 'm',
        agentId: 'b',
        requestId: 'q',
        answerKey: 'q',
        prompt: 'Proceed?',
        options: const [],
        multi: false,
        since: DateTime.now(),
      );
      final look = lookStore(themeLight);
      await tester.pumpWidget(lookApp(look, phone.pager));
      await frames(tester);

      final ground = AppPalette.windowBg;
      final now = header(tester);
      expect(
        [now.page, now.title, now.fade, now.fadesTo],
        [ground, ground, ground, ground.withValues(alpha: 0)],
      );
      expect(SystemChrome.latestStyle, barsOver(Brightness.light));
      Future<void> readable(String words) => expectReadable(
        tester,
        find.descendant(of: title, matching: find.text(words)),
      );
      await readable('a');
      await readable('studio:web');
      await readable('main');
      await readable('b needs you');
      machine
        ..nodeOnline = false
        ..connectionStatus = ConnectionStatus.disconnected;
      await tester.pumpWidget(lookApp(look, phone.pager));
      await frames(tester);
      await readable('computer offline');
      await phone.close();
    });

    testWidgets('goes from a chat to its terminal and back with the page, in '
        'one frame, and keeps what it holds', (tester) async {
      final phone = await open(tester);
      phone.app
        ..api = ZooApi(FakeZooBackend())
        ..zoo.ensure();
      // The page beside it stays on its terminal.
      await chatViewStore.setShowsChat('m', 'b', false);
      await tester.pumpWidget(
        lookApp(
          lookStore(themeLight),
          DaemonHost(notifier: phone.app, child: phone.pager),
        ),
      );
      await frames(tester);
      Element chip() =>
          tester.element(find.byKey(const ValueKey('daemon-chip')));
      final held = chip();

      for (final chat in [true, false, true]) {
        unawaited(chatViewStore.setShowsChat('m', 'a', chat));
        await tester.pump();
        expect(find.byType(ChatTranscriptView), findsNWidgets(chat ? 1 : 0));
        expect(
          header(tester),
          allIn(chat ? HarnessPalette.paper : HarnessPalette.graphite),
        );
        expect(
          SystemChrome.latestStyle,
          barsOver(chat ? Brightness.light : Brightness.dark),
        );
        expect(header(tester, 'b'), allIn(HarnessPalette.graphite));
        if (!chat) {
          final terminal = find.byType(TerminalView);
          expect(
            tester.widget<TerminalView>(terminal).theme.background,
            HarnessPalette.graphite.background,
          );
        }
        expect(chip(), same(held));
      }
      await phone.close();
    });

    for (final (look, prefs, scheme) in [
      ('Theme on Dark', themeDark, TerminalThemeChoice.matchApp),
      (
        'Theme on Dark, the terminal on Tango',
        themeDark,
        TerminalThemeChoice.tango,
      ),
      (
        'a light palette from App colors, the terminal on Light',
        const AppearancePrefs(palette: HarnessPalette.mist),
        TerminalThemeChoice.light,
      ),
    ]) {
      testWidgets("$look: is the terminal's over a chat too", (tester) async {
        useScheme(scheme);
        final phone = await open(tester);
        await tester.pumpWidget(lookApp(lookStore(prefs), phone.pager));
        await frames(tester);
        final palette = AppTheme.palette.value;
        final colors = terminalThemeFor(palette, scheme);
        for (final chat in [true, false]) {
          await phone.showsChat(chat);
          expect(header(tester), (
            page: palette.background,
            title: colors.background,
            name: colors.foreground,
            fade: colors.background,
            fadesTo: colors.background.withValues(alpha: 0),
          ));
          expect(SystemChrome.latestStyle, barsOver(palette.brightness));
        }
        await phone.close();
      });
    }
  });

  group('what the mic has', () {
    for (final typing in [false, true]) {
      testWidgets(
        'begun in Find goes with it${typing ? ', opened while a '
                  'message was typed' : ''}',
        (tester) async {
          final phone = await open(tester, rows: 2);
          if (typing) await phone.write('half a tho');
          await tester.dragFrom(
            phone.middle - const Offset(120, 0),
            const Offset(300, 0),
          );
          await frames(tester);
          if (typing) await phone.keyboardFalls();
          final overlay = find.byType(TerminalSearchOverlay);
          await tester.tap(
            find.descendant(of: overlay, matching: find.byType(TextField)),
          );
          await tester.pump();
          raiseKeyboard(tester);
          await frames(tester);
          await tester.tap(find.byType(TtyFieldMic));
          await tester.pump();
          expect(phone.voice.status, VoiceInputStatus.listening);

          await tester.fling(overlay, const Offset(-300, 0), 1500);
          if (typing) await frames(tester);
          await phone.keyboardFalls();
          expect(overlay, findsNothing);
          expect(phone.voice.isIdle, isTrue);
          await phone.close();
        },
      );
    }

    testWidgets('begun on a page over the chat goes with it', (tester) async {
      final phone = await open(tester);
      unawaited(
        Navigator.of(tester.element(find.byType(TerminalPage))).push(
          MaterialPageRoute<void>(
            builder: (_) => const Scaffold(body: TextField(autofocus: true)),
          ),
        ),
      );
      await frames(tester);
      raiseKeyboard(tester);
      await frames(tester);
      unawaited(phone.voice.startListening());
      await tester.pump();
      expect(phone.voice.status, VoiceInputStatus.listening);

      Navigator.of(
        tester.element(find.byType(TerminalPage, skipOffstage: false)),
      ).pop();
      await tester.pump();
      await phone.keyboardFalls();
      expect(phone.voice.isIdle, isTrue);
      await phone.close();
    });

    for (final (what, opens) in <(String, Future<void> Function(_Phone))>[
      (
        'Show terminal',
        (phone) async {
          await phone.openMenu();
          await phone.tester.tap(find.text('Show terminal'));
        },
      ),
      (
        'a page over the chat',
        (phone) async => unawaited(
          Navigator.of(phone.tester.element(find.byType(TerminalPage)))
              .push(MaterialPageRoute<void>(builder: (_) => const Scaffold())),
        ),
      ),
      (
        'Find',
        (phone) => phone.tester.dragFrom(
          phone.middle - const Offset(120, 0),
          const Offset(300, 0),
        ),
      ),
    ]) {
      testWidgets('begun in the chat goes on at $what, its keyboard still on '
          'its way down', (tester) async {
        final phone = await open(tester, rows: 2);
        await phone.write('half a tho');
        await phone.beginToSpeak();
        await opens(phone);
        await frames(tester);
        await phone.keyboardFalls();
        expect(phone.voice.status, VoiceInputStatus.listening);
        phone.voice.clear();
        await phone.close();
      });
    }

    testWidgets('begun in the chat is sent from the terminal, shown while the '
        'keyboard falls', (tester) async {
      final phone = await open(tester);
      await phone.openKeyboard();
      await phone.beginToSpeak();
      await tester.tapAt(phone.middle);
      await tester.pump();
      await phone.keyboardFalls(() => phone.showsChat(false));
      phone.mic.stt.replies.add('run the tests');
      await tester.tap(find.byType(VoiceMicButton));
      await frames(tester);
      expect(phone.sent, ['run the tests']);
      expect(phone.keys.toString(), isEmpty);
      await phone.close();
    });

    testWidgets('begun in the chat goes on at a swipe to an agent shown as its '
        'terminal', (tester) async {
      await chatViewStore.setShowsChat('m', 'b', false);
      final phone = await open(tester, rows: 2);
      await phone.show(phone.pager);
      await phone.openKeyboard();
      await phone.beginToSpeak();
      await tester.flingFrom(
        const Offset(380, 300),
        const Offset(-340, 0),
        1500,
      );
      await frames(tester);
      expect(find.byType(ChatMicButton).hitTestable(), findsNothing);
      await phone.keyboardFalls();
      expect(phone.voice.status, VoiceInputStatus.listening);
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    });

    testWidgets("goes with the terminal's keyboard, which stands over it", (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.openKeyboard();
      await tester.tap(find.byType(ChatMicButton));
      await tester.pump();
      await phone.showsChat(false);
      await frames(tester);
      expect(phone.holder, _Holder.terminal);
      await tester.ensureVisible(find.text('▾'));
      await tester.pump();
      await tester.tap(find.text('▾'));
      await phone.keyboardFalls();
      expect(phone.voice.isIdle, isTrue);
      await phone.close();
    });

    testWidgets('goes at a tap on the field of Find in terminal, which stands '
        'in its place', (tester) async {
      final phone = await open(tester);
      await tester.tap(find.byType(ChatMicButton));
      await tester.pump();
      await phone.openMenu();
      await tester.tap(find.text('Find in terminal'));
      await frames(tester);
      expect(find.byType(ChatMicButton), findsNothing);
      raiseKeyboard(tester);
      await frames(tester);
      expect(phone.voice.isIdle, isTrue);
      await phone.close();
    });

    testWidgets('and did not go is there after a tap on the message box', (
      tester,
    ) async {
      final phone = await open(tester);
      phone.goes = false;
      await phone.speak('run the tests');
      expect(phone.voice.transcript, 'run the tests');
      phone.goes = true;
      await phone.openKeyboard();
      expect(phone.voice.transcript, 'run the tests');
      await tester.tap(find.byType(ChatMicButton));
      await frames(tester);
      expect(phone.sent, ['run the tests']);
      await phone.close();
    });

    testWidgets('goes as words after a tap on the message box, which keeps the '
        'keyboard', (tester) async {
      final phone = await open(tester);
      final heard = await phone.speakSlowly();
      await phone.openKeyboard();
      heard.complete('run the tests');
      await frames(tester);
      expect(phone.sent, ['run the tests']);
      expect(phone.holder, _Holder.messageBox);
      await phone.close();
    });
  });

  group('something opened over the chat puts it away, and does not give it '
      'back:', () {
    for (final (what, typed, opens) in [
      (
        'the harness menu',
        'half a tho',
        (WidgetTester tester) => tester.tap(
          find.byKey(const ValueKey('terminal-title')).hitTestable(),
        ),
      ),
      (
        'the Model sheet, from its chip',
        'half a tho',
        (WidgetTester tester) =>
            tester.tap(find.bySemanticsLabel(RegExp('^Model, '))),
      ),
      (
        'the Model sheet, from /model',
        '/model',
        (WidgetTester tester) => tester.tap(find.byTooltip('Send')),
      ),
      (
        'the ways to attach',
        'half a tho',
        (WidgetTester tester) => tester.tap(find.byTooltip('Attach')),
      ),
      (
        'a page',
        'half a tho',
        (WidgetTester tester) async => unawaited(
          Navigator.of(tester.element(find.byType(TerminalPage)))
              .push(MaterialPageRoute<void>(builder: (_) => const Scaffold())),
        ),
      ),
    ]) {
      testWidgets(what, (tester) async {
        final phone = await open(tester);
        phone.app.stateOf('m')!.terminalImagePasteAvailable = true;
        await phone.write(typed);
        await opens(tester);
        await frames(tester);
        expect(_box, findsNothing);
        await phone.expectClosed();
        Navigator.of(
          tester.element(find.byType(TerminalPage, skipOffstage: false)),
        ).pop();
        await frames(tester);
        expect(phone.holder, _Holder.nobody);
        expect(phone.typed, typed == '/model' ? '' : typed);
        await phone.openKeyboard();
        await phone.close();
      });
    }

    testWidgets('the harness menu, as a message goes under it', (tester) async {
      final phone = await open(tester);
      await phone.write('ship it');
      final leaves = phone.leaving = Completer<bool>();
      await phone.tapSend();
      await phone.openMenu();
      await phone.keyboardFalls();
      leaves.complete(true);
      await frames(tester);
      expect(phone.sent, ['ship it']);
      await phone.goBack();
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    });

    testWidgets('the harness menu, quick to Show terminal', (tester) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      await tester.tap(
        find.byKey(const ValueKey('terminal-title')).hitTestable(),
      );
      await phone.keyboardFalls(() async {
        await frames(tester);
        await tester.tap(find.text('Show terminal'));
        await frames(tester);
        expect(phone.holder, _Holder.nobody);
      });
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    });
  });

  group("a screen reader's tap, which no finger makes, closes it too:", () {
    testWidgets('on ↓', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.openKeyboard();
      tester.semantics.tap(find.semantics.byLabel('Jump to latest'));
      await tester.pump();
      await phone.expectClosed();
      expect(phone.offset, 0);
      await phone.close();
    });

    testWidgets('on an answer partly under the fade, which is given at once', (
      tester,
    ) async {
      // As VoiceOver and TalkBack set it.
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(accessibleNavigation: true);
      addTearDown(
        tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
      );
      final phone = await open(tester);
      await phone.write('half a tho');
      await phone.asks(_askYesNo);
      expect(_more, findsOneWidget);
      tester.semantics.tap(find.semantics.byLabel('2. No'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys.toString(), '2');
      await phone.expectClosed();
      await phone.close();
    });
  });

  testWidgets('an answer pressed slowly closes it as it is given', (
    tester,
  ) async {
    final phone = await open(tester);
    await phone.write('half a tho');
    await phone.asks(_askYesNo);
    await phone.pressSlowly(find.text('1. Yes'));
    expect(phone.keys.toString(), '1');
    await phone.expectClosed();
    await phone.close();
  });

  for (final (what, at) in [
    ('an answer partly under the fade', find.text('2. No')),
    ('the chevron on the fade', _more),
  ]) {
    testWidgets('$what pressed slowly closes it as the card goes on', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      await phone.asks(_askYesNo);
      expect(_more, findsOneWidget);
      await phone.pressSlowly(at);
      expect(phone.keys.toString(), isEmpty);
      await phone.expectClosed();
      await phone.close();
    });
  }

  group('two agents side by side:', () {
    testWidgets('a swipe to the other closes it, as before', (tester) async {
      final phone = await open(tester, rows: 2);
      await phone.show(phone.pager);
      await phone.write('half a tho');
      await tester.flingFrom(
        const Offset(380, 300),
        const Offset(-340, 0),
        1500,
      );
      await tester.pump();
      await phone.keyboardFalls();
      expect(phone.holder, _Holder.nobody);
      expect(phone.typed, isEmpty, reason: "the other agent's box");
      expect(phone.app.sentMessages.box('m', 'a'), 'half a tho');
      await phone.close();
    });

    // The first agent has a page on either side of the second too.
    testWidgets('it closes at a spoken message after a swipe there and back', (
      tester,
    ) async {
      final phone = await open(tester, rows: 2);
      await phone.show(phone.pager);
      for (final dx in [-340.0, 340.0]) {
        await tester.flingFrom(Offset(215 - dx / 2, 300), Offset(dx, 0), 1500);
        await frames(tester, count: 8);
      }
      await phone.openKeyboard();
      await phone.speak('run the tests');
      expect(phone.sent, ['run the tests']);
      await phone.expectClosed();
      await phone.close();
    });
  });

  group('a message that went closes it, and the chat goes to its end:', () {
    testWidgets('typed; words back later open nothing and move nothing being '
        'read', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.write('ship it');
      expect(phone.offset, greaterThan(800));
      await phone.tapSend();
      expect(phone.sent, ['ship it']);
      expect(phone.typed, isEmpty);
      await phone.expectClosed();
      expect(phone.offset, 0);
      await phone.event('text_delta', {'content': 'On it.'});
      expect(phone.offset, 0, reason: 'it follows');

      await phone.up(900);
      final was = phone.lines;
      final messageId = phone.conn.frames
          .lastWhere((frame) => frame.$1 == 'message')
          .$2['messageId'];
      await phone.event('message_outcome', {
        'messageId': messageId,
        'state': 'refused',
        'message': 'Answer it first, then send the message again.',
      });
      await frames(tester);
      expect(phone.typed, 'ship it');
      expect(phone.holder, _Holder.nobody);
      phone.still(was);
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('the first of a new agent', (tester) async {
      final phone = await open(tester, events: const []);
      await phone.write('ship it');
      await phone.tapSend();
      await phone.expectClosed();
      await phone.event('turn_started', {'userMessage': 'ship it'});
      await phone.event('text_delta', {'content': 'On it.'});
      await frames(tester);
      expect(find.text('On it.'), findsOneWidget);
      expect(phone.holder, _Holder.nobody);
      await phone.openKeyboard();
      await tester.tapAt(phone.middle);
      await tester.pump();
      await phone.expectClosed();
      await phone.close();
    });

    testWidgets('spoken', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.write('half a tho');
      await phone.speak('run the tests');
      expect(phone.sent, ['run the tests']);
      await phone.expectClosed();
      expect(phone.offset, 0);
      expect(phone.typed, 'half a tho');
      await phone.close();
    });

    testWidgets('a kept take tried again', (tester) async {
      final phone = await open(tester);
      phone.mic.stt.fails = true;
      final button = find.byType(ChatMicButton);
      await tester.tap(button);
      await tester.pump();
      await tester.tap(button);
      await frames(tester);
      expect(phone.voice.kept, isNotNull);
      await phone.up(900);
      await phone.openKeyboard();
      phone.mic.stt
        ..fails = false
        ..replies.add('run the tests');
      await tester.tap(button);
      await frames(tester, duration: const Duration(milliseconds: 20));
      expect(phone.sent, ['run the tests']);
      await phone.expectClosed();
      expect(phone.offset, 0);
      await phone.close();
    });

    testWidgets('a spoken answer', (tester) async {
      final phone = await open(tester);
      await phone.asks(_askYesNo);
      await phone.up(900);
      await phone.openKeyboard();
      await phone.speak('no');
      expect(phone.keys.toString(), '2');
      expect(phone.sent, isEmpty);
      await phone.expectClosed();
      expect(phone.offset, 0);
      await phone.close();
    });

    testWidgets("the first session's, and the box tapped again right after "
        'keeps it', (tester) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt('make a page');
      await phone.write('make a page');
      await phone.tapSend();
      await phone.expectClosed();
      await phone.openKeyboard();
      phone.drawPrompt('');
      await frames(tester);
      expect(phone.holder, _Holder.messageBox);
      await phone.close();
    });
  });

  group('a message that did not go leaves the keyboard, the words and the '
      'place:', () {
    testWidgets('typed', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.write('ship it');
      phone.goes = false;
      final was = phone.lines, at = phone.offset;
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, isEmpty);
      expect(phone.typed, 'ship it');
      expect(phone.holder, _Holder.messageBox);
      phone.still(was);
      expect(phone.offset, at);
      await phone.close();
    });

    testWidgets('spoken', (tester) async {
      final phone = await open(tester);
      await phone.up(900);
      await phone.write('half a tho');
      phone.goes = false;
      final was = phone.lines;
      await phone.speak('run the tests');
      expect(phone.voice.transcript, 'run the tests');
      expect(phone.typed, 'half a tho');
      expect(phone.holder, _Holder.messageBox);
      phone.still(was);
      await phone.close();
    });

    testWidgets('a spoken answer that is none of them', (tester) async {
      final phone = await open(tester);
      await phone.asks(_askYesNo);
      await phone.up(900);
      await phone.openKeyboard();
      final was = phone.lines;
      await phone.speak('what is this');
      expect(phone.keys.toString(), isEmpty);
      expect(phone.holder, _Holder.messageBox);
      phone.still(was);
      await phone.close();
    });
  });

  testWidgets("a send answered late leaves another field's keyboard alone", (
    tester,
  ) async {
    final phone = await open(tester);
    await phone.write('ship it');
    final leaves = phone.leaving = Completer<bool>();
    await phone.tapSend();
    unawaited(
      showDialog<void>(
        context: tester.element(find.byType(TerminalPage)),
        builder: (_) => const Dialog(child: TextField(autofocus: true)),
      ),
    );
    await frames(tester);
    expect(tester.testTextInput.isVisible, isTrue);
    leaves.complete(true);
    await frames(tester);
    expect(phone.sent, ['ship it']);
    expect(tester.testTextInput.isVisible, isTrue);
    await phone.goBack();
    await phone.expectClosed();
    await phone.close();
  });

  group('a message that went late leaves alone', () {
    testWidgets('who types the next one', (tester) async {
      final phone = await open(tester);
      await phone.write('ship it');
      final leaves = phone.leaving = Completer<bool>();
      await phone.tapSend();
      await tester.enterText(_box, 'and the');
      await tester.pump();
      leaves.complete(true);
      await frames(tester);
      expect(phone.sent, ['ship it']);
      expect(phone.holder, _Holder.messageBox);
      expect(phone.typed, 'and the');
      await phone.close();
    }, variant: phoneSystems);

    testWidgets('who typed on while it was still heard', (tester) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      final heard = await phone.speakSlowly();
      await tester.enterText(_box, 'half a thought');
      await tester.pump();
      heard.complete('run the tests');
      await frames(tester);
      expect(phone.sent, ['run the tests']);
      expect(phone.holder, _Holder.messageBox);
      expect(phone.typed, 'half a thought');
      await phone.close();
    });

    testWidgets('who reads what was said before', (tester) async {
      final phone = await open(tester);
      await phone.write('ship it');
      final leaves = phone.leaving = Completer<bool>();
      await phone.tapSend();
      await phone.up(900);
      final was = phone.lines;
      leaves.complete(true);
      await frames(tester);
      expect(phone.sent, ['ship it']);
      phone.still(was);
      await phone.close();
    });

    for (final (what, dy) in [('rests on', 0.0), ('drags', 60.0)]) {
      testWidgets('a finger that $what the chat', (tester) async {
        final phone = await open(tester);
        await phone.up(900);
        await phone.write('ship it');
        final leaves = phone.leaving = Completer<bool>();
        await phone.tapSend();
        final finger = await tester.startGesture(phone.middle);
        await finger.moveBy(Offset(0, dy));
        await finger.moveBy(Offset(0, dy));
        await tester.pump();
        final was = phone.lines;
        leaves.complete(true);
        await frames(tester, count: 2);
        expect(phone.sent, ['ship it']);
        phone.still(was);
        await finger.up();
        await phone.close();
      });
    }
  });

  testWidgets('with a keyboard of its own the phone types on after a message '
      'that went', (tester) async {
    final phone = await open(tester);
    await phone.up(900);
    await tester.tap(_box);
    await tester.enterText(_box, 'ship it');
    await tester.pump();
    await phone.tapSend();
    await frames(tester);
    expect(phone.sent, ['ship it']);
    expect(phone.offset, 0);
    expect(phone.holder, _Holder.messageBox);
    await phone.close();
  });

  group('in a chat only the message box asks for it:', () {
    for (final (what, engine, screen) in [
      ('a question a tap cannot answer', 'claude', _askSeveral),
      ('a question in the queue', 'codex', _queued),
    ]) {
      testWidgets('$what, and it still raises the terminal\'s, once', (
        tester,
      ) async {
        final phone = await open(tester, engine: engine);
        await phone.asks(screen);
        expect(phone.holder, _Holder.nobody);

        await phone.showsChat(false);
        await frames(tester);
        expect(phone.holder, _Holder.terminal);
        raiseKeyboard(tester);
        await frames(tester);
        await tester.ensureVisible(find.text('▾'));
        await tester.pump();
        await tester.tap(find.text('▾'));
        await phone.keyboardFalls();
        expect(phone.holder, _Holder.nobody);

        await phone.showsChat(true);
        await phone.showsChat(false);
        await frames(tester);
        expect(phone.holder, _Holder.nobody, reason: 'once a question');
        await phone.close();
      });

      testWidgets('$what that is gone asks for nothing in the terminal', (
        tester,
      ) async {
        final phone = await open(tester, engine: engine);
        await phone.asks(screen);
        await phone.asks('\x1b[H\x1b[2J> ');
        await frames(tester);
        await phone.showsChat(false);
        await frames(tester);
        expect(phone.holder, _Holder.nobody);
        await phone.close();
      });

      testWidgets('$what while typing leaves the message box its keyboard', (
        tester,
      ) async {
        final phone = await open(tester, engine: engine);
        await phone.write('half a tho');
        await phone.asks(screen);
        expect(phone.holder, _Holder.messageBox);
        expect(phone.typed, 'half a tho');
        await phone.close();
      });
    }

    testWidgets("a first session's task, which the terminal then opens over", (
      tester,
    ) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt('');
      await frames(tester);
      expect(phone.holder, _Holder.nobody);
      expect(phone.keys.toString(), isEmpty);

      await phone.showsChat(false);
      await frames(tester);
      expect(phone.keys.toString(), firstTaskIdeas.first);
      expect(phone.holder, _Holder.terminal);
      await phone.close();
    });

    testWidgets('back from another app', (tester) async {
      final phone = await open(tester);
      await phone.write('half a tho');
      final binding = tester.binding;
      binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      lowerKeyboard(tester);
      await frames(tester);
      tester.testTextInput.log.clear();
      binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await frames(tester);
      expect([
        for (final call in tester.testTextInput.log)
          if (call.method == 'TextInput.show') call,
      ], isEmpty);
      expect(phone.typed, 'half a tho');
      await phone.showsChat(false);
      await frames(tester);
      expect(phone.holder, _Holder.nobody);
      await phone.close();
    }, variant: phoneSystems);
  });

  group("a first session's chat:", () {
    const ready = 'Explain this project to me';

    /// The keys that empty a prompt (`TerminalSession.clearPrompt`), and nothing else.
    final cleared = matches(RegExp('^\x0b+\x15+\$'));

    for (final engine in ['claude', 'codex', 'opencode']) {
      testWidgets('what is typed replaces the task ready in the prompt of '
          '$engine, and only the first time', (tester) async {
        final phone = await open(tester, firstTask: true, engine: engine);
        phone.drawPrompt(ready);
        await phone.write('make a page');
        await phone.tapSend();
        await frames(tester);
        expect(phone.sent, ['make a page']);
        expect(phone.keysBefore, [cleared]);
        expect(phone.typed, isEmpty);

        phone.drawPrompt('');
        await phone.write('and a test');
        await phone.tapSend();
        await frames(tester);
        expect(phone.sent, ['make a page', 'and a test']);
        expect(phone.keysBefore, [cleared, isEmpty]);
        await phone.close();
      });

      testWidgets('what is said is recorded, and replaces the task ready in '
          'the prompt of $engine', (tester) async {
        final phone = await open(tester, firstTask: true, engine: engine);
        phone.drawPrompt(ready);
        await phone.speak('add a login page');
        await frames(tester);
        expect(phone.mic.recorder.starts, 1);
        expect(phone.sent, ['add a login page']);
        expect(phone.keysBefore, [cleared]);
        await phone.close();
      });
    }

    testWidgets('words that look like something pasted are words', (
      tester,
    ) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt(ready);
      await phone.write('[Image #1] is too dark');
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, ['[Image #1] is too dark']);
      expect(phone.keysBefore, [cleared]);
      await phone.close();
    });

    testWidgets('a message that did not go, then one refused, stays in the '
        'message box', (tester) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt(ready);
      await phone.write('make a page');
      phone.goes = false;
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, isEmpty);
      expect(phone.typed, 'make a page');

      phone.goes = true;
      await phone.tapSend();
      await frames(tester);
      expect(phone.keysBefore, [cleared, cleared]);
      await phone.event('message_outcome', {
        'messageId': phone.conn.frames
            .lastWhere((frame) => frame.$1 == 'message')
            .$2['messageId'],
        'state': 'refused',
        'message': 'Answer it first, then send the message again.',
      });
      await tester.pump(const Duration(seconds: 1));
      expect(phone.typed, 'make a page');
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, ['make a page', 'make a page']);
      expect(phone.keysBefore, [cleared, cleared, isEmpty]);
      await phone.close();
    });

    testWidgets('no key reaches a question open there', (tester) async {
      final phone = await open(tester, firstTask: true);
      await phone.write('make a page');
      await phone.asks(_askYesNo);
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, ['make a page']);
      expect(phone.keysBefore, ['']);
      await phone.close();
    });

    testWidgets('an engine whose prompt the phone cannot clear is sent to as '
        'ever', (tester) async {
      final phone = await open(tester, firstTask: true, engine: 'cursor');
      await phone.write('make a page');
      await phone.tapSend();
      await frames(tester);
      expect(phone.sent, ['make a page']);
      expect(phone.keysBefore, ['']);
      await phone.close();
    });

    testWidgets('no key reaches a question that opens as what was said is '
        'heard', (tester) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt(ready);
      final heard = await phone.speakSlowly();
      phone.session('a').terminal.write(_askYesNo);
      heard.complete('add a login page');
      // Before the page has read the question off the terminal.
      await frames(
        tester,
        count: 3,
        duration: const Duration(milliseconds: 20),
      );
      expect(phone.sent, ['add a login page']);
      expect(phone.keysBefore, ['']);
      await phone.close();
    });

    for (final (engine, prompt, marks) in [
      ('claude', '', false),
      ('opencode', ready, false),
      // The keys that empty the task are the app's own (#6217): the words after them are the person's.
      ('claude', '', true),
    ]) {
      testWidgets(
        'what is said here, then taken to the keyboard by a tap on '
        "the terminal, stands in $engine's prompt alone"
        "${marks ? ", its clear the app's on a computer that reads marks" : ''}",
        (tester) async {
          final phone = await open(
            tester,
            firstTask: true,
            engine: engine,
            marks: marks,
          );
          phone.drawPrompt(prompt);
          await phone.beginToSpeak();
          await phone.showsChat(false);
          phone.drawPrompt(prompt);
          await frames(tester);
          expect(phone.voice.status, VoiceInputStatus.listening);
          phone.mic.stt.replies.add('add a login page');
          // The prompt is its second row, and the terminal stands low, its last row at the foot of the screen.
          await tester.tapAt(
            tester.getTopLeft(find.byType(TerminalView)) +
                const Offset(100, 24),
          );
          await frames(tester);
          final cleared = RegExp('^\x0b+\x15+\$');
          if (marks) {
            expect(phone.appKeys.toString(), matches(cleared));
            expect(phone.keys.toString(), 'add a login page');
          } else {
            expect(
              phone.keys.toString(),
              matches(RegExp('^\x0b+\x15+add a login page\$')),
            );
            expect(phone.appKeys.toString(), isEmpty);
          }
          expect(phone.holder, _Holder.terminal);
          await phone.close();
        },
      );
    }

    testWidgets('the microphone refused: nothing goes, and the task stays', (
      tester,
    ) async {
      final phone = await open(tester, firstTask: true);
      phone.drawPrompt(ready);
      phone.mic.recorder.permitted = false;
      await tester.tap(find.byType(ChatMicButton));
      await frames(tester);
      expect(phone.voice.status, VoiceInputStatus.unavailable);
      expect(phone.sent, isEmpty);
      expect(phone.keys.toString(), isEmpty);
      expect(phone.app.firstSessionLine, isNotNull);
      await phone.close();
    });

    testWidgets('a take begun in the terminal is what was said as it ends '
        'here', (tester) async {
      final phone = await open(tester, firstTask: true);
      await phone.showsChat(false);
      phone.mic.stt.replies.add('add a login page');
      await tester.tap(find.byType(VoiceMicButton));
      await tester.pump();
      phone.drawPrompt(ready);
      await frames(tester);
      await phone.showsChat(true);
      await tester.tap(find.byType(ChatMicButton));
      await frames(tester);
      expect(phone.mic.recorder.starts, 1);
      expect(phone.sent, ['add a login page']);
      expect(phone.keysBefore, [cleared]);
      await phone.close();
    });

    for (final ended in [true, false]) {
      testWidgets('a take begun here is still what was said as it '
          '${ended ? 'ends' : 'is thrown away'} in the terminal, whose '
          'keyboard waits for it', (tester) async {
        final phone = await open(tester, firstTask: true);
        phone.drawPrompt('');
        phone.mic.stt.replies.add('add a login page');
        await tester.tap(find.byType(ChatMicButton));
        await tester.pump();
        expect(phone.mic.recorder.starts, 1);
        await phone.showsChat(false);
        phone.drawPrompt('');
        await frames(tester);
        expect(phone.holder, _Holder.nobody);
        expect(phone.keys.toString(), isEmpty);
        expect(phone.voice.status, VoiceInputStatus.listening);

        if (ended) {
          await tester.tap(find.byType(VoiceMicButton));
          await frames(tester);
          expect(phone.sent, ['add a login page']);
          expect(phone.keysBefore, [cleared]);
          expect(phone.holder, _Holder.nobody);
        } else {
          await tester.drag(find.byType(VoiceMicButton), const Offset(0, 60));
          await frames(tester);
          expect(phone.sent, isEmpty);
          expect(phone.keys.toString(), ready);
          expect(phone.holder, _Holder.terminal);
        }
        await phone.close();
      });
    }
  });

  group("another account's agent:", () {
    /// Ann's `Fix login`, which Pat can control, as chat on Pat's phone.
    Future<(tab.SharedTabPhone, _Glass)> openShared(
      WidgetTester tester, {
      String screen = 'prompt> ',
      Phone size = smallPhone,
    }) async {
      await chatViewStore.setChatByDefault(false);
      final phone = tab.SharedTabPhone();
      await phone.launch(tester);
      await phone.openShared(tester, 'Fix login');
      await phone.ownerAnswers(tester, screen: screen);
      await tab.openSheet(tester);
      await tester.tap(find.text('Show chat'));
      await tester.pump(const Duration(milliseconds: 500));
      phone.windows.last.requests
          .lastWhere((asked) => asked.type == 'observer_chat_read')
          .answer
          .complete({'requestId': 'r1', 'events': chatRows(60), 'more': false});
      await frames(tester);
      setPhone(tester, size);
      await frames(tester);
      return (phone, _Glass(tester));
    }

    shared.ScriptedRequest send(tab.SharedTabPhone phone) => phone
        .windows
        .last
        .requests
        .lastWhere((asked) => asked.type == 'observer_chat_send');

    testWidgets('a drag and a tap close it', (tester) async {
      final (phone, glass) = await openShared(tester);
      await glass.write('half a tho');
      await tester.drag(glass.list, const Offset(0, 60));
      await tester.pump();
      await glass.expectClosed();
      await glass.openKeyboard();
      await tester.tapAt(glass.middle);
      await tester.pump();
      await glass.expectClosed();
      expect(glass.typed, 'half a tho');
      await phone.shutDown(tester);
    });

    testWidgets('a message that went closes it, and the chat goes to its end', (
      tester,
    ) async {
      final (phone, glass) = await openShared(tester);
      await glass.up(600);
      await glass.write('ship it');
      await glass.tapSend();
      expect(glass.holder, _Holder.messageBox, reason: 'not answered yet');
      expect(glass.offset, greaterThan(500));
      send(phone).answer.complete({'requestId': 'r2', 'ok': true});
      await tester.pump();
      await glass.expectClosed();
      expect(glass.typed, isEmpty);
      expect(glass.offset, 0);
      await phone.shutDown(tester);
    });

    for (final (what, :typed, :caret, :left, :caretLeft) in [
      (
        'goes from before what was typed on',
        typed: 'ship it and the next one',
        caret: 'ship it and'.length,
        left: 'and the next one',
        caretLeft: 'and'.length,
      ),
      (
        'takes a caret in it to the start of what was typed on',
        typed: 'ship it\n\nand the next one',
        caret: 'ship'.length,
        left: 'and the next one',
        caretLeft: 0,
      ),
      (
        'leaves a word that only begins as it ends',
        typed: 'ship items',
        caret: 'ship items'.length,
        left: 'ship items',
        caretLeft: 'ship items'.length,
      ),
      (
        'leaves anything else that was typed since',
        typed: 'the next one, then ship it',
        caret: 'the next'.length,
        left: 'the next one, then ship it',
        caretLeft: 'the next'.length,
      ),
    ]) {
      testWidgets('one that went late $what, and leaves who types it', (
        tester,
      ) async {
        final (phone, glass) = await openShared(tester);
        await glass.write('ship it');
        await glass.tapSend();
        await tester.enterText(_box, typed);
        final field = tester.widget<EditableText>(_box).controller;
        field.selection = TextSelection.collapsed(offset: caret);
        await tester.pump();
        send(phone).answer.complete({'requestId': 'r2', 'ok': true});
        await frames(tester);
        expect(glass.typed, left);
        expect(field.selection, TextSelection.collapsed(offset: caretLeft));
        expect(glass.holder, _Holder.messageBox);
        await phone.shutDown(tester);
      });
    }

    testWidgets('Answer in terminal pressed slowly closes it: the terminal '
        'does not have it', (tester) async {
      final (phone, glass) = await openShared(
        tester,
        screen: _askYesNo,
        size: largePhone,
      );
      await glass.write('half a tho');
      await glass.pressSlowly(find.text('Answer in terminal'));
      expect(find.byType(ChatComposer), findsNothing);
      await glass.expectClosed();
      await phone.shutDown(tester);
    });

    testWidgets(
      'a take carried over from another agent goes as it opens: no mic '
      'is here to end it',
      (tester) async {
        // The microphone question stays open: the take is on its way.
        const microphone = MethodChannel('com.llfbandit.record/messages');
        final messenger = tester.binding.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(
          microphone,
          (call) => call.method == 'hasPermission'
              ? Completer<bool>().future
              : Future.value(),
        );
        addTearDown(() => messenger.setMockMethodCallHandler(microphone, null));
        final (phone, glass) = await openShared(tester);
        final voice = tester
            .widget<TerminalPage>(find.byType(TerminalPage).hitTestable())
            .voice;
        unawaited(voice.startListening());
        expect(voice.status, VoiceInputStatus.starting);
        await glass.openKeyboard();
        expect(voice.isIdle, isTrue);
        await phone.shutDown(tester);
      },
    );

    testWidgets('its window lost while typing, and back: nothing typed reaches '
        'the terminal under the chat', (tester) async {
      final (phone, glass) = await openShared(tester);
      await glass.write('half a tho');
      final window = phone.windows.last..lose();
      await frames(tester);
      expect(find.byType(ChatComposer), findsNothing);
      expect(glass.holder, _Holder.nobody);
      final waits = find.byType(CircularProgressIndicator).hitTestable();
      expect(TerminalLook.on(tester.element(waits)), isFalse);
      await phone.carried(tester);
      await phone.ownerAnswers(tester);
      await frames(tester);
      expect(phone.windows.last, window);
      expect(find.byType(ChatComposer), findsOneWidget);
      await glass.expectClosed();
      final typed = window.bytes.length;
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump(const Duration(milliseconds: 50));
      expect(window.bytes, hasLength(typed));
      await phone.shutDown(tester);
    });

    testWidgets('why it did not go is in sight over a long message, on the '
        'smallest phone', (tester) async {
      final (phone, glass) = await openShared(tester, size: smallestPhone);
      await glass.write([for (var i = 0; i < 6; i++) 'line $i'].join('\n'));
      await glass.tapSend();
      send(phone).answer.completeError(
        WsRequestFailure(
          responseType: 'observer_chat_send_result',
          code: 'VIEW_ONLY',
        ),
      );
      await tester.pump();
      await tester.pump();
      final line = tester.getRect(find.text('✗ View only').hitTestable());
      expect(
        line.bottom,
        lessThanOrEqualTo(tester.getRect(find.byType(ChatComposer)).top),
      );
      expect(line.height, greaterThan(10));
      await phone.shutDown(tester);
    });

    testWidgets('one that did not leaves all as it is, its line over the '
        'message box and under the question and ↓', (tester) async {
      final (phone, glass) = await openShared(tester, screen: _askYesNo);
      await glass.up(600);
      await glass.write('ship it');
      await glass.tapSend();
      final was = glass.lines;
      send(phone).answer.completeError(
        WsRequestFailure(
          responseType: 'observer_chat_send_result',
          code: 'VIEW_ONLY',
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(glass.holder, _Holder.messageBox);
      expect(glass.typed, 'ship it');
      glass.still(was);

      final line = tester.getRect(find.byType(ChatFlash));
      expect(find.text('✗ View only'), findsOneWidget);
      expect(TerminalLook.on(tester.element(find.byType(ChatFlash))), isFalse);
      expect(toEnd, findsOneWidget);
      expect(find.text('Proceed?'), findsOneWidget);
      expect(line.top, tester.getRect(find.byType(ChatTranscriptView)).bottom);
      expect(
        line.bottom,
        lessThanOrEqualTo(tester.getRect(find.byType(ChatComposer)).top),
      );
      await tester.pump(const Duration(seconds: 2));
      expect(find.byType(ChatFlash), findsNothing);
      await phone.shutDown(tester);
    });
  });
}
