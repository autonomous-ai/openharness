import 'dart:async';
import 'dart:math';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';

typedef _Event = Map<String, dynamic>;

/// A random conversation: its computer writes, tells what it wrote a moment later, and makes a page as it is asked. Its
/// line dies and another comes, and reads fail.
class _Play {
  _Play(int seed, {this.again = false, this.dies = true, this.late = 90})
    : random = Random(seed);

  final Random random;

  /// Some words come again and again, but not where nothing tells one from another: "Done." after "Done." may be the one
  /// that the page has. The person's do so only while no page is on its way or has just landed.
  final bool again;

  /// Its line may die.
  final bool dies;

  /// The most milliseconds from what is written to it told.
  final int late;

  /// The records of a page, before it runs back to the message that began its turn.
  late final int size = 3 + random.nextInt(10);

  /// A turn is under way.
  bool works = false;

  late final FakeAsync time;
  late final ChatConversation chat;

  /// What a page is made of, and what waits to be told.
  final List<_Event> kept = [], untold = [];

  /// Each line and each time without one has its number, the odd ones the times without.
  int line = 0;

  /// The phone notices that the line died, and has the next one.
  Completer<void>? noticed, next;
  int reading = 0;
  Duration landed = Duration.zero;

  /// What happened, and what was drawn that should not have been.
  final List<String> log = [], wrong = [];

  Future<void> pause(int least, int most) => Future.delayed(
    Duration(milliseconds: least + random.nextInt(most - least + 1)),
  );

  void write(String type, Map<String, dynamic> payload) {
    final event = {'type': type, 'payload': payload};
    kept.add(event);
    says(event);
  }

  void says(_Event event) {
    log.add('${time.elapsed.inMilliseconds} says $event');
    untold.add(event);
    if (untold.length == 1) unawaited(tell());
  }

  /// The person's message begins a turn, or is typed into the one under way.
  void ask() {
    final said = {'content': words('q', 'go on')};
    if (works) return write('user_message', said);
    works = true;
    kept.add({'type': 'user_message', 'payload': said});
    says({
      'type': 'turn_started',
      'payload': {'userMessage': said['content']},
    });
  }

  /// The turn ends, or is stopped: that is told by the word that the agent is idle alone. No page has either.
  void rest({bool stopped = false}) {
    works = false;
    if (!stopped) says({'type': 'turn_ended', 'payload': <String, dynamic>{}});
    says({'type': 'agent_activity', 'payload': <String, dynamic>{}});
  }

  Future<void> tell() async {
    await pause(40, late);
    final told = [...untold], on = line;
    untold.clear();
    await pause(40, 40);
    if (on.isOdd || on != line) return;
    log.add('${time.elapsed.inMilliseconds} tells ${told.length}');
    for (final event in told) {
      chat.ingest(event['type'] as String, event['payload'] as _Event);
    }
  }

  Future<ChatHistoryPage> read(String? before) async {
    // The phone knows of no line: the question waits for the next.
    await next?.future;
    final on = line;
    reading++;
    await pause(45, 400);
    if (on.isOdd || on != line) {
      await noticed?.future;
      reading--;
      throw StateError('LINE');
    }
    final end = before == null ? kept.length : int.parse(before);
    var from = max(0, end - size);
    while (from > 0 && kept[from]['type'] != 'user_message') {
      from--;
    }
    final events = kept.sublist(from, end);
    log.add('${time.elapsed.inMilliseconds} makes the page $from..$end');
    // Made, it comes, though its line dies.
    await pause(40, 300);
    reading--;
    landed = time.elapsed;
    // The first is asked for again by a finger alone.
    if (chat.load == ChatLoad.loaded && random.nextInt(10) == 0) {
      throw StateError('TIMEOUT');
    }
    log.add('${time.elapsed.inMilliseconds} the page $from..$end lands');
    return (events: events, hasMore: from > 0, oldestCursor: '$from');
  }

  Future<void> die() async {
    line++;
    log.add('${time.elapsed.inMilliseconds} the line dies');
    noticed = Completer();
    await pause(0, 3000);
    next = Completer();
    chat.outOfHearing();
    noticed!.complete();
    await pause(10, 2000);
    line++;
    log.add('${time.elapsed.inMilliseconds} the next line');
    next!.complete();
    chat.outOfHearing();
  }

  String words(String name, String same) {
    final quiet =
        reading == 0 &&
        !chat.behind &&
        time.elapsed - landed > ChatConversation.lateFor;
    final last = kept.where((event) => event['type'] != 'user_message');
    final apart = name == 'a' && last.lastOrNull?['payload']['content'] != same;
    return again && (quiet || apart) && random.nextBool()
        ? same
        : '$name${kept.length}';
  }

  void step() {
    final what = random.nextInt(100);
    if (what < 7 && dies && line.isEven) {
      unawaited(die());
    } else if (what < 12) {
      chat.fallBehind();
    } else if (what < 17) {
      unawaited(chat.loadOlder());
    } else if (what < 42) {
      if (random.nextBool()) rest(stopped: random.nextInt(3) == 0);
      ask();
    } else if (what < 75) {
      write('text_delta', {'content': words('a', 'Done.')});
    } else {
      write('tool_start', {'id': 't${kept.length}', 'tool': 'Bash'});
    }
  }

  static String shown(ChatItem row) => row.toolId ?? row.text;
  List<String> get written => [
    for (final {'payload': _Event said} in kept) said['content'] ?? said['id'],
  ];

  /// What is drawn is a stretch of what was written, with none twice, missing or out of its place. While the chat is
  /// behind, the person's own messages may stand after it.
  void look() {
    final drawn = [
      for (final row in chat.rows)
        ...switch (row) {
          ChatRun(:final tools) => tools,
          ChatItem() => [row],
        },
    ];
    final all = '|${written.join('|')}|';
    while (drawn.isNotEmpty &&
        !all.contains('|${drawn.map(shown).join('|')}|')) {
      if (!chat.behind || drawn.last.role != ChatRole.user) {
        final rows = drawn.map(shown).join(', ');
        return wrong.add('${time.elapsed.inMilliseconds} shows $rows');
      }
      drawn.removeLast();
    }
  }

  void run(int steps) => fakeAsync((async) {
    time = async;
    chat = ChatConversation(
      read: read,
      now: () => DateTime(2026).add(async.elapsed),
    );
    for (var i = 0; i < 3; i++) {
      ask();
      write('text_delta', {'content': words('a', 'Done.')});
    }
    untold.clear();
    unawaited(chat.open());
    chat.addListener(() {
      if (chat.owesRead) unawaited(chat.catchUp());
      if (chat.load == ChatLoad.loaded) look();
    });
    for (var i = 0; i < steps; i++) {
      async.elapse(Duration(milliseconds: 50 + random.nextInt(3000)));
      step();
    }
    // It rests. A chat whose tries are used up is read again as somebody comes back to it.
    async.elapse(const Duration(seconds: 10));
    rest();
    async.elapse(const Duration(seconds: 10));
    while (chat.behind) {
      chat.fallBehind();
      async.elapse(const Duration(seconds: 10));
    }
    final rows = [...chat.items.map(shown)], all = written;
    final due = chat.hasMore ? all.sublist(all.length - rows.length) : all;
    expect(wrong, isEmpty, reason: log.join('\n'));
    expect(rows, due, reason: log.join('\n'));
  });
}

/// What the computer wrote is what the phone shows, at each moment and at rest (#6179).
void main() {
  for (final (what, play) in <(String, _Play Function(int))>[
    ('each said once', _Play.new),
    ('each said once, told late', (seed) => _Play(seed, late: 1000)),
    ('some said again', (seed) => _Play(seed, again: true)),
    (
      'some said again, told late, on one line',
      (seed) => _Play(seed, again: true, dies: false, late: 1000),
    ),
  ]) {
    test('random conversations, $what', () {
      for (var seed = 0; seed < 400; seed++) {
        play(seed).run(5 + seed % 30);
      }
    });
  }
}
