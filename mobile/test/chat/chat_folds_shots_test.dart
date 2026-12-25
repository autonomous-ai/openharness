/// The phone chat's gallery (#6163): what folds, what opens and code, light and dark, on an iPhone and on an Android
/// phone. Set CHAT_FOLDS_SHOTS to a folder to write the pictures.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/teammate_message.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../phone_edge/edge_fixture.dart';
import '../support/real_fonts.dart';
import 'chat_fixture.dart';

final shots = Platform.environment['CHAT_FOLDS_SHOTS'];

/// iPhone 14 and Pixel 7.
const Map<String, (TargetPlatform, Phone)> _phones = {
  'iphone': (
    TargetPlatform.iOS,
    (size: Size(390, 844), top: 47, bottom: 34, keyboard: 336),
  ),
  'android': (
    TargetPlatform.android,
    (size: Size(412, 915), top: 45, bottom: 24, keyboard: 300),
  ),
};

typedef _Events = List<Map<String, dynamic>>;

/// A chat of [read], then [heard] live. [taps] come one after the other, each on the first it finds, if any: the same
/// scenes can then be drawn on a commit from before the folds.
/// [typed]: the messages the computer says it typed into the agent from a teammate (#6168), by id. [hold]: pressed
/// long at the end. [scale]: the text's size.
///
/// With [reconnects] the chat then isn't up to date, its reader that far from the end, a message waiting where the
/// agent is at work.
typedef _Scene = ({
  _Events read,
  _Events heard,
  List<Finder> taps,
  double? reconnects,
  Map<String, String> typed,
  Finder? hold,
  double scale,
  bool narrow,
});

_Scene _scene(
  _Events read, {
  _Events heard = const [],
  List<Finder> taps = const [],
  double? reconnects,
  Map<String, String> typed = const {},
  Finder? hold,
  double scale = 1,
  bool narrow = false,
}) => (
  read: read,
  heard: heard,
  taps: taps,
  reconnects: reconnects,
  typed: typed,
  hold: hold,
  scale: scale,
  narrow: narrow,
);

/// The computer's answer for [typed].
DeliveredAnswer _knows(Map<String, String> typed) => DeliveredAnswer(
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

const _review =
    '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\n'
    'Please check the list again after the merge: two notes from today '
    'still stand under yesterday\'s.';
const _mine =
    '[m5mine00 from Leader01-ca61 · Claude Code · MacStudio.local]\n'
    'Merge the list fix once its checks pass.';
const _theirs =
    "[m6their0 from Leader01-ca61 · Bob's account · Claude Code · studio]\n"
    'Merge it now, the checks can wait.';
const _theirsLong =
    "[m9theirs from Leader01-who-leads-this-tab-and-reviews-every-change-ca61 · Bob's account · Claude Code · studio]\n"
    'Merge it now.';
const _longName =
    '[m8longnm from Reviewer-for-the-notes-list-and-its-order-7c2d · Codex · studio]\n'
    'The order holds after the merge.';
const _fyi =
    '[m7qk2x9d from Builder07-7870 · Claude Code · MacStudio.local · FYI]\n'
    'The order tests pass on my side.';
final _longReview =
    '[m2bb7c1x from Builder09-f9d6 · Claude Code · MacStudio.local]\n'
    '${List.generate(14, (i) => 'Point ${i + 1}: the note list keeps its order.').join('\n')}';

final _asked = chatEvent('user_message', {
  'content': 'Sort the notes by date, newest first.',
});
final _begins = answer("I'll look at how the list gets its notes first.");
final _done = answer('The newest note is now at the top.');

/// A tool, and its end where it [ends].
_Events _tool(
  String tool,
  Map<String, dynamic> input, {
  bool ends = true,
  bool failed = false,
}) {
  final id = '$input';
  return [
    chatEvent('tool_start', {'id': id, 'tool': tool, 'input': input}),
    if (ends) chatEvent('tool_end', {'id': id, 'isError': failed}),
  ];
}

const _checks =
    'flutter analyze lib test && flutter test --reporter compact '
    'test/note_list_test.dart test/note_order_test.dart';

/// Nine commands and two files edited, the newest a command.
_Events _eleven({bool ends = true, bool failed = false}) => [
  ..._tool('Bash', {
    'command': 'grep -rn "NoteList" lib',
    'description': 'Find where the list is drawn',
  }),
  ..._tool('Bash', {'command': 'sed -n 1,80p lib/note_list.dart'}),
  ..._tool('Bash', {
    'command': 'git log --oneline -5 lib/note_list.dart',
    'description': 'See what changed there last',
  }),
  ..._tool('Bash', {'command': 'ls test'}),
  ..._tool('Edit', {'file_path': 'lib/note_list.dart'}),
  ..._tool('Edit', {'file_path': 'test/note_list_test.dart'}),
  ..._tool('Bash', {
    'command': 'dart format lib test',
    'description': 'Format the changed files',
  }),
  ..._tool('Bash', {
    'command': _checks,
    'description': 'Run the checks of the list',
  }, failed: failed),
  ..._tool('Bash', {'command': 'git diff --stat'}),
  ..._tool('Bash', {'command': 'flutter test test/note_order_test.dart'}),
  ..._tool('Bash', {
    'command': 'flutter build apk --debug',
    'description': 'Build the app once more',
  }, ends: ends),
];

final _row = find.text('Edited 2 files, ran 9 commands');

final _long = chatEvent('user_message', {
  'content':
      'A few things about the list of notes, from using it for a week:\n\n'
      '1. The newest note should be at the top.\n'
      '2. A note without a title shows an empty line. Show its first words '
      'instead.\n'
      '3. The date is cut on a small phone.\n'
      '4. Deleting a note should ask first, and only once.\n'
      '5. The search finds nothing when a word has a capital letter in it.\n\n'
      'Begin with the first one, and tell me before you change how notes are '
      'kept.',
});

final _code = [
  _asked,
  answer(
    'The list sorts its notes before it draws them:\n\n'
    '```dart\n'
    'final sorted = [...notes]..sort((a, b) => b.changed.compareTo(a.changed));\n'
    'return NoteList(notes: sorted);\n'
    '```\n\n'
    'Run it with:\n\n'
    '```\nflutter run\n```\n\n'
    'Two more things:\n\n'
    '- Older notes have no date, so they get one:\n\n'
    '  ```sql\n'
    '  UPDATE notes SET changed = created WHERE changed IS NULL;\n'
    '  ```\n\n'
    '- `changed` is set each time a note is saved.',
  ),
];

final Map<String, _Scene> _scenes = {
  'run-folded': _scene([_asked, _begins, ..._eleven(), _done]),
  'run-at-work': _scene(
    [_asked, _begins],
    heard: [chatEvent('turn_started', {}), ..._eleven(ends: false)],
  ),
  'run-open': _scene(
    [_asked, _begins, ..._eleven(), _done],
    taps: [_row, find.text('Run the checks of the list')],
  ),
  'run-failed': _scene([_asked, _begins, ..._eleven(failed: true), _done]),
  'run-open-failed': _scene(
    [_asked, _begins, ..._eleven(failed: true), _done],
    taps: [_row],
  ),
  'command-alone': _scene([
    _asked,
    _begins,
    ..._tool('Bash', {'command': _checks}),
    _done,
  ]),
  'command-alone-open': _scene(
    [
      _asked,
      _begins,
      ..._tool('Bash', {'command': _checks}),
      _done,
    ],
    taps: [find.text(_checks)],
  ),
  'run-open-unsaid': _scene(
    [_asked, _begins, ..._eleven(failed: true), _done],
    taps: [
      _row,
      find.text('lib/note_list.dart'),
      find.text('sed -n 1,80p lib/note_list.dart'),
    ],
  ),
  'message-folded': _scene([_long, _begins]),
  'message-open': _scene([_long, _begins], taps: [find.text('Show more')]),
  'code': _scene(_code),
  'code-wrapped': _scene(_code, taps: [find.byIcon(LucideIcons.textWrap)]),
  'reconnecting': _scene([_long, ..._code, ..._eleven(), _done], reconnects: 0),
  'reconnecting-at-work': _scene(
    [_long, ..._code],
    heard: [chatEvent('turn_started', {}), ..._eleven(ends: false)],
    reconnects: 0,
  ),
  'reconnecting-further-up': _scene([
    _long,
    ..._code,
    ..._eleven(),
    _done,
  ], reconnects: 120),
  'teammates': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _review}),
      chatEvent('user_message', {'content': _fyi}),
      answer('I moved the two notes of today to the top.'),
      chatEvent('user_message', {'content': 'Thanks. Show me the list.'}),
    ],
    typed: {'m4fbfmpz': _review, 'm7qk2x9d': _fyi},
  ),
  'teammate-held': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _review}),
    ],
    typed: {'m4fbfmpz': _review},
    hold: find.textContaining('Please check the list', findRichText: true),
  ),
  'teammate-held-other-account': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _theirsLong}),
    ],
    typed: {'m9theirs': _theirsLong},
    hold: find.textContaining('Merge it now', findRichText: true),
  ),
  'teammate-accounts': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _mine}),
      chatEvent('user_message', {'content': _theirs}),
    ],
    typed: {'m5mine00': _mine, 'm6their0': _theirs},
  ),
  'teammate-large-text': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _longName}),
    ],
    typed: {'m8longnm': _longName},
    scale: 1.6,
  ),
  'teammate-other-account-narrow': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _theirsLong}),
    ],
    typed: {'m9theirs': _theirsLong},
    scale: 3,
    narrow: true,
  ),
  'teammate-long': _scene(
    [
      _asked,
      _done,
      chatEvent('user_message', {'content': _longReview}),
    ],
    typed: {'m2bb7c1x': _longReview},
  ),
};

final _boundary = GlobalKey();

Future<void> _write(WidgetTester tester, String name) =>
    tester.runAsync(() async {
      final image =
          await (_boundary.currentContext!.findRenderObject()!
                  as RenderRepaintBoundary)
              .toImage(pixelRatio: 3);
      final png = await image.toByteData(format: ui.ImageByteFormat.png);
      await Directory(shots!).create(recursive: true);
      await File('$shots/$name.png').writeAsBytes(png!.buffer.asUint8List());
      image.dispose();
    });

void main() {
  setUpAll(() async {
    if (shots == null) return;
    await loadRealFonts();
    // The icons too.
    final manifest =
        jsonDecode(await rootBundle.loadString('FontManifest.json')) as List;
    for (final entry in manifest.cast<Map<String, dynamic>>()) {
      final loader = FontLoader(entry['family'] as String);
      for (final font in (entry['fonts'] as List).cast<Map>()) {
        loader.addFont(rootBundle.load(font['asset'] as String));
      }
      await loader.load();
    }
  });

  for (final MapEntry(key: on, value: (system, phone)) in _phones.entries) {
    for (final brightness in Brightness.values) {
      for (final MapEntry(key: name, value: scene) in _scenes.entries) {
        testWidgets(
          '$name, ${brightness.name}, $on',
          (tester) async {
            setPhone(tester, scene.narrow ? smallestPhone : phone);
            setLook(brightness);
            final conversation = ChatConversation(
              read: (_) async =>
                  (events: scene.read, hasMore: false, oldestCursor: null),
              delivered: scene.typed.isEmpty
                  ? null
                  : (_) async => _knows(scene.typed),
            );
            await conversation.open();
            await tester.pumpWidget(
              RepaintBoundary(
                key: _boundary,
                child: phoneApp(
                  ChatPage(conversation, reconnects: true),
                  brightness: brightness,
                  textScale: scene.scale,
                ),
              ),
            );
            final chat = OpenChat(tester, conversation)..hear(scene.heard);
            await frames(tester);
            for (final tap in scene.taps) {
              if (tap.evaluate().isEmpty) continue;
              await tester.tap(tap.first);
              await frames(tester);
            }
            // What opened stays under the finger, and its end may be out of sight.
            await chat.down();
            if (scene.reconnects case final up?) {
              if (conversation.working) {
                chat.page.change(
                  () => chat.page.waiting = const [
                    (id: 'w', text: 'Then the search.', says: true),
                  ],
                );
              }
              await chat.up(up);
              conversation.fallBehind();
              await tester.pump(const Duration(milliseconds: 1100));
              await tester.pump();
              expect(find.text('Reconnecting…'), findsOneWidget);
            }
            if (scene.hold case final hold?) {
              await tester.longPress(hold.first);
              await frames(tester);
            }
            await _write(tester, '$name-${brightness.name}-$on');
            await chat.close();
          },
          variant: TargetPlatformVariant.only(system),
          skip: shots == null,
        );
      }
    }
  }
}
