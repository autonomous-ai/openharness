import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../app_lifecycle_fixture.dart';
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson;
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

const _shiftTab = '\x1b[Z';
const _ctrlK = '\x0b';
const _ctrlU = '\x15';

/// Claude Code's footer once Shift+Tab has moved it to Accept edits.
const _acceptEdits = '\r\n⏵⏵ accept edits on (shift+tab to cycle)';

/// Claude Code drawing its next mode at Shift+Tab.
String? _claudeCycles(String keys) =>
    keys.contains(_shiftTab) ? _acceptEdits : null;

/// A screen that never answers a key.
String? _still(String keys) => null;

/// Codex's `/permissions`, as Codex 0.167 draws it (`terminal/codex_permission.dart`): the command listed, its menu at
/// Enter with Ask for approval under the cursor, and that row taken at the next Enter.
String? Function(String keys) _codexMenu() {
  var enters = 0;
  return (keys) {
    if (keys.contains('/permissions')) {
      return '/permissions\r\n› /permissions  choose what Codex is allowed to do';
    }
    if (keys != '\r') return null;
    return ++enters == 1
        ? '\x1b[2J\x1b[HUpdate Model Permissions\r\n'
              '› 1. Ask for approval (current)\r\n'
              '  2. Approve for me\r\n'
              '  3. Full Access\r\n'
              '  4. Read Only'
        : '\x1b[2J\x1b[HPermission selection requested: Ask for approval';
  };
}

/// A [WatchComputer] whose terminal shows [engine]'s empty prompt, and that records the keys it is sent among its
/// opens, in order: each as `('input', {'text': …})` in [frames]. It lists one model, and refuses the first pick of it
/// while [busy], as a prompt that holds words does.
class _Computer extends WatchComputer {
  _Computer(
    Map<String, Map<String, dynamic>> answers,
    Map<String, dynamic>? Function(String, Map<String, dynamic>) respond, {
    this.engine = 'claude',
  }) : super(screen: '❯ ', answers: answers, respond: respond);

  final String engine;

  /// What the agent draws for the keys it is sent; null draws nothing.
  String? Function(String keys) redraw = _claudeCycles;

  bool busy = false;

  /// The next output frame's number, by stream: its first screen was 0.
  final Map<String, int> _seq = {};

  /// The takes, the keys and the watch opens, in order, a run of keys as one.
  List<String> get steps {
    final steps = <String>[];
    for (final (type, payload) in this.frames) {
      final step = switch (type) {
        'terminal_open' => payload['watch'] == true ? 'watch' : 'take',
        'input' => 'keys',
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
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    final frame = decodeTerminalLocal(bytes);
    if (frame == null || frame.kind != TerminalBinaryKind.input) return true;
    final text = utf8.decode(frame.bytes);
    this.frames.add(('input', {'text': text}));
    if (redraw(text) case final drawn?) {
      unawaited(_draw(frame.streamId, drawn));
    }
    return true;
  }

  Future<void> _draw(String stream, String text) async {
    await Future<void>.delayed(Duration.zero);
    final seq = _seq[stream] = (_seq[stream] ?? 0) + 1;
    await app.handleTerminalBinaryForTest(
      'm',
      encodeTerminalLocal(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.output,
          streamId: stream,
          seq: seq,
          bytes: Uint8List.fromList(utf8.encode(text)),
          compressed: false,
        ),
      )!,
    );
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    final answer = await super.request(
      type,
      payload: payload,
      timeout: timeout,
    );
    if (type == 'agents_list' && engine != 'claude') {
      return {
        'agents': [agentJson('a', engine: engine, sessionId: 'session-a')],
      };
    }
    if (type == 'models_list') {
      return {
        'catalog': [
          {
            'model': 'haiku',
            'name': 'Haiku 4.5',
            'description': 'Fastest for quick answers',
            'efforts': <String>[],
          },
        ],
      };
    }
    if (type == 'agent_update' && busy) {
      busy = false;
      throw const WsRequestFailure(
        responseType: 'agent_update_result',
        code: 'BUSY',
      );
    }
    return answer;
  }
}

/// Agent `a`'s chat, opened by the app itself on a computer that lets a chat only watch.
class _Phone {
  _Phone(this.tester, {String engine = 'claude'})
    : chat = ChatPhone(
        tester,
        line: (answers, respond) => _Computer(answers, respond, engine: engine),
      );

  final WidgetTester tester;
  final ChatPhone chat;

  _Computer get computer => chat.conn as _Computer;
  AppNotifier get app => chat.app;

  Future<void> open() async {
    await chat.openWatched();
    expect(computer.steps, ['watch'], reason: 'the chat watches');
  }

  /// The composer's model chip, which names the engine: the Model sheet.
  Future<void> openSheet() async {
    await tester.tap(
      find.descendant(
        of: find.byType(ChatComposer),
        matching: find.text(computer.engine == 'codex' ? 'Codex' : 'Claude'),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
  }

  Future<void> tapRow(String label) async {
    await tester.ensureVisible(find.text(label));
    await tester.pump();
    await tester.tap(find.text(label));
    await tester.pump();
  }

  /// Model sheet ▸ a pick the computer refuses for the words in the prompt ▸ Clear prompt. [opened]: the sheet is up.
  Future<void> clearPrompt({bool opened = false}) async {
    computer.busy = true;
    if (!opened) await openSheet();
    await tapRow('Haiku 4.5');
    await tester.pump();
    expect(find.text(AppNotifier.agentModelBusy), findsOneWidget);
    await tester.tap(find.text('Clear prompt'));
    await tester.pump();
  }

  /// Time goes on, until [done] or [limit] tenths of a second: what the test expects then says which.
  Future<void> until(bool Function() done, {int limit = 100}) async {
    for (var i = 0; i < limit && !done(); i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  /// The row's take is let go: the terminal is watched again.
  void watchedAgain() {
    expect(computer.opened.last['watch'], isTrue, reason: 'let go');
    expect(computer.takeovers, hasLength(1));
    final session = app.paneOfAgent('m', 'a')!.session!;
    expect(session.watchOnly, isTrue);
  }

  Future<void> close() => chat.close();
}

/// A chat that only watches the computer's terminal takes it for a row that needs its keys, and lets go after (#6210):
/// when the row is done, when it fails, and when the app or the page goes away in the middle of it. No tile stays held
/// by a phone in a pocket.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  testWidgets(
    'the permission mode takes the terminal for its keys and lets go',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      await phone.openSheet();

      await phone.tapRow('Accept edits');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
      expect(phone.computer.keys, contains(_shiftTab));
      phone.watchedAgain();
      expect(find.textContaining("doesn't offer that mode"), findsNothing);
      await phone.close();
    },
  );

  testWidgets('the permission mode lets go when it fails', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    phone.computer.redraw = _still;
    await phone.openSheet();

    await phone.tapRow('Accept edits');
    await phone.until(
      () => find
          .text(
            "Claude Code here doesn't offer that mode. Start a new harness in it.",
          )
          .evaluate()
          .isNotEmpty,
    );
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets(
    "Codex's permission mode takes the terminal for /permissions and lets go",
    (tester) async {
      final phone = _Phone(tester, engine: 'codex');
      await phone.open();
      phone.computer.redraw = _codexMenu();
      await phone.openSheet();

      await phone.tapRow('Ask first');
      await phone.until(() => phone.computer.steps.length >= 4);
      await frames(tester);

      expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
      expect(phone.computer.keys, startsWith('/permissions'));
      phone.watchedAgain();
      expect(find.textContaining("Codex didn't take it"), findsNothing);
      await phone.close();
    },
  );

  testWidgets('two rows that overlap let go once, when the last of them ends', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    // The mode never shows: the permission change goes on pressing for 9 s.
    phone.computer.redraw = _still;
    await phone.openSheet();
    await phone.tapRow('Accept edits');
    await phone.until(() => phone.computer.steps.contains('keys'));

    // Clear prompt meanwhile, which ends first.
    await phone.clearPrompt(opened: true);
    await phone.until(() => phone.computer.keys.contains(_ctrlK));
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(phone.computer.steps, ['watch', 'take', 'keys'], reason: 'held');
    expect(phone.app.paneOfAgent('m', 'a')!.session!.acceptsInput, isTrue);

    await phone.until(
      () =>
          find.textContaining("doesn't offer that mode").evaluate().isNotEmpty,
    );
    await frames(tester);
    expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets(
    'two rows that overlap across a rebuilt page let go once, when the last ends',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      // The mode never shows: the permission change goes on pressing for 9 s.
      phone.computer.redraw = _still;
      await phone.openSheet();
      await phone.tapRow('Accept edits');
      await phone.until(() => phone.computer.steps.contains('keys'));

      // The page is built again, as the pager does, and Clear prompt from it, which ends first.
      await tester.pumpWidget(const SizedBox());
      await phone.chat.show();
      await phone.clearPrompt();
      await phone.until(() => phone.computer.keys.contains(_ctrlK));
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);
      expect(phone.computer.steps, ['watch', 'take', 'keys'], reason: 'held');
      expect(phone.app.paneOfAgent('m', 'a')!.session!.acceptsInput, isTrue);

      await phone.until(() => phone.computer.steps.last == 'watch');
      await frames(tester);
      expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
      phone.watchedAgain();
      await phone.close();
    },
  );

  testWidgets('Clear prompt takes and lets go', (tester) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.clearPrompt();
    await phone.until(() => phone.computer.steps.length >= 4, limit: 50);
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
    expect(phone.computer.keys, allOf(contains(_ctrlK), contains(_ctrlU)));
    phone.watchedAgain();
    await phone.close();
  });

  testWidgets('a take lets go when the app goes away in the middle of it', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    // The screen never answers the keys.
    phone.computer.redraw = _still;
    phone.app.status = AppStatus.authenticated;
    final shell = ShellLifecycle(phone.app);
    addTearDown(shell.dispose);
    await phone.openSheet();

    await phone.tapRow('Accept edits');
    await phone.until(() => phone.computer.steps.contains('keys'));
    lifecycleTo(AppLifecycleState.paused);
    await tester.pump();

    expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
    // The row runs out in the pocket, and the phone comes back.
    await tester.pump(const Duration(seconds: 12));
    lifecycleTo(AppLifecycleState.resumed);
    await tester.pump();
    await frames(tester);

    expect(phone.computer.steps.last, 'watch');
    phone.watchedAgain();
    expect(
      phone.app.paneOfAgent('m', 'a')!.session!.watching,
      isTrue,
      reason: 'it only watches',
    );
    await phone.close();
  });

  testWidgets('a take lets go when the page goes away in the middle of it', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.clearPrompt();
    await phone.until(() => phone.computer.steps.contains('keys'), limit: 50);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);

    expect(phone.computer.steps, ['watch', 'take', 'keys', 'watch']);
    phone.watchedAgain();
    await phone.close();
  });
}
