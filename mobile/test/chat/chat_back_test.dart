import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/teammate_message.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../agent_pager_fixture.dart' show goLive;
import '../app_lifecycle_fixture.dart';
import '../phone_edge/edge_fixture.dart';
import '../viewer_app_fixture.dart' show agentJson, refusal;
import '../voice_fakes.dart';
import 'chat_fixture.dart' show ChatGlass, answer, chatEvent, chatRows, toEnd;
import 'chat_phone.dart';

typedef _Events = List<Map<String, dynamic>>;

/// How long a computer has to answer that it is there (`AppNotifier.lineAnswersWithin`).
const _answersWithin = Duration(seconds: 3);
const _second = Duration(seconds: 1);

/// How long the page looks for the question's own card on a terminal that has drawn nothing yet, and a little more.
const _screenTakes = Duration(seconds: 11);

final _reconnecting = find.text('Reconnecting…');
final _blur = find.byKey(const ValueKey('terminal-reconnecting'));
final _worked = find.textContaining(RegExp('^(Worked for|Stopped after) '));
final _box = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(TextField),
);

/// The words as the chat shows them, not those in the message box.
Finder _row(String text) => find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.text(text),
);

Map<String, dynamic> _says(String text) =>
    chatEvent('user_message', {'content': text});

/// The phone's line to its computer: one that can die while it still calls itself open, and be dialled anew.
class _Line extends EdgeConn {
  _Line(super.answers, super.respond);

  /// It calls itself open.
  bool ready = true;

  /// Nothing comes back on it any more.
  bool dead = false;

  /// What the computer refuses to answer.
  final Set<String> refused = {};

  /// The answers on their way until these complete, by what was asked.
  final Map<String, Completer<void>> slow = {};

  /// The teammates' messages it says it typed into the agent (#6168); null for an older one, which can't say.
  List<String>? typed = const [];

  Map<String, dynamic> _whose(List<String> ids) => {
    'messages': [
      for (final text in typed ?? (throw refusal('UNKNOWN_ACTION')))
        if (ids.contains(headIdOf(text)))
          {
            'id': headIdOf(text),
            'head': text.split('\n').first,
            'from': RegExp(r' from (\S+)').firstMatch(text)!.group(1),
            'fyi': false,
            'typed': typedHash(text),
          },
    ],
  };

  int dials = 0;
  void Function()? onDial;
  Completer<Never> _lost = Completer()..future.ignore();

  /// The questions on it are over, as those of a line that is let go of.
  void lose() {
    _lost.completeError(StateError('WS disconnected'));
    _lost = Completer()..future.ignore();
  }

  @override
  bool get isReady => ready;

  @override
  bool get canForceReconnect => true;

  @override
  Future<void> forceReconnect() async {
    dials++;
    ready = false;
    lose();
    onDial?.call();
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    var answer = super.request(type, payload: payload, timeout: timeout);
    if (type == 'agent_messages') {
      // Heard by nobody while it is on its way, a refusal is no error yet.
      answer = answer.then((_) => _whose(payload['ids'] as List<String>))
        ..ignore();
    }
    if (refused.contains(type)) throw refusal('UNSUPPORTED');
    if (dead || !ready) {
      return Future.any([
        _lost.future,
        Future.delayed(timeout, () => throw WsRequestTimeout(type)),
      ]);
    }
    final way = slow[type]?.future;
    return way == null
        ? answer
        : Future.any([_lost.future, way.then((_) => answer)]);
  }
}

/// A signed-in phone whose app goes into a pocket and comes back, with the chat of agent `a` open.
class _Phone extends ChatPhone {
  _Phone(super.tester) : super(line: _Line.new) {
    app.status = AppStatus.authenticated;
    line.onDial = () =>
        app.connectionStatusForTest('m', ConnectionStatus.connecting);
  }

  late final _shell = ShellLifecycle(app);

  /// The conversation of agent `b`, where there is one.
  _Events others = [_says('Add a page')];

  _Line get line => conn as _Line;
  ChatGlass get glass => ChatGlass(tester);
  ChatConversation get chat =>
      app.chatConversations.open('m', 'a', 'session-a');

  /// The questions whether the computer is there, and the newest pages read, of agent [of]'s conversation.
  int get asks => (conn.payloads['terminal_capabilities'] ?? const []).length;
  int readsOf(String of) => (conn.payloads['session_get'] ?? const [])
      .where(
        (read) => read['sessionId'] == 'session-$of' && read['before'] == null,
      )
      .length;
  int get newestRead => readsOf('a');

  /// The heads' ids its computer was asked whose they are, an ask each.
  List<Object?> get whoseAsked => [
    for (final ask in conn.payloads['agent_messages'] ?? const []) ask['ids'],
  ];

  @override
  Future<void> open({bool isActive = true}) async {
    await super.open(isActive: isActive);
    // Of a test that fails too: the next one's app would wake this one's.
    addTearDown(_shell.dispose);
  }

  void leaves() => lifecycleTo(AppLifecycleState.paused);

  Future<void> comesBack() async {
    lifecycleTo(AppLifecycleState.resumed);
    await tester.pump();
    await tester.pump();
  }

  /// Away, with nothing heard on the line any more: it is not known to be lost.
  void leavesAndLineDies() {
    leaves();
    line.dead = true;
  }

  /// The line dialled anew is there, with its terminal.
  Future<void> comesUp() async {
    line
      ..dead = false
      ..ready = true;
    app.connectionStatusForTest('m', ConnectionStatus.connected);
    await tester.pump();
    await tester.pump();
    await tester.pump();
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
    await tester.pump();
  }

  /// Back in front, with a line that died: its question goes unanswered, and the new line is there.
  Future<void> comesBackOnNewLine() async {
    await comesBack();
    await tester.pump(_answersWithin);
    await tester.pump();
    await comesUp();
    await frames(tester);
  }

  /// The computer goes off, or is on again, and its line stays.
  Future<void> turns({required bool on}) async {
    await app.handleMachineEventForTest('m', {
      'type': 'node_status',
      'payload': {'online': on},
    });
    await tester.pump(_second);
  }

  /// The computer's list of agents says `a` is [state], and has [others].
  void lists(String state, [List<String> others = const []]) =>
      line.answers['agents_list'] = {
        'agents': [
          agentJson(
            'a',
            sessionId: sessionId,
            extra: ChatPhone.activity(state),
          ),
          for (final id in others) agentJson(id, sessionId: 'session-$id'),
        ],
      };

  /// Each of [words] is in the chat once, one under the other.
  void shows(List<String> words) {
    var last = double.negativeInfinity;
    for (final text in words) {
      expect(_row(text), findsOneWidget, reason: text);
      final top = tester.getTopLeft(_row(text)).dy;
      expect(top, greaterThan(last), reason: '"$text" is under the one before');
      last = top;
    }
  }

  Future<void> send(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    await tester.pump();
    expect(messages.last['content'], text);
  }

  List<Map<String, dynamic>> get messages => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload,
  ];
  String get boxText => tester.widget<TextField>(_box).controller!.text;

  @override
  Future<void> close() async {
    lifecycleTo(AppLifecycleState.resumed);
    await tester.pumpWidget(const SizedBox());
    _shell.dispose();
    await super.close();
  }
}

/// A conversation that its computer reads in pages of [size] records.
class _Pages {
  _Pages(this.all);

  _Events all;
  static const size = 20;

  Map<String, dynamic> page(Map<String, dynamic> asked) {
    final before = int.tryParse('${asked['before']}') ?? all.length;
    final from = (before - size).clamp(0, all.length);
    return {
      'events': all.sublist(from, before),
      'hasMore': from > 0,
      'oldestCursor': '$from',
    };
  }
}

/// Back in the app, its chat misses nothing, and says so while it may (#6179).
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() async {
    lifecycleTo(AppLifecycleState.resumed);
    await chatViewStore.setChatByDefault(false);
  });

  final had = [asked, answer('I look at the header.')];
  final missed = [
    answer('The header is fixed.'),
    _says('And the footer'),
    answer('The footer too.'),
  ];
  const hadWords = ['Fix the header', 'I look at the header.'];
  const missedWords = [
    'The header is fixed.',
    'And the footer',
    'The footer too.',
  ];

  Future<_Phone> open(WidgetTester tester, [_Events? page]) async {
    final phone = _Phone(tester)..page = page ?? had;
    await phone.open();
    return phone;
  }

  group('written while the app was away, a message is there on return:', () {
    testWidgets('the line lost', (tester) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..line.ready = false
        ..app.connectionStatusForTest('m', ConnectionStatus.reconnecting)
        ..page = [...had, ...missed];
      await phone.comesBack();
      expect(phone.newestRead, 1);

      await phone.comesUp();
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.newestRead, 2);
      await phone.close();
    });

    testWidgets('a word in the first second away, then silence', (
      tester,
    ) async {
      final phone = await open(tester);
      phone.leaves();
      await phone.told('text_delta', {'content': 'It is in the theme.'});
      phone
        ..line.dead = true
        ..page = [...had, answer('It is in the theme.'), ...missed];
      await phone.comesBack();
      await tester.pump(_answersWithin - const Duration(milliseconds: 100));
      expect(phone.line.dials, 0);
      await tester.pump(const Duration(milliseconds: 100));
      expect(phone.line.dials, 1);
      expect(phone.newestRead, 1, reason: 'not before the line is proved');

      await phone.comesUp();
      await frames(tester);
      phone.shows([...hadWords, 'It is in the theme.', ...missedWords]);
      expect(phone.newestRead, 2);
      await phone.close();
    });

    testWidgets('the line kept: one question and one read', (tester) async {
      final phone = await open(tester);
      final asks = phone.asks;
      phone
        ..leaves()
        ..page = [...had, ...missed];
      await tester.pump(const Duration(minutes: 5));
      expect(phone.newestRead, 1, reason: 'nothing is read in a pocket');
      final gate = phone.line.slow['terminal_capabilities'] = Completer();
      await phone.comesBack();
      expect(phone.pagesRead, 1, reason: 'not before the line is proved');

      gate.complete();
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.asks, asks + 1);
      expect(phone.newestRead, 2);
      expect(phone.line.dials, 0);
      await phone.close();
    });

    testWidgets('the app open all along, and its line a new one', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.drops();
      phone.page = [...had, ...missed];
      await phone.returns();
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.newestRead, 2);
      await phone.close();
    });

    testWidgets('the computer off and on again, on a line that stayed', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.turns(on: false);
      phone.page = [...had, ...missed];
      await phone.turns(on: true);
      await tester.pump(_second);
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.chat.upToDate, isTrue);
      expect(_reconnecting, findsNothing);
      await phone.close();
    });

    testWidgets('before the computer listed its agents', (tester) async {
      final phone = await open(tester);
      await phone.drops();
      phone.page = [...had, ...missed];
      final list = phone.line.slow['agents_list'] = Completer();
      await phone.returns();
      expect(phone.app.workKnown('m'), isFalse);
      phone.shows([...hadWords, ...missedWords]);
      list.complete();
      await phone.close();
    });

    testWidgets('from an older computer, which refuses the question', (
      tester,
    ) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..line.refused.add('terminal_capabilities')
        ..page = [...had, ...missed];
      await phone.comesBack();
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.newestRead, 2);
      expect(phone.line.dials, 0);
      await phone.close();
    });

    testWidgets('three returns in a row are one read', (tester) async {
      final phone = await open(tester);
      final gate = phone.line.slow['terminal_capabilities'] = Completer();
      phone.page = [...had, ...missed];
      for (var i = 0; i < 3; i++) {
        phone.leaves();
        await phone.comesBack();
      }
      gate.complete();
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.newestRead, 2);
      await phone.close();
    });
  });

  testWidgets('the app switcher alone asks nothing, reads nothing and says '
      'nothing', (tester) async {
    final phone = await open(tester);
    final before = [...phone.conn.requests];
    lifecycleTo(AppLifecycleState.inactive);
    await tester.pump(const Duration(seconds: 5));
    expect(_reconnecting, findsNothing);
    await phone.comesBack();
    await tester.pump(const Duration(seconds: 2));
    expect(phone.conn.requests, before);
    expect(_reconnecting, findsNothing);
    await phone.close();
  });

  group('somebody reads', () {
    testWidgets('further up: their row stays on the glass, before the line, '
        'under it and after it', (tester) async {
      final phone = await open(tester, chatRows(40));
      final glass = phone.glass;
      await glass.up(400);
      final was = glass.lines;
      phone.leavesAndLineDies();
      phone.page = [...chatRows(40), ...missed];
      await phone.comesBack();
      glass.still(was);
      expect(_reconnecting, findsNothing);

      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      glass.still(was);
      await tester.pump(const Duration(milliseconds: 1900));
      await tester.pump();
      await phone.comesUp();
      await frames(tester);
      expect(_reconnecting, findsNothing);
      glass.still(was);

      await tester.tap(toEnd);
      await frames(tester);
      phone.shows(missedWords);
      await phone.close();
    });

    testWidgets('at the end: no row moves for the line, and the newest is '
        'shown', (tester) async {
      final phone = await open(tester, chatRows(40));
      final glass = phone.glass, was = glass.lines;
      phone.leavesAndLineDies();
      phone.page = [...chatRows(40), ...missed];
      await phone.comesBack();
      glass.still(was);
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      glass.still(was);
      await tester.pump(const Duration(milliseconds: 1900));
      await tester.pump();
      await phone.comesUp();
      await frames(tester);
      expect(glass.offset, 0);
      phone.shows(missedWords);
      await phone.close();
    });

    testWidgets('further up, and more than a page was missed: their row '
        'stays, and all of it is there', (tester) async {
      final phone = _Phone(tester);
      final pages = _Pages(chatRows(60));
      phone.pages = pages.page;
      await phone.open();
      final glass = phone.glass;
      await glass.up(400);
      final was = glass.lines;
      phone.leavesAndLineDies();
      pages.all = [...pages.all, ...chatRows(48, 'n')];
      await phone.comesBackOnNewLine();
      glass.still(was);
      expect(phone.newestRead, 2);

      await tester.tap(toEnd);
      await frames(tester, count: 8);
      expect(glass.offset, 0);
      expect(find.text('n46 make'), findsOneWidget);
      // Up through what was missed, to the rows from before it.
      final seen = <String>{};
      for (
        var i = 0;
        i < 60 && !seen.contains('r54 asks for the next one');
        i++
      ) {
        seen.addAll(glass.inSight.keys);
        await tester.drag(glass.list, const Offset(0, 300));
        await tester.pump();
      }
      for (var i = 0; i < 48; i += 6) {
        expect(seen, contains('n$i asks for the next one'));
      }
      await phone.close();
    });

    testWidgets('further up, and more than five pages were missed: the chat '
        'goes to the newest, and follows', (tester) async {
      final phone = _Phone(tester);
      final pages = _Pages(chatRows(60));
      phone.pages = pages.page;
      await phone.open();
      final glass = phone.glass;
      await glass.up(900);
      phone.leavesAndLineDies();
      pages.all = [...pages.all, ...chatRows(240, 'n')];
      final reads = phone.pagesRead;
      await phone.comesBackOnNewLine();
      await frames(tester);
      expect(phone.pagesRead, reads + ChatConversation.maxFilled);
      expect(glass.offset, 0);
      expect(toEnd, findsNothing);
      expect(find.text('n238 make'), findsOneWidget);

      await phone.hear('text_delta', {'content': 'One more thing.'});
      await frames(tester);
      expect(glass.offset, 0);
      expect(_row('One more thing.').hitTestable(), findsOneWidget);
      await phone.close();
    });
  });

  group('while the app was away', () {
    testWidgets('the turn ended: no Working… and no Stop', (tester) async {
      final phone = await open(tester);
      await phone.starts();
      phone.works(timed: true);
      phone
        ..leavesAndLineDies()
        ..page = [asked, answer('The header is fixed.')]
        ..lists('idle');
      await phone.comesBackOnNewLine();
      phone
        ..shows(['Fix the header', 'The header is fixed.'])
        ..rests();
      expect(_worked, findsNothing, reason: 'its end was not heard');
      await phone.close();
    });

    testWidgets('a turn began: Working… and Stop, with no beat to say it', (
      tester,
    ) async {
      final phone = await open(tester);
      phone
        ..leavesAndLineDies()
        ..page = [...had, _says('And the footer')]
        ..lists('working');
      await phone.comesBackOnNewLine();
      phone
        ..shows([...hadWords, 'And the footer'])
        ..works(timed: false);
      await phone.close();
    });

    testWidgets('a question opened: its card is there', (tester) async {
      final phone = await open(tester);
      phone.leavesAndLineDies();
      await phone.comesBackOnNewLine();
      await phone.hear('commander_question', _question);
      await phone.hear('commander_questions_open', {
        'requestIds': ['q1'],
      });
      await tester.pump(_screenTakes);
      await tester.pump();
      expect(find.text('Needs you'), findsOneWidget);
      await phone.close();
    });

    testWidgets('a question was answered elsewhere: its card is gone', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.hear('commander_question', _question);
      await tester.pump(_screenTakes);
      await tester.pump();
      expect(find.text('Needs you'), findsOneWidget);
      phone.leavesAndLineDies();
      await phone.comesBackOnNewLine();
      await phone.hear('commander_questions_open', {'requestIds': <String>[]});
      expect(find.text('Needs you'), findsNothing);
      await phone.close();
    });
  });

  group('a read that fails', () {
    testWidgets('once is tried again, and the line stands all along', (
      tester,
    ) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..readable = false
        ..page = [...had, ...missed];
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(phone.newestRead, 2);
      for (var i = 0; i < 8; i++) {
        expect(_reconnecting, findsOneWidget);
        phone.shows(hadWords);
        await tester.pump(const Duration(milliseconds: 100));
      }
      phone.readable = true;
      await tester.pump(const Duration(milliseconds: 200));
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(_reconnecting, findsNothing);
      expect(phone.newestRead, 3);
      await phone.close();
    });

    testWidgets('three times rests, with the line there, until the next '
        'return', (tester) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..readable = false
        ..page = [...had, ...missed];
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(phone.newestRead, 4);
      await tester.pump(const Duration(minutes: 10));
      await tester.pump();
      expect(phone.newestRead, 4);
      expect(_reconnecting, findsOneWidget);
      phone.shows(hadWords);
      expect(find.text('Retry'), findsNothing);

      phone
        ..leaves()
        ..readable = true;
      await phone.comesBack();
      await frames(tester);
      phone.shows([...hadWords, ...missedWords]);
      expect(_reconnecting, findsNothing);
      expect(phone.newestRead, 5);
      await phone.close();
    });
  });

  group("the person's own words:", () {
    const text = 'And the footer';

    /// The chat has [text] once, last, and the message box is empty.
    void once(_Phone phone, [List<String> before = hadWords]) {
      phone.shows([...before, text]);
      expect(find.text(text), findsOneWidget);
      expect(phone.boxText, isEmpty);
    }

    testWidgets('sent just before leaving', (tester) async {
      final phone = await open(tester);
      await phone.send(text);
      phone.leavesAndLineDies();
      phone
        ..page = [...had, _says(text), answer('The footer too.')]
        ..lists('idle');
      await phone.comesBackOnNewLine();
      phone.shows([...hadWords, text, 'The footer too.']);
      expect(find.text(text), findsOneWidget);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    /// [text] waits in the agent's queue as the app leaves and the line dies.
    Future<_Phone> waiting(WidgetTester tester) async {
      final phone = _Phone(tester)..page = had;
      phone.line.capabilities = {
        ...phone.line.capabilities,
        'features': {'messageOutcome': true},
      };
      await phone.open();
      phone.app.stateOf('m')!.messageOutcomeAvailable = true;
      await phone.starts();
      phone.page = [...had, asked];
      await phone.send(text);
      await phone.hear('message_outcome', {
        'messageId': phone.messages.last['messageId'],
        'state': 'sent',
      });
      expect(find.text('Waiting'), findsOneWidget);
      phone.leavesAndLineDies();
      return phone;
    }

    Map<String, dynamic> tail(
      WidgetTester tester, [
      List<String> asks = const [],
    ]) {
      final now = tester.binding.clock.now().millisecondsSinceEpoch;
      return {
        'rows': [
          for (final (turn, ask) in asks.indexed)
            {'turn': turn, 'at': now, 'ask': ask, 'answer': '', 'tools': ''},
        ],
        'hasMore': false,
        'total': asks.length,
        'now': now,
      };
    }

    testWidgets('one that waits goes on waiting', (tester) async {
      final phone = await waiting(tester);
      phone
        ..line.answers['session_tail'] = tail(tester)
        ..lists('working');
      await phone.comesBackOnNewLine();
      expect(_row(text), findsOneWidget);
      expect(find.text('Waiting'), findsOneWidget);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets('one that waited, read meanwhile, is a line of the chat', (
      tester,
    ) async {
      final phone = await waiting(tester);
      phone
        ..line.answers['session_tail'] = tail(tester, [text])
        ..page = [...phone.page, _says(text), answer('The footer too.')]
        ..lists('idle');
      await phone.comesBackOnNewLine();
      await frames(tester);
      phone.shows([text, 'The footer too.']);
      expect(find.text(text), findsOneWidget);
      expect(find.text('Waiting'), findsNothing);
      expect(phone.boxText, isEmpty);
      await phone.close();
    });

    testWidgets('sent on return, before the page is read', (tester) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..page = [...had, answer('The header is fixed.')];
      final page = phone.line.slow['session_get'] = Completer();
      await phone.comesBack();
      await phone.send(text);
      await phone.hear('turn_started', {'userMessage': text});
      once(phone);
      page.complete();
      await frames(tester);
      once(phone, [...hadWords, 'The header is fixed.']);
      await phone.close();
    });

    testWidgets('typed and not sent', (tester) async {
      final phone = await open(tester);
      await tester.enterText(_box, text);
      await tester.pump();
      phone.leavesAndLineDies();
      phone.page = [...had, ...missed.take(1)];
      await phone.comesBackOnNewLine();
      phone.shows([...hadWords, 'The header is fixed.']);
      expect(phone.boxText, text);
      expect(_row(text), findsNothing);
      await phone.close();
    });
  });

  // #6168 with #6179: on a new line the page is read and whose the rows are is asked again, once each, and no row
  // changes side.
  group("a teammate's message:", () {
    const message =
        '[m4fbfmpz from Builder03-c484 · Claude Code · studio]\nPlease check the footer.';
    const other =
        '[m7qk2x9d from Builder07-7870 · Codex · studio]\nThe tests pass here.';
    const third =
        '[m2bb7c1x from Builder09-f9d6 · Codex · studio]\nMerge it once it is green.';
    const live =
        '[m9live00 from Builder05-9f9f · Codex · studio]\nIt is merged now.';
    const id = ['m4fbfmpz'], otherId = ['m7qk2x9d'], thirdId = ['m2bb7c1x'];
    String wordsOf(String message) => message.split('\n').last;

    /// [message] stands on the left without its head, under its sender's name or, not [named], that line's empty room.
    void onTheLeft(WidgetTester tester, String message, {required bool named}) {
      expect(_row(message), findsNothing, reason: 'on the right');
      expect(_row(wordsOf(message)), findsOneWidget);
      expect(tester.getTopLeft(_row(wordsOf(message))).dx, lessThan(40));
      final name = RegExp(r' from (\w+)-').firstMatch(message)!.group(1)!;
      expect(
        _row(name).hitTestable(),
        named ? findsOneWidget : findsNothing,
        reason: 'its name',
      );
    }

    /// [message] stands as the person's own: all of its text, its head too.
    void onTheRight(String message) =>
        expect(_row(message), findsOneWidget, reason: 'on the left');

    /// [holds] at each frame of [time].
    Future<void> through(
      WidgetTester tester,
      Duration time,
      void Function() holds,
    ) async {
      const frame = Duration(milliseconds: 100);
      for (var at = Duration.zero; at < time; at += frame) {
        await tester.pump(frame);
        holds();
      }
    }

    /// The chat with [message] just told in it, its computer asked whose it is, and the answer not there yet.
    Future<_Phone> asking(WidgetTester tester) async {
      final phone = await open(tester);
      phone
        ..line.typed = [message]
        ..line.dead = true;
      await phone.hear('turn_started', {'userMessage': message});
      expect(phone.whoseAsked, [id]);
      onTheLeft(tester, message, named: false);
      phone.page = [...had, _says(message)];
      return phone;
    }

    Future<void> dialledAnew(_Phone phone) async {
      phone.leaves();
      await phone.comesBack();
      await phone.tester.pump(_answersWithin);
      expect(phone.line.dials, 1);
    }

    Future<void> lost(_Phone phone) async {
      phone.line
        ..ready = false
        ..lose();
      await phone.drops();
    }

    for (final (how, goes) in [('dialled anew', dialledAnew), ('lost', lost)]) {
      testWidgets('its line $how while its computer is asked whose it is, it '
          'stays on the left until the new line has answered', (tester) async {
        final phone = await asking(tester);
        await goes(phone);
        void waits() => onTheLeft(tester, message, named: false);
        await through(tester, const Duration(seconds: 6), waits);
        expect(phone.whoseAsked, [id], reason: 'not before there is a line');

        final gate = phone.line.slow['agent_messages'] = Completer();
        await phone.comesUp();
        await through(tester, _second, waits);
        gate.complete();
        await frames(tester);
        onTheLeft(tester, message, named: true);
        phone.shows([...hadWords, wordsOf(message)]);
        expect(phone.whoseAsked, [id, id]);
        expect(phone.newestRead, 2);
        await phone.close();
      });
    }

    for (final (over, away) in [
      ('on the way back', const Duration(seconds: 3)),
      ('in the pocket', const Duration(minutes: 5)),
    ]) {
      testWidgets('the app put away while its computer is asked whose it is, '
          'and the time for that over $over: it is asked once more on the line '
          'that was kept', (tester) async {
        final phone = await asking(tester);
        await tester.pump(_second);
        phone.leaves();
        await tester.pump(away);
        phone.line.dead = false;
        final gate = phone.line.slow['terminal_capabilities'] = Completer();
        // Twice in a row.
        await phone.comesBack();
        phone.leaves();
        await phone.comesBack();
        await through(
          tester,
          const Duration(seconds: 2),
          () => onTheLeft(tester, message, named: false),
        );
        expect(phone.whoseAsked, [id], reason: 'not before the line is proved');

        gate.complete();
        await frames(tester);
        onTheLeft(tester, message, named: true);
        expect(phone.whoseAsked, [id, id]);
        expect(phone.newestRead, 2);
        expect(phone.line.dials, 0);
        await phone.close();
      });
    }

    testWidgets('told in the first second away, then silence: asked of once, '
        'on the new line', (tester) async {
      final phone = await open(tester);
      phone
        ..leavesAndLineDies()
        ..line.typed = [message];
      await phone.told('user_message', {'content': message});
      phone.page = [...had, _says(message)];
      await phone.comesBack();
      await tester.pump(_answersWithin);
      await tester.pump();
      onTheLeft(tester, message, named: false);
      expect(phone.whoseAsked, isEmpty);

      await phone.comesUp();
      await frames(tester);
      onTheLeft(tester, message, named: true);
      expect(phone.whoseAsked, [id]);
      await phone.close();
    });

    // The time to answer is over once it is on again, or while it is off.
    for (final off in const [Duration(seconds: 1), Duration(seconds: 20)]) {
      testWidgets('the computer off for ${off.inSeconds} s while it is asked '
          'whose it is, on a line that stayed: it is asked once more', (
        tester,
      ) async {
        final phone = await asking(tester);
        await phone.turns(on: false);
        await through(
          tester,
          off,
          () => onTheLeft(tester, message, named: false),
        );
        expect(phone.whoseAsked, [id], reason: 'not while it is off');
        phone.line.dead = false;
        await phone.turns(on: true);
        await through(tester, const Duration(seconds: 4), () {
          final named = phone.whoseAsked.length > 1;
          onTheLeft(tester, message, named: named);
        });
        onTheLeft(tester, message, named: true);
        expect(phone.whoseAsked, [id, id]);
        await phone.close();
      });
    }

    testWidgets("one its computer didn't say in time of is asked of once more "
        'as that is off and on again, on a line that stayed', (tester) async {
      final phone = await asking(tester);
      await tester.pump(deliveredWait);
      await tester.pump();
      onTheRight(message);
      await phone.turns(on: false);
      phone
        ..line.dead = false
        ..line.typed = [message, other]
        ..page = [...phone.page, answer('It is there.'), _says(other)];
      await phone.turns(on: true);
      await tester.pump(_second);
      onTheLeft(tester, message, named: true);
      onTheLeft(tester, other, named: true);
      expect(phone.whoseAsked, [id, id, otherId]);
      await phone.close();
    });

    testWidgets('missed while the app was away, it is on the left from its '
        'first frame, in its place, and its name moves no row', (tester) async {
      final phone = _Phone(tester)
        ..page = [...had, _says(message)]
        ..line.typed = [message, other];
      await phone.open();
      onTheLeft(tester, message, named: true);
      phone
        ..leavesAndLineDies()
        ..page = [
          ...phone.page,
          answer('The footer is fixed.'),
          _says(other),
          answer('Then it can go in.'),
        ];
      await phone.comesBack();
      await tester.pump(_answersWithin);
      await tester.pump();
      final gate = phone.line.slow['agent_messages'] = Completer();
      await phone.comesUp();
      await through(tester, _second, () {
        onTheLeft(tester, message, named: true);
        onTheLeft(tester, other, named: false);
      });
      final was = phone.glass.lines;
      gate.complete();
      await frames(tester);
      onTheLeft(tester, other, named: true);
      phone.glass.still(was);
      phone.shows([
        ...hadWords,
        wordsOf(message),
        'The footer is fixed.',
        wordsOf(other),
        'Then it can go in.',
      ]);
      expect(phone.whoseAsked, [id, otherId]);
      expect(phone.newestRead, 2);
      await phone.close();
    });

    testWidgets('missed, under somebody who reads further up: their row stays '
        'as it comes and as its name does', (tester) async {
      final phone = await open(tester, chatRows(40));
      final glass = phone.glass;
      await glass.up(400);
      final was = glass.lines;
      phone
        ..leavesAndLineDies()
        ..line.typed = [message]
        ..page = [...chatRows(40), _says(message), answer('It is there.')];
      final gate = phone.line.slow['agent_messages'] = Completer();
      await phone.comesBackOnNewLine();
      expect(phone.whoseAsked, [id]);
      glass.still(was);
      gate.complete();
      await frames(tester);
      glass.still(was);

      await tester.tap(toEnd);
      await frames(tester);
      onTheLeft(tester, message, named: true);
      expect(phone.whoseAsked, [id]);
      await phone.close();
    });

    testWidgets("of an older computer, which can't say, it stays the person's "
        'over any number of returns, asked of once a line at most, until the '
        'computer can', (tester) async {
      final phone = _Phone(tester)
        ..page = [...had, _says(message)]
        ..line.typed = null;
      await phone.open();
      onTheRight(message);
      expect(phone.whoseAsked, hasLength(1));

      phone.leaves();
      await phone.comesBack();
      await through(tester, _second, () => onTheRight(message));
      expect(phone.whoseAsked, hasLength(1), reason: 'the line was kept');

      final there = [message];
      for (final missed in [other, third]) {
        final asked = phone.whoseAsked.length;
        phone.leavesAndLineDies();
        phone.page = [...phone.page, answer('Done.'), _says(missed)];
        await phone.comesBack();
        await tester.pump(_answersWithin);
        await tester.pump();
        final gate = phone.line.slow['agent_messages'] = Completer();
        await phone.comesUp();
        there.add(missed);
        await through(tester, _second, () => there.forEach(onTheRight));
        gate.complete();
        await through(tester, _second, () => there.forEach(onTheRight));
        expect(phone.whoseAsked.length, lessThanOrEqualTo(asked + 1));
      }

      // Its Harness is a newer one now.
      phone
        ..leavesAndLineDies()
        ..line.typed = [...there, live];
      await phone.comesBackOnNewLine();
      onTheLeft(tester, third, named: true);
      expect(phone.whoseAsked.last, thirdId);
      phone.line.slow['agent_messages'] = Completer();
      await phone.hear('user_message', {'content': live});
      onTheLeft(tester, live, named: false);
      await phone.close();
    });
  });

  group("a notification leads straight into another agent's chat,", () {
    Future<_Phone> both(WidgetTester tester) async {
      final phone = _Phone(tester)..page = had;
      phone
        ..lists('idle', ['b'])
        ..app.stateOf('m')!.agents = [
          ...phone.app.stateOf('m')!.agents,
          edgeAgent('b'),
        ];
      phone.pages = (asked) => {
        'events': asked['sessionId'] == 'session-b' ? phone.others : phone.page,
        'hasMore': false,
      };
      await phone.open();
      return phone;
    }

    testWidgets('one held from before: it is read, and it alone', (
      tester,
    ) async {
      final phone = await both(tester);
      await phone.show(agentId: 'b');
      await phone.show();
      final read = (phone.newestRead, phone.readsOf('b'));
      phone.leavesAndLineDies();
      phone
        ..page = [...had, ...missed]
        ..others = [...phone.others, answer('The page is there.')];
      await phone.comesBack();
      await phone.show(agentId: 'b');
      await tester.pump(_answersWithin);
      await phone.comesUp();
      await frames(tester);
      phone.shows(['Add a page', 'The page is there.']);
      expect((phone.newestRead, phone.readsOf('b')), (read.$1, read.$2 + 1));

      await phone.show();
      phone.shows([...hadWords, ...missedWords]);
      expect(phone.newestRead, read.$1 + 1);
      await phone.close();
    });

    testWidgets('one never opened', (tester) async {
      final phone = await both(tester);
      phone.leavesAndLineDies();
      phone.others = [...phone.others, answer('The page is there.')];
      await phone.comesBack();
      await phone.show(agentId: 'b');
      await tester.pump(_second);
      expect(
        find.descendant(
          of: find.byType(ChatTranscriptView),
          matching: find.byType(CircularProgressIndicator),
        ),
        findsOneWidget,
      );
      expect(_reconnecting, findsNothing, reason: 'its spinner says it');
      await tester.pump(_answersWithin);
      await phone.comesUp();
      await frames(tester);
      phone.shows(['Add a page', 'The page is there.']);
      expect(find.text("Couldn't load the chat."), findsNothing);
      await phone.close();
    });
  });

  group('the line Reconnecting…', () {
    testWidgets('comes after a second in front, looks as Waiting does, over '
        'the message box, and goes as the chat is up to date', (tester) async {
      final phone = await open(tester);
      phone.leavesAndLineDies();
      // The second counts from the return.
      await tester.pump(const Duration(minutes: 1));
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 950));
      expect(_reconnecting, findsNothing);
      await tester.pump(const Duration(milliseconds: 100));
      expect(_reconnecting, findsOneWidget);

      final style = tester.widget<Text>(_reconnecting).style!;
      expect(style.fontSize, AppType.captionSize);
      expect(style.color, AppPalette.textSecondary);
      final at = tester.getRect(_reconnecting);
      final chat = tester.getRect(find.byType(ChatTranscriptView));
      expect(at.left, chat.left + 16);
      expect(at.bottom, lessThanOrEqualTo(chat.bottom));
      final last = tester.getRect(_row(hadWords.last));
      expect(at.top, greaterThanOrEqualTo(last.bottom));

      await tester.pump(const Duration(seconds: 2));
      await tester.pump();
      expect(_reconnecting, findsOneWidget);
      await phone.comesUp();
      await tester.pump();
      expect(_reconnecting, findsNothing);
      await phone.close();
    });

    testWidgets('is heard once, though the chat goes on under it', (
      tester,
    ) async {
      final semantics = tester.ensureSemantics();
      final phone = await open(tester);
      phone
        ..leaves()
        ..readable = false;
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      final node = tester.getSemantics(_reconnecting);
      expect(node.label, 'Reconnecting…');
      expect(node.flagsCollection.isLiveRegion, isTrue);
      expect(
        node.getSemanticsData().hasAction(SemanticsAction.tap),
        isFalse,
        reason: 'nothing to press',
      );
      await phone.hear('text_delta', {'content': 'The header is fixed.'});
      expect(tester.getSemantics(_reconnecting).id, node.id);
      expect(find.bySemanticsLabel('Reconnecting…'), findsOneWidget);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('leaves ↓ where it is, on top', (tester) async {
      final phone = await open(tester, chatRows(40));
      await phone.glass.up(400);
      final was = tester.getRect(toEnd);
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      expect(tester.getRect(toEnd), was);
      await tester.tap(toEnd);
      await frames(tester);
      expect(phone.glass.offset, 0);
      await phone.close();
    });

    testWidgets('stands in place of the terminal\'s own, which is not there '
        'under a chat', (tester) async {
      final semantics = tester.ensureSemantics();
      final phone = await open(tester);
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(_answersWithin);
      await tester.pump(const Duration(seconds: 2));
      expect(_reconnecting, findsOneWidget);
      expect(_blur, findsNothing);
      expect(
        find.bySemanticsLabel('Reconnecting to the harness'),
        findsNothing,
      );

      await chatViewStore.setShowsChat('m', 'a', false);
      await tester.pump();
      await tester.pump(_second);
      expect(_reconnecting, findsNothing);
      expect(_blur, findsOneWidget);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('is not there for a computer that is off, which has its own '
        'words', (tester) async {
      final phone = await open(tester);
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget, reason: 'nobody knows yet');
      await phone.app.handleMachineEventForTest('m', {
        'type': 'node_status',
        'payload': {'online': false},
      });
      await tester.pump();
      await tester.pump(_second);
      expect(_reconnecting, findsNothing);
      expect(find.byKey(const ValueKey('terminal-title-away')), findsOneWidget);
      phone.shows(hadWords);
      await phone.close();
    });

    testWidgets('is not there for a computer that is locked', (tester) async {
      final phone = await open(tester);
      phone.leavesAndLineDies();
      await phone.comesBack();
      phone.app.stateOf('m')!.needsLink = true;
      phone.app.connectionStatusForTest('m', ConnectionStatus.disconnected);
      await tester.pump(const Duration(seconds: 3));
      expect(_reconnecting, findsNothing);
      phone.shows(hadWords);
      await phone.close();
    });

    testWidgets('is not there on the page beside the one in front', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.show(isActive: false);
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(const Duration(seconds: 2));
      expect(_reconnecting, findsNothing);
      await phone.show();
      expect(_reconnecting, findsNothing);
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      await phone.close();
    });

    testWidgets('is not there under another page, nor its second counted', (
      tester,
    ) async {
      final phone = await open(tester);
      phone
        ..leaves()
        ..readable = false;
      final navigator = tester.state<NavigatorState>(find.byType(Navigator));
      unawaited(
        navigator.push(
          MaterialPageRoute<void>(builder: (_) => const Scaffold()),
        ),
      );
      await phone.comesBack();
      await tester.pump(const Duration(seconds: 3));
      navigator.pop();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 900));
      expect(_reconnecting, findsNothing);
      await tester.pump(const Duration(milliseconds: 400));
      expect(_reconnecting, findsOneWidget);
      await phone.close();
    });
  });

  group("the chat's foot, until the chat is up to date,", () {
    testWidgets('holds the work it said, as it stood, then keeps its room '
        'under the line', (tester) async {
      final phone = await open(tester);
      await phone.starts();
      phone.chat.workingSince = DateTime.now().subtract(
        const Duration(seconds: 12),
      );
      await phone.hear('text_delta', {'content': 'It is in the theme.'});
      expect(find.text('Working… 12s'), findsOneWidget);
      final work = tester.getRect(find.text('Working… 12s'));
      final rows = tester.getRect(_row(hadWords.last));
      phone
        ..leavesAndLineDies()
        // The clock on the wall goes on, and the test's does not.
        ..chat.workingSince = DateTime.now().subtract(
          const Duration(minutes: 5),
        )
        ..lists('working');
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 900));
      expect(tester.getRect(find.text('Working… 12s')), work);
      expect(find.byType(TypingDots), findsOneWidget);

      await tester.pump(const Duration(milliseconds: 200));
      expect(_reconnecting, findsOneWidget);
      expect(find.text('Working… 12s').hitTestable(), findsNothing);
      expect(find.bySemanticsLabel('Typing'), findsNothing);
      expect(tester.getRect(_row(hadWords.last)), rows);
      expect(stopButton, findsOneWidget, reason: 'as today');

      await tester.pump(const Duration(milliseconds: 1900));
      await tester.pump();
      await phone.comesUp();
      await frames(tester);
      expect(_reconnecting, findsNothing);
      phone.works(timed: false);
      await phone.close();
    });

    testWidgets('holds how long the turn before took, and nothing new comes '
        'in its place', (tester) async {
      final phone = await open(tester);
      await phone.starts();
      await phone.ends();
      expect(_worked, findsOneWidget);
      final rows = tester.getRect(_row(hadWords.first).first);
      phone
        ..leavesAndLineDies()
        ..page = [...had, asked];
      await phone.comesBack();
      expect(_worked, findsOneWidget);
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_worked.hitTestable(), findsNothing);
      expect(tester.getRect(_row(hadWords.first).first), rows);
      await phone.close();
    });
  });
}

const _question = <String, dynamic>{
  'requestId': 'q1',
  'questions': [
    {
      'key': 'k',
      'q': 'Which changelog?',
      'options': ['The app', 'The CLI'],
    },
  ],
};
