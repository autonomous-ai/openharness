import 'dart:async';
import 'dart:developer' show reachabilityBarrier;

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/box_attachments.dart';
import 'package:harness_mobile/state/sent_message_words.dart';
import 'package:harness_mobile/terminal/terminal_session.dart' show UploadEnd;

/// One agent's pictures and files, with each upload ended by the test.
class _Box {
  _Box(DateTime Function() now) {
    box = BoxAttachments(() => changes++, now: now);
  }

  late final BoxAttachments box;
  int changes = 0;

  /// Those begun, in their order.
  final begun = <String>[];
  final _ends = <String, Completer<UploadEnd>>{};

  void add(String name, {Attached what = Attached.picture}) =>
      box.add(what, path: '/picked/$name', name: name, paste: paste(name));

  Future<UploadEnd> Function() paste(String name) => () {
    begun.add(name);
    return (_ends[name] = Completer()).future;
  };

  void end(FakeAsync async, String name, UploadEnd end) {
    _ends[name]!.complete(end);
    async.flushMicrotasks();
  }

  Map<String, AttachedState> get states => {
    for (final item in box.items) item.name: item.state,
  };

  BoxAttachment item(String name) =>
      box.items.singleWhere((item) => item.name == name);
}

void main() {
  void inTime(void Function(FakeAsync async, _Box box) body) => fakeAsync(
    (async) => body(async, _Box(async.getClock(DateTime(2026, 12, 29)).now)),
  );

  test('one at a time, in their order, a second apart where the agent may '
      'still read the clipboard', () {
    inTime((async, box) {
      ['a', 'b', 'c', 'd'].forEach(box.add);
      async.flushMicrotasks();
      expect(box.begun, ['a']);

      box.end(async, 'a', UploadEnd.pasted);
      expect(box.begun, ['a']);
      async.elapse(const Duration(milliseconds: 999));
      expect(box.begun, ['a']);
      async.elapse(const Duration(milliseconds: 1));
      expect(box.begun, ['a', 'b']);

      // Nobody can say: its key may have been pressed too.
      box.end(async, 'b', UploadEnd.unknown);
      expect(box.begun, ['a', 'b']);
      async.elapse(const Duration(seconds: 1));
      expect(box.begun, ['a', 'b', 'c']);

      box.end(async, 'c', UploadEnd.notSent);
      expect(box.begun, ['a', 'b', 'c', 'd']);
      box.end(async, 'd', UploadEnd.pasted);
      expect(box.states, {
        'a': AttachedState.there,
        'b': AttachedState.unknown,
        'c': AttachedState.notSent,
        'd': AttachedState.there,
      });
    });
  });

  test('up to 10', () {
    inTime((async, box) {
      for (var i = 0; i < 10; i++) {
        expect(box.box.full, isFalse);
        box.add('$i');
      }
      expect(box.box.full, isTrue);
      box.add('10');
      expect(box.box.items, hasLength(10));
    });
  });

  test('a second try takes its place among those that wait', () {
    inTime((async, box) {
      ['a', 'b', 'c'].forEach(box.add);
      async.flushMicrotasks();
      box.end(async, 'a', UploadEnd.notSent);
      expect(box.begun, ['a', 'b']);
      box.box.again(box.item('a'), box.paste('a'));
      expect(box.states['a'], AttachedState.onItsWay);
      box.end(async, 'b', UploadEnd.notSent);
      expect(box.begun, ['a', 'b', 'a']);
      expect(box.box.items.map((item) => item.name), ['a', 'b', 'c']);
    });
  });

  test('what is on its way or there neither goes again nor comes off; what was '
      'not sent does both', () {
    inTime((async, box) {
      box.add('a');
      async.flushMicrotasks();
      box.box
        ..again(box.item('a'), box.paste('a'))
        ..remove(box.item('a'));
      expect(box.begun, ['a']);
      box.end(async, 'a', UploadEnd.pasted);
      box.box
        ..again(box.item('a'), box.paste('a'))
        ..remove(box.item('a'));
      expect(box.states, {'a': AttachedState.there});

      async.elapse(const Duration(seconds: 1));
      box.add('b');
      async.flushMicrotasks();
      box.end(async, 'b', UploadEnd.notSent);
      final gone = box.item('b');
      box.box
        ..remove(gone)
        // The second half of a double tap.
        ..remove(gone)
        ..again(gone, box.paste('b'));
      async.flushMicrotasks();
      expect(box.begun, ['a', 'b']);
      expect(box.states, {'a': AttachedState.there});
    });
  });

  group('one nobody can say of, taken off,', () {
    /// `a` was shown, and is not any more.
    void takenOff(void Function(FakeAsync async, _Box box) body) =>
        inTime((async, box) {
          box.add('a');
          box.box.follow('one');
          async.flushMicrotasks();
          box.end(async, 'a', UploadEnd.unknown);
          final a = box.item('a');
          box.box
            ..again(a, box.paste('a'))
            ..remove(a)
            ..remove(a)
            ..again(a, box.paste('a'));
          async.elapse(const Duration(seconds: 1));
          expect(box.states, isEmpty);
          expect(box.begun, ['a'], reason: 'it could be there twice');
          body(async, box);
        });

    List<String> inPrompt(_Box box) => [
      for (final item in box.box.inPrompt) item.name,
    ];

    test('may be in the prompt still, whatever somebody else sends', () {
      takenOff((async, box) {
        expect(inPrompt(box), ['a']);
        box.box.takenBy('[Image #1] look');
        expect(inPrompt(box), ['a']);
        expect(box.box.pasted, isEmpty);
      });
    });

    test('is not there once the prompt has gone, and nobody sees it go', () {
      takenOff((async, box) {
        final before = box.changes;
        box.box.leave(box.box.inPrompt);
        expect(inPrompt(box), isEmpty);
        expect(box.changes, before);
      });
    });

    test('while a message is on its way out goes with it', () {
      inTime((async, box) {
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.unknown);
        final sent = box.box.inPrompt;
        box.box
          ..remove(box.item('a'))
          ..leave(sent);
        expect(inPrompt(box), isEmpty);
      });
    });

    test('is not in a new conversation', () {
      takenOff((async, box) {
        box.box.follow('two');
        expect(inPrompt(box), isEmpty);
      });
    });

    test('leaves its place to another', () {
      takenOff((async, box) {
        for (var i = 0; i < 10; i++) {
          box.add('$i');
        }
        expect(box.box.items, hasLength(10));
      });
    });
  });

  test('an upload that throws: nobody can say, and the next goes on', () {
    inTime((async, box) {
      box.box.add(
        Attached.file,
        path: '/picked/a',
        name: 'a',
        paste: () async => throw StateError('gone'),
      );
      box.add('b');
      async.elapse(const Duration(seconds: 1));
      expect(box.states['a'], AttachedState.unknown);
      expect(box.begun, ['b']);
    });
  });

  group('a press on Send', () {
    test('waits for all of them, and a second more', () {
      inTime((async, box) {
        bool? goes;
        ['a', 'b'].forEach(box.add);
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(goes, isNull);
        box.end(async, 'b', UploadEnd.pasted);
        async.elapse(const Duration(milliseconds: 999));
        expect(goes, isNull);
        async.elapse(const Duration(milliseconds: 1));
        expect(goes, isTrue);
      });
    });

    test('goes at once with nothing on its way', () {
      inTime((async, box) {
        bool? goes;
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.notSent);
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        expect(goes, isTrue);
      });
    });

    for (final end in [UploadEnd.notSent, UploadEnd.unknown]) {
      test('is over with one that ends ${end.name}', () {
        inTime((async, box) {
          bool? goes;
          ['a', 'b'].forEach(box.add);
          box.box.there(#one).then((there) => goes = there);
          async.flushMicrotasks();
          box.end(async, 'a', end);
          expect(goes, isFalse);
        });
      });
    }

    test('is taken back only by the box it was pressed in', () {
      inTime((async, box) {
        bool? goes;
        box.add('a');
        box.box.there(#one).then((there) => goes = there);
        box.box.takeBack(#other);
        async.flushMicrotasks();
        expect(goes, isNull);
        box.box.takeBack(#one);
        async.flushMicrotasks();
        expect(goes, isFalse);
        // What was on its way still is.
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 2));
        expect(box.states, {'a': AttachedState.there});
      });
    });

    test('is taken back by what takes one out of the box, and not where '
        'nothing leaves it', () {
      inTime((async, box) {
        bool? goes;
        ['a', 'b'].forEach(box.add);
        async.flushMicrotasks();
        box.box.there(#one).then((there) => goes = there);
        box.box.leave(box.box.inPrompt);
        async.flushMicrotasks();
        expect(goes, isNull);
        box.end(async, 'a', UploadEnd.pasted);
        box.box.leave(box.box.inPrompt);
        async.flushMicrotasks();
        expect(goes, isFalse);
        expect(box.states, {'b': AttachedState.onItsWay});
      });
    });
  });

  test('its agent gone in the middle, nothing runs on and nobody is told', () {
    inTime((async, box) {
      bool? goes;
      ['a', 'b'].forEach(box.add);
      box.box.there(#one).then((there) => goes = there);
      async.flushMicrotasks();
      box.box.close();
      async.flushMicrotasks();
      expect(goes, isFalse);
      final before = box.changes;
      box.end(async, 'a', UploadEnd.pasted);
      expect(async.pendingTimers, isEmpty);
      expect(box.changes, before);
      expect(box.begun, ['a']);
    });
  });

  group('a new conversation', () {
    test('has nothing of what was in the prompt, which the box keeps to go in '
        'again at Send; one first known or not known has it still', () {
      inTime((async, box) {
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        box.box
          ..follow(null)
          ..follow('one')
          ..follow('one')
          ..follow(null);
        expect(box.states, {'a': AttachedState.there});
        box.box.follow('two');
        expect(box.states, {'a': AttachedState.kept});
        expect(box.box.inPrompt, isEmpty);
        expect(box.box.kept, [box.item('a')]);
      });
    });

    test('nor has a new engine: what its prompt had is kept the same way, and '
        'one the person took off is gone', () {
      inTime((async, box) {
        ['a', 'b'].forEach(box.add);
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.end(async, 'b', UploadEnd.unknown);
        async.elapse(const Duration(seconds: 1));
        box.box
          ..remove(box.item('b'))
          ..promptGone();
        expect(box.states, {'a': AttachedState.kept});
        expect(box.box.inPrompt, isEmpty);
      });
    });

    test('what it keeps holds no Send, and goes in again one at a time, a '
        'second apart, when Send asks for it', () {
      inTime((async, box) {
        ['a', 'b'].forEach(box.add);
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.end(async, 'b', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.box.promptGone();
        expect(box.box.busy, isFalse);
        expect(box.begun, ['a', 'b']);

        for (final item in box.box.kept) {
          box.box.again(item, box.paste(item.name));
        }
        bool? goes;
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        expect(box.begun, ['a', 'b', 'a']);
        expect(box.states, {
          'a': AttachedState.onItsWay,
          'b': AttachedState.onItsWay,
        });
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(box.begun, ['a', 'b', 'a', 'b']);
        expect(goes, isNull);
        box.end(async, 'b', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(goes, isTrue);
        expect(box.box.inPrompt, box.box.items);
      });
    });

    test('one kept that does not go in again takes the Send back, and stays '
        'in the box to be tried again', () {
      inTime((async, box) {
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.box.promptGone();
        box.box.again(box.item('a'), box.paste('a'));
        bool? goes;
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.notSent);
        expect(goes, isFalse);
        expect(box.states, {'a': AttachedState.notSent});
      });
    });

    test('leaves in the box what is on its way and what was not sent', () {
      inTime((async, box) {
        box.box.follow('one');
        ['there', 'unknown', 'not sent', 'going', 'next'].forEach(box.add);
        async.flushMicrotasks();
        box.end(async, 'there', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.end(async, 'unknown', UploadEnd.unknown);
        async.elapse(const Duration(seconds: 1));
        box.end(async, 'not sent', UploadEnd.notSent);
        box.box.follow('two');
        expect(box.states, {
          'there': AttachedState.kept,
          // Never twice: it may have gone with the old prompt, and only the person can say.
          'unknown': AttachedState.unknown,
          'not sent': AttachedState.notSent,
          'going': AttachedState.onItsWay,
          'next': AttachedState.onItsWay,
        });
        box.end(async, 'going', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(box.begun.last, 'next');
        expect(box.states['going'], AttachedState.there);
      });
    });

    for (final (line, takes) in [
      ('[Image #1] look', true),
      ('/home/x/drops/0a1b2c3d-my_notes.md read it', true),
      ('look at the image', false),
    ]) {
      test(
        '$line, somebody else\'s, heard after: ${takes ? 'what it kept may '
                  'have gone with the old prompt, and is not sure to go again' : 'keeps them'}',
        () {
          inTime((async, box) {
            box.add('a');
            async.flushMicrotasks();
            box.end(async, 'a', UploadEnd.pasted);
            async.elapse(const Duration(seconds: 1));
            box.add('my/notes.md', what: Attached.file);
            async.flushMicrotasks();
            box.end(async, 'my/notes.md', UploadEnd.pasted);
            async.elapse(const Duration(seconds: 1));
            box.box
              ..promptGone()
              ..takenBy(line);
            final was = takes ? AttachedState.unknown : AttachedState.kept;
            expect(box.states, {'a': was, 'my/notes.md': was});
            expect(box.box.kept, takes ? isEmpty : hasLength(2));
          });
        },
      );
    }

    test('takes back a Send that waits, when the prompt loses one meanwhile: '
        'the words never go without it', () {
      inTime((async, box) {
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.add('b');
        async.flushMicrotasks();
        bool? goes;
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        box.box.promptGone();
        async.flushMicrotasks();
        expect(goes, isFalse);
        box.end(async, 'b', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(box.states, {'a': AttachedState.kept, 'b': AttachedState.there});
      });
    });

    test('of a restart asked at a time: one pasted after it may be in the new '
        'prompt, and is never put in twice', () {
      inTime((async, box) {
        box.add('before');
        async.flushMicrotasks();
        box.end(async, 'before', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        final asked = DateTime(2026, 12, 29).add(async.elapsed);
        async.elapse(const Duration(seconds: 1));
        box.add('after');
        async.flushMicrotasks();
        box.end(async, 'after', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.box.promptGone(asked: asked);
        expect(box.states, {
          'before': AttachedState.kept,
          'after': AttachedState.unknown,
        });
      });
    });

    test('one kept may be taken off: it is in no prompt', () {
      inTime((async, box) {
        box.add('a');
        async.flushMicrotasks();
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        box.box
          ..promptGone()
          ..remove(box.item('a'));
        expect(box.states, isEmpty);
        expect(box.box.inPrompt, isEmpty);
      });
    });

    test('takes no Send back that waits for what stays', () {
      inTime((async, box) {
        bool? goes;
        box.add('a');
        box.box.follow('one');
        box.box.there(#one).then((there) => goes = there);
        async.flushMicrotasks();
        box.box.follow('two');
        async.flushMicrotasks();
        expect(goes, isNull);
        box.end(async, 'a', UploadEnd.pasted);
        async.elapse(const Duration(seconds: 1));
        expect(goes, isTrue);
      });
    });
  });

  group('somebody else\'s line takes', () {
    for (final (line, takes) in [
      ('[Image #3] look', true),
      ('look at the image', false),
      ('/home/x/drops/0a1b2c3d-my_notes.md read it', true),
      ('read my_notes.md', false),
      ('/home/x/drops/0a1b2c3d-my_notes.md.bak read it', false),
    ]) {
      test('$line: ${takes ? 'what was pasted' : 'nothing'}', () {
        inTime((async, box) {
          box.add('my/notes.md', what: Attached.file);
          async.flushMicrotasks();
          box.end(async, 'my/notes.md', UploadEnd.pasted);
          async.elapse(const Duration(seconds: 1));
          box.add('b');
          async.flushMicrotasks();
          box.box.takenBy(line);
          expect(box.states, {
            if (!takes) 'my/notes.md': AttachedState.there,
            'b': AttachedState.onItsWay,
          });
        });
      });
    }
  });

  test('lets go of a paste that has run: it has hold of its page, and of all '
      'its terminal ever showed', () async {
    final box = BoxAttachments(() {});
    WeakReference<Object> add() {
      final page = Object();
      box.add(
        Attached.picture,
        path: '/picked/a',
        name: 'a',
        paste: () async =>
            identical(page, box) ? UploadEnd.pasted : UploadEnd.notSent,
      );
      return WeakReference(page);
    }

    final page = add();
    await pumpEventQueue();
    expect(box.items.single.state, AttachedState.notSent);

    // Until all that nothing has hold of is gone: two whole rounds of the collector, which works as memory is asked for.
    final rounds = reachabilityBarrier;
    var filler = <int>[];
    while (reachabilityBarrier < rounds + 2) {
      filler = List.filled(1 << 20, filler.length);
      await Future<void>.delayed(Duration.zero);
    }
    expect(page.target, isNull);
  });

  test('its owner is told of each change, and not when nothing changed', () {
    inTime((async, box) {
      box.add('a');
      async.flushMicrotasks();
      var before = box.changes;
      expect(before, greaterThan(0));
      box.end(async, 'a', UploadEnd.pasted);
      expect(box.changes, greaterThan(before));
      async.elapse(const Duration(seconds: 1));
      before = box.changes;
      box.box
        ..takenBy('look')
        ..leave(const [])
        ..follow('one')
        ..takeBack(#one);
      expect(box.changes, before);
      box.box.leave(box.box.inPrompt);
      expect(box.changes, before + 1);
      expect(box.states, isEmpty);
    });
  });
}
