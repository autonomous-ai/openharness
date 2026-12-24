import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/terminal/question_pane.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../phone_edge/edge_fixture.dart';
import 'chat_fixture.dart';

/// Longer than the card on any phone, and one command: cut, it must not read as the whole of it.
final _longCommand =
    'Run rm -rf ${[for (var i = 0; i < 40; i++) 'packages/part-$i/build'].join(' ')} --and-the-lock-files?';

/// The question under the chat, as a person sees and moves it.
class _Card {
  _Card(this.chat);

  final OpenChat chat;
  WidgetTester get tester => chat.tester;

  Finder get _view => find.ancestor(
    of: find.text(chat.page.question!.question),
    matching: find.byType(SingleChildScrollView),
  );
  Rect get rect => tester.getRect(_view);
  double get top =>
      tester.getTopLeft(find.text(chat.page.question!.question)).dy;

  bool get chevron =>
      find.byIcon(LucideIcons.chevronDown).evaluate().isNotEmpty;

  /// Its foot fades to the card's own ground.
  bool get fades => find
      .byWidgetPredicate(
        (widget) => switch (widget) {
          DecoratedBox(
            decoration: BoxDecoration(gradient: LinearGradient(:final colors)),
          ) =>
            colors.last == AppPalette.cardBg,
          _ => false,
        },
      )
      .evaluate()
      .isNotEmpty;

  /// A scrollbar's thumb is painted beside the words.
  bool get thumb {
    final bar = find.ancestor(of: _view, matching: find.byType(Scrollbar));
    if (bar.evaluate().isEmpty) return false;
    final painted = paints
      ..something((method, arguments) {
        if (method != #drawRRect) return false;
        final [RRect shape, Paint paint] = arguments;
        return shape.width < 10 &&
            paint.style == PaintingStyle.fill &&
            paint.color.a > .2;
      });
    return (painted as Matcher).matches(tester.renderObject(bar.first), {});
  }

  /// All of what says that there is more, or none of it.
  void isCut(bool cut) {
    expect((chevron, fades), (cut, cut));
  }

  Future<void> drag(double points) async {
    await tester.drag(_view, Offset(0, points));
    await frames(tester);
  }

  /// Scrolls to [answer] and taps it once.
  Future<void> tapAnswer(String answer) async {
    final row = find.text(answer);
    for (var i = 0; i < 200; i++) {
      final seen = tester.getRect(row).intersect(rect);
      if (seen.height >= 12) {
        await tester.tapAt(seen.center);
        await tester.pump();
        return;
      }
      await drag(-rect.height / 2 - kDragSlopDefault);
    }
    fail('"$answer" is never in sight');
  }
}

Future<_Card> _asked(
  WidgetTester tester,
  QuestionPaneView question, {
  Phone phone = largePhone,
  double textScale = 1,
  bool readOnly = false,
  Brightness brightness = Brightness.dark,
}) async => _Card(
  await openChat(
    tester,
    question: question,
    phone: phone,
    textScale: textScale,
    readOnly: readOnly,
    brightness: brightness,
  ),
);

void main() {
  testWidgets('one that fits is whole: nothing to scroll, nothing to say so', (
    tester,
  ) async {
    final card = await _asked(tester, questionOf('Go on?'));
    await tester.pump(const Duration(seconds: 3));
    card.isCut(false);
    expect(card.thumb, isFalse);
    final top = card.top;
    await card.drag(-60);
    expect(card.top, top);
    await tester.tap(find.text('2. No'));
    expect(card.chat.page.pressed, ['2']);
    await card.chat.close();
  });

  for (final brightness in Brightness.values) {
    testWidgets('a long command on a small phone with large text shows that it '
        'is cut, untouched, ${brightness.name}', (tester) async {
      setBrightness(brightness);
      final card = await _asked(
        tester,
        questionOf(_longCommand, ['Yes', "Yes, and don't ask again", 'No']),
        phone: smallestPhone,
        textScale: 2,
        brightness: brightness,
      );
      // Long after a scrollbar that comes and goes would have gone.
      await tester.pump(const Duration(seconds: 5));
      card.isCut(true);
      expect(card.thumb, isTrue);
      final room = tester.getRect(find.byKey(const ValueKey('box'))).top;
      expect(card.rect.height, lessThanOrEqualTo((room - titleRoom) / 2));
      expect(card.rect.height, greaterThan(100));
      expect(card.rect.bottom, lessThanOrEqualTo(room));

      // Its text goes by before its answers, and its end is not cut.
      await card.drag(-20000);
      card.isCut(false);
      expect(card.thumb, isTrue);
      for (final (i, answer) in [
        'Yes',
        "Yes, and don't ask again",
        'No',
      ].indexed) {
        await card.drag(20000);
        card.isCut(true);
        await card.tapAnswer('${i + 1}. $answer');
      }
      expect(card.chat.page.pressed, ['1', '2', '3']);
      await card.chat.close();
    }, variant: phoneSystems);
  }

  testWidgets('five long answers over the keyboard: cut at rest, each reached '
      'and tapped', (tester) async {
    final answers = [
      for (var i = 1; i <= 5; i++)
        'Way $i keeps the header at its height on a small phone and moves the rest',
    ];
    final card = await _asked(
      tester,
      questionOf('Which way?', answers),
      phone: smallestPhone,
    );
    await card.chat.keyboard(smallestPhone.keyboard, indicator: 0);
    await tester.pump(const Duration(seconds: 5));
    card.isCut(true);
    expect(card.thumb, isTrue);
    for (final (i, answer) in answers.indexed) {
      await card.drag(20000);
      await card.tapAnswer('${i + 1}. $answer');
    }
    expect(card.chat.page.pressed, ['1', '2', '3', '4', '5']);
    await card.chat.close();
  });

  testWidgets('opens at its top, and so does the next one; the same one stays '
      'where it was scrolled to', (tester) async {
    final card = await _asked(tester, questionOf(_longCommand));
    final top = card.top;
    expect(top, greaterThan(card.rect.top));
    await card.drag(-300);
    final scrolled = card.top;
    expect(scrolled, lessThan(top - 200));
    card.chat.conversation.ingest('text_delta', {'content': 'new and short'});
    await frames(tester);
    expect(card.top, scrolled);

    final page = card.chat.page;
    page.change(() => page.question = questionOf('Then $_longCommand'));
    await frames(tester);
    expect(card.top, top);
    card.isCut(true);
    await card.chat.close();
  });

  testWidgets('a finger on it leaves the chat where it is', (tester) async {
    final card = await _asked(tester, questionOf(_longCommand));
    final was = card.chat.lines;
    await card.drag(-300);
    card.chat.still(was);
    await card.chat.close();
  });

  testWidgets('read only, a cut one is read to its end and answered in the '
      'terminal', (tester) async {
    final card = await _asked(
      tester,
      questionOf(_longCommand),
      phone: smallestPhone,
      textScale: 2,
      readOnly: true,
    );
    card.isCut(true);
    expect(find.text('1. Yes'), findsNothing);
    await card.tapAnswer('Answer in terminal');
    expect(card.chat.page.inTerminal, 1);
    await card.chat.close();
  });

  testWidgets('shows as the chat is entered, its rows still being read', (
    tester,
  ) async {
    setPhone(tester, largePhone);
    final page = Completer<ChatHistoryPage>();
    final conversation = ChatConversation(read: (_) => page.future);
    unawaited(conversation.open());
    await tester.pumpWidget(
      phoneApp(ChatPage(conversation, question: questionOf('Go on?'))),
    );
    await frames(tester);
    expect(find.text('Go on?'), findsOneWidget);
    page.complete((events: chatRows(60), hasMore: false, oldestCursor: null));
    await frames(tester);
    final chat = OpenChat(tester, conversation);
    expect(chat.offset, 0);
    expect(
      tester.getRect(find.text('Go on?')).top,
      greaterThanOrEqualTo(chat.end),
    );
    await chat.close();
  });

  testWidgets('one in place of another, and its going, under a reader', (
    tester,
  ) async {
    final chat = await openChat(tester, question: questionOf('First?'));
    await chat.up(1000);
    final was = chat.lines, bottom = chat.end - 200;
    chat.page.change(
      () => chat.page.question = questionOf('Second?', ['Yes', 'Maybe', 'No']),
    );
    await tester.pump();
    chat.still(was, bottom: bottom);
    expect(find.text('First?'), findsNothing);
    expect(find.text('Second?'), findsOneWidget);
    chat.page.change(() => chat.page.question = null);
    await tester.pump();
    chat.still(was, bottom: bottom);
    expect(find.text('Second?'), findsNothing);
    await chat.close();
  });

  testWidgets('one that goes under a reader just over the end leaves no gap', (
    tester,
  ) async {
    final chat = await openChat(tester, question: questionOf('Go on?'));
    final gap = chat.end - chat.lines.values.last;
    await chat.up(20);
    expect(toEnd, findsOneWidget);
    // More room than there is to go down: the end stands at its foot.
    chat.page.change(
      () => chat.page
        ..question = null
        ..box = 20,
    );
    await tester.pump();
    expect(chat.offset, 0);
    expect(
      chat.end - chat.lines.values.last,
      moreOrLessEquals(gap, epsilon: .01),
    );
    await tester.pump();
    expect(tester.takeException(), isNull);
    await chat.close();
  });

  testWidgets('↓ stands over it', (tester) async {
    final chat = await openChat(tester, question: questionOf('Go on?'));
    await chat.up(700);
    expect(
      tester.getRect(toEnd).bottom,
      lessThan(tester.getRect(find.text('Go on?')).top),
    );
    await chat.close();
  });
}
