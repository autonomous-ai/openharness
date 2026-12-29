import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/pending_question.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/teammate_message.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/appearance_builder.dart';
import 'package:harness_mobile/shared/theme/appearance_prefs_store.dart';
import 'package:harness_mobile/shared/theme/color_palette.dart';
import 'package:harness_mobile/state/sent_messages.dart';
import 'package:harness_mobile/terminal/question_pane.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart' show MemoryKeyValueStore;

/// The agent of a composer that stands alone.
ComposerAgent composerAgent() => (
  sent: SentMessages(
    answers: (_) => false,
    asking: (_, _) => false,
    atWork: (_, _) => false,
    session: (_, _) => null,
    readEnd: (_, _, _, _) async => null,
    lineRead: (_, _) async => true,
    screen: (_, _) async => null,
  ),
  machineId: 'm',
  agentId: 'a',
);

Map<String, dynamic> chatEvent(String type, Map<String, dynamic> payload) => {
  'type': type,
  'payload': payload,
};

Map<String, dynamic> answer(String text) =>
    chatEvent('text_delta', {'content': text});

/// [count] rows named after [name], as a real conversation has them: requests, tools, and answers in Markdown from a
/// line to a screen. No answer follows another, which would be a piece of the one before it. Every line of text is its
/// own, so its place on the glass can be told.
List<Map<String, dynamic>> chatRows(int count, [String name = 'r']) => [
  for (var i = 0; i < count; i++)
    switch (i % 6) {
      0 => chatEvent('user_message', {
        'content': '$name$i asks for the next one',
      }),
      1 => answer('$name$i is done.'),
      2 || 4 => chatEvent('tool_start', {
        'id': '$name$i',
        'tool': 'Bash',
        'input': {'command': '$name$i make'},
      }),
      3 => answer(
        '## $name$i heading\n\n${paragraphs('$name$i', 1 + i % 7)}\n\n'
        '- $name$i one\n- $name$i two\n\n```\n$name$i code\n```',
      ),
      _ => answer(paragraphs('$name$i', 2)),
    },
];

/// [count] rows of a line each, named after [name]: messages, as no run joins them.
List<Map<String, dynamic>> lineRows(int count, String name) => [
  for (var i = 0; i < count; i++)
    chatEvent('user_message', {'content': '$name$i make'}),
];

/// [count] tools run, named after [name].
List<Map<String, dynamic>> toolRows(int count, String name) => [
  for (var i = 0; i < count; i++)
    chatEvent('tool_start', {
      'id': '$name$i',
      'tool': 'Read',
      'input': {'command': '$name$i make'},
    }),
];

/// [count] paragraphs of a line to several, each named after [name].
String paragraphs(String name, int count) => [
  for (var i = 0; i < count; i++)
    '$name.$i ${'the header keeps its height on a small phone ' * (1 + i % 3)}',
].join('\n\n');

QuestionPaneView questionOf(
  String text, [
  List<String> answers = yesNo,
  bool whole = true,
  bool command = false,
]) => QuestionPaneView(
  question: text,
  rows: [
    for (final (i, answer) in answers.indexed)
      QuestionPaneRow(number: '${i + 1}', label: answer, checked: false),
  ],
  multi: false,
  enterSubmits: false,
  partial: false,
  whole: whole,
  command: command,
);

const yesNo = ['Yes', 'No'];

/// The app's look, light or dark: its palette too, which the chat's grounds come from.
void setLook(Brightness brightness) {
  setBrightness(brightness);
  final before = AppTheme.palette.value;
  AppTheme.palette.value = brightness == Brightness.light
      ? HarnessPalette.paper
      : HarnessPalette.graphite;
  addTearDown(() => AppTheme.palette.value = before);
}

/// A chat's looks: what is chosen for them, and the phone's own light or dark.
const themeLight = AppearancePrefs(themeMode: AppThemeMode.light);
const themeDark = AppearancePrefs(themeMode: AppThemeMode.dark);
const Map<String, (AppearancePrefs, Brightness)> looks = {
  'Theme on Light': (themeLight, Brightness.dark),
  'Theme on Dark': (themeDark, Brightness.light),
  'System on a light phone': (
    AppearancePrefs(themeMode: AppThemeMode.system),
    Brightness.light,
  ),
  'a light palette from App colors': (
    AppearancePrefs(palette: HarnessPalette.mist),
    Brightness.dark,
  ),
};

/// Appearance's choices, to be changed while a chat is open.
AppearancePrefsStore lookStore(AppearancePrefs prefs) =>
    AppearancePrefsStore(storage: MemoryKeyValueStore())..value = prefs;

/// [home] in the app as `HarnessApp` builds it on [look]: a terminal's page then has the look it has on a phone.
Widget lookApp(AppearancePrefsStore look, Widget home) {
  addTearDown(() {
    AppTheme.palette.value = HarnessPalette.graphite;
    AppTheme.brightness.value = Brightness.dark;
    AppTheme.terminalPaletteOverride.value = null;
  });
  return AppearanceBuilder(
    store: look,
    builder: (_, _, palette) {
      AppTheme.brightness.value = palette.brightness;
      return phoneApp(home, brightness: palette.brightness);
    },
  );
}

/// All words [of] shows: its own, and those selected or typed in it.
Finder wordsIn(Finder of) => find.descendant(
  of: of,
  matching: find.byWidgetPredicate(
    (widget) => widget is Text || widget is EditableText,
  ),
);

/// Every one of [words] in sight can be read against what is drawn behind it: the most frequent light color and the
/// most frequent dark one there are 4.5 to 1. Flutter's `CustomMinimumContrastGuideline` measures the same at a pixel a
/// point, where a real font's thin letters can be all soft edge. At 8 pixels a point they have their own color.
Future<void> expectReadable(WidgetTester tester, Finder words) async {
  final inSight = words.hitTestable();
  expect(inSight, findsWidgets);
  final screen = tester.binding.renderViews.single;
  final layer = screen.debugLayer! as OffsetLayer;
  final ratio = screen.flutterView.devicePixelRatio;
  for (final element in inSight.evaluate().toList()) {
    final box = element.renderObject! as RenderBox;
    final place = MatrixUtils.transformRect(
      box.getTransformTo(null),
      box.paintBounds.inflate(4),
    );
    // The layer is laid out in the screen's own pixels, not in points.
    final onScreen = place.topLeft * ratio & place.size * ratio;
    final pixels = await tester.runAsync(() async {
      final image = await layer.toImage(
        onScreen.intersect(screen.paintBounds),
        pixelRatio: 8 / ratio,
      );
      final data = await image.toByteData();
      image.dispose();
      return data;
    });

    final bytes = pixels!.lengthInBytes;
    final counts = <int, int>{};
    for (var i = 0; i < bytes; i += 4) {
      counts.update(pixels.getUint32(i), (n) => n + 1, ifAbsent: () => 1);
    }
    final colors = [
      for (final MapEntry(key: rgba, value: count) in counts.entries)
        (Color(0xFF000000 | rgba >> 8), count),
    ];
    colors.sort((a, b) => b.$2.compareTo(a.$2));
    double lightness(Color color) => HSLColor.fromColor(color).lightness;
    var sum = 0.0;
    for (final (color, count) in colors) {
      sum += lightness(color) * count;
    }
    final average = sum / (bytes / 4);
    Color most(bool Function(Color color) side) {
      for (final (color, _) in colors) {
        if (side(color)) return color;
      }
      return colors.first.$1;
    }

    final light = most((color) => lightness(color) > average);
    final dark = most((color) => lightness(color) <= average);
    final contrast =
        (light.computeLuminance() + .05) / (dark.computeLuminance() + .05);
    expect(
      contrast,
      greaterThanOrEqualTo(4.5 - .01),
      reason: '$element: ${contrast.toStringAsFixed(2)}, $light and $dark',
    );
  }
}

/// The first iPhone SE, the smallest phone there is.
const Phone smallestPhone = (
  size: Size(320, 568),
  top: 20,
  bottom: 0,
  keyboard: 253,
);

const phoneSystems = TargetPlatformVariant({
  TargetPlatform.iOS,
  TargetPlatform.android,
});

/// Room under the title, as the page gives it.
const titleRoom = 72.0;

/// The chat over a message box, in the frame the phone's pages stand in.
class ChatPage extends StatefulWidget {
  const ChatPage(
    this.conversation, {
    super.key,
    this.question,
    this.asked,
    this.needsYou = false,
    this.readOnly = false,
    this.reconnects = false,
  });

  final ChatConversation conversation;
  final QuestionPaneView? question;

  /// The computer's own question, and whether it is one the screen doesn't show.
  final PendingQuestion? asked;
  final bool needsYou;
  final bool readOnly;
  final bool reconnects;

  @override
  State<ChatPage> createState() => ChatPageState();
}

class ChatPageState extends State<ChatPage> {
  late QuestionPaneView? question = widget.question;
  double box = 80;
  List<({String id, String text, bool says})> waiting = const [];
  String? line;
  final List<String> pressed = [];
  int inTerminal = 0;

  void change(VoidCallback change) => setState(change);

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      top: false,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: ChatTranscriptView(
              conversation: widget.conversation,
              topInset: titleRoom,
              question: question,
              asked: widget.asked,
              needsYou: widget.needsYou,
              questionReadOnly: widget.readOnly,
              reconnects: widget.reconnects,
              waiting: waiting,
              onAnswer: (_, number) => pressed.add(number),
              onAnswerInTerminal: () => inTerminal++,
            ),
          ),
          if (line case final line?) ChatFlash(line),
          SizedBox(key: const ValueKey('box'), height: box),
        ],
      ),
    ),
  );
}

/// A chat as it stands on the phone's glass, whatever page it is in.
class ChatGlass {
  ChatGlass(this.tester);

  final WidgetTester tester;
  final list = find.byWidgetPredicate(
    (widget) => widget is ScrollView && widget.reverse,
  );

  /// The scroll position, only to get somewhere: what is held is measured on the glass.
  ScrollPosition get position => tester
      .state<ScrollableState>(
        find.descendant(of: list, matching: find.byType(Scrollable)).first,
      )
      .position;
  double get offset => position.pixels;

  /// On its way by a flick or a scroll. A frame asked for says nothing of it: a tool that runs spins in every one.
  bool get moves => position.isScrollingNotifier.value;
  double get end => tester.getRect(list).bottom;

  /// Each line's top on the glass, by its words: those a reader sees. One only kept alive has no place.
  Map<String, double> get lines => {
    for (final element in find.byType(EditableText).evaluate())
      if (element.widget case final EditableText line)
        if (_topOf(element) case final top when !top.isNaN)
          line.controller.text: top,
    for (final element
        in find.descendant(of: list, matching: find.byType(Text)).evaluate())
      if (element.widget case Text(:final data?))
        if (data.contains(' make')) data: _topOf(element),
  };

  double _topOf(Element line) =>
      (line.renderObject! as RenderBox).localToGlobal(Offset.zero).dy;

  /// Those of [lines] that are in sight, none of them under the list's edges.
  Map<String, double> get inSight {
    final glass = tester.getRect(list);
    return lines
      ..removeWhere((_, top) => top < glass.top || top > glass.bottom - 1);
  }

  /// Every line of [was] between the list's top and [bottom] stands [by] from where it stood.
  void still(Map<String, double> was, {double by = 0, double? bottom}) {
    final now = lines, first = tester.getRect(list).top;
    var seen = 0;
    for (final MapEntry(key: line, value: top) in was.entries) {
      final to = top + by;
      if (to < first || to > (bottom ?? end) - 1) continue;
      expect(now[line], isNotNull, reason: '"$line" is still on the screen');
      expect(now[line]!, moreOrLessEquals(to, epsilon: .01), reason: line);
      seen++;
    }
    expect(seen, greaterThan(0), reason: 'a line of the chat is on the screen');
  }

  /// A finger takes the conversation [points] up, towards what was said before.
  Future<void> up(double points) async {
    while (offset < points) {
      final before = offset;
      // A drag's first points only say that it is one.
      await tester.drag(
        list,
        Offset(0, (points - offset).clamp(1, 400) + kDragSlopDefault),
      );
      await tester.pump();
      if (offset == before) break;
    }
    await frames(tester);
    expect(offset, greaterThanOrEqualTo(points - 1));
  }

  Future<void> down() async {
    for (var i = 0; offset > 0 && i < 100; i++) {
      await tester.drag(list, const Offset(0, -400));
      await tester.pump();
    }
    await frames(tester, count: 8);
  }

  /// The keyboard's step at [inset]: the engine gives the home indicator's room up to it.
  Future<void> keyboard(double inset, {double indicator = 34}) async {
    tester.view.viewInsets = FakeViewPadding(bottom: inset * 3);
    tester.view.padding = FakeViewPadding(
      top: tester.view.viewPadding.top,
      bottom: (indicator - inset).clamp(0, indicator) * 3,
    );
    await tester.pump(const Duration(milliseconds: 16));
  }
}

class OpenChat extends ChatGlass {
  OpenChat(super.tester, this.conversation);

  final ChatConversation conversation;

  ChatPageState get page => tester.state(find.byType(ChatPage));

  /// [events] come live, at once.
  void hear(List<Map<String, dynamic>> events) {
    for (final event in events) {
      conversation.ingest(
        event['type'] as String,
        event['payload'] as Map<String, dynamic>,
      );
    }
  }

  Future<void> close() => tester.pumpWidget(const SizedBox());
}

final toEnd = find.bySemanticsLabel('Jump to latest');

/// A chat of [rows] rows, or of [events], open on the phone. The page before it, [older], comes once [olderComes] does.
Future<OpenChat> openChat(
  WidgetTester tester, {
  int rows = 200,
  List<Map<String, dynamic>>? events,
  List<Map<String, dynamic>> older = const [],
  Future<void>? olderComes,
  bool streamsText = false,
  QuestionPaneView? question,
  PendingQuestion? asked,
  bool needsYou = false,
  bool readOnly = false,
  Phone phone = largePhone,
  double textScale = 1,
  Brightness brightness = Brightness.dark,
  Future<DeliveredAnswer> Function(List<String> ids)? delivered,
}) async {
  setPhone(tester, phone);
  final newest = events ?? chatRows(rows);
  final conversation = ChatConversation(
    read: (before) async {
      if (before == null) {
        return (
          events: newest,
          hasMore: older.isNotEmpty,
          oldestCursor: older.isEmpty ? null : 'older',
        );
      }
      await olderComes;
      return (events: older, hasMore: false, oldestCursor: null);
    },
    streamsText: streamsText,
    delivered: delivered,
  );
  await conversation.open();
  await tester.pumpWidget(
    phoneApp(
      ChatPage(
        conversation,
        question: question,
        asked: asked,
        needsYou: needsYou,
        readOnly: readOnly,
      ),
      textScale: textScale,
      brightness: brightness,
    ),
  );
  await frames(tester);
  return OpenChat(tester, conversation);
}
