import 'dart:async';
import 'dart:convert';

import 'package:fake_async/fake_async.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/snapshot_store.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/state/sent_message_words.dart';
import 'package:harness_mobile/state/sent_messages.dart';
import 'package:harness_mobile/state/waiting_messages_store.dart';

// Kept in step with the Desktop's (desktop/test/sent_messages_test.dart), which doesn't say what was attached, nor which
// message waits.

const _words =
    'The agent has a permission open. Answer it, then send this again.';
final _start = DateTime(2026, 12, 23, 9);

/// The app and what its computers say, on a clock the test moves.
class _App {
  _App(this._time, [MemorySnapshotStore? file])
    : file = file ?? MemorySnapshotStore();

  final FakeAsync _time;
  bool answers = true, asking = false, working = false;
  final reads = <String>[];
  final _pending = <Completer<ConversationEnd?>>[];

  /// The session of the agents' conversations, and what the last read was to go back to.
  String? session = 'session';
  ({DateTime since, Set<String> sessions})? back;

  /// The agents whose screen was asked for, and the answers still out.
  final panes = <String>[];
  final _panes = <Completer<AgentScreen?>>[];

  /// The chats read again, and the read that is still out, if one is to be.
  final chats = <String>[];
  Completer<bool>? chat;

  /// The phone's disk.
  final MemorySnapshotStore file;

  /// How long the phone slept: its clock went on, its timers did not.
  Duration slept = Duration.zero;

  late final sent = SentMessages(
    answers: (_) => answers,
    asking: (machineId, agentId) => asking && '$machineId/$agentId' == 'm/a',
    atWork: (machineId, agentId) => working && '$machineId/$agentId' == 'm/a',
    lineRead: (machineId, agentId) async {
      chats.add('$machineId/$agentId');
      return await chat?.future ?? true;
    },
    screen: (machineId, agentId) {
      panes.add('$machineId/$agentId');
      final pane = Completer<AgentScreen?>();
      _panes.add(pane);
      return pane.future;
    },
    store: WaitingMessagesStore(file),
    session: (_, _) => session,
    readEnd: (machineId, agentId, since, sessions) {
      reads.add('$machineId/$agentId');
      back = (since: since, sessions: sessions);
      final read = Completer<ConversationEnd?>();
      _pending.add(read);
      return read.future;
    },
    now: () => now,
  );

  DateTime get now => _start.add(_time.elapsed + slept);

  /// A message that leaves from anywhere but the box: the mic, a first task.
  String send(String text, {String agent = 'a', Attached? attached}) =>
      sent.begin('m', agent, text, attached: attached);

  void hear(String id, String state, [String? words]) =>
      sent.outcome('m', {'messageId': id, 'state': state, 'message': ?words});

  /// A turn begins with [text], live.
  void start(String text, [String agent = 'a']) =>
      sent.turnStarted('m', agent, text);

  /// A line of the person's comes into the conversation, live.
  void says(String text) => sent.lineHeard('m', 'a', text);

  void rest([AgentRest rest = AgentRest.ended]) => sent.rested('m', 'a', rest);

  /// The turn ends, live, as the app tells it.
  void end() {
    sent.turnEnded('m', 'a');
    rest();
  }

  /// Answers the oldest read still out.
  void read(ConversationEnd? end) {
    _pending.removeAt(0).complete(end);
    _time.flushMicrotasks();
  }

  /// Answers the oldest ask of a screen still out.
  void pane(AgentScreen? shows) {
    _panes.removeAt(0).complete(shows);
    _time.flushMicrotasks();
  }

  /// The app closes, and opens again on the same phone.
  _App reopened() {
    _time.flushMicrotasks();
    sent.dispose();
    final app = _App(_time, file);
    unawaited(app.sent.restore());
    _time.flushMicrotasks();
    return app;
  }

  /// The words that wait in the chat.
  List<String> get rows => [for (final row in sent.rows('m', 'a')) row.text];

  /// The words on the phone's disk.
  List<Object?> get kept {
    _time.flushMicrotasks();
    final contents = file.contents;
    return [
      if (contents != null)
        for (final message in (jsonDecode(contents) as Map)['messages'] as List)
          (message as Map)['text'],
    ];
  }

  ({String ask, DateTime at, bool dated}) asked(
    String text, [
    Duration ago = Duration.zero,
  ]) => (ask: text, at: now.subtract(ago), dated: true);

  SentLine? get line => sent.line('m', 'a');
  SentLine? get chatLine => sent.line('m', 'a', inChat: true);
  void after(int milliseconds) =>
      _time.elapse(Duration(milliseconds: milliseconds));
}

/// A message box: what the person types in it, and its send.
class _Box {
  _Box(this._app, [this._agent = 'a', String text = '', this._machine = 'm'])
    : field = TextEditingController(text: text) {
    follow(_agent);
  }

  final _App _app;
  final String _machine;
  String _agent;
  final TextEditingController field;
  late final _box = SentBox(_app.sent, field);

  String get text => field.text;
  int get caret => field.selection.baseOffset;
  set caret(int at) => field.selection = TextSelection.collapsed(offset: at);

  void follow(String agent) {
    _agent = agent;
    _box.follow(_machine, agent);
  }

  void type(String text) {
    final at = caret < 0 ? this.text.length : caret;
    field.value = TextEditingValue(
      text: this.text.replaceRange(at, at, text),
      selection: TextSelection.collapsed(offset: at + text.length),
    );
  }

  void replace(String text) => field.value = TextEditingValue(
    text: text,
    selection: TextSelection.collapsed(offset: text.length),
  );

  /// Enter.
  String send([String? text]) {
    if (text != null) replace(text);
    return _app.sent.begin(_machine, _agent, this.text.trimRight());
  }

  /// Send in Chat, which may take the terminal back first: [send] is the page's.
  void press(Future<bool> Function(String text) send) =>
      unawaited(_box.send(send));

  void close() {
    _box.dispose();
    field.dispose();
  }
}

/// The app's log, a line for each entry.
class _Log implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category $message $error');
}

void _run(String name, void Function(_App app) body) =>
    test(name, () => fakeAsync((time) => body(_App(time))));

void main() {
  _run('it waits, then it is sent', (app) {
    final box = _Box(app);
    final id = box.send('also update the changelog');
    expect(
      id,
      matches(
        RegExp(
          r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
        ),
      ),
    );
    expect(box.text, '');
    app.after(1900);
    expect(app.line, isNull);
    app.after(200);
    expect(app.line, (text: kWaitingToSend, error: false));
    app.hear(id, 'sent');
    expect(app.line, isNull);
    expect(box.text, '');
    expect(app._time.pendingTimers, isEmpty);

    // One answered at once never shows it.
    final second = box.send('and the readme');
    app.start('and the readme');
    app.hear(second, 'sent');
    expect(app._time.pendingTimers, isEmpty);
    expect(app.line, isNull);
  });

  _run('waiting words replace each other, and more than one is counted', (app) {
    final first = app.send('one');
    app.hear(first, 'waiting', 'It waits for the turn to end.');
    app.after(1900);
    expect(app.line, isNull);
    app.after(200);
    expect(app.line, (text: 'It waits for the turn to end.', error: false));
    app.hear(first, 'waiting', 'It waits behind a message in the prompt.');
    expect(app.line?.text, 'It waits behind a message in the prompt.');

    final second = app.send('two');
    app.after(1000);
    final third = app.send('three');
    app.after(900);
    expect(app.line?.text, 'It waits behind a message in the prompt.');
    app.after(200);
    expect(app.line, (text: '2 messages waiting', error: false));
    app.after(1000);
    expect(app.line, (text: '3 messages waiting', error: false));

    app.hear(second, 'sent');
    app.hear(third, 'sent');
    expect(app.line?.text, 'It waits behind a message in the prompt.');
  });

  _run(
    "a slash command never reads Waiting to send, but Harness's words show",
    (app) {
      final id = app.send('/clear');
      app.after(20000);
      expect(app.line, isNull);
      app.send('one');
      app.after(2100);
      expect(app.line?.text, kWaitingToSend);
      app.hear(id, 'waiting', 'It waits for the turn to end.');
      expect(app.line?.text, '2 messages waiting');
    },
  );

  for (final (state, words, line, back) in [
    ('sent', null, null, null),
    ('refused', _words, _words, 'one'),
    ('refused', null, kMayNotHaveBeenSent, 'one'),
    ('in_prompt', _words, _words, null),
    ('in_prompt', null, kMayNotHaveBeenSent, null),
    ('cancelled', null, null, null),
    ('unknown', _words, _words, 'one'),
    ('unknown', null, kMayNotHaveBeenSent, 'one'),
  ]) {
    _run(
      'an ending ends the waiting: $state, ${words == null ? 'no words' : 'words'}',
      (app) {
        final id = app.send('one');
        app.after(2100);
        expect(app.line?.text, kWaitingToSend);
        app.hear(id, state, words);
        if (state == 'unknown') {
          // Being looked for: neither waiting nor given back yet.
          expect(app.line, isNull);
          expect(app.sent.returned('m', 'a'), isNull);
          app.read([]);
        }
        expect(app.line, line == null ? isNull : (text: line, error: true));
        expect(app.sent.returned('m', 'a'), back);
        // Only the first ending counts, and no waiting comes after it.
        app.hear(id, 'waiting', 'It waits for the turn to end.');
        app.hear(id, 'refused', 'Another ending.');
        expect(app.line?.text, line);
        expect(app.sent.box('m', 'a'), back ?? '');
        expect(app._time.pendingTimers, isEmpty);
      },
    );
  }

  _run('a state, an id or a computer it does not know changes nothing', (app) {
    final id = app.send('one');
    app.hear(id, 'postponed', _words);
    app.hear('00000000-0000-4000-8000-000000000000', 'refused', _words);
    app.sent.outcome('m', {'state': 'refused', 'message': _words});
    app.sent.outcome('n', {'messageId': id, 'state': 'refused'});
    app.hear(id, 'waiting');
    app.after(2100);
    expect(app.line, (text: kWaitingToSend, error: false));
    expect(app.sent.returned('m', 'a'), isNull);
  });

  _run('an outcome heard before the send returns leaves its text once', (app) {
    final box = _Box(app)..type('also update the changelog\n');
    final id = box.send();
    app.hear(id, 'refused', _words);
    expect(box.text, 'also update the changelog');
    expect(app.sent.returned('m', 'a'), 'also update the changelog');
    expect(app.line, (text: _words, error: true));

    // Sent while it was under way, with more typed meanwhile: that stays.
    final again = box.send();
    box.type(' now');
    app.hear(again, 'refused', _words);
    expect(box.text, 'also update the changelog\n\n now');
    expect(box.caret, box.text.length);

    // And `sent` before it returns leaves nothing.
    box.replace('yes');
    app.hear(box.send(), 'sent');
    expect(box.text, '');
  });

  _run('text comes back above what is typed, in send order, the caret kept', (
    app,
  ) {
    final box = _Box(app);
    final [first, second, third] = [
      for (final text in ['one', 'two', 'three']) box.send(text),
    ];
    box.type('next');
    box.caret = 2;
    app.hear(third, 'refused', 'The third.');
    expect(box.text, 'three\n\nnext');
    expect(box.caret, box.text.length - 2);
    app.hear(first, 'refused', 'The first.');
    expect(box.text, 'one\n\nthree\n\nnext');
    app.hear(second, 'refused', 'The second.');
    expect(box.text, 'one\n\ntwo\n\nthree\n\nnext');
    expect(box.caret, box.text.length - 2);
    expect(app.sent.returned('m', 'a'), 'one\n\ntwo\n\nthree');
    // The newest one's words.
    expect(app.line?.text, 'The second.');

    // Typed at the very start stays under what comes back; a selection and an unfinished word move with it.
    box.replace('');
    final fourth = box.send('four');
    box.field.value = const TextEditingValue(
      text: 'next',
      selection: TextSelection(baseOffset: 0, extentOffset: 4),
      composing: TextRange(start: 0, end: 4),
    );
    app.hear(fourth, 'refused');
    expect(box.text, 'four\n\nnext');
    expect(box.field.selection.textInside(box.text), 'next');
    expect(box.field.value.composing.textInside(box.text), 'next');
  });

  _run('what came back and was changed no longer keeps the order', (app) {
    final box = _Box(app);
    final first = box.send('one'), second = box.send('two');
    app.hear(first, 'refused');
    box.replace('one more');
    app.hear(second, 'refused');
    expect(box.text, 'two\n\none more');
    expect(app.sent.returned('m', 'a'), 'two');
  });

  _run('sent takes back out only what stands unedited', (app) {
    final box = _Box(app);
    final [first, second, third] = [
      for (final text in ['one', 'two', 'three']) box.send(text),
    ];
    box.type('next');
    app.sent.reconnected('m', app.now);
    app.read([]);
    expect(box.text, 'one\n\ntwo\n\nthree\n\nnext');
    expect(app.line, (text: kMayNotHaveBeenSent, error: true));

    app.hear(second, 'sent');
    expect(box.text, 'one\n\nthree\n\nnext');
    expect(box.caret, box.text.length);
    // Changed by the person: theirs now. The one under it still stands.
    box.replace('one more\n\nthree\n\nnext');
    app.hear(first, 'sent');
    expect(box.text, 'one more\n\nthree\n\nnext');
    expect(app.line?.text, kMayNotHaveBeenSent);
    app.hear(third, 'sent');
    expect(box.text, 'one more\n\nnext');
    expect(app.line, isNull);
  });

  _run('an outcome heard after its text came back wins', (app) {
    final box = _Box(app);
    String lost(String text) {
      box.replace('');
      final id = box.send(text);
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(box.text, text);
      return id;
    }

    // Left in the agent's prompt: here too it would be sent twice.
    app.hear(lost('one'), 'in_prompt', _words);
    expect(box.text, '');
    expect(app.line, (text: _words, error: true));
    app.hear(lost('two'), 'cancelled');
    expect(box.text, '');
    expect(app.line, isNull);
    app.hear(lost('three'), 'refused', _words);
    expect(box.text, 'three');
    expect(app.line, (text: _words, error: true));
    app.hear(lost('four'), 'unknown', _words);
    app.read([app.asked('four')]);
    expect(box.text, '');
    expect(app.line, isNull);
  });

  _run(
    'one line of the conversation answers one message, and only one sent before it',
    (app) {
      final box = _Box(app);
      // One line for two of the same words: the first has it.
      box.send('yes');
      app.after(1000);
      box.send('yes');
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.read([app.asked('yes')]);
      expect(box.text, 'yes');
      box.replace('');

      // The line of one already heard as sent, typed after the second was sent.
      final sent = box.send('go on');
      app.after(1000);
      final second = box.send('go on');
      app.after(1000);
      app.hear(sent, 'sent');
      app.hear(second, 'unknown');
      app.read([
        app.asked('yes', const Duration(minutes: 1)),
        app.asked('go on'),
      ]);
      expect(box.text, 'go on');
      box.replace('');

      // Nor the line of one still waited for.
      final waiting = box.send('ok');
      app.hear(box.send('ok'), 'unknown');
      app.after(1000);
      app.read([app.asked('yes', const Duration(minutes: 1)), app.asked('ok')]);
      expect(box.text, 'ok');
      app.hear(waiting, 'sent');
      box.replace('');

      // Heard as sent long ago, its line above what was read: the one line is the second's.
      final long = box.send('continue');
      app.start('continue');
      app.hear(long, 'sent');
      app.after(600000);
      app.hear(box.send('continue'), 'unknown');
      app.after(1000);
      app.read([
        app.asked('', const Duration(minutes: 5)),
        app.asked('continue'),
      ]);
      expect(box.text, '');

      // A line from before the send is not its line.
      app.hear(box.send('stop'), 'unknown');
      app.read([app.asked('stop', const Duration(seconds: 1))]);
      expect(box.text, 'stop');
      box.replace('');

      // White space does not count.
      app.hear(box.send('fix  it\n\n  please'), 'unknown');
      app.read([app.asked('fix it\nplease ')]);
      expect(box.text, '');
    },
  );

  _run('a message longer than the computer keeps is found by its start', (app) {
    final long = 'word ' * 2000;
    app.hear(app.send('${long}end'), 'unknown');
    app.read([app.asked(long.substring(0, 8000))]);
    expect(app.sent.returned('m', 'a'), isNull);
    app.hear(app.send('${long}end'), 'unknown');
    app.read([app.asked(long.substring(0, 7000))]);
    expect(app.sent.returned('m', 'a'), '${long}end');
  });

  test("the conversation's end is told by this device's clock", () {
    final heardAt = DateTime(2026, 12, 23, 9, 0, 0, 250);
    for (final apart in const [Duration(minutes: 10), Duration(minutes: -10)]) {
      final theirs = heardAt.add(apart);
      int ago(int seconds) =>
          theirs.subtract(Duration(seconds: seconds)).millisecondsSinceEpoch;
      expect(
        conversationEnd({
          'now': theirs.millisecondsSinceEpoch,
          'hasMore': true,
          'rows': [
            {'turn': 4, 'at': ago(9), 'ask': 'fix it', 'answer': 'Done.'},
            {'turn': 5, 'at': null, 'ask': 'when?'},
            {'turn': 6, 'at': ago(2), 'ask': ''},
          ],
          'lastAsk': {'turn': 4, 'at': ago(9), 'ask': 'fix it'},
        }, heardAt),
        [
          (
            ask: 'fix it',
            at: heardAt.subtract(const Duration(seconds: 9)),
            dated: true,
          ),
          (
            ask: '',
            at: heardAt.subtract(const Duration(seconds: 2)),
            dated: true,
          ),
        ],
      );
      // A long turn leaves its ask above the rows.
      expect(
        conversationEnd({
          'now': theirs.millisecondsSinceEpoch,
          'hasMore': true,
          'rows': [
            {'turn': 6, 'at': ago(2), 'ask': ''},
          ],
          'lastAsk': {'turn': 4, 'at': ago(9), 'ask': 'fix it'},
        }, heardAt)!.first,
        (
          ask: 'fix it',
          at: heardAt.subtract(const Duration(seconds: 9)),
          dated: true,
        ),
      );
    }
    expect(conversationEnd(null, heardAt), isNull);
    expect(conversationEnd({'error': 'NOT_INDEXED'}, heardAt), isNull);
    // Without the computer's clock a line can't be placed.
    expect(conversationEnd({'rows': <Object>[]}, heardAt), isNull);
  });

  group('a conversation read back to where a message was sent', () {
    final sentAt = DateTime(2026, 12, 23, 9, 0, 0, 250);
    final heardAt = sentAt.add(const Duration(hours: 5));
    // The computer's clock is ten minutes ahead.
    int at(int minutes) =>
        sentAt.add(Duration(minutes: minutes + 10)).millisecondsSinceEpoch;
    Map<String, dynamic> page(
      List<(int turn, int? minutes, String ask)> rows, {
      bool hasMore = true,
      Map<String, Object?>? lastAsk,
    }) => {
      'now': at(300),
      'hasMore': hasMore,
      'rows': [
        for (final (turn, minutes, ask) in rows)
          {
            'turn': turn,
            'at': minutes == null ? null : at(minutes),
            'ask': ask,
          },
      ],
      'lastAsk': ?lastAsk,
    };

    /// Reads [pages], the last one first, the oldest again and again; and which were asked for.
    Future<(ConversationEnd?, List<int?>)> readBack(
      List<Map<String, dynamic>> pages,
    ) async {
      final asked = <int?>[];
      final end = await conversationBackTo(sentAt, () => heardAt, (
        before,
      ) async {
        asked.add(before);
        return asked.length > pages.length
            ? pages.last
            : pages[asked.length - 1];
      });
      return (end, asked);
    }

    test('page by page, until one begins before it', () async {
      final (end, asked) = await readBack([
        page([(8, 240, '')], lastAsk: {'turn': 6, 'at': at(90), 'ask': 'next'}),
        page([(6, 90, 'next'), (7, 120, '')]),
        page([(4, -1, 'before'), (5, 2, 'fix the footer')]),
      ]);
      expect(asked, [null, 8, 6]);
      expect(
        [for (final row in end!) row.ask],
        ['before', 'fix the footer', 'next', '', ''],
      );
      expect(end[1].at, sentAt.add(const Duration(minutes: 2)));
    });

    test('no further than it goes, than its rows are dated, or than 8 '
        'pages', () async {
      for (final (last, pages) in [
        (page([(8, 240, 'next')], hasMore: false), 1),
        (page([(8, null, 'next')]), 1),
        (page([(8, 240, 'next')]), 8),
      ]) {
        final (end, asked) = await readBack([last]);
        expect(end, isNotNull);
        expect(asked, hasLength(pages));
      }
    });

    test('a page with no rows is no answer', () async {
      expect((await readBack([{}])).$1, isNull);
      expect(
        (await readBack([
          page([(8, 240, 'next')]),
          {},
        ])).$1,
        isNull,
      );
    });
  });

  _run("a conversation read whole has the first one's line in it", (app) {
    final first = app.send('hello');
    app.after(1000);
    final second = app.send('hello');
    app.after(1000);
    app.hear(first, 'sent');
    app.hear(second, 'unknown');
    app.read(
      conversationEnd({
        'now': app.now.millisecondsSinceEpoch,
        'hasMore': false,
        'rows': [
          {'turn': 0, 'at': app.now.millisecondsSinceEpoch, 'ask': 'hello'},
        ],
      }, app.now),
    );
    expect(app.sent.returned('m', 'a'), 'hello');
  });

  _run('an outcome heard while the conversation is read wins', (app) {
    final box = _Box(app);
    final [sent, refused, waiting, unknown] = [
      for (final text in ['one', 'two', 'three', 'four']) box.send(text),
    ];
    app.sent.reconnected('m', app.now);
    app.hear(sent, 'sent');
    app.hear(refused, 'refused', _words);
    app.hear(waiting, 'waiting', 'It waits for the turn to end.');
    // Its line may be younger than the read under way: that one does not answer for it.
    app.hear(unknown, 'unknown');
    app.read([]);
    expect(box.text, 'two');
    expect(app.line, (text: _words, error: true));
    app.read([app.asked('four')]);
    expect(app.reads, ['m/a', 'm/a']);
    expect(box.text, 'two');
    app.hear(waiting, 'refused', _words);
    expect(box.text, 'two\n\nthree');
  });

  _run("a refusal wins over a line that was another app's", (app) {
    final id = app.send('yes');
    app.sent.reconnected('m', app.now);
    app.read([app.asked('yes')]);
    expect(app.sent.returned('m', 'a'), isNull);
    app.hear(id, 'refused', _words);
    expect(app.sent.returned('m', 'a'), 'yes');
    expect(app.line?.text, _words);
  });

  _run('one read per agent after a lost connection', (app) {
    app.sent.reconnected('m', app.now);
    expect(app.reads, isEmpty);
    app.send('one');
    app.send('two');
    app.send('three', agent: 'b');
    app.sent.begin('n', 'c', 'four');
    app.hear(app.send('five', agent: 'd'), 'sent');
    app.sent.reconnected('m', app.now);
    expect(app.reads, ['m/a', 'm/b']);
    app.read([app.asked('one')]);
    app.read([]);
    expect(app.sent.returned('m', 'a'), 'two');
    expect(app.sent.returned('m', 'b'), 'three');
    app.after(60000);
    expect(app.reads, hasLength(2));
  });

  _run('a failed read gives it back', (app) {
    final box = _Box(app)..send('one');
    app.sent.reconnected('m', app.now);
    app.read(null);
    expect(box.text, 'one');
    expect(app.line, (text: kMayNotHaveBeenSent, error: true));

    // Nobody answered for it yet: the next connection's read may find it.
    app.sent.reconnected('m', app.now);
    app.read([]);
    expect(box.text, 'one');
    app.sent.reconnected('m', app.now);
    app.read([app.asked('one')]);
    expect(box.text, '');
    expect(app.line, isNull);

    app.hear(box.send('two'), 'unknown');
    app._pending.removeAt(0).completeError(StateError('closed'));
    app._time.flushMicrotasks();
    expect(box.text, 'two');
  });

  _run('an id is used again only for unedited text nobody answered', (app) {
    final box = _Box(app);
    String lost(String text) {
      box.replace('');
      final id = box.send(text);
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(box.text, text);
      return id;
    }

    final id = lost('one');
    app.after(5000);
    expect(box.send(), id);
    expect(box.text, '');
    // It waits anew, and its first copy's line is its line too.
    app.after(1900);
    expect(app.line, isNull);
    app.sent.reconnected('m', app.now);
    app.read([app.asked('one', const Duration(seconds: 6))]);
    expect(box.text, '');

    String sentAgain() {
      final again = box.send();
      app.hear(again, 'sent');
      return again;
    }

    final edited = lost('two');
    box.type(' more');
    expect(sentAgain(), isNot(edited));
    final joined = lost('three');
    box.type('\n\nand this');
    expect(sentAgain(), isNot(joined));
    final heard = lost('four');
    app.hear(heard, 'refused', _words);
    expect(sentAgain(), isNot(heard));
    final refused = box.send('five');
    app.hear(refused, 'refused', _words);
    expect(sentAgain(), isNot(refused));
  });

  _run("another agent's box and line stay empty", (app) {
    final box = _Box(app);
    final other = _Box(app, 'b');
    app.hear(box.send('one'), 'refused', _words);
    expect(other.text, '');
    expect(app.sent.line('m', 'b'), isNull);
    expect(app.sent.returned('m', 'b'), isNull);
    expect(app.sent.line('n', 'a'), isNull);

    // The box turns to another agent and back: what came back is there, with what was typed under it.
    other.close();
    box.type('\n\nnext');
    box.follow('b');
    expect(box.text, '');
    box.type('for b');
    box.follow('a');
    expect(box.text, 'one\n\nnext');
    box.follow('b');
    expect(box.text, 'for b');
  });

  _run('a box turned away or closed while its send is under way', (app) {
    final box = _Box(app);
    // One that came back and is sent again: its copy leaves with it.
    app.hear(box.send('one'), 'refused', _words);
    final id = box.send();
    box.follow('b');
    expect(app.sent.box('m', 'a'), '');
    app.hear(id, 'refused', _words);
    expect(app.sent.box('m', 'a'), 'one');
    expect(box.text, '');

    // The send failed: the text is not lost with the box.
    box.follow('a');
    final failed = box.send();
    box.close();
    expect(app.sent.box('m', 'a'), '');
    app.sent.notSent(failed);
    expect(app.sent.returned('m', 'a'), 'one');
  });

  _run('a box that goes leaves what was typed, and its caret', (app) {
    _Box(app)
      ..type('half a thought')
      ..caret = 6
      ..close();
    final again = _Box(app);
    expect(again.text, 'half a thought');
    expect(again.caret, 6);

    // The same box turned to another agent and back.
    again.follow('b');
    expect(again.text, '');
    again
      ..type('for b')
      ..caret = 0
      ..follow('a');
    expect(again.text, 'half a thought');
    expect(again.caret, 6);
    again.follow('b');
    expect(again.text, 'for b');
    expect(again.caret, 0);

    // Deleted by the person, it does not come back.
    again
      ..replace('')
      ..close();
    expect(_Box(app, 'b').text, '');
  });

  for (final usedGoesLast in [true, false]) {
    _run('of the boxes that show one agent, the caret is that of the one typed '
        'in, which goes ${usedGoesLast ? 'last' : 'first'}', (app) {
      // A pager of two agents wraps: each is on more than one of its pages.
      final other = _Box(app);
      final used = _Box(app)
        ..type('half a thought')
        ..caret = 6;
      final next = _Box(app);
      expect(next.caret, 6);
      used
        ..type('ish')
        ..caret = 2;
      for (final box in [
        if (!usedGoesLast) used,
        other,
        next,
        if (usedGoesLast) used,
      ]) {
        box.close();
      }
      final again = _Box(app);
      expect(again.text, 'half aish thought');
      expect(again.caret, 2);
    });
  }

  _run("another agent's box, or another computer's, never shows it", (app) {
    _Box(app)
      ..type('half a thought')
      ..close();
    expect(_Box(app, 'b').text, '');
    expect(_Box(app, 'a', '', 'n').text, '');
    expect(_Box(app).text, 'half a thought');
  });

  _run('typed, sent and the box gone: nothing is left of it', (app) {
    final box = _Box(app)..type('ship it');
    final id = box.send();
    box
      ..type('next')
      ..close();
    app.hear(id, 'sent');
    expect(_Box(app).text, 'next');
  });

  _run('refused with no box there, it comes back once, above the draft', (app) {
    final box = _Box(app);
    final id = box.send('ship it');
    box
      ..type('half a thought')
      ..caret = 4
      ..close();
    app.hear(id, 'refused', _words);
    app.hear(id, 'refused', _words);
    final again = _Box(app);
    expect(again.text, 'ship it\n\nhalf a thought');
    // Still after "half".
    expect(again.caret, 'ship it\n\nhalf'.length);
  });

  for (final (went, left) in [
    (true, 'and this'),
    (false, 'ship it and this'),
  ]) {
    _run('the box goes while its send is under way, which '
        '${went ? 'goes' : 'does not go'}', (app) {
      final box = _Box(app)..type('ship it');
      final terminal = Completer<void>();
      box.press((text) async {
        await terminal.future;
        if (went) app.send(text);
        return went;
      });
      box
        ..type(' and this')
        ..caret = 'ship it and'.length
        ..close();
      terminal.complete();
      app._time.flushMicrotasks();
      final again = _Box(app);
      expect(again.text, left);
      expect(again.text.substring(0, again.caret), endsWith('and'));
    });
  }

  for (final (typed, left) in [
    ('', ''),
    ('\n\nnext', 'next'),
    ('ems, all of them', 'ship items, all of them'),
  ]) {
    _run("sent to another account's agent, \"ship it$typed\" in its box: "
        '"$left" is left, and no line', (app) {
      final box = _Box(app)
        ..type('  ship it$typed')
        ..caret = 9 + typed.length;
      app.sent.took('m', 'a', '  ship it');
      expect(box.text.trim(), left);
      expect(box.caret, box.text.length);
      app.after(3000);
      expect(app.line, isNull);
      expect(app.sent.returned('m', 'a'), isNull);
    });
  }

  _run('a computer that left the account takes what was typed to its agents', (
    app,
  ) {
    for (final machine in ['m', 'n']) {
      for (final agent in ['a', 'b']) {
        _Box(app, agent, '', machine)
          ..type('for $agent')
          ..close();
      }
    }
    app.sent.machineGone('m');
    expect(app.sent.box('m', 'a'), '');
    expect(app.sent.box('m', 'b'), '');
    expect(app.sent.box('n', 'a'), 'for a');
  });

  _run('a deleted agent and a sign-out let go what was typed', (app) {
    void leave(String agent) => _Box(app, agent)
      ..type('for $agent')
      ..close();
    leave('a');
    leave('b');
    expect(app.sent.box('m', 'a'), 'for a');
    app.sent.agentGone('m', 'a');
    expect(_Box(app).text, '');
    expect(app.sent.box('m', 'b'), 'for b');
    app.sent.clear();
    expect(_Box(app, 'b').text, '');
  });

  _run('what is typed for 20 agents is kept, the one left longest ago first '
      'to go', (app) {
    // It came back: neither dropped nor counted.
    app.hear(app.send('ship it', agent: 'back'), 'refused', _words);
    // On the screen: nor is this.
    final shown = _Box(app, 'shown')..type('shown');
    for (var i = 0; i < 20; i++) {
      _Box(app, '$i')
        ..type('for $i')
        ..close();
    }
    expect(app.sent.box('m', '0'), 'for 0');
    // Looked at again, it is the last to go.
    _Box(app, '0').close();
    _Box(app, '20')
      ..type('for 20')
      ..close();
    expect(app.sent.box('m', '1'), '');
    for (final i in [0, for (var i = 2; i <= 20; i++) i]) {
      expect(app.sent.box('m', '$i'), 'for $i');
    }
    expect(app.sent.box('m', 'back'), 'ship it');

    // The agent a box turns to is on the screen before the one it leaves counts.
    shown.follow('2');
    expect(shown.text, 'for 2');
    expect(app.sent.box('m', 'shown'), 'shown');
  });

  _run('and 200,000 characters of it in all', (app) {
    void leave(String agent, int characters) => _Box(app, agent)
      ..type('x' * characters)
      ..close();
    int kept(String agent) => app.sent.box('m', agent).length;
    leave('a', 100000);
    leave('b', 60000);
    leave('c', 40000);
    expect([kept('a'), kept('b'), kept('c')], [100000, 60000, 40000]);
    leave('d', 1);
    expect([kept('a'), kept('b'), kept('c'), kept('d')], [0, 60000, 40000, 1]);

    // One alone over it is not kept, and takes none with it.
    leave('e', 200001);
    expect([kept('b'), kept('c'), kept('d'), kept('e')], [60000, 40000, 1, 0]);
    leave('f', 200000);
    expect([kept('b'), kept('c'), kept('d'), kept('f')], [0, 0, 0, 200000]);
  });

  _run('what came back stays when its box goes, changed or not', (app) {
    // A box is made with its first text; what came back goes before it.
    expect(_Box(app, 'a', 'a first task').text, 'a first task');
    expect(app.sent.box('m', 'a'), 'a first task');
    app.hear(app.send('one', agent: 'b'), 'refused', _words);
    final box = _Box(app, 'b', 'a first task');
    expect(box.text, 'one');
    // Changed, it is still what the person would lose.
    box.replace('one more');
    box.close();
    expect(_Box(app, 'b').text, 'one more');
  });

  _run('two boxes on one agent hold the same', (app) {
    final box = _Box(app), twin = _Box(app);
    box.type('one');
    expect(twin.text, 'one');
    app.hear(twin.send(), 'refused', _words);
    expect(box.text, 'one');
    expect(twin.text, 'one');
    twin
      ..type('\n\nnext')
      ..close();
    expect(box.text, 'one\n\nnext');
  });

  _run('a send that fails leaves the text once', (app) {
    final box = _Box(app)..type('one');
    app.sent.notSent(box.send());
    expect(box.text, 'one');
    app.after(3000);
    expect(app.line, isNull);

    // From the mic: who sent it keeps it.
    app.sent.notSent(app.send('spoken'));
    expect(box.text, 'one');
    expect(app._time.pendingTimers, isEmpty);

    // Sent again after no answer, it keeps its id through a send that fails.
    box.replace('');
    final id = box.send('two');
    app.sent.reconnected('m', app.now);
    app.read([]);
    app.sent.notSent(box.send());
    expect(box.text, 'two');
    expect(box.send(), id);
    expect(box.text, '');
  });

  _run('with no box on screen, what came back is sent from where it is', (app) {
    app.hear(app.send('spoken'), 'refused', _words);
    expect(app.sent.returned('m', 'a'), 'spoken');
    // Again, and refused again: it is there once.
    final again = app.send('spoken');
    expect(app.sent.returned('m', 'a'), isNull);
    expect(app.line, isNull);
    app.hear(again, 'refused', _words);
    expect(app.sent.box('m', 'a'), 'spoken');
    app.sent.notSent(app.send('spoken'));
    expect(app.sent.box('m', 'a'), 'spoken');
    app.hear(app.send('spoken'), 'sent');
    expect(app.sent.box('m', 'a'), '');
  });

  _run('an error line goes with the next send, its text, or the next turn', (
    app,
  ) {
    final box = _Box(app);
    // It gave text back: until the box is empty.
    app.hear(box.send('one'), 'refused', _words);
    app.start('');
    box.type(' more');
    expect(app.line?.text, _words);
    box.replace('');
    expect(app.line, isNull);

    // It gave nothing back: until the next turn.
    app.hear(box.send('two'), 'in_prompt', _words);
    box.type('next');
    box.replace('');
    app.start('', 'b');
    expect(app.line?.text, _words);
    app.start('');
    expect(app.line, isNull);

    app.hear(box.send('three'), 'in_prompt', _words);
    app.send('four');
    expect(app.line, isNull);
  });

  _run("Enter in the agent's terminal takes the line of what was left there", (
    app,
  ) {
    final box = _Box(app);
    final first = box.send('one'), second = box.send('two');
    app.hear(first, 'in_prompt', _words);
    app.hear(second, 'in_prompt', _words);
    app.sent.entered('m', 'b');
    expect(app.line, (text: _words, error: true));
    // It answers the open question.
    app.asking = true;
    app.sent.entered('m', 'a');
    expect(app.line, (text: _words, error: true));
    app.asking = false;
    app.sent.entered('m', 'a');
    expect(app.line, isNull);
    expect(box.text, '');

    // What was refused is in the box, changed by the person or not.
    app.hear(box.send('three'), 'refused', _words);
    app.sent.entered('m', 'a');
    expect(app.line, (text: _words, error: true));
    box.type(' more');
    app.sent.entered('m', 'a');
    expect(app.line, (text: _words, error: true));
    expect(box.text, 'three more');
    expect(app.reads, isEmpty);
  });

  _run("a turn's end looks for what was left in the agent's prompt", (app) {
    final box = _Box(app);
    void ends(ConversationEnd? end, {bool replay = false}) {
      app.after(1000);
      app.reads.clear();
      app.sent.turnEnded('m', 'a', replay: replay);
      expect(app.reads, ['m/a']);
      app.read(end);
      expect(app.reads, ['m/a'], reason: 'once');
    }

    final first = box.send('one'), second = box.send('two');
    app.hear(first, 'in_prompt', _words);
    app.hear(second, 'in_prompt', 'The second.');
    ends(null);
    // One read again from the agent's history does too.
    ends(null, replay: true);
    expect(app.line, (text: 'The second.', error: true));
    ends([app.asked('one', const Duration(minutes: 1)), app.asked('other')]);
    expect(app.line, (text: 'The second.', error: true));
    ends([app.asked('two')]);
    expect(app.line, (text: _words, error: true));
    expect(box.text, '');
    ends([(ask: 'one', at: app.now, dated: false)]);
    expect(app.line, isNull);
    expect(box.text, '');
  });

  _run("a turn's end reads nothing where nothing was left in the prompt", (
    app,
  ) {
    final box = _Box(app);
    app.sent.turnEnded('m', 'a');
    box.send('one');
    app.sent.turnEnded('m', 'a');
    app.hear(box.send('two'), 'refused', _words);
    app.sent.turnEnded('m', 'a');
    box.type(' more');
    app.sent.turnEnded('m', 'a');
    expect(app.line, (text: _words, error: true));
    app.hear(app.send('three', agent: 'b'), 'in_prompt', _words);
    app.sent.turnEnded('m', 'a');
    expect(app.reads, isEmpty);
  });

  _run("the line of the same words sent before is not what was left's", (app) {
    final box = _Box(app);
    void ends(ConversationEnd end) {
      app.after(1000);
      app.sent.turnEnded('m', 'a');
      app.read(end);
    }

    // One with no time of its own.
    final before = box.send('yes');
    app.start('yes');
    app.hear(before, 'sent');
    app.after(1000);
    app.hear(box.send('yes'), 'in_prompt', _words);
    ends([(ask: 'yes', at: app.now, dated: false)]);
    expect(app.line, (text: _words, error: true));
    app.start('');

    // One typed after the second was sent.
    final first = box.send('go on'), second = box.send('go on');
    app.hear(first, 'sent');
    app.hear(second, 'in_prompt', _words);
    ends([app.asked('go on')]);
    expect(app.line, (text: _words, error: true));
    ends([app.asked('go on'), app.asked('go on')]);
    expect(app.line, isNull);
  });

  _run('what one computer has open says nothing of another', (app) {
    final box = _Box(app);
    app.sent.outcome('m', {
      'messageId': box.send('one'),
      'state': 'refused',
      'message': _words,
      'question': {'id': 'q'},
    });
    app.sent.questionsOpen('n', {});
    app.sent.questionAsked('n', 'a', 'other');
    app.sent.questionAsked('m', 'b', 'other');
    app.sent.questionClosed('n', 'a', 'q');
    app.sent.questionClosed('m', 'b', 'q');
    app.sent.turnEnded('m', 'b');
    expect(app.line?.text, _words);

    // Changed by the person, the text stays too.
    box.type(' more');
    app.sent.questionsOpen('m', {});
    expect(app.line, isNull);
    expect(box.text, 'one more');
  });

  _run('a gone agent takes its messages and its text', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    final id = box.send('two');
    app.hear(app.send('three', agent: 'b'), 'refused', _words);
    app.sent.reconnected('m', app.now);
    app.sent.agentGone('m', 'a');
    expect(box.text, '');
    expect(app.line, isNull);
    expect(app._time.pendingTimers, isEmpty);
    app.read([]);
    app.hear(id, 'refused', _words);
    expect(app.sent.box('m', 'a'), '');
    expect(app.sent.returned('m', 'b'), 'three');
  });

  _run('signed out, nothing is left', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    app.send('two', agent: 'b');
    var told = 0;
    app.sent.addListener(() => told++);
    app.sent.clear();
    expect(told, 1);
    expect(box.text, '');
    expect(app.line, isNull);
    expect(app._time.pendingTimers, isEmpty);
    // The box goes on with the next account's agents.
    app.hear(box.send('three'), 'refused', _words);
    expect(box.text, 'three');
  });

  _run('an answer that comes after the app let it go does nothing', (app) {
    final box = _Box(app)..send('one');
    app.sent.reconnected('m', app.now);
    app.sent.dispose();
    app.read([]);
    expect(app._time.pendingTimers, isEmpty);
    box.close();
  });

  _run('the 21st lets the oldest go', (app) {
    final ids = [
      for (var i = 0; i <= SentMessages.maxPerAgent; i++) app.send('$i'),
    ];
    app.after(2100);
    expect(app.line?.text, '20 messages waiting');
    app.hear(ids.first, 'refused', _words);
    expect(app.sent.returned('m', 'a'), isNull);
    app.hear(ids[1], 'refused', _words);
    expect(app.sent.returned('m', 'a'), '1');

    // One already sent goes before one that waits.
    app.hear(ids.last, 'sent');
    app.send('one more');
    app.hear(ids[2], 'refused', _words);
    expect(app.sent.returned('m', 'a'), '1\n\n2');
  });

  _run('a computer that says no outcomes keeps nothing', (app) {
    app.answers = false;
    final box = _Box(app)..type('one');
    box.send();
    expect(box.text, '');
    app.sent.reconnected('m', app.now);
    app.after(3000);
    expect(app.reads, isEmpty);
    expect(app.line, isNull);
    expect(app._time.pendingTimers, isEmpty);

    // What came back before the computer lost them still leaves the box as it is sent.
    app.answers = true;
    app.hear(box.send('two'), 'refused', _words);
    app.answers = false;
    box.send();
    expect(box.text, '');
  });

  _run(
    'a picture or a file left behind is said once, on a refusal and on not known',
    (app) {
      app.hear(app.send('one', attached: Attached.picture), 'refused', _words);
      expect(app.line, (
        text:
            "$_words The picture may still be in the agent's prompt. Check before adding it again.",
        error: true,
      ));
      app.hear(app.send('two', attached: Attached.file), 'unknown');
      app.read([]);
      expect(
        app.line?.text,
        "$kMayNotHaveBeenSent The file may still be in the agent's prompt. Check before adding it again.",
      );
      // It is in the agent's prompt, with the text.
      app.hear(
        app.send('three', attached: Attached.picture),
        'in_prompt',
        _words,
      );
      expect(app.line?.text, _words);
      // Nor of the next message.
      app.hear(app.send('four'), 'refused', _words);
      expect(app.line?.text, _words);
    },
  );

  _run(
    'a row dated in whole seconds, or not at all, still answers its message',
    (app) {
      int at(Duration elapsed) => _start.add(elapsed).millisecondsSinceEpoch;
      void reply(
        List<Map<String, Object?>> rows, {
        Map<String, Object?>? lastAsk,
        int? lastAt,
      }) => app.read(
        conversationEnd({
          'now': app.now.millisecondsSinceEpoch,
          'hasMore': true,
          'rows': rows,
          'lastAsk': lastAsk,
          'lastAt': lastAt,
        }, app.now),
      );

      app.after(400);
      app.hear(app.send('one'), 'unknown');
      app.after(1600);
      reply([
        {'turn': 1, 'at': at(Duration.zero), 'ask': 'one'},
      ]);
      expect(app.sent.returned('m', 'a'), isNull);

      // The second before the send is over by then.
      app.after(400);
      app.hear(app.send('two'), 'unknown');
      reply([
        {'turn': 2, 'at': at(const Duration(seconds: 1)), 'ask': 'two'},
      ]);
      expect(app.sent.returned('m', 'a'), 'two');

      // No row has a time: the last ask is as old as the conversation's last word.
      const last = {'turn': 4, 'at': null, 'ask': 'four'};
      const above = {'turn': 5, 'at': null, 'ask': 'five'};
      for (final (ask, rows) in [
        (
          last,
          [
            {'turn': 3, 'at': null, 'ask': 'three'},
            last,
          ],
        ),
        // A long turn leaves its ask above the rows.
        (
          above,
          [
            {'turn': 6, 'at': null, 'ask': ''},
          ],
        ),
      ]) {
        app.hear(app.send(ask['ask']! as String), 'unknown');
        app.after(1000);
        reply(rows, lastAsk: ask, lastAt: app.now.millisecondsSinceEpoch - 100);
        expect(app.sent.returned('m', 'a'), 'two');
      }
      // An ask before the last can't be placed.
      app.hear(app.send('three'), 'unknown');
      reply(
        [
          {'turn': 3, 'at': null, 'ask': 'three'},
          last,
        ],
        lastAsk: last,
        lastAt: app.now.millisecondsSinceEpoch,
      );
      expect(app.sent.returned('m', 'a'), 'two\n\nthree');
    },
  );

  _run('sent again while the next is typed under it, it leaves the box', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    box.type('\n\nnext');
    final again = app.send('one');
    expect(box.text, 'next');
    expect(app.line, isNull);
    app.hear(again, 'refused', _words);
    expect(box.text, 'one\n\nnext');
    app.hear(app.send('one'), 'sent');
    expect(box.text, 'next');
  });

  _run('what is sent leaves the box at once, and is back if it cannot go', (
    app,
  ) {
    final box = _Box(app)..type('one');
    final id = box.send();
    expect(box.text, '');
    box.type('next');
    app.sent.notSent(id);
    expect(box.text, 'one\n\nnext');
    // What became of it is heard first: it is there once, or not at all.
    box.replace('two');
    final sent = box.send();
    app.hear(sent, 'sent');
    app.sent.notSent(sent);
    expect(box.text, '');
    box.replace('three');
    final refused = box.send();
    app.hear(refused, 'refused', _words);
    app.sent.notSent(refused);
    expect(box.text, 'three');
  });

  _run('all of a box that is off the screen is sent from where it is', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    box
      ..type('\n\nnext')
      ..close();
    final id = app.send('one\n\nnext');
    expect(app.sent.box('m', 'a'), '');
    expect(app.line, isNull);
    app.sent.notSent(id);
    expect(app.sent.box('m', 'a'), 'one\n\nnext');
    expect(app.line, (text: _words, error: true));
  });

  _run('an error line stays with the text that is still back', (app) {
    app.hear(app.send('one'), 'refused', _words);
    final other = app.send('two');
    expect(app.sent.returned('m', 'a'), 'one');
    expect(app.line, (text: _words, error: true));
    app.hear(other, 'sent');
    expect(app.line, (text: _words, error: true));

    // Sent again, the line goes with the text, and is back with it if it can't go.
    final again = app.send('one');
    expect(app.line, isNull);
    app.sent.notSent(again);
    expect(app.sent.returned('m', 'a'), 'one');
    expect(app.line, (text: _words, error: true));
  });

  _run('a line whose text was changed goes with the next turn', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    box.type(' more');
    expect(app.line, (text: _words, error: true));
    app.start('');
    expect(app.line, isNull);
    expect(box.text, 'one more');
  });

  _run('words that it waits take what was given back out again', (app) {
    const waits = 'It waits for the turn to end.';
    final box = _Box(app);
    final first = box.send('one'), second = box.send('two');
    app.sent.reconnected('m', app.now);
    app.read([]);
    box.type('\n\nnext');
    expect(box.text, 'one\n\ntwo\n\nnext');
    app.after(3000);

    // Harness has it: here too it would be sent twice.
    app.hear(second, 'waiting', waits);
    app.after(1);
    expect(box.text, 'one\n\nnext');
    app.hear(first, 'waiting', waits);
    app.after(1);
    expect(box.text, 'next');
    expect(app.line, (text: '2 messages waiting', error: false));
    app.hear(second, 'sent');
    expect(app.line, (text: waits, error: false));
    app.hear(first, 'refused', _words);
    expect(box.text, 'one\n\nnext');
    expect(app.line, (text: _words, error: true));

    // What the person changed is theirs, and stays.
    box.replace('');
    final changed = box.send('three');
    app.sent.reconnected('m', app.now);
    app.read([]);
    box.type(' more');
    app.hear(changed, 'waiting', waits);
    app.after(3000);
    expect(box.text, 'three more');
    expect(app.line, (text: waits, error: false));
    app.hear(changed, 'refused', _words);
    expect(box.text, 'three more');
    expect(app.line, (text: _words, error: true));
  });

  _run('sent wins over a refusal, and what has gone is not read for again', (
    app,
  ) {
    final box = _Box(app);
    final refused = box.send('one');
    app.hear(refused, 'refused', _words);
    expect(box.text, 'one');
    app.hear(refused, 'sent');
    expect(box.text, '');
    expect(app.line, isNull);

    final found = box.send('two');
    app.sent.reconnected('m', app.now);
    app.read([app.asked('two')]);
    app.sent.reconnected('m', app.now);
    app.hear(found, 'unknown', _words);
    expect(app.reads, hasLength(1));
    expect(box.text, '');
    expect(app.line, isNull);
  });

  _run('changed while it is looked for, and found: its line goes', (app) {
    final box = _Box(app);
    final id = box.send('one');
    app.sent.reconnected('m', app.now);
    app.read([]);
    app.hear(id, 'unknown', _words);
    box.type(' more');
    expect(app.line, (text: _words, error: true));
    app.read([app.asked('one')]);
    expect(app.line, isNull);
    expect(box.text, 'one more');
  });

  _run("left in the agent's prompt is said, though its text was deleted", (
    app,
  ) {
    final box = _Box(app);
    String deleted(String text) {
      final id = box.send(text);
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(box.text, text);
      box.replace('');
      expect(app.line, isNull);
      return id;
    }

    app.hear(deleted('one'), 'in_prompt', _words);
    expect(app.line, (text: _words, error: true));
    expect(box.text, '');
    // A refusal is about text they are done with.
    app.start('');
    app.hear(deleted('two'), 'refused', _words);
    expect(app.line, isNull);
    expect(box.text, '');
  });

  _run('the line of one heard as sent is its own, whichever was sent first', (
    app,
  ) {
    final box = _Box(app);
    final first = box.send('go on'), second = box.send('go on');
    app.after(1000);
    app.hear(second, 'sent');
    app.hear(first, 'unknown');
    app.read([app.asked('go on')]);
    expect(box.text, 'go on');
  });

  _run('the same words before and after a /clear', (app) {
    final box = _Box(app);
    final before = box.send('continue');
    app.start('continue');
    app.hear(before, 'sent');
    // Harness is sure of it late.
    box.send('/clear');
    app.after(1000);
    app.hear(box.send('continue'), 'unknown');
    app.after(1000);
    app.read(
      conversationEnd({
        'now': app.now.millisecondsSinceEpoch,
        'hasMore': false,
        'rows': [
          {'turn': 0, 'at': app.now.millisecondsSinceEpoch, 'ask': 'continue'},
        ],
      }, app.now),
    );
    expect(box.text, '');
    expect(app.line, isNull);
  });

  _run(
    "a send that fails leaves the text, the person's own on an older computer",
    (app) {
      app.answers = false;
      final box = _Box(app)..type('one');
      final id = box.send();
      expect(box.text, '');
      app.sent.notSent(id);
      expect(box.text, 'one');
      expect(app.sent.returned('m', 'a'), isNull);
      expect(app.line, isNull);
    },
  );

  _run('a message with a picture is found by its text', (app) {
    void look(String text, String ask, {Attached? attached}) {
      app.hear(app.send(text, attached: attached), 'unknown');
      app.read([app.asked(ask)]);
    }

    look('this row', '[Image #1] this row', attached: Attached.picture);
    look('this row', '/tmp/notes.md\n this  row', attached: Attached.file);
    final long = 'word ' * 2000;
    look(
      long,
      '[Image #1] $long'.substring(0, 8000),
      attached: Attached.picture,
    );
    expect(app.sent.returned('m', 'a'), isNull);

    // Another message that ends the same is not it, nor is one behind a file this one had not.
    look('row', '[Image #1] this arrow', attached: Attached.picture);
    expect(app.sent.returned('m', 'a'), 'row');
    app.sent.dropReturned('m', 'a');
    look('this row', '/tmp/notes.md this row');
    expect(app.sent.returned('m', 'a'), 'this row');
  });

  _run("a teammate's message that ends the same is not the person's (#6168)", (
    app,
  ) {
    void look(String text, String ask, {Attached? attached}) {
      app.hear(app.send(text, attached: attached), 'unknown');
      app.read([app.asked(ask)]);
    }

    const head = '[m0abc123 from Builder03-c484 · Claude Code · MacbookPro]';
    look('please run the tests', '$head\nWhen you can, please run the tests');
    expect(app.sent.returned('m', 'a'), 'please run the tests');
    app.sent.dropReturned('m', 'a');
    look(
      'this row',
      '[Harness] Agent Messages are on.\n\n$head\nLook: this row',
      attached: Attached.picture,
    );
    expect(app.sent.returned('m', 'a'), 'this row');
    app.sent.dropReturned('m', 'a');

    // The person's own words with a head in them are theirs.
    look('$head\nhi', '$head\nhi');
    expect(app.sent.returned('m', 'a'), isNull);
  });

  _run(
    'an ask with no time is that of the last that went, not of the same words sent since',
    (app) {
      void reply(String ask) => app.read(
        conversationEnd({
          'now': app.now.millisecondsSinceEpoch,
          'rows': [
            {'turn': 1, 'at': null, 'ask': ask},
          ],
          'lastAsk': {'turn': 1, 'at': null, 'ask': ask},
          'lastAt': app.now.millisecondsSinceEpoch,
        }, app.now),
      );

      // The turn of the first ends after the second was sent, which the agent never took.
      app.hear(app.send('continue'), 'sent');
      app.after(60000);
      app.hear(app.send('continue'), 'unknown', _words);
      app.after(1000);
      reply('continue');
      expect(app.sent.returned('m', 'a'), 'continue');
      expect(app.line, (text: _words, error: true));
      app.hear(app.send('continue'), 'sent');
      expect(app.sent.returned('m', 'a'), isNull);

      // Nor one that was found, its outcome never heard.
      app.send('go on');
      app.sent.reconnected('m', app.now);
      reply('go on');
      expect(app.sent.returned('m', 'a'), isNull);
      app.after(60000);
      app.send('go on');
      app.sent.reconnected('m', app.now);
      reply('go on');
      expect(app.sent.returned('m', 'a'), 'go on');
      app.hear(app.send('go on'), 'sent');

      // It stays its own: Harness has it after all, and nobody hears it go.
      final found = app.send('ok');
      app.sent.reconnected('m', app.now);
      reply('ok');
      app.hear(found, 'waiting');
      app.sent.reconnected('m', app.now);
      reply('ok');
      expect(app.sent.returned('m', 'a'), isNull);
    },
  );

  _run('one that went gives way to the next, heard or not, before one back', (
    app,
  ) {
    app.hear(app.send('one'), 'refused', _words);
    for (var i = 0; i < SentMessages.maxPerAgent; i++) {
      app.send('$i');
      app.sent.reconnected('m', app.now);
      app.read([app.asked('$i')]);
    }
    expect(app.sent.returned('m', 'a'), 'one');
    expect(app.line, (text: _words, error: true));
  });

  for (final (what, back, waits, typed, left) in [
    ('the same words', null, 'yes', 'yes', 'yes'),
    ('words that hold it', null, 'say yes', 'yes', 'say yes'),
    ('one sent after what goes again', 'one', 'two', '\n\nnext', 'two'),
  ]) {
    _run('back while Send takes the terminal back, it stays: $what', (app) {
      final box = _Box(app);
      final first = back == null ? null : box.send(back);
      final second = box.send(waits);
      if (first != null) app.hear(first, 'refused', _words);
      box.type(typed);
      app.after(600);
      final terminal = Completer<void>();
      String? id;
      box.press((text) async {
        await terminal.future;
        id = app.send(text);
        return true;
      });
      final goes = box.text;
      app.hear(second, 'refused', 'The second.');
      expect(box.text, '$left\n\n$goes');

      terminal.complete();
      app._time.flushMicrotasks();
      expect(box.text, left);
      expect(app.sent.returned('m', 'a'), left);
      expect(app.line, (text: 'The second.', error: true));
      app.hear(id!, 'sent');
      expect(box.text, left);
    });
  }

  for (final (typed, left) in [
    ('ship it and the next one', 'and the next one'),
    ('ship it\n\nnext', 'next'),
    ('ship items', 'ship items'),
    ('worship it', 'worship it'),
    ('the next one, then ship it', 'the next one, then ship it'),
  ]) {
    _run(
      'changed to "$typed" while Send takes the terminal back, the box keeps '
      '"$left"',
      (app) {
        final box = _Box(app)..type('ship it');
        final taken = Completer<void>();
        box.press((text) async {
          await taken.future;
          app.sent.begin('m', 'a', text);
          return true;
        });
        box.replace(typed);
        taken.complete();
        app.after(1);
        expect(box.text, left);
        box.close();
      },
    );
  }

  _run('a send that returns late leaves the next one alone', (app) {
    final socket = Completer<bool>(), terminal = Completer<bool>();
    _Box(app)
      ..type('one')
      ..press((text) {
        app.send(text);
        return socket.future;
      })
      ..close();
    final box = _Box(app)
      ..type('two')
      ..press((_) => terminal.future);
    socket.complete(true);
    app._time.flushMicrotasks();
    expect(app.sent.sending('m', 'a'), isTrue);
    // Its page goes too: the text waits in its agent's box.
    box.close();
    expect(app.sent.box('m', 'a'), 'two');
    terminal.complete(false);
    app._time.flushMicrotasks();
    expect(app.sent.sending('m', 'a'), isFalse);
    expect(app.sent.box('m', 'a'), 'two');
  });

  _run('typing rebuilds nothing', (app) {
    final box = _Box(app);
    app.hear(box.send('one'), 'refused', _words);
    var told = 0;
    app.sent.addListener(() => told++);
    box
      ..type('\n\nn')
      ..type('ext');
    expect(told, 0);
    box.replace('one more');
    expect(told, 1);
  });

  /// One sent while the agent works, and in its own queue: it waits.
  ({_Box box, String id}) queued(_App app, [String text = 'fix the footer']) {
    app.working = true;
    final box = _Box(app);
    final id = box.send(text);
    app.hear(id, 'sent');
    expect(app.rows, [text]);
    return (box: box, id: id);
  }

  /// Its words are in the box again, with the line that says why.
  void isBack(_App app, String text) {
    expect(app.rows, isEmpty);
    expect(app.sent.box('m', 'a'), text);
    expect(app.sent.returned('m', 'a'), text);
    expect(app.line, (text: kMayNotHaveBeenSent, error: true));
    expect(app.chatLine, app.line);
  }

  /// It waits on: nothing of it is in the box, and nothing is said.
  void waitsOn(_App app, [String text = 'fix the footer']) {
    expect(app.rows, [text]);
    expect(app.sent.box('m', 'a'), '');
    expect(app.line, isNull);
  }

  /// They are in the agent's own prompt: the line says so, their rows stand without a wait, and nothing is in the box.
  void isLeft(_App app, List<String> texts, [String words = kStillInPrompt]) {
    expect(
      [for (final row in app.sent.rows('m', 'a')) (row.text, row.says)],
      [for (final text in texts) (text, false)],
    );
    expect(app.line, (text: words, error: true));
    expect(app.chatLine, app.line);
    expect(app.sent.box('m', 'a'), '');
  }

  group("left in the agent's own prompt, its row stands with the line", () {
    /// Two that waited, put back there by a Stop.
    void leftTwo(_App app) {
      queued(app, 'one');
      app.after(1000);
      app.hear(app.send('two'), 'sent');
      app.working = false;
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.draft);
      app.read([]);
      isLeft(app, ['one', 'two']);
      app.reads.clear();
    }

    void isGone(_App app) {
      expect(app.rows, isEmpty);
      expect(app.line, isNull);
      expect(app.sent.box('m', 'a'), '');
    }

    for (final (what, ends) in <(String, void Function(_App))>[
      ('one more is sent', (app) => app.send('three')),
      (
        "Enter is pressed in the agent's terminal here",
        (app) => app.sent.entered('m', 'a'),
      ),
      ("the agent's next turn, by them", (app) => app.start('one\ntwo')),
      ("the agent's next turn, by another word", (app) => app.start('')),
      ('their line, in the middle of a turn', (app) => app.says('one\ntwo')),
      ('the agent gone', (app) => app.sent.agentGone('m', 'a')),
      ('the computer gone', (app) => app.sent.machineGone('m')),
      ('signed out', (app) => app.sent.clear()),
    ]) {
      _run('until $what', (app) {
        leftTwo(app);
        ends(app);
        isGone(app);
        app.after(3600000);
        expect(app.sent.box('m', 'a'), '');
        expect(app.reads, isEmpty);
      });
    }

    for (final (what, looks) in <(String, void Function(_App))>[
      ("a turn's end", (app) => app.sent.turnEnded('m', 'a')),
      ('the computer back', (app) => app.sent.reconnected('m', app.now)),
    ]) {
      _run('$what, and their line is in the conversation: until the chat has '
          'it', (app) {
        leftTwo(app);
        app.after(1000);
        looks(app);
        app.chat = Completer();
        app.read([app.asked('one\ntwo')]);
        isLeft(app, ['one', 'two']);
        app.chat!.complete(true);
        app._time.flushMicrotasks();
        isGone(app);
      });

      _run('$what, and it is not: they stand', (app) {
        leftTwo(app);
        looks(app);
        app.read([]);
        isLeft(app, ['one', 'two']);
        looks(app);
        app.read(null);
        isLeft(app, ['one', 'two']);
      });
    }

    _run('sent on in other words while the phone was away: a turn began since, '
        'and took them', (app) {
      leftTwo(app);
      app.after(1000);
      final changed = app.asked('one\ntwo, and the menu');
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.read([changed]);
      isGone(app);
    });

    _run('a turn from before they were left there, or of no known time, took '
        'nothing', (app) {
      final before = app.asked('fix the page');
      leftTwo(app);
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.read([before, (ask: 'fix it', at: app.now, dated: false)]);
      isLeft(app, ['one', 'two']);
    });

    _run('read, and the chat cannot be: the line would be wrong, so both go', (
      app,
    ) {
      leftTwo(app);
      app.after(1000);
      app.sent.turnEnded('m', 'a');
      app.chat = Completer();
      app.read([app.asked('one\ntwo')]);
      app.chat!.complete(false);
      app._time.flushMicrotasks();
      isGone(app);
    });

    _run('one of the two read: the other stands on', (app) {
      leftTwo(app);
      app.says('one');
      isLeft(app, ['two']);
      app.after(1000);
      app.sent.turnEnded('m', 'a');
      app.read([app.asked('two')]);
      isGone(app);
    });

    _run('read, as another is looked for: it goes', (app) {
      app.working = true;
      final first = app.send('one'), second = app.send('two');
      app.hear(first, 'in_prompt', _words);
      app.after(1000);
      app.hear(second, 'unknown', _words);
      app.read([app.asked('one')]);
      expect(app.line, isNull);
      expect(app.rows, ['two']);
    });

    _run('a question answered: they stand on', (app) {
      leftTwo(app);
      app.asking = true;
      app.sent.entered('m', 'a');
      isLeft(app, ['one', 'two']);
    });

    for (final again in [false, true]) {
      _run('its engine gone${again ? ', another asked for here' : ''}, and its '
          'prompt with it: the words are back', (app) {
        leftTwo(app);
        app.after(1000);
        app.sent.engineGone('m', 'a', asked: again ? app.now : null);
        app.read([app.asked('fix the page', const Duration(minutes: 1))]);
        isBack(app, 'one\n\ntwo');
        // Heard again of the same end, nothing is there twice.
        app.sent.engineGone('m', 'a');
        expect(app.sent.box('m', 'a'), 'one\n\ntwo');
      });
    }

    _run('its engine gone, and sent on before: read, and not back', (app) {
      leftTwo(app);
      app.after(1000);
      final its = app.asked('one\ntwo');
      app.sent.engineGone('m', 'a');
      app.read([its]);
      isGone(app);
    });

    _run('its engine gone, and no answer: they are looked for as it is heard '
        'again', (app) {
      leftTwo(app);
      app.sent.engineGone('m', 'a');
      app.read(null);
      expect(app.rows, ['one', 'two']);
      expect(app.sent.box('m', 'a'), '');
      app.sent.engineGone('m', 'a');
      app.read([]);
      isBack(app, 'one\n\ntwo');
    });

    _run('its engine gone: one that never had a row is back too, an older line '
        'in its words not taken for it', (app) {
      app.hear(app.send('go on'), 'sent');
      app.after(1000);
      app.hear(app.send('go on'), 'in_prompt', _words);
      app.sent.engineGone('m', 'a');
      app.read([(ask: 'go on', at: app.now, dated: false)]);
      isBack(app, 'go on');
    });

    _run('the app closed: neither is there after', (app) {
      leftTwo(app);
      final again = app.reopened();
      again.sent.reconnected('m', app.now);
      isGone(again);
      expect(again.reads, isEmpty);
    });

    _run('as the computer tells it, in the order sent, with the one that waits '
        'on', (app) {
      app.working = true;
      final ids = [
        for (final text in ['one', 'two', 'three'])
          () {
            app.after(100);
            return app.send(text);
          }(),
      ];
      app.hear(ids[2], 'in_prompt', _words);
      app.hear(ids[0], 'in_prompt', _words);
      expect(
        [for (final row in app.sent.rows('m', 'a')) (row.text, row.says)],
        [('one', false), ('two', true), ('three', false)],
      );
      expect(app.chatLine, (text: _words, error: true));
      app.hear(ids[1], 'in_prompt', _words);
      isLeft(app, ['one', 'two', 'three'], _words);
    });

    _run('one that never had a row gets none', (app) {
      app.hear(app.send('one'), 'in_prompt', _words);
      isLeft(app, [], _words);
      app.working = true;
      app.hear(app.send('/clear'), 'in_prompt', _words);
      isLeft(app, [], _words);
    });
  });

  group('sent while the agent works', () {
    _run('a row at once, and none after its line', (app) {
      app.working = true;
      final box = _Box(app);
      final id = box.send('fix the footer');
      expect(app.sent.rows('m', 'a'), [
        (id: id, text: 'fix the footer', says: true),
      ]);
      expect(app.sent.rows('m', 'b'), isEmpty);
      expect(app.sent.rows('n', 'a'), isEmpty);

      app.start('fix the footer');
      app.hear(id, 'sent');
      app.after(3000);
      expect(app.rows, isEmpty);
      expect(box.text, '');
      expect(app.line, isNull);
      expect(app._time.pendingTimers, isEmpty);
    });

    // The computer may type a message right behind words of the app's own it left in the box (#6217), but a line that
    // is one message's words whole is that message.
    for (final (short, other, whole) in [
      ('1', '2', '12'),
      ('fix', 'it', 'fix it'),
    ]) {
      _run('a line equal to one open message is that message, not two shorter '
          'ones joined: "$whole"', (app) {
        app.working = true;
        for (final text in [short, other, whole]) {
          app.hear(app.send(text), 'sent');
        }
        app.after(3000);
        expect(app.rows, [short, other, whole]);

        app.says(whole);
        expect(app.rows, [short, other]);
      });
    }

    _run('sent ends no row', (app) {
      final (:box, :id) = queued(app);
      app.hear(id, 'sent');
      app.after(60000);
      waitsOn(app);
      app.start('fix the footer');
      expect(app.rows, isEmpty);
      expect(box.text, '');
    });

    _run('taken in mid-turn', (app) {
      app.working = true;
      app.start('fix the page');
      queued(app);
      app.says('fix the footer');
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
      expect(app.reads, isEmpty);
    });

    _run('two the same: one line, one row left, then none', (app) {
      app.working = true;
      final first = app.send('go on'), second = app.send('go on');
      app.hear(first, 'sent');
      app.hear(second, 'sent');
      app.after(1000);
      app.says('go on');
      expect(app.sent.rows('m', 'a').single.id, second);
      app.says('go on');
      expect(app.rows, isEmpty);

      // Each its own turn, and both starts say the words.
      app.send('go on');
      final last = app.send('go on');
      app.start('go on');
      expect(app.sent.rows('m', 'a').single.id, last);
      app.after(5000);
      app.start('go on');
      expect(app.rows, isEmpty);
    });

    _run("the running turn's own line, in the same words, is not its", (app) {
      // Some engines say a turn's start again as a line of its own.
      final running = app.send('go on');
      app.start('go on');
      app.hear(running, 'sent');
      app.after(100);
      queued(app, 'go on');
      app.says('go on');
      waitsOn(app, 'go on');

      // Nor in the conversation, where it is from before.
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([(ask: 'go on', at: _start, dated: true)]);
      isBack(app, 'go on');
    });

    _run('nor is an ask with no time of its own, which may be that turn', (
      app,
    ) {
      final running = app.send('go on');
      app.start('go on');
      app.hear(running, 'sent');
      app.after(1000);
      queued(app, 'go on');
      app.sent.engineGone('m', 'a');
      app.read([(ask: 'go on', at: app.now, dated: false)]);
      isBack(app, 'go on');
    });

    _run("a background notice's turn ends nothing", (app) {
      queued(app);
      app.start('<task-notification>\nfix the footer is done\n');
      app.start('');
      app.says('');
      app.after(5000);
      waitsOn(app);

      // Nor when it begins just before the message is in the agent's queue.
      final next = app.send('then the header');
      app.start('<task-notification>\nthe build is done\n');
      app.hear(next, 'sent');
      expect(app.rows, ['fix the footer', 'then the header']);
    });

    _run("two joined by Codex's Esc: both end", (app) {
      app.working = true;
      for (final text in ['one', 'fix the footer', 'then the header']) {
        app.hear(app.send(text), 'sent');
      }
      app.start('one\nfix the footer');
      expect(app.rows, ['then the header']);
      app.says('then the header');
      expect(app.rows, isEmpty);

      // The same when the line is only found.
      for (final text in ['one', 'fix the footer']) {
        app.hear(app.send(text), 'sent');
      }
      app.after(1000);
      app.sent.engineGone('m', 'a');
      app.read([app.asked('one\nfix the footer')]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
    });

    _run('a paste', (app) {
      queued(app, 'one\n\n  two  three\nfour');
      app.start(
        '<pasted_content id="1c18">\none\n\n  two  three\nfour\n</pasted_content id="1c18">\n',
      );
      expect(app.rows, isEmpty);
    });

    _run('a picture, and the line break its words then end with', (app) {
      app.working = true;
      app.send('this row', attached: Attached.picture);
      app.says('[Image #1] this row\n');
      expect(app.rows, isEmpty);
      // One already in the agent's own box counts no more than that.
      app.send('this row');
      app.says('[Image #2]\nthis row\n');
      expect(app.rows, isEmpty);
    });

    _run("a draft in the agent's own box, sent with it", (app) {
      queued(app, 'fix the footer');
      app.start('half a thought\n\nfix the footer');
      expect(app.rows, isEmpty);
      // Too short to tell: another's words may end the same.
      app.send('yes');
      app.start('say yes');
      expect(app.rows, ['yes']);
    });

    _run('refused: no row, words and line back', (app) {
      app.working = true;
      final box = _Box(app);
      final id = box.send('fix the footer');
      app.hear(id, 'refused', _words);
      expect(app.rows, isEmpty);
      expect(box.text, 'fix the footer');
      expect(app.line, (text: _words, error: true));
      expect(app.chatLine, app.line);
      // Refused is not in the agent's hands: the same words are another's.
      app.start('fix the footer');
      expect(box.text, 'fix the footer');
    });

    _run('cancelled: no row, and nothing back', (app) {
      app.working = true;
      app.hear(app.send('fix the footer'), 'cancelled', _words);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
      expect(app.chatLine, isNull);
    });

    _run('not known what became of it: it waits on while the agent works', (
      app,
    ) {
      app.working = true;
      app.hear(app.send('fix the footer'), 'unknown', _words);
      app.read([]);
      waitsOn(app);
      app.working = false;
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([]);
      expect(app.sent.box('m', 'a'), 'fix the footer');
      expect(app.line, (text: _words, error: true));
    });

    _run('refused, its text changed by the person meanwhile: no row', (app) {
      final box = _Box(app);
      final id = box.send('fix the footer');
      app.sent.reconnected('m', app.now);
      app.read([]);
      box.type(' now');
      app.hear(id, 'waiting', _words);
      app.after(3000);
      expect(app.rows, ['fix the footer']);
      app.hear(id, 'refused', _words);
      expect(app.rows, isEmpty);
      expect(box.text, 'fix the footer now');
      expect(app.line, (text: _words, error: true));
    });

    _run('it did not leave, and its text was changed meanwhile: no row', (app) {
      final box = _Box(app);
      app.hear(box.send('one'), 'refused', _words);
      box.type('\n\ntwo');
      app.after(600);
      app.working = true;
      final terminal = Completer<void>();
      box.press((text) async {
        await terminal.future;
        app.sent.notSent(app.send(text));
        return false;
      });
      box.type('s');
      terminal.complete();
      app._time.flushMicrotasks();
      expect(app.rows, isEmpty);
      expect(box.text, 'one\n\ntwos');
      expect(app.line, (text: _words, error: true));
    });

    _run('a question open as it is sent: no row', (app) {
      app
        ..working = true
        ..asking = true;
      app.send('fix the footer');
      app.after(3000);
      expect(app.rows, isEmpty);
      expect(app.chatLine, (text: kWaitingToSend, error: false));
    });
  });

  group('at rest', () {
    for (final sentFirst in [true, false]) {
      _run('no row, whatever comes first of sent and the start: '
          '${sentFirst ? 'sent' : 'the start'}', (app) {
        app.sent.addListener(() => expect(app.rows, isEmpty));
        final id = app.send('fix the page');
        app.after(300);
        if (sentFirst) app.hear(id, 'sent');
        app.start('fix the page');
        if (!sentFirst) app.hear(id, 'sent');
        app.after(5000);
        expect(app.rows, isEmpty);
        expect(app.line, isNull);
        expect(app._time.pendingTimers, isEmpty);
        expect(app.kept, isEmpty);
      });
    }

    _run('its turn begins with a draft too, and sent right behind: no row', (
      app,
    ) {
      app.sent.addListener(() => expect(app.rows, isEmpty));
      final id = app.send('ok, go');
      app.after(300);
      app.start('half a thought\n\nok, go');
      app.hear(id, 'sent');
      app.after(5000);
      expect(app.rows, isEmpty);
    });

    _run('sent and no start for 2 s: a row', (app) {
      app.hear(app.send('fix the footer'), 'sent');
      app.after(1900);
      expect(app.rows, isEmpty);
      app.after(200);
      waitsOn(app);
      app.start('fix the footer');
      expect(app.rows, isEmpty);
    });

    _run('held by Harness and no start for 2 s: a row', (app) {
      final id = app.send('fix the footer');
      app.hear(id, 'waiting');
      app.after(1900);
      expect(app.rows, isEmpty);
      app.after(200);
      expect(app.rows, ['fix the footer']);
      app.start('fix the footer');
      app.hear(id, 'sent');
      expect(app.rows, isEmpty);
    });

    _run("nothing heard for 2 s: a row, though another's turn began", (app) {
      app.send('fix the footer');
      app.start('typed at the computer');
      app.after(2100);
      expect(app.rows, ['fix the footer']);
    });

    // Claude Code writes a command for its shell down as `<bash-input>`, never as a line of the person's.
    for (final command in ['/compact', '!git push']) {
      _run('a command, $command: no row, and its line in Chat', (app) {
        app.working = true;
        final id = app.send(command);
        app.after(3000);
        expect(app.rows, isEmpty);
        expect(app.chatLine, isNull);
        app.hear(id, 'waiting', _words);
        expect(app.rows, isEmpty);
        expect(app.chatLine, (text: _words, error: false));
        app.hear(id, 'sent');
        expect(app.chatLine, isNull);
        expect(app.kept, isEmpty);
      });
    }

    _run('an older computer: no row', (app) {
      app
        ..answers = false
        ..working = true;
      app.send('fix the footer');
      app.after(3000);
      app.rest();
      app.after(3600000);
      expect(app.rows, isEmpty);
      expect(app.kept, isEmpty);
      expect(app.panes, isEmpty);
      expect(app.reads, isEmpty);
    });
  });

  // Claude Code's computer never says live that a message was taken into the turn under way.
  group("a turn's end, live:", () {
    _run('what the turn took goes with it, and the other waits its 30 s', (
      app,
    ) {
      queued(app);
      app.hear(app.send('then the header'), 'sent');
      app.after(1000);
      app.end();
      expect(app.reads, ['m/a']);
      final its = app.asked('fix the footer');
      app.read([its]);
      expect(app.chats, ['m/a']);
      waitsOn(app, 'then the header');
      app.after(29900);
      expect(app.panes, isEmpty);
      app.after(200);
      app.pane(AgentScreen.rests);
      app.read([its]);
      isBack(app, 'then the header');
      expect(app.reads, hasLength(2));
    });

    _run('a new turn right behind it changes nothing', (app) {
      queued(app);
      app.after(1000);
      app.end();
      app.start('typed at the computer');
      app.read([app.asked('fix the footer')]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
    });

    _run('one it left begins the next turn, and is found before that is told: '
        'the one Harness held behind it waits on', (app) {
      queued(app);
      app.after(1000);
      final held = app.send('then the header');
      app.hear(held, 'waiting');
      app.after(1000);
      app.end();
      app.read([app.asked('fix the footer')]);
      expect(app.rows, ['then the header']);
      app.start('fix the footer');
      app.after(500);
      app.hear(held, 'sent');
      waitsOn(app, 'then the header');
      expect(app.kept, ['then the header']);
    });

    _run('the chat cannot be read: its row stays, for the look after 30 s', (
      app,
    ) {
      queued(app);
      app.after(1000);
      final its = app.asked('fix the footer');
      app.end();
      app.chat = Completer()..complete(false);
      app.read([its]);
      waitsOn(app);
      app.chat = null;
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([its]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
    });

    _run('not found, and not known what became of it: back once the agent has '
        'rested, no sooner', (app) {
      app.working = true;
      app.hear(app.send('fix the footer'), 'unknown', _words);
      app.read([]);
      app.working = false;
      app.end();
      app.read([]);
      waitsOn(app);
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([]);
      expect(app.sent.box('m', 'a'), 'fix the footer');
      expect(app.line, (text: _words, error: true));
    });

    _run('no answer: it waits on', (app) {
      queued(app);
      app.end();
      app.read(null);
      waitsOn(app);
      app.after(30000);
      expect(app.panes, ['m/a']);
    });

    _run('an ask with no time of its own may be the one that began the turn', (
      app,
    ) {
      app.start('go on');
      app.after(1000);
      queued(app, 'go on');
      app.after(1000);
      app.end();
      app.read([(ask: 'go on', at: app.now, dated: false)]);
      waitsOn(app, 'go on');
    });

    _run('nor is it that of one that waits, as another left in the prompt is '
        'looked for', (app) {
      app.start('go on');
      app.after(1000);
      queued(app, 'go on');
      app.after(1000);
      app.hear(app.send('and the header'), 'in_prompt', _words);
      app.after(1000);
      app.end();
      app.read([(ask: 'go on', at: app.now, dated: false)]);
      expect(app.rows, ['go on', 'and the header']);
    });

    _run(
      'no answer, and one more end meanwhile: the page may be read, and what '
      'waits is looked for again',
      (app) {
        queued(app);
        app.after(1000);
        app.end();
        var mayRead = false;
        unawaited(app.sent.lookFirst('m', 'a')!.then((_) => mayRead = true));
        app.start('typed at the computer');
        app.end();
        app.read(null);
        expect(mayRead, isTrue);
        waitsOn(app);
        app.read([app.asked('fix the footer')]);
        expect(app.rows, isEmpty);
        expect(app.reads, hasLength(2));
      },
    );

    _run('looked for anew while the chat is read for one that was found: still '
        'one read at a time', (app) {
      queued(app);
      app.hear(app.send('then the header'), 'sent');
      app.after(1000);
      app.end();
      app.chat = Completer();
      app.read([app.asked('fix the footer')]);
      unawaited(app.sent.lookFirst('m', 'a', anew: true));
      expect(app.reads, hasLength(2));
      app.chat!.complete(true);
      app.after(0);
      waitsOn(app, 'then the header');
      app.end();
      expect(app.reads, hasLength(2));
      app.read([]);
      expect(app.reads, hasLength(3));
      app.read([app.asked('then the header')]);
      expect(app.rows, isEmpty);
    });

    _run('its words came back once and were changed: its row goes, theirs '
        'stay', (app) {
      final box = _Box(app);
      final id = box.send('fix the footer');
      app.sent.reconnected('m', app.now);
      app.read([]);
      box.type(' now');
      app.hear(id, 'waiting');
      app.after(3000);
      app.hear(id, 'sent');
      expect(app.rows, ['fix the footer']);
      app.end();
      app.read([app.asked('fix the footer')]);
      expect(app.rows, isEmpty);
      expect(box.text, 'fix the footer now');
    });

    _run('while the conversation is read: once more, as that answer may be '
        'from before', (app) {
      queued(app);
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.end();
      expect(app.reads, hasLength(1));
      app.read([]);
      waitsOn(app);
      app.read([app.asked('fix the footer')]);
      expect(app.rows, isEmpty);
      expect(app.reads, hasLength(2));
    });

    _run("nothing of it in the agent's hands, or an end said again: no read", (
      app,
    ) {
      app.end();
      app.working = true;
      final id = app.send('fix the footer');
      app.hear(id, 'waiting');
      app.end();
      app.hear(id, 'sent');
      app.sent.turnEnded('m', 'a', replay: true);
      waitsOn(app);
      expect(app.reads, isEmpty);
    });
  });

  group('one place', () {
    _run('a plain wait: no line in Chat, the row says it', (app) {
      app.working = true;
      final id = app.send('one');
      app.send('two');
      app.after(3000);
      app.hear(id, 'waiting');
      expect(app.chatLine, isNull);
      expect(app.sent.rows('m', 'a').map((row) => row.says), [true, true]);
    });

    _run("a reason: the line, and the row doesn't", (app) {
      app.working = true;
      final id = app.send('one');
      app.send('two');
      app.hear(id, 'waiting', _words);
      expect(app.chatLine, (text: _words, error: false));
      expect(app.sent.rows('m', 'a').map((row) => row.says), [false, true]);
      // An error takes the line, so the row says it again.
      app.hear(app.send('three'), 'refused', 'Not that one.');
      expect(app.chatLine, (text: 'Not that one.', error: true));
      expect(app.sent.rows('m', 'a').map((row) => row.says), [true, true]);
    });

    _run('the terminal view keeps its line', (app) {
      app.working = true;
      final id = app.send('one');
      app.after(1900);
      expect(app.line, isNull);
      app.after(200);
      expect(app.line, (text: kWaitingToSend, error: false));
      app.send('two');
      app.after(2100);
      expect(app.line, (text: messagesWaiting(2), error: false));
      app.hear(id, 'sent');
      expect(app.line, (text: kWaitingToSend, error: false));
    });
  });

  group('not taken', () {
    for (final rest in [AgentRest.ended, AgentRest.idle]) {
      _run('${rest.name}: nothing asked before 30 s, then the pane once', (
        app,
      ) {
        queued(app);
        app.rest(rest);
        app.after(29900);
        expect(app.panes, isEmpty);
        app.after(200);
        expect(app.panes, ['m/a']);
        app.after(14000);
        expect(app.panes, ['m/a']);
        expect(app.reads, isEmpty);
        waitsOn(app);
      });
    }

    _run('the pane rests, and it is not in the conversation: words back, the '
        'line', (app) {
      final (:box, id: _) = queued(app);
      box.type('next');
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      expect(app.reads, ['m/a']);
      app.read([app.asked('fix the page', const Duration(minutes: 1))]);
      expect(box.text, 'fix the footer\n\nnext');
      expect(app.rows, isEmpty);
      expect(app.line, (text: kMayNotHaveBeenSent, error: true));
      // Once: nothing is sent, asked or read again by itself.
      app.after(3600000);
      expect(app.reads, hasLength(1));
      expect(app.panes, hasLength(1));
    });

    _run("the pane holds what waited: it is in the agent's own prompt, not in "
        'the box too, and the line says so until it goes there', (app) {
      queued(app);
      app.hear(app.send('then the header'), 'sent');
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.draft);
      app.read([app.asked('fix the page', const Duration(minutes: 1))]);
      isLeft(app, ['fix the footer', 'then the header']);
      expect(app.kept, isEmpty);
      app.after(3600000);
      expect(app.reads, hasLength(1));
      expect(app.panes, hasLength(1));
      // Enter there, in its terminal here.
      app.sent.entered('m', 'a');
      expect(app.line, isNull);
      expect(app.rows, isEmpty);
    });

    _run('the pane holds what waited, and it was read: no row, no line', (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.draft);
      app.read([app.asked('fix the footer')]);
      expect(app.rows, isEmpty);
      expect(app.line, isNull);
    });

    _run('the pane holds what waited, and Harness never said that this one '
        'went: words back', (app) {
      app.working = true;
      app.send('fix the footer');
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.draft);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('there: no row, the chat read again first', (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.chat = Completer();
      app.read([app.asked('fix the footer')]);
      expect(app.chats, ['m/a']);
      waitsOn(app);
      app.chat!.complete(true);
      app._time.flushMicrotasks();
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
      expect(app.line, isNull);
    });

    _run('there, and the chat cannot be read: its row stays until the chat '
        'has its line, looked for again as the agent rests on', (app) {
      queued(app);
      final its = app.asked('fix the footer');
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      for (var tried = 1; tried <= 3; tried++) {
        app.chat = Completer();
        app.read([its]);
        tried == 2
            ? app.chat!.completeError(StateError('closed'))
            : app.chat!.complete(false);
        app._time.flushMicrotasks();
        waitsOn(app);
        app.after(59900);
        expect(app.reads, hasLength(tried));
        app.after(200);
        expect(app.reads, hasLength(tried + 1));
      }
      app.chat = null;
      app.read([its]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
      expect(app.panes, hasLength(1));
      expect(app._time.pendingTimers, isEmpty);
    });

    _run('there, sent before the app closed, and the chat cannot be read: it '
        'has a row until it can', (app) {
      queued(app);
      final its = app.asked('fix the footer');
      final again = app.reopened();
      again.sent.reconnected('m', app.now);
      again.chat = Completer();
      again.read([its]);
      expect(again.rows, isEmpty);
      again.chat!.complete(false);
      again._time.flushMicrotasks();
      waitsOn(again);
    });

    _run('there while the agent works on, and the chat cannot be read: its row '
        'stays, and that is no rest', (app) {
      queued(app);
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.chat = Completer();
      app.read([app.asked('fix the footer')]);
      app.chat!.complete(false);
      app._time.flushMicrotasks();
      app.after(600000);
      waitsOn(app);
      expect(app.reads, hasLength(1));
    });

    _run('a line said again may be an older one: it is looked for, and waits '
        'on unless it is there', (app) {
      final (box: _, :id) = queued(app);
      void again(String text) =>
          app.sent.lineHeard('m', 'a', text, replay: true);
      app.after(1000);
      again('fix the page');
      expect(app.reads, isEmpty);
      again('fix the footer');
      waitsOn(app);
      app.read([app.asked('fix the footer', const Duration(minutes: 5))]);
      waitsOn(app);
      expect(app.sent.rows('m', 'a').single.id, id);
      again('fix the footer');
      app.read([
        app.asked('fix the footer', const Duration(minutes: 5)),
        app.asked('fix the footer'),
      ]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
      expect(app.reads, hasLength(2));
    });

    _run('a line said again gives nothing back: one just sent is not looked '
        'for', (app) {
      app.send('go on');
      app.sent.lineHeard('m', 'a', 'go on', replay: true);
      expect(app.reads, isEmpty);
    });

    _run('the pane works for five minutes: it waits on, asked once in 30 s, '
        'then the look', (app) {
      queued(app);
      app.rest();
      for (var asked = 1; asked <= 10; asked++) {
        app.after(30000);
        expect(app.panes, hasLength(asked));
        app.pane(AgentScreen.busy);
        expect(app.reads, isEmpty);
        waitsOn(app);
      }
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run("the pane can't tell: the look at 60 s", (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app.after(10000);
      app.pane(null);
      app.after(19900);
      expect(app.reads, isEmpty);
      app.after(200);
      expect(app.panes, hasLength(1));
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('an ask of the pane that fails is one that cannot tell', (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app._panes.removeAt(0).completeError(StateError('closed'));
      app.after(30000);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('no word but unknown: the look at 60 s, the pane never asked', (app) {
      queued(app);
      app.rest(AgentRest.unknown);
      // Told again meanwhile, it counts on from the first.
      app.after(40000);
      app.rest(AgentRest.unknown);
      app.after(19900);
      expect(app.reads, isEmpty);
      app.after(200);
      expect(app.panes, isEmpty);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('an end after an idle word: counted from the end', (app) {
      queued(app);
      app.rest(AgentRest.idle);
      app.after(10000);
      app.rest();
      // And an idle word after the end changes nothing.
      app.rest(AgentRest.idle);
      app.after(29900);
      expect(app.panes, isEmpty);
      app.after(200);
      expect(app.panes, ['m/a']);
    });

    _run('unknown after an idle word: the pane is asked all the same, and '
        'again while it works', (app) {
      queued(app);
      app.rest(AgentRest.idle);
      app.after(10000);
      app.rest(AgentRest.unknown);
      app.after(20000);
      expect(app.panes, hasLength(1));
      app.rest(AgentRest.unknown);
      app.pane(AgentScreen.busy);
      app.rest(AgentRest.unknown);
      app.after(30000);
      expect(app.panes, hasLength(2));
      expect(app.reads, isEmpty);
      waitsOn(app);
    });

    _run('an idle word after unknown: the pane is asked from then on', (app) {
      queued(app);
      app.rest(AgentRest.unknown);
      app.after(50000);
      app.rest(AgentRest.idle);
      app.after(29900);
      expect(app.panes, isEmpty);
      expect(app.reads, isEmpty);
      app.after(200);
      expect(app.panes, ['m/a']);
    });

    _run('the engine gone: at once', (app) {
      queued(app);
      app.sent.engineGone('m', 'a');
      expect(app.reads, ['m/a']);
      app.read([]);
      isBack(app, 'fix the footer');
      expect(app.panes, isEmpty);
      expect(app._time.pendingTimers, isEmpty);
    });

    _run('looked for back to the first send, and in the conversation each was '
        'sent in', (app) {
      final sentAt = app.now;
      app.session = 'before /clear';
      queued(app);
      app.after(1000);
      app.session = 'after';
      app.send('then the header');
      app.after(1000);
      app.sent.reconnected('m', app.now);
      expect(app.back?.since, sentAt);
      expect(app.back?.sessions, {'before /clear', 'after'});

      // The next launch too.
      final again = app.reopened();
      again.sent.reconnected('m', app.now);
      expect(again.back?.since, sentAt);
      expect(again.back?.sessions, {'before /clear', 'after'});
    });

    _run('sent since the person asked for a new engine: looked for only once '
        'that one rests', (app) {
      queued(app);
      app.after(1000);
      final asked = app.now;
      app.after(1000);
      app.hear(app.send('then the header'), 'sent');
      app.after(1000);
      app.sent.engineGone('m', 'a', asked: asked);
      app.read([]);
      expect(app.rows, ['then the header']);
      expect(app.sent.box('m', 'a'), 'fix the footer');
      app.after(59900);
      expect(app.reads, hasLength(1));
      app.after(200);
      app.read([]);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), 'fix the footer\n\nthen the header');
    });

    _run(
      'sent since the agent was last known to rest, and an older line in its '
      'words said again: it may still be taken, so it waits on',
      (app) {
        queued(app);
        app.sent.engineGone('m', 'a');
        app.read([]);
        app.working = false;
        app.after(1000);
        app.hear(app.send('go on'), 'sent');
        app.after(2100);
        app.sent.lineHeard('m', 'a', 'go on', replay: true);
        app.read([app.asked('go on', const Duration(minutes: 5))]);
        expect(app.rows, ['go on']);
        expect(app.sent.box('m', 'a'), 'fix the footer');
        app.rest();
        app.after(30000);
        app.pane(AgentScreen.rests);
        app.read([]);
        expect(app.rows, isEmpty);
        expect(app.sent.box('m', 'a'), 'fix the footer\n\ngo on');
      },
    );

    _run('held by Harness: never looked for', (app) {
      app.working = true;
      app.hear(app.send('fix the footer'), 'waiting');
      app.rest();
      app.after(300000);
      app.rest(AgentRest.idle);
      app.after(300000);
      app.sent.engineGone('m', 'a');
      expect(app.panes, isEmpty);
      expect(app.reads, isEmpty);
      expect(app.rows, ['fix the footer']);
    });

    _run('a start or a heartbeat ends the count', (app) {
      queued(app);
      for (final works in [
        () => app.start('typed at the computer'),
        () => app.sent.worked('m', 'a'),
      ]) {
        app.rest();
        app.after(29000);
        works();
        app.after(600000);
        // And its answer, if the pane was asked already.
        app.rest();
        app.after(30000);
        works();
        app.pane(AgentScreen.rests);
        app.after(600000);
        app.panes.clear();
      }
      expect(app.reads, isEmpty);
      waitsOn(app);
    });

    _run('one more sent: the count begins again', (app) {
      queued(app);
      app.rest();
      app.after(20000);
      app.send('/compact');
      app.after(29900);
      expect(app.panes, isEmpty);
      app.after(200);
      expect(app.panes, ['m/a']);
    });

    _run('a question open: no count', (app) {
      queued(app);
      app.asking = true;
      app.rest();
      app.after(600000);
      app.rest(AgentRest.idle);
      app.after(600000);
      expect(app.panes, isEmpty);
      expect(app.reads, isEmpty);
      waitsOn(app);
      app.asking = false;
      app.after(30000);
      expect(app.panes, ['m/a']);
    });

    _run('a question answered: the count begins again', (app) {
      queued(app);
      app.asking = true;
      app.rest();
      app.after(29000);
      app.asking = false;
      app.sent.questionClosed('m', 'a', 'q');
      app.after(29900);
      expect(app.panes, isEmpty);
      app.after(200);
      expect(app.panes, ['m/a']);

      // With no count, an answer begins none.
      app.sent.worked('m', 'a');
      app.sent.questionClosed('m', 'a', 'q');
      app.after(600000);
      expect(app.panes, ['m/a']);
    });

    // The computer refuses what meets an open question, so one it took went before it.
    for (final (what, sent) in [
      ('sent', (_App app, String id) => app.hear(id, 'sent')),
      ('no word yet', (_App app, String id) {}),
    ]) {
      _run('a question within its 2 s, $what: it waits all the same', (app) {
        final id = app.send('fix the footer');
        sent(app, id);
        app.after(1000);
        app.asking = true;
        app.after(1100);
        app.hear(id, 'sent');
        waitsOn(app);
        expect(app.kept, ['fix the footer']);
        app.asking = false;
        app.says('fix the footer');
        expect(app.rows, isEmpty);
        expect(app.kept, isEmpty);
      });
    }

    _run('a question open as the phone comes back: it waits all the same', (
      app,
    ) {
      app.hear(app.send('fix the footer'), 'sent');
      app
        ..asking = true
        ..slept = const Duration(minutes: 5);
      app.sent.reconnected('m', app.now);
      app.read([]);
      waitsOn(app);
    });

    _run('held by Harness, a question open, and the line lost: not back', (
      app,
    ) {
      final id = app.send('fix the footer');
      app.hear(id, 'waiting');
      app.asking = true;
      app.after(2100);
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(app.sent.box('m', 'a'), '');
      expect(app.kept, ['fix the footer']);
      app.hear(id, 'sent');
      waitsOn(app);
    });

    _run('held by Harness, and the line lost: its ending may not have been '
        'heard, so it is looked for as any other', (app) {
      app.working = true;
      final id = app.send('fix the footer');
      app.hear(id, 'waiting', _words);
      app.after(3000);
      app.sent.reconnected('m', app.now, resting: {'a': AgentRest.unknown});
      app.read([]);
      expect(app.rows, ['fix the footer']);
      app.after(60000);
      app.read([]);
      isBack(app, 'fix the footer');
      // Sent again it has the same id: Harness, if it has it still, sends it once.
      expect(app.send('fix the footer'), id);
    });

    _run('at work again by the answer: it waits on', (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.sent.worked('m', 'a');
      app.read([]);
      waitsOn(app);
      // The next rest looks again.
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('no answer: it waits on', (app) {
      queued(app);
      app.sent.engineGone('m', 'a');
      app.read(null);
      waitsOn(app);
      app.after(600000);
      expect(app.reads, hasLength(1));
      app.sent.reconnected('m', app.now);
      app.read(null);
      waitsOn(app);
    });

    _run('time alone, with no word of rest: it waits on after an hour', (app) {
      queued(app);
      app.after(3600000);
      waitsOn(app);
      expect(app.panes, isEmpty);
      expect(app.reads, isEmpty);
    });

    _run('sent, and the phone pocketed before any answer: it waits', (app) {
      app.send('fix the footer');
      app.after(500);
      app.slept = const Duration(minutes: 5);
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(app.rows, ['fix the footer']);
      expect(app.sent.box('m', 'a'), '');
      // It rests, by the computer's list.
      app.sent.reconnected('m', app.now, resting: {'a': AgentRest.unknown});
      app.read([]);
      expect(app.rows, ['fix the footer']);
      app.after(60000);
      app.read([]);
      isBack(app, 'fix the footer');
    });

    _run('read while the line was away: no row', (app) {
      queued(app);
      app.after(1000);
      app.sent.reconnected('m', app.now);
      app.read([app.asked('fix the footer')]);
      expect(app.chats, ['m/a']);
      expect(app.rows, isEmpty);
      expect(app.sent.box('m', 'a'), '');
    });

    _run('a gone agent, and an app let go, count no more', (app) {
      queued(app);
      app.rest();
      app.after(30000);
      app.sent.agentGone('m', 'a');
      app.pane(AgentScreen.rests);
      expect(app.reads, isEmpty);
      expect(app._time.pendingTimers, isEmpty);
      queued(app);
      app.rest();
      app.sent.dispose();
      expect(app._time.pendingTimers, isEmpty);
    });
  });

  group('given back, then read', () {
    _Box givenBack(_App app) {
      final (:box, id: _) = queued(app);
      app.sent.engineGone('m', 'a');
      app.read([]);
      isBack(app, 'fix the footer');
      return box;
    }

    _run('unchanged: the words and the line go', (app) {
      final box = givenBack(app)..type('\n\nnext');
      app.says('fix the footer');
      expect(box.text, 'next');
      expect(app.line, isNull);
      expect(app.rows, isEmpty);
    });

    _run("changed: the person's text stays", (app) {
      final box = givenBack(app)..type(' and the menu');
      app.start('fix the footer');
      expect(box.text, 'fix the footer and the menu');
      expect(app.line, isNull);
      expect(app.sent.returned('m', 'a'), isNull);
    });

    _run(
      'sent again: the first copy ends, the new row stays, and what was typed '
      'since stays',
      (app) {
        final box = givenBack(app);
        final again = box.send();
        app.hear(again, 'sent');
        box.type('next');
        expect(app.sent.rows('m', 'a').single.id, again);
        app.says('fix the footer');
        expect(app.sent.rows('m', 'a').single.id, again);
        expect(box.text, 'next');
        expect(app.line, isNull);
        app.says('fix the footer');
        expect(app.rows, isEmpty);
        expect(box.text, 'next');
      },
    );

    _run('sent again at rest, the first copy lost: its turn ends it', (app) {
      final box = givenBack(app);
      app.working = false;
      app.after(1000);
      final again = box.send();
      app.start('fix the footer');
      app.hear(again, 'sent');
      app.after(3000);
      expect(app.rows, isEmpty);
      expect(app.line, isNull);
    });

    _run('sent again, and one line in the conversation at rest: it is read', (
      app,
    ) {
      final box = givenBack(app);
      app.after(1000);
      app.hear(box.send(), 'sent');
      app.after(1000);
      app.sent.engineGone('m', 'a');
      app.read([app.asked('fix the footer')]);
      expect(app.rows, isEmpty);
      expect(box.text, '');
    });

    _run('sent again into a running turn, the first copy lost: its one line, '
        'heard and then found, is not back once more', (app) {
      final box = givenBack(app);
      app.after(1000);
      final again = box.send();
      app.hear(again, 'sent');
      app.after(1000);
      app.says('fix the footer');
      expect(app.sent.rows('m', 'a').single.id, again);
      app.rest();
      app.after(30000);
      app.pane(AgentScreen.rests);
      app.read([app.asked('fix the footer', const Duration(seconds: 30))]);
      expect(app.rows, isEmpty);
      expect(box.text, '');
      expect(app.line, isNull);
    });

    _run('two sent again as one: a first copy refused is not back too', (app) {
      final box = _Box(app);
      final first = box.send('one');
      box.send('two');
      app.sent.reconnected('m', app.now);
      app.read([]);
      expect(box.text, 'one\n\ntwo');
      app.after(1000);
      box.send();
      app.hear(first, 'refused', _words);
      expect(box.text, '');
      expect(app.line, isNull);
    });

    _run('one that never left is not read by the same words of another', (app) {
      final box = _Box(app);
      app.sent.notSent(box.send('yes'));
      app.start('yes');
      expect(box.text, 'yes');
    });
  });

  group('closed and opened', () {
    _run('the row is back after its first look', (app) {
      queued(app);
      app.working = false;
      final again = app.reopened();
      expect(again.rows, isEmpty);
      expect(again.line, isNull);
      again.sent.reconnected('m', app.now);
      expect(again.reads, ['m/a']);
      expect(again.rows, isEmpty);
      again.read([]);
      waitsOn(again);
      again.start('fix the footer');
      expect(again.rows, isEmpty);
      expect(again.kept, isEmpty);
    });

    _run('several are back in the order they were sent, the new one last', (
      app,
    ) {
      app.working = true;
      for (final text in ['one', 'two', 'three']) {
        app.send(text);
      }
      final again = app.reopened()..working = true;
      again.send('four');
      again.sent.reconnected('m', app.now);
      again.read([]);
      expect(again.rows, ['one', 'two', 'three', 'four']);
      expect(again.kept, ['one', 'two', 'three', 'four']);
    });

    _run('read meanwhile: never drawn', (app) {
      queued(app);
      app.after(60000);
      final again = app.reopened();
      again.sent.addListener(() => expect(again.rows, isEmpty));
      again.sent.reconnected('m', app.now);
      again.read([again.asked('fix the footer', const Duration(seconds: 9))]);
      expect(again.chats, ['m/a']);
      expect(again.rows, isEmpty);
      expect(again.sent.box('m', 'a'), '');
      expect(again.kept, isEmpty);
    });

    _run('at work and not found: it waits on', (app) {
      queued(app);
      final again = app.reopened()..working = true;
      again.sent.reconnected('m', app.now);
      again.read([]);
      again.after(3600000);
      waitsOn(again);
      expect(again.reads, hasLength(1));
    });

    _run('at rest and not found: words back after 60 s', (app) {
      queued(app);
      final again = app.reopened();
      again.sent.reconnected(
        'm',
        app.now,
        resting: {'a': AgentRest.unknown, 'b': AgentRest.unknown},
      );
      again.read([]);
      waitsOn(again);
      again.after(60000);
      again.read([]);
      isBack(again, 'fix the footer');
      expect(again.panes, isEmpty);
      expect(again.kept, isEmpty);
    });

    _run('sent with no answer before the app closed: it waits on', (app) {
      app.send('fix the footer');
      final again = app.reopened();
      again.sent.reconnected('m', app.now);
      again.read([]);
      expect(again.rows, ['fix the footer']);
      expect(again.sent.box('m', 'a'), '');
    });

    _run(
      "what Harness held may have ended meanwhile: back once the agent rests",
      (app) {
        app.working = true;
        app.hear(app.send('fix the footer'), 'waiting', _words);
        final again = app.reopened();
        again.sent.reconnected('m', app.now, resting: {'a': AgentRest.unknown});
        again.read([]);
        expect(again.rows, ['fix the footer']);
        again.after(60000);
        again.read([]);
        isBack(again, 'fix the footer');
      },
    );

    _run('what was attached to it is still known', (app) {
      app.working = true;
      app.send('this row', attached: Attached.file);
      app.after(1000);
      final again = app.reopened();
      again.sent.reconnected('m', app.now);
      again.read([again.asked('/tmp/notes.md this row')]);
      expect(again.rows, isEmpty);
      expect(again.sent.box('m', 'a'), '');
    });

    _run('sign-out, a gone agent and a gone computer empty the file', (app) {
      for (final goes in [
        () => app.sent.clear(),
        () => app.sent.agentGone('m', 'a'),
        () => app.sent.machineGone('m'),
      ]) {
        queued(app);
        expect(app.kept, ['fix the footer']);
        goes();
        app._time.flushMicrotasks();
        expect(app.file.isEmpty, isTrue);
        expect(app.rows, isEmpty);
      }
    });

    _run('signed in twice, it is there once', (app) {
      queued(app);
      final again = app.reopened();
      unawaited(again.sent.restore());
      again._time.flushMicrotasks();
      again.sent.reconnected('m', app.now);
      again.read([]);
      waitsOn(again);
      expect(again.kept, ['fix the footer']);
    });

    _run('sign-out during a restore', (app) {
      queued(app);
      app._time.flushMicrotasks();
      app.sent.dispose();
      final again = _App(app._time, app.file);
      unawaited(again.sent.restore());
      again.sent.clear();
      again._time.flushMicrotasks();
      again.sent.reconnected('m', app.now);
      expect(again.reads, isEmpty);
      expect(again.rows, isEmpty);
      expect(again.file.isEmpty, isTrue);
    });

    _run('past 50 or 200,000 characters the oldest leaves the file', (app) {
      for (var i = 0; i < 51; i++) {
        app.sent.begin('m', '${i ~/ 20}', 'message $i');
      }
      expect(app.kept, [for (var i = 1; i < 51; i++) 'message $i']);
      app.after(2100);
      expect(app.sent.rows('m', '0').first.text, 'message 0');

      app.sent.clear();
      app.send('x' * 150000);
      app.send('y' * 60000);
      expect(app.kept, ['y' * 60000]);
      app.after(2100);
      expect(app.rows, hasLength(2));
    });

    _run('no log line holds the words', (app) {
      final log = _Log();
      final before = appLog;
      appLog = log;
      try {
        app.working = true;
        for (final text in ['fix the footer', 'then the header']) {
          app.hear(app.send(text), 'sent');
        }
        final again = app.reopened();
        again.sent.reconnected('m', app.now);
        again.read([again.asked('fix the footer')]);
        again.sent.engineGone('m', 'a');
        again.read(null);
        again.sent.engineGone('m', 'a');
        again.read([]);
        expect(again.sent.returned('m', 'a'), 'then the header');
      } finally {
        appLog = before;
      }
      expect(log.lines, isNotEmpty);
      expect(
        log.lines.where((line) => line.contains(RegExp('fix|then|header'))),
        isEmpty,
      );
    });
  });
}
