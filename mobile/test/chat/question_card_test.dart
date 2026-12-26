import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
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

  final _chevron = find.byIcon(LucideIcons.chevronDown);
  final _fade = find.byWidgetPredicate(
    (widget) => switch (widget) {
      DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient())) =>
        true,
      _ => false,
    },
  );

  /// The strip at its foot that fades out, with the chevron on it, while something is below.
  Rect? get strip =>
      _fade.evaluate().isEmpty ? null : tester.getRect(_fade.first);

  /// The card itself, as it is drawn.
  BoxDecoration get drawn =>
      tester
              .widget<Container>(
                find
                    .ancestor(of: _view, matching: find.byType(Container))
                    .first,
              )
              .decoration!
          as BoxDecoration;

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

  /// All of what says that there is more, along its foot and in its own ground, or none of it.
  void isCut(bool cut) {
    for (final each in [_chevron, _fade]) {
      expect(each, cut ? findsOneWidget : findsNothing);
    }
    if (!cut) return;
    final strip = this.strip!, chevron = tester.getRect(_chevron);
    expect(strip.bottom, moreOrLessEquals(rect.bottom));
    expect((strip.left, strip.right), (rect.left, rect.right));
    expect(strip.height, inInclusiveRange(20, 48));
    expect(strip.expandToInclude(chevron), strip);
    expect(chevron.center.dx, moreOrLessEquals(strip.center.dx));
    final fade =
        (tester.widget<DecoratedBox>(_fade).decoration as BoxDecoration)
                .gradient!
            as LinearGradient;
    final ground = AppTheme.palette.value.card;
    expect(drawn.color, ground);
    expect(fade.colors, [ground.withValues(alpha: 0), ground]);
    expect(
      (fade.begin, fade.end),
      (Alignment.topCenter, Alignment.bottomCenter),
    );
  }

  Rect button(String answer) => tester.getRect(
    find.ancestor(
      of: find.text(answer),
      matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
    ),
  );

  /// Nothing of [answer] is under the strip.
  bool isRead(String answer) =>
      strip == null || button(answer).bottom <= strip!.top;

  Future<void> drag(double points) async {
    await tester.drag(_view, Offset(0, points));
    await frames(tester);
  }

  /// Scrolls to the end of [answer] and taps it once.
  Future<void> tapAnswer(String answer) async {
    for (var i = 0; i < 400; i++) {
      final seen = button(answer).intersect(rect);
      if (seen.height >= 12 && isRead(answer)) {
        await tester.tapAt(seen.center);
        await tester.pump();
        return;
      }
      await drag(-rect.height / 4 - kDragSlopDefault);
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
    // The look is the same on every system; how the card scrolls is not.
    final systems = brightness == Brightness.dark
        ? phoneSystems
        : TargetPlatformVariant.only(TargetPlatform.android);
    testWidgets('a long command on a small phone with large text shows that it '
        'is cut, untouched, ${brightness.name}', (tester) async {
      setLook(brightness);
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
      expect(
        card.drawn.color!.computeLuminance() > .5,
        brightness == Brightness.light,
      );
      expect(card.drawn.borderRadius, BorderRadius.circular(AppCard.radius));
      expect(card.thumb, isTrue);
      final room = tester.getRect(find.byKey(const ValueKey('box'))).top;
      // With the keyboard down, up to two thirds (#6249).
      expect(card.rect.height, lessThanOrEqualTo((room - titleRoom) * 2 / 3));
      expect(card.rect.height, greaterThan(100));
      expect(card.rect.bottom, lessThanOrEqualTo(room));

      // Its text goes by before its answers, and its end is not cut.
      await card.drag(-20000);
      card.isCut(false);
      expect(card.thumb, isTrue);
      await card.drag(20000);
      card.isCut(true);
      for (final (i, answer) in [
        'Yes',
        "Yes, and don't ask again",
        'No',
      ].indexed) {
        await card.tapAnswer('${i + 1}. $answer');
      }
      expect(card.chat.page.pressed, ['1', '2', '3']);
      await card.chat.close();
    }, variant: systems);
  }

  group('of a cut one, no tap presses an answer not read to its end:', () {
    for (final (name, phone, scale) in [
      ('small phone', smallestPhone, 1.0),
      ('small phone, large text', smallestPhone, 2.0),
      ('large phone', largePhone, 1.0),
      ('large phone, large text', largePhone, 2.0),
    ]) {
      testWidgets(name, (tester) async {
        final card = await _asked(
          tester,
          questionOf('Go on?'),
          phone: phone,
          textScale: scale,
        );
        final page = card.chat.page;
        var asked = 100;

        /// Another each time, from its top.
        Future<void> ask(int words) async {
          final command = [
            'Run ${++asked}',
            for (var i = 0; i < words; i++) 'part$i',
          ].join(' ');
          page.change(() => page.question = questionOf(command));
          await tester.pump();
          await tester.pump();
        }

        /// Taps [up] from the foot of the card that asks to run [words] words.
        Future<void> tap(int words, double up) async {
          await ask(words);
          final strip = card.strip!;
          final top = card.top, foot = card.rect.bottom;
          final below = tester.getRect(find.text('2. No')).bottom - foot;
          final y = foot - up;
          final read = [
            for (final (number, answer) in [('1', '1. Yes'), ('2', '2. No')])
              if (card.isRead(answer)) number,
          ];
          await tester.tapAt(Offset(card.rect.left + 60, y));
          await frames(tester);
          final reason =
              '$words words, tapped at ${y - strip.top} of the strip';
          if (y >= strip.top) {
            expect(page.pressed, isEmpty, reason: reason);
            // On by most of its height, or to its end; and nothing goes by unread.
            final went = top - card.top;
            if (card.strip != null) {
              expect(went, greaterThan(card.rect.height * .45), reason: reason);
            } else {
              expect(went, greaterThan(below - 1), reason: reason);
            }
            expect(
              went,
              lessThanOrEqualTo(card.rect.height - strip.height + .01),
              reason: reason,
            );
          } else {
            expect(read, containsAll(page.pressed), reason: reason);
          }
          page.pressed.clear();
        }

        var lines = 0.0, near = 0, far = 0;
        // A few lines past the last answer in sight, every length goes on alike.
        for (var words = 1; words <= 60 && far < 8; words++) {
          await ask(words);
          // One of as many lines as the last stands as it did.
          final height = tester
              .getSize(find.text(page.question!.question))
              .height;
          if (card.strip == null || height == lines) continue;
          lines = height;
          if (card.button('1. Yes').top < card.rect.bottom) {
            near++;
            for (final up in [1.0, 13.0, 25.0, 35.0, 44.0, 56.0]) {
              await tap(words, up);
            }
          } else {
            // No answer in sight: only how far it goes on.
            far++;
            await tap(words, 13);
          }
        }
        expect(near, greaterThan(0), reason: 'answers under the strip');
        expect(far, greaterThan(0));
        await card.chat.close();
      });
    }

    testWidgets('one tapped beside its words shows the rest of it', (
      tester,
    ) async {
      const long =
          'Yes, and keep the header at its height on a small phone, then move '
          'the rest of the page under it, a line at a time, and read it again';
      final card = await _asked(
        tester,
        questionOf('Which way?', [long, 'No']),
        phone: smallestPhone,
        textScale: 1.5,
      );
      expect(card.isRead('1. $long'), isFalse);
      final at = tester.getTopLeft(find.text('1. $long')) + const Offset(20, 8);
      expect(at.dy, lessThan(card.strip!.top));
      await tester.tapAt(at);
      await frames(tester);
      expect(card.chat.page.pressed, isEmpty);
      await card.tapAnswer('1. $long');
      expect(card.chat.page.pressed, ['1']);
      await card.chat.close();
    });

    testWidgets('a drag that starts on the strip moves it', (tester) async {
      final card = await _asked(tester, questionOf(_longCommand));
      final top = card.top;
      await tester.dragFrom(
        card.strip!.center,
        const Offset(0, -100 - kDragSlopDefault),
      );
      await tester.pump();
      expect(card.top, lessThan(top - 90));
      expect(card.chat.page.pressed, isEmpty);
      await card.chat.close();
    });

    testWidgets('with motion off it goes on at once', (tester) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(
        tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
      );
      final card = await _asked(tester, questionOf(_longCommand));
      final top = card.top;
      await tester.tapAt(card.strip!.center);
      await tester.pump();
      expect(card.top, lessThan(top - 200));
      await card.chat.close();
    });

    testWidgets('a screen reader, which says it whole, presses it', (
      tester,
    ) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(accessibleNavigation: true);
      addTearDown(
        tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
      );
      final semantics = tester.ensureSemantics();
      final card = await _asked(
        tester,
        questionOf('Which way?', [for (var i = 0; i < 12; i++) 'Way $i']),
      );
      final hidden = [
        for (var i = 0; i < 12; i++)
          if (!card.isRead('${i + 1}. Way $i')) i,
      ].first;
      tester.semantics.tap(
        find.semantics.byLabel('${hidden + 1}. Way $hidden'),
      );
      await tester.pump();
      expect(card.chat.page.pressed, ['${hidden + 1}']);
      semantics.dispose();
      await card.chat.close();
    });
  });

  testWidgets('a cut one takes the look the app is given', (tester) async {
    setLook(Brightness.dark);
    final card = await _asked(tester, questionOf(_longCommand));
    await card.chat.up(300);
    card.isCut(true);
    setLook(Brightness.light);
    await tester.pump();
    card.isCut(true);
    expect(card.drawn.color!.computeLuminance(), greaterThan(.5));
    final down = find.descendant(of: toEnd, matching: find.byType(Material));
    expect(tester.widget<Material>(down).color, card.drawn.color);
    await card.chat.close();
  });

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

  for (final (command, said) in [
    (true, 'Not the whole command'),
    (false, 'Not the whole question'),
  ]) {
    testWidgets('"$said" is said first, with no answer, one\'s own or not', (
      tester,
    ) async {
      for (final readOnly in [false, true]) {
        final card = await _asked(
          tester,
          questionOf('rm one\nrm two', yesNo, false, command),
          readOnly: readOnly,
        );
        expect(tester.getRect(find.text(said)).bottom, lessThan(card.top + 1));
        for (final answer in ['1. Yes', '2. No']) {
          expect(find.text(answer), findsNothing);
        }
        await tester.tap(find.text('Answer in terminal'));
        expect(card.chat.page.inTerminal, 1);
        expect(card.chat.page.pressed, isEmpty);
        await card.chat.close();
      }
    });
  }

  testWidgets('a whole one says nothing of it', (tester) async {
    final card = await _asked(tester, questionOf('rm one', yesNo, true, true));
    expect(find.textContaining('Not the whole'), findsNothing);
    await card.chat.close();
  });

  testWidgets('a long answer is on its button to its end, and sends its key', (
    tester,
  ) async {
    const long =
        "Yes, and don't ask again for commands that start with `flutter build ios --release` (p)";
    final card = await _asked(
      tester,
      questionOf('flutter build ios --release', ['Yes', long, 'No']),
      phone: smallestPhone,
    );
    final words = tester.renderObject<RenderParagraph>(
      find.descendant(
        of: find.text('2. $long'),
        matching: find.byType(RichText),
      ),
    );
    expect(words.didExceedMaxLines, isFalse);
    expect(words.overflow, TextOverflow.clip);
    expect(words.size.height, greaterThan(30));
    expect(
      tester.getRect(find.text('2. $long')).width,
      lessThan(smallestPhone.size.width),
    );
    await card.tapAnswer('2. $long');
    expect(card.chat.page.pressed, ['2']);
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
