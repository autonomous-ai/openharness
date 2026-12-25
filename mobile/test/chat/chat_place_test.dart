import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_run.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../phone_edge/edge_fixture.dart';
import 'chat_fixture.dart';

const _frame = Duration(milliseconds: 16);

typedef _Change = FutureOr<void> Function(OpenChat chat);

void _say(OpenChat chat, String text) =>
    chat.conversation.ingest('text_delta', {'content': text});

/// The tool's name in the line of the tool [id]: it stands there open or not.
Finder _nameOf(String id) => find
    .descendant(
      of: find.byWidgetPredicate(
        (widget) => widget is ChatToolLine && widget.item.toolId == id,
      ),
      matching: find.byType(Text),
    )
    .first;

const _first = (id: '1', text: 'waits first', says: true);
const _second = (id: '2', text: 'waits second', says: true);

/// The first of two messages that wait, waiting no more.
final _waitsOver = <String, _Change>{
  'given back': (_) {},
  'taken in while the agent works': (chat) =>
      chat.conversation.ingest('user_message', {'content': _first.text}),
  'read as the next turn': (chat) => chat.conversation
    ..ingest('turn_ended', {})
    ..ingest('turn_started', {'userMessage': _first.text}),
};

/// What happens to a chat while somebody reads it. [below]: how much of the foot of the screen it takes.
final _changes = <(String, {double below, _Change change})>[
  ('a new row', below: 0, change: (chat) => _say(chat, 'new and short')),
  (
    'a new row taller than three screens',
    below: 0,
    change: (chat) => _say(chat, paragraphs('new', 60)),
  ),
  (
    'many rows at once',
    below: 0,
    change: (chat) => chat.hear(chatRows(38, 'new')),
  ),
  (
    'many tools at once, in one row',
    below: 0,
    change: (chat) {
      for (var i = 0; i < 40; i++) {
        chat.conversation.ingest('tool_start', {'id': 'n$i', 'tool': 'Read'});
      }
    },
  ),
  (
    'the typing dots and the status line',
    below: 0,
    change: (chat) => chat.conversation.ingest('turn_started', {}),
  ),
  (
    'a message that waits',
    below: 0,
    change: (chat) => chat.page.change(() => chat.page.waiting = [_first]),
  ),
  (
    'a question',
    below: 260,
    change: (chat) =>
        chat.page.change(() => chat.page.question = questionOf('Go on?')),
  ),
  (
    'a taller message box',
    below: 60,
    change: (chat) => chat.page.change(() => chat.page.box += 60),
  ),
  (
    'a line over the message box',
    below: 60,
    change: (chat) => chat.page.change(() => chat.page.line = 'Not sent'),
  ),
  (
    'a line, a taller box and a new row together',
    below: 120,
    change: (chat) => chat.page.change(() {
      chat.page
        ..line = 'Not sent'
        ..box += 60;
      _say(chat, 'new and short');
    }),
  ),
  (
    'the newest page read again',
    below: 0,
    change: (chat) => chat.conversation.readNewest(),
  ),
];

/// Many rows that come while a reader is up: what they are, and how many.
final _arrivals = <String, List<Map<String, dynamic>>>{
  '100 tools': lineRows(100, 'new'),
  '40 rows of every kind': [...chatRows(40, 'new'), answer('The newest')],
};

/// The chat is at its end, and so is the newest row.
void _atNewest(OpenChat chat, String newest) {
  expect(chat.offset, 0);
  expect(chat.inSight, contains(newest));
  expect(chat.inSight[newest], greaterThan(chat.end - 140));
}

void _motionOff(WidgetTester tester) {
  tester.platformDispatcher.accessibilityFeaturesTestValue =
      const FakeAccessibilityFeatures(disableAnimations: true);
  addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
}

void main() {
  group('scrolled up, the lines being read stand still:', () {
    for (final (far, points) in [
      ('a little', 20.0),
      ('some', 400.0),
      ('far', 5000.0),
    ]) {
      for (final (what, :below, :change) in _changes) {
        testWidgets('$far, $what', (tester) async {
          final chat = await openChat(tester);
          await chat.up(points);
          final was = chat.lines, bottom = chat.end - below;
          await change(chat);
          await tester.pump();
          chat.still(was, bottom: bottom);
          await frames(tester);
          chat.still(was, bottom: bottom);
          await chat.close();
        });
      }

      testWidgets('$far, the last answer growing', (tester) async {
        final chat = await openChat(
          tester,
          events: [...chatRows(203), answer('The last answer')],
          streamsText: true,
        );
        await chat.up(points);
        // What grows is under every other line; a reader near the end sees it grow.
        final was = chat.lines..remove('The last answer');
        for (var i = 0; i < 20; i++) {
          _say(chat, '\n\n${paragraphs('more$i', 2)}');
          await tester.pump();
          chat.still(was);
        }
        await chat.close();
      });

      testWidgets('$far, what stood under them leaving again', (tester) async {
        final chat = await openChat(tester, question: questionOf('Go on?'));
        chat.page.change(
          () => chat.page
            ..box = 140
            ..line = 'Not sent',
        );
        chat.conversation.ingest('turn_started', {});
        await tester.pump();
        // Far enough that there is something to stand on.
        await chat.up(points + 400);
        final was = chat.lines, bottom = chat.end;
        chat.page.change(
          () => chat.page
            ..box = 80
            ..line = null
            ..question = null,
        );
        chat.conversation.ingest('turn_ended', {});
        await tester.pump();
        chat.still(was, bottom: bottom);
        await chat.close();
      });
    }

    for (final MapEntry(key: how, value: over) in _waitsOver.entries) {
      // Far enough that there is something to stand on: with both still in sight, and from afar.
      for (final points in [200.0, 5000.0]) {
        testWidgets('from $points, a waiting message $how', (tester) async {
          final chat = await openChat(tester);
          chat.conversation.ingest('turn_started', {});
          chat.page.change(() => chat.page.waiting = [_first, _second]);
          await tester.pump();
          await chat.up(points);
          // The waiting ones are under every other line, and move up as one goes.
          final was = chat.lines
            ..remove(_first.text)
            ..remove(_second.text);
          await over(chat);
          chat.page.change(() => chat.page.waiting = [_second]);
          await tester.pump();
          chat.still(was);
          await frames(tester);
          chat.still(was);
          await chat.close();
        });
      }
    }

    testWidgets('inside the answer that grows', (tester) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(21), answer(paragraphs('last', 60))],
        streamsText: true,
      );
      await chat.up(900);
      expect(chat.lines.keys, everyElement(startsWith('last')));
      final was = chat.lines;
      for (var i = 0; i < 10; i++) {
        _say(chat, '\n\n${paragraphs('more$i', 3)}');
        await tester.pump();
        chat.still(was);
      }
      await chat.close();
    });

    testWidgets('an older page', (tester) async {
      final chat = await openChat(tester, rows: 60, older: chatRows(60, 'old'));
      await chat.up(3000);
      final was = chat.lines;
      await chat.conversation.loadOlder();
      await tester.pump();
      expect(chat.conversation.items.first.text, startsWith('old0'));
      chat.still(was);
      await chat.close();
    });

    testWidgets('an open run that grows', (tester) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(24), ...toolRows(60, 'run')],
      );
      await tester.tap(find.text('Read 60 files'));
      await frames(tester);
      await chat.down();
      for (final (points, more) in [(20.0, 'more'), (900.0, 'last')]) {
        await chat.up(points);
        final was = chat.lines;
        expect(was.keys, everyElement(startsWith('run')));
        chat.hear(toolRows(8, more));
        await tester.pump();
        chat.still(was);
        await frames(tester);
        chat.still(was);
      }
      await chat.close();
    });

    for (final open in [true, false]) {
      testWidgets('older tools that join ${open ? 'an open' : 'a folded'} run '
          'whose row is the topmost', (tester) async {
        final older = Completer<void>();
        final chat = await openChat(
          tester,
          events: [...toolRows(30, 'run'), ...chatRows(12)],
          older: [...chatRows(30, 'old'), ...toolRows(20, 'older')],
          olderComes: older.future,
        );
        // Up to the first there is.
        for (var i = 0; i < 12; i++) {
          await tester.drag(chat.list, const Offset(0, 400));
          await tester.pump();
        }
        await frames(tester);
        final row = find.text('Read 30 files');
        if (open) await tester.tap(row);
        await frames(tester);
        expect(chat.conversation.loadingOlder, isTrue);
        final was = chat.lines, top = tester.getTopLeft(row).dy;
        expect(top, lessThan(was.values.reduce(math.min)));
        expect(was.containsKey('run0 make'), open);

        older.complete();
        await tester.idle();
        await tester.pump();
        expect(chat.conversation.items.first.text, startsWith('old0'));
        chat.still(was);
        await frames(tester);
        chat.still(was);
        await chat.close();
      });
    }

    testWidgets('an open run, scrolled away and back: it is still open', (
      tester,
    ) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(60), ...toolRows(5, 'run'), answer('Read.')],
      );
      final row = find.text('Read 5 files');
      await tester.tap(row);
      await frames(tester);
      await chat.up(4000);
      expect(row, findsNothing);
      await chat.down();
      expect(row, findsOneWidget);
      expect(chat.lines.keys, containsAll(['run0 make', 'run4 make']));
      await chat.close();
    });

    testWidgets('an open run of 200 builds no more than the screen and what '
        'is ahead of it', (tester) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(24), ...toolRows(200, 'run'), answer('Read.')],
      );
      final built = <String>[];
      debugOnRebuildDirtyWidget = (element, _) {
        if (element.widget.key
            case ObjectKey(value: ChatItem(role: ChatRole.tool, :final text))
            when text.startsWith('run')) {
          built.add(text);
        }
      };
      try {
        await tester.tap(find.text('Read 200 files'));
        await tester.pump();
        expect(built.length, inExclusiveRange(5, 60));
        built.clear();
        // Each change of the chat draws again what is built.
        chat.conversation.ingest('turn_started', {});
        await tester.pump();
        expect(built.length, inExclusiveRange(5, 60));
      } finally {
        debugOnRebuildDirtyWidget = null;
      }
      await chat.close();
    });

    testWidgets('read again for a message that waited, in an older page', (
      tester,
    ) async {
      final events = chatRows(30);
      final chat = await openChat(
        tester,
        events: events,
        older: chatRows(60, 'old'),
      );
      await chat.conversation.loadOlder();
      await tester.pump();
      await chat.up(9000);
      final was = chat.lines;
      expect(was.keys, everyElement(startsWith('old')));
      events.add(chatEvent('user_message', {'content': _first.text}));
      await chat.conversation.readAgain();
      await tester.pump();
      expect(chat.conversation.items.last.text, _first.text);
      chat.still(was);
      await frames(tester);
      chat.still(was);
      await chat.close();
    });

    testWidgets('the oldest rows let go of as new ones come', (tester) async {
      final chat = await openChat(tester, rows: ChatConversation.maxItems);
      await chat.up(3000);
      final was = chat.lines;
      _say(chat, 'new and short');
      await tester.pump();
      expect(chat.conversation.items, hasLength(ChatConversation.maxItems));
      chat.still(was);
      await chat.close();
    });

    testWidgets('a line under them going as rows come', (tester) async {
      final chat = await openChat(tester);
      chat.page.change(() => chat.page.line = 'Not sent');
      await tester.pump();
      // Nearer to the end than the line is high: only with the rows is there room to stand still.
      await chat.up(20);
      final was = chat.lines, bottom = chat.end;
      chat.page.change(() => chat.page.line = null);
      _say(chat, paragraphs('new', 4));
      chat.conversation.ingest('turn_started', {});
      await tester.pump();
      chat.still(was, bottom: bottom);
      await chat.close();
    });

    testWidgets(
      'read again without the rows being read: the oldest there are',
      (tester) async {
        final chat = await openChat(
          tester,
          rows: 30,
          older: chatRows(60, 'old'),
        );
        await chat.conversation.loadOlder();
        await tester.pump();
        await chat.up(9000);
        expect(chat.lines.keys, everyElement(startsWith('old')));
        await chat.conversation.readNewest();
        await frames(tester, count: 12);
        expect(tester.takeException(), isNull);
        expect(chat.offset, lessThanOrEqualTo(chat.position.maxScrollExtent));
        expect(find.text('r0 asks for the next one'), findsOneWidget);
        await chat.close();
      },
    );

    testWidgets('a finger on them moves them, a new row does not', (
      tester,
    ) async {
      final chat = await openChat(tester);
      final finger = await tester.startGesture(tester.getCenter(chat.list));
      await finger.moveBy(const Offset(0, 100));
      await finger.moveBy(const Offset(0, 200));
      await tester.pump();
      var was = chat.lines;
      _say(chat, 'new and short');
      await tester.pump();
      chat.still(was);
      was = chat.lines;
      _say(chat, paragraphs('new', 4));
      await finger.moveBy(const Offset(0, 30));
      await tester.pump();
      chat.still(was, by: 30);
      await finger.up();
      await frames(tester);
      await chat.close();
    });

    testWidgets('a flick goes as far with rows arriving as without', (
      tester,
    ) async {
      /// How far the lines went on the glass, and in how many frames.
      Future<(double, int)> flick({required bool rows}) async {
        final chat = await openChat(tester);
        await chat.up(1500);
        await tester.fling(chat.list, const Offset(0, 120), 1800);
        var was = chat.lines, went = 0.0, ticks = 0;
        while (chat.moves && ticks < 400) {
          if (rows && ticks < 60 && ticks % 4 == 0) _say(chat, 'new $ticks');
          await tester.pump(const Duration(milliseconds: 16));
          ticks++;
          final now = chat.lines;
          final line = now.keys.firstWhere(was.containsKey);
          went += now[line]! - was[line]!;
          was = now;
        }
        await chat.close();
        return (went, ticks);
      }

      final (alone, aloneTicks) = await flick(rows: false);
      final (joined, joinedTicks) = await flick(rows: true);
      expect(alone, greaterThan(300));
      expect(joined, moreOrLessEquals(alone, epsilon: 1));
      expect(joinedTicks, closeTo(aloneTicks, 2));
    }, variant: phoneSystems);
  });

  group('at the end, the chat follows:', () {
    for (final (what, below: _, :change) in _changes) {
      testWidgets(what, (tester) async {
        final chat = await openChat(tester);
        await change(chat);
        await frames(tester);
        expect(chat.offset, 0);
        expect(toEnd, findsNothing);
        final said = chat.conversation.items.last.text;
        if (said.isNotEmpty) {
          expect(
            find.textContaining(
              said.split('\n').last.trim(),
              findRichText: true,
            ),
            findsWidgets,
            reason: 'the newest row is on the screen',
          );
        }
        await chat.close();
      });
    }

    for (final MapEntry(key: how, value: over) in _waitsOver.entries) {
      testWidgets('a waiting message $how', (tester) async {
        final chat = await openChat(tester);
        chat.conversation.ingest('turn_started', {});
        chat.page.change(() => chat.page.waiting = [_first, _second]);
        await tester.pump();
        await over(chat);
        chat.page.change(() => chat.page.waiting = [_second]);
        await frames(tester);
        expect(chat.offset, 0);
        expect(toEnd, findsNothing);
        expect(chat.inSight, contains(_second.text));
        await chat.close();
      });
    }

    testWidgets('the foot shrinking under a reader just over it', (
      tester,
    ) async {
      final chat = await openChat(tester);
      chat.conversation.ingest('turn_started', {});
      await tester.pump();
      await chat.up(20);
      chat.conversation.ingest('turn_ended', {});
      await tester.pump();
      expect(chat.offset, greaterThanOrEqualTo(0));
      await frames(tester);
      expect(chat.offset, greaterThanOrEqualTo(0));
      await chat.close();
    });
  });

  group('a page shorter than the screen', () {
    final spinner = find.byType(CircularProgressIndicator);
    final more = find.text('Show more');
    Map<String, dynamic> said(String text) =>
        chatEvent('user_message', {'content': text});

    /// Three rows once it is folded: a message, 40 tools and an answer.
    List<Map<String, dynamic>> folded(String name) => [
      said('$name asks'),
      ...toolRows(40, name),
      answer(paragraphs(name, 2)),
    ];

    /// The pages asked for, by the number each has before [newest]; [read] gives it. There is always one more.
    Future<(OpenChat, List<int>)> open(
      WidgetTester tester, {
      required List<Map<String, dynamic>> newest,
      required FutureOr<List<Map<String, dynamic>>> Function(int page) read,
      ValueListenable<bool>? inFront,
    }) async {
      setPhone(tester, largePhone);
      final asked = <int>[];
      final conversation = ChatConversation(
        read: (before) async {
          if (before == null) {
            return (events: newest, hasMore: true, oldestCursor: '1');
          }
          final page = int.parse(before);
          asked.add(page);
          final events = await read(page);
          return (events: events, hasMore: true, oldestCursor: '${page + 1}');
        },
      );
      await conversation.open();
      final page = ChatPage(conversation);
      await tester.pumpWidget(
        phoneApp(
          inFront == null
              ? page
              : ValueListenableBuilder(
                  valueListenable: inFront,
                  builder: (_, enabled, child) =>
                      TickerMode(enabled: enabled, child: child!),
                  child: page,
                ),
        ),
      );
      return (OpenChat(tester, conversation), asked);
    }

    /// Nothing over the oldest row is in sight: the title's room, 8 points and a spinner's 68.
    bool isFull(OpenChat chat) =>
        chat.position.extentAfter >= titleRoom + 8 + 68;

    testWidgets('is filled with those before it, each asked for once and as '
        'the last is there, and the end stays', (tester) async {
      final reads = <Completer<List<Map<String, dynamic>>>>[];
      final (chat, asked) = await open(
        tester,
        newest: folded('new'),
        read: (_) {
          reads.add(Completer());
          return reads.last.future;
        },
      );
      await frames(tester);
      final was = chat.lines;
      expect(was, contains('new asks'));
      expect(asked, [1]);
      while (!isFull(chat)) {
        expect(spinner, findsOneWidget);
        expect(asked, [for (var i = 1; i <= reads.length; i++) i]);
        reads.last.complete(folded('old${reads.length}'));
        await tester.idle();
        await tester.pump();
        chat.still(was);
        await frames(tester);
        chat.still(was);
        expect(chat.offset, 0);
      }
      expect(asked.length, inInclusiveRange(2, 5));
      expect(reads.last.isCompleted, isTrue, reason: 'no more is asked for');
      expect(spinner, findsNothing);
      await chat.close();
    });

    testWidgets('that fills the screen asks for none', (tester) async {
      final (chat, asked) = await open(
        tester,
        newest: chatRows(24),
        read: (page) => folded('old$page'),
      );
      await frames(tester);
      expect(isFull(chat), isTrue);
      _say(chat, 'new and short');
      await frames(tester);
      expect(asked, isEmpty);
      await chat.close();
    });

    testWidgets('and all before it one row with it: five, and no spinner after '
        'them until a finger asks', (tester) async {
      final byFinger = Completer<void>();
      final (chat, asked) = await open(
        tester,
        newest: [...toolRows(40, 'new'), answer('Read.')],
        read: (page) async {
          if (page > 5) await byFinger.future;
          return toolRows(40, 'old$page');
        },
      );
      await frames(tester, count: 12);
      expect(asked, [1, 2, 3, 4, 5]);
      expect(find.text('Read 240 files'), findsOneWidget);
      expect(spinner, findsNothing);

      // What comes asks for none.
      chat.hear([answer('More.'), said('and push')]);
      await frames(tester);
      expect(asked, hasLength(5));
      expect(spinner, findsNothing);

      await tester.drag(chat.list, const Offset(0, 100));
      await frames(tester);
      expect(asked, hasLength(6));
      expect(spinner, findsOneWidget);
      // And five more after the finger's.
      byFinger.complete();
      await frames(tester, count: 12);
      expect(asked, [for (var page = 1; page <= 11; page++) page]);
      expect(spinner, findsNothing);
      await chat.close();
    });

    testWidgets('but for a question under it, which comes and goes: five, '
        'however often', (tester) async {
      final (chat, asked) = await open(
        tester,
        newest: [...toolRows(40, 'new'), answer(paragraphs('read', 5))],
        read: (page) => toolRows(40, 'old$page'),
      );
      for (var i = 0; i < 4; i++) {
        for (final question in [null, questionOf('Go on?')]) {
          chat.page.change(() => chat.page.question = question);
          await frames(tester, count: 12);
          expect(isFull(chat), question != null);
          expect(asked, [1, 2, 3, 4, 5]);
        }
      }
      await chat.close();
    });

    testWidgets('once the keyboard goes is filled', (tester) async {
      final inFront = ValueNotifier(false);
      addTearDown(inFront.dispose);
      final (chat, asked) = await open(
        tester,
        newest: [said('go'), answer(paragraphs('read', 5))],
        read: (page) => folded('old$page'),
        inFront: inFront,
      );
      await chat.keyboard(300);
      inFront.value = true;
      await frames(tester);
      expect(isFull(chat), isTrue);
      expect(asked, isEmpty);
      await chat.keyboard(0);
      await frames(tester);
      expect(asked, isNotEmpty);
      expect(isFull(chat), isTrue);
      await chat.close();
    });

    testWidgets('of long turns is filled with no more than the chat keeps: a '
        'finger can still ask once the agent says something', (tester) async {
      List<Map<String, dynamic>> turn(String name) => [
        said('$name asks'),
        ...toolRows(300, name),
        answer('Done.'),
      ];
      final (chat, asked) = await open(
        tester,
        newest: turn('new'),
        read: (page) => turn('old$page'),
      );
      await frames(tester, count: 12);
      _say(chat, 'new and short');
      await frames(tester);
      final before = asked.length;
      expect(before, greaterThan(0));
      await tester.drag(chat.list, const Offset(0, 100));
      await frames(tester);
      expect(asked.length, greaterThan(before));
      await chat.close();
    });

    testWidgets('and the one before it not to be had: no spinner, and a finger '
        'alone asks again', (tester) async {
      var fails = true;
      final (chat, asked) = await open(
        tester,
        newest: folded('new'),
        read: (page) =>
            fails ? throw StateError('out of reach') : folded('old$page'),
      );
      await frames(tester);
      expect(asked, [1]);
      expect(spinner, findsNothing);
      _say(chat, 'new and short');
      await frames(tester);
      expect(asked, [1]);

      fails = false;
      await tester.drag(chat.list, const Offset(0, 100));
      await frames(tester, count: 12);
      expect(asked.take(3), [1, 1, 2]);
      expect(find.text('old1 asks'), findsOneWidget);
      await chat.close();
    }, variant: phoneSystems);

    testWidgets('of a chat not in front asks once it is', (tester) async {
      final inFront = ValueNotifier(false);
      addTearDown(inFront.dispose);
      final (chat, asked) = await open(
        tester,
        newest: folded('new'),
        read: (page) => folded('old$page'),
        inFront: inFront,
      );
      await frames(tester);
      _say(chat, 'new and short');
      await frames(tester);
      expect(asked, isEmpty);
      inFront.value = true;
      await frames(tester, count: 12);
      expect(asked, isNotEmpty);
      expect(isFull(chat), isTrue);
      await chat.close();
    });

    testWidgets('with something opened in it: what is read stays as the ones '
        'before it come', (tester) async {
      final reads = <Completer<List<Map<String, dynamic>>>>[];
      final long = [for (var i = 0; i < 40; i++) 'line $i of mine'].join('\n');
      final (chat, asked) = await open(
        tester,
        newest: [said('new asks'), said(long), answer('Read.')],
        read: (_) {
          reads.add(Completer());
          return reads.last.future;
        },
      );
      await frames(tester);
      await tester.tap(more);
      await frames(tester);
      expect(chat.offset, greaterThan(100));
      for (var i = 0; i < 3 && i < reads.length; i++) {
        final was = chat.lines;
        reads[i].complete(folded('old$i'));
        await tester.idle();
        await tester.pump();
        chat.still(was);
        await frames(tester);
        chat.still(was);
      }
      expect(asked, isNotEmpty);
      await chat.close();
    });
  });

  testWidgets('at the oldest there is, the spinner comes and goes over the '
      'lines, and they stay', (tester) async {
    final older = Completer<void>();
    final chat = await openChat(
      tester,
      rows: 30,
      older: chatRows(6, 'old'),
      olderComes: older.future,
    );
    for (var i = 0; i < 12; i++) {
      await tester.drag(chat.list, const Offset(0, 400));
      await tester.pump();
    }
    await frames(tester);
    final spinner = find.byType(CircularProgressIndicator);
    expect(spinner, findsOneWidget);
    final was = chat.lines;
    older.completeError(StateError('out of reach'));
    await tester.idle();
    await tester.pump();
    expect(spinner, findsNothing);
    chat.still(was);
    await frames(tester);
    chat.still(was);
    await chat.close();
  });

  group('the keyboard', () {
    for (final points in [0.0, 600.0]) {
      testWidgets('takes the lines up with the message box and back, from '
          '$points', (tester) async {
        final chat = await openChat(tester);
        await chat.up(points);
        final was = chat.lines, end = chat.end;
        for (var inset = 60.0; inset <= 340; inset += 20) {
          await chat.keyboard(inset);
          chat.still(was, by: chat.end - end);
        }
        expect(chat.end - end, moreOrLessEquals(-306, epsilon: .01));
        for (var inset = 340.0; inset >= 0; inset -= 20) {
          await chat.keyboard(inset);
          chat.still(was, by: chat.end - end, bottom: end - 306);
        }
        expect(chat.end, end);
        chat.still(was);

        // It has gone: a taller box is the box's own doing again.
        chat.page.change(() => chat.page.box += 60);
        await tester.pump();
        chat.still(was, by: points == 0 ? -60 : 0, bottom: end - 60);
        await chat.close();
      });
    }

    testWidgets('up, a taller box leaves the lines where they are', (
      tester,
    ) async {
      final chat = await openChat(tester);
      await chat.up(600);
      await chat.keyboard(340);
      await frames(tester);
      final was = chat.lines;
      chat.page.change(() => chat.page.box += 60);
      await tester.pump();
      chat.still(was);
      await chat.close();
    });
  });

  group('↓ after many rows came goes to the newest:', () {
    for (final points in [20.0, 60.0, 300.0, 1500.0, 5000.0]) {
      for (final MapEntry(key: what, value: events) in _arrivals.entries) {
        final newest = what == '100 tools' ? 'new99 make' : 'The newest';
        testWidgets('$what, from $points', (tester) async {
          final chat = await openChat(tester);
          await chat.up(points);
          chat.hear(events);
          await frames(tester);
          await tester.tap(toEnd);
          await frames(tester, count: 6);
          _atNewest(chat, newest);
          expect(toEnd, findsNothing);
          _say(chat, 'newer still');
          await tester.pump();
          _atNewest(chat, 'newer still');
          await chat.close();
        });
      }

      testWidgets('with motion off, from $points', (tester) async {
        _motionOff(tester);
        final chat = await openChat(tester);
        await chat.up(points);
        chat.hear(lineRows(100, 'new'));
        await tester.pump();
        await tester.tap(toEnd);
        await tester.pump();
        _atNewest(chat, 'new99 make');
        await chat.close();
      });

      testWidgets('in a flick, from $points', (tester) async {
        final chat = await openChat(tester);
        await chat.up(points);
        chat.hear(lineRows(100, 'new'));
        await tester.pump();
        await tester.fling(chat.list, const Offset(0, 120), 1800);
        await tester.pump(const Duration(milliseconds: 16));
        await tester.pump(const Duration(milliseconds: 16));
        await tester.tap(toEnd);
        await frames(tester);
        _atNewest(chat, 'new99 make');
        await chat.close();
      }, variant: phoneSystems);

      testWidgets('tapped twice, more coming on the way, from $points', (
        tester,
      ) async {
        final chat = await openChat(
          tester,
          events: [...chatRows(203), answer('The last answer')],
          streamsText: true,
        );
        await chat.up(points);
        chat.hear(lineRows(100, 'new'));
        await tester.pump();
        await tester.tap(toEnd);
        for (var i = 0; i < 20; i++) {
          await tester.pump(const Duration(milliseconds: 16));
          if (i == 2) await tester.tap(toEnd, warnIfMissed: false);
          if (i == 4) chat.hear(lineRows(30, 'more'));
          // An answer that grows by a screen, out of sight.
          if (i == 5) _say(chat, 'Said');
          if (i == 6) _say(chat, '\n\n${paragraphs('grown', 30)}');
          if (i == 8) chat.hear(lineRows(30, 'last'));
        }
        await frames(tester);
        _atNewest(chat, 'last29 make');
        await chat.close();
      });
    }

    testWidgets('and builds none of those between', (tester) async {
      final chat = await openChat(tester);
      await chat.up(1500);
      chat.hear(lineRows(600, 'new'));
      await tester.pump();
      final built = <Key>{};
      debugOnRebuildDirtyWidget = (element, _) {
        if (element.widget.key case final ObjectKey row) built.add(row);
      };
      try {
        await tester.tap(toEnd);
        await frames(tester, count: 40, duration: _frame);
      } finally {
        debugOnRebuildDirtyWidget = null;
      }
      _atNewest(chat, 'new599 make');
      expect(built.length, inInclusiveRange(1, 120));
      await chat.close();
    });

    testWidgets('a finger on the way there stops it, and is followed no more', (
      tester,
    ) async {
      final chat = await openChat(tester);
      await chat.up(1500);
      chat.hear(lineRows(100, 'new'));
      await tester.pump();
      await tester.tap(toEnd);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 48));
      await tester.drag(chat.list, const Offset(0, 300));
      await frames(tester);
      expect(chat.offset, greaterThan(100));
      final was = chat.lines;
      _say(chat, 'newer still');
      await tester.pump();
      chat.still(was);
      await chat.close();
    });
  });

  group('the way down by hand, through many rows that came,', () {
    /// From 3,000 up: how many times [move] has it take to the end, [came] having come while the reader was up, or there
    /// from the start. Each frame shows lines, all of them going the same way.
    Future<int> down(
      WidgetTester tester,
      List<Map<String, dynamic>> events, {
      required bool came,
      required Duration frame,
      required Future<void> Function(OpenChat chat) move,
    }) async {
      final chat = await openChat(
        tester,
        events: [...chatRows(200), if (!came) ...events],
      );
      await chat.up(3000);
      if (came) {
        chat.hear(events);
        await tester.pump();
      } else {
        // The same row in sight as when they came later.
        while (!chat.inSight.keys.any((line) => line.startsWith('r'))) {
          chat.position.jumpTo(chat.offset + 700);
          await tester.pump();
        }
        await chat.up(chat.offset + 3000);
      }
      final newest = chat.conversation.items.last.text;
      var moves = 0;
      while (chat.inSight[newest] == null || chat.offset > 0) {
        expect(++moves, lessThan(60), reason: 'the end is never reached');
        var was = chat.lines;
        await move(chat);
        for (var i = 0; i < 400; i++) {
          final now = chat.lines;
          expect(tester.takeException(), isNull);
          expect(chat.inSight, isNotEmpty, reason: 'a blank frame');
          final went = [
            for (final MapEntry(key: line, value: top) in now.entries)
              if (was[line] case final before?) top - before,
          ];
          // At the end an iPhone's list comes back from past it, and an Android's stretches.
          if (chat.offset > 0) {
            expect(went, isNotEmpty, reason: 'every line jumped');
            expect(went.first, lessThan(.01));
            for (final each in went) {
              expect(each, moreOrLessEquals(went.first, epsilon: .01));
            }
          }
          if (!chat.moves) break;
          was = now;
          await tester.pump(frame);
        }
      }
      await chat.close();
      return moves;
    }

    // Slow frames are the hard ones: a flick then takes many points in each. A phone's own 16 ms is run once.
    for (final (what, ms, systems) in [
      ('100 tools', 50, phoneSystems),
      ('40 rows of every kind', 50, phoneSystems),
      (
        '40 rows of every kind',
        16,
        TargetPlatformVariant.only(TargetPlatform.android),
      ),
    ]) {
      testWidgets(
        'is as long as if they had been there: $what, $ms ms a frame',
        (tester) async {
          Future<int> flicks({required bool came}) => down(
            tester,
            _arrivals[what]!,
            came: came,
            frame: Duration(milliseconds: ms),
            // As fast as a flick gets.
            move: (chat) =>
                tester.fling(chat.list, const Offset(0, -300), 8000),
          );
          final there = await flicks(came: false);
          expect(await flicks(came: true), lessThanOrEqualTo(there + 1));
        },
        variant: systems,
      );
    }

    testWidgets('is as short for a screen reader', (tester) async {
      Future<int> pages({required bool came}) => down(
        tester,
        lineRows(100, 'new'),
        came: came,
        frame: const Duration(milliseconds: 50),
        move: (chat) async {
          tester.semantics.scrollUp();
          await tester.pump();
        },
      );
      final semantics = tester.ensureSemantics();
      expect(
        await pages(came: true),
        lessThanOrEqualTo(await pages(came: false) + 1),
      );
      semantics.dispose();
    }, variant: phoneSystems);
  });

  group('what is tapped stays under the finger:', () {
    String mine(int count) =>
        [for (var i = 0; i < count; i++) 'line $i of mine'].join('\n');
    final long = mine(40);
    final more = find.text('Show more');
    Matcher at(double place) => moreOrLessEquals(place, epsilon: .01);

    final taps = <String, Future<void> Function(WidgetTester, String)>{
      'a finger': (tester, words) => tester.tap(find.text(words)),
      // One that waits is one item with its Waiting.
      'a screen reader': (tester, words) async =>
          tester.semantics.tap(find.semantics.byLabel(RegExp('^$words'))),
    };

    /// [long] among the last rows, folded, with [under] short requests under it, each answered: about 100 points.
    Future<OpenChat> open(WidgetTester tester, {int under = 5}) => openChat(
      tester,
      events: [
        ...chatRows(24),
        chatEvent('user_message', {'content': long}),
        for (var i = 0; i < under; i++) ...[
          chatEvent('user_message', {'content': 'ask $i'}),
          answer('done $i'),
        ],
      ],
    );

    Finder rowOf(OpenChat chat) => find.byKey(
      ObjectKey(chat.conversation.items.singleWhere((row) => row.text == long)),
    );

    /// [open], unfolded, read [points] over the end.
    Future<OpenChat> unfolded(WidgetTester tester, double points) async {
      final chat = await open(tester);
      await tester.tap(more);
      await frames(tester);
      await chat.down();
      await chat.up(points);
      return chat;
    }

    /// The lines that stand over [place], or under it.
    Map<String, double> over(OpenChat chat, double place) =>
        chat.inSight..removeWhere((_, top) => top > place);
    Map<String, double> under(OpenChat chat, double place) =>
        chat.inSight..removeWhere((_, top) => top < place);

    for (final MapEntry(key: who, value: tap) in taps.entries) {
      for (final points in [0.0, 400.0]) {
        testWidgets('Show more, from $points, by $who', (tester) async {
          final chat = await open(tester);
          await chat.up(points);
          final row = rowOf(chat), top = tester.getTopLeft(row).dy;
          final was = over(chat, tester.getTopLeft(more).dy);
          expect(was.keys, contains(long));
          await tap(tester, 'Show more');
          await tester.pump();
          expect(tester.getTopLeft(row).dy, at(top));
          chat.still(was);
          await frames(tester);
          expect(tester.getTopLeft(row).dy, at(top));
          chat.still(was);
          expect(toEnd, findsOneWidget);
          await chat.close();
        });

        testWidgets('Show less keeps what stands under the message, from '
            '$points, by $who', (tester) async {
          final chat = await unfolded(tester, points);
          final row = rowOf(chat), foot = tester.getBottomLeft(row).dy;
          final was = under(chat, foot);
          await tap(tester, 'Show less');
          await tester.pump();
          expect(tester.getBottomLeft(row).dy, at(foot));
          chat.still(was);
          await frames(tester);
          expect(tester.getBottomLeft(row).dy, at(foot));
          chat.still(was);
          expect(more, findsOneWidget);
          await chat.close();
        });

        testWidgets('an answer that comes in the same frame changes nothing, '
            'from $points, by $who', (tester) async {
          final chat = await open(tester);
          await chat.up(points);
          final row = rowOf(chat), top = tester.getTopLeft(row).dy;
          await tap(tester, 'Show more');
          _say(chat, 'new and short');
          await tester.pump();
          expect(tester.getTopLeft(row).dy, at(top));
          await chat.down();
          await chat.up(points);
          final foot = tester.getBottomLeft(row).dy;
          await tap(tester, 'Show less');
          _say(chat, paragraphs('newer', 4));
          await tester.pump();
          expect(tester.getBottomLeft(row).dy, at(foot));
          await frames(tester);
          expect(tester.getBottomLeft(row).dy, at(foot));
          await chat.close();
        });
      }

      testWidgets('one that waits, by $who', (tester) async {
        final chat = await openChat(tester);
        chat.conversation.ingest('turn_started', {});
        chat.page.change(
          () =>
              chat.page.waiting = [(id: '1', text: long, says: true), _second],
        );
        await frames(tester);
        var was = over(chat, tester.getTopLeft(more).dy);
        await tap(tester, 'Show more');
        await tester.pump();
        chat.still(was);

        await chat.down();
        final last = find.text(_second.text);
        was = under(chat, tester.getTopLeft(last).dy);
        await tap(tester, 'Show less');
        await tester.pump();
        chat.still(was);
        await chat.close();
      });

      // At its end the message is longer than the screen, or not.
      for (final count in [12, 40]) {
        testWidgets("in a chat shorter than the screen the chat's ends win, in "
            'the same frame: $count lines, by $who', (tester) async {
          final chat = await openChat(
            tester,
            events: [
              chatEvent('user_message', {'content': mine(count)}),
              answer('Read.'),
            ],
          );
          expect(chat.position.maxScrollExtent, 0);
          Future<void> fold(String words) async {
            await tap(tester, words);
            await tester.pump();
            final offset = chat.offset, was = chat.lines;
            expect(offset, inInclusiveRange(0, chat.position.maxScrollExtent));
            await frames(tester);
            expect(chat.offset, offset);
            chat.still(was);
          }

          await fold('Show more');
          expect(chat.offset, count == 12 ? 0 : greaterThan(100));
          await chat.down();
          if (count == 40) await chat.up(20);
          await fold('Show less');
          expect(chat.offset, 0);
          await chat.close();
        });
      }

      testWidgets('opened at the end, ↓, then folded: at the end, never past '
          'it, by $who', (tester) async {
        final chat = await open(tester);
        await tap(tester, 'Show more');
        await frames(tester);
        await tester.tap(toEnd);
        await frames(tester, count: 6);
        expect(chat.offset, 0);
        await tap(tester, 'Show less');
        await tester.pump();
        expect(chat.offset, 0);
        await frames(tester);
        expect(chat.offset, 0);
        expect(toEnd, findsNothing);
        _say(chat, 'new and short');
        await tester.pump();
        _atNewest(chat, 'new and short');
        await chat.close();
      });
    }

    const line = 'run2 make';
    final run = find.text('Read 5 files');

    /// Five tools among the last rows, folded, with short requests under them, each answered.
    Future<OpenChat> openRun(WidgetTester tester) async {
      final chat = await openChat(
        tester,
        events: [
          ...chatRows(24),
          ...toolRows(5, 'run'),
          for (var i = 0; i < 5; i++) ...[
            chatEvent('user_message', {'content': 'ask $i'}),
            answer('done $i'),
          ],
        ],
      );
      expect(run, findsOneWidget);
      return chat;
    }

    /// [tap] on [words] leaves them where they are, and what stands over them.
    Future<void> stands(
      OpenChat chat,
      Finder words,
      Future<void> Function() tap,
    ) async {
      double topOf() => chat.tester.getTopLeft(words).dy;
      // What a tool was given goes from beside its name to under it.
      final top = topOf(), was = over(chat, top - 1);
      await tap();
      await chat.tester.pump();
      expect(topOf(), at(top));
      chat.still(was);
      await frames(chat.tester);
      expect(topOf(), at(top));
      chat.still(was);
    }

    final foldTaps = <String, Future<void> Function(WidgetTester, Finder)>{
      'a finger': (tester, words) => tester.tap(words),
      'a screen reader': (tester, words) async {
        final button = tester.getSemantics(words);
        tester.semantics.tap(
          find.semantics.byPredicate((node) => node.id == button.id),
        );
      },
    };
    for (final MapEntry(key: who, value: tap) in foldTaps.entries) {
      for (final points in [0.0, 400.0]) {
        testWidgets("a run's row opened, then folded, from $points, by $who", (
          tester,
        ) async {
          final chat = await openRun(tester);
          await chat.up(points);
          await stands(chat, run, () => tap(tester, run));
          expect(chat.lines, contains(line));
          expect(toEnd, findsOneWidget);
          await stands(chat, run, () => tap(tester, run));
          expect(chat.lines, isNot(contains(line)));
          if (points == 0) {
            expect(chat.offset, 0);
            expect(toEnd, findsNothing);
          }
          await chat.close();
        });

        testWidgets('a line opened, then folded, from $points, by $who', (
          tester,
        ) async {
          final chat = await openRun(tester);
          await tester.tap(run);
          await frames(tester);
          await chat.down();
          await chat.up(points);
          final name = _nameOf('run2');
          final given = find.widgetWithText(SelectableText, line);
          await stands(chat, name, () => tap(tester, name));
          expect(given, findsOneWidget);
          await stands(chat, name, () => tap(tester, name));
          expect(given, findsNothing);
          await chat.close();
        });

        testWidgets("a run's row folded with an answer come meanwhile, from "
            '$points, by $who', (tester) async {
          final chat = await openRun(tester);
          await chat.up(points);
          await tap(tester, run);
          await frames(tester);
          _say(chat, 'new and short');
          await frames(tester);
          await stands(chat, run, () async {
            await tap(tester, run);
            _say(chat, paragraphs('newer', 4));
          });
          expect(chat.lines, isNot(contains(line)));
          await chat.close();
        });
      }

      testWidgets("a run's row folded at the end: at the end, in the same "
          'frame, by $who', (tester) async {
        final chat = await openRun(tester);
        await tap(tester, run);
        await frames(tester);
        await tester.tap(toEnd);
        await frames(tester, count: 6);
        expect(chat.offset, 0);
        await tap(tester, run);
        await tester.pump();
        expect(chat.offset, 0);
        final was = chat.lines;
        await frames(tester);
        chat.still(was);
        expect(toEnd, findsNothing);
        await chat.close();
      });
    }

    final code = 'final rows = ${'_rowsOf(items) + ' * 60}1;';
    final wrapTaps = <String, Future<void> Function(WidgetTester)>{
      'a finger': (tester) => tester.tap(find.byIcon(LucideIcons.textWrap)),
      'a screen reader': (tester) async =>
          tester.semantics.tap(find.semantics.byLabel('Wrap')),
    };
    for (final MapEntry(key: who, value: tap) in wrapTaps.entries) {
      for (final (points, what, before) in [
        (0.0, 'an answer', 1),
        (400.0, 'an answer', 1),
        (0.0, 'an answer that begins over the screen', 30),
      ]) {
        testWidgets('code in $what wrapped, then not, from $points, by $who', (
          tester,
        ) async {
          final chat = await openChat(
            tester,
            events: [
              ...lineRows(24, 'r'),
              answer('${paragraphs('over', before)}\n\n```\n$code\n```'),
              for (var i = 0; i < 5; i++) ...[
                chatEvent('user_message', {'content': 'ask $i'}),
                answer('done $i'),
              ],
            ],
          );
          await chat.up(points);
          final height = tester.getSize(find.text(code)).height;
          await stands(chat, find.text(code), () => tap(tester));
          expect(
            tester.getSize(find.text(code)).height,
            greaterThan(5 * height),
          );
          expect(toEnd, findsOneWidget);
          await stands(chat, find.text(code), () => tap(tester));
          expect(tester.getSize(find.text(code)).height, height);
          if (points == 0) expect(chat.offset, 0);
          await chat.close();
        });
      }
    }

    testWidgets('the oldest row, gone in the frame of the tap: a shorter page '
        'took the place of all there was', (tester) async {
      setPhone(tester, largePhone);
      final page = [
        chatEvent('user_message', {'content': long}),
        answer('Read.'),
        chatEvent('user_message', {'content': 'and push'}),
      ];
      final conversation = ChatConversation(
        read: (before) async => before == null
            ? (events: page, hasMore: true, oldestCursor: 'older')
            : throw StateError('out of reach'),
      );
      await conversation.open();
      await tester.pumpWidget(phoneApp(ChatPage(conversation)));
      await frames(tester);
      page.replaceRange(0, 3, lineRows(2, 'new'));
      await tester.tap(more);
      await conversation.readNewest();
      await tester.pump();
      expect(tester.takeException(), isNull);
      final chat = OpenChat(tester, conversation);
      expect(chat.inSight, hasLength(2));
      expect(chat.offset, 0);
      await chat.close();
    });

    // Rows that move take no tap, a screen reader's neither: a finger's first one only stops them.
    testWidgets('on the way of ↓: the way is over, and the row stands', (
      tester,
    ) async {
      final chat = await open(tester);
      await chat.up(300);
      await tester.tap(toEnd);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 48));
      expect(chat.moves, isTrue);
      final row = rowOf(chat), top = tester.getTopLeft(row).dy;
      await tester.tap(more, warnIfMissed: false);
      await tester.tap(more);
      await tester.pump(_frame);
      expect(tester.getTopLeft(row).dy, at(top));
      expect(chat.moves, isFalse);
      await frames(tester);
      expect(tester.getTopLeft(row).dy, at(top));
      expect(toEnd, findsOneWidget);
      await chat.close();
    });

    testWidgets('opened at the end, a new answer moves nothing; ↓, and it '
        'follows again', (tester) async {
      final chat = await open(tester);
      await tester.tap(more);
      await tester.pump();
      final was = chat.lines;
      _say(chat, 'new and short');
      await tester.pump();
      chat.still(was);
      await frames(tester);
      chat.still(was);

      await tester.tap(toEnd);
      await frames(tester, count: 6);
      _atNewest(chat, 'new and short');
      _say(chat, 'newer still');
      await tester.pump();
      _atNewest(chat, 'newer still');
      await chat.close();
    });

    testWidgets('with the keyboard up, and only that moves it as it goes', (
      tester,
    ) async {
      final chat = await open(tester, under: 1);
      await chat.keyboard(340);
      final row = rowOf(chat), top = tester.getTopLeft(row).dy;
      await tester.tap(more);
      await tester.pump(_frame);
      expect(tester.getTopLeft(row).dy, at(top));

      final was = chat.lines, end = chat.end;
      for (var inset = 320.0; inset >= 0; inset -= 20) {
        await chat.keyboard(inset);
        chat.still(was, by: chat.end - end);
      }
      expect(chat.end - end, moreOrLessEquals(306, epsilon: .01));
      await chat.close();
    });
  });

  group('a command alone, as other tools join it:', () {
    final command = [for (var i = 0; i < 60; i++) 'step $i of it'].join('\n');
    Map<String, dynamic> run(String id, [String given = 'make']) =>
        chatEvent('tool_start', {
          'id': id,
          'tool': 'Bash',
          'input': {'command': given},
        });

    /// What the command was given, under its line: what is read.
    final given = find.byWidgetPredicate(
      (widget) => widget is SelectableText && widget.data == command,
    );
    double top(WidgetTester tester) => tester.getTopLeft(given).dy;
    Matcher at(double place) => moreOrLessEquals(place, epsilon: .01);

    /// The agent is at work on [command], the only one since it was asked to go, and somebody opens it at the chat's end.
    Future<OpenChat> open(
      WidgetTester tester, {
      List<Map<String, dynamic>>? events,
    }) async {
      final chat = await openChat(
        tester,
        events:
            events ??
            [
              ...chatRows(24),
              chatEvent('user_message', {'content': 'go'}),
            ],
      );
      chat.hear([chatEvent('turn_started', {}), run('a', command)]);
      await frames(tester);
      await tester.tap(find.text('step 0 of it'));
      await frames(tester);
      return chat;
    }

    /// [change] leaves the command's text where it is, in the same frame.
    Future<void> stays(OpenChat chat, FutureOr<void> Function() change) async {
      final was = top(chat.tester);
      await change();
      await chat.tester.pump();
      expect(top(chat.tester), at(was));
      await frames(chat.tester);
      expect(top(chat.tester), at(was));
    }

    testWidgets('opened at the end, a second one', (tester) async {
      final chat = await open(tester);
      await stays(chat, () => chat.hear([run('b')]));
      expect(find.text('Ran 2 commands'), findsNothing);
      await chat.close();
    });

    // Its line in sight, or only the middle of its text.
    for (final points in [300.0, 30.0]) {
      testWidgets('read from $points, a second one, and what is selected in it '
          'stays so', (tester) async {
        final chat = await open(tester);
        await chat.down();
        await chat.up(points);
        await tester.longPressAt(
          Offset(tester.getTopLeft(given).dx + 20, chat.end - 200),
        );
        await frames(tester);
        TextSelection selected() => tester
            .state<EditableTextState>(
              find.descendant(of: given, matching: find.byType(EditableText)),
            )
            .textEditingValue
            .selection;
        final words = selected();
        expect(words.isCollapsed, isFalse);

        await stays(chat, () => chat.hear([run('b')]));
        expect(selected(), words);
        await stays(chat, () => chat.hear([answer('Built.')]));
        expect(
          find.text('Ran 2 commands'),
          points == 300 ? findsOne : findsNothing,
        );
        await chat.close();
      });
    }

    testWidgets('older ones, from an older page', (tester) async {
      final older = Completer<void>();
      final chat = await openChat(
        tester,
        events: [run('a', command), ...chatRows(12)],
        older: [...chatRows(30, 'old'), ...toolRows(20, 'older')],
        olderComes: older.future,
      );
      for (var i = 0; i < 12; i++) {
        await tester.drag(chat.list, const Offset(0, 400));
        await tester.pump();
      }
      await frames(tester);
      await tester.tap(find.text('step 0 of it'));
      await frames(tester);
      await tester.drag(chat.list, const Offset(0, -300));
      await frames(tester);
      expect(chat.conversation.loadingOlder, isTrue);
      await stays(chat, older.complete);
      expect(chat.conversation.items.first.text, startsWith('old0'));
      await chat.close();
    });

    testWidgets('a second one in the frame of the tap that opens it, then of '
        'one that folds it', (tester) async {
      final line = _nameOf('a');
      for (final folds in [false, true]) {
        final chat = await openChat(tester);
        chat.hear([chatEvent('turn_started', {}), run('a', command)]);
        await frames(tester);
        if (folds) await tester.tap(line);
        await frames(tester);
        final was = tester.getTopLeft(line);
        await tester.tap(line);
        chat.hear([run('b')]);
        await tester.pump();
        final now = folds ? find.text('make') : line;
        expect(tester.getTopLeft(now).dy, at(was.dy));
        await frames(tester);
        expect(tester.getTopLeft(now).dy, at(was.dy));
        await chat.close();
      }
    });

    testWidgets('a second one in the frame of the tap that folds it, with no '
        'other row in sight', (tester) async {
      final chat = await open(tester);
      final line = _nameOf('a');
      await tester.drag(
        chat.list,
        Offset(0, 4 - tester.getTopLeft(line).dy - kDragSlopDefault),
      );
      await frames(tester);
      expect(chat.inSight.keys, [command]);
      // More than a screen of them, so that its row has the room to stay.
      chat.page.change(
        () => chat.page.waiting = [
          for (var i = 0; i < 12; i++) (id: '$i', text: 'waits $i', says: true),
        ],
      );
      await frames(tester);
      final was = tester.getTopLeft(line).dy;
      await tester.tapAt(tester.getTopLeft(line) + const Offset(30, 8));
      chat.hear([run('b')]);
      await tester.pump();
      expect(tester.getTopLeft(find.text('make')).dy, at(was));
      await frames(tester);
      expect(tester.getTopLeft(find.text('make')).dy, at(was));
      await chat.close();
    });

    testWidgets('older ones, in the frame of the tap that folds it, with rows '
        'under it in sight', (tester) async {
      final older = Completer<void>();
      final chat = await openChat(
        tester,
        events: [run('a', 'step 0 of it\nand 1\nand 2'), ...chatRows(12)],
        older: [...chatRows(30, 'old'), ...toolRows(20, 'older')],
        olderComes: older.future,
      );
      for (var i = 0; i < 12; i++) {
        await tester.drag(chat.list, const Offset(0, 400));
        await tester.pump();
      }
      await frames(tester);
      final line = _nameOf('a');
      await tester.tap(line);
      await frames(tester);
      final was = tester.getTopLeft(line).dy;
      expect(chat.inSight, contains('r0 asks for the next one'));
      await tester.tap(line);
      older.complete();
      await tester.idle();
      await tester.pump();
      final row = find.text('Ran 1 command, read 20 files');
      expect(tester.getTopLeft(row).dy, at(was));
      await frames(tester);
      expect(tester.getTopLeft(row).dy, at(was));
      await chat.close();
    });

    testWidgets('a second one, an answer and a message in the frame of the tap '
        'that folds it', (tester) async {
      final chat = await openChat(tester);
      chat.hear([chatEvent('turn_started', {}), run('a', command)]);
      await frames(tester);
      final line = _nameOf('a');
      await tester.tap(line);
      await frames(tester);
      final was = tester.getTopLeft(line).dy;
      final over = chat.inSight..removeWhere((_, top) => top > was);
      await tester.tap(line);
      chat.hear([
        run('b'),
        answer('Built.'),
        chatEvent('user_message', {'content': 'and push'}),
      ]);
      await tester.pump();
      expect(tester.getTopLeft(find.text('Ran 2 commands')).dy, at(was));
      chat.still(over);
      await frames(tester);
      chat.still(over);
      await chat.close();
    });

    // As near to the end as its line is in sight.
    for (final points in [20.0, 60.0]) {
      testWidgets("folded, from $points: the run's row stands where it stood", (
        tester,
      ) async {
        final chat = await openChat(tester);
        chat.hear([
          chatEvent('user_message', {'content': 'go'}),
          chatEvent('turn_started', {}),
          run('a', command),
        ]);
        await frames(tester);
        await chat.up(points);
        final line = tester.getTopLeft(find.text('step 0 of it'));
        final was = chat.lines;
        chat.hear([run('b')]);
        await tester.pump();
        expect(tester.getTopLeft(find.text('make')), line);
        chat.still(was);
        await frames(tester);
        chat.still(was);
        await chat.close();
      });
    }

    testWidgets('and alone again, as the page has a message before it', (
      tester,
    ) async {
      final page = [
        ...chatRows(24),
        chatEvent('user_message', {'content': 'go'}),
      ];
      final chat = await open(tester, events: page);
      chat.hear([run('b')]);
      await frames(tester);
      await chat.down();
      await chat.up(300);
      page.addAll([
        run('a', command),
        chatEvent('user_message', {'content': 'and push'}),
        run('b'),
      ]);
      await stays(chat, chat.conversation.readAgain);
      expect(chat.conversation.items.reversed.skip(1).first.text, 'and push');
      await chat.close();
    });

    testWidgets('and alone again, as the oldest are let go of', (tester) async {
      final chat = await openChat(
        tester,
        events: [
          run('b'),
          run('a', command),
          ...lineRows(ChatConversation.maxItems - 2, 'r'),
        ],
      );
      while (chat.position.extentAfter > 0) {
        chat.position.jumpTo(chat.position.maxScrollExtent);
        await tester.pump();
      }
      await tester.tap(find.text('Ran 2 commands'));
      await frames(tester);
      await tester.tap(find.text('step 0 of it'));
      await frames(tester);
      await tester.drag(chat.list, const Offset(0, -200));
      await frames(tester);
      await stays(chat, () => _say(chat, 'new and short'));
      expect(chat.conversation.items.first.text, startsWith('step 0'));
      await chat.close();
    });
  });

  group('a long message that waits, open, somebody in its middle:', () {
    final long = [for (var i = 0; i < 80; i++) 'line $i of mine'].join('\n');
    final mine = (id: 'mine', text: long, says: true);
    final words = find.text(long);

    /// Read 400 points over the end: nothing else is in sight. [over] and [under] wait before it and after it.
    Future<OpenChat> open(
      WidgetTester tester, {
      List<({String id, String text, bool says})> over = const [],
      List<({String id, String text, bool says})> under = const [],
    }) async {
      final chat = await openChat(tester);
      chat.hear([chatEvent('turn_started', {}), ...toolRows(2, 'now')]);
      chat.page.change(() => chat.page.waiting = [...over, mine, ...under]);
      await frames(tester);
      await tester.tap(find.text('Show more'));
      await frames(tester);
      await chat.down();
      await chat.up(400);
      expect(chat.inSight, isEmpty);
      expect(tester.getTopLeft(words).dy, lessThan(0));
      expect(tester.getBottomLeft(words).dy, greaterThan(chat.end));
      return chat;
    }

    for (final (what, under) in [
      ('alone', <({String id, String text, bool says})>[]),
      ('another under it', [_second]),
    ]) {
      for (final MapEntry(key: how, value: tells) in {
        'in the same frame': 0,
        'told first': 1,
        'gone first': 2,
      }.entries) {
        testWidgets('read by the agent, $what, $how: to the end, where it '
            'stands', (tester) async {
          final chat = await open(tester, under: under);
          void told() => chat.hear([
            chatEvent('user_message', {'content': long}),
          ]);
          void gone() => chat.page.change(() => chat.page.waiting = [...under]);
          if (tells == 2) gone();
          if (tells == 1) told();
          if (tells > 0) await tester.pump();
          if (tells != 1) told();
          if (tells != 2) gone();
          await tester.pump();
          void atEnd() {
            expect(chat.offset, 0);
            expect(find.text('Show more').hitTestable(), findsOneWidget);
          }

          atEnd();
          await frames(tester);
          atEnd();
          expect(toEnd, findsNothing);
          await chat.close();
        });
      }
    }

    for (final MapEntry(key: what, value: change) in <String, _Change>{
      'the seconds of Working… go on': (_) {},
      'the turn ends': (chat) => chat.hear([chatEvent('turn_ended', {})]),
      'the agent answers': (chat) => _say(chat, paragraphs('new', 4)),
      'a question comes': (chat) =>
          chat.page.change(() => chat.page.question = questionOf('Go on?')),
      'the page is read again': (chat) => chat.conversation.readAgain(),
    }.entries) {
      testWidgets('$what, and it stays', (tester) async {
        final chat = await open(tester);
        final top = tester.getTopLeft(words).dy;
        await change(chat);
        for (var i = 0; i < 8; i++) {
          await tester.pump(i == 0 ? null : const Duration(milliseconds: 300));
          expect(
            tester.getTopLeft(words).dy,
            moreOrLessEquals(top, epsilon: .01),
          );
        }
        await chat.close();
      });
    }

    testWidgets('the one sent before it is read, and it stays', (tester) async {
      final chat = await open(tester, over: [_first]);
      final top = tester.getTopLeft(words).dy;
      chat.hear([
        chatEvent('user_message', {'content': _first.text}),
      ]);
      chat.page.change(() => chat.page.waiting = [mine]);
      await tester.pump();
      expect(tester.getTopLeft(words).dy, moreOrLessEquals(top, epsilon: .01));
      await chat.close();
    });
  });

  testWidgets('a line selected and out of sight stays there as the keyboard '
      'rises, though its row has moved', (tester) async {
    final chat = await openChat(tester);
    await chat.up(600);
    // Low on the screen, where what is offered for it is out of a drag's way.
    final words =
        (chat.inSight.entries.toList()
              ..retainWhere(
                (line) => line.key.contains('.') && line.value < chat.end - 40,
              )
              ..sort((a, b) => a.value.compareTo(b.value)))
            .last
            .key;
    await tester.longPressAt(
      tester.getTopLeft(find.text(words, findRichText: true)) +
          const Offset(30, 8),
    );
    await tester.pump();
    await chat.up(3000);
    _say(chat, 'new and short');
    await tester.pump();
    final selected = tester
        .stateList<EditableTextState>(
          find.byType(EditableText, skipOffstage: false),
        )
        .where((text) => !text.textEditingValue.selection.isCollapsed);
    expect(selected.single.widget.focusNode.hasFocus, isTrue);
    expect(chat.lines, isNot(contains(words)));

    final was = chat.lines, end = chat.end;
    for (var inset = 60.0; inset <= 340; inset += 40) {
      await chat.keyboard(inset);
      expect(tester.takeException(), isNull);
      chat.still(was, by: chat.end - end);
    }
    await chat.close();
  });

  group('↓', () {
    for (final brightness in Brightness.values) {
      testWidgets('shows away from the end, ${brightness.name}, and a tap goes '
          'there and follows', (tester) async {
        setLook(brightness);
        final chat = await openChat(tester, brightness: brightness);
        expect(toEnd, findsNothing);
        await chat.up(700);

        expect(toEnd, findsOneWidget);
        expect(find.byTooltip('Jump to latest'), findsOneWidget);
        final button = tester.getRect(toEnd);
        expect(button.width, greaterThanOrEqualTo(44));
        expect(button.height, greaterThanOrEqualTo(44));
        expect(button.bottom, lessThanOrEqualTo(chat.end));
        expect(button.right, lessThanOrEqualTo(largePhone.size.width));
        expect(button.center.dx, greaterThan(largePhone.size.width - 60));

        await tester.tap(toEnd);
        await tester.pump();
        // Rows come on the way there.
        _say(chat, 'new and short');
        await frames(tester);
        expect(chat.offset, 0);
        expect(toEnd, findsNothing);
        _say(chat, 'newer still');
        await tester.pump();
        expect(find.text('newer still'), findsOneWidget);
        await chat.close();
      });
    }

    testWidgets('hides at the end reached by hand', (tester) async {
      final chat = await openChat(tester);
      await chat.up(700);
      expect(toEnd, findsOneWidget);
      await chat.down();
      expect(toEnd, findsNothing);
      _say(chat, 'new and short');
      await tester.pump();
      expect(find.text('new and short'), findsOneWidget);
      expect(chat.offset, 0);
      await chat.close();
    });

    testWidgets('goes there at once with motion off', (tester) async {
      _motionOff(tester);
      final chat = await openChat(tester);
      await chat.up(3000);
      await tester.tap(toEnd);
      await tester.pump();
      expect(chat.offset, 0);
      expect(find.text('r199 is done.'), findsOneWidget);
      await tester.pump();
      expect(toEnd, findsNothing);
      await chat.close();
    });

    testWidgets('from 1,500 rows up lays out the last screens, not the rows '
        'between', (tester) async {
      final chat = await openChat(tester, rows: 1500);
      // The oldest row in sight, without a drag for each screen.
      for (var i = 0; i < 60; i++) {
        chat.position.jumpTo(chat.offset + 1200);
        await tester.pump();
      }
      await frames(tester);
      expect(chat.offset, greaterThan(50000));

      var built = 0;
      debugOnRebuildDirtyWidget = (element, _) {
        if (element.widget is MarkdownBody) built++;
      };
      try {
        await tester.tap(toEnd);
        await frames(tester);
      } finally {
        debugOnRebuildDirtyWidget = null;
      }
      expect(chat.offset, 0);
      expect(
        find.textContaining('r1499.0', findRichText: true),
        findsOneWidget,
      );
      expect(built, inInclusiveRange(1, 20));
      await chat.close();
    });

    testWidgets('coming and going leaves the rows alone', (tester) async {
      final chat = await openChat(tester);
      final rebuilt = <Widget>[];
      debugOnRebuildDirtyWidget = (element, before) {
        if (before && element.widget is MarkdownBody) {
          rebuilt.add(element.widget);
        }
      };
      try {
        await chat.up(60);
        expect(toEnd, findsOneWidget);
        await chat.down();
        expect(toEnd, findsNothing);
      } finally {
        debugOnRebuildDirtyWidget = null;
      }
      expect(rebuilt, isEmpty);
      await chat.close();
    });
  });

  testWidgets('the room between words is as before', (tester) async {
    await openChat(
      tester,
      events: [
        chatEvent('user_message', {'content': 'Build it'}),
        chatEvent('text_delta', {
          'content': 'The tests first.',
          'commentary': true,
        }),
        answer('Built.'),
        chatEvent('user_message', {'content': 'Push it'}),
      ],
    );
    Rect message(String words) => tester.getRect(
      find
          .ancestor(of: find.text(words), matching: find.byType(DecoratedBox))
          .first,
    );
    Rect said(String words) => tester.getRect(
      find.byWidgetPredicate(
        (widget) => widget is MarkdownBody && widget.data == words,
      ),
    );
    final first = said('The tests first.'), second = said('Built.');
    Matcher points(double room) => moreOrLessEquals(room, epsilon: .01);
    expect(first.top - message('Build it').bottom, points(14));
    expect(second.top - first.bottom, points(12));
    expect(message('Push it').top - second.bottom, points(22));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a link opens at the first tap, a long press selects', (
    tester,
  ) async {
    final launched = <Object?>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/url_launcher'),
      (call) async {
        launched.add((call.arguments as Map)['url']);
        return true;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        const MethodChannel('plugins.flutter.io/url_launcher'),
        null,
      ),
    );
    final chat = await openChat(
      tester,
      events: [
        ...chatRows(20),
        answer('[the pull request](https://example.com/pull/1)'),
        answer(paragraphs('last', 3)),
      ],
    );
    await chat.up(100);
    await tester.tapAt(
      tester.getTopLeft(find.text('the pull request')) + const Offset(20, 8),
    );
    await tester.pump(const Duration(milliseconds: 400));
    expect(launched, ['https://example.com/pull/1']);

    final words = find.textContaining('last.0', findRichText: true).first;
    await tester.longPressAt(tester.getTopLeft(words) + const Offset(30, 8));
    await tester.pump();
    final selected = tester
        .stateList<EditableTextState>(find.byType(EditableText))
        .where((text) => !text.textEditingValue.selection.isCollapsed);
    expect(selected, hasLength(1));
    await chat.close();
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));
}
