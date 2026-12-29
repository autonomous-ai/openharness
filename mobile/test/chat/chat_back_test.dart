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
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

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

/// What turns in the chat, apart from the message box: its first read, or a tool.
final _turning = find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.byType(CircularProgressIndicator),
);
final _composerTurns = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(CircularProgressIndicator),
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

  /// Set, the old channel closes only once this completes, and until then nothing is said of the dial.
  Completer<void>? closing;
  Completer<Never> _lost = Completer()..future.ignore();
  Completer<void> _up = Completer();

  /// The questions on it are over, as those of a line that is let go of, and those that wait for it to be up.
  void lose() {
    _lost.completeError(StateError('WS disconnected'));
    _lost = Completer()..future.ignore();
    _up = Completer();
  }

  /// What waited for it to be up goes out, which is after it said that it is (`WsConn._markReady`).
  void flush() {
    _up.complete();
    _up = Completer();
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
    await closing?.future;
    onDial?.call();
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    // Each page reads its computer's accounts ahead, for its menu (#6277): no part of what a chat reads.
    if (type == 'accounts_list') throw refusal('UNSUPPORTED');
    final unanswered = <Future<Map<String, dynamic>>>[
      _lost.future,
      if (dead || !ready)
        Future.delayed(timeout, () => throw WsRequestTimeout(type)),
    ];
    if (!ready) {
      return Future.any([
        ...unanswered,
        _up.future.then(
          (_) => request(type, payload: payload, timeout: timeout),
        ),
      ]);
    }
    var answer = super.request(type, payload: payload, timeout: timeout);
    if (type == 'agent_messages') {
      // Heard by nobody while it is on its way, a refusal is no error yet.
      answer = answer.then((_) => _whose(payload['ids'] as List<String>))
        ..ignore();
    }
    if (refused.contains(type)) throw refusal('UNSUPPORTED');
    if (dead) return Future.any(unanswered);
    final way = slow[type]?.future;
    return way == null
        ? answer
        : Future.any([_lost.future, way.then((_) => answer)]);
  }
}

/// A signed-in phone whose app goes into a pocket and comes back, with the chat of agent `a` open.
class _Phone extends ChatPhone {
  _Phone(super.tester, {super.sessionId}) : super(line: _Line.new) {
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
    line.flush();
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

  /// The chat with no page around it, in letters [letters] times as large.
  Future<ChatConversation> alone(
    WidgetTester tester, {
    double letters = 1,
  }) async {
    final chat = ChatConversation(
      read: (_) async => (events: had, hasMore: false, oldestCursor: null),
    );
    await chat.open();
    await tester.pumpWidget(
      phoneApp(
        Scaffold(
          body: ChatTranscriptView(conversation: chat, reconnects: true),
        ),
        textScale: letters,
      ),
    );
    await tester.pump();
    return chat;
  }

  /// With agent `b` on the computer too.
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

    testWidgets('the line kept, and the computer slow to list its agents '
        'since before', (tester) async {
      final phone = await open(tester);
      await phone.drops();
      final list = phone.line.slow['agents_list'] = Completer();
      await phone.returns();
      phone
        ..leaves()
        ..page = [...had, ...missed];
      await phone.comesBack();
      await frames(tester);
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

  testWidgets('in sight and not in front, under a system sheet or beside '
      'another app, it is read as its line is back, and not again in '
      'front', (tester) async {
    final phone = await open(tester);
    lifecycleTo(AppLifecycleState.inactive);
    await phone.drops();
    phone.page = [...had, ...missed];
    await tester.pump(_second);
    await tester.pump(_second);
    expect(_reconnecting, findsOneWidget);

    await phone.returns();
    phone.shows([...hadWords, ...missedWords]);
    expect(_reconnecting, findsNothing);
    expect(phone.newestRead, 2);

    await phone.comesBack();
    await frames(tester);
    expect(phone.newestRead, 2);
    await phone.close();
  });

  testWidgets('hidden, how a tool ended is not read, and it is once the app is '
      'in sight', (tester) async {
    final phone = await open(tester);
    lifecycleTo(AppLifecycleState.hidden);
    await phone.turn(['t']);
    expect(phone.newestRead, 1);

    lifecycleTo(AppLifecycleState.inactive);
    await frames(tester);
    expect(phone.newestRead, 2);
    await phone.comesBack();
    expect(phone.newestRead, 2);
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

  testWidgets('a chat shorter than the screen reads what it missed first, and '
      'only then the pages before that', (tester) async {
    final phone = _Phone(tester)
      ..page = had
      ..hasMore = true
      ..older = [_says('Look at the header')];
    await phone.open(isActive: false);
    phone.leavesAndLineDies();
    await phone.comesBack();
    await phone.show();
    List<Object?> pages() => [
      for (final read in phone.conn.payloads['session_get']!) read['before'],
    ];
    expect(pages(), [null]);
    await tester.pump(_answersWithin);
    await phone.comesUp();
    await frames(tester, count: 12);
    expect(pages().take(2), [null, null]);
    expect(pages().skip(2), isNotEmpty);
    expect(pages().skip(2), isNot(contains(null)));
    await phone.close();
  });

  group('while the app was away', () {
    testWidgets('/clear was run: the new conversation is there, and the line '
        'goes by it from then on', (tester) async {
      final phone = await open(tester);
      phone
        ..leavesAndLineDies()
        ..pages = ((asked) => {
          'events': asked['sessionId'] == 'session-new'
              ? [_says('A new start'), answer('Yes.')]
              : had,
          'hasMore': false,
        })
        ..line.answers['agents_list'] = {
          'agents': [
            agentJson(
              'a',
              sessionId: 'session-new',
              extra: ChatPhone.activity('idle'),
            ),
          ],
        };
      await phone.comesBackOnNewLine();
      phone.shows(['A new start', 'Yes.']);
      expect(_row(hadWords.first), findsNothing);
      expect(phone.readsOf('new'), 1);
      expect(_reconnecting, findsNothing);

      phone.leaves();
      final page = phone.line.slow['session_get'] = Completer();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      page.complete();
      await frames(tester);
      expect(_reconnecting, findsNothing);
      await phone.close();
    });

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
      expect(find.text('Which changelog?'), findsOneWidget);
      await phone.close();
    });

    testWidgets('a question was answered elsewhere: its card is gone', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.hear('commander_question', _question);
      await tester.pump(_screenTakes);
      await tester.pump();
      expect(find.text('Which changelog?'), findsOneWidget);
      phone.leavesAndLineDies();
      await phone.comesBackOnNewLine();
      await phone.hear('commander_questions_open', {'requestIds': <String>[]});
      expect(find.text('Which changelog?'), findsNothing);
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

    for (final (how, opened) in <(String, Future<void> Function(_Phone))>[
      ('opened from the list', (phone) => phone.show(agentId: 'b')),
      ('swiped back to', (phone) => phone.show(isActive: false)),
    ]) {
      testWidgets('three times is tried as often again once the chat is $how, '
          'and never for a build', (tester) async {
        final phone = await both(tester);
        final read = phone.newestRead;
        phone
          ..leaves()
          ..readable = false
          ..page = [...had, ...missed];
        await phone.comesBack();
        Future<void> rests(int reads) async {
          for (var i = 0; i < 8; i++) {
            await tester.pump(_second);
          }
          await phone.show();
          await tester.pump(const Duration(minutes: 10));
          await phone.show();
          expect(phone.newestRead, read + reads);
          expect(_reconnecting, findsOneWidget);
        }

        await rests(3);
        await opened(phone);
        await tester.pump(const Duration(minutes: 1));
        expect(phone.newestRead, read + 3);
        await phone.show();
        await rests(6);

        phone.readable = true;
        await opened(phone);
        await phone.show();
        phone.shows([...hadWords, ...missedWords]);
        expect(_reconnecting, findsNothing);
        expect(phone.newestRead, read + 7);
        await phone.close();
      });
    }

    final list = find.byType(TerminalSearchOverlay);

    /// The list of agents swiped in over the chat.
    Future<void> opensList(WidgetTester tester) async {
      await tester.dragFrom(
        tester.getCenter(find.byType(TerminalPage)) - const Offset(120, 0),
        const Offset(300, 0),
      );
      await frames(tester);
      expect(list, findsOneWidget);
    }

    for (final (how, closes) in <(String, Future<void> Function(_Phone))>[
      (
        "its own row's tap",
        (phone) => phone.tester.tap(
          find.descendant(
            of: list,
            matching: find.text('a', findRichText: true),
          ),
        ),
      ),
      ('back', (phone) => phone.tester.binding.handlePopRoute()),
      (
        'a swipe',
        (phone) => phone.tester.fling(list, const Offset(-300, 0), 1500),
      ),
    ]) {
      testWidgets('three times is tried as often again once the list of agents '
          'over the chat is closed by $how, and not as it opens', (
        tester,
      ) async {
        final phone = await both(tester);
        final read = phone.newestRead;
        Future<void> goes() async {
          await closes(phone);
          await frames(tester);
          expect(list, findsNothing);
        }

        await opensList(tester);
        await goes();
        expect(phone.newestRead, read, reason: 'nothing is owed');

        phone
          ..leaves()
          ..readable = false
          ..page = [...had, ...missed];
        await phone.comesBack();
        Future<void> rests(int reads) async {
          for (var i = 0; i < 8; i++) {
            await tester.pump(_second);
          }
          await tester.pump(const Duration(minutes: 10));
          expect(phone.newestRead, read + reads);
          expect(_reconnecting, findsOneWidget);
        }

        await rests(3);
        await opensList(tester);
        await rests(3);
        await goes();
        await rests(6);

        phone.readable = true;
        await opensList(tester);
        await rests(6);
        await goes();
        phone.shows([...hadWords, ...missedWords]);
        expect(_reconnecting, findsNothing);
        expect(phone.newestRead, read + 7);
        await phone.close();
      });
    }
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

    testWidgets('one never opened: its spinner says it, and the line only '
        'what is old', (tester) async {
      final phone = await both(tester);
      phone.leavesAndLineDies();
      phone.others = [...phone.others, answer('The page is there.')];
      final closing = phone.line.closing = Completer();
      await phone.comesBack();
      await phone.show(agentId: 'b');
      void spins() {
        expect(_turning, findsOneWidget);
        expect(_reconnecting, findsNothing);
      }

      await tester.pump(_second);
      spins();
      await tester.pump(_answersWithin);
      expect(phone.line.dials, 1);
      await tester.pump(_second);
      spins();
      closing.complete();
      final list = phone.line.slow['agents_list'] = Completer();
      await tester.pump(_second);
      spins();
      await phone.comesUp();
      phone.shows(['Add a page', 'The page is there.']);
      expect(_reconnecting, findsNothing, reason: 'not a second of it yet');
      list.complete();
      await phone.close();
    });
  });

  group('a chat opened before its line is up is read once, and has no '
      'Reconnecting…, though the list of agents is late:', () {
    testWidgets('as the app starts', (tester) async {
      final phone = _Phone(tester)
        ..page = had
        ..line.ready = false
        ..app.stateOf('m')!.connectionStatus = ConnectionStatus.connecting;
      await phone.open();
      await tester.pump(const Duration(seconds: 2));
      final list = phone.line.slow['agents_list'] = Completer();
      await phone.comesUp();
      phone.shows(hadWords);
      for (var i = 0; i < 4; i++) {
        expect(_reconnecting, findsNothing);
        await tester.pump(const Duration(milliseconds: 500));
      }
      expect(phone.app.workKnown('m'), isFalse);
      expect(phone.newestRead, 1);
      list.complete();
      await phone.close();
    });

    testWidgets('while the app dials it anew', (tester) async {
      final phone = await both(tester);
      final closing = phone.line.closing = Completer();
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(_answersWithin);
      expect(phone.line.dials, 1);
      await phone.show(agentId: 'b');
      closing.complete();
      final list = phone.line.slow['agents_list'] = Completer();
      await tester.pump(_second);
      await phone.comesUp();
      phone.shows(['Add a page']);
      await tester.pump(const Duration(milliseconds: 1500));
      expect(_reconnecting, findsNothing);
      expect(phone.app.workKnown('m'), isFalse);
      expect(phone.readsOf('b'), 1);
      list.complete();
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

    testWidgets('counts its second anew where the app left again before the '
        'line was proved', (tester) async {
      final phone = await open(tester);
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 900));
      phone.leaves();
      await tester.pump(const Duration(minutes: 1));
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 900));
      expect(_reconnecting, findsNothing);
      await tester.pump(const Duration(milliseconds: 200));
      expect(_reconnecting, findsOneWidget);
      await phone.close();
    });

    testWidgets('comes as well for a line lost under a system sheet, with the '
        'app in sight and not in front', (tester) async {
      final phone = await open(tester);
      await phone.starts();
      lifecycleTo(AppLifecycleState.inactive);
      await tester.pump(_second);
      await phone.drops();
      expect(_reconnecting, findsNothing);
      await tester.pump(_second);
      expect(_reconnecting, findsOneWidget);
      expect(timedWork.hitTestable(), findsNothing);

      await phone.comesBack();
      expect(_reconnecting, findsOneWidget);
      await phone.returns();
      expect(_reconnecting, findsNothing);
      await phone.close();
    });

    testWidgets('goes with the computer\'s answer where there is nothing to '
        'read: nobody has talked to the agent yet', (tester) async {
      final phone = _Phone(tester, sessionId: null);
      await phone.open();
      final gate = phone.line.slow['terminal_capabilities'] = Completer();
      phone.leaves();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      gate.complete();
      await frames(tester);
      expect(_reconnecting, findsNothing);
      expect(phone.pagesRead, 0);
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

    testWidgets('lets a finger that comes down on it move the chat', (
      tester,
    ) async {
      final phone = await open(tester, chatRows(40));
      phone.leavesAndLineDies();
      await phone.comesBack();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(phone.glass.offset, 0);
      await tester.dragFrom(
        tester.getCenter(_reconnecting),
        const Offset(0, 300),
      );
      await tester.pump();
      expect(phone.glass.offset, greaterThan(200));
      await phone.close();
    });

    for (final letters in [19 / 14, 2.0]) {
      testWidgets('is under the last row, which stays where it is, in letters '
          '${letters.toStringAsFixed(1)} times as large', (tester) async {
        final chat = await alone(tester, letters: letters);
        final last = tester.getRect(_row(hadWords.last));
        chat.fallBehind();
        await tester.pump(const Duration(milliseconds: 1100));
        expect(tester.getRect(_row(hadWords.last)), last);
        expect(
          tester.getRect(_reconnecting).top,
          greaterThanOrEqualTo(last.bottom),
        );
        await chat.readAgain();
        await tester.pump();
        expect(_reconnecting, findsNothing);
        expect(tester.getRect(_row(hadWords.last)), last);
      });
    }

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

    testWidgets('stands for a computer that went off as long as the account '
        'says that it runs, and then gives way to its own words', (
      tester,
    ) async {
      final phone = await open(tester);
      Future<void> listed(String status) {
        phone.app.machines = [
          Machine(
            machineId: 'm',
            authMode: MachineAuthMode.remote,
            name: 'studio',
            status: status,
          ),
        ];
        return phone.app.refreshMachines();
      }

      final away = find.byKey(const ValueKey('terminal-title-away'));
      await listed('running');
      await phone.app.handleMachineEventForTest('m', {
        'type': 'node_status',
        'payload': {'online': false},
      });
      await tester.pump();
      expect(_reconnecting, findsNothing);
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      expect(away, findsNothing);

      await listed('offline');
      await tester.pump();
      await tester.pump(_second);
      expect(_reconnecting, findsNothing);
      expect(away, findsOneWidget);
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

  /// What [look] sees in each frame from now on.
  List<T> inFrames<T>(WidgetTester tester, T Function() look) {
    final seen = <T>[];
    void frame(Duration _) {
      seen.add(look());
      tester.binding.addPostFrameCallback(frame);
    }

    tester.binding.addPostFrameCallback(frame);
    return seen;
  }

  /// Whether Stop is there, in each frame from now on.
  List<bool> stopInFrames(WidgetTester tester) =>
      inFrames(tester, () => stopButton.evaluate().isNotEmpty);

  group("a question's card, over a line whose socket closed by itself,", () {
    final card = find.text('Approve Bash: make');

    testWidgets('stands in every frame and moves no row, and goes as the next '
        'line says that it was answered elsewhere', (tester) async {
      final phone = await open(tester);
      await phone.starts();
      phone.lists('working');
      await phone.hear('commander_question', _permission);
      final was = tester.getRect(_row(hadWords.last));
      final seen = inFrames(
        tester,
        () => (
          card.evaluate().length,
          _row(hadWords.last).evaluate().isEmpty
              ? null
              : tester.getRect(_row(hadWords.last)),
        ),
      );
      Future<void> lineIsLost() async {
        await phone.drops();
        await tester.pump(_second);
        await tester.pump();
        await phone.returns();
      }

      await lineIsLost();
      await phone.hear('commander_question', _permission);
      await phone.hear('commander_questions_open', {
        'requestIds': ['q_run'],
      });
      await lineIsLost();
      expect(seen, isNotEmpty);
      expect(seen.toSet(), {(1, was)});

      await phone.hear('commander_questions_open', {'requestIds': <String>[]});
      expect(card, findsNothing);
      await phone.close();
    });

    testWidgets("says of an answer that it wasn't sent, and takes it once the "
        'next one is up', (tester) async {
      final phone = await open(tester);
      await phone.hear('commander_question', _permission);
      phone.line.ready = false;
      await phone.drops();
      List<Object?> answers() => [
        ...?phone.conn.payloads['question_response']?.map(
          (sent) => sent['answers'],
        ),
      ];
      final no = find.widgetWithText(OutlinedButton, '2. No');
      await tester.tap(no);
      await frames(tester);
      expect(find.text('Not sent. Try again.'), findsOneWidget);

      await phone.comesUp();
      await phone.hear('commander_question', _permission);
      await phone.hear('commander_questions_open', {
        'requestIds': ['q_run'],
      });
      expect(answers(), isEmpty, reason: 'it said so');
      await tester.tap(no);
      await frames(tester);
      expect(answers(), [
        {'Approve Bash': 'No'},
      ]);
      expect(find.textContaining('Not sent'), findsNothing);
      await phone.close();
    });
  });

  testWidgets('at work, with a line whose socket closed by itself, Stop stands '
      'in every frame, and goes once the computer is not heard of for 12 s', (
    tester,
  ) async {
    final phone = await open(tester);
    await phone.starts();
    phone.lists('working');
    final stops = stopInFrames(tester);
    await phone.drops();
    await tester.pump(_second);
    final list = phone.line.slow['agents_list'] = Completer<void>();
    await phone.returns();
    await tester.pump(_second);
    list.complete();
    await frames(tester);
    expect(stops, isNotEmpty);
    expect(stops, isNot(contains(false)));
    phone.works(timed: false);

    await phone.drops();
    await tester.pump(const Duration(seconds: 12));
    expect(stopButton, findsNothing);
    expect(phone.app.agentIsProcessing('m', 'a'), isFalse);
    await phone.close();
  });

  group('at work, with a line that died while the app was away, Stop', () {
    /// The turn heard begin, and the app back on a new line whose list of agents takes two seconds. Gives whether Stop
    /// was there in each frame since the app left, and what lets the list end. [page] is the chat's by then.
    Future<(_Phone, List<bool>, Completer<void>)> back(
      WidgetTester tester,
      String state, [
      _Events? page,
    ]) async {
      final phone = await open(tester);
      await phone.starts();
      phone
        ..page = page ?? phone.page
        ..lists(state)
        ..leavesAndLineDies();
      final list = phone.line.slow['agents_list'] = Completer<void>();
      final stops = stopInFrames(tester);
      await phone.comesBackOnNewLine();
      await tester.pump(const Duration(seconds: 2));
      expect(phone.line.dials, 1);
      expect(stops, isNotEmpty);
      expect(stops, isNot(contains(false)));
      return (phone, stops, list);
    }

    testWidgets('stands in every frame, and goes on standing', (tester) async {
      final (phone, stops, list) = await back(tester, 'working');
      list.complete();
      await frames(tester);
      expect(stops, isNot(contains(false)));
      phone.works(timed: false);
      await phone.close();
    });

    testWidgets('goes as the list says that the turn ended meanwhile', (
      tester,
    ) async {
      final (phone, _, list) = await back(tester, 'idle');
      list.complete();
      await frames(tester);
      phone.rests();
      await phone.close();
    });

    testWidgets('goes as the computer refuses its list', (tester) async {
      final (phone, _, list) = await back(tester, 'working');
      list.completeError(refusal('UNAVAILABLE'));
      await frames(tester);
      phone.rests();
      await phone.close();
    });

    // The computer lists a turn that waits on the person as unknown, and tells no beat of it.
    testWidgets('stands while the agent asks and once it is answered, and goes '
        'with the turn, which ends before any beat: its tools have their check '
        'marks', (tester) async {
      Finder marks(IconData icon) => find.descendant(
        of: find.byType(ChatTranscriptView),
        matching: find.byIcon(icon),
      );
      final (phone, stops, list) = await back(tester, 'unknown', [
        ...had,
        asked,
        toolStart('t'),
      ]);
      await phone.hear('commander_question', _permission);
      await phone.hear('commander_questions_open', {
        'requestIds': ['q_run'],
      });
      list.complete();
      await frames(tester);
      await tester.pump(const Duration(minutes: 1));
      await phone.hear('commander_question_close', {'requestId': 'q_run'});
      await tester.pump(const Duration(seconds: 4));
      expect(stops, isNot(contains(false)));
      phone.works(timed: false);
      expect(marks(LucideIcons.check), findsNothing);

      phone.page = [...had, asked, toolStart('t'), toolEnd('t')];
      await phone.ends();
      await frames(tester);
      phone.rests();
      expect(marks(LucideIcons.check), findsOneWidget);
      expect(marks(LucideIcons.dot), findsNothing);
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

    testWidgets('moves no more once the line stands: no frame is asked for', (
      tester,
    ) async {
      final chat = await alone(tester);
      chat.ingest('turn_started', const {});
      await tester.pump();
      expect(find.byType(TypingDots), findsOneWidget);
      expect(tester.binding.hasScheduledFrame, isTrue);
      chat.fallBehind();
      await tester.pump(const Duration(milliseconds: 1100));
      expect(_reconnecting, findsOneWidget);
      await tester.pump();
      expect(tester.binding.hasScheduledFrame, isFalse);
      await tester.pumpWidget(const SizedBox());
      chat.dispose();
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

  group('while the line stands, no tool turns or is heard to run, and its '
      'words stay where they are:', () {
    for (final (name, tools, opens) in [
      ('one alone', ['t1'], false),
      ('a folded run', ['t1', 't2'], false),
      ('the lines of an open run', ['t1', 't2'], true),
    ]) {
      testWidgets(name, (tester) async {
        final semantics = tester.ensureSemantics();
        final phone = await open(tester);
        await phone.starts();
        await phone.runsTools(tools);
        if (opens) {
          await tester.tap(_row('${tools.last} make'));
          await frames(tester);
        }
        final running = find.bySemanticsLabel(RegExp('Running'));
        expect(_turning, findsWidgets);
        expect(running, findsWidgets);
        final was = phone.glass.lines;

        phone.leavesAndLineDies();
        await phone.comesBack();
        await tester.pump(const Duration(milliseconds: 1100));
        expect(_reconnecting, findsOneWidget);
        expect(_turning, findsNothing);
        expect(running, findsNothing);
        phone.glass.still(was);
        expect(stopButton, findsOneWidget);
        expect(_composerTurns, findsOneWidget, reason: 'it stands with Stop');

        phone
          ..page = [...had, asked, for (final id in tools) toolStart(id)]
          ..lists('working');
        await tester.pump(_answersWithin);
        await phone.comesUp();
        await frames(tester);
        expect(_reconnecting, findsNothing);
        expect(_turning, findsWidgets);
        semantics.dispose();
        await phone.close();
      });
    }
  });
}

/// The computer's own card of a command that it waits on.
const _permission = <String, dynamic>{
  'requestId': 'q_run',
  'questions': [
    {
      'key': 'Approve Bash',
      'q': 'Approve Bash: make',
      'options': ['Yes', 'No'],
    },
  ],
  'permission': {
    'dialog': 'permission',
    'resolution': 'desktop',
    'command': 'make',
    'whole': true,
  },
};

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
