/// How smoothly a long chat is flicked through (#6163): the time of each frame from its end to its top. Set CHAT_SMOOTH
/// to measure. The numbers are a debug build's, so only two commits on the same machine can be compared.
///
/// It leans on nothing newer than the commit before the folds, so that the same file measures both.
library;

import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';

import '../support/real_fonts.dart';
import 'chat_fixture.dart';

final measures = Platform.environment['CHAT_SMOOTH'] != null;

/// As many as a chat holds.
const _items = ChatConversation.maxItems;

const _frame = Duration(milliseconds: 16);

/// Frames from one flick to the next: the chat is still on its way then, as under a hurried thumb.
const _framesAFlick = 40;
const _mostFlicks = 300;

/// The frames of every run are the same, so the shortest time of each is its own, without what else the machine did.
/// As many runs as take about a minute.
const _runs = 18;

/// The oldest message, by which the top is known.
const _oldest = 'The very first thing asked';

/// The conversation as a page of its history gives it: a message, two tools, an answer, a tool, an answer with code, a
/// tool, an answer, over again.
List<Map<String, dynamic>> _conversation() => [
  for (var i = 0; i < _items; i++)
    ...switch (i % 8) {
      0 => [
        chatEvent('user_message', {'content': _message(i ~/ 8)}),
      ],
      1 => _tool(i, 'Bash', {
        'command':
            'cd mobile && flutter test test/chat/part_${i}_test.dart 2>&1 | tail -20',
        'description': 'Run the tests of part $i',
      }),
      2 => _tool(i, 'Read', {
        'file_path': 'mobile/lib/chat/parts/part_$i.dart',
        'offset': 40,
        'limit': 120,
      }),
      3 => [
        answer(
          'The row of part $i is built in `part_$i.dart`, and **twice** where the list is laid out again.\n\n'
          '- the first time as it comes into sight\n'
          '- then once more, as its height is not known yet\n\n'
          'I look at who asks for the second one.',
        ),
      ],
      4 => _tool(i, 'Grep', {
        'pattern': r'markNeedsLayout\(\)',
        'path': 'mobile/lib/chat',
        'output_mode': 'content',
      }),
      5 => [
        answer(
          'It is the caller. With part $i it asks only when the height changed:\n\n'
          '```dart\n'
          'void height$i(double height) {\n'
          '  if (height == _height) return;\n'
          '  _height = height;\n'
          '  markNeedsLayout(); // the rows under it move as far as this one grew, and no row over it does\n'
          '}\n'
          '```\n\n'
          'The rest of the file stays as it is.',
        ),
      ],
      6 => _tool(i, 'Edit', {
        'file_path': 'mobile/lib/chat/parts/part_$i.dart',
        'old_string': '    markNeedsLayout();',
        'new_string':
            '    if (height == _height) return;\n    markNeedsLayout();',
        'replace_all': false,
      }),
      _ => [
        answer(
          '## Part $i is done\n\n'
          'Its row is built **once** now, and the tests of `part_$i.dart` pass. The next one has the same cause, so I '
          'would go on with it in the same way.',
        ),
      ],
    },
];

/// One in five is longer than the lines a folded one shows.
String _message(int number) => switch (number) {
  0 => _oldest,
  _ when number % 5 == 4 => [
    'This is what the log of run $number says:',
    for (var line = 1; line <= 14; line++)
      '$line. frame $number.$line took longer than the one before it',
  ].join('\n'),
  _ => 'Go on with part $number, and say what you changed in it.',
};

List<Map<String, dynamic>> _tool(
  int i,
  String tool,
  Map<String, dynamic> input,
) => [
  chatEvent('tool_start', {'id': 'tool$i', 'tool': tool, 'input': input}),
  chatEvent('tool_end', {'id': 'tool$i', 'isError': false}),
];

/// Flicks a new chat from its end to its top, and gives the time of each frame pumped here, in microseconds. The two or
/// so a flick has under the finger are the test's own to pump, and are not in it.
Future<List<int>> _flickThrough(WidgetTester tester) async {
  final chat = await openChat(tester, events: _conversation());
  expect(chat.conversation.items, hasLength(_items));
  final times = <int>[];
  final watch = Stopwatch();
  bool atTop() => chat.position.extentAfter == 0;
  for (var flick = 0; !atTop(); flick++) {
    if (flick == _mostFlicks) {
      fail('The top is not reached after $flick flicks, at ${chat.offset}.');
    }
    await tester.fling(chat.list, const Offset(0, 300), 8000);
    for (var i = 0; i < _framesAFlick && !atTop(); i++) {
      watch
        ..reset()
        ..start();
      await tester.pump(_frame);
      watch.stop();
      times.add(watch.elapsedMicroseconds);
    }
  }
  expect(find.textContaining(_oldest), findsOneWidget);
  await chat.close();
  return times;
}

/// How many rows of the list are built while [run] runs. A row is what has an [ObjectKey]: a message, an answer or a
/// tool, and with the folds a run of tools, which is one where there were many. Every build counts, also a second one
/// of the same row.
Future<int> _rowsBuilt(Future<void> Function() run) async {
  var built = 0;
  debugOnRebuildDirtyWidget = (element, _) {
    if (element.widget.key is ObjectKey) built++;
  };
  try {
    await run();
  } finally {
    debugOnRebuildDirtyWidget = null;
  }
  return built;
}

/// Makes the rows of [chat] anew 200 times, as each event does, and says how long that takes.
void _makeRows(ChatConversation chat) {
  final times = <int>[];
  Object? last;
  for (var i = 0; i < 200; i++) {
    chat.ingest('turn_ended', {});
    final watch = Stopwatch()..start();
    // By a name looked up as it runs: the commit before the folds has none.
    final Object rows = (chat as dynamic).rows;
    watch.stop();
    expect(rows, isNot(same(last)));
    last = rows;
    times.add(watch.elapsedMicroseconds);
  }
  times.sort();
  debugPrint(
    'CHAT_SMOOTH rows made anew, µs: middle ${times[100]}, slowest ${times.last}',
  );
  expect(times[100], lessThan(500));
}

void main() {
  testWidgets(
    'a chat of $_items items is flicked from its end to its top',
    (tester) async {
      await tester.runAsync(loadRealFonts);
      // The run that warms up counts the rows, as counting takes time of its own.
      late List<int> times;
      final built = await _rowsBuilt(() async {
        times = await _flickThrough(tester);
      });
      for (var run = 0; run < _runs; run++) {
        final again = await _flickThrough(tester);
        expect(again, hasLength(times.length), reason: 'the frames of a run');
        for (final (frame, time) in again.indexed) {
          times[frame] = math.min(times[frame], time);
        }
      }
      final sum = times.reduce((a, b) => a + b), count = times.length;
      times.sort();
      debugPrint(
        'CHAT_SMOOTH $count frames, $built rows built, µs a frame: middle ${times[count ~/ 2]}, '
        'p90 ${times[count * 9 ~/ 10]}, p99 ${times[count * 99 ~/ 100]}, slowest ${times.last}, all the way up ${sum ~/ 1000} ms',
      );
      // Fewer rows than items: the chat folds, and makes its rows of them.
      if (built != _items) {
        final chat = ChatConversation(
          read: (_) async =>
              (events: _conversation(), hasMore: false, oldestCursor: null),
        );
        addTearDown(chat.dispose);
        await chat.open();
        _makeRows(chat);
      }
    },
    skip: !measures,
    // A phone makes none unless a screen reader is on.
    semanticsEnabled: false,
  );
}
