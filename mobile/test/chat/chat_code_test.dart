import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/touch_target.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import 'chat_fixture.dart';

final _asked = chatEvent('user_message', {'content': 'Build it'});

/// Wider than any phone.
final _long = 'final rows = ${'_rowsOf(items) + ' * 12}1;';

String _fenced(String code, [String language = '']) =>
    '```$language\n$code\n```';

final _wrap = find.byIcon(LucideIcons.textWrap);
final _copy = find.byIcon(LucideIcons.copy);
final _copied = find.byIcon(LucideIcons.check);

/// The words of a block, all of it.
Finder _code(String code) => find.byWidgetPredicate(
  (widget) => widget is EditableText && widget.controller.text == code,
);

final _sideways = find.byWidgetPredicate(
  (widget) =>
      widget is SingleChildScrollView &&
      widget.scrollDirection == Axis.horizontal,
);

/// Of each block of [code], the topmost first, whether its lines are broken at its edge.
List<bool> _wrapped(WidgetTester tester, String code) => [
  for (var i = 0; i < _code(code).evaluate().length; i++)
    find
        .ancestor(of: _code(code).at(i), matching: _sideways)
        .evaluate()
        .isEmpty,
];

Future<void> _tap(WidgetTester tester, Finder what) async {
  await tester.tap(what);
  await tester.pump();
}

/// What is put on the clipboard, the newest last.
List<String> _clipboard(WidgetTester tester) {
  final copied = <String>[];
  final messenger = tester.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method == 'Clipboard.setData') {
      copied.add((call.arguments as Map)['text'] as String);
    }
    return null;
  });
  addTearDown(
    () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
  );
  return copied;
}

/// Code in an answer: its language, wrap and copy over it, as somebody taps on them.
void main() {
  // The test font's letters are as wide as they are high: no language would fit beside the buttons in large text.
  setUpAll(loadRealFonts);

  for (final brightness in Brightness.values) {
    group('on ${brightness.name},', () {
      setUp(() => setLook(brightness));
      Future<OpenChat> open(
        WidgetTester tester,
        String text, {
        bool streamsText = false,
        Phone phone = largePhone,
        double textScale = 1,
      }) => openChat(
        tester,
        events: [_asked, answer(text)],
        streamsText: streamsText,
        phone: phone,
        textScale: textScale,
        brightness: brightness,
      );

      testWidgets('says the language, or Code', (tester) async {
        final chat = await open(
          tester,
          '${_fenced('final a = 1;', 'dart')}\n\n'
          '${_fenced('bare')}\n\n'
          'Then:\n\n    indented',
        );
        final language = find.text('dart');
        expect(language, findsOneWidget);
        expect(find.text('Code'), findsNWidgets(2));
        expect(_wrap, findsNWidgets(3));
        expect(_copy, findsNWidgets(3));
        final style = tester.widget<Text>(language).style!;
        expect(style.color, AppPalette.textSecondary);
        expect(style.fontSize, AppType.captionSize);
        await expectReadable(tester, language);
        await expectReadable(tester, find.text('Code'));
        // Over the code, from its left edge; the buttons at the right.
        final code = tester.getRect(_code('final a = 1;'));
        expect(tester.getRect(language).left, code.left);
        expect(tester.getRect(language).bottom, lessThan(code.top));
        expect(
          tester.getRect(_wrap.first).left,
          lessThan(tester.getRect(_copy.first).left),
        );
        expect(tester.getRect(_copy.first).right, greaterThan(380));
        await chat.close();
      });

      testWidgets('copy gives the code alone', (tester) async {
        final copied = _clipboard(tester);
        const code =
            'final a = <int>[1];\n\n\tif (a.first < 2 && b) {\n'
            '    print("&amp; **a**"); \n  }\n';
        final chat = await open(
          tester,
          'Here:\n\n${_fenced(code, 'dart')}\n\nThat is all.',
        );
        tester.takeAnnouncements();
        await _tap(tester, _copy);
        expect(copied, [code]);
        expect(_copied, findsOneWidget);
        expect(_copy, findsNothing);
        expect(tester.takeAnnouncements().single.message, 'Copied');
        await tester.pump(const Duration(milliseconds: 1900));
        expect(_copied, findsOneWidget);

        // Again, and the two seconds begin again.
        await _tap(tester, _copied);
        expect(copied, [code, code]);
        await tester.pump(const Duration(milliseconds: 1900));
        expect(_copied, findsOneWidget);
        await tester.pump(const Duration(milliseconds: 100));
        expect(_copied, findsNothing);
        expect(_copy, findsOneWidget);

        // Away before the two seconds are over.
        await _tap(tester, _copy);
        await chat.close();
      });

      testWidgets('wrap breaks its lines and stays', (tester) async {
        final copied = _clipboard(tester);
        final chat = await open(tester, _fenced('$_long\nlast'));
        final code = _code('$_long\nlast');
        final scroll = find.ancestor(of: code, matching: _sideways);
        final height = tester.getSize(code).height;
        expect(scroll, findsOneWidget);
        expect(tester.getSize(code).width, greaterThan(430));

        await _tap(tester, _wrap);
        expect(scroll, findsNothing);
        expect(tester.getRect(code).right, lessThan(430 - 16));
        expect(tester.getSize(code).height, greaterThan(2 * height));
        await _tap(tester, _copy);
        expect(copied, ['$_long\nlast']);

        // An answer after it, and the row out of sight and back.
        chat.hear(lineRows(60, 'new'));
        await frames(tester);
        await chat.down();
        expect(code, findsNothing);
        await chat.up(3600);
        expect(code, findsOneWidget);
        expect(scroll, findsNothing);

        await _tap(tester, _wrap);
        expect(scroll, findsOneWidget);
        expect(tester.getSize(code).height, height);
        await chat.close();
      });

      testWidgets('the code stands right under the head, wrapped or not', (
        tester,
      ) async {
        final chat = await open(tester, _fenced(_long, 'dart'));
        // As high as the head, for the finger: its room is over the code already.
        final head = find.ancestor(
          of: _wrap,
          matching: find.byType(InkResponse),
        );
        double gap() =>
            tester.getRect(_code(_long)).top - tester.getRect(head).bottom;
        expect(_wrapped(tester, _long), [false]);
        expect(gap(), 0);
        await _tap(tester, _wrap);
        expect(_wrapped(tester, _long), [true]);
        expect(gap(), 0);
        await chat.close();
      });

      testWidgets('the wrap mark is stronger while its block is wrapped', (
        tester,
      ) async {
        // Too short to break: the mark alone tells that the tap did something.
        final block = _fenced('short');
        final chat = await open(tester, '$block\n\nAnd:\n\n$block');
        List<Color?> marks() => [
          for (final mark in tester.widgetList<Icon>(_wrap)) mark.color,
        ];
        final off = AppPalette.textSecondary, on = AppPalette.textPrimary;
        expect(marks(), [off, off]);
        await _tap(tester, _wrap.first);
        expect(marks(), [on, off]);
        await _tap(tester, _wrap.first);
        expect(marks(), [off, off]);
        await chat.close();
      });

      testWidgets('two equal blocks: one wraps, the other does not, also as '
          'the answer grows', (tester) async {
        final block = _fenced(_long);
        final chat = await open(
          tester,
          '$block\n\nOr again:\n\n$block',
          streamsText: true,
        );
        await _tap(tester, _wrap.last);
        expect(_wrapped(tester, _long), [false, true]);
        for (final piece in [
          '\n\nAnd',
          ' once',
          ' more:\n\n``',
          '`\n',
          _long,
          '\n```',
          '\n\nDone.',
        ]) {
          chat.hear([answer(piece)]);
          await tester.pump();
          expect(_wrapped(tester, _long).take(2), [false, true]);
        }
        expect(_wrapped(tester, _long), [false, true, false]);
        await _tap(tester, _wrap.first);
        await _tap(tester, _wrap.at(1));
        expect(_wrapped(tester, _long), [true, false, false]);
        await chat.close();
      });

      testWidgets('in a list and in a quote', (tester) async {
        final copied = _clipboard(tester);
        final chat = await open(
          tester,
          '- a point\n\n'
          '  ${_fenced('in a list\n  $_long', 'sh').replaceAll('\n', '\n  ')}\n'
          '- another\n\n'
          '> quoted\n>\n'
          '> ${_fenced('in a quote', 'text').replaceAll('\n', '\n> ')}',
        );
        expect(find.text('sh'), findsOneWidget);
        expect(find.text('text'), findsOneWidget);
        await _tap(tester, _copy.first);
        await _tap(tester, _copy.last);
        expect(copied, ['in a list\n  $_long', 'in a quote']);
        await _tap(tester, _wrap.first);
        expect(_wrapped(tester, 'in a list\n  $_long'), [true]);
        expect(_wrapped(tester, 'in a quote'), [false]);
        expect(tester.takeException(), isNull);
        await chat.close();
      });

      testWidgets('one ground', (tester) async {
        final chat = await open(
          tester,
          'Call `build` here.\n\n${_fenced('one\ntwo')}',
        );
        final code = tester.widget<EditableText>(_code('one\ntwo'));
        final ground = AppSurface.wellFill;
        final span = code.controller.buildTextSpan(
          context: tester.element(_code('one\ntwo')),
          withComposing: false,
        );
        final grounds = <Color?>[code.style.backgroundColor];
        span.visitChildren((each) {
          grounds.add(each.style?.backgroundColor);
          return true;
        });
        expect(grounds.nonNulls, isEmpty);
        expect(code.style.fontFamily, AppFont.mono);
        expect(
          find.ancestor(
            of: _code('one\ntwo'),
            matching: find.byWidgetPredicate(
              (widget) =>
                  widget is DecoratedBox &&
                  widget.decoration ==
                      BoxDecoration(
                        color: ground,
                        borderRadius: BorderRadius.circular(8),
                      ),
            ),
          ),
          findsOneWidget,
        );
        // Its lines are as high as an answer's words let them be, whatever letters are in them.
        expect(
          tester.getSize(_code('one\ntwo')).height,
          moreOrLessEquals(2 * 1.45 * AppType.monoSize, epsilon: 1),
        );
        await expectReadable(tester, _code('one\ntwo'));

        final said = tester.widget<EditableText>(_code('Call build here.'));
        Color? inSentence;
        said.controller
            .buildTextSpan(
              context: tester.element(_code('Call build here.')),
              withComposing: false,
            )
            .visitChildren((each) {
              if (each case TextSpan(text: 'build')) {
                inSentence = each.style?.backgroundColor;
              }
              return true;
            });
        expect(inSentence, ground);
        await chat.close();
      });

      testWidgets('each button is 44 points, and in large text nothing '
          'overflows on the smallest phone', (tester) async {
        final chat = await open(
          tester,
          '- a point\n\n'
          '  ${_fenced(_long, 'mobile/lib/chat/chat_transcript.dart').replaceAll('\n', '\n  ')}',
          phone: smallestPhone,
          textScale: 2,
        );
        final language = tester.getRect(
          find.text('mobile/lib/chat/chat_transcript.dart'),
        );
        expect(language.right, lessThanOrEqualTo(tester.getRect(_wrap).left));
        for (final button in ['Wrap', 'Copy']) {
          expect(
            tester.getSemantics(find.bySemanticsLabel(button)).rect.size,
            const Size.square(minTouchTarget),
          );
        }
        // At the corner of its room.
        final corner = tester.getCenter(_wrap) - const Offset(21, 21);
        await tester.tapAt(corner);
        await tester.pump();
        expect(_wrapped(tester, _long), [true]);
        expect(tester.takeException(), isNull);
        await chat.close();
      });
    });
  }

  testWidgets('two equal blocks: one stays wrapped as the look changes, in the '
      'frame the answer grows too', (tester) async {
    setPhone(tester, largePhone);
    final block = _fenced(_long);
    final conversation = ChatConversation(
      read: (_) async => (
        events: [_asked, answer('$block\n\nOr again:\n\n$block')],
        hasMore: false,
        oldestCursor: null,
      ),
      streamsText: true,
    );
    await conversation.open();
    final look = lookStore(themeLight);
    await tester.pumpWidget(lookApp(look, ChatPage(conversation)));
    await frames(tester);
    await _tap(tester, _wrap.first);
    expect(_wrapped(tester, _long), [true, false]);

    for (final prefs in [themeDark, themeLight, themeDark]) {
      look.value = prefs;
      conversation.ingest('text_delta', {'content': '\n\nAnd on.'});
      await tester.pump();
      expect(_wrapped(tester, _long), [true, false]);
      await frames(tester);
      expect(_wrapped(tester, _long), [true, false]);
    }
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a wrapped block that is not there once the page is read again '
      'does no harm', (tester) async {
    final events = [_asked, answer('Here:\n\n${_fenced(_long)}')];
    final chat = await openChat(tester, events: events);
    await _tap(tester, _wrap);
    events
      ..clear()
      ..addAll([_asked, answer('Here: nothing.')]);
    await chat.conversation.readAgain();
    await frames(tester);
    expect(_wrap, findsNothing);
    expect(tester.takeException(), isNull);
    await chat.close();
  });

  for (final (named, text) in [
    ('once', 'Use the flag[^1].'),
    ('twice', 'Use the flag[^1], and here[^1].'),
  ]) {
    testWidgets('an answer with a footnote that ends in code can be read, '
        'the footnote named $named', (tester) async {
      final copied = _clipboard(tester);
      final chat = await openChat(
        tester,
        events: [
          _asked,
          answer('The answer before.'),
          _asked,
          answer('$text\n\n[^1]: As in:\n\n    ```sh\n    make it\n    ```'),
          _asked,
          answer('The answer after.'),
        ],
      );
      expect(tester.takeException(), isNull);
      expect(find.textContaining('Use the flag'), findsOneWidget);
      expect(find.textContaining('As in:'), findsOneWidget);
      expect(_code('The answer before.').hitTestable(), findsOneWidget);
      expect(_code('The answer after.').hitTestable(), findsOneWidget);
      expect(find.text('sh'), findsOneWidget);
      await _tap(tester, _copy);
      expect(copied, ['make it']);
      await chat.close();
    });
  }

  testWidgets('an answer that grows leaves the code of another as it was', (
    tester,
  ) async {
    final chat = await openChat(
      tester,
      events: [_asked, answer(_fenced('done')), _asked, answer('Next')],
      streamsText: true,
    );
    final was = tester.widget(_code('done'));
    chat.hear([answer(', and on.')]);
    await tester.pump();
    expect(_code('Next, and on.'), findsOneWidget);
    expect(tester.widget(_code('done')), same(was));
    await chat.close();
  });

  final lines = '$_long\n' * 5;
  Future<void> movesTheChat(OpenChat chat) async {
    final code = chat.tester.getTopLeft(_code(lines)), was = chat.offset;
    await chat.tester.dragFrom(Offset(200, code.dy + 20), const Offset(0, 120));
    await frames(chat.tester);
    expect(chat.offset, greaterThan(was + 90));
  }

  // On an iPhone: on Android Flutter's selectable text takes a finger that moves sideways on the words.
  testWidgets('a finger that moves sideways on code moves the code, and up or '
      'down the chat', (tester) async {
    final chat = await openChat(
      tester,
      events: [...chatRows(30), answer(_fenced(lines))],
    );
    await tester.dragFrom(
      tester.getTopLeft(_code(lines)) + const Offset(300, 20),
      const Offset(-200, 0),
    );
    await frames(tester);
    expect(tester.getTopLeft(_code(lines)).dx, lessThan(-100));
    expect(chat.offset, 0);
    await movesTheChat(chat);
    await chat.close();
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('a finger that moves up or down on wrapped code moves the chat', (
    tester,
  ) async {
    final chat = await openChat(
      tester,
      events: [...chatRows(30), answer(_fenced(lines))],
    );
    await _tap(tester, _wrap.last);
    await movesTheChat(chat);
    await chat.close();
  }, variant: phoneSystems);

  testWidgets('a screen reader hears each button and whether wrap is on, and '
      'its tap is told', (tester) async {
    final semantics = tester.ensureSemantics();
    final copied = _clipboard(tester);
    setPhone(tester, largePhone);
    final conversation = ChatConversation(
      read: (_) async => (
        events: [_asked, answer(_fenced(_long))],
        hasMore: false,
        oldestCursor: null,
      ),
    );
    await conversation.open();
    // It closes the keyboard by it: no finger tells the page of this tap.
    var touched = 0;
    await tester.pumpWidget(
      phoneApp(
        ChatTranscriptView(
          conversation: conversation,
          onTouched: () => touched++,
        ),
      ),
    );
    await frames(tester);
    void wraps({required bool on}) => expect(
      tester.getSemantics(find.bySemanticsLabel('Wrap')),
      isSemantics(
        label: 'Wrap',
        isButton: true,
        hasTapAction: true,
        hasToggledState: true,
        isToggled: on,
      ),
    );

    wraps(on: false);
    tester.semantics.tap(find.semantics.byLabel('Wrap'));
    await tester.pump();
    wraps(on: true);
    expect(_wrapped(tester, _long), [true]);
    expect(touched, 1);

    expect(
      tester.getSemantics(find.bySemanticsLabel('Copy')),
      isSemantics(label: 'Copy', isButton: true, hasTapAction: true),
    );
    tester.semantics.tap(find.semantics.byLabel('Copy'));
    await tester.pump();
    expect(copied, [_long]);
    expect(touched, 2);
    semantics.dispose();
    await tester.pumpWidget(const SizedBox());
  });
}
