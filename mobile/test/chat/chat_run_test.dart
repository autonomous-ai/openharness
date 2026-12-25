import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_run.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/tool_input.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/touch_target.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import 'chat_fixture.dart';

final _asked = chatEvent('user_message', {'content': 'Build it'});

/// A tool that runs; without an [input], the command `<id> make`.
Map<String, dynamic> _start(
  String id, {
  String tool = 'Bash',
  Map<String, dynamic>? input,
}) => chatEvent('tool_start', {
  'id': id,
  'tool': tool,
  'input': input ?? {'command': '$id make'},
});
Map<String, dynamic> _end(String id, {bool failed = false}) =>
    chatEvent('tool_end', {'id': id, 'isError': failed});

/// [count] commands that ended well, `c0 make` first.
List<Map<String, dynamic>> _commands(int count) => [
  for (var i = 0; i < count; i++) ...[_start('c$i'), _end('c$i')],
];

/// One of each kind, what reads first, and the command failed.
final _everyKind = [
  _asked,
  _start('agent', tool: 'Agent', input: {'prompt': 'Look'}),
  _start('find', tool: 'Grep', input: {'pattern': 'onAnswer'}),
  _start('read', tool: 'Read', input: {'file_path': 'a.dart'}),
  _start('run'),
  _end('run', failed: true),
  _start('edit', tool: 'Edit', input: {'file_path': 'a.dart'}),
];
const _everyWord =
    'Edited 1 file, ran 1 command, read 1 file, searched, used 1 tool';

final _row = find.byType(ChatRunRow);

/// A line by its words, and not what it was given under it.
Finder _line(String words) =>
    find.byWidgetPredicate((widget) => widget is Text && widget.data == words);

/// What a line shows under it, once it is open.
Finder _given(String given) => find.byWidgetPredicate(
  (widget) => widget is SelectableText && widget.data == given,
);

/// The first words of the tool [id]'s line, its name where the agent says nothing of it: they stand there open or not.
Finder _nameOf(String id) => find
    .descendant(
      of: find.byWidgetPredicate(
        (widget) => widget is ChatToolLine && widget.item.toolId == id,
      ),
      matching: find.byType(Text),
    )
    .first;

extension on OpenChat {
  Finder drawn(Finder what) => find.descendant(of: list, matching: what);
  Finder icon(IconData icon) => drawn(find.byIcon(icon));
  Finder get spinners => drawn(find.byType(CircularProgressIndicator));

  /// The commands that stand in a line of their own.
  Iterable<String> get commands =>
      lines.keys.where((line) => line.endsWith(' make'));

  Future<void> tap(Finder what) async {
    await tester.tap(what);
    await frames(tester);
  }
}

bool _cut(WidgetTester tester, Finder words) => tester
    .renderObject<RenderParagraph>(
      find.descendant(of: words, matching: find.byType(RichText)),
    )
    .didExceedMaxLines;

void _isQuiet(WidgetTester tester, Finder words) {
  final style = tester.widget<Text>(words).style!;
  expect(style.color, AppPalette.textSecondary);
  expect(style.fontSize, AppType.captionSize);
}

/// The commands of a run fold into one row, by its words, as somebody taps on them.
void main() {
  // The test font's letters are as wide as they are high: at a large text size "1 failed" alone would fill the screen.
  setUpAll(loadRealFonts);

  group('what was done:', () {
    const patch = '*** Begin Patch\n*** Update File: a.dart\n@@\n-x\n+y\n';
    Map<String, dynamic> file(String path) => {'file_path': path};
    for (final (what, tools, words)
        in <(String, List<(String, Object?)>, String)>[
          (
            'what changed files comes first',
            [
              for (var i = 0; i < 9; i++) ('Bash', 'make $i'),
              ('Edit', file('a.dart')),
              ('Write', file('b.dart')),
            ],
            'Edited 2 files, ran 9 commands',
          ),
          (
            'one of a kind is one',
            [('Bash', 'make'), ('Edit', file('a.dart'))],
            'Edited 1 file, ran 1 command',
          ),
          (
            'one of each kind',
            [
              ('Agent', {'prompt': 'Look'}),
              ('Grep', {'pattern': 'x'}),
              ('Read', file('a.dart')),
              ('Bash', 'make'),
              ('NotebookEdit', {'notebook_path': 'a.ipynb'}),
            ],
            _everyWord,
          ),
          (
            'a file edited five times is one, a patch too',
            [
              for (var i = 0; i < 3; i++) ('Edit', file('a.dart')),
              ('MultiEdit', file('a.dart')),
              ('ApplyPatch', {'patch': '$patch*** End Patch'}),
            ],
            'Edited 1 file',
          ),
          (
            'a patch that came cut: how many is not known',
            [
              ('Edit', file('a.dart')),
              ('ApplyPatch', {'patch': patch}),
            ],
            'Edited files',
          ),
          for (final (engine, key, content) in [
            ('OpenCode', 'filePath', 'content'),
            ('Antigravity', 'TargetFile', 'CodeContent'),
          ])
            (
              'a file $engine writes twice is one',
              [
                ('Write', {key: 'a.dart', content: 'x'}),
                ('Write', {content: 'y', key: 'a.dart'}),
              ],
              'Edited 1 file',
            ),
          for (final tool in ['Edit', 'Apply_patch', 'Apply Patch'])
            (
              "OpenCode's patch of two files, one of them twice, as $tool",
              [
                (
                  tool,
                  {
                    'patchText':
                        '$patch*** Add File: b.dart\n+z\n'
                        '*** Update File: a.dart\n@@\n-y\n+z\n*** End Patch',
                  },
                ),
                for (var i = 0; i < 2; i++)
                  (tool, {'patchText': '$patch*** End Patch'}),
              ],
              'Edited 2 files',
            ),
          (
            "a guest's line of a patch: how many is not known",
            [('Edit', '*** Begin Patch')],
            'Edited files',
          ),
          (
            "a command by Cursor's name for it",
            [
              ('Shell', {'command': 'make'}),
              ('Bash', 'make'),
            ],
            'Ran 2 commands',
          ),
          (
            'a file read twice is one, and one not named is one',
            [
              ('Read', file('a.dart')),
              ('Read', file('a.dart')),
              ('Read', file('b.dart')),
              ('Read', null),
            ],
            'Read 3 files',
          ),
          (
            'searches',
            [
              for (final tool in ['Grep', 'Glob', 'LS', 'WebSearch'])
                (tool, {'pattern': 'x'}),
            ],
            'Searched',
          ),
          (
            'a sub-agent and a web page are tools',
            [
              ('Agent', {'prompt': 'Look'}),
              ('WebFetch', {'url': 'https://example.com'}),
            ],
            'Used 2 tools',
          ),
        ]) {
      test(what, () {
        expect(
          whatWasDone([
            for (final (tool, input) in tools)
              ChatItem.tool(
                toolId: null,
                tool: tool,
                input: readToolInput(tool, input, live: false),
              ),
          ]),
          words,
        );
      });
    }
  });

  for (final brightness in Brightness.values) {
    group('on ${brightness.name},', () {
      setUp(() => setLook(brightness));
      Future<OpenChat> open(
        WidgetTester tester,
        List<Map<String, dynamic>> events, {
        List<Map<String, dynamic>> older = const [],
        Future<void>? olderComes,
        Phone phone = largePhone,
        double textScale = 1,
      }) => openChat(
        tester,
        events: events,
        older: older,
        olderComes: olderComes,
        phone: phone,
        textScale: textScale,
        brightness: brightness,
      );

      testWidgets('eleven commands are one row; it opens, folds and opens', (
        tester,
      ) async {
        final chat = await open(tester, [
          _asked,
          ..._commands(11),
          answer('Built.'),
        ]);
        final words = find.text('Ran 11 commands');
        void folded() {
          expect(words, findsOneWidget);
          expect(chat.commands, isEmpty);
          expect(chat.icon(LucideIcons.squareTerminal), findsOneWidget);
          expect(chat.icon(LucideIcons.chevronRight300), findsOneWidget);
        }

        void opened() {
          expect(words, findsOneWidget);
          expect(chat.commands, hasLength(11));
          expect(chat.icon(LucideIcons.squareTerminal), findsOneWidget);
          expect(chat.icon(LucideIcons.chevronDown300), findsOneWidget);
          expect(chat.icon(LucideIcons.check), findsNWidgets(11));
        }

        folded();
        _isQuiet(tester, words);
        await expectReadable(tester, words);
        await chat.tap(words);
        opened();
        await chat.tap(words);
        folded();
        await chat.tap(words);
        opened();
        await chat.close();
      });

      testWidgets('a touch in the gap over it or under it opens it', (
        tester,
      ) async {
        final chat = await open(tester, [
          _asked,
          answer('Over it.'),
          ..._commands(2),
          answer('Under it.'),
        ]);
        expect(tester.getSize(_row).height, minTouchTarget);
        expect(runRowHeight + 2 * runRowReach, minTouchTarget);
        for (final touch in [
          () =>
              tester.getBottomLeft(find.text('Over it.')) + const Offset(20, 1),
          () =>
              tester.getTopLeft(find.text('Under it.')) + const Offset(20, -1),
        ]) {
          await tester.tapAt(touch());
          await frames(tester);
          expect(chat.commands, hasLength(2));
          await chat.tap(_row);
          expect(chat.commands, isEmpty);
        }
        await chat.close();
      });

      testWidgets('at work it says the step and spins, then what was done', (
        tester,
      ) async {
        final chat = await open(tester, [_asked]);
        final done = find.textContaining(RegExp(r'^(Ran|Read) \d'));
        final failed = find.textContaining('failed');
        Future<void> hear(List<Map<String, dynamic>> events) async {
          chat.hear(events);
          await frames(tester);
        }

        await hear([
          chatEvent('turn_started', {}),
          _start('a'),
          _start(
            'b',
            input: {'command': 'b make', 'description': 'Make the b'},
          ),
        ]);
        expect(find.text('Make the b'), findsOneWidget);
        expect(chat.commands, isEmpty);
        expect(chat.spinners, findsOneWidget);
        expect(done, findsNothing);
        expect(chat.icon(LucideIcons.squareTerminal), findsNothing);

        // It waits for its permission.
        chat.page.change(() => chat.page.question = questionOf('Go on?'));
        await frames(tester);
        expect(find.text('Go on?'), findsOneWidget);
        expect(find.text('Make the b'), findsOneWidget);
        expect(chat.spinners, findsOneWidget);
        chat.page.change(() => chat.page.question = null);

        // Its mark once it has ended, and quiet: the row is never red.
        await hear([_end('b', failed: true)]);
        expect(find.text('Make the b'), findsOneWidget);
        expect(chat.spinners, findsNothing);
        expect(
          tester.widget<Icon>(chat.icon(LucideIcons.x)).color,
          AppPalette.textSecondary,
        );
        expect(failed, findsNothing);
        expect(done, findsNothing);

        await hear([_start('c')]);
        expect(find.text('Bash'), findsOneWidget);
        expect(find.text('c make'), findsOneWidget);
        expect(chat.spinners, findsOneWidget);

        // The agent says something, and goes on.
        await hear([answer('Now the rest.')]);
        expect(find.text('Ran 3 commands'), findsOneWidget);
        expect(failed, findsOneWidget);
        expect(chat.spinners, findsNothing);
        await hear([_start('d'), _start('e')]);
        expect(find.text('e make'), findsOneWidget);
        expect(find.text('Ran 3 commands'), findsOneWidget);
        expect(chat.spinners, findsOneWidget);

        await hear([chatEvent('turn_ended', {})]);
        expect(find.text('Ran 2 commands'), findsOneWidget);
        expect(chat.commands, isEmpty);
        expect(chat.spinners, findsNothing);
        await chat.close();
      });

      testWidgets('an answer of no words yet leaves the row at its step', (
        tester,
      ) async {
        final chat = await open(tester, [_asked]);
        final done = find.text('Ran 2 commands');
        chat.hear([
          chatEvent('turn_started', {}),
          _start('a'),
          _start('b'),
          answer('\n\n'),
        ]);
        await frames(tester);
        expect(find.text('b make'), findsOneWidget);
        expect(done, findsNothing);
        // Open, its lines stand after it.
        await chat.tap(_row);
        expect(find.text('b make'), findsNWidgets(2));
        expect(done, findsNothing);

        chat.hear([answer('Built.')]);
        await frames(tester);
        expect(find.text('b make'), findsOneWidget);
        expect(done, findsOneWidget);
        await chat.close();
      });

      testWidgets('open at work, the row says the step too', (tester) async {
        final chat = await open(tester, [_asked]);
        chat.hear([chatEvent('turn_started', {}), _start('a'), _start('b')]);
        await frames(tester);
        await chat.tap(_row);
        expect(chat.commands, hasLength(2));
        expect(find.text('a make'), findsOneWidget);
        expect(find.text('b make'), findsNWidgets(2));
        expect(chat.spinners, findsNWidgets(2));
        expect(chat.icon(LucideIcons.chevronDown300), findsOneWidget);
        await chat.close();
      });

      for (final scale in [1.0, 2.0]) {
        testWidgets('one failed is told quietly, in sight at text size $scale '
            'on the smallest phone', (tester) async {
          final chat = await open(
            tester,
            _everyKind,
            phone: smallestPhone,
            textScale: scale,
          );
          final words = find.text(_everyWord);
          final failed = find.text('· 1 failed');
          final chevron = chat.icon(LucideIcons.chevronRight300);
          expect(tester.takeException(), isNull);
          expect(_cut(tester, words), isTrue);
          expect(_cut(tester, failed), isFalse);
          _isQuiet(tester, failed);
          await expectReadable(tester, failed);
          expect(
            tester.getRect(words).right,
            lessThan(tester.getRect(failed).left),
          );
          expect(
            tester.getRect(failed).right,
            lessThan(tester.getRect(chevron).left),
          );
          expect(
            tester.getRect(chevron).right,
            lessThanOrEqualTo(smallestPhone.size.width - 16),
          );
          expect(chat.icon(LucideIcons.x), findsNothing);
          await chat.close();
        });
      }

      testWidgets('a line shows what it was given, whole, and folds', (
        tester,
      ) async {
        final command =
            'gh issue view 6163 --comments\n'
            '${'grep -rn onAnswer lib && ' * 20}make';
        final long = 'make ${'every one of them ' * 8}';
        final described = 'Read the evidence${' and what was said of it' * 4}';
        final chat = await open(tester, [
          _asked,
          _start('a', input: {'command': command, 'description': described}),
          _start('b', input: {'command': long}),
          answer('Read.'),
        ]);
        await chat.tap(_row);
        final says = _line(described);
        expect(_given(command), findsNothing);
        expect(_cut(tester, says), isTrue);
        await chat.tap(says);
        expect(says, findsOneWidget);
        // The agent's own words stand whole too.
        expect(_cut(tester, says), isFalse);
        final given = tester.widget<SelectableText>(_given(command));
        expect(given.style!.fontSize, AppType.monoMetaSize);
        expect(given.style!.fontFamily, AppFont.mono);
        expect(given.maxLines, isNull);
        expect(given.style!.color, AppPalette.textSecondary);
        // Under the words, not under their mark.
        expect(
          tester.getTopLeft(_given(command)).dx,
          tester.getTopLeft(says).dx,
        );

        expect(_cut(tester, _line(long.trim())), isTrue);
        await chat.tap(_nameOf('b'));
        expect(_given(long.trim()), findsOneWidget);

        await chat.tap(says);
        expect(_given(command), findsNothing);
        expect(_given(long.trim()), findsOneWidget);
        await chat.close();
      });

      for (final (what, tool, key, given) in [
        ('a path', 'Read', 'file_path', 'lib/a.dart'),
        ('a short command', 'Bash', 'command', 'make'),
        ('a long command', 'Bash', 'command', 'make ${'all of it, ' * 30}now'),
        ('a command of two lines', 'Bash', 'command', 'make a\nmake b'),
      ]) {
        for (final alone in [true, false]) {
          testWidgets('$what stands once in an open line, under its name, '
              '${alone ? 'alone' : 'in a run'}', (tester) async {
            final semantics = tester.ensureSemantics();
            final chat = await open(tester, [
              _asked,
              _start('a', tool: tool, input: {key: given}),
              _end('a'),
              if (!alone) ...[_start('b', input: {}), _end('b')],
              answer('Built.'),
            ]);
            if (!alone) await chat.tap(_row);
            final begins = given.split('\n').first.substring(0, 4);
            final stands = chat.drawn(find.textContaining(begins));
            final name = _nameOf('a');
            final row = find.ancestor(
              of: name,
              matching: find.byType(ChatToolLine),
            );
            final mark = find.descendant(
              of: row,
              matching: find.byIcon(LucideIcons.check),
            );
            // In their row: a chat shorter than the screen moves up as it grows.
            List<Rect> places() => [
              for (final part in [name, mark])
                tester.getRect(part).shift(-tester.getTopLeft(row)),
            ];

            final folded = places();
            final line = tester.widget<Text>(stands).data!;
            // Heard: how often what it was given is, and the button.
            void hears(String button, {required bool open}) {
              expect(
                find.semantics.byPredicate(
                  (node) =>
                      node.label.contains(begins) ||
                      node.value.contains(begins),
                ),
                findsOne,
              );
              expect(
                tester.getSemantics(name),
                isSemantics(
                  label: button,
                  isButton: true,
                  hasTapAction: true,
                  hasExpandedState: true,
                  isExpanded: open,
                ),
              );
            }

            hears('$tool\n$line', open: false);
            await chat.tap(name);
            expect(stands, findsOneWidget);
            expect(_given(given), findsOneWidget);
            expect(tester.widget<Text>(name).data, tool);
            expect(
              tester.getRect(_given(given)).top,
              greaterThanOrEqualTo(tester.getRect(name).bottom),
            );
            expect(places(), folded);
            hears(tool, open: true);

            await chat.tap(name);
            expect(_given(given), findsNothing);
            expect(_line(line), findsOneWidget);
            expect(places(), folded);
            hears('$tool\n$line', open: false);
            semantics.dispose();
            await chat.close();
          });
        }
      }

      testWidgets('what an opened line shows stands nearer to it than to what '
          'comes next', (tester) async {
        final chat = await open(tester, [
          _asked,
          ..._commands(3),
          answer('Built.'),
        ]);
        await chat.tap(_row);
        ({double over, double under}) room(String id, String next) {
          final given = tester.getRect(_given('$id make'));
          return (
            over: given.top - tester.getRect(_nameOf(id)).bottom,
            under: tester.getRect(find.text(next).first).top - given.bottom,
          );
        }

        await chat.tap(_line('c0 make'));
        final next = room('c0', 'c1 make');
        expect(next.under - next.over, inInclusiveRange(6, 10));
        // The run's last line, and the answer after it.
        await chat.tap(_line('c2 make'));
        final last = room('c2', 'Built.');
        expect(last.under, greaterThanOrEqualTo(last.over));
        await chat.close();
      });

      testWidgets('a command alone is as far from the answer after it, open or '
          'not', (tester) async {
        final chat = await open(tester, [
          _asked,
          ..._commands(1),
          answer('Built.'),
        ]);
        double roomUnder(Finder words) =>
            tester.getRect(find.text('Built.')).top -
            tester.getRect(words).bottom;
        final folded = roomUnder(_line('c0 make'));
        await chat.tap(_line('c0 make'));
        expect(
          roomUnder(_given('c0 make')),
          moreOrLessEquals(folded, epsilon: .01),
        );
        await chat.close();
      });

      testWidgets('a failed tool is red and can be read, alone and in an open '
          'run, and the row stays quiet', (tester) async {
        final chat = await open(tester, [
          _asked,
          _start(
            'a',
            input: {'command': 'a make', 'description': 'Make the a'},
          ),
          _end('a', failed: true),
        ]);
        Future<void> isRed(Finder words) async {
          final mark = tester.widget<Icon>(chat.icon(LucideIcons.x)).color!;
          expect(mark.r, greaterThan(1.5 * mark.g));
          expect(mark.r, greaterThan(1.5 * mark.b));
          expect(tester.widget<Text>(words).style!.color, mark);
          await expectReadable(tester, words);
          final ink = mark.computeLuminance();
          final ground = AppPalette.windowBg.computeLuminance();
          expect(
            (math.max(ink, ground) + .05) / (math.min(ink, ground) + .05),
            greaterThanOrEqualTo(4.5),
          );
        }

        await isRed(_line('Make the a'));
        chat.hear([_start('b'), _end('b')]);
        await frames(tester);
        await chat.tap(_row);
        await isRed(_line('Make the a'));
        _isQuiet(tester, find.text('Ran 2 commands'));
        _isQuiet(tester, find.text('· 1 failed'));
        await chat.close();
      });

      testWidgets('the spinner is drawn inside the box the other marks have', (
        tester,
      ) async {
        final chat = await open(tester, [_asked, ..._commands(1)]);
        final mark = tester.getSize(chat.icon(LucideIcons.check));
        void inside() {
          for (final spinner in chat.spinners.evaluate()) {
            final box = spinner.renderObject! as RenderBox;
            expect(box.size, mark);
            Rect? drawn;
            expect(
              box,
              paints..something((method, arguments) {
                if (method != #drawArc) return false;
                final [Rect arc, _, _, _, Paint paint] = arguments;
                drawn = arc.inflate(paint.strokeWidth / 2);
                return true;
              }),
            );
            expect(
              drawn,
              rectMoreOrLessEquals(Offset.zero & mark, epsilon: .01),
            );
          }
        }

        // Alone, then in the row at work and in its open line.
        chat.hear([
          chatEvent('turn_started', {}),
          answer('Now the rest.'),
          _start('a'),
        ]);
        await frames(tester);
        expect(chat.spinners, findsOneWidget);
        inside();
        chat.hear([_start('b')]);
        await frames(tester);
        await chat.tap(_row);
        expect(chat.spinners, findsNWidgets(2));
        inside();
        await chat.close();
      });

      testWidgets('a command alone opens in its place; a second one makes it '
          "the run's row, open", (tester) async {
        final chat = await open(tester, [_asked, _start('a')]);
        expect(_row, findsNothing);
        expect(find.text('Bash'), findsOneWidget);
        expect(
          tester.getSize(find.byType(ChatToolLine)).height,
          minTouchTarget,
        );
        await chat.tap(_line('a make'));
        expect(_given('a make'), findsOneWidget);
        expect(find.text('Bash'), findsOneWidget);

        chat.hear([_start('b')]);
        await frames(tester);
        expect(find.text('Ran 2 commands'), findsOneWidget);
        expect(chat.icon(LucideIcons.chevronDown300), findsOneWidget);
        expect(chat.commands, ['a make', 'b make']);
        expect(_given('a make'), findsOneWidget);
        expect(_given('b make'), findsNothing);
        await chat.close();
      });

      testWidgets("an older page's tools join an open run", (tester) async {
        final older = Completer<void>();
        final chat = await open(
          tester,
          [_start('c'), _start('d'), answer('Built.')],
          older: [_asked, _start('a'), _start('b')],
          olderComes: older.future,
        );
        await chat.tap(find.text('Ran 2 commands'));
        unawaited(chat.conversation.loadOlder());
        older.complete();
        await frames(tester);
        expect(find.text('Ran 4 commands'), findsOneWidget);
        expect(chat.commands.toSet(), {'a make', 'b make', 'c make', 'd make'});
        await chat.close();
      });

      testWidgets('read again while open, it stays open, with its marks', (
        tester,
      ) async {
        final events = [_asked];
        final chat = await open(tester, events);
        chat.hear([
          chatEvent('turn_started', {}),
          _start('a'),
          _start('b'),
          answer('Built.'),
          chatEvent('turn_ended', {}),
        ]);
        await frames(tester);
        await chat.tap(find.text('Ran 2 commands'));
        await chat.tap(_line('a make'));
        expect(chat.icon(LucideIcons.dot), findsNWidgets(2));

        events.addAll([
          _start('a'),
          _end('a'),
          _start('b'),
          _end('b', failed: true),
          answer('Built.'),
        ]);
        await chat.conversation.readAgain();
        await frames(tester);
        expect(chat.commands, hasLength(2));
        expect(_given('a make'), findsOneWidget);
        expect(chat.icon(LucideIcons.dot), findsNothing);
        expect(chat.icon(LucideIcons.check), findsOneWidget);
        expect(chat.icon(LucideIcons.x), findsOneWidget);
        expect(find.text('· 1 failed'), findsOneWidget);
        await chat.close();
      });
    });
  }

  testWidgets('what a line was given can be selected and copied, all of it', (
    tester,
  ) async {
    String? copied;
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        copied = (call.arguments as Map)['text'] as String;
      }
      return call.method == 'Clipboard.hasStrings' ? {'value': false} : null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
    final command = [for (var i = 0; i < 60; i++) 'step $i'].join('\n');
    final chat = await openChat(
      tester,
      events: [
        _asked,
        _start('a', input: {'command': command}),
      ],
    );
    await chat.tap(_line('step 0'));
    await tester.longPressAt(
      tester.getTopLeft(_given(command)) + const Offset(10, 60),
    );
    await frames(tester);
    if (defaultTargetPlatform == TargetPlatform.android) {
      await tester.tap(find.text('Select all'));
    } else {
      // Not offered on an iPhone once a word is selected; a keyboard's ⌘A selects all there.
      tester
          .state<EditableTextState>(
            find.descendant(
              of: _given(command),
              matching: find.byType(EditableText),
            ),
          )
          .selectAll(SelectionChangedCause.toolbar);
    }
    await frames(tester);
    await tester.tap(find.text('Copy'));
    expect(copied, command);
    await chat.close();
  }, variant: phoneSystems);

  testWidgets('a tool given nothing is no button', (tester) async {
    final semantics = tester.ensureSemantics();
    final chat = await openChat(
      tester,
      events: [
        _asked,
        _start('a', input: {}),
      ],
    );
    Future<void> isNone(Finder line) async {
      expect(
        tester.getSemantics(line),
        isSemantics(isButton: false, hasTapAction: false),
      );
      await chat.tap(line);
      expect(chat.conversation.items.any((row) => row.open), isFalse);
      expect(tester.takeException(), isNull);
    }

    await isNone(find.text('Bash'));
    chat.hear([_start('b', input: {})]);
    await frames(tester);
    await chat.tap(find.text('Ran 2 commands'));
    expect(find.text('Bash'), findsNWidgets(2));
    await isNone(find.text('Bash').first);
    semantics.dispose();
    await chat.close();
  });

  testWidgets("a tool's long name leaves room for what it was given, in its "
      'line and in the row at work', (tester) async {
    final chat = await openChat(
      tester,
      events: [_asked],
      phone: smallestPhone,
      textScale: 2,
    );
    Map<String, dynamic> long(String id) => _start(
      id,
      tool: 'mcp__claude_ai_Claude_Docs__batch',
      input: {'query': '$id make'},
    );
    chat.hear([chatEvent('turn_started', {}), long('a')]);
    await frames(tester);
    expect(tester.takeException(), isNull);
    expect(tester.getSize(_line('a make')).width, greaterThan(50));

    // Opened, it has the whole line.
    expect(_cut(tester, _nameOf('a')), isTrue);
    await chat.tap(_nameOf('a'));
    expect(_cut(tester, _nameOf('a')), isFalse);
    expect(
      tester.getSize(_nameOf('a')).width,
      greaterThan(smallestPhone.size.width / 2),
    );
    await chat.tap(_nameOf('a'));

    chat.hear([long('b')]);
    await frames(tester);
    expect(_row, findsOneWidget);
    expect(tester.takeException(), isNull);
    expect(tester.getSize(_line('b make')).width, greaterThan(50));
    await chat.close();
  });

  testWidgets('a slow press on the row or on a line opens it', (tester) async {
    final chat = await openChat(tester, events: [_asked, ..._commands(2)]);
    await tester.longPress(_row);
    await frames(tester);
    expect(chat.commands, hasLength(2));
    await tester.longPress(_line('c0 make'));
    await frames(tester);
    expect(_given('c0 make'), findsOneWidget);
    await chat.close();
  });

  testWidgets('a finger that rests on the row or on a line, then moves, moves '
      'the chat and opens nothing', (tester) async {
    final chat = await openChat(
      tester,
      events: [_asked, answer(paragraphs('r', 30)), ..._commands(2)],
    );
    Future<void> restsThenMoves(Finder on) async {
      final before = chat.offset;
      final finger = await tester.startGesture(tester.getCenter(on));
      await tester.pump(const Duration(milliseconds: 700));
      for (var i = 0; i < 5; i++) {
        await finger.moveBy(const Offset(0, 20));
        await tester.pump(const Duration(milliseconds: 16));
      }
      expect(chat.offset, greaterThan(before + 50));
      await finger.up();
      await frames(tester);
    }

    await restsThenMoves(_row);
    expect(chat.commands, isEmpty);
    await chat.down();
    await chat.tap(_row);
    await restsThenMoves(_line('c0 make'));
    expect(_given('c0 make'), findsNothing);
    await chat.close();
  });

  testWidgets('a screen reader hears all of it, that it is a button, and '
      'whether it is open', (tester) async {
    final semantics = tester.ensureSemantics();
    final chat = await openChat(
      tester,
      events: _everyKind,
      phone: smallestPhone,
      textScale: 2,
    );
    expect(_cut(tester, find.text(_everyWord)), isTrue);
    void says(Finder what, String label, {required bool open}) => expect(
      tester.getSemantics(what),
      isSemantics(
        label: label,
        isButton: true,
        hasTapAction: true,
        hasExpandedState: true,
        isExpanded: open,
      ),
    );

    const run = '$_everyWord\n· 1 failed', line = 'Failed\nBash\nrun make';
    says(_row, run, open: false);
    tester.semantics.tap(find.semantics.byLabel(run));
    await frames(tester);
    says(_row, run, open: true);
    final command = _nameOf('run');
    says(command, line, open: false);
    tester.semantics.tap(find.semantics.byLabel(line));
    await frames(tester);
    // What it was given is heard under it.
    says(command, 'Failed\nBash', open: true);
    expect(_given('run make'), findsOneWidget);
    semantics.dispose();
    await chat.close();
  });

  testWidgets('a screen reader hears which tool failed and which runs, once, '
      'and nothing of the other marks', (tester) async {
    final semantics = tester.ensureSemantics();
    final chat = await openChat(tester, events: [_asked]);
    Future<void> hear(List<Map<String, dynamic>> events) async {
      chat.hear(events);
      await frames(tester);
    }

    void says(Finder what, String label, {bool open = false}) => expect(
      tester.getSemantics(what),
      isSemantics(
        label: label,
        isButton: true,
        hasTapAction: true,
        hasExpandedState: true,
        isExpanded: open,
      ),
    );

    // Alone.
    await hear([chatEvent('turn_started', {}), _start('a')]);
    says(_line('a make'), 'Running\nBash\na make');
    // A button, and not a spinner to the phone's reader.
    expect(
      tester.getSemantics(_line('a make')).getSemanticsData().role,
      SemanticsRole.none,
    );
    await hear([_end('a', failed: true)]);
    says(_line('a make'), 'Failed\nBash\na make');

    // The row at work says its step.
    await hear([
      _start('b', input: {'command': 'b make', 'description': 'Make the b'}),
    ]);
    says(_row, 'Running\nMake the b');
    await hear([_end('b')]);
    says(_row, 'Make the b');

    // In an open run.
    await hear([
      _start('c', input: {}),
      _end('c', failed: true),
      _start('d'),
      answer('Built.'),
      chatEvent('turn_ended', {}),
    ]);
    says(_row, 'Ran 4 commands\n· 2 failed');
    await chat.tap(_row);
    says(_line('a make'), 'Failed\nBash\na make');
    says(_line('Make the b'), 'Make the b');
    // How it went is not known.
    says(_line('d make'), 'Bash\nd make');
    // Given nothing, it is no button.
    expect(find.semantics.byLabel('Failed\nBash'), findsOne);
    semantics.dispose();
    await chat.close();
  });

  // No finger tells the page of it, which closes the keyboard by it.
  testWidgets("a screen reader's tap on the row or on a line is told", (
    tester,
  ) async {
    setPhone(tester, largePhone);
    final conversation = ChatConversation(
      read: (_) async => (
        events: [_asked, ..._commands(2)],
        hasMore: false,
        oldestCursor: null,
      ),
    );
    await conversation.open();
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
    tester.semantics.tap(find.semantics.byLabel('Ran 2 commands'));
    await frames(tester);
    expect(touched, 1);
    tester.semantics.tap(find.semantics.byLabel('Bash\nc0 make'));
    await frames(tester);
    expect(touched, 2);
    expect(_given('c0 make'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
