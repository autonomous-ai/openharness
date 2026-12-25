import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/teammate_message.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import 'chat_fixture.dart';

/// #6168. A teammate's message in an agent's chat stands on the left, in the bubble's own ground, under its sender's
/// name, without its head; the right side is the person's alone. Only the computer's word makes it one: the row's own
/// hash equal to what it typed under its head's id into this agent.
void main() {
  const head =
      '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]';
  const words = 'Please read the cut cards again before the join.';
  const message = '$head\n$words';
  const fyiHead =
      '[m7qk2x9d from Builder07-7870 · Claude Code · MacStudio.local · FYI]';
  const fyi = '$fyiHead\nThe core pass is on the issue.';

  Map<String, dynamic> said(String text) =>
      chatEvent('user_message', {'content': text});

  /// The computer's answer: [typed] for each id, under the head of [typed]'s first line.
  DeliveredAnswer knows(Map<String, String> typed, {bool fyi = false}) =>
      DeliveredAnswer(
        named: {
          for (final MapEntry(key: id, value: text) in typed.entries)
            id: Delivered(
              head: text.split('\n').first,
              from: RegExp(r' from (\S+)').firstMatch(text)!.group(1)!,
              fyi: text.split('\n').first.endsWith('· FYI]'),
              typed: typedHash(text),
            ),
        },
      );

  Finder bubbleOf(String text) => find.ancestor(
    of: find.text(text, findRichText: true),
    matching: find.byType(DecoratedBox),
  );

  /// Whether [text]'s bubble stands on the left half of the chat.
  bool onTheLeft(WidgetTester tester, String text) {
    final bubble = tester.getRect(bubbleOf(text).first);
    final width = tester.getSize(find.byType(Scaffold)).width;
    return bubble.left < 40 && bubble.right < width - 40;
  }

  bool onTheRight(WidgetTester tester, String text) {
    final bubble = tester.getRect(bubbleOf(text).first);
    final width = tester.getSize(find.byType(Scaffold)).width;
    return bubble.left > 40 && bubble.right > width - 40;
  }

  /// What a screen reader hears, a node at a time: its label, then its value.
  List<String> heard(WidgetTester tester) {
    final said = <String>[];
    bool visit(SemanticsNode node) {
      final data = node.getSemanticsData();
      final words = [data.label, data.value].where((w) => w.isNotEmpty);
      if (words.isNotEmpty) said.add(words.join(' '));
      node.visitChildren(visit);
      return true;
    }

    visit(
      tester
          .binding
          .renderViews
          .first
          .owner!
          .semanticsOwner!
          .rootSemanticsNode!,
    );
    return said;
  }

  final asks = <List<String>>[];
  setUp(asks.clear);
  // Widths as a phone draws them: the test's own font is an em wide a letter.
  setUpAll(loadRealFonts);

  Future<OpenChat> open(
    WidgetTester tester,
    List<Map<String, dynamic>> events,
    DeliveredAnswer answer, {
    bool asked = true,
  }) => openChat(
    tester,
    events: events,
    delivered: asked
        ? (ids) async {
            asks.add(ids);
            return answer;
          }
        : null,
  );

  testWidgets('stands on the left under its sender\'s name, without its head', (
    tester,
  ) async {
    await open(tester, [
      said(message),
      answer('Reading them now.'),
    ], knows({'m4fbfmpz': message}));
    expect(find.text('Builder03'), findsOneWidget);
    expect(find.text(words, findRichText: true), findsOneWidget);
    expect(find.textContaining('m4fbfmpz', findRichText: true), findsNothing);
    expect(find.textContaining('MacbookPro', findRichText: true), findsNothing);
    expect(onTheLeft(tester, words), isTrue);
    // The name over the bubble, at its left edge.
    final name = tester.getRect(find.text('Builder03'));
    final bubble = tester.getRect(bubbleOf(words).first);
    expect(name.bottom, lessThanOrEqualTo(bubble.top));
    expect(name.left, moreOrLessEquals(bubble.left, epsilon: 16));
    expect(asks, [
      ['m4fbfmpz'],
    ]);
  });

  testWidgets(
    'beside the person\'s own, which stays on the right; two in one turn are two, each with its name; an FYI looks the same',
    (tester) async {
      const second =
          '[m2bb7c1x from Builder09-f9d6 · Claude Code · MacStudio.local]\nMy pass is on the issue.';
      await open(tester, [
        said('Sort the notes by date.'),
        answer('Done.'),
        said(message),
        said(second),
        said(fyi),
      ], knows({'m4fbfmpz': message, 'm2bb7c1x': second, 'm7qk2x9d': fyi}));
      expect(onTheRight(tester, 'Sort the notes by date.'), isTrue);
      expect(find.text('Builder03'), findsOneWidget);
      expect(find.text('Builder09'), findsOneWidget);
      expect(find.text('Builder07'), findsOneWidget);
      for (final shown in [
        words,
        'My pass is on the issue.',
        'The core pass is on the issue.',
      ]) {
        expect(onTheLeft(tester, shown), isTrue, reason: shown);
      }
      expect(find.textContaining('FYI', findRichText: true), findsNothing);
    },
  );

  // Builder09: the same name from the person's account and from another's must not look alike.
  testWidgets(
    'one of another account says so on its name\'s line, to a screen reader too',
    (tester) async {
      final semantics = tester.ensureSemantics();
      const mine =
          '[m1aaaaaa from Leader01-ca61 · Claude Code · MacStudio.local]\nMerge it.';
      const theirs =
          "[m2bbbbbb from Leader01-ca61 · Bob's account · Claude Code · studio]\nMerge it now.";
      await open(tester, [
        said(mine),
        said(theirs),
      ], knows({'m1aaaaaa': mine, 'm2bbbbbb': theirs}));
      // The same name, once with the other account after it.
      expect(find.text('Leader01'), findsNWidgets(2));
      expect(find.text("· Bob's account"), findsOneWidget);
      final heard = tester.getSemantics(
        find.widgetWithText(SelectableText, 'Merge it now.'),
      );
      expect(heard.label, "Leader01 · Bob's account");
      expect(heard.value, 'Merge it now.');
      semantics.dispose();
    },
  );

  // Builder09, Leader01: the other account's name may be long, as may the text; the name gives way, the account never.
  testWidgets(
    'a long name of another account is cut, its account never; a very long account is cut at its end, its start in sight',
    (tester) async {
      const theirs =
          "[m2bbbbbb from Leader01-who-leads-this-tab-and-reviews-every-change-ca61 · Bob's account · Claude Code · studio]\nMerge it now.";
      const longer =
          "[m3cccccc from Builder05-9f9f · Account-with-a-name-far-too-long-for-one-line's account · Codex · studio]\nAnd this.";
      await openChat(
        tester,
        events: [said(theirs), said(longer)],
        phone: smallestPhone,
        textScale: 3,
        delivered: (_) async => knows({'m2bbbbbb': theirs, 'm3cccccc': longer}),
      );
      final width = tester.getSize(find.byType(Scaffold)).width;
      RenderParagraph paragraph(Finder of) =>
          tester.renderObject<RenderParagraph>(of);
      void wholeInSight(Finder of) {
        final drawn = tester.getRect(of);
        expect(drawn.left, greaterThanOrEqualTo(0));
        expect(drawn.right, lessThanOrEqualTo(width));
        expect(paragraph(of).didExceedMaxLines, isFalse);
      }

      final account = find.text("· Bob's account");
      wholeInSight(account);
      expect(
        paragraph(find.textContaining('Leader01-who-leads')).didExceedMaxLines,
        isTrue,
      );
      // Too long by itself: its start stands after the name or under it, its end is cut.
      final long = find.textContaining('· Account-with-a-name');
      final drawn = tester.getRect(long);
      final name = tester.getRect(find.text('Builder05'));
      expect(drawn.left, greaterThanOrEqualTo(name.left));
      expect(drawn.top, greaterThanOrEqualTo(name.top));
      expect(drawn.right, lessThanOrEqualTo(width));
      expect(paragraph(long).didExceedMaxLines, isTrue);
    },
  );

  testWidgets(
    'two senders whose names differ only at their id\'s end are named whole; one alone is not',
    (tester) async {
      const one =
          '[m1aaaaaa from Builder03-c484 · Claude Code · MacbookPro.local]\nFirst.';
      const two =
          '[m2bbbbbb from Builder03-1a2b · Claude Code · MacStudio.local]\nSecond.';
      const other =
          '[m3cccccc from Builder07-7870 · Claude Code · MacStudio.local]\nThird.';
      await open(tester, [
        said(one),
        said(two),
        said(other),
      ], knows({'m1aaaaaa': one, 'm2bbbbbb': two, 'm3cccccc': other}));
      expect(find.text('Builder03-c484'), findsOneWidget);
      expect(find.text('Builder03-1a2b'), findsOneWidget);
      expect(find.text('Builder07'), findsOneWidget);
    },
  );

  testWidgets(
    'the same head typed by the person, or one the computer does not know, stays the person\'s, head and all',
    (tester) async {
      const typed = '$head\nMy own words under a head.';
      await open(tester, [
        said(typed),
        said(message),
      ], knows({'m4fbfmpz': message}));
      // One id in a chat: the first row with it is the one the computer typed, if it hashes so; this one doesn't.
      expect(find.text('Builder03'), findsNothing);
      expect(onTheRight(tester, typed), isTrue);
      expect(onTheRight(tester, message), isTrue);
    },
  );

  testWidgets(
    'a computer that says nothing, an older one or a guest\'s view, leaves every row the person\'s',
    (tester) async {
      await open(tester, [said(message)], const DeliveredAnswer());
      expect(find.text('Builder03'), findsNothing);
      expect(onTheRight(tester, message), isTrue);
      await tester.pumpWidget(const SizedBox());
      await open(
        tester,
        [said(message)],
        knows({'m4fbfmpz': message}),
        asked: false,
      );
      expect(find.text('Builder03'), findsNothing);
      expect(onTheRight(tester, message), isTrue);
    },
  );

  testWidgets('told live, it goes to the left once the computer says so', (
    tester,
  ) async {
    final chat = await open(tester, [
      said('Sort the notes by date.'),
      answer('Done.'),
    ], knows({'m4fbfmpz': message}));
    expect(asks, isEmpty);
    chat.hear([
      chatEvent('turn_started', {'userMessage': message}),
    ]);
    await frames(tester);
    expect(asks, [
      ['m4fbfmpz'],
    ]);
    expect(find.text('Builder03'), findsOneWidget);
    expect(onTheLeft(tester, words), isTrue);
    // Asked once: what more comes asks nothing again.
    chat.hear([answer('Reading them.')]);
    await frames(tester);
    expect(asks, hasLength(1));
  });

  testWidgets(
    'a long one folds at 8 lines, as the person\'s do, and its words alone are what is selected',
    (tester) async {
      final long =
          '$head\n${List.generate(20, (i) => 'Line ${i + 1} of the review.').join('\n')}';
      await open(tester, [said(long)], knows({'m4fbfmpz': long}));
      expect(find.text('Show more'), findsOneWidget);
      final shown = tester.widget<SelectableText>(find.byType(SelectableText));
      expect(shown.data, long.substring(head.length + 1));
      expect(shown.maxLines, 8);
      // Builder03: the words and its name are one item to a screen reader, Show more a button of its own.
      final semantics = tester.ensureSemantics();
      final words = tester.getSemantics(find.byType(SelectableText));
      final more = tester.getSemantics(find.text('Show more'));
      expect(words.label, 'Builder03');
      expect(more, isNot(same(words)));
      expect(more.label, 'Show more');
      expect(more.flagsCollection.isButton, isTrue);
      semantics.dispose();
      await tester.tap(find.text('Show more'));
      await frames(tester);
      expect(find.text('Show less'), findsOneWidget);
    },
  );

  testWidgets(
    'a screen reader hears whose it is, then its words, as one item',
    (tester) async {
      final semantics = tester.ensureSemantics();
      await open(tester, [said(message)], knows({'m4fbfmpz': message}));
      final heard = tester.getSemantics(find.byType(SelectableText));
      expect(heard.label, 'Builder03');
      expect(heard.value, words);
      semantics.dispose();
    },
  );

  testWidgets('a chat opened anew asks again what got no answer', (
    tester,
  ) async {
    var answered = false;
    final chat = await openChat(
      tester,
      events: [said(message)],
      delivered: (ids) async {
        asks.add(ids);
        return answered
            ? knows({'m4fbfmpz': message})
            : const DeliveredAnswer(answered: false);
      },
    );
    // Heard more, it asks nothing again: only an opening anew does.
    final before = asks.length;
    chat.hear([answer('Reading.')]);
    await frames(tester);
    expect(asks, hasLength(before));
    expect(find.text('Builder03'), findsNothing);
    answered = true;
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(phoneApp(ChatPage(chat.conversation)));
    await frames(tester);
    expect(asks, hasLength(before + 1));
    expect(find.text('Builder03'), findsOneWidget);
  });

  // From the simulator's measure: over a slow line the row stood on the right, head and all, for a round
  // trip, then moved. No row changes side as a chat opens or as a message comes in, and no row moves.
  group('over a slow line', () {
    /// The bubble that holds [text], with its head or without it.
    Finder holding(String text) => find.ancestor(
      of: find.textContaining(text, findRichText: true),
      matching: find.byType(DecoratedBox),
    );

    bool leftOf(WidgetTester tester, String text) {
      final bubble = tester.getRect(holding(text).first);
      final width = tester.getSize(find.byType(Scaffold)).width;
      return bubble.left < 40 && bubble.right < width - 40;
    }

    /// The chat at each frame of [seconds] as [conversation] opens, every round trip [trip] long: on which side the
    /// message stood while its words were in sight, where the rows stood, and whether its name was in sight.
    Future<({int wrong, int tops, bool namedEarly, bool named})> watch(
      WidgetTester tester,
      ChatConversation conversation, {
      required Duration trip,
      void Function()? atStart,
    }) async {
      await tester.pumpWidget(phoneApp(ChatPage(conversation)));
      unawaited(conversation.open());
      atStart?.call();
      var elapsed = Duration.zero;
      var wrong = 0;
      var namedEarly = false;
      final tops = <String>{};
      while (elapsed < trip * 2 + const Duration(milliseconds: 500)) {
        await tester.pump(const Duration(milliseconds: 16));
        elapsed += const Duration(milliseconds: 16);
        final shown = find.textContaining(words, findRichText: true);
        if (shown.evaluate().isEmpty) continue;
        if (!leftOf(tester, words)) wrong++;
        final name = find.text('Builder03').hitTestable();
        if (elapsed < trip * 2 && name.evaluate().isNotEmpty) {
          namedEarly = true;
        }
        final after = find.text('Reading them now.', findRichText: true);
        tops.add(
          [
            tester.getRect(holding(words).first).top,
            if (after.evaluate().isNotEmpty) tester.getRect(after).top,
          ].join(' '),
        );
      }
      return (
        wrong: wrong,
        tops: tops.length,
        namedEarly: namedEarly,
        named: find.text('Builder03').hitTestable().evaluate().isNotEmpty,
      );
    }

    ChatConversation slow(
      Duration trip, {
      DeliveredAnswer? says,
      bool Function()? whoseSaid,
    }) => ChatConversation(
      read: (before) async {
        await Future<void>.delayed(trip);
        return (
          events: [
            said('Sort the notes by date.'),
            answer('Done.'),
            said(message),
            answer('Reading them now.'),
          ],
          hasMore: false,
          oldestCursor: null,
        );
      },
      delivered: (ids) async {
        asks.add(ids);
        await Future<void>.delayed(trip);
        return says ?? knows({'m4fbfmpz': message});
      },
      whoseSaid: whoseSaid,
    );

    for (final ms in [30, 100, 200, 400]) {
      testWidgets(
        'a round trip of $ms ms: on the left from its first frame, its name once the computer says, no row moves',
        (tester) async {
          final trip = Duration(milliseconds: ms);
          final seen = await watch(tester, slow(trip), trip: trip);
          expect(seen.wrong, 0, reason: 'frames on the right');
          expect(seen.tops, 1, reason: 'where the rows stood');
          expect(seen.namedEarly, isFalse);
          expect(seen.named, isTrue);
        },
      );
    }

    testWidgets(
      'its name\'s line is kept at its height until then, another account\'s too',
      (tester) async {
        const theirs =
            "[m2bbbbbb from Leader01-ca61 · Bob's account · Claude Code · studio]\nMerge it now.";
        const trip = Duration(milliseconds: 200);
        final conversation = ChatConversation(
          read: (before) async =>
              (events: [said(theirs)], hasMore: false, oldestCursor: null),
          delivered: (ids) async {
            await Future<void>.delayed(trip);
            return knows({'m2bbbbbb': theirs});
          },
        );
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        await conversation.open();
        await tester.pump();
        final before = tester.getRect(holding('Merge it now.').first);
        expect(leftOf(tester, 'Merge it now.'), isTrue);
        expect(find.text('Leader01').hitTestable(), findsNothing);
        expect(
          find.textContaining('m2bbbbbb', findRichText: true),
          findsNothing,
        );
        await tester.pump(trip);
        await frames(tester);
        expect(find.text('Leader01').hitTestable(), findsOneWidget);
        expect(find.text("· Bob's account").hitTestable(), findsOneWidget);
        expect(tester.getRect(holding('Merge it now.').first), before);
      },
    );

    testWidgets(
      'a message that comes in live stands on the left at once, and nothing moves',
      (tester) async {
        const trip = Duration(milliseconds: 200);
        final conversation = ChatConversation(
          read: (before) async => (
            events: [said('Sort the notes by date.'), answer('Done.')],
            hasMore: false,
            oldestCursor: null,
          ),
          delivered: (ids) async {
            await Future<void>.delayed(trip);
            return knows({'m4fbfmpz': message});
          },
        );
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        await conversation.open();
        await frames(tester);
        conversation.ingest('turn_started', {'userMessage': message});
        await tester.pump();
        expect(leftOf(tester, words), isTrue);
        expect(find.text('Builder03').hitTestable(), findsNothing);
        final before = tester.getRect(holding(words).first);
        await tester.pump(trip);
        await frames(tester);
        expect(find.text('Builder03').hitTestable(), findsOneWidget);
        expect(tester.getRect(holding(words).first), before);
      },
    );

    // Words of the page told once more may be a new message, held for 2 s until that is known (#6179). Not a head's: its
    // id is of one message alone.
    for (final (then, ends) in <(String, void Function(ChatConversation))>[
      ('nothing more is', (_) {}),
      ('the agent rests', (chat) => chat.ingest('agent_activity', const {})),
      (
        'an answer the page lacks is',
        (chat) => chat.ingest('text_delta', {'content': 'I read them.'}),
      ),
    ]) {
      testWidgets(
        'one that the page has is told after it, and then $then: there once, on the left in every frame',
        (tester) async {
          final conversation = slow(Duration.zero);
          await tester.pumpWidget(phoneApp(ChatPage(conversation)));
          unawaited(conversation.open());
          await frames(tester);
          expect(find.text('Builder03').hitTestable(), findsOneWidget);
          conversation.ingest('user_message', {'content': message});
          ends(conversation);
          const frame = Duration(milliseconds: 100);
          for (
            var at = Duration.zero;
            at < ChatConversation.lateFor * 2;
            at += frame
          ) {
            await tester.pump(frame);
            expect(
              find.textContaining(words, findRichText: true),
              findsOneWidget,
              reason: 'after $at',
            );
            expect(leftOf(tester, words), isTrue);
          }
          expect(asks, [
            ['m4fbfmpz'],
          ]);
        },
      );
    }

    testWidgets(
      'the computer says no: on the right as the person\'s own, all its text',
      (tester) async {
        const trip = Duration(milliseconds: 100);
        await watch(
          tester,
          slow(trip, says: const DeliveredAnswer(others: {'m4fbfmpz'})),
          trip: trip,
        );
        expect(onTheRight(tester, message), isTrue);
        expect(find.text(message, findRichText: true), findsOneWidget);
      },
    );

    testWidgets(
      'a computer that can\'t say: on the right with its head from its first frame, and not asked',
      (tester) async {
        const trip = Duration(milliseconds: 100);
        final conversation = slow(trip, whoseSaid: () => false);
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        unawaited(conversation.open());
        var frames = 0;
        for (var i = 0; i < 30; i++) {
          await tester.pump(const Duration(milliseconds: 16));
          if (find
              .textContaining(words, findRichText: true)
              .evaluate()
              .isEmpty) {
            continue;
          }
          frames++;
          expect(onTheRight(tester, message), isTrue);
          expect(find.text(message, findRichText: true), findsOneWidget);
        }
        expect(frames, greaterThan(0));
        expect(asks, isEmpty);
      },
    );

    testWidgets('a screen reader hears it once, when it is settled', (
      tester,
    ) async {
      final semantics = tester.ensureSemantics();
      const trip = Duration(milliseconds: 200);
      final conversation = slow(trip);
      await tester.pumpWidget(phoneApp(ChatPage(conversation)));
      unawaited(conversation.open());
      await tester.pump(trip);
      await tester.pump(const Duration(milliseconds: 16));
      expect(find.textContaining(words, findRichText: true), findsOneWidget);
      expect(heard(tester).where((said) => said.contains(words)), isEmpty);
      await tester.pump(trip);
      await frames(tester);
      expect(heard(tester).where((said) => said.contains(words)), [
        'Builder03 $words',
      ]);
      semantics.dispose();
    });
  });

  group('a long press', () {
    const line = 'Builder03-c484 · Claude Code · MacbookPro.local';
    const theirs =
        "[m2bbbbbb from Leader01-who-leads-this-tab-and-reviews-every-change-ca61 · Bob's account · Claude Code · studio]\nMerge it now.";
    const theirLine =
        "Leader01-who-leads-this-tab-and-reviews-every-change-ca61 · Bob's account · Claude Code · studio";

    /// The system's bar as it is drawn: on iOS its shape, the arrow with it; on Android its buttons, Copy among them.
    Rect bar(WidgetTester tester) {
      if (defaultTargetPlatform == TargetPlatform.iOS) {
        return tester.getRect(
          find.byWidgetPredicate(
            (widget) =>
                widget.runtimeType.toString() ==
                '_CupertinoTextSelectionToolbarShape',
          ),
        );
      }
      return tester.getRect(
        find
            .ancestor(
              of: find.text('Copy'),
              matching: find.byType(TextSelectionToolbarTextButton),
            )
            .first,
      );
    }

    /// The line's ground, its words in it.
    Rect lineGround(WidgetTester tester, String shown) => tester.getRect(
      find
          .ancestor(
            of: find.text(shown),
            matching: find.byWidgetPredicate(
              (widget) => widget is DecoratedBox || widget is Material,
            ),
          )
          .first,
    );

    /// [shown]'s line and the bar are in sight: under the status bar, over the keyboard, inside the screen's width; the
    /// line over the bar, near it.
    void inSight(WidgetTester tester, String shown) {
      final view = tester.view;
      final size = view.physicalSize / view.devicePixelRatio;
      final top = view.padding.top / view.devicePixelRatio;
      final bottom =
          size.height -
          math.max(view.viewInsets.bottom, view.padding.bottom) /
              view.devicePixelRatio;
      final drawn = lineGround(tester, shown);
      final buttons = bar(tester);
      expect(drawn.top, greaterThanOrEqualTo(top), reason: 'line $drawn');
      expect(drawn.left, greaterThanOrEqualTo(0), reason: 'line $drawn');
      expect(drawn.right, lessThanOrEqualTo(size.width), reason: 'line $drawn');
      expect(buttons.top, greaterThanOrEqualTo(top), reason: 'bar $buttons');
      expect(buttons.bottom, lessThanOrEqualTo(bottom), reason: 'bar $buttons');
      // 4 points over the bar as it is drawn.
      expect(
        buttons.top - drawn.bottom,
        moreOrLessEquals(4, epsilon: 0.5),
        reason: 'just over it',
      );
    }

    /// Pressed long on [text]'s first word.
    Future<void> hold(WidgetTester tester, String text) async {
      final drawn = tester.getRect(find.text(text, findRichText: true));
      await tester.longPressAt(drawn.topLeft + const Offset(16, 10));
      await frames(tester);
    }

    RenderParagraph paragraph(WidgetTester tester, String shown) =>
        tester.renderObject<RenderParagraph>(find.text(shown));

    /// [long], a message of 14 lines, open and scrolled under the chat's top, held on a line just under it: no room over
    /// the words for the line and the bar.
    Future<({Finder body, double row, double top})> holdUnderTheTop(
      WidgetTester tester,
      String long,
    ) async {
      final shown = long.substring(head.length + 1);
      await open(tester, [
        said(long),
        for (var i = 0; i < 12; i++) answer('Row $i of the answer.'),
      ], knows({'m4fbfmpz': long}));
      final chat = find.byType(Scrollable).first;
      final more = find.text('Show more');
      await tester.dragUntilVisible(more, chat, const Offset(0, 300));
      await frames(tester);
      await tester.tap(more);
      await frames(tester);
      final body = find.text(shown, findRichText: true);
      final row = tester.getSize(body).height / 14;
      final top = tester.view.padding.top / tester.view.devicePixelRatio;
      // Its fourth line just under the status bar, dragged from the chat's right side, off the words: a drag on them
      // chooses words.
      await tester.dragFrom(
        Offset(tester.getRect(chat).right - 20, tester.getRect(chat).center.dy),
        Offset(0, top + row / 2 - (tester.getRect(body).top + 3.5 * row)),
        touchSlopY: 0,
      );
      await frames(tester);
      await tester.longPressAt(
        Offset(tester.getRect(body).left + 16, top + row),
      );
      await frames(tester);
      return (body: body, row: row, top: top);
    }

    // The PO: on iPhone the bar stands where the person knows it from every other text, and the line reads as part of
    // it.
    testWidgets(
      'on iPhone the bar stands where the system\'s own does over the words, the line\'s foot 4 points over it; under them, the line stands where the bar would and the bar under it',
      (tester) async {
        await open(tester, [
          said('Sort the notes by date.'),
          answer('Done.'),
          said(message),
        ], knows({'m4fbfmpz': message}));
        await hold(tester, words);
        final editable = tester.state<EditableTextState>(
          find.descendant(
            of: find.widgetWithText(SelectableText, words),
            matching: find.byType(EditableText),
          ),
        );
        final anchors = editable.contextMenuAnchors;
        final items = editable.contextMenuButtonItems;
        final ours = bar(tester);
        expect(
          ours.top - lineGround(tester, line).bottom,
          moreOrLessEquals(4, epsilon: 0.5),
        );
        // The system's own bar for the same words, with no line.
        await tester.pumpWidget(
          phoneApp(
            Builder(
              builder: (context) => AdaptiveTextSelectionToolbar.buttonItems(
                anchors: anchors,
                buttonItems: items,
              ),
            ),
          ),
        );
        await frames(tester);
        final system = bar(tester);
        expect(ours.top, moreOrLessEquals(system.top, epsilon: 0.5));
        expect(ours.bottom, moreOrLessEquals(system.bottom, epsilon: 0.5));
        await tester.pumpWidget(const SizedBox());

        final long =
            '$head\n${List.generate(14, (i) => 'Point ${i + 1}: the list keeps its order.').join('\n')}';
        await holdUnderTheTop(tester, long);
        final under = tester
            .state<EditableTextState>(
              find.descendant(
                of: find.widgetWithText(
                  SelectableText,
                  long.substring(head.length + 1),
                ),
                matching: find.byType(EditableText),
              ),
            )
            .contextMenuAnchors;
        final ground = lineGround(tester, line);
        // Where the system's bar would stand under the words: 8 points under them.
        expect(
          ground.top,
          moreOrLessEquals(under.secondaryAnchor!.dy + 8, epsilon: 0.5),
        );
        expect(
          bar(tester).top - ground.bottom,
          moreOrLessEquals(4, epsilon: 0.5),
        );
      },
      variant: TargetPlatformVariant.only(TargetPlatform.iOS),
    );

    testWidgets(
      'a teammate\'s message shows whose it is in one quiet line over the system\'s bar, the head\'s own words; the person\'s own keep their menu',
      (tester) async {
        final semantics = tester.ensureSemantics();
        await open(tester, [
          said('Sort the notes by date.'),
          answer('Done.'),
          said(message),
        ], knows({'m4fbfmpz': message}));
        await hold(tester, words);
        expect(find.text('Copy'), findsOneWidget);
        expect(find.text(line), findsOneWidget);
        expect(paragraph(tester, line).didExceedMaxLines, isFalse);
        inSight(tester, line);
        // Heard as words, not a button.
        final heard = tester.getSemantics(find.text(line));
        expect(heard.label, line);
        expect(heard.flagsCollection.isButton, isFalse);
        expect(
          heard.getSemanticsData().hasAction(SemanticsAction.tap),
          isFalse,
        );

        await tester.tapAt(const Offset(200, 120));
        await frames(tester);
        await hold(tester, 'Sort the notes by date.');
        expect(find.text('Copy'), findsOneWidget);
        expect(find.textContaining('Builder03-c484'), findsNothing);
        semantics.dispose();
      },
      variant: const TargetPlatformVariant({
        TargetPlatform.iOS,
        TargetPlatform.android,
      }),
    );

    testWidgets(
      'the name is never cut there: the line takes a second row, and stays inside the screen',
      (tester) async {
        await openChat(
          tester,
          events: [said(theirs)],
          phone: smallestPhone,
          delivered: (_) async => knows({'m2bbbbbb': theirs}),
        );
        await hold(tester, 'Merge it now.');
        expect(find.text(theirLine), findsOneWidget);
        expect(paragraph(tester, theirLine).didExceedMaxLines, isFalse);
        expect(tester.getSize(find.text(theirLine)).height, greaterThan(20));
        inSight(tester, theirLine);
      },
      variant: const TargetPlatformVariant({
        TargetPlatform.iOS,
        TargetPlatform.android,
      }),
    );

    testWidgets(
      'never off the screen: at the top of the chat, with the keyboard up, at the largest text',
      (tester) async {
        final long =
            '$head\n${List.generate(14, (i) => 'Point ${i + 1}: the list keeps its order.').join('\n')}';
        final shown = long.substring(head.length + 1);
        // As Select All does, its menu kept open.
        void chooseAll() =>
            tester.state<EditableTextState>(
                find.descendant(
                  of: find.widgetWithText(SelectableText, shown),
                  matching: find.byType(EditableText),
                ),
              )
              ..selectAll(SelectionChangedCause.toolbar)
              ..showToolbar();
        // At the top: no room over the words.
        final (:body, :row, :top) = await holdUnderTheTop(tester, long);
        inSight(tester, line);

        // The keyboard up, the whole message chosen, as Select All does: no room over it, none under it.
        raiseKeyboard(tester);
        await frames(tester);
        await tester.longPressAt(
          Offset(tester.getRect(body).left + 16, top + row),
        );
        await frames(tester);
        chooseAll();
        await frames(tester, count: 8);
        inSight(tester, line);
        await tester.pumpWidget(const SizedBox());
        lowerKeyboard(tester);

        // The largest text the app sets (Settings ▸ Text size, and the brief's), on the smallest phone.
        await openChat(
          tester,
          events: [said(message)],
          phone: smallestPhone,
          textScale: textScales.last,
          delivered: (_) async => knows({'m4fbfmpz': message}),
        );
        await hold(tester, words);
        expect(paragraph(tester, line).didExceedMaxLines, isFalse);
        inSight(tester, line);
        await tester.pumpWidget(const SizedBox());

        // There, with the keyboard up, all of a message taller than what is left of the screen chosen: no room over
        // it, none under it.
        await openChat(
          tester,
          events: [said(long)],
          phone: smallestPhone,
          textScale: textScales.last,
          delivered: (_) async => knows({'m4fbfmpz': long}),
        );
        await tester.tap(find.text('Show more'));
        await frames(tester);
        raiseKeyboard(tester);
        await frames(tester);
        await tester.longPressAt(
          tester.getRect(find.text(shown, findRichText: true)).topLeft +
              const Offset(16, 10),
        );
        await frames(tester);
        chooseAll();
        await frames(tester, count: 8);
        inSight(tester, line);
      },
      variant: const TargetPlatformVariant({
        TargetPlatform.iOS,
        TargetPlatform.android,
      }),
    );
  });
}
