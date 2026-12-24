import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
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
}
