import 'dart:async';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';

typedef _Event = Map<String, dynamic>;

_Event _asks(String text) => {
  'type': 'user_message',
  'payload': {'content': text},
};
_Event _says(String text) => {
  'type': 'text_delta',
  'payload': {'content': text},
};
_Event _runs(String id) => {
  'type': 'tool_start',
  'payload': {'id': id, 'tool': 'Bash', 'input': id},
};
_Event _ends(String id) => {
  'type': 'tool_end',
  'payload': {'id': id},
};

/// [count] answers named after [name].
List<_Event> _many(int count, String name) => [
  for (var i = 0; i < count; i++) _says('$name$i'),
];

/// A conversation as its computer keeps it, [size] events a page, and its chat on the phone.
class _Talk {
  _Talk(this.kept, {this.size = 80, bool streamsText = false}) {
    chat = ChatConversation(read: _read, streamsText: streamsText);
  }

  final List<_Event> kept;
  final int size;
  late final ChatConversation chat;

  /// The cursor of each page asked for, null for the newest.
  final List<String?> reads = [];

  /// Each page comes once this has; and the reads asked for from now on that fail, by their number.
  Future<void>? comes;
  Set<int> fails = {};

  Future<ChatHistoryPage> _read(String? before) async {
    reads.add(before);
    final read = reads.length;
    final end = before == null ? kept.length : int.parse(before);
    final start = max(0, end - size);
    final events = kept.sublist(start, end);
    await comes;
    if (fails.contains(read)) throw StateError('TIMEOUT');
    return (events: events, hasMore: start > 0, oldestCursor: '$start');
  }

  /// Said on the computer while the phone doesn't hear it.
  void misses(List<_Event> events) => kept.addAll(events);

  /// Told live, and kept there too.
  void hears(List<_Event> events) {
    kept.addAll(events);
    told(events);
  }

  /// Told live alone.
  void told(List<_Event> events) {
    for (final event in events) {
      chat.ingest(event['type'] as String, event['payload'] as _Event);
    }
  }

  /// What the chat holds, and [drawn] what it shows of it: a run of tools as a list.
  List<String> get held => [for (final row in chat.items) row.text];
  List<Object> get drawn => [
    for (final row in chat.rows)
      switch (row) {
        ChatRun(:final tools) => [for (final tool in tools) tool.text],
        ChatItem(:final text) => text,
      },
  ];

  /// The page on the screen reads what the chat owes, once.
  Future<void> readsOwed() async {
    expect(chat.owesRead, isTrue);
    await chat.readAgain();
  }
}

Future<void> _settle() => Future<void>.delayed(Duration.zero);

/// A chat of one's own agent misses nothing that was said while the phone was away or its line was down (#6179).
void main() {
  group('on a new line', () {
    test('what was said meanwhile is there after the read the chat owes, in '
        'order and once', () async {
      final talk = _Talk([_asks('build'), _says('Built.')]);
      await talk.chat.open();
      expect(talk.chat.owesRead, isFalse);

      talk.chat.outOfHearing();
      talk.misses([_asks('push'), _runs('git push'), _says('Pushed.')]);
      await talk.readsOwed();
      expect(talk.held, ['build', 'Built.', 'push', 'git push', 'Pushed.']);
      expect(talk.chat.owesRead, isFalse);
      expect(talk.reads, [null, null]);
    });

    test('so is more than one page of it', () async {
      final talk = _Talk([_asks('build'), ..._many(4, 'a')], size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(12, 'b'));
      await talk.readsOwed();
      expect(talk.held, [
        'build',
        for (var i = 0; i < 4; i++) 'a$i',
        for (var i = 0; i < 12; i++) 'b$i',
      ]);
      expect(talk.reads, [null, null, '12', '7', '2']);
      expect(talk.chat.owesRead, isFalse);
    });

    test('what comes live is not shown before what came before it is read, '
        "and the person's own messages are", () async {
      final talk = _Talk([_asks('build'), _runs('make')]);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses([_says('Built.')]);
      const before = [
        'build',
        ['make'],
      ];
      expect(talk.drawn, before);
      talk.hears([_runs('ls'), _says('Two files.')]);
      expect(talk.drawn, before);
      talk.hears([_asks('push'), _runs('git push')]);
      expect(talk.drawn, [...before, 'push']);
      talk.hears([_asks('and tag it')]);
      expect(talk.drawn, [...before, 'push', 'and tag it']);

      await talk.readsOwed();
      expect(talk.drawn, [
        ...before,
        'Built.',
        ['ls'],
        'Two files.',
        'push',
        ['git push'],
        'and tag it',
      ]);
    });

    test('nothing was missed: the rows from after it simply appear, and the '
        'run goes on', () async {
      final talk = _Talk([_asks('build'), _runs('a')]);
      await talk.chat.open();
      final run = talk.chat.rows.last;
      talk.chat.outOfHearing();
      talk.hears([_runs('b'), _says('Built.')]);
      expect(talk.drawn, [
        'build',
        ['a'],
      ]);
      final heard = [...talk.chat.items];
      await talk.readsOwed();
      expect(talk.drawn, [
        'build',
        ['a', 'b'],
        'Built.',
      ]);
      expect(talk.chat.rows[1], same(run));
      expect(talk.chat.items, heard);
    });

    test('nobody sees the chat half read on the way back', () async {
      final talk = _Talk(_many(5, 'a'), size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(12, 'b'));
      final was = talk.drawn, seen = <int>{};
      talk.chat.addListener(() => seen.add(talk.drawn.length));
      await talk.readsOwed();
      expect(talk.reads.length, greaterThan(3));
      expect(seen, {was.length, was.length + 12});
    });

    test('the pages somebody read further up stay, and the one before them is '
        'asked for next', () async {
      final talk = _Talk(_many(20, 'a'), size: 5);
      await talk.chat.open();
      await talk.chat.loadOlder();
      final was = [...talk.chat.items];
      expect(talk.held.first, 'a10');
      talk.chat.outOfHearing();
      talk.misses(_many(7, 'b'));
      await talk.readsOwed();
      expect(talk.held, [
        for (var i = 10; i < 20; i++) 'a$i',
        for (var i = 0; i < 7; i++) 'b$i',
      ]);
      expect(talk.chat.items.take(10), was);
      expect(talk.chat.hasMore, isTrue);
      await talk.chat.loadOlder();
      expect(talk.reads.last, '10');
      expect(talk.held.first, 'a5');
    });

    test('five pages are not enough: the chat is what was read, and scrolling '
        'up reads on from there', () async {
      final talk = _Talk(_many(5, 'a'), size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(40, 'b'));
      await talk.readsOwed();
      expect(talk.reads, [null, null, '40', '35', '30', '25']);
      expect(talk.held, [for (var i = 15; i < 40; i++) 'b$i']);
      expect(talk.drawn, talk.held);
      expect(talk.chat.hasMore, isTrue);
      expect(talk.chat.owesRead, isFalse);
      await talk.chat.loadOlder();
      expect(talk.reads.last, '20');
      expect(talk.held.first, 'b10');
    });

    test('a page that begins inside what came live after the hole does not '
        'join there', () async {
      final talk = _Talk(_many(5, 'a'), size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(3, 'b'));
      talk.hears(_many(7, 'c'));
      await talk.readsOwed();
      expect(talk.reads, [null, null, '10', '5', '0']);
      expect(talk.held, [
        for (var i = 0; i < 5; i++) 'a$i',
        for (var i = 0; i < 3; i++) 'b$i',
        for (var i = 0; i < 7; i++) 'c$i',
      ]);
    });

    test('lost again before that read: the older hole is the one read back '
        'to', () async {
      final talk = _Talk(_many(5, 'a'), size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(3, 'b'));
      talk.hears(_many(3, 'c'));
      talk.chat.outOfHearing();
      talk.misses(_many(3, 'd'));
      talk.hears(_many(3, 'e'));
      expect(talk.drawn, [for (var i = 0; i < 5; i++) 'a$i']);
      await talk.readsOwed();
      expect(talk.held, [
        for (var i = 0; i < 5; i++) 'a$i',
        for (final name in ['b', 'c', 'd', 'e'])
          for (var i = 0; i < 3; i++) '$name$i',
      ]);
      expect(talk.drawn, talk.held);
    });

    test('told lost three times, one line is one read', () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.chat.addListener(() {
        if (talk.chat.owesRead) unawaited(talk.chat.readAgain());
      });
      for (var i = 0; i < 3; i++) {
        talk.chat.outOfHearing();
      }
      await _settle();
      expect(talk.reads, [null, null]);
      expect(talk.chat.owesRead, isFalse);
    });

    test('a page further back that can not be read: nothing changes, and it is '
        'one read that failed', () async {
      final talk = _Talk(_many(5, 'a'), size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(12, 'b'));
      talk.hears([_asks('go on')]);
      final was = [...talk.chat.items], drawn = talk.drawn;
      talk.fails = {3};
      await talk.chat.readAgain();
      expect(talk.reads, [null, null, '13']);
      expect(talk.chat.items, was);
      expect(talk.drawn, drawn);
    });

    test('a chat with no rows as the line went: what came meanwhile is over '
        'what comes since', () async {
      final talk = _Talk([]);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses([_asks('build'), _says('Built.')]);
      talk.hears([_asks('push'), _says('Pushed.')]);
      expect(talk.drawn, ['push']);
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'Built.', 'push', 'Pushed.']);
    });

    test('a chat with no rows as the line went has the older pages of what '
        'came', () async {
      final talk = _Talk([], size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(3, 'a'));
      // The newest page begins at the second of these.
      talk.hears(_many(6, 'b'));
      await talk.readsOwed();
      expect(talk.reads, [null, null]);
      expect(talk.held, [for (var i = 1; i < 6; i++) 'b$i']);
      expect(talk.chat.hasMore, isTrue);
      await talk.chat.loadOlder();
      expect(talk.held.take(5), ['a0', 'a1', 'a2', 'b0', 'b1']);
    });

    test('streamed words never go on in the answer from before it', () async {
      final talk = _Talk([_asks('build')], streamsText: true);
      await talk.chat.open();
      talk.told([_says('It ')]);
      talk.chat.outOfHearing();
      talk.told([_says('ran '), _says('well.')]);
      expect(talk.held, ['build', 'It ', 'ran well.']);
      expect(talk.drawn, ['build', 'It ']);
      talk.misses([_says('It built, and ran well.')]);
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'It built, and ran well.']);
      talk.told([_says(' Done.')]);
      expect(talk.drawn, ['build', 'It built, and ran well. Done.']);
    });

    test('a command that ran as the line went has its end from the page, and '
        'one that goes on after it runs', () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.hears([_runs('make')]);
      final make = talk.chat.items.last;
      talk.chat.outOfHearing();
      talk.misses([_ends('make')]);
      talk.hears([_runs('ls')]);
      expect(make.toolDone, isFalse);
      await talk.readsOwed();
      expect(talk.chat.items[1], same(make));
      expect(make.toolDone, isTrue);
      final ls = talk.chat.items.last;
      expect((ls.text, ls.toolDone, ls.toolOver), ('ls', false, false));
    });
  });
}
