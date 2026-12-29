import 'sample_harness.dart';
import 'sample_screen.dart';

/// The session events a real engine records for one transcript [entry], oldest first, as
/// `session_get` gives them. [number] is the entry's number in its harness
/// ([SampleHarness.firstNumber] onward), so a tool's id never moves as the front drops off.
List<Map<String, dynamic>> sampleEventsOf(SampleEntry entry, int number) {
  final id = 'sample-tool-$number';
  Map<String, dynamic> event(String type, Map<String, dynamic> payload) => {
    'type': type,
    'payload': payload,
  };
  List<Map<String, dynamic>> toolEvents(
    String name,
    Map<String, dynamic> input, {
    bool? isError,
  }) => [
    event('tool_start', {'id': id, 'tool': name, 'input': input}),
    event('tool_end', {'id': id, 'isError': ?isError}),
  ];
  String code(List<DiffLine> lines, String sign) => [
    for (final line in lines)
      if (line.sign == ' ' || line.sign == sign) line.code,
  ].join('\n');

  return switch (entry) {
    UserEntry(:final text) => [
      event('user_message', {'content': text}),
    ],
    SayEntry(:final text) => [
      event('text_delta', {'content': text}),
    ],
    ToolEntry(:final tool, :final arg, :final outcome) => toolEvents(tool, {
      switch (tool) {
        'Bash' => 'command',
        'Read' || 'Write' => 'file_path',
        _ => 'query',
      }: arg,
    }, isError: outcome != ToolOutcome.ok),
    DiffEntry(:final file, :final lines) => toolEvents('Edit', {
      'file_path': file,
      'old_string': code(lines, '-'),
      'new_string': code(lines, '+'),
    }),
    TodoEntry(:final items) => toolEvents('TodoWrite', {
      'todos': [
        for (final item in items)
          {'content': item.text, 'status': item.done ? 'completed' : 'pending'},
      ],
    }),
    // The chat has no row for a startup banner or a note.
    BannerEntry() || NoteEntry() => const [],
  };
}

/// One page of [harness]'s session, as `session_get` answers: the newest whole entries whose
/// events number at most [limit] (at least one entry while any with events remain), ending before
/// entry number [before] (all when it is null or unreadable). A tool's start never comes without
/// its end, and the cursor is an entry number, so it reads the same as the front drops off.
Map<String, dynamic> sampleSessionPage(
  SampleHarness harness, {
  required int limit,
  String? before,
}) {
  final transcript = harness.transcript;
  final first = harness.firstNumber;
  final end = switch (int.tryParse(before ?? '')) {
    final number? => (number - first).clamp(0, transcript.length),
    null => transcript.length,
  };
  final picked = <List<Map<String, dynamic>>>[];
  var count = 0;
  var start = end;
  while (start > 0) {
    final events = sampleEventsOf(transcript[start - 1], first + start - 1);
    if (events.isNotEmpty && count > 0 && count + events.length > limit) break;
    picked.add(events);
    count += events.length;
    start--;
  }
  return {
    'events': [for (final events in picked.reversed) ...events],
    'hasMore': transcript
        .take(start)
        .indexed
        .any((item) => sampleEventsOf(item.$2, first + item.$1).isNotEmpty),
    'oldestCursor': '${first + start}',
  };
}
