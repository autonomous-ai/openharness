import 'dart:async';
import 'dart:math';

import 'package:fake_async/fake_async.dart';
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
_Event _runs(String id, [String? input]) => {
  'type': 'tool_start',
  'payload': {'id': id, 'tool': 'Bash', 'input': input ?? id},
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
  _Talk(
    this.kept, {
    this.size = 80,
    bool streamsText = false,
    bool saysStartTwice = false,
  }) {
    chat = ChatConversation(
      read: _read,
      streamsText: streamsText,
      saysStartTwice: saysStartTwice,
      now: () => now,
    );
  }

  DateTime now = DateTime(2026);
  final List<_Event> kept;
  final int size;
  late final ChatConversation chat;

  /// The cursor of each page asked for, null for the newest.
  final List<String?> reads = [];

  /// Each page asked for from now on comes once this has.
  Future<void>? comes;

  /// The reads that fail, by their number; and whether all do as they come.
  Set<int> fails = {};
  bool readable = true;

  Future<ChatHistoryPage> _read(String? before) async {
    reads.add(before);
    final read = reads.length;
    final end = before == null ? kept.length : int.parse(before);
    final start = max(0, end - size);
    final events = kept.sublist(start, end);
    await comes;
    if (fails.contains(read) || !readable) throw StateError('TIMEOUT');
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

  /// What the chat owes is read, once.
  Future<void> readsOwed() async {
    expect(chat.owesRead, isTrue);
    await chat.catchUp();
  }

  /// The chat is on the screen: its page reads what it owes, whenever it does.
  void isShown() => chat.addListener(() {
    if (chat.owesRead) unawaited(chat.catchUp());
  });
}

Future<void> _settle() => Future<void>.delayed(Duration.zero);

const _turnEnded = <_Event>[
  {'type': 'turn_ended', 'payload': <String, dynamic>{}},
];

/// Idle, which comes after a turn's end too, and in its place where the turn was cancelled.
const _idle = <_Event>[
  {'type': 'agent_activity', 'payload': <String, dynamic>{}},
];
_Event _starts(String text) => {
  'type': 'turn_started',
  'payload': {'userMessage': text},
};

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
      expect(talk.reads, [null, null, '12', '7']);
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
      expect(talk.reads, [null, null, '10', '5']);
      expect(talk.held, [
        for (var i = 0; i < 5; i++) 'a$i',
        for (var i = 0; i < 3; i++) 'b$i',
        for (var i = 0; i < 7; i++) 'c$i',
      ]);
    });

    test(
      'a page that begins in the words of two rows from before the hole, said '
      'again after it, does not join there',
      () async {
        final had = [
          _asks('build'),
          _says('Built.'),
          _asks('go on'),
          _says('Done.'),
          _asks('push'),
          _says('Pushed.'),
        ];
        final talk = _Talk(had, size: 6);
        await talk.chat.open();
        talk.chat.outOfHearing();
        talk.misses([
          _asks('test'),
          _says('Tested.'),
          _asks('go on'),
          _says('Done.'),
          ..._many(4, 'a'),
        ]);
        await talk.readsOwed();
        expect(talk.reads, [null, null, '8']);
        expect(talk.held, [
          for (final event in talk.kept)
            (event['payload'] as _Event)['content'],
        ]);
      },
    );

    test('nor one that begins in the words of the last two: the page before it '
        'shows that they are others', () async {
      final talk = _Talk([
        _asks('build'),
        _says('Built.'),
        _asks('go on'),
        _says('Done.'),
      ], size: 6);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses([
        _asks('fix the login'),
        _says('The login is fixed.'),
        _asks('go on'),
        _says('Done.'),
        ..._many(4, 'a'),
      ]);
      await talk.readsOwed();
      expect(talk.reads, [null, null, '6']);
      expect(talk.held, [
        for (final event in talk.kept) (event['payload'] as _Event)['content'],
      ]);
      expect(talk.chat.hasMore, isFalse);
    });

    test('or that they are the same ones, and no more is read', () async {
      for (final older in [false, true]) {
        final talk = _Talk(_many(30, 'a'), size: 5);
        await talk.chat.open();
        if (older) await talk.chat.loadOlder();
        final was = [...talk.chat.items], reads = talk.reads.length;
        talk.chat.outOfHearing();
        talk.misses(_many(3, 'b'));
        await talk.readsOwed();
        expect(talk.reads.skip(reads), [null, '28']);
        // That page may go further back than the chat did.
        expect(talk.held, [
          for (var i = older ? 20 : 23; i < 30; i++) 'a$i',
          for (var i = 0; i < 3; i++) 'b$i',
        ]);
        expect(talk.chat.items.toSet(), containsAll(was));
        expect(talk.chat.startsAnew, 0);
        await talk.chat.loadOlder();
        expect(talk.reads.last, older ? '20' : '23');
      }
    });

    test('a page that begins in a third row too, or in a tool, or that is all '
        'there is, joins with no other read', () async {
      for (final (had, missed) in [
        (_many(20, 'a'), 2),
        ([..._many(18, 'a'), _runs('make'), _says('Built.')], 3),
        ([..._many(18, 'a'), _says('I build.'), _runs('make')], 3),
        (_many(2, 'a'), 3),
      ]) {
        final talk = _Talk(had, size: 5);
        await talk.chat.open();
        final was = talk.held;
        talk.chat.outOfHearing();
        talk.misses(_many(missed, 'b'));
        await talk.readsOwed();
        expect(talk.reads, [null, null]);
        expect(talk.held, [...was, for (var i = 0; i < missed; i++) 'b$i']);
      }
    });

    test(
      'an answer in pieces that grew meanwhile is met as it is, and the pages '
      'further up stay',
      () async {
        final talk = _Talk(
          [
            ..._many(4, 'a').expand((a) => [_asks('go'), a]),
            _asks('build'),
          ],
          size: 5,
          streamsText: true,
        );
        await talk.chat.open();
        await talk.chat.loadOlder();
        talk.hears([_says('It bui')]);
        final was = [...talk.chat.items];
        talk.chat.outOfHearing();
        talk.kept.last = _says('It built.');
        talk.misses([_asks('push')]);
        await talk.readsOwed();
        expect(talk.reads, [null, '4', null]);
        expect(talk.chat.items.take(was.length), was);
        expect(talk.held.skip(was.length - 1), ['It built.', 'push']);
      },
    );

    // A command that ended in the background begins a turn, told with a line of its own.
    test('lost right after one, which no page has: whether rows are missing is '
        'not known, so five pages are read, and the chat is those', () async {
      final talk = _Talk(_many(40, 'a'), size: 5);
      await talk.chat.open();
      talk
        ..told([_starts('The build finished.')])
        ..chat.outOfHearing()
        ..misses(_many(2, 'b'));
      await talk.readsOwed();
      expect(talk.reads, [null, null, '37', '32', '27', '22']);
      expect(talk.held, [for (var i = 17; i < 40; i++) 'a$i', 'b0', 'b1']);
      expect(talk.chat.startsAnew, 1);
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

    test('lost during that read, and the page has what is told next: each row '
        'is there once', () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.chat.outOfHearing();
      final page = Completer<void>();
      talk.comes = page.future;
      // The question waited for the next line, so the page is newer than the loss.
      talk.misses([_says('Built.'), _runs('test'), _asks('push')]);
      final read = talk.chat.catchUp();
      await _settle();
      talk.chat.outOfHearing();
      talk.told([_starts('push')]);
      page.complete();
      await read;
      expect(talk.held, ['build', 'Built.', 'test', 'push']);
      await talk.readsOwed();
      expect(talk.held, ['build', 'Built.', 'test', 'push']);
    });

    test('told lost three times, one line is one read', () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.isShown();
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
      expect(await talk.chat.catchUp(), isFalse);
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

  group('fallen behind on a line that was kept', () {
    test('a chat shows what comes live at once, and is read once', () async {
      final talk = _Talk([_asks('build'), _runs('a')]);
      await talk.chat.open();
      talk.chat.fallBehind();
      expect(talk.chat.behind, isTrue);
      talk.hears([_runs('b'), _says('Built.')]);
      final live = [
        'build',
        ['a', 'b'],
        'Built.',
      ];
      expect(talk.drawn, live);
      await talk.readsOwed();
      expect(talk.drawn, live);
      expect(talk.reads, [null, null]);
      expect(talk.chat.behind, isFalse);
      expect(talk.chat.owesRead, isFalse);
    });

    for (final times in [1, 3]) {
      test('$times times while a page is read: it lands, and exactly one more '
          'is read after it', () async {
        final talk = _Talk([_asks('build')]);
        await talk.chat.open();
        talk
          ..isShown()
          ..chat.fallBehind();
        final page = Completer<void>();
        talk.comes = page.future;
        await _settle();
        expect(talk.reads, [null, null]);
        talk.comes = null;
        for (var i = 0; i < times; i++) {
          talk.chat.fallBehind();
          await _settle();
        }
        expect(talk.reads, [null, null]);
        var landed = 0;
        talk.chat.addListener(() {
          if (talk.reads.length == 2) landed++;
        });
        page.complete();
        await _settle();
        expect(landed, greaterThan(0));
        expect(talk.reads, [null, null, null]);
        expect(talk.chat.behind, isFalse);
      });
    }

    test('and lost while a page is read: that page is there as it lands, what '
        'came after the line went is not, and the chat stays behind', () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      final page = Completer<void>();
      talk.comes = page.future;
      final read = talk.chat.readAgain();
      await _settle();
      talk.told([_says('Built.')]);
      talk.chat.outOfHearing();
      talk.told([_says('Pushed.')]);
      page.complete();
      await read;
      expect(talk.held, ['build', 'Built.', 'Pushed.']);
      expect(talk.drawn, ['build', 'Built.']);
      expect(talk.chat.behind, isTrue);
      talk.misses([_says('Built.'), _says('Tested.'), _says('Pushed.')]);
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'Built.', 'Tested.', 'Pushed.']);
    });
  });

  // The computer's page has a message a moment after it told it.
  group("the person's own message, sent on return,", () {
    /// A chat of [had] on a new line, on which [missed] was never told.
    Future<_Talk> back(
      List<_Event> had, {
      List<_Event> missed = const [],
      int size = 80,
      bool saysStartTwice = false,
    }) async {
      final talk = _Talk(had, size: size, saysStartTwice: saysStartTwice);
      await talk.chat.open();
      talk
        ..chat.outOfHearing()
        ..misses(missed);
      return talk;
    }

    test('is there all along, once, and last where the page does not have it '
        'yet', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      talk.told([_starts('push')]);
      final seen = <int>{};
      talk.chat.addListener(
        () => seen.add(talk.drawn.where((row) => row == 'push').length),
      );
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'Built.', 'push']);
      expect(seen, {1});
      talk.misses([_asks('push')]);
      talk.hears([_says('Pushed.')]);
      talk.chat.fallBehind();
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'Built.', 'push', 'Pushed.']);
    });

    test('is there once where the page has it', () async {
      for (final since in [
        <_Event>[],
        [_says('On it.')],
      ]) {
        final talk = await back([_asks('build')], missed: [_says('Built.')]);
        talk
          ..misses([_asks('push'), ...since])
          ..told([_starts('push'), ...since]);
        final row = talk.chat.items[1];
        await talk.readsOwed();
        expect(talk.drawn, [
          'build',
          'Built.',
          'push',
          if (since.isNotEmpty) 'On it.',
        ]);
        expect(talk.chat.items[2], same(row));
      }
    });

    test('is there once, and before a newer one that the page has, told later '
        'or never', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      talk
        ..hears([_asks('push')])
        ..misses([_asks('and tag it')]);
      await talk.readsOwed();
      expect(talk.held, ['build', 'Built.', 'push', 'and tag it']);
      talk.told([_starts('and tag it')]);
      expect(talk.held, ['build', 'Built.', 'push', 'and tag it']);
    });

    for (final (what, had, missed, live, page, shown)
        in <
          (
            String,
            List<String>,
            List<String>,
            List<String>,
            List<String>,
            List<String>,
          )
        >[
          (
            'asked before and answered, and not in the page now',
            ['go on', 'Done.'],
            ['Tested.'],
            [],
            [],
            ['go on', 'Done.', 'Tested.', 'go on'],
          ),
          (
            'asked before and answered, and in the page now',
            ['go on', 'Done.'],
            ['Tested.'],
            [],
            ['go on'],
            ['go on', 'Done.', 'Tested.', 'go on'],
          ),
          (
            'the only row before, and not in the page now',
            ['go on'],
            [],
            [],
            [],
            ['go on', 'go on'],
          ),
          (
            'the only row before, and in the page now',
            ['go on'],
            [],
            [],
            ['go on'],
            ['go on', 'go on'],
          ),
          (
            'asked and answered on this line already, and not in the page now',
            ['build'],
            ['Built.'],
            ['go on', 'Done.'],
            [],
            ['build', 'Built.', 'go on', 'Done.', 'go on'],
          ),
          (
            'asked and answered on this line already, and in the page now',
            ['build'],
            ['Built.'],
            ['go on', 'Done.'],
            ['go on'],
            ['build', 'Built.', 'go on', 'Done.', 'go on'],
          ),
          (
            'asked meanwhile on the computer, and in the page now',
            ['build'],
            ['go on', 'Done.'],
            [],
            ['go on'],
            ['build', 'go on', 'Done.', 'go on'],
          ),
        ]) {
      test('in the words of one $what: both are there', () async {
        // An answer has a capital.
        _Event said(String text) =>
            text[0] == text[0].toUpperCase() ? _says(text) : _asks(text);
        final talk = await back(
          [...had.map(said)],
          missed: [...missed.map(said)],
        );
        talk
          ..hears([...live.map(said)])
          ..misses([...page.map(said)])
          ..told([_starts('go on')]);
        final row = talk.chat.items.last;
        await talk.readsOwed();
        expect(talk.drawn, shown);
        expect(talk.chat.items.last, same(row));
        // The same words again are another message.
        talk.told([_starts('go on')]);
        expect(talk.drawn, [...shown, 'go on']);
      });
    }

    test('is what all that is told then comes after, whatever its '
        'words', () async {
      final talk = await back(
        [_asks('go on'), _says('Done.')],
        missed: [_says('Tested.')],
      );
      talk.told([_starts('go on')]);
      await talk.readsOwed();
      talk.told([_says('Done.')]);
      expect(talk.drawn, ['go on', 'Done.', 'Tested.', 'go on', 'Done.']);
    });

    for (final (what, had, missed, next)
        in <(String, List<_Event>, List<_Event>, String)>[
          (
            'said once more, is there twice',
            [_asks('build'), _says('Built.')],
            [],
            'go on',
          ),
          (
            'said once more on the next line, is there twice',
            [_asks('build'), _says('Built.')],
            [_says('Tested.')],
            'go on',
          ),
          (
            'is there once, with one after it in the words of an older one',
            [_asks('push'), _says('Done.'), _asks('go on'), _says('Done.')],
            [],
            'push',
          ),
        ]) {
      test('$what, told while the page is read', () async {
        final talk = _Talk([...had], size: 4);
        await talk.chat.open();
        talk
          ..chat.fallBehind()
          ..hears([_asks('go on')]);
        if (missed.isNotEmpty) talk.chat.outOfHearing();
        talk.misses([...missed, _asks(next)]);
        final all = [
          for (final {'payload': _Event said} in talk.kept) said['content'],
        ];
        final page = Completer<void>();
        talk.comes = page.future;
        final read = talk.chat.catchUp();
        await _settle();
        talk.told([_asks(next)]);
        page.complete();
        await read;
        expect(talk.held, all);
      });
    }

    test('stands before what is told while the page is read', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      talk.told([_starts('push')]);
      final page = Completer<void>();
      talk.comes = page.future;
      final read = talk.chat.catchUp();
      await _settle();
      talk.told([_says('On it.'), _asks('and tag it')]);
      page.complete();
      await read;
      expect(talk.drawn, ['build', 'Built.', 'push', 'On it.', 'and tag it']);
    });

    test('is there once where the page has it and what was told while that was '
        'read', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      final since = [_says('On it.'), _asks('and tag it'), _says('Tagged.')];
      talk
        ..misses([_asks('push'), ...since])
        ..told([_starts('push')]);
      final page = Completer<void>();
      talk.comes = page.future;
      final read = talk.chat.catchUp();
      await _settle();
      talk.told(since);
      page.complete();
      await read;
      expect(talk.drawn, [
        'build',
        'Built.',
        'push',
        'On it.',
        'and tag it',
        'Tagged.',
      ]);
    });

    test('ends the command that the page ends on', () async {
      final talk = await back([_asks('build')], missed: [_runs('make')]);
      talk.told([_starts('push')]);
      await talk.readsOwed();
      expect(talk.held, ['build', 'make', 'push']);
      expect(talk.chat.items[1].toolOver, isTrue);
    });

    test('said twice by its engine is one row, read between the two', () async {
      final talk = await back(
        [_asks('build')],
        missed: [_says('Built.')],
        saysStartTwice: true,
      );
      talk.told([_starts('push')]);
      await talk.readsOwed();
      talk.told([_asks('push')]);
      expect(talk.drawn, ['build', 'Built.', 'push']);
    });

    test('said twice by its engine is one row, the second time while the page '
        'is read', () async {
      final talk = await back(
        [_asks('build')],
        missed: [_says('Built.')],
        saysStartTwice: true,
      );
      talk.told([_starts('push')]);
      final page = Completer<void>();
      talk.comes = page.future;
      final read = talk.chat.catchUp();
      await _settle();
      talk.told([_asks('push')]);
      page.complete();
      await read;
      expect(talk.drawn, ['build', 'Built.', 'push']);
    });

    test('stays where the line went again before the page was read', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      talk
        ..told([_starts('push')])
        ..chat.outOfHearing();
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'Built.', 'push']);
    });

    test('is there once where the line went again since, and the computer went '
        'on past it', () async {
      final talk = await back([_asks('build')], missed: [_says('Built.')]);
      talk
        ..hears([_asks('push')])
        ..chat.outOfHearing()
        ..misses([_says('Pushed.'), _asks('and tag it'), _says('Tagged.')]);
      await talk.readsOwed();
      expect(talk.drawn, [
        'build',
        'Built.',
        'push',
        'Pushed.',
        'and tag it',
        'Tagged.',
      ]);
    });

    test('stays on a line that was kept too', () async {
      final talk = _Talk([_asks('go on'), _says('Done.')]);
      await talk.chat.open();
      talk
        ..now = talk.now.add(ChatConversation.lateFor)
        ..chat.fallBehind()
        ..told([_starts('go on')]);
      await talk.readsOwed();
      expect(talk.drawn, ['go on', 'Done.', 'go on']);
    });

    test(
      'goes where it was heard before the chat fell behind, or the page went '
      'on past it',
      () async {
        final before = _Talk([_asks('build')]);
        await before.chat.open();
        before
          ..told([_starts('push')])
          ..chat.fallBehind();
        await before.readsOwed();
        expect(before.drawn, ['build']);

        // The conversation has it in other words.
        final past = await back([_asks('build')]);
        past
          ..misses([_asks('push it')])
          ..told([_starts('/push')])
          ..hears([_says('Pushed.')]);
        await past.readsOwed();
        expect(past.drawn, ['build', 'push it', 'Pushed.']);
      },
    );

    test('goes with what is not read back to: it stays last only where it was '
        'heard since the chat fell behind', () async {
      for (final (lost, last) in [(true, 'b39'), (false, 'push')]) {
        final talk = await back([_asks('build')], missed: [], size: 5);
        if (lost) talk.hears([_asks('push')]);
        talk.chat.outOfHearing();
        talk.misses(_many(40, 'b'));
        if (!lost) talk.told([_starts('push')]);
        await talk.readsOwed();
        expect(talk.reads.length, 1 + ChatConversation.maxFilled);
        expect(talk.held.last, last);
      }
    });

    test('that no page has goes once the chat is read again', () async {
      final talk = await back([_asks('build')]);
      talk.told([_starts('/push')]);
      await talk.readsOwed();
      expect(talk.drawn, ['build', '/push']);
      // The conversation has it in other words.
      talk
        ..misses([_asks('push it'), _says('Pushed.')])
        ..chat.fallBehind();
      await talk.readsOwed();
      expect(talk.drawn, ['build', 'push it', 'Pushed.']);
    });

    test('begins the turn that the computer picked back up: once, with what it '
        'did since', () async {
      final talk = await back(
        [_asks('build')],
        missed: [_asks('push'), _runs('git push'), _asks('and tag it')],
      );
      talk.told([
        {
          'type': 'turn_started',
          'payload': {'userMessage': 'push', 'replay': true},
        },
      ]);
      await talk.readsOwed();
      expect(talk.drawn, [
        'build',
        'push',
        ['git push'],
        'and tag it',
      ]);
    });

    test(
      'is not taken for one in the same words that is further back than what '
      'was read',
      () async {
        final talk = await back(
          [_asks('go on'), ..._many(4, 'a')],
          missed: _many(40, 'b'),
          size: 5,
        );
        talk.hears([_asks('go on'), _says('On it.')]);
        await talk.readsOwed();
        expect(talk.held, [
          for (var i = 17; i < 40; i++) 'b$i',
          'go on',
          'On it.',
        ]);
      },
    );
  });

  group('a read that fails', () {
    const wait = ChatConversation.tryAgainAfter;
    const maxTries = ChatConversation.maxTries;

    /// A chat that is loaded and on the screen, and can not be read from now on.
    _Talk unreadable(FakeAsync async) {
      final talk = _Talk([_asks('build')]);
      unawaited(talk.chat.open());
      async.flushMicrotasks();
      return talk
        ..isShown()
        ..reads.clear()
        ..readable = false;
    }

    test('is tried again after its time, and no more once one lands', () {
      fakeAsync((async) {
        final talk = unreadable(async)..chat.outOfHearing();
        async.flushMicrotasks();
        expect(talk.reads, hasLength(1));
        expect(talk.chat.owesRead, isFalse, reason: 'it waits');
        async.elapse(wait - const Duration(milliseconds: 1));
        expect(talk.reads, hasLength(1));
        async.elapse(const Duration(milliseconds: 1));
        expect(talk.reads, hasLength(2));

        talk
          ..misses([_says('Built.')])
          ..readable = true;
        expect(talk.chat.behind, isTrue);
        async.elapse(wait);
        expect(talk.reads, hasLength(3));
        expect(talk.held, ['build', 'Built.']);
        expect(talk.chat.behind, isFalse);
        expect(async.pendingTimers, isEmpty);
      });
    });

    test('is tried $maxTries times a line, then no more: the chat ends where '
        'the line went, and a new line tries again', () {
      fakeAsync((async) {
        final talk = unreadable(async)
          ..chat.outOfHearing()
          ..hears([_says('Built.')]);
        async.elapse(wait * 10);
        expect(talk.reads, hasLength(maxTries));
        expect(talk.chat.owesRead, isFalse);
        expect(talk.chat.behind, isTrue);
        expect(talk.drawn, ['build']);
        expect(talk.chat.load, ChatLoad.loaded);
        expect(async.pendingTimers, isEmpty);

        talk.chat.outOfHearing();
        async.elapse(wait * 10);
        expect(talk.reads, hasLength(2 * maxTries));
        expect(async.pendingTimers, isEmpty);

        talk
          ..readable = true
          ..chat.fallBehind();
        async.flushMicrotasks();
        expect(talk.drawn, ['build', 'Built.']);
        expect(talk.chat.behind, isFalse);
      });
    });

    test('is tried once more at the end of each turn heard after that, '
        'however often that is told', () {
      fakeAsync((async) {
        final talk = unreadable(async)..chat.outOfHearing();
        async.elapse(wait * 10);
        var reads = maxTries;
        expect(talk.reads, hasLength(reads));
        for (final (what, turn, asks) in [
          // It began before the line was there.
          ('ends', _turnEnded, 1),
          ('that end again', _turnEnded, 0),
          ('is idle', _idle, 0),
          ('runs', [_starts('push'), _runs('git push')], 0),
          ('ends', _turnEnded, 1),
          ('is idle', _idle, 0),
          ('runs', [_starts('and tag it')], 0),
          ('is cancelled', _idle, 1),
          ('that end after it', _turnEnded, 0),
        ]) {
          talk.told(turn);
          async.elapse(wait * 10);
          expect(talk.reads, hasLength(reads += asks), reason: what);
          expect(async.pendingTimers, isEmpty);
        }
        talk
          ..readable = true
          ..misses([_says('Built.')])
          ..told([_starts('and rest'), ..._turnEnded]);
        async.flushMicrotasks();
        expect(talk.chat.behind, isFalse);
        expect(talk.drawn, contains('Built.'));
      });
    });

    test('is tried once more at the end of a turn on the new line too, where '
        'the last thing heard on the old one was such an end', () {
      fakeAsync((async) {
        final talk = unreadable(async);
        for (final reads in [maxTries + 1, 2 * (maxTries + 1)]) {
          talk.chat.outOfHearing();
          async.elapse(wait * 10);
          talk.told(_turnEnded);
          async.elapse(wait * 10);
          expect(talk.reads, hasLength(reads));
        }
      });
    });

    test('from before the line went is no try on the new one', () {
      fakeAsync((async) {
        final talk = unreadable(async);
        final page = Completer<void>();
        talk
          ..comes = page.future
          ..chat.fallBehind();
        async.flushMicrotasks();
        expect(talk.reads, hasLength(1));
        talk
          ..comes = null
          ..chat.outOfHearing();
        page.complete();
        async.flushMicrotasks();
        expect(talk.reads, hasLength(2), reason: 'at once');
        async.elapse(wait * 10);
        expect(talk.reads, hasLength(1 + maxTries));
      });
    });

    test('is not waited for by a read asked for meanwhile', () {
      fakeAsync((async) {
        final talk = unreadable(async)..chat.outOfHearing();
        async.flushMicrotasks();
        expect(async.pendingTimers, hasLength(1));
        talk.readable = true;
        unawaited(talk.chat.catchUp());
        async.flushMicrotasks();
        expect(talk.chat.behind, isFalse);
        expect(async.pendingTimers, isEmpty);
        async.elapse(wait * 10);
        expect(talk.reads, hasLength(2));
      });
    });

    for (final (what, end) in <(String, void Function(ChatConversation))>[
      ('disposed', (chat) => chat.dispose()),
      ('forgotten', (chat) => chat.forget()),
    ]) {
      test('of a chat that is $what is not tried again', () {
        fakeAsync((async) {
          final talk = unreadable(async)..chat.outOfHearing();
          async.flushMicrotasks();
          expect(async.pendingTimers, hasLength(1));
          end(talk.chat);
          expect(async.pendingTimers, isEmpty);
          async.elapse(wait * 10);
          expect(talk.reads, hasLength(1));
        });
      });
    }

    test('of a chat that is disposed while it is read starts nothing', () {
      fakeAsync((async) {
        final page = Completer<void>();
        final talk = unreadable(async)
          ..comes = page.future
          ..chat.outOfHearing();
        async.flushMicrotasks();
        talk.chat.dispose();
        page.complete();
        async.flushMicrotasks();
        expect(async.pendingTimers, isEmpty);
      });
    });
  });

  group("a chat's first read", () {
    test(
      'whose line went goes on on the new line, and is no failure',
      () async {
        final talk = _Talk([_asks('build')])..isShown();
        final page = Completer<void>();
        talk
          ..comes = page.future
          ..fails = {1};
        final loads = <ChatLoad>{};
        talk.chat.addListener(() => loads.add(talk.chat.load));
        unawaited(talk.chat.open());
        await _settle();
        talk.chat.outOfHearing();
        talk.comes = null;
        page.complete();
        await _settle();
        expect(talk.reads, [null, null]);
        expect(loads, {ChatLoad.loading, ChatLoad.loaded});
        expect(talk.drawn, ['build']);
        expect(talk.chat.behind, isFalse);
      },
    );

    test(
      'whose line went and that lands all the same is read once more',
      () async {
        final talk = _Talk([_asks('build')])..isShown();
        final page = Completer<void>();
        talk.comes = page.future;
        unawaited(talk.chat.open());
        await _settle();
        talk.chat.outOfHearing();
        talk.misses([_says('Built.')]);
        talk.comes = null;
        page.complete();
        await _settle();
        expect(talk.reads, [null, null]);
        expect(talk.drawn, ['build', 'Built.']);
      },
    );

    test(
      'is owed until its new line is there, however long that takes',
      () async {
        final talk = _Talk([_asks('build')])..readable = false;
        final opening = talk.chat.open();
        talk.chat.outOfHearing();
        await opening;
        expect(talk.chat.load, ChatLoad.loading);
        expect(talk.chat.owesRead, isTrue);
        talk.readable = true;
        expect(await talk.chat.catchUp(), isTrue);
        expect(talk.chat.load, ChatLoad.loaded);
        expect(talk.chat.owesRead, isFalse);
      },
    );

    test('asked for by two at once is one read, and both hear what came of '
        'it', () async {
      final talk = _Talk([_asks('build')])..fails = {1, 2};
      final opening = talk.chat.open();
      talk.chat.outOfHearing();
      await opening;
      for (final read in [false, true]) {
        final asked = [talk.chat.catchUp(), talk.chat.catchUp()];
        expect(await Future.wait(asked), [read, read]);
      }
      expect(talk.reads, [null, null, null]);
    });

    test('has failed once its tries are used up, and a new line reads it '
        'again', () {
      fakeAsync((async) {
        final talk = _Talk([_asks('build')])
          ..isShown()
          ..readable = false;
        unawaited(talk.chat.open());
        talk.chat.outOfHearing();
        async.flushMicrotasks();
        for (var i = 1; i < ChatConversation.maxTries; i++) {
          expect(talk.chat.load, ChatLoad.loading);
          async.elapse(ChatConversation.tryAgainAfter);
        }
        expect(talk.reads, hasLength(1 + ChatConversation.maxTries));
        expect(talk.chat.load, ChatLoad.failed);
        expect(talk.chat.owesRead, isFalse);
        expect(async.pendingTimers, isEmpty);

        talk
          ..readable = true
          ..chat.outOfHearing();
        async.flushMicrotasks();
        expect(talk.chat.load, ChatLoad.loaded);
      });
    });

    test('that fails on a line that stood has failed at once, and is owed '
        'nothing', () async {
      final talk = _Talk([_asks('build')])
        ..isShown()
        ..readable = false;
      await talk.chat.open();
      expect(talk.chat.load, ChatLoad.failed);
      expect(talk.chat.owesRead, isFalse);
      await talk.chat.catchUp();
      expect(talk.reads, [null]);
    });

    test(
      'is not asked for twice while the messages that wait are looked for',
      () async {
        final look = Completer<void>();
        var reads = 0;
        final chat = ChatConversation(
          read: (_) async {
            if (++reads == 1) throw StateError('TIMEOUT');
            return (
              events: [_asks('build')],
              hasMore: false,
              oldestCursor: null,
            );
          },
          lookFirst: ({required anew}) => reads == 0 ? null : look.future,
        );
        chat.addListener(() {
          if (chat.owesRead) unawaited(chat.catchUp());
        });
        final opening = chat.open();
        chat.outOfHearing();
        await opening;
        await _settle();
        expect(reads, 1);
        look.complete();
        await _settle();
        expect(reads, 2);
        expect(chat.load, ChatLoad.loaded);
      },
    );
  });

  // The computer looks at such an engine's answer once a second and tells what is new in it. A page has the answer as it
  // is when the page is made: up to a second more than was told by then, and told after the page came.
  group('an answer told in pieces, read in the middle of it,', () {
    const full = 'It built, ran the tests twice and pushed.';

    /// A chat that is asked for its newest page once [full] was told up to [told], and gets one that has it up to
    /// [page]. It is told up to [cut] and then the rest, [held] of these two before the page comes. What it shows of
    /// the answer then, after each.
    Future<List<String>> shown(
      String line, {
      required int told,
      required int page,
      required int cut,
      required int held,
      String full = full,
    }) async {
      List<_Event> piece(int from, int to) => [
        if (to > from) _says(full.substring(from, to)),
      ];
      final talk = _Talk([_asks('build')], streamsText: true);
      if (line != 'its first') {
        await talk.chat.open();
        if (line == 'new') {
          talk
            ..told(piece(0, told ~/ 3))
            ..chat.outOfHearing()
            ..told(piece(told ~/ 2, told));
        } else {
          talk
            ..told(piece(0, told))
            ..chat.fallBehind();
        }
      }
      talk.misses(piece(0, page));
      final comes = Completer<void>();
      talk.comes = comes.future;
      final read = line == 'its first' ? talk.chat.open() : talk.chat.catchUp();
      await _settle();
      final pieces = [piece(told, cut), piece(cut, full.length)];
      pieces.take(held).forEach(talk.told);
      comes.complete();
      await read;
      String answer() => talk.held.skip(1).join('|');
      return [
        answer(),
        for (final rest in pieces.skip(held)) (talk..told(rest), answer()).$2,
      ];
    }

    for (final line in ['its first', 'kept', 'new']) {
      test('on $line line: each word is there once, at each moment, wherever '
          'the page ends', () async {
        final ends = [for (var i = 0; i < full.length; i += 4) i, full.length];
        for (final told in ends) {
          for (final page in ends.where((end) => end >= told)) {
            for (final cut in ends.where((end) => end >= told)) {
              for (var held = 0; held <= 2; held++) {
                final all = await shown(
                  line,
                  told: told,
                  page: page,
                  cut: cut,
                  held: held,
                );
                final where = 'told $told, page $page, cut $cut, held $held';
                expect(all.last, full, reason: where);
                var least = page;
                for (final text in all) {
                  expect(full, startsWith(text), reason: where);
                  expect(text.length, greaterThanOrEqualTo(least));
                  least = text.length;
                }
              }
            }
          }
        }
      });
    }

    test(
      'on a line that was kept is right to the letter in words that repeat',
      () async {
        const full = 'ha ha ha\n\n\nha haaa';
        for (var told = 1; told <= full.length; told++) {
          for (var page = told; page <= full.length; page++) {
            for (var cut = told; cut <= full.length; cut++) {
              for (var held = 0; held <= 2; held++) {
                final all = await shown(
                  'kept',
                  told: told,
                  page: page,
                  cut: cut,
                  held: held,
                  full: full,
                );
                expect(
                  all.last,
                  full,
                  reason: 'told $told, page $page, cut $cut, held $held',
                );
              }
            }
          }
        }
      },
    );

    test('read again before it was told as far as the page had it', () async {
      for (final heard in [0, 6, 12]) {
        for (final page in [20, 27]) {
          final talk = _Talk([_asks('build')], streamsText: true);
          _Event piece(int from, int to) => _says(full.substring(from, to));
          if (heard > 0) {
            await talk.chat.open();
            talk
              ..told([piece(0, heard)])
              ..chat.fallBehind();
          }
          talk.kept.add(piece(0, 20));
          await (heard > 0 ? talk.chat.catchUp() : talk.chat.open());
          talk
            ..told([piece(12, 16)].sublist(heard == 12 ? 0 : 1))
            ..kept.last = piece(0, page)
            ..chat.fallBehind();
          await talk.chat.catchUp();
          final from = heard == 12 ? 16 : heard;
          expect(talk.held.last, full.substring(0, page));
          talk.told([piece(from, 31), piece(31, full.length)]);
          expect(talk.held, ['build', full]);
        }
      }
    });

    test('of which the page has less than the chat: nothing that was there '
        'goes', () async {
      for (final held in [0, 1, 2]) {
        final all = await shown('kept', told: 20, page: 9, cut: 30, held: held);
        expect(all.first, startsWith(full.substring(0, 20)));
        expect(all.last, full);
      }
    });

    test('ends on a piece that the page has further up: it is there once the '
        'turn is over', () async {
      final talk = _Talk([
        _asks('build'),
        _says('Yes or no? I say'),
      ], streamsText: true);
      await talk.chat.open();
      talk.told([_says(' no'), ..._turnEnded]);
      expect(talk.held.last, 'Yes or no? I say no');
    });

    /// What the chat shows once [told] was told while [page] was read.
    Future<List<Object>> readWhile(
      List<_Event> page,
      List<_Event> told, {
      List<_Event> then = const [],
    }) async {
      final talk = _Talk([_asks('build')], streamsText: true);
      await talk.chat.open();
      talk
        ..told([_says('It ')])
        ..chat.fallBehind()
        ..misses(page);
      final comes = Completer<void>();
      talk.comes = comes.future;
      final read = talk.chat.catchUp();
      await _settle();
      talk.told(told);
      comes.complete();
      await read;
      talk.told(then);
      return talk.drawn;
    }

    test('goes on after a command that the page has: what was told before that '
        'is there once', () async {
      expect(
        await readWhile(
          [_says('It built.'), _runs('make'), _says('Now it ru')],
          [_says('built.'), _runs('make'), _says('Now ')],
          then: [_says('it runs.')],
        ),
        [
          'build',
          'It built.',
          ['make'],
          'Now it runs.',
        ],
      );
      expect(
        await readWhile(
          [_says('It built.'), _runs('make')],
          [_says('built.'), _runs('make')],
          then: [_says('Now it runs.')],
        ),
        [
          'build',
          'It built.',
          ['make'],
          'Now it runs.',
        ],
      );
    });

    test('ends at a command that the page does not have yet', () async {
      expect(
        await readWhile(
          [_says('It bui')],
          [_says('built.'), _runs('make'), _says('It bui')],
          then: [_says('lt.')],
        ),
        [
          'build',
          'It built.',
          ['make'],
          'It built.',
        ],
      );
    });

    test('ends at a message of the person that the page has: what was told '
        'before that is there once', () async {
      expect(
        await readWhile(
          [_says('It built.'), _asks('push'), _says('It pu')],
          [_says('built.'), ..._turnEnded, _starts('push'), _says('It ')],
          then: [_says('pushed.')],
        ),
        ['build', 'It built.', 'push', 'It pushed.'],
      );
    });

    test('ends where the line went while it was read, and the piece after that '
        'is of its own', () async {
      final talk = _Talk([_asks('build')], streamsText: true);
      await talk.chat.open();
      talk
        ..told([_says('It ')])
        ..misses([_says('It bui')]);
      final comes = Completer<void>();
      talk.comes = comes.future;
      final read = talk.chat.readAgain();
      await _settle();
      talk
        ..told([_says('built')])
        ..chat.outOfHearing()
        ..told([_says('built again.')]);
      comes.complete();
      await read;
      expect(talk.held, ['build', 'It built', 'built again.']);
      expect(talk.drawn, ['build', 'It built']);
      talk.told([_says(' Twice.'), ..._turnEnded]);
      expect(talk.held, ['build', 'It built', 'built again. Twice.']);
    });

    test(
      'read whole at the end of its turn leaves the next one alone',
      () async {
        final talk = _Talk([_asks('build')], streamsText: true);
        await talk.chat.open();
        talk
          ..told([_starts('build')])
          ..hears([_runs('make'), _says('It built.')])
          ..told(_turnEnded);
        expect(talk.chat.owesRead, isTrue);
        await talk.chat.catchUp();
        talk.told([_starts('again'), _says('It built.'), _says(' Again.')]);
        expect(talk.drawn, [
          'build',
          ['make'],
          'It built.',
          'again',
          'It built. Again.',
        ]);
      },
    );

    test('stays the row that somebody reads as it grew on a line that was '
        'lost', () async {
      final talk = _Talk([_asks('build')], streamsText: true);
      await talk.chat.open();
      talk.hears([_says('It bui')]);
      final row = talk.chat.items.last;
      talk
        ..chat.outOfHearing()
        ..hears([_says('lt.'), _asks('push')])
        ..misses([_runs('git push'), _says('It built.')]);
      await talk.readsOwed();
      expect(talk.held, [
        'build',
        'It built.',
        'push',
        'git push',
        'It built.',
      ]);
      expect(talk.chat.items[1], same(row));
      expect(talk.chat.startsAnew, 0);
    });

    test('stays the row it was where the page has more than was told, and as '
        'more is told while it is read', () async {
      for (final told in ['', 'bu', 'built.']) {
        final talk = _Talk([_asks('build')], streamsText: true);
        await talk.chat.open();
        talk
          ..hears([_says('It ')])
          ..chat.fallBehind()
          ..misses([_says('bui')]);
        final row = talk.chat.items.last;
        final comes = Completer<void>();
        talk.comes = comes.future;
        final read = talk.chat.catchUp();
        await _settle();
        if (told.isNotEmpty) talk.told([_says(told)]);
        comes.complete();
        await read;
        expect(talk.chat.items.last, same(row), reason: 'told "$told"');
        talk.told([
          if (told != 'built.') _says('built.'.substring(told.length)),
        ]);
        expect(talk.held, ['build', 'It built.']);
      }
    });

    test('is another in what is read where that does not reach back to '
        'it', () async {
      final talk = _Talk([_asks('build')], size: 5, streamsText: true);
      await talk.chat.open();
      talk.hears([_says('It ')]);
      final row = talk.chat.items.last;
      talk.chat.outOfHearing();
      for (var i = 0; i < 40; i++) {
        talk.misses([_asks('push$i'), _says('It pushed $i.')]);
      }
      await talk.readsOwed();
      expect(talk.held.first, 'It pushed 27.');
      expect(talk.chat.items.first, isNot(same(row)));
      expect(talk.chat.startsAnew, 1);
    });
  });

  group('told just after the page that has it landed,', () {
    /// A chat that came back to [page], none of which was told yet.
    Future<_Talk> back(List<_Event> page, {bool streamsText = false}) async {
      final talk = _Talk([_asks('build')], streamsText: streamsText);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(page);
      await talk.readsOwed();
      return talk;
    }

    ChatItem row(_Talk talk, String text) =>
        talk.chat.items.singleWhere((row) => row.text == text);

    test('a tool is there once, and still runs', () async {
      final talk = await back([_says('I build.'), _runs('make')]);
      talk.told([_runs('make')]);
      expect(talk.held, ['build', 'I build.', 'make']);
      expect(row(talk, 'make').toolOver, isFalse);
      talk.told([_ends('make')]);
      expect(row(talk, 'make').toolDone, isTrue);
    });

    test('a text is there once, and ends no tool that the page has after '
        'it', () async {
      final talk = await back([_says('I build.'), _runs('make')]);
      talk.told([_says('I build.')]);
      expect(talk.held, ['build', 'I build.', 'make']);
      expect(row(talk, 'make').toolOver, isFalse);
    });

    test('a text, a tool and a text are there once, and what is said then '
        'comes after them', () async {
      const page = ['build', 'I build.', 'make', 'Built.'];
      final talk = await back([
        _says('I build.'),
        _runs('make'),
        _says('Built.'),
      ]);
      for (final event in [_says('I build.'), _runs('make'), _says('Built.')]) {
        talk.told([event]);
        expect(talk.held, page);
      }
      talk.told([_runs('push'), _says('Pushed.')]);
      expect(talk.held, [...page, 'push', 'Pushed.']);
    });

    test('the same words said once more are another answer', () async {
      final talk = await back([_says('Done.')]);
      talk.told([_says('Done.')]);
      expect(talk.held, ['build', 'Done.']);
      talk.told([_says('Done.')]);
      expect(talk.held, ['build', 'Done.', 'Done.']);
    });

    test('so are they once the time for it is over, as are a tool with its id '
        "and the person's message", () async {
      final page = [_runs('make'), _says('Done.'), _asks('go on')];
      for (final (after, rows) in [
        (const Duration(milliseconds: 1999), <String>[]),
        (const Duration(seconds: 2), ['make', 'Done.', 'go on']),
      ]) {
        final talk = await back(page);
        talk.now = talk.now.add(after);
        talk.told([_runs('make'), _says('Done.'), _starts('go on')]);
        expect(talk.held, ['build', 'make', 'Done.', 'go on', ...rows]);
      }
    });

    test('words that an older row has too are there once more as soon as that '
        'time is over', () async {
      final talk = await back([_says('Done.'), _says('Pushed.')]);
      talk.told([_says('Done.')]);
      expect(talk.held, ['build', 'Done.', 'Pushed.']);
      talk.now = talk.now.add(const Duration(seconds: 2));
      talk.told([_runs('make')]);
      expect(talk.held, ['build', 'Done.', 'Pushed.', 'Done.', 'make']);
    });

    test('they are drawn then with nothing told after them, the '
        "person's message too", () {
      for (final event in [_says('Done.'), _starts('go on')]) {
        fakeAsync((async) {
          final page = [_asks('go on'), _says('Done.'), _asks('push')];
          final talk = _Talk([...page, _runs('make')]);
          unawaited(talk.chat.open());
          async.flushMicrotasks();
          talk.told([event]);
          final shown = ['go on', 'Done.', 'push', 'make'];
          var drawn = <String>[];
          void draw() => drawn = [
            for (final row in talk.drawn)
              row is List ? row.single as String : row as String,
          ];
          draw();
          talk.chat.addListener(draw);
          async.elapse(
            ChatConversation.lateFor - const Duration(milliseconds: 1),
          );
          expect(drawn, shown);
          async.elapse(const Duration(milliseconds: 1));
          final _Event said = event['payload'];
          expect(drawn, [...shown, said['content'] ?? said['userMessage']]);
        });
      }
    });

    test('but not in a chat that is behind, as the line may be gone with the '
        'rows after them: its read brings what is new', () {
      fakeAsync((async) {
        final talk = _Talk([_asks('build'), _says('Built.')]);
        unawaited(talk.chat.open());
        async.flushMicrotasks();
        talk
          ..told([_starts('build')])
          ..chat.fallBehind();
        async.elapse(ChatConversation.lateFor * 2);
        expect(talk.drawn, ['build', 'Built.']);
        talk.chat.outOfHearing();
        talk.misses([_asks('push')]);
        unawaited(talk.readsOwed());
        async.flushMicrotasks();
        expect(talk.drawn, ['build', 'Built.', 'push']);
      });
    });

    test('they are drawn as soon as the agent rests where the page has more of '
        'that turn', () async {
      final talk = await back([_says('Done.'), _says('Pushed.')]);
      talk.told([_says('Done.')]);
      var drawn = talk.drawn;
      expect(drawn, ['build', 'Done.', 'Pushed.']);
      talk.chat.addListener(() => drawn = talk.drawn);
      talk.told(_idle);
      expect(drawn, ['build', 'Done.', 'Pushed.', 'Done.']);
    });

    test('so are they on another line', () async {
      final talk = await back([_says('Done.')]);
      talk.chat.outOfHearing();
      talk.hears([_says('Done.')]);
      expect(talk.held, ['build', 'Done.', 'Done.']);
      await talk.readsOwed();
      expect(talk.held, ['build', 'Done.', 'Done.']);
    });

    test('each row is there once where the page is read again before the first '
        'of them is told, or right after it', () async {
      final told = [_says('Built.'), _runs('make'), _starts('push')];
      for (final first in [0, 1]) {
        final talk = await back(told.sublist(0, 2));
        talk
          ..told(told.sublist(0, first))
          ..misses([_asks('push')])
          ..chat.fallBehind();
        await talk.readsOwed();
        talk.told([...told.sublist(first), _says('Pushed.')]);
        expect(talk.held, ['build', 'Built.', 'make', 'push', 'Pushed.']);
      }
    });

    test('and words that an older row has too, as often as the page read since '
        'has them', () async {
      final talk = await back([_says('Done.'), _says('Pushed.')]);
      talk
        ..told([_says('Done.')])
        ..misses([_says('Done.')])
        ..chat.fallBehind();
      await talk.readsOwed();
      talk.told([_says('Tagged.')]);
      expect(talk.held, ['build', 'Done.', 'Pushed.', 'Done.', 'Tagged.']);
    });

    test('a row is there once in a chat that let go of its oldest', () async {
      const most = ChatConversation.maxItems;
      final talk = _Talk(_many(most + 1, 'a'), size: most + 1);
      await talk.chat.open();
      talk.told([_says('a$most'), _says('Pushed.')]);
      expect(talk.held.sublist(most - 2), ['a$most', 'Pushed.']);
    });

    test('two tools side by side are there once, and both still run', () async {
      final talk = await back([_runs('make'), _runs('test')]);
      talk.told([_runs('make'), _runs('test')]);
      expect(talk.held, ['build', 'make', 'test']);
      expect(row(talk, 'make').toolOver, isFalse);
      expect(row(talk, 'test').toolOver, isFalse);
    });

    test('a tool of an engine that tells its answer in pieces ends none: the '
        'pieces go on in the one after it', () async {
      final talk = await back([
        _says('I build.'),
        _runs('make'),
        _says('Now it ru'),
      ], streamsText: true);
      talk.told([_runs('make'), _says('Now '), _says('it runs.')]);
      expect(talk.held, ['build', 'I build.', 'make', 'Now it runs.']);
    });
  });

  // The computer tells the rows in the order they were written, and a page ends at one of them.
  group('told while a page is read, or just after it:', () {
    /// A chat that reads [page] and is [told] this shows [more] than the page: at once, or, where the page [may] have the
    /// next turn, once the time for that is over.
    void plays(
      List<_Event> page,
      List<_Event> told,
      List<String> more, {
      bool streamsText = false,
      bool may = false,
    }) {
      for (final after in [false, true]) {
        fakeAsync((async) {
          final talk = _Talk(page, streamsText: streamsText);
          final comes = Completer<void>();
          talk.comes = comes.future;
          unawaited(talk.chat.open());
          async.flushMicrotasks();
          if (!after) talk.told(told);
          comes.complete();
          async.flushMicrotasks();
          if (after) talk.told(told);
          final when = after ? 'after it' : 'while it is read';
          final had = [
            for (final {'payload': _Event said} in page)
              said['content'] ?? said['input'],
          ];
          if (may) {
            expect(talk.held, had, reason: when);
            async.elapse(ChatConversation.lateFor);
          }
          expect(talk.held, [...had, ...more], reason: when);
        });
      }
    }

    for (final (what, page, told, more)
        in <(String, List<_Event>, List<_Event>, List<String>)>[
          (
            'a message that is new, and an answer in the words of an older one',
            [_asks('build'), _says('Done.'), _asks('push'), _says('Pushed.')],
            [_starts('tag it'), _says('Done.')],
            ['tag it', 'Done.'],
          ),
          (
            "a tool that is new, and the page's last words again",
            [_asks('build'), _says('Still building.')],
            [_runs('make'), _says('Still building.')],
            ['make', 'Still building.'],
          ),
          (
            "the page's last message and its answer",
            [_asks('build'), _says('Built.'), _asks('push'), _says('Pushed.')],
            [_starts('push'), _says('Pushed.')],
            [],
          ),
          (
            "the page's last rows, the turn's end between them, and more",
            [_asks('build'), _runs('make'), _says('Built.'), _asks('push')],
            [
              _runs('make'),
              _says('Built.'),
              ..._turnEnded,
              _starts('push'),
              _says('Built.'),
            ],
            ['Built.'],
          ),
          (
            'two messages in the same words, both in the page',
            [_asks('build'), _asks('go on'), _asks('go on')],
            [_asks('go on'), _asks('go on'), _says('On it.')],
            ['On it.'],
          ),
          (
            'words of an older row, and what does not follow them there',
            [_asks('build'), _says('Done.'), _asks('push'), _says('Pushed.')],
            [_says('Done.'), _runs('make')],
            ['Done.', 'make'],
          ),
          (
            "words of an older row, and the turn's end, with more of it there",
            [_asks('build'), _says('Done.'), _runs('make'), _says('Built.')],
            [_says('Done.'), ..._turnEnded],
            ['Done.'],
          ),
          for (final (how, rests) in [
            ('its end', [..._turnEnded, ..._idle]),
            ('it stopped', _idle),
          ])
            (
              'an answer, $how, the next turn, and more',
              [_asks('build'), _says('Built.'), _asks('push'), _says('Done.')],
              [_says('Built.'), ...rests, _starts('push'), _says('Done.')] +
                  [...rests, _starts('tag it')],
              ['tag it'],
            ),
          (
            "what stands around a line of the person's that is never told",
            [_asks('build'), _runs('make'), _asks('tag it'), _says('Tagged.')],
            [_runs('make'), _says('Tagged.'), _says('Pushed.')],
            ['Pushed.'],
          ),
          (
            'what stands before such a line, the last of the page, and more',
            [_asks('build'), _runs('make'), _asks('tag it')],
            [_runs('make'), _says('Tagged.')],
            ['Tagged.'],
          ),
          (
            'a tool with the id of an older one',
            [_asks('build'), _runs('call_0', 'make'), _says('Built.')],
            [_starts('push'), _runs('call_0', 'git push')],
            ['push', 'git push'],
          ),
          (
            'tools with no id',
            [_asks('build'), _runs('', 'make'), _says('Built.')],
            [_runs('', 'git push'), _runs('', 'git tag')],
            ['git push', 'git tag'],
          ),
        ]) {
      test(what, () => plays(page, told, more));
    }

    test('a turn in the words of an older one, and that the agent rests', () {
      plays(
        [_asks('go on'), _says('Done.'), _asks('push'), _says('Pushed.')],
        [_starts('go on'), _says('Done.'), ..._turnEnded, ..._idle],
        ['go on', 'Done.'],
        may: true,
      );
    });

    test('an answer in pieces between two messages in the words of older '
        'ones', () {
      plays(
        [_asks('go on'), _says('Done.'), _asks('go on'), _runs('make')],
        [_starts('go on'), _says('On '), _says('it.'), _starts('go on')] +
            [_runs('push')],
        ['go on', 'On it.', 'go on', 'push'],
        streamsText: true,
      );
    });

    test('a message in the words of an older one, with only answers in pieces '
        'and messages after that one', () {
      plays(
        [_asks('go on'), _says('Done.'), _asks('push'), _says('Pushed.')],
        [_starts('go on'), _says('On '), _says('it.'), ..._turnEnded, ..._idle],
        ['go on', 'On it.'],
        streamsText: true,
        may: true,
      );
    });

    test('rows whose last is in the words of an older one, in a page that '
        'begins at the last row told', () async {
      final talk = _Talk([_asks('go on'), _says('Done.')], size: 3);
      await talk.chat.open();
      talk
        ..hears([_asks('push'), _says('Pushed.'), _asks('go on')])
        ..chat.fallBehind();
      final more = [_says('Tested.'), _says('Done.')];
      talk.misses(more);
      final comes = Completer<void>();
      talk.comes = comes.future;
      final read = talk.readsOwed();
      await _settle();
      talk.told(more);
      comes.complete();
      await read;
      expect(talk.held, ['go on', 'Tested.', 'Done.']);
    });
  });

  test(
    'a tool told twice is one while it runs, with no page read between: with '
    'more after it, it is another',
    () async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.told([_runs('make'), _runs('make')]);
      expect(talk.held, ['build', 'make']);
      expect(talk.chat.items.last.toolOver, isFalse);
      talk.told([_says('Built.'), _runs('make'), _ends('make'), _runs('make')]);
      expect(talk.held, ['build', 'make', 'Built.', 'make', 'make']);
      // An engine may number its tools anew in each answer.
      talk.told([_runs('make', 'git push')]);
      expect(talk.held.last, 'git push');
    },
  );

  group('a chat says that it starts anew', () {
    test(
      'where nothing of what it showed is there any more, and only there',
      () async {
        final talk = _Talk(_many(20, 'a'), size: 5);
        await talk.chat.open();
        await talk.chat.loadOlder();
        talk.chat.outOfHearing();
        talk.misses(_many(7, 'b'));
        await talk.readsOwed();
        expect(talk.chat.startsAnew, 0, reason: 'it met the rows it had');
        talk.chat.fallBehind();
        await talk.readsOwed();
        expect(talk.chat.startsAnew, 0, reason: 'nothing is new');

        talk.chat.outOfHearing();
        talk.misses(_many(40, 'c'));
        await talk.readsOwed();
        expect(talk.chat.startsAnew, 1);
        talk.chat.outOfHearing();
        talk.misses(_many(40, 'd'));
        await talk.readsOwed();
        expect(talk.chat.startsAnew, 2);
      },
    );

    test('where what was read has only the words of one it showed: that is '
        'another row', () async {
      final talk = _Talk([_asks('go on'), ..._many(4, 'a')], size: 5);
      await talk.chat.open();
      final row = talk.chat.items.first;
      talk.chat.outOfHearing();
      talk.misses([..._many(40, 'b'), _asks('go on')]);
      await talk.readsOwed();
      expect(talk.chat.items.last.text, 'go on');
      expect(talk.chat.items.last, isNot(same(row)));
      expect(talk.chat.startsAnew, 1);
    });

    test('not where it showed nothing', () async {
      final talk = _Talk([], size: 5);
      await talk.chat.open();
      talk.chat.outOfHearing();
      talk.misses(_many(40, 'a'));
      talk.hears(_many(6, 'b'));
      await talk.readsOwed();
      expect(talk.chat.startsAnew, 0);
    });
  });

  group('how long the last turn took', () {
    /// A chat whose turn was heard whole, and stopped.
    Future<_Talk> worked() async {
      final talk = _Talk([_asks('build')]);
      await talk.chat.open();
      talk.hears([_starts('push'), _says('Pushed.')]);
      talk.told([
        {
          'type': 'turn_ended',
          'payload': {'aborted': true},
        },
      ]);
      expect(talk.chat.lastTurn, isNotNull);
      return talk;
    }

    test('stays where nothing was missed', () async {
      final talk = await worked();
      talk.chat.outOfHearing();
      await talk.readsOwed();
      expect(talk.chat.lastTurn, isNotNull);
      expect(talk.chat.lastTurnStopped, isTrue);
    });

    test('goes where the newest row is another', () async {
      final talk = await worked();
      talk.chat.outOfHearing();
      talk.misses([_asks('and tag it'), _says('Tagged.')]);
      expect(talk.chat.lastTurn, isNotNull, reason: 'not known yet');
      await talk.readsOwed();
      expect(talk.chat.lastTurn, isNull);
      expect(talk.chat.lastTurnStopped, isFalse);
    });

    test('is of the turn whose end is heard while the page is read', () async {
      final talk = await worked();
      talk.chat.outOfHearing();
      talk.told([_starts('and tag it')]);
      final page = Completer<void>();
      talk.comes = page.future;
      final read = talk.chat.catchUp();
      await _settle();
      talk.misses([_asks('and tag it'), _says('Tagged.')]);
      talk.told([_says('Tagged.'), ..._turnEnded]);
      page.complete();
      await read;
      expect(talk.chat.lastTurn, isNotNull);
      expect(talk.chat.lastTurnStopped, isFalse);
    });

    test('stays through a read of a chat that was not behind', () async {
      final talk = await worked();
      talk.misses([_says('And tagged.')]);
      await talk.chat.readAgain();
      expect(talk.held.last, 'And tagged.');
      expect(talk.chat.lastTurn, isNotNull);
    });
  });

  group("one's own chats", () {
    late Map<String, _Talk> talks;
    late Set<String> known;
    late bool works;
    late ChatConversations chats;

    setUp(() {
      talks = {};
      known = {'m1', 'm2'};
      works = false;
      chats = ChatConversations(
        reader: (machineId, sessionId) => talks['$machineId $sessionId']!._read,
        isWorking: (_, _, heard) => heard || works,
        isKnown: (machineId) => known.contains(machineId),
      );
    });

    /// The chat of the session [id] on [machineId], opened, with 'build' in it.
    Future<(_Talk, ChatConversation)> opened(
      String machineId,
      String agentId,
      String id,
    ) async {
      final talk = talks['$machineId $id'] = _Talk([_asks('build')]);
      final chat = chats.open(machineId, agentId, id);
      await _settle();
      return (talk, chat);
    }

    test('all fall behind at once, those of a computer lose its line together, '
        'and each is read by what it owes', () async {
      final (_, one) = await opened('m1', 'a1', 's1');
      final (_, other) = await opened('m2', 'a2', 's2');
      chats.fallBehind();
      expect([one.behind, other.behind], [true, true]);
      expect(await chats.readAgain('m1', 'a1', 's1'), isTrue);
      expect([one.behind, other.behind], [false, true]);
      expect(await chats.readAgain('m2', 'a2', 's2'), isTrue);
      chats.outOfHearing('m1');
      expect([one.behind, other.behind], [true, false]);
    });

    test(
      'one whose first read lost its line is read by what it owes',
      () async {
        final talk = talks['m1 s1'] = _Talk([_asks('build')])..fails = {1, 2};
        final chat = chats.open('m1', 'a1', 's1');
        chats.outOfHearing('m1');
        await _settle();
        expect(chat.load, ChatLoad.loading);
        expect(await chats.readAgain('m1', 'a1', 's1'), isFalse);
        expect(chat.load, ChatLoad.loading);
        expect(await chats.readAgain('m1', 'a1', 's1'), isTrue);
        expect(chat.load, ChatLoad.loaded);
        expect(talk.reads, [null, null, null]);
      },
    );

    test('one whose agent went on to another conversation is not behind for '
        'it', () async {
      final (_, left) = await opened('m1', 'a1', 's1');
      chats.ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'push'});
      expect(left.inTurn, isTrue);
      chats.ingest('m1', 'a1', 's2', 'text_delta', {'content': 'Hello.'});
      expect(left.inTurn, isFalse);
      expect(left.workingSince, isNull);
      expect(left.behind, isFalse);
      expect(left.owesRead, isFalse);
      expect([for (final row in left.items) row.text], ['build', 'push']);
    });

    test('one of an agent with no session shows what comes, and is behind once '
        'it has one', () async {
      final talk = talks['m1 s1'] = _Talk([]);
      final chat = chats.open('m1', 'a1', null);
      await _settle();
      chats.outOfHearing('m1');
      expect(chat.behind, isFalse);
      expect(chat.owesRead, isFalse);
      List<String> shown() => [
        for (final row in chat.rows)
          if (row is ChatItem) row.text,
      ];
      chats
        ..ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'push'})
        ..ingest('m1', 'a1', 's1', 'text_delta', {'content': 'Pushed.'});
      expect(shown(), ['push', 'Pushed.']);

      expect(chats.open('m1', 'a1', 's1'), same(chat));
      expect(chat.behind, isTrue);
      expect(shown(), ['push']);
      talk.misses([_asks('build'), _asks('push'), _says('Pushed.')]);
      expect(await chats.readAgain('m1', 'a1', 's1'), isTrue);
      expect(shown(), ['build', 'push', 'Pushed.']);
    });

    test('the first message of a chat with no session stays though its page '
        'does not have it yet', () async {
      talks['m1 s1'] = _Talk([]);
      final chat = chats.open('m1', 'a1', null);
      await _settle();
      chats
        ..outOfHearing('m1')
        ..ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'push'})
        ..open('m1', 'a1', 's1');
      await chats.readAgain('m1', 'a1', 's1');
      expect([for (final row in chat.items) row.text], ['push']);
    });

    test('are up to date when they are not behind and their work is known, and '
        'say when that changes', () async {
      final (_, chat) = await opened('m1', 'a1', 's1');
      expect((chat.workKnown, chat.upToDate), (true, true));
      var told = 0;
      chat.addListener(() => told++);
      chats.workingChanged();
      expect(told, 0);
      known.remove('m2');
      chats.workingChanged();
      expect(told, 0, reason: 'another computer');
      known.remove('m1');
      chats.workingChanged();
      expect(told, 1);
      expect((chat.workKnown, chat.upToDate), (false, false));
      known.add('m1');
      chats.workingChanged();
      expect(told, 2);
      expect(chat.upToDate, isTrue);

      chat.fallBehind();
      expect((chat.workKnown, chat.upToDate), (true, false));
      await chats.readAgain('m1', 'a1', 's1');
      expect(chat.upToDate, isTrue);
    });

    test('are not those of shared agents, which are never behind', () async {
      final talk = _Talk([_asks('build')]);
      final shared = chats.openShared('m1', 'a1', talk._read);
      await _settle();
      known.clear();
      chats
        ..fallBehind()
        ..outOfHearing('m1')
        ..workingChanged()
        ..ingestShared('m1', 'a1', [_starts('push'), _says('Pushed.')]);
      expect(shared.behind, isFalse);
      expect(shared.owesRead, isFalse);
      expect(shared.upToDate, isTrue);
      expect(shared.inTurn, isTrue);
      expect(
        [for (final row in shared.rows) (row as ChatItem).text],
        ['build', 'push', 'Pushed.'],
      );
      expect(talk.reads, [null]);
    });
  });
}
