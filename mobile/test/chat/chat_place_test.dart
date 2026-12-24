import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';

import '../phone_edge/edge_fixture.dart';
import 'chat_fixture.dart';

typedef _Change = FutureOr<void> Function(OpenChat chat);

void _say(OpenChat chat, String text) =>
    chat.conversation.ingest('text_delta', {'content': text});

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
    change: (chat) {
      for (final event in chatRows(38, 'new')) {
        chat.conversation.ingest(
          event['type'] as String,
          event['payload'] as Map<String, dynamic>,
        );
      }
    },
  ),
  (
    'many tools at once, a line each',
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
        while (tester.binding.hasScheduledFrame && ticks < 400) {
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

  testWidgets(
    'a chat shorter than the screen still asks for the page before it',
    (tester) async {
      final chat = await openChat(tester, rows: 3, older: chatRows(3, 'old'));
      await tester.drag(chat.list, const Offset(0, 100));
      await frames(tester);
      expect(find.text('old0 asks for the next one'), findsOneWidget);
      await chat.close();
    },
    variant: phoneSystems,
  );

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

  group('↓', () {
    for (final brightness in Brightness.values) {
      testWidgets('shows away from the end, ${brightness.name}, and a tap goes '
          'there and follows', (tester) async {
        setBrightness(brightness);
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
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(
        tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
      );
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
