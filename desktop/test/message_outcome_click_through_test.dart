/// A message from the message box that couldn't be delivered says so, and its text comes back (#6057).
library;

import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/attached_task_delivery.dart';
import 'package:harness/state/harness_attachments.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart' show TerminalKey;

typedef _Json = Map<String, dynamic>;

const _text = 'also update the changelog';

/// Harness's words, as `cli/src/lib/messageHolds.ts` says them: `messageHoldText`, `messageWaitsText` and
/// `messageWithheldText`, its longest.
const _refusal =
    'Claude Code is asking for permission. Answer it first, in the app or in its terminal, then send the message again.';
const _waits =
    'Claude Code asked for permission just as your message was typed. Answer it, and your message is sent.';
const _inPrompt =
    "Claude Code asked you a question just as your message was typed, so it was not sent; it waits in Claude Code's "
    'prompt. Answer the question in the app or in its terminal, then press Enter in its terminal to send the message, '
    'or clear it there.';

/// And for one it can't confirm (`cli/src/lib/sessionInput.ts`).
const _unsure =
    'The message delivery could not be confirmed. Check the agent before trying again.';

/// The app's own.
const _waiting = 'Waiting to send';
const _notKnown = 'This may not have been sent. Check the agent first.';

/// Any line about a message, whosever words it has.
final _anyLine = find.textContaining(
  RegExp(
    '$_waiting|messages waiting|may not have been sent|[Tt]he message|[Yy]our message',
  ),
);

/// The computer `m1`, as its Harness answers the app.
class _Computer extends WsConn {
  _Computer()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm1',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// What it says it can do; null for a read that fails.
  _Json? features = {'noTakeover': true, 'messageOutcome': true};

  final agents = [
    for (final id in ['a1', 'a2'])
      {
        'id': id,
        'name': id,
        'engine': 'claude',
        'sessionId': 's-$id',
        'status': 'active',
        'terminal': {'available': true},
      },
  ];

  /// While set, its list of agents is still on its way.
  Completer<List<_Json>>? listing;

  /// What was asked in `a1`'s conversation, and how long before the app reads it.
  final conversation = <({String ask, Duration ago})>[];

  /// The conversations the app read the end of, in order.
  final tails = <Object?>[];

  @override
  bool get isReady => true;

  @override
  void wake(String reason) {}

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<bool> sendTerminalFrame(String type, _Json payload) async => true;

  @override
  Future<_Json> request(
    String type, {
    _Json payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    'terminal_capabilities' => {
      'protocolVersion': TerminalSession.protocolVersion,
      'backend': 'tmux',
      'available': true,
      'features': features ?? (throw const WsRequestTimeout('fixture')),
    },
    'agents_list' => {'agents': await listing?.future ?? agents},
    'session_tail' => _tail(payload),
    _ => const {},
  };

  _Json _tail(_Json payload) {
    tails.add(payload['sessionId']);
    final now = clock.now();
    return {
      'rows': [
        for (final (turn, row) in conversation.indexed)
          {
            'turn': turn,
            'at': now.subtract(row.ago).millisecondsSinceEpoch,
            'ask': row.ask,
            'answer': '',
          },
      ],
      'hasMore': false,
      'total': conversation.length,
      'now': now.millisecondsSinceEpoch,
    };
  }
}

/// A pane on [computer]'s agents `a1` and `a2`, which shows `a1`, with the message box a person types in.
class _Desk {
  _Desk(this.tester, {bool local = false, bool outcomes = true}) {
    final machine = Machine(
      machineId: 'm1',
      authMode: MachineAuthMode.remote,
      name: 'm1',
      status: 'online',
    );
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(),
      configStore: null,
      connectionForTest: (_) => computer,
    )..machines = [machine];
    app.machineStates['m1'] = MachineState(machine)
      ..localOnly = local
      ..localEndpoint = local
          ? LocalCliEndpoint(
              computerId: 'm1',
              wsUri: Uri.parse('ws://fixture.invalid'),
              protocolVersion: 1,
              terminalProtocolVersion: 3,
            )
          : null
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..agents = [for (final agent in computer.agents) Agent.fromJson(agent)]
      ..messageOutcomeAvailable = outcomes;
  }

  final WidgetTester tester;
  final computer = _Computer();
  late final AppNotifier app;
  final _panes = <String, TerminalPane>{};
  final _shown = ValueNotifier('a1');
  int _streams = 0;

  /// Every `message` the computer was sent, in order.
  final sent = <_Json>[];

  /// While set, a message is still on its way out.
  Completer<bool>? leaving;

  Future<void> open({
    String? firstTask,
    double width = 900,
    bool boxOpen = true,
  }) async {
    for (final id in ['a1', 'a2']) {
      await openPane(id, boxOpen: boxOpen);
    }
    _panes['a1']!.firstTask = firstTask;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: width,
            height: 500,
            child: ListenableBuilder(
              listenable: Listenable.merge([app, _shown]),
              builder: (context, _) {
                final pane = _panes[_shown.value]!;
                // As `PaneGrid` gives a pane to its panel.
                return TerminalPanel(
                  notifier: app,
                  session: pane.session!,
                  focused: true,
                  composerVisible: pane.composerVisible,
                  firstTask: pane.firstTask,
                  onFirstTaskSubmitted: pane.firstTask == null
                      ? null
                      : () => pane.firstTask = '',
                  onToggleComposer: () => app.toggleComposer(pane.id),
                );
              },
            ),
          ),
        ),
      ),
    );
    await settle();
    expect(_panes['a1']!.session!.acceptsInput, isTrue);
  }

  Future<void> openPane(String agentId, {bool boxOpen = true}) async {
    final session = _session(agentId);
    _panes[agentId] = app.adoptSessionForTest(session)
      ..composerVisible = boxOpen;
    await session.open();
  }

  TerminalSession get session => _panes[_shown.value]!.session!;

  /// A terminal whose computer answers each open at once with a screen, so the box takes a message.
  TerminalSession _session(String agentId) {
    late final TerminalSession session;
    session = TerminalSession(
      machineId: 'm1',
      agentId: agentId,
      agentName: agentId,
      engineId: 'claude',
      client: const TerminalClientDescriptor(kind: 'desktop', name: 'Fixture'),
      send: (type, payload) async {
        if (type == 'message') {
          sent.add(Map.of(payload));
          return await leaving?.future ?? true;
        }
        if (type == 'terminal_open') {
          scheduleMicrotask(() => _answerOpen(session, payload));
        }
        if (type == 'terminal_chunked_upload_begin') {
          scheduleMicrotask(
            () => session.handleFrame('terminal_chunked_upload_begin_result', {
              'streamId': payload['streamId'],
              'accepted': true,
            }),
          );
        }
        return true;
      },
      sendBinary: (frame) async {
        final pasted = switch (frame.kind) {
          TerminalBinaryKind.pasteFile => 'terminal_paste_file_result',
          TerminalBinaryKind.imagePaste => 'terminal_paste_image_result',
          _ => null,
        };
        if (pasted != null) {
          scheduleMicrotask(
            () => session.handleFrame(pasted, {'streamId': frame.streamId}),
          );
        }
        return true;
      },
    );
    return session;
  }

  Future<void> _answerOpen(TerminalSession session, _Json open) async {
    final streamId =
        '00000000-0000-0000-0000-${'${++_streams}'.padLeft(12, '0')}';
    await session.handleFrame('terminal_ready', {
      'requestId': open['requestId'],
      'protocolVersion': TerminalSession.protocolVersion,
      'streamId': streamId,
      'agentId': session.agentId,
    });
    await session.handleBinary(
      TerminalBinaryFrame(
        kind: TerminalBinaryKind.keyframe,
        streamId: streamId,
        seq: 0,
        bytes: Uint8List.fromList(utf8.encode(r'$ ')),
        compressed: false,
        cols: open['cols'] as int,
        rows: open['rows'] as int,
      ),
    );
  }

  /// Lets what was asked and answered land; no time passes.
  Future<void> settle() async {
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
  }

  Future<void> wait(int milliseconds) async {
    await tester.pump(Duration(milliseconds: milliseconds));
    await settle();
  }

  final _field = find.descendant(
    of: find.byType(TerminalComposer),
    matching: find.byType(TextField),
  );

  TextEditingController get _controller =>
      tester.widget<TextField>(_field).controller!;

  /// What the message box holds.
  String get box => _controller.text;

  int get caret => _controller.selection.baseOffset;

  Future<void> type(String text) async {
    await tester.enterText(_field, text);
    await settle();
  }

  Future<void> enter() async {
    await tester.tap(_field);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await settle();
  }

  /// Types [text] and sends it: the message the computer got.
  Future<_Json> send(String text) async {
    await type(text);
    await enter();
    expect(sent.last['content'], text);
    expect(box, '');
    return sent.last;
  }

  Future<void> event(String type, String agentId, _Json payload) async {
    await app.handleMachineEventForTest('m1', {
      'type': type,
      'agentId': agentId,
      'dbSessionId': 's-$agentId',
      'payload': payload,
    });
    await settle();
  }

  /// The computer says what became of [message].
  Future<void> outcome(_Json message, String state, [String? words]) =>
      event('message_outcome', message['agentId'] as String, {
        // An app that gives no id yet still hears the frame, so a test fails on what it shows.
        'messageId': message['messageId'] ?? 'none',
        'state': state,
        'message': ?words,
      });

  Future<void> loseConnection() async {
    app.connectionStatusForTest('m1', ConnectionStatus.reconnecting);
    await wait(500);
  }

  /// The computer is back, and `a1`'s terminal with it.
  Future<void> reconnect() async {
    app.connectionStatusForTest('m1', ConnectionStatus.connected);
    await settle();
    expect(_panes['a1']!.session!.acceptsInput, isTrue);
  }

  /// The computer goes or is back while the app's connection stays up, as a browser's does.
  Future<void> nodeStatus({required bool online}) async {
    await app.handleMachineEventForTest('m1', {
      'type': 'node_status',
      'payload': {'online': online},
    });
    await settle();
  }

  Future<void> look(String agentId) async {
    _shown.value = agentId;
    await settle();
  }

  Future<void> hideBox() async {
    await tester.tap(find.byType(ComposerGrip));
    await settle();
    expect(find.byType(TerminalComposer), findsNothing);
  }

  /// [words] stand once, right above the message box, and a screen reader hears them.
  void expectLine(String words) {
    final line = find.text(words);
    expect(line, findsOneWidget, reason: 'the line above the message box');
    expect(
      find.ancestor(
        of: line,
        matching: find.byWidgetPredicate(
          (widget) =>
              widget is Semantics && widget.properties.liveRegion == true,
        ),
      ),
      findsOneWidget,
    );
    final at = tester.getRect(line);
    expect(
      at.top,
      greaterThanOrEqualTo(tester.getRect(find.byType(ComposerGrip)).bottom),
    );
    expect(
      at.bottom,
      lessThanOrEqualTo(
        tester
            .getRect(find.byKey(const ValueKey('terminal-composer-surface')))
            .top,
      ),
    );
  }

  void expectNoLine() => expect(_anyLine, findsNothing);

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    _shown.dispose();
  }
}

void main() {
  group('whether a computer says what became of a message', () {
    /// What the app holds once `m1` answered, having held [before].
    Future<bool> read(
      WidgetTester tester,
      _Computer computer, {
      required bool before,
    }) async {
      final machine = Machine(
        machineId: 'm1',
        authMode: MachineAuthMode.remote,
        name: 'm1',
        status: 'online',
      );
      final app = AppNotifier(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => computer,
      )..machines = [machine];
      final state = app.machineStates['m1'] = MachineState(machine)
        ..messageOutcomeAvailable = before;
      app.connectionStatusForTest('m1', ConnectionStatus.connected);
      await tester.pump();
      expect(state.terminalCapabilityLoaded, isTrue);
      final available = state.messageOutcomeAvailable;
      app.dispose();
      return available;
    }

    testWidgets('one that does', (tester) async {
      expect(await read(tester, _Computer(), before: false), isTrue);
    });

    testWidgets('one that does not', (tester) async {
      final computer = _Computer()..features = {'mediaPreview': true};
      expect(await read(tester, computer, before: true), isFalse);
    });

    testWidgets('one whose answer never came', (tester) async {
      final computer = _Computer()..features = null;
      expect(await read(tester, computer, before: true), isFalse);
    });
  });

  testWidgets(
    'a refused message: its words over the box, its text back in it',
    (tester) async {
      final desk = _Desk(tester);
      await desk.open();
      final message = await desk.send(_text);
      desk.expectNoLine();

      await desk.outcome(message, 'refused', _refusal);
      desk.expectLine(_refusal);
      expect(desk.box, _text);
      expect(
        message['messageId'],
        matches(
          RegExp(
            r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
          ),
        ),
      );

      await desk.type('');
      desk.expectNoLine();
      await desk.close();
    },
  );

  testWidgets('text typed since stays under it, and the caret where it was', (
    tester,
  ) async {
    final desk = _Desk(tester);
    await desk.open();
    final message = await desk.send(_text);
    await desk.type('next');
    tester.testTextInput.updateEditingValue(
      const TextEditingValue(
        text: 'next',
        selection: TextSelection.collapsed(offset: 2),
      ),
    );
    await desk.settle();
    expect(desk.caret, 2);

    await desk.outcome(message, 'refused', _refusal);
    expect(desk.box, '$_text\n\nnext');
    expect(desk.caret, '$_text\n\nne'.length);
    await desk.close();
  });

  testWidgets('several come back in the order they were sent', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final first = await desk.send('first');
    final second = await desk.send('second');

    await desk.outcome(second, 'refused', _refusal);
    expect(desk.box, 'second');
    await desk.outcome(first, 'refused', _refusal);
    expect(desk.box, 'first\n\nsecond');
    desk.expectLine(_refusal);
    await desk.close();
  });

  testWidgets(
    "another message's outcome, another agent's, and a turn's error show nothing",
    (tester) async {
      const turnError = 'API Error: 529 Overloaded.';
      final desk = _Desk(tester);
      await desk.open();
      await desk.look('a2');
      final others = await desk.send('for the other agent');
      await desk.look('a1');
      final message = await desk.send(_text);

      Future<void> nothing() async {
        desk.expectNoLine();
        expect(find.text(turnError), findsNothing);
        expect(desk.box, '');
      }

      await desk.outcome(
        {'agentId': 'a1', 'messageId': '6f0c1d5e-2b7a-4c3d-9e8f-0a1b2c3d4e5f'},
        'refused',
        _refusal,
      );
      await nothing();
      await desk.outcome(others, 'refused', _refusal);
      await nothing();
      await desk.event('error', 'a1', {'message': turnError});
      await nothing();
      // What the computer still says of this message for older apps.
      await desk.event('error', 'a1', {'message': _refusal});
      await nothing();

      // Its own is heard, so the silence above was not a deaf app's.
      await desk.outcome(message, 'refused', _refusal);
      desk.expectLine(_refusal);
      expect(desk.box, _text);
      await desk.close();
    },
  );

  testWidgets('one that waits says so after 2 s', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final first = await desk.send('first');
    await desk.wait(1900);
    desk.expectNoLine();
    await desk.wait(200);
    desk.expectLine(_waiting);
    expect(desk.box, '');

    await desk.outcome(first, 'waiting', _waits);
    desk.expectLine(_waits);
    expect(find.text(_waiting), findsNothing);

    final second = await desk.send('second');
    final third = await desk.send('third');
    await desk.wait(2100);
    desk.expectLine('3 messages waiting');
    expect(_anyLine, findsOneWidget);

    for (final message in [first, second, third]) {
      await desk.outcome(message, 'sent');
    }
    desk.expectNoLine();
    expect(desk.box, '');

    await desk.outcome(await desk.send('fourth'), 'sent');
    await desk.wait(2100);
    desk.expectNoLine();
    expect(desk.box, '');
    await desk.close();
  });

  testWidgets("left in the agent's prompt: the words, and the box as it is", (
    tester,
  ) async {
    final desk = _Desk(tester);
    await desk.open();
    final message = await desk.send(_text);
    await desk.type('next');

    await desk.outcome(message, 'in_prompt', _inPrompt);
    desk.expectLine(_inPrompt);
    expect(desk.box, 'next');

    await desk.event('turn_started', 'a1', const {});
    desk.expectNoLine();
    expect(desk.box, 'next');
    await desk.close();
  });

  testWidgets('stopped by the person: nothing', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final message = await desk.send(_text);
    await desk.wait(2100);
    desk.expectLine(_waiting);

    await desk.outcome(message, 'cancelled');
    desk.expectNoLine();
    expect(desk.box, '');
    await desk.close();
  });

  testWidgets('not known: the conversation is read once', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    // The same words, asked long before: they are not this message.
    desk.computer.conversation.add((ask: _text, ago: const Duration(hours: 1)));

    await desk.outcome(await desk.send(_text), 'unknown');
    desk.expectLine(_notKnown);
    expect(desk.box, _text);
    expect(desk.computer.tails, ['s-a1']);

    await desk.type('');
    await desk.outcome(await desk.send('second'), 'unknown', _unsure);
    desk.expectLine(_unsure);
    expect(desk.box, 'second');
    expect(desk.computer.tails, hasLength(2));

    await desk.type('');
    final third = await desk.send('third');
    desk.computer.conversation.add((ask: 'third', ago: Duration.zero));
    await desk.outcome(third, 'unknown', _unsure);
    desk.expectNoLine();
    expect(desk.box, '');
    expect(desk.computer.tails, hasLength(3));
    await desk.close();
  });

  testWidgets(
    'a lost connection with no outcome: read once when the computer is back',
    (tester) async {
      final desk = _Desk(tester);
      await desk.open();
      final first = await desk.send(_text);
      await desk.loseConnection();
      expect(desk.box, '');
      expect(desk.computer.tails, isEmpty);
      await desk.reconnect();
      desk.expectLine(_notKnown);
      expect(desk.box, _text);
      expect(desk.computer.tails, ['s-a1']);

      // It had gone after all.
      await desk.outcome(first, 'sent');
      desk.expectNoLine();
      expect(desk.box, '');

      final second = await desk.send('second');
      await desk.loseConnection();
      await desk.reconnect();
      expect(desk.box, 'second');
      await desk.type('second, please');
      await desk.outcome(second, 'sent');
      expect(desk.box, 'second, please');

      await desk.type('');
      await desk.send('third');
      desk.computer.conversation.add((ask: 'third', ago: Duration.zero));
      await desk.loseConnection();
      await desk.reconnect();
      desk.expectNoLine();
      expect(desk.box, '');
      expect(desk.computer.tails, hasLength(3));
      await desk.close();
    },
  );

  testWidgets(
    'a computer back is asked once its agents are listed: until then a new agent has no conversation here',
    (tester) async {
      final desk = _Desk(tester);
      await desk.open();
      desk.app.stateOf('m1')!.agents = [
        for (final agent in desk.computer.agents)
          Agent.fromJson({...agent, 'sessionId': null}),
      ];
      await desk.send(_text);
      desk.computer.conversation.add((ask: _text, ago: Duration.zero));
      await desk.loseConnection();
      final listing = desk.computer.listing = Completer();
      desk.app.connectionStatusForTest('m1', ConnectionStatus.connected);
      await desk.settle();
      desk.expectNoLine();
      expect(desk.box, '');

      desk.computer.listing = null;
      listing.complete(desk.computer.agents);
      await desk.settle();
      expect(desk.computer.tails, ['s-a1']);
      desk.expectNoLine();
      expect(desk.box, '');
      await desk.close();
    },
  );

  testWidgets('a list that failed and then changed nothing still asks', (
    tester,
  ) async {
    final desk = _Desk(tester);
    await desk.open();
    await desk.send(_text);
    await desk.loseConnection();
    final listing = desk.computer.listing = Completer();
    desk.app.connectionStatusForTest('m1', ConnectionStatus.connected);
    await desk.settle();
    desk.computer.listing = null;
    listing.completeError(StateError('fixture'));
    await desk.settle();
    expect(desk.computer.tails, isEmpty);
    desk.expectNoLine();

    await desk.app.syncAgentsIfChangedForTest('m1');
    await desk.settle();
    expect(desk.computer.tails, ['s-a1']);
    desk.expectLine(_notKnown);
    expect(desk.box, _text);
    await desk.close();
  });

  testWidgets('a computer back on a connection that stayed up is asked once', (
    tester,
  ) async {
    final desk = _Desk(tester);
    await desk.open();
    await desk.send(_text);
    await desk.nodeStatus(online: false);
    expect(desk.computer.tails, isEmpty);
    desk.expectNoLine();

    await desk.nodeStatus(online: true);
    desk.expectLine(_notKnown);
    expect(desk.box, _text);
    expect(desk.computer.tails, ['s-a1']);

    // What is sent after the return is not looked for.
    await desk.type('');
    await desk.send('second');
    await desk.nodeStatus(online: true);
    await desk.app.syncAgentsIfChangedForTest('m1');
    await desk.settle();
    desk.expectNoLine();
    expect(desk.box, '');
    expect(desk.computer.tails, ['s-a1']);
    await desk.close();
  });

  testWidgets(
    'sent again unedited keeps its id; edited, or once its outcome was heard, it gets a new one',
    (tester) async {
      final desk = _Desk(tester);
      await desk.open();
      final first = await desk.send(_text);
      await desk.loseConnection();
      await desk.reconnect();
      expect(desk.box, _text);
      await desk.enter();
      final again = desk.sent.last;
      expect(desk.sent, hasLength(2));
      expect(again['messageId'], isNotNull);
      expect(again['messageId'], first['messageId']);

      await desk.outcome(again, 'refused', _refusal);
      expect(desk.box, _text);
      await desk.enter();
      final heard = desk.sent.last;
      expect(desk.sent, hasLength(3));
      expect(heard['messageId'], isNotNull);
      expect(heard['messageId'], isNot(first['messageId']));

      await desk.loseConnection();
      await desk.reconnect();
      expect(desk.box, _text);
      final edited = await desk.send('$_text, please');
      expect(edited['messageId'], isNotNull);
      expect(edited['messageId'], isNot(heard['messageId']));
      await desk.close();
    },
  );

  testWidgets('a person who looked at another agent finds it', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final message = await desk.send(_text);
    await desk.look('a2');
    await desk.outcome(message, 'refused', _refusal);
    desk.expectNoLine();
    expect(desk.box, '');

    await desk.look('a1');
    desk.expectLine(_refusal);
    expect(desk.box, _text);

    await desk.look('a2');
    desk.expectNoLine();
    expect(desk.box, '');

    await desk.look('a1');
    desk.expectLine(_refusal);
    expect(desk.box, _text);
    await desk.close();
  });

  testWidgets('a hidden message box opens', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final refused = await desk.send(_text);
    await desk.hideBox();
    await desk.outcome(refused, 'refused', _refusal);
    expect(find.byType(TerminalComposer), findsOneWidget);
    desk.expectLine(_refusal);
    expect(desk.box, _text);

    final left = await desk.send('second');
    await desk.hideBox();
    await desk.outcome(left, 'in_prompt', _inPrompt);
    expect(find.byType(TerminalComposer), findsOneWidget);
    desk.expectLine(_inPrompt);
    expect(desk.box, '');
    await desk.close();
  });

  testWidgets("a new agent's first task on this computer", (tester) async {
    const task = 'Build my About You.';
    final desk = _Desk(tester, local: true);
    await desk.open(firstTask: task);
    expect(desk.box, task);
    await desk.enter();
    expect(desk.sent.single['content'], task);
    expect(desk.box, '');

    await desk.outcome(desk.sent.single, 'refused', _refusal);
    desk.expectLine(_refusal);
    expect(desk.box, task);
    await desk.close();
  });

  testWidgets("a new agent's first task with files, on this computer", (
    tester,
  ) async {
    const task = 'What is wrong in this picture?';
    final desk = _Desk(tester, local: true);
    await desk.open(boxOpen: false);
    expect(find.byType(TerminalComposer), findsNothing);
    String? problem = 'pending';
    unawaited(
      deliverAttachedTask(
        desk.app,
        machineId: 'm1',
        agentId: 'a1',
        files: [
          HarnessAttachment('shot.png', Uint8List.fromList([1, 2, 3])),
        ],
        task: task,
      ).then((value) => problem = value),
    );
    await desk.wait(kAttachedTaskSettle.inMilliseconds);
    expect(problem, isNull);
    expect(desk.sent.single['content'], task);
    expect(find.byType(TerminalComposer), findsNothing);

    await desk.outcome(desk.sent.single, 'refused', _refusal);
    desk.expectLine(_refusal);
    expect(desk.box, task);

    // Sent from there, the pane is a terminal alone again.
    await desk.enter();
    expect(desk.sent, hasLength(2));
    expect(desk.sent.last['content'], task);
    await desk.outcome(desk.sent.last, 'sent');
    expect(find.byType(TerminalComposer), findsNothing);
    desk.expectNoLine();
    await desk.close();
  });

  testWidgets('a box this computer opened stays while text is in it', (
    tester,
  ) async {
    final desk = _Desk(tester, local: true);
    await desk.open(boxOpen: false);
    expect(await desk.session.sendComposerText(_text), isTrue);
    await desk.outcome(desk.sent.single, 'in_prompt', _inPrompt);
    desk.expectLine(_inPrompt);
    expect(desk.box, '');

    await desk.type('next');
    await desk.event('turn_started', 'a1', const {});
    desk.expectNoLine();
    expect(desk.box, 'next');
    await desk.close();
  });

  testWidgets('a box this computer opened closes once it is emptied', (
    tester,
  ) async {
    final desk = _Desk(tester, local: true);
    await desk.open(boxOpen: false);
    await desk.session.sendComposerText(_text);
    await desk.outcome(desk.sent.single, 'in_prompt', _inPrompt);
    await desk.type('next');
    await desk.event('turn_started', 'a1', const {});
    desk.expectNoLine();

    await desk.type('');
    expect(find.byType(TerminalComposer), findsNothing);
    await desk.close();
  });

  testWidgets('a message with a picture is found by its text', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    Future<void> lost(String asked) async {
      final message = await desk.send(_text);
      desk.computer.conversation.add((ask: asked, ago: Duration.zero));
      await desk.outcome(message, 'unknown', _unsure);
    }

    final bytes = Uint8List.fromList([1, 2, 3]);
    expect(await desk.session.pasteImage(bytes), isTrue);
    await lost('[Image #1] $_text');
    desk.expectNoLine();
    expect(desk.box, '');

    // A file dropped on this computer's own pane is its path.
    expect(await desk.session.pasteText('/tmp/shot.png'), isTrue);
    await lost('/tmp/shot.png $_text');
    desk.expectNoLine();
    expect(desk.box, '');

    // Nothing went with this one: that line is another app's.
    await lost('[Image #1] $_text');
    desk.expectLine(_unsure);
    expect(desk.box, _text);

    // Nor with one sent after a line typed in the terminal took the picture.
    await desk.type('');
    expect(await desk.session.pasteFile('notes.md', bytes), isTrue);
    desk.session.terminal.keyInput(TerminalKey.enter);
    await lost('/tmp/notes.md $_text');
    expect(desk.box, _text);
    await desk.close();
  });

  testWidgets('a pane opened after the refusal has it', (tester) async {
    final desk = _Desk(tester);
    await desk.open();
    final message = await desk.send(_text);
    await desk.look('a2');
    final closed = desk._panes['a1']!;
    desk.app.panes.remove(closed);
    closed.session!.dispose();
    await desk.outcome(message, 'refused', _refusal);

    desk.app.stateOf('m1')!.terminalCapabilityAvailable = true;
    unawaited(desk.app.addAgentToSwarm('m1', 'a1'));
    await desk.settle();
    desk._panes['a1'] = desk.app.panes.last;
    expect(desk._panes['a1']!.agentId, 'a1');
    await desk.look('a1');
    desk.expectLine(_refusal);
    expect(desk.box, _text);
    await desk.close();
  });

  testWidgets('a paused agent keeps its text; one that is gone takes it', (
    tester,
  ) async {
    final desk = _Desk(tester);
    await desk.open();
    await desk.outcome(await desk.send(_text), 'refused', _refusal);

    Future<void> deleted({required bool retained}) async {
      await desk.look('a2');
      await desk.event('agent_deleted', 'a1', {
        'agentId': 'a1',
        'retained': retained,
      });
      await desk.openPane('a1');
      await desk.look('a1');
    }

    await deleted(retained: true);
    desk.expectLine(_refusal);
    expect(desk.box, _text);

    await deleted(retained: false);
    desk.expectNoLine();
    expect(desk.box, '');
    await desk.close();
  });

  testWidgets(
    'text typed for another agent while a message leaves stays there',
    (tester) async {
      final desk = _Desk(tester);
      await desk.open();
      desk.leaving = Completer();
      await desk.type(_text);
      await desk.enter();
      expect(desk.sent.single['content'], _text);

      await desk.look('a2');
      await desk.type(_text);
      desk.leaving!.complete(true);
      await desk.settle();
      expect(desk.box, _text);

      await desk.look('a1');
      expect(desk.box, '');
      await desk.close();
    },
  );

  testWidgets('the longest words are not cut', (tester) async {
    final desk = _Desk(tester);
    await desk.open(width: 320);
    await desk.outcome(await desk.send(_text), 'in_prompt', _inPrompt);
    desk.expectLine(_inPrompt);
    final line = tester.renderObject<RenderParagraph>(
      find.descendant(
        of: find.text(_inPrompt),
        matching: find.byType(RichText),
      ),
    );
    expect(line.didExceedMaxLines, isFalse);
    expect(tester.getRect(find.text(_inPrompt)).width, lessThanOrEqualTo(320));
    await desk.close();
  });

  testWidgets('an older computer does as today', (tester) async {
    final desk = _Desk(tester, outcomes: false);
    await desk.open();
    final message = await desk.send(_text);
    expect(message.containsKey('messageId'), isFalse);

    await desk.event('error', 'a1', {'message': _refusal});
    await desk.wait(2100);
    desk.expectNoLine();
    expect(desk.box, '');
    await desk.close();
  });
}
