import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/teammate_message.dart';

import '../phone_edge/edge_fixture.dart';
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
      final heard = tester.getSemantics(find.text('Builder03'));
      expect(heard.label, 'Builder03');
      expect(heard.value, words);
      expect(heard, same(tester.getSemantics(find.byType(SelectableText))));
      semantics.dispose();
    },
  );
}
