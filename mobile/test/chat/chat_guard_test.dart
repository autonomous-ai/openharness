import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_guard.dart';
import 'package:harness_mobile/chat/chat_place.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:markdown/markdown.dart' as md;

import '../phone_edge/edge_fixture.dart';
import 'chat_fixture.dart';

/// Markdown that fails at a word: as it is read, as a part of the answer is built, or as one is laid out. And at a
/// table cut in the middle of a row, as it is read.
MarkdownBody _failing(MarkdownBody answer) => MarkdownBody(
  data: answer.data,
  selectable: answer.selectable,
  softLineBreak: answer.softLineBreak,
  extensionSet: answer.extensionSet,
  styleSheet: answer.styleSheet,
  imageBuilder: answer.imageBuilder,
  onTapLink: answer.onTapLink,
  blockSyntaxes: [...?answer.blockSyntaxes, const _WholeTable()],
  inlineSyntaxes: [_Words()],
  builders: {'pre': _Code(answer.builders['pre']!), 'part': _Part()},
);

/// The code's own builder and its frame, made to fail at a word of the code.
class _Code extends MarkdownElementBuilder {
  _Code(this.own);

  final MarkdownElementBuilder own;

  @override
  void visitElementBefore(md.Element element) =>
      own.visitElementBefore(element);

  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final code = element.children!.single as md.Element;
    final word = _ways.keys.where(code.textContent.contains).firstOrNull;
    // Too short for the language the builder cuts out of it.
    if (word == 'unreadable') code.attributes['class'] = 'sh';
    final frame = own.visitElementAfterWithContext(
      context,
      element,
      preferredStyle,
      parentStyle,
    )!;
    return switch (word) {
      null => frame,
      'unbuildable' => Column(children: [frame, const _Unbuildable()]),
      // Its head can't be laid out with no end to its width.
      'undrawable' => UnconstrainedBox(child: frame),
      _ => SizedBox(
        height: 100,
        child: Stack(children: [frame, const _Unbuildable()]),
      ),
    };
  }
}

/// What it throws quotes the answer, as a parser's own errors can.
class _Unread implements Exception {
  _Unread(this.words);

  final String words;

  @override
  String toString() => 'cannot read "$words"';
}

class _Words extends md.InlineSyntax {
  _Words()
    : super('unreadable|unbuildable|undrawable|unframed|pressable|explained');

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    if (match[0] == 'unreadable') throw _Unread(parser.source);
    parser.addNode(md.Element.text('part', match[0]!));
    return true;
  }
}

class _WholeTable extends md.TableSyntax {
  const _WholeTable();

  @override
  md.Node? parse(md.BlockParser parser) {
    final last = parser.lines
        .skipWhile((line) => line != parser.current)
        .map((line) => line.content)
        .takeWhile((line) => line.isNotEmpty)
        .last;
    if (!last.endsWith('|')) throw _Unread(last);
    return super.parse(parser);
  }
}

class _Part extends MarkdownElementBuilder {
  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) => switch (element.textContent) {
    'unbuildable' => const _Unbuildable(),
    'undrawable' => const _Undrawable(),
    'pressable' => const _Pressable(),
    'explained' => const Tooltip(
      message: 'What it is',
      child: ColoredBox(
        color: Colors.red,
        child: SizedBox.square(dimension: 40),
      ),
    ),
    _ => const SizedBox(width: 200, height: 40, child: _Unbuildable()),
  };
}

class _Unbuildable extends StatelessWidget {
  const _Unbuildable();

  @override
  Widget build(BuildContext context) => throw _Unread('unbuildable');
}

class _Undrawable extends LeafRenderObjectWidget {
  const _Undrawable();

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderUndrawable();
}

class _RenderUndrawable extends RenderBox {
  @override
  void performLayout() => throw _Unread('undrawable');
}

/// A button of a set size that has another icon once pressed. Only what is in it is laid out again.
class _Pressable extends StatefulWidget {
  const _Pressable();

  @override
  State<_Pressable> createState() => _PressableState();
}

class _PressableState extends State<_Pressable> {
  var _pressed = false;

  @override
  Widget build(BuildContext context) => GestureDetector(
    onTap: () => setState(() => _pressed = true),
    child: SizedBox.square(
      dimension: 40,
      child: Center(
        child: _pressed
            ? const Icon(Icons.check)
            : const ColoredBox(
                color: Colors.red,
                child: SizedBox.square(dimension: 20),
              ),
      ),
    ),
  );
}

class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('${level.name} $category $message $error $stackTrace');
}

Map<String, dynamic> _asked(String text) =>
    chatEvent('user_message', {'content': text});

/// Every way an answer fails, by the word that does it.
const _ways = {
  'unreadable': 'as it is read',
  'unbuildable': 'as a part of it is built',
  'undrawable': 'as a part of it is laid out',
  'unframed': 'as a part of it is built in a frame of a set height',
};

const _table = '| a head | b head |\n|---|---|\n| a cell | b cell |';

/// All that Markdown draws in a chat.
const _everything =
    '## A heading of it\n\n'
    'Some **bold** words and `some code`\n\n'
    '[a link to it](https://example.com)\n\n'
    '> some quoted words\n\n'
    '1. one\n2. two\n   - a point of it\n\n'
    '- [ ] to do\n\n'
    '```\nsome code of its own\n```\n\n'
    '![a picture](https://example.com/a.png)\n\n'
    '$_table\n\n'
    '---';

void main() {
  late _Log log;

  setUp(() {
    final before = appLog;
    appLog = log = _Log();
    answerReaderInTest = _failing;
    addTearDown(() {
      appLog = before;
      answerReaderInTest = null;
    });
  });

  /// The answer that says [words] is plain: the words as they are written, and no error in its place.
  void expectPlain(OpenChat chat, String words) {
    expect(chat.inSight, contains(words));
    expect(find.byType(ErrorWidget), findsNothing);
  }

  /// Nothing but the chat's guard caught the failure of an answer read, and Flutter told of any other itself.
  void expectTold(WidgetTester tester, String word) =>
      expect(tester.takeException(), word == 'unreadable' ? isNull : isNotNull);

  for (final MapEntry(key: word, value: way) in _ways.entries) {
    group('an answer that fails $way', () {
      final words = 'Some **words** and $word ones';

      testWidgets('is shown plain, between the messages around it', (
        tester,
      ) async {
        final chat = await openChat(
          tester,
          events: [_asked('before it'), answer(words), _asked('after it')],
        );
        expectTold(tester, word);
        expectPlain(chat, words);
        expect(chat.inSight, contains('before it'));
        expect(chat.inSight, contains('after it'));
      });

      testWidgets('leaves the answers beside it in Markdown, and the chat '
          'scrolls past it', (tester) async {
        final chat = await openChat(
          tester,
          events: [
            ...chatRows(30),
            answer('A **fine** one'),
            answer(words),
            answer('Another **fine** one'),
            answer('One more, $words'),
            _asked('after them'),
          ],
        );
        expectTold(tester, word);
        expectPlain(chat, words);
        expectPlain(chat, 'One more, $words');
        expect(chat.inSight, contains('A fine one'));
        expect(chat.inSight, contains('Another fine one'));

        await chat.up(1500);
        expect(chat.inSight, isNot(contains(words)));
        expect(chat.inSight, isNotEmpty);
        await chat.down();
        expectPlain(chat, words);
        expect(tester.takeException(), isNull);
      });

      testWidgets('is one line in the log, with no word of it', (tester) async {
        final chat = await openChat(
          tester,
          streamsText: true,
          events: [...chatRows(30), _asked('go on'), answer(words)],
        );
        await chat.conversation.readNewest();
        await frames(tester);
        chat.hear([answer(' and more')]);
        await frames(tester);
        await chat.up(3000);
        await chat.down();
        expectTold(tester, word);
        expect(log.lines, hasLength(1));
        expect(
          log.lines.single,
          startsWith(
            'warn chat an answer is shown plain: '
            '${word == 'unreadable' ? '_Unread at package:markdown/src/' : 'a part of it was not drawn'}',
          ),
        );
        for (final said in ['words', 'ones', 'more', 'read "', word]) {
          expect(log.lines.single, isNot(contains(said)));
        }

        // Another one is a line of its own.
        chat.hear([_asked('and again'), answer(words)]);
        await frames(tester);
        expectTold(tester, word);
        expect(log.lines, hasLength(2));
      });

      testWidgets('can be read as the look changes, selected and heard', (
        tester,
      ) async {
        setPhone(tester, largePhone);
        final conversation = ChatConversation(
          read: (_) async => (
            events: [
              _asked('before it'),
              chatEvent('text_delta', {
                'content': 'On the way, $words',
                'commentary': true,
              }),
              _asked('between'),
              answer(words),
            ],
            hasMore: false,
            oldestCursor: null,
          ),
        );
        await conversation.open();
        final look = lookStore(themeLight);
        await tester.pumpWidget(lookApp(look, ChatPage(conversation)));
        await frames(tester);
        expectTold(tester, word);
        final chat = OpenChat(tester, conversation), plain = find.text(words);
        EditableText drawn(String words) =>
            tester.widget(find.text(words).first);
        final light = drawn(words).style;
        await expectReadable(tester, wordsIn(chat.list));

        look.value = themeDark;
        await frames(tester);
        expectPlain(chat, words);
        final dark = drawn(words).style;
        expect(dark.color, AppPalette.textPrimary);
        expect(dark.color, isNot(light.color));
        expect(dark.height, 1.45);
        expect(
          drawn('On the way, $words').style.color,
          AppPalette.textSecondary,
        );
        await expectReadable(tester, wordsIn(chat.list));

        expect(find.semantics.byValue(words), findsOne);
        await tester.longPressAt(tester.getTopLeft(plain) + const Offset(9, 9));
        await tester.pump();
        // Built again, as each word of another answer does: they stay selected.
        look.value = themeLight;
        await frames(tester);
        expect(
          tester
              .state<EditableTextState>(plain)
              .textEditingValue
              .selection
              .isCollapsed,
          isFalse,
        );
      });

      // The phone's pager holds an agent's chat on two pages when there are only two agents.
      testWidgets('is shown plain on both of two pages with its chat', (
        tester,
      ) async {
        setPhone(tester, largePhone);
        final conversation = ChatConversation(
          read: (_) async => (
            events: [answer('Some **words**')],
            hasMore: false,
            oldestCursor: null,
          ),
          streamsText: true,
        );
        await conversation.open();
        await tester.pumpWidget(
          phoneApp(
            Column(
              children: [
                for (var i = 0; i < 2; i++)
                  Expanded(child: ChatPage(conversation)),
              ],
            ),
          ),
        );
        conversation.ingest('text_delta', {'content': ' and $word ones'});
        await frames(tester);
        expectTold(tester, word);
        expect(find.text(words).hitTestable(), findsNWidgets(2));
        expect(log.lines, hasLength(1));
      });

      testWidgets('is read to its last word when it is very long', (
        tester,
      ) async {
        final long = '$word ${paragraphs('long', 300)}'.trim();
        final chat = await openChat(
          tester,
          events: [_asked('before it'), answer(long), _asked('after it')],
        );
        expectTold(tester, word);
        expect(chat.inSight, contains('after it'));
        expect(chat.lines, contains(long));
        for (var was = -1.0; chat.offset != was;) {
          was = chat.offset;
          await tester.drag(chat.list, const Offset(0, 4000));
          await frames(tester);
        }
        expect(chat.inSight, contains('before it'));
        expect(chat.offset, lessThan(100000));
      });
    });
  }

  testWidgets('a live answer that cannot be read is plain in the frame it '
      'comes in, and Markdown again in the one that mends it', (tester) async {
    final chat = await openChat(
      tester,
      streamsText: true,
      events: [_asked('before it')],
    );
    chat.hear([answer('Some **words**')]);
    await tester.pump();
    expect(chat.inSight, contains('Some words'));

    chat.hear([answer('\n\n$_table\n| c')]);
    await tester.pump();
    expect(tester.takeException(), isNull);
    expectPlain(chat, 'Some **words**\n\n$_table\n| c');
    expect(chat.inSight, contains('before it'));

    chat.hear([answer(' cell | d cell |')]);
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(chat.inSight, contains('Some words'));
    expect(chat.inSight, contains('d cell'));
    expect(find.byType(Table), findsOneWidget);

    // It fails the other way too, and the log has said it.
    chat.hear([answer('\n\nAn unbuildable end')]);
    await frames(tester);
    expectTold(tester, 'unbuildable');
    expect(chat.lines.keys, contains(endsWith('An unbuildable end')));
    expect(log.lines, hasLength(1));
  });

  for (final word in ['unbuildable', 'undrawable', 'unframed']) {
    testWidgets('a live answer with an $word part takes no more room in that '
        'frame, though it grows in it, is plain in the next, and stays plain', (
      tester,
    ) async {
      final chat = await openChat(
        tester,
        streamsText: true,
        events: chatRows(30),
      );
      chat.hear([_asked('before it'), answer('First\n\nSome **words**')]);
      await tester.pump();
      final before = chat.inSight['before it']!;

      final told = await collectErrors(() async {
        chat.hear([answer(' and $word ones\n\nAnd on')]);
        await tester.pump();
      });
      expect(chat.inSight['before it'], before);
      // Nothing more fails for it in that frame: what failed is not drawn, touched or heard.
      expect(told, isNotEmpty);
      expect(told, everyElement(matches('cannot read|was not laid out')));
      final failed = find.byType(ChatGuard).first;
      expect(failed, paintsNothing);
      await tester.tapAt(
        tester.getRect(failed).bottomLeft + const Offset(20, -20),
      );

      var said = 'First\n\nSome **words** and $word ones\n\nAnd on';
      await tester.pump();
      expectPlain(chat, said);
      expect(chat.inSight, contains('before it'));

      for (final more in [' and', ' more', '\n\n$_table']) {
        chat.hear([answer(more)]);
        await tester.pump();
        expect(tester.takeException(), isNull);
        expectPlain(chat, said += more);
        expect(chat.offset, 0);
      }
    });
  }

  testWidgets('an answer that fails in the frame the chat goes far up from it '
      'is plain when the chat is back', (tester) async {
    final chat = await openChat(
      tester,
      streamsText: true,
      events: [...chatRows(60), _asked('before it'), answer('Some **words**')],
    );
    final told = await collectErrors(() async {
      chat.hear([answer(' and unbuildable ones')]);
      chat.position.jumpTo(3000);
      await frames(tester);
      expect(find.byType(ChatGuard), findsWidgets);
      expect(chat.lines, isNot(contains('before it')));
      chat.position.jumpTo(0);
      await frames(tester);
    });
    expect(told, everyElement(contains('cannot read')));
    expectPlain(chat, 'Some **words** and unbuildable ones');
    expect(log.lines, hasLength(1));
  });

  for (final MapEntry(key: word, value: way) in _ways.entries) {
    group('an answer that fails $way in the frame it comes in', () {
      final bad = 'Some $word words\n\n${paragraphs('bad', 2)}'.trim();

      testWidgets('at the end of an older page moves nothing that is read '
          'under it', (tester) async {
        setPhone(tester, largePhone);
        final older = Completer<void>();
        final conversation = ChatConversation(
          read: (before) async {
            if (before != null) await older.future;
            return (
              events: before == null
                  ? chatRows(12)
                  : [...chatRows(30, 'old'), answer(bad)],
              hasMore: before == null,
              oldestCursor: before == null ? 'older' : null,
            );
          },
        );
        await conversation.open();
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        await frames(tester);
        final chat = OpenChat(tester, conversation);
        // Near enough to the top for the older rows to come in sight.
        await chat.up(chat.position.maxScrollExtent - 40);
        expect(conversation.loadingOlder, isTrue);
        final was = chat.inSight;
        expect(was, contains('r0 asks for the next one'));

        older.complete();
        await tester.idle();
        expect(conversation.items.first.text, startsWith('old0'));
        for (var i = 0; i < 4; i++) {
          await tester.pump();
          chat.still(was);
        }
        expectTold(tester, word);
        expect(chat.lines, contains(bad));
        await chat.close();
      }, variant: phoneSystems);

      testWidgets('between two others leaves them where they are as the chat '
          'opens', (tester) async {
        setPhone(tester, largePhone);
        final conversation = ChatConversation(
          read: (_) async => (
            events: [
              ...chatRows(30),
              _asked('before it'),
              answer(bad),
              _asked('after it'),
            ],
            hasMore: false,
            oldestCursor: null,
          ),
        );
        await conversation.open();
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        final chat = OpenChat(tester, conversation);
        final was = {
          for (final words in ['before it', 'after it'])
            words: chat.inSight[words]!,
        };
        for (var i = 0; i < 4; i++) {
          await tester.pump();
          chat.still(was);
        }
        expectTold(tester, word);
        expectPlain(chat, bad);
        await chat.close();
      }, variant: phoneSystems);
    });
  }

  testWidgets('a button pressed in a live answer as its next words come leaves '
      'it in Markdown', (tester) async {
    final chat = await openChat(
      tester,
      streamsText: true,
      events: [_asked('before it'), answer('A **fine** one\n\npressable')],
    );
    final row = find.byType(ChatGuard).first, was = tester.getSize(row);

    await tester.tap(find.byType(_Pressable));
    chat.hear([answer('\n\nAnd on')]);
    await tester.pump();
    // Drawn in that frame too.
    expect(row, isNot(paintsNothing));
    expect(find.byIcon(Icons.check).hitTestable(), findsOneWidget);

    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(chat.inSight, contains('A fine one'));
    expect(chat.inSight, contains('And on'));
    expect(tester.getSize(row).height, greaterThan(was.height));
    expect(tester.binding.hasScheduledFrame, isFalse);
    expect(log.lines, isEmpty);
  });

  group('a live answer cut anywhere in a table', () {
    const whole = 'Some **words**\n\n$_table\n| c cell | d cell |\n\nThe end.';

    testWidgets('never blinks, and the chat stays at its end', (tester) async {
      final chat = await openChat(
        tester,
        streamsText: true,
        events: [...chatRows(30), _asked('before it')],
      );
      var plain = 0;
      for (var at = 0; at < whole.length; at += 3) {
        final end = (at + 3).clamp(0, whole.length);
        chat.hear([answer(whole.substring(at, end))]);
        await tester.pump();
        expect(tester.takeException(), isNull);
        expect(find.byType(ErrorWidget), findsNothing);
        expect(chat.offset, 0);
        expect(chat.inSight, contains('before it'));
        expect(chat.inSight.keys, contains(startsWith('Som')));
        final said = whole.substring(0, end).trim();
        if (said.contains('|---|---|') && chat.inSight.containsKey(said)) {
          plain++;
        }
      }
      expect(plain, greaterThan(5));
      expect(find.byType(Table), findsOneWidget);
      expect(chat.inSight, contains('The end.'));
      expect(log.lines, hasLength(1));
    });

    testWidgets('moves nothing further up', (tester) async {
      final chat = await openChat(
        tester,
        streamsText: true,
        events: [...chatRows(60), _asked('before it')],
      );
      await chat.up(900);
      final was = chat.inSight;
      for (var at = 0; at < whole.length; at += 3) {
        chat.hear([
          answer(whole.substring(at, (at + 3).clamp(0, whole.length))),
        ]);
        await tester.pump();
        expect(tester.takeException(), isNull);
        chat.still(was);
      }
    });
  });

  group('an answer with code', () {
    final wrap = find.byIcon(LucideIcons.textWrap);
    final copy = find.byIcon(LucideIcons.copy);
    final copied = find.byIcon(LucideIcons.check);
    final long = 'final rows = ${'_rowsOf(items) + ' * 12}1;';
    final sideways = find.byWidgetPredicate(
      (widget) =>
          widget is SingleChildScrollView &&
          widget.scrollDirection == Axis.horizontal,
    );
    String fenced(String code) => '```dart\n$code\n```';
    Map<String, dynamic> ran(String name) => chatEvent('tool_start', {
      'id': name,
      'tool': 'Bash',
      'input': {'command': '$name make'},
    });

    for (final MapEntry(key: word, value: way) in _ways.entries) {
      testWidgets('whose code fails $way is plain, once come and while it '
          'comes', (tester) async {
        final words = 'As **in**:\n\n${fenced('$word = 1;')}\n\nAnd on.';
        final chat = await openChat(
          tester,
          streamsText: true,
          events: [_asked('before it'), answer(words), _asked('after it')],
        );
        expectTold(tester, word);
        expectPlain(chat, words);
        expect(chat.inSight, contains('before it'));
        expect(chat.inSight, contains('after it'));
        expect(log.lines, hasLength(1));
        expect(
          log.lines.single,
          contains(
            word == 'unreadable'
                ? 'RangeError at package:harness_mobile/chat/chat_code.dart'
                : 'a part of it was not drawn',
          ),
        );
        expect(log.lines.single, isNot(contains(word)));

        chat.hear([answer('Next:\n\n${fenced('a = 1;')}')]);
        await frames(tester);
        expect(copy, findsOneWidget);
        // Pressed in the frame it goes.
        await tester.tap(copy);
        await tester.tap(wrap);
        chat.hear([answer('\n\n${fenced('$word = 2;')}')]);
        await frames(tester);
        expectTold(tester, word);
        expectPlain(
          chat,
          'Next:\n\n${fenced('a = 1;')}\n\n${fenced('$word = 2;')}',
        );
        expect(chat.inSight, contains('after it'));
        expect(log.lines, hasLength(2));
        await tester.pump(const Duration(seconds: 3));
        expect(tester.takeException(), isNull);
      });
    }

    group(
      'that is fine stays Markdown as its next words come in the frame of',
      () {
        final code = find.text(long);
        for (final MapEntry(key: what, value: does)
            in <
                  String,
                  Future<void> Function(
                    WidgetTester,
                    Future<void> Function([Duration]),
                  )
                >{
                  'Copy, and of its mark going': (tester, comes) async {
                    await tester.tap(copy);
                    await tester.idle();
                    await comes();
                    expect(copied, findsOneWidget);
                    await comes(const Duration(seconds: 2));
                    expect(copy, findsOneWidget);
                  },
                  'Wrap, on and off': (tester, comes) async {
                    await tester.tap(wrap);
                    await comes();
                    expect(sideways, findsNothing);
                    await tester.tap(wrap);
                    await comes();
                    expect(sideways, findsOneWidget);
                  },
                  'a long press on a button': (tester, comes) async {
                    final finger = await tester.startGesture(
                      tester.getCenter(copy),
                    );
                    await comes(const Duration(seconds: 1));
                    await finger.up();
                    await comes();
                  },
                  'a long press that shows a tooltip': (tester, comes) async {
                    final finger = await tester.startGesture(
                      tester.getCenter(find.byType(Tooltip)),
                    );
                    await comes(const Duration(seconds: 1));
                    await comes();
                    expect(find.text('What it is'), findsOneWidget);
                    await finger.up();
                    await comes();
                    await comes(const Duration(seconds: 2));
                    await comes(const Duration(seconds: 1));
                    expect(find.text('What it is'), findsNothing);
                  },
                  'its code moved sideways': (tester, comes) async {
                    final left = tester.getTopLeft(code).dx;
                    final finger = await tester.startGesture(
                      tester.getBottomLeft(code) + const Offset(300, 5),
                    );
                    for (var i = 0; i < 4; i++) {
                      await finger.moveBy(const Offset(-40, 0));
                      await comes(const Duration(milliseconds: 16));
                    }
                    await finger.up();
                    await comes();
                    expect(tester.getTopLeft(code).dx, lessThan(left - 90));
                  },
                  'words selected in it': (tester, comes) async {
                    final finger = await tester.startGesture(
                      tester.getTopLeft(code) + const Offset(100, 5),
                    );
                    await comes(const Duration(seconds: 1));
                    await finger.up();
                    await comes();
                    expect(
                      tester
                          .state<EditableTextState>(code)
                          .textEditingValue
                          .selection
                          .isCollapsed,
                      isFalse,
                    );
                  },
                }
                .entries) {
          testWidgets(what, (tester) async {
            final chat = await openChat(
              tester,
              streamsText: true,
              events: [
                _asked('before it'),
                answer('explained\n\nOne **thing**:\n\n${fenced(long)}\n\nAnd'),
              ],
            );
            final row = find.byType(ChatGuard).first;
            final messenger = tester.binding.defaultBinaryMessenger;
            messenger.setMockMethodCallHandler(
              SystemChannels.platform,
              (_) async => null,
            );
            addTearDown(
              () => messenger.setMockMethodCallHandler(
                SystemChannels.platform,
                null,
              ),
            );
            await does(tester, ([wait = Duration.zero]) async {
              chat.hear([answer(' on')]);
              await tester.pump(wait);
              expect(tester.takeException(), isNull);
              // Drawn in that frame too.
              expect(row, isNot(paintsNothing));
              expect(chat.inSight.keys, contains(endsWith(' on')));
              expect(code, findsOneWidget);
            });
            await frames(tester, count: 20);
            expect(find.byType(MarkdownBody), findsOneWidget);
            expect(log.lines, isEmpty);
            await chat.close();
          }, variant: phoneSystems);
        }
      },
    );

    testWidgets('has the same block wrapped once its next words mend it, and '
        'read again, and what is read further up stays', (tester) async {
      final events = [...chatRows(30), _asked('before it')];
      final chat = await openChat(tester, streamsText: true, events: events);
      List<bool> wrapped() => [
        for (var i = 0; i < find.text(long).evaluate().length; i++)
          find
              .ancestor(of: find.text(long).at(i), matching: sideways)
              .evaluate()
              .isEmpty,
      ];
      var said = '${fenced(long)}\n\nOr:\n\n${fenced(long)}';
      chat.hear([answer(said)]);
      await frames(tester);
      await tester.tap(wrap.at(1));
      await tester.pump();
      expect(wrapped(), [false, true]);

      Future<void> comes(String more) async {
        said += more;
        chat.hear([answer(more)]);
        await frames(tester);
        expect(tester.takeException(), isNull);
      }

      await chat.down();
      await comes('\n\n$_table\n| c');
      expect(chat.lines, contains(said));
      events.add(answer(said));
      await chat.conversation.readNewest();
      await frames(tester);
      expect(chat.lines, contains(said));
      await comes(' cell | d cell |');
      expect(wrapped(), [false, true]);
      expect(chat.offset, 0);

      await chat.up(tester.getSize(find.byType(ChatGuard).first).height - 100);
      // The answer's own lines are one while it is plain.
      final was = chat.inSight
        ..removeWhere((line, _) => said.contains(line.trim()));
      expect(was, contains('before it'));
      for (final more in [
        '\n\n$_table\n| c',
        ' cell | d cell |',
        '\n\nAn unbuildable end',
        ' of it',
      ]) {
        chat.hear([answer(more)]);
        for (var i = 0; i < 3; i++) {
          await tester.pump();
          chat.still(was);
        }
      }
      expectTold(tester, 'unbuildable');
      await chat.close();
    });

    for (final MapEntry(key: word, value: way) in _ways.entries) {
      final bad = 'Some:\n\n${fenced('$word = 1;')}\n\n${paragraphs('bad', 4)}';
      final message = [for (var i = 0; i < 40; i++) 'line $i of mine']
          .join('\n');

      /// An open run, a long message folded and an open command alone in sight, over a live answer.
      Future<(OpenChat, Completer<void>)> open(WidgetTester tester) async {
        final older = Completer<void>();
        final chat = await openChat(
          tester,
          streamsText: true,
          older: [...chatRows(30, 'old'), answer(bad)],
          olderComes: older.future,
          events: [
            _asked(message),
            for (var i = 0; i < 3; i++) ran('run$i'),
            answer('Between them.'),
            ran('alone'),
            _asked('the last asked'),
            answer(paragraphs('live', 2)),
          ],
        );
        await tester.tap(find.text('alone make'));
        await frames(tester);
        return (chat, older);
      }

      for (final where in ['at the end of the last one', 'under', 'over']) {
        for (final (tap, opens) in [
          ('', null),
          (', in the frame of a tap that opens a run', true),
          (', in the frame of a tap that folds one', false),
        ]) {
          testWidgets('that fails $way $where, leaves what is read where it '
              'is$tap', (tester) async {
            final (chat, older) = await open(tester);
            final run = find.text('Ran 3 commands');
            if (opens != true) await tester.tap(run);
            await frames(tester);
            await chat.up(opens == true ? 40 : 120);
            unawaited(chat.conversation.loadOlder());
            await frames(tester);
            final read = [
              message,
              'Show more',
              'Ran 3 commands',
              // A tap moves those under it.
              if (opens == null) ...[
                for (var i = 0; i < 3; i++) 'run$i make',
                'Between them.',
                'alone make',
                'the last asked',
              ],
            ];
            List<double> places() => [
              for (final words in read)
                tester.getTopLeft(find.text(words).first).dy,
            ];
            final was = places();

            if (opens != null) await tester.tap(run);
            switch (where) {
              case 'under':
                chat.hear([_asked('go on'), answer(bad)]);
              case 'over':
                older.complete();
                await tester.idle();
              default:
                chat.hear([answer('\n\n$bad')]);
            }
            for (var i = 0; i < 4; i++) {
              await tester.pump();
              expect(places(), [
                for (final top in was) moreOrLessEquals(top, epsilon: .01),
              ]);
            }
            expectTold(tester, word);
            if (where == 'under') await chat.down();
            expect(chat.lines.keys, contains(endsWith(bad.trim())));
            await chat.close();
          });
        }
      }

      testWidgets('that fails $way has the room under it a drawn one has', (
        tester,
      ) async {
        final next = <String, (List<Map<String, dynamic>>, Finder)>{
          'a message': ([_asked('next')], find.text('next')),
          'a command': ([ran('next')], find.text('next make')),
          'a run': ([ran('a'), ran('b')], find.text('Ran 2 commands')),
          'words on the way': (
            [
              chatEvent('text_delta', {'content': 'next', 'commentary': true}),
            ],
            find.text('next'),
          ),
        };
        for (final MapEntry(key: what, value: (events, words))
            in next.entries) {
          Future<double> room(String said) async {
            final chat = await openChat(
              tester,
              events: [_asked('before it'), answer(said), ...events],
            );
            final drawn = find.byWidgetPredicate(
              (widget) => widget is MarkdownBody && widget.data == said,
            );
            final body = drawn.evaluate().isEmpty ? find.text(said) : drawn;
            final gap = tester.getRect(words).top - tester.getRect(body).bottom;
            await chat.close();
            return gap;
          }

          final under = await room('Fine:\n\n${fenced('a = 1;')}');
          expect(under, greaterThan(0));
          final plain = await room('Some:\n\n${fenced('$word = 1;')}');
          expect(plain, moreOrLessEquals(under, epsilon: .01), reason: what);
          expectTold(tester, word);
        }
      });

      testWidgets('that fails $way and fills the screen asks for no page '
          'before its own', (tester) async {
        setPhone(tester, largePhone);
        final asked = <String>[];
        final conversation = ChatConversation(
          read: (before) async {
            if (before != null) asked.add(before);
            return (
              events: [answer('$bad\n\n${paragraphs('on', 20)}')],
              hasMore: true,
              oldestCursor: '${asked.length}',
            );
          },
        );
        await conversation.open();
        await tester.pumpWidget(phoneApp(ChatPage(conversation)));
        await frames(tester);
        expectTold(tester, word);
        expect(asked, isEmpty);
      });
    }
  });

  // Markdown failed on both (#6174).
  for (final (what, words, drawn) in [
    (
      'a footnote that ends in a list',
      'Use the flag[^1].\n\n[^1]: Either:\n\n    - one\n    - two',
      ['Either:', 'one', startsWith('two')],
    ),
    (
      'a link over a row of dashes',
      '[#12](https://example.com/12) | Open | Notes\n--- | ---',
      ['#12 | Open | Notes\n--- | ---'],
    ),
  ]) {
    testWidgets('$what is drawn as Markdown', (tester) async {
      answerReaderInTest = null;
      final chat = await openChat(tester, events: [answer(words)]);
      expect(tester.takeException(), isNull);
      expect(chat.inSight, isNot(contains(words)));
      for (final line in drawn) {
        expect(chat.inSight.keys, contains(line));
      }
      expect(log.lines, isEmpty);
    });
  }

  testWidgets('an answer that is fine is drawn as Markdown alone draws it, '
      'and no row more is built', (tester) async {
    Future<List<int>> picture(Finder row) async =>
        (await tester.runAsync(() async {
          final image = await tester
              .renderObject<RenderRepaintBoundary>(row)
              .toImage();
          final bytes = await image.toByteData(
            format: ui.ImageByteFormat.rawRgba,
          );
          image.dispose();
          return bytes!.buffer.asUint8List();
        }))!;

    final chat = await openChat(
      tester,
      events: [...chatRows(60), answer(_everything)],
    );
    final rows = tester.renderObject<RenderSliverList>(find.byType(ChatRows));
    expect(
      rows.childScrollOffset(rows.lastChild!),
      lessThan(rows.constraints.remainingCacheExtent),
    );

    final body = find.byWidgetPredicate(
      (widget) => widget is MarkdownBody && widget.data == _everything,
    );
    final row = find
        .ancestor(of: body, matching: find.byType(RepaintBoundary))
        .first;
    final size = tester.getSize(row), inChat = await picture(row);
    final alone = tester.widget<MarkdownBody>(body);
    await chat.close();

    final here = GlobalKey();
    await tester.pumpWidget(
      phoneApp(
        Align(
          alignment: Alignment.topLeft,
          child: SizedBox(
            width: size.width,
            child: Material(
              type: MaterialType.transparency,
              child: RepaintBoundary(
                key: here,
                child: Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: alone,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await frames(tester);
    expect(tester.getSize(find.byKey(here)), size);
    expect(await picture(find.byKey(here)), inChat);
    expect(log.lines, isEmpty);
  });
}
