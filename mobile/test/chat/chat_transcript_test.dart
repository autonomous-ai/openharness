import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/chat/teammate_message.dart';
import 'package:harness_mobile/chat/tool_input.dart';

import '../voice_fakes.dart';

Map<String, dynamic> _event(String type, Map<String, dynamic> payload) => {
  'type': type,
  'payload': payload,
};

ChatHistoryPage _page(
  List<Map<String, dynamic>> events, {
  bool hasMore = false,
  String? cursor,
}) => (events: events, hasMore: hasMore, oldestCursor: cursor);

void main() {
  group('a conversation as chat', () {
    test(
      'reads its newest page into rows: asked, answered, and the tools run',
      () async {
        final conversation = ChatConversation(
          read: (_) async => _page([
            _event('user_message', {'content': 'fix the build'}),
            _event('text_delta', {'content': 'Looking.'}),
            _event('tool_start', {
              'id': 't1',
              'tool': 'Bash',
              'input': {'command': 'npm run build'},
            }),
            _event('tool_end', {'id': 't1', 'tool': 'Bash', 'isError': true}),
            _event('text_delta', {'content': 'Fixed.'}),
          ]),
        );
        await conversation.open();

        expect(conversation.load, ChatLoad.loaded);
        expect(conversation.items.map((i) => i.role), [
          ChatRole.user,
          ChatRole.assistant,
          ChatRole.tool,
          ChatRole.assistant,
        ]);
        final tool = conversation.items[2];
        expect(tool.tool, 'Bash');
        expect(tool.text, 'npm run build');
        expect(tool.toolDone, isTrue);
        expect(tool.toolError, isTrue);
      },
    );

    test(
      'live events follow the page, and a request said twice is drawn once',
      () async {
        final conversation = ChatConversation(
          read: (_) async => _page([]),
          saysStartTwice: true,
        );
        await conversation.open();

        conversation
          ..ingest('turn_started', {'userMessage': 'add tests'})
          ..ingest('user_message', {'content': 'add tests'});
        expect(conversation.working, isTrue);
        conversation
          ..ingest('text_delta', {'content': 'Done.'})
          ..ingest('turn_ended', {});

        expect(conversation.items.map((i) => (i.role, i.text)), [
          (ChatRole.user, 'add tests'),
          (ChatRole.assistant, 'Done.'),
        ]);
        expect(conversation.working, isFalse);
        expect(conversation.lastTurn, isNotNull);
      },
    );

    test(
      'a live event that landed during the read is not drawn twice',
      () async {
        final read = Completer<ChatHistoryPage>();
        final conversation = ChatConversation(read: (_) => read.future);
        final opening = conversation.open();

        conversation
          ..ingest('text_delta', {'content': 'Already in the page.'})
          ..ingest('text_delta', {'content': 'Only live.'});
        read.complete(
          _page([
            _event('text_delta', {'content': 'Already in the page.'}),
          ]),
        );
        await opening;

        expect(conversation.items.map((i) => i.text), [
          'Already in the page.',
          'Only live.',
        ]);
      },
    );

    test('an engine that streams its answer grows one row', () async {
      final conversation = ChatConversation(
        read: (_) async => _page([]),
        streamsText: true,
      );
      await conversation.open();
      conversation
        ..ingest('text_delta', {'content': 'Hel'})
        ..ingest('text_delta', {'content': 'lo'});

      expect(conversation.items.single.text, 'Hello');
    });

    test(
      'read again, a row that is the same message is the same row',
      () async {
        Map<String, dynamic> asks(String text) =>
            _event('user_message', {'content': text});
        Map<String, dynamic> says(String text) =>
            _event('text_delta', {'content': text});
        final make = _event('tool_start', {
          'id': 't1',
          'tool': 'Bash',
          'input': 'make',
        });
        final pages = [
          [asks('go on'), says('Done.'), asks('go on'), make, says('Half.')],
          // Its oldest rows have gone, its tool has ended, and the same words were said again.
          [
            says('Done.'),
            asks('go on'),
            make,
            _event('tool_end', {'id': 't1', 'isError': true}),
            says('Half.'),
            asks('Go on, then'),
            says('Done.'),
            asks('go on'),
            says('Whole.'),
          ],
        ];
        final conversation = ChatConversation(
          read: (_) async => _page(pages.removeAt(0)),
        );
        await conversation.open();
        final was = [...conversation.items];
        await conversation.readNewest();

        final rows = conversation.items;
        expect(rows.map((row) => row.text), [
          'Done.',
          'go on',
          'make',
          'Half.',
          'Go on, then',
          'Done.',
          'go on',
          'Whole.',
        ]);
        for (final (i, row) in rows.indexed) {
          i < 4
              ? expect(row, same(was[i + 1]), reason: 'row $i was held')
              : expect(was, isNot(contains(row)), reason: 'row $i is new');
        }
        expect((rows[2].toolDone, rows[2].toolError), (true, true));
      },
    );

    // While no terminal app is open the machine keeps `tool_end` to itself (TUI_ONLY_EVENTS, cli/src/gateway/gateway.ts).
    group('a tool whose end was not heard', () {
      Map<String, dynamic> start(String id) =>
          _event('tool_start', {'id': id, 'tool': 'Bash', 'input': id});
      Map<String, dynamic> end(String id, {bool isError = false}) =>
          _event('tool_end', {'id': id, 'isError': isError});
      void hear(ChatConversation chat, List<Map<String, dynamic>> events) {
        for (final event in events) {
          chat.ingest(
            event['type'] as String,
            event['payload'] as Map<String, dynamic>,
          );
        }
      }

      Map<String, String> tools(ChatConversation chat) => {
        for (final row in chat.items)
          if (row.role == ChatRole.tool)
            row.text: row.toolDone
                ? (row.toolError ? 'failed' : 'done')
                : (row.toolOver ? 'over' : 'runs'),
      };

      Future<ChatConversation> opened(List<Map<String, dynamic>> page) async {
        final chat = ChatConversation(read: (_) async => _page(page));
        await chat.open();
        return chat;
      }

      for (final (type, payload) in [
        ('text_delta', {'content': 'Built.'}),
        ('tool_start', {'id': 'b', 'tool': 'Read', 'input': 'b'}),
        ('turn_ended', <String, dynamic>{}),
        // Idle: what a cancel through Harness says in place of the turn's end.
        ('agent_activity', <String, dynamic>{}),
        ('turn_started', <String, dynamic>{}),
        ('user_message', {'content': 'And now?'}),
      ]) {
        // A saved page holds each end that came: tools with none stand side by side there, and run.
        final inPage = type == 'tool_start' ? 'runs' : 'over';
        test(
          'is over at the next $type, and in a saved page $inPage',
          () async {
            final live = await opened([]);
            hear(live, [start('a')]);
            expect(tools(live)['a'], 'runs');
            hear(live, [_event(type, payload)]);
            expect(tools(live)['a'], 'over');

            final saved = await opened([start('a'), _event(type, payload)]);
            expect(tools(saved)['a'], inPage);
          },
        );
      }

      test(
        'beside one that ended, runs until the conversation goes on',
        () async {
          final page = [start('a'), start('b'), end('b')];
          for (final next in [
            _event('text_delta', {'content': 'Built.'}),
            _event('turn_ended', {}),
            start('c'),
          ]) {
            final chat = await opened(page);
            expect(tools(chat), {'a': 'runs', 'b': 'done'});
            hear(chat, [next]);
            expect(tools(chat)['a'], 'over', reason: '${next['type']}');
          }
          final saved = await opened([
            ...page,
            _event('text_delta', {'content': 'Built.'}),
          ]);
          expect(tools(saved), {'a': 'over', 'b': 'done'});
        },
      );

      test('runs on through what says nothing of it', () async {
        final chat = await opened([start('a'), _event('done', {})]);
        hear(chat, [
          _event('thinking_delta', {'content': 'Hm'}),
        ]);
        expect(tools(chat), {'a': 'runs'});
      });

      test('says how it went once its end comes, however late', () async {
        final chat = await opened([]);
        hear(chat, [start('a'), start('b'), end('a')]);
        expect(tools(chat), {'a': 'done', 'b': 'runs'});
        hear(chat, [_event('turn_ended', {}), end('b', isError: true)]);
        expect(tools(chat), {'a': 'done', 'b': 'failed'});
      });

      test(
        'is over at the foot of an older page, and those beside it',
        () async {
          final chat = ChatConversation(
            read: (before) async => before == null
                ? _page(
                    [
                      _event('text_delta', {'content': 'Built.'}),
                    ],
                    hasMore: true,
                    cursor: 'c1',
                  )
                : _page([start('a'), start('b')]),
          );
          await chat.open();
          await chat.loadOlder();
          expect(tools(chat), {'a': 'over', 'b': 'over'});
        },
      );

      test('read again, stays over', () async {
        final chat = await opened([start('a')]);
        hear(chat, [_event('turn_ended', {})]);
        await chat.readNewest();
        expect(tools(chat), {'a': 'over'});
      });

      test('read again beside one that ended, runs as the page says', () async {
        var page = <Map<String, dynamic>>[];
        final chat = ChatConversation(read: (_) async => _page(page));
        await chat.open();
        hear(chat, [start('a'), start('b')]);
        expect(tools(chat), {'a': 'over', 'b': 'runs'});
        page = [start('a'), start('b'), end('b')];
        await chat.readNewest();
        expect(tools(chat), {'a': 'runs', 'b': 'done'});
        hear(chat, [_event('turn_ended', {})]);
        await chat.readNewest();
        expect(tools(chat), {'a': 'over', 'b': 'done'});
      });

      test('read while two run, neither is ended by the turn before', () async {
        final read = Completer<ChatHistoryPage>();
        final chat = ChatConversation(read: (_) => read.future);
        final opening = chat.open();
        final asked = _event('user_message', {'content': 'build'});
        hear(chat, [_event('turn_ended', {}), asked, start('a'), start('b')]);
        read.complete(_page([asked, start('a'), start('b'), end('b')]));
        await opening;
        expect(tools(chat), {'a': 'runs', 'b': 'done'});
      });

      test('read while it runs, is not ended by the turn before it', () async {
        final read = Completer<ChatHistoryPage>();
        final chat = ChatConversation(read: (_) => read.future);
        final opening = chat.open();
        final asked = _event('user_message', {'content': 'build'});
        hear(chat, [_event('turn_ended', {}), asked, start('a')]);
        read.complete(_page([asked, start('a')]));
        await opening;
        expect(tools(chat), {'a': 'runs'});

        hear(chat, [_event('turn_ended', {})]);
        expect(tools(chat), {'a': 'over'});
      });

      test('read as its turn is cancelled, is over', () async {
        final read = Completer<ChatHistoryPage>();
        final chat = ChatConversation(read: (_) => read.future);
        final opening = chat.open();
        hear(chat, [start('a'), _event('agent_activity', {})]);
        read.complete(_page([start('a')]));
        await opening;
        expect(tools(chat), {'a': 'over'});
      });
    });

    for (final (what, before, after, held) in [
      (
        'words said anew after the rows that stayed',
        ['Done.', 'b', 'x'],
        ['b', 'x', 'c', 'Done.'],
        [1, 2, null, null],
      ),
      (
        'words said before and after them, of which the last were held',
        ['a', 'b', 'Done.'],
        ['Done.', 'a', 'b', 'Done.'],
        [null, 0, 1, 2],
      ),
      (
        'words said before and after them, of which the first were held',
        ['Done.', 'b', 'x'],
        ['Done.', 'b', 'x', 'c', 'Done.'],
        [0, 1, 2, null, null],
      ),
    ]) {
      test('read again, a new message is not taken for an old one: '
          '$what', () async {
        final pages = [before, after];
        final conversation = ChatConversation(
          read: (_) async => _page([
            for (final text in pages.removeAt(0))
              _event('text_delta', {'content': text}),
          ]),
        );
        await conversation.open();
        final was = [...conversation.items];
        await conversation.readNewest();
        expect(conversation.items.map((row) => row.text), after);
        expect([
          for (final row in conversation.items)
            was.contains(row) ? was.indexOf(row) : null,
        ], held);
      });
    }

    group('a line of the person', () {
      Future<ChatConversation> opened([
        List<Map<String, dynamic>> page = const [],
        bool saysStartTwice = false,
      ]) async {
        final chat = ChatConversation(
          read: (_) async => _page(page),
          saysStartTwice: saysStartTwice,
        );
        await chat.open();
        return chat;
      }

      void starts(ChatConversation chat, String text, {bool replay = false}) =>
          chat.ingest('turn_started', {
            'userMessage': text,
            if (replay) 'replay': true,
          });
      void says(ChatConversation chat, String text) =>
          chat.ingest('user_message', {'content': text});
      void ends(ChatConversation chat) => chat.ingest('turn_ended', {});
      Map<String, dynamic> said(String text) =>
          _event('user_message', {'content': text});
      List<String> texts(ChatConversation chat) => [
        for (final row in chat.items) row.text,
      ];

      test(
        'two equal messages, one turn right after the other, are two rows',
        () async {
          final live = await opened();
          starts(live, 'go on');
          ends(live);
          starts(live, 'go on');
          expect(texts(live), ['go on', 'go on']);

          final saved = await opened([said('go on'), said('go on')]);
          expect(texts(saved), ['go on', 'go on']);
        },
      );

      test('two equal taken in mid-turn are two rows', () async {
        final chat = await opened();
        starts(chat, 'build');
        chat.ingest('tool_start', {'id': 't', 'tool': 'Bash', 'input': 'make'});
        says(chat, 'go on');
        says(chat, 'go on');
        expect(texts(chat), ['build', 'make', 'go on', 'go on']);
      });

      // OpenClaw says so what is sent before its model answered.
      test('one that comes right after the start in the same words is another '
          'row', () async {
        final live = await opened();
        starts(live, 'go on');
        says(live, 'go on');
        expect(texts(live), ['go on', 'go on']);

        final read = Completer<ChatHistoryPage>();
        final chat = ChatConversation(read: (_) => read.future);
        final opening = chat.open();
        starts(chat, 'go on');
        says(chat, 'go on');
        read.complete(_page([said('go on')]));
        await opening;
        expect(texts(chat), ['go on', 'go on']);
      });

      // agy and Copilot say a prompt in both.
      test('a start said again as user_message is still one row', () async {
        final chat = await opened(const [], true);
        for (var turn = 0; turn < 2; turn++) {
          starts(chat, 'go on');
          says(chat, 'go on');
          ends(chat);
        }
        expect(texts(chat), ['go on', 'go on']);
      });

      test(
        'a start said again as user_message is one row, read between the two '
        'as well',
        () async {
          final read = Completer<ChatHistoryPage>();
          final chat = ChatConversation(
            read: (_) => read.future,
            saysStartTwice: true,
          );
          final opening = chat.open();
          starts(chat, 'go on');
          read.complete(_page([said('go on')]));
          await opening;
          says(chat, 'go on');
          expect(texts(chat), ['go on']);
          says(chat, 'go on');
          expect(texts(chat), ['go on', 'go on']);
        },
      );

      test('a start said again as user_message is one row, read again between '
          'the two as well', () async {
        final pages = [
          _page([]),
          _page([said('go on')]),
        ];
        final chat = ChatConversation(
          read: (_) async => pages.removeAt(0),
          saysStartTwice: true,
        );
        await chat.open();
        starts(chat, 'go on');
        await chat.readAgain();
        says(chat, 'go on');
        expect(texts(chat), ['go on']);
      });

      test('a replayed start is still one row', () async {
        final live = await opened();
        starts(live, 'go on');
        starts(live, 'go on', replay: true);
        expect(texts(live), ['go on']);

        final saved = await opened([said('go on')]);
        starts(saved, 'go on', replay: true);
        starts(saved, 'go on', replay: true);
        expect(texts(saved), ['go on']);
      });

      // Harness was started again in the middle of the turn.
      test('a start replayed after what its turn did, and was told since, is '
          'no row', () async {
        final chat = await opened();
        starts(chat, 'build');
        for (var i = 0; i < 20; i++) {
          chat.ingest('tool_start', {'id': '$i', 'tool': 'Bash', 'input': 'x'});
        }
        says(chat, 'go on');
        chat.ingest('text_delta', {'content': 'Built.'});
        starts(chat, 'build', replay: true);
        expect(texts(chat).where((text) => text != 'x'), [
          'build',
          'go on',
          'Built.',
        ]);
        starts(chat, 'not heard before', replay: true);
        expect(texts(chat).last, 'not heard before');
      });

      test('the page had a line before it was told live: one row, and the next '
          'in the same words is another', () async {
        final chat = await opened([said('go on')]);
        starts(chat, 'go on');
        expect(texts(chat), ['go on']);
        ends(chat);
        starts(chat, 'go on');
        expect(texts(chat), ['go on', 'go on']);
      });

      // Claude Code takes in all it has queued at once.
      test('the page had two lines before they were told live: two rows, and '
          'the next in the same words is another', () async {
        for (final second in ['go on', 'and push']) {
          final chat = await opened([
            said('build'),
            _event('tool_start', {'id': 't', 'tool': 'Bash', 'input': 'make'}),
            said('go on'),
            said(second),
          ]);
          says(chat, 'go on');
          says(chat, second);
          expect(texts(chat), ['build', 'make', 'go on', second]);
          says(chat, 'go on');
          expect(texts(chat), ['build', 'make', 'go on', second, 'go on']);
        }
      });

      test('told while the page is read, and not in it, a second in the same '
          'words is a row', () async {
        final pages = [Completer<ChatHistoryPage>()..complete(_page([]))];
        final chat = ChatConversation(read: (_) => pages.last.future);
        await chat.open();
        starts(chat, 'go on');
        ends(chat);
        pages.add(Completer<ChatHistoryPage>());
        final reading = chat.readNewest();
        starts(chat, 'go on');
        pages.last.complete(_page([said('go on')]));
        await reading;
        expect(texts(chat), ['go on', 'go on']);
      });

      for (final marker in [
        '[Request interrupted by user]',
        '[Request interrupted by user for tool use]',
      ]) {
        test('stopped with one waiting: no "$marker" row over it', () async {
          final chat = await opened([
            said('build'),
            _event('tool_start', {'id': 't', 'tool': 'Bash', 'input': 'make'}),
            said(marker),
            said('go on'),
          ]);
          expect(texts(chat), ['build', 'make', 'go on']);
          expect(chat.items[1].toolOver, isTrue);
        });
      }

      test("the person's own words stay as they are", () async {
        const asked = [
          'why do I see [Request interrupted by user]?',
          'where does <pasted_content> come from, and </pasted_content>?',
          'one\n\n\n\ntwo',
        ];
        final chat = await opened([for (final one in asked) said(one)]);
        expect(texts(chat), asked);
      });

      test('a pasted message has no marks', () async {
        const paste =
            '<pasted_content id="1c18">\nFix it\n</pasted_content id="1c18">';
        final live = await opened(const [], true);
        starts(live, paste);
        says(live, 'Fix it');
        expect(texts(live), ['Fix it']);

        final saved = await opened([
          said(paste),
          said('Look:\n\n$paste\n\nand go'),
          said('see <pasted_content id="2"> this </pasted_content id="2"> now'),
          said(paste.replaceFirst('Fix it', 'one\n\n\n\ntwo')),
        ]);
        expect(texts(saved), [
          'Fix it',
          'Look:\n\nFix it\n\nand go',
          'see this now',
          'one\n\n\n\ntwo',
        ]);
      });
    });

    test('the page before the oldest is put above it', () async {
      final conversation = ChatConversation(
        read: (before) async => before == null
            ? _page(
                [
                  _event('user_message', {'content': 'second'}),
                ],
                hasMore: true,
                cursor: 'c1',
              )
            : _page([
                _event('user_message', {'content': 'first'}),
              ]),
      );
      await conversation.open();
      await conversation.loadOlder();

      expect(conversation.items.map((i) => i.text), ['first', 'second']);
      expect(conversation.hasMore, isFalse);
    });

    test('a failed read says so and can be asked again', () async {
      var fail = true;
      final conversation = ChatConversation(
        read: (_) async {
          if (fail) throw StateError('ENGINE_BUSY');
          return _page([
            _event('user_message', {'content': 'hi'}),
          ]);
        },
      );
      await conversation.open();
      expect(conversation.load, ChatLoad.failed);

      fail = false;
      await conversation.open();
      expect(conversation.load, ChatLoad.loaded);
      expect(conversation.items.single.text, 'hi');
    });
  });

  group('a tool is read by what it was given:', () {
    const patch =
        '*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n'
        '*** Add File: b\n+z\n*** End Patch';
    String script(String patch) =>
        'text(await tools.apply_patch("${patch.replaceAll('\n', r'\n')}"))';
    // Live, a text comes as its first 200 characters, a path as its last (cli/src/lib/slimForRelay.ts).
    final command200 = 'make ${'x' * 195}';
    final path200 = '${'deep/' * 38}/view.dart';
    final long = 'y' * 3000;
    // A page's texts come as 2,000 characters, the last of them '…' (#6167).
    final bounded = '${'y' * 1999}…';
    String line(String text) => '${text.substring(0, 159)}…';
    final many = [for (var i = 0; i < 300; i++) 'lib/f$i.dart'];
    String patchOf(List<String> files) => [
      '*** Begin Patch',
      for (final file in files) '*** Delete File: $file',
      '*** End Patch',
    ].join('\n');

    for (final (what, tool, input, live, says, shown, given, files)
        in <
          (
            String,
            String,
            Object?,
            bool,
            String?,
            String,
            String,
            List<String>?,
          )
        >[
          (
            'a command and what the agent says of it',
            'Bash',
            {'command': 'ls\nrm x', 'description': 'List it'},
            false,
            'List it',
            'ls',
            'ls\nrm x',
            [],
          ),
          (
            'a command of which the agent says nothing',
            'Bash',
            {'command': 'ls', 'description': ' '},
            false,
            null,
            'ls',
            'ls',
            [],
          ),
          (
            "a sub-agent's prompt",
            'Agent',
            {'description': 'Read the code', 'prompt': 'Go…'},
            false,
            'Read the code',
            'Go…',
            'Go…',
            [],
          ),
          (
            "an issue's text is no word on the tool",
            'mcp__x__create_issue',
            {'title': 'T', 'description': 'Long text'},
            false,
            null,
            'Long text',
            'Long text',
            [],
          ),
          (
            'an edit',
            'Edit',
            {'file_path': '/a/b.dart', 'old_string': 'x'},
            false,
            null,
            '/a/b.dart',
            '/a/b.dart',
            ['/a/b.dart'],
          ),
          (
            'a notebook',
            'NotebookEdit',
            {'notebook_path': '/n.ipynb'},
            false,
            null,
            '/n.ipynb',
            '/n.ipynb',
            ['/n.ipynb'],
          ),
          (
            // `filePath`: OpenCode's.
            'a file under a key of its own',
            'Read',
            {'filePath': '/a/b.dart', 'limit': 5},
            false,
            null,
            '/a/b.dart',
            '/a/b.dart',
            ['/a/b.dart'],
          ),
          // OpenCode's and Kilo's keys, then Antigravity's.
          for (final (tool, key, beside) in [
            ('Write', 'filePath', {'content': 'main() {}'}),
            ('Edit', 'filePath', {'oldString': 'x', 'newString': 'y'}),
            ('Write', 'TargetFile', {'CodeContent': 'x', 'Overwrite': true}),
            (
              'Edit',
              'TargetFile',
              {
                'ReplacementChunks': [
                  {'TargetContent': 'x'},
                ],
              },
            ),
            ('Edit', 'target_file', {'instructions': 'Fix it'}),
          ])
            for (final first in [true, false])
              (
                '$tool of a $key that comes ${first ? 'first' : 'last'}',
                tool,
                {
                  if (first) key: '/a/b.dart',
                  ...beside,
                  if (!first) key: '/a/b.dart',
                },
                true,
                null,
                '/a/b.dart',
                '/a/b.dart',
                ['/a/b.dart'],
              ),
          (
            'a file written, that holds a patch',
            'Write',
            {'file_path': 'a.patch', 'content': patch},
            false,
            null,
            'a.patch',
            'a.patch',
            ['a.patch'],
          ),
          (
            'a patch',
            'ApplyPatch',
            {'patch': patch},
            false,
            null,
            'a, b',
            'a\nb',
            ['a', 'b'],
          ),
          (
            "a patch in Codex's code mode",
            'ApplyPatch',
            {'patch': script(patch)},
            false,
            null,
            'a, b',
            'a\nb',
            ['a', 'b'],
          ),
          (
            'a patch by its frame and file lines alone (#6167)',
            'ApplyPatch',
            {
              'raw':
                  '*** Begin Patch\n*** Update File: a\n*** Add File: b\n'
                  '*** End Patch',
            },
            false,
            null,
            'a, b',
            'a\nb',
            ['a', 'b'],
          ),
          (
            // Its `\n` is no line break.
            "a patch of a file on Windows, that writes another patch's text",
            'ApplyPatch',
            {
              'raw':
                  '*** Begin Patch\n*** Update File: C:\\repo\\new.ts\n'
                  '+${script(patch)}\n*** End Patch',
            },
            false,
            null,
            r'C:\repo\new.ts',
            r'C:\repo\new.ts',
            [r'C:\repo\new.ts'],
          ),
          (
            'a patch that came cut',
            'ApplyPatch',
            {'input': '*** Begin Patch\n*** Update File: a\n@@\n-x'},
            false,
            null,
            'a',
            'a',
            null,
          ),
          (
            'a patch that came cut before its first file',
            'ApplyPatch',
            {'patch': 'const later = 1;'},
            false,
            null,
            'const later = 1;',
            'const later = 1;',
            null,
          ),
          for (final tool in ['Edit', 'Apply_patch', 'Apply Patch'])
            (
              "OpenCode's patch, as $tool",
              tool,
              {'patchText': patch},
              false,
              null,
              'a, b',
              'a\nb',
              ['a', 'b'],
            ),
          (
            "OpenCode's patch that came cut before its first file",
            'Edit',
            {'patchText': '*** Begin Patch\n'},
            true,
            null,
            '*** Begin Patch',
            '*** Begin Patch',
            null,
          ),
          (
            "a guest's line of a patch",
            'Edit',
            '*** Begin Patch',
            false,
            null,
            '*** Begin Patch',
            '*** Begin Patch',
            null,
          ),
          (
            'a patch of more files than are kept',
            'ApplyPatch',
            {'patch': patchOf(many)},
            false,
            null,
            line(many.join(', ')),
            '${many.join('\n').substring(0, 2000)}…',
            null,
          ),
          (
            'a command that came cut',
            'Bash',
            {'command': command200},
            true,
            null,
            line(command200),
            '$command200…',
            [],
          ),
          (
            'a path that came cut',
            'Read',
            {'file_path': path200},
            true,
            null,
            line('…$path200'),
            '…$path200',
            ['…$path200'],
          ),
          (
            '200 characters in a page are all of them',
            'Bash',
            {'command': command200},
            false,
            null,
            line(command200),
            command200,
            [],
          ),
          (
            'a page with a long command',
            'Bash',
            {'command': long},
            false,
            null,
            line(long),
            '${long.substring(0, 2000)}…',
            [],
          ),
          (
            'a page whose command came cut (#6167)',
            'Bash',
            {'command': bounded},
            false,
            null,
            line(bounded),
            bounded,
            [],
          ),
          (
            // Half a character can't be drawn.
            'a character of two halves is left out whole where it is cut',
            'Bash',
            {'command': '${'y' * 158}😀${'y' * 1839}😀y'},
            false,
            null,
            '${'y' * 158}…',
            '${'y' * 158}😀${'y' * 1839}…',
            [],
          ),
          (
            "a guest's line",
            'Bash',
            'git status',
            false,
            null,
            'git status',
            'git status',
            [],
          ),
          ('nothing', 'Bash', null, false, null, '', '', []),
        ]) {
      test(what, () {
        expect(path200, hasLength(200));
        final read = readToolInput(tool, input, live: live);
        expect(read.says, says);
        expect(read.line, shown);
        expect(read.given, given);
        expect(read.files, files);
      });
    }

    test('what no engine sends under a key is not read, and never throws', () {
      for (final key in [
        'filePath',
        'TargetFile',
        'target_file',
        'patchText',
      ]) {
        for (final odd in [
          null,
          7,
          ' ',
          <Object?>[],
          {
            'a': [1],
          },
        ]) {
          for (final tool in ['Write', 'Edit', 'Apply_patch', 'Read']) {
            final read = readToolInput(tool, {
              key: odd,
              'path': 'a',
            }, live: true);
            expect(read.line, 'a', reason: '$tool {$key: $odd}');
          }
        }
      }
    });
  });

  group('the rows drawn', () {
    Map<String, dynamic> said(String text) =>
        _event('user_message', {'content': text});
    Map<String, dynamic> says(String text, {bool commentary = false}) =>
        _event('text_delta', {'content': text, 'commentary': commentary});
    Map<String, dynamic> run(String id) => _event('tool_start', {
      'id': id,
      'tool': 'Bash',
      'input': {'command': id},
    });

    /// A chat of [page], which is read again as it is then, with [older] before it.
    Future<ChatConversation> opened(
      List<Map<String, dynamic>> page, {
      List<Map<String, dynamic>> older = const [],
      bool streamsText = false,
    }) async {
      final chat = ChatConversation(
        streamsText: streamsText,
        read: (before) async => before == null
            ? _page(
                page,
                hasMore: older.isNotEmpty,
                cursor: older.isEmpty ? null : 'older',
              )
            : _page(older),
      );
      await chat.open();
      return chat;
    }

    void hear(ChatConversation chat, Map<String, dynamic> event) => chat.ingest(
      event['type'] as String,
      event['payload'] as Map<String, dynamic>,
    );

    /// What each row shows: a message's words or a line's, and of a run those of its tools.
    List<Object> drawn(ChatConversation chat) => [
      for (final row in chat.rows)
        switch (row) {
          ChatRun(:final tools) => [for (final tool in tools) tool.text],
          ChatItem(:final text) => text,
        },
    ];
    Iterable<ChatRun> runs(ChatConversation chat) =>
        chat.rows.whereType<ChatRun>();

    test(
      'tools between two messages are one run, and one alone is a run too',
      () async {
        final chat = await opened([
          said('build'),
          run('a'),
          run('b'),
          says('On to the rest.', commentary: true),
          run('c'),
          says('Built.'),
          said('and push'),
          run('d'),
          run('e'),
        ]);
        expect(drawn(chat), [
          'build',
          ['a', 'b'],
          'On to the rest.',
          ['c'],
          'Built.',
          'and push',
          ['d', 'e'],
        ]);
      },
    );

    test('are made once a change, and not each time they are drawn', () async {
      final chat = await opened([said('build'), run('a')]);
      final rows = chat.rows;
      expect(chat.rows, same(rows));
      hear(chat, run('b'));
      expect(chat.rows, isNot(same(rows)));
      expect(drawn(chat), [
        'build',
        ['a', 'b'],
      ]);
    });

    test('an open run has its tools after it; folded, none', () async {
      final chat = await opened([said('build'), run('a'), run('b')]);
      final row = runs(chat).single;
      final folded = [
        'build',
        ['a', 'b'],
      ];
      expect(drawn(chat), folded);
      chat.fold(row);
      expect(drawn(chat), [...folded, 'a', 'b']);
      expect(chat.rows.skip(2), chat.items.skip(1));
      hear(chat, run('c'));
      expect(drawn(chat), [
        'build',
        ['a', 'b', 'c'],
        'a',
        'b',
        'c',
      ]);
      chat.fold(row);
      expect(drawn(chat), [
        'build',
        ['a', 'b', 'c'],
      ]);
    });

    for (final open in [true, false]) {
      group('the run is the same object, ${open ? 'open' : 'folded'},', () {
        Future<void> stays(
          ChatConversation chat,
          FutureOr<void> Function() change,
          List<String> tools,
        ) async {
          final row = runs(chat).single;
          if (open) chat.fold(row);
          await change();
          expect(runs(chat).single, same(row));
          expect([for (final tool in row.tools) tool.text], tools);
          expect(row.open, open);
        }

        test('after one more tool', () async {
          final chat = await opened([said('build'), run('a'), run('b')]);
          await stays(chat, () => hear(chat, run('c')), ['a', 'b', 'c']);
        });

        test('after an older page that ends in tools', () async {
          final chat = await opened(
            [run('c'), run('d'), says('Built.')],
            older: [said('build'), run('a'), run('b')],
          );
          await stays(chat, chat.loadOlder, ['a', 'b', 'c', 'd']);
        });

        test('after the oldest rows are let go of', () async {
          final chat = await opened([
            for (final id in ['a', 'b', 'c']) run(id),
            for (var i = 3; i < ChatConversation.maxItems; i++) said('$i'),
          ]);
          await stays(chat, () => hear(chat, said('go on')), ['b', 'c']);
        });

        test('after the page is read again', () async {
          final page = [said('build'), run('a'), run('b')];
          final chat = await opened(page);
          page.addAll([
            _event('tool_end', {'id': 'b'}),
            run('c'),
            says('Built.'),
          ]);
          await stays(chat, chat.readAgain, ['a', 'b', 'c']);
          expect(chat.items[2].toolDone, isTrue);
        });
      });

      test('one tool, ${open ? 'open' : 'folded'}, then a second: so is the '
          'run, and that line in it', () async {
        final chat = await opened([said('build'), run('a')]);
        final row = runs(chat).single, tool = chat.items.last;
        if (open) chat.fold(tool);
        expect(drawn(chat), [
          'build',
          ['a'],
        ]);
        hear(chat, run('b'));
        expect(runs(chat).single, same(row));
        expect(drawn(chat), [
          'build',
          ['a', 'b'],
          if (open) ...['a', 'b'],
        ]);
        expect(tool.open, open);
        expect(chat.items.last.open, isFalse);
      });
    }

    test('a message that a page puts between the tools of an open run: two '
        'runs, both open', () async {
      final page = [said('build')];
      final chat = await opened(page);
      for (final id in ['a', 'b', 'c', 'd']) {
        hear(chat, run(id));
      }
      final row = runs(chat).single;
      chat.fold(row);
      page.addAll([run('a'), run('b'), said('wait'), run('c'), run('d')]);
      await chat.readAgain();
      final parted = [
        'build',
        ['a', 'b'],
        'a',
        'b',
        'wait',
        ['c', 'd'],
        'c',
        'd',
      ];
      expect(drawn(chat), parted);
      final two = [...runs(chat)];
      expect(two.first, same(row));

      await chat.readAgain();
      expect(drawn(chat), parted);
      for (final (i, row) in runs(chat).indexed) {
        expect(row, same(two[i]));
      }
      // Each is folded for itself.
      chat.fold(two.last);
      expect(two.first.open, isTrue);
    });

    test('an answer of no words is not drawn, and ends no run', () async {
      final chat = await opened([
        said('build'),
        run('a'),
        says('\n\n'),
        run('b'),
        says(' \n', commentary: true),
      ]);
      expect(drawn(chat), [
        'build',
        ['a', 'b'],
      ]);
      expect(chat.items, hasLength(5));
      hear(chat, run('c'));
      expect(drawn(chat), [
        'build',
        ['a', 'b', 'c'],
      ]);
    });

    test('a streamed answer that begins with a line break is drawn with its '
        'first word, and the run ends there', () async {
      final page = [said('build'), run('a')];
      final chat = await opened(page, streamsText: true);
      hear(chat, says('\n\n'));
      expect(drawn(chat), [
        'build',
        ['a'],
      ]);
      hear(chat, says('Built.'));
      hear(chat, run('b'));
      final whole = [
        'build',
        ['a'],
        '\n\nBuilt.',
        ['b'],
      ];
      expect(drawn(chat), whole);

      // The page has the same words, so each row stays the one it was.
      final was = [...chat.rows];
      page.addAll([says('\n\nBuilt.'), run('b')]);
      await chat.readAgain();
      expect(drawn(chat), whole);
      for (final (i, row) in chat.rows.indexed) {
        expect(row, same(was[i]));
      }
    });

    for (final (what, first, second, opens, isOpen) in [
      ('the first open', ['a', 'b'], ['c', 'd'], ['a'], true),
      ('the second open', ['a', 'b'], ['c', 'd'], ['c'], true),
      ('the second a line, open', ['a', 'b'], ['c'], ['c'], true),
      ('the first a line, the second open', ['a'], ['c', 'd'], ['c'], true),
      ('both folded', ['a', 'b'], ['c', 'd'], <String>[], false),
    ]) {
      test('two runs, $what, that become one as a page has no message '
          'between them', () async {
        final page = [
          said('build'),
          for (final id in first) run(id),
          says('On to the rest.'),
          for (final id in second) run(id),
        ];
        final chat = await opened(page);
        final row = runs(chat).first;
        for (final run in [...runs(chat)]) {
          if (!opens.contains(run.tools.first.text)) continue;
          chat.fold(run.tools.length == 1 ? run.tools.single : run);
        }
        final lines = {
          for (final item in chat.items)
            if (item.role == ChatRole.tool) item: item.open,
        };
        page.removeAt(1 + first.length);
        await chat.readAgain();
        expect(runs(chat).single, same(row));
        expect(drawn(chat), [
          'build',
          [...first, ...second],
          if (isOpen) ...[...first, ...second],
        ]);
        expect({for (final tool in row.tools) tool: tool.open}, lines);
      });
    }
  });

  group('the conversations held', () {
    test('read once each, and only an open one hears live events', () async {
      var reads = 0;
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) => (_) async {
          reads++;
          return _page([]);
        },
      );
      final first = conversations.open('m1', 'a1', 's1');
      expect(identical(conversations.open('m1', 'a1', 's1'), first), isTrue);
      await Future<void>.delayed(Duration.zero);
      expect(reads, 1);

      conversations
        ..ingest('m1', 'a1', 's1', 'text_delta', {'content': 'mine'})
        ..ingest('m1', 'a2', 's2', 'text_delta', {'content': 'not mine'});
      expect(first.items.map((i) => i.text), ['mine']);
    });

    test('an agent nobody has talked to yet is an empty chat, read from nowhere, and its first session a chat of its own', () async {
      final read = <String>[];
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) => (_) async {
          read.add(sessionId);
          return _page([]);
        },
      );
      // OpenCode makes its session at the first message (MSI, 2026-11-17: Show chat did nothing on such an agent).
      final empty = conversations.open('m1', 'a1', null);
      await Future<void>.delayed(Duration.zero);
      expect(empty.load, ChatLoad.loaded);
      expect(empty.items, isEmpty);
      expect(read, isEmpty);

      final first = conversations.open('m1', 'a1', 's1');
      await Future<void>.delayed(Duration.zero);
      expect(identical(first, empty), isTrue);
      expect(read, isEmpty);
    });

    test('the first answer reaches the empty chat it was asked from, though the page names the session only after it', () async {
      // Pixel, 2026-11-26: "hi" from Chat UI to a new OpenCode agent got no answer there, though the terminal had one.
      // The daemon sends the session (agent_synced) just before the turn, and the page opens that session's chat a
      // frame later: the turn had already gone by, and the read, made while OpenCode was answering, held only "hi".
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([
              _event('user_message', {'content': 'hi'}),
            ]),
      );
      final empty = conversations.open('m1', 'a1', null);
      await Future<void>.delayed(Duration.zero);

      conversations
        ..ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'hi'})
        ..ingest('m1', 'a1', 's1', 'text_delta', {'content': 'Hello!'});
      final chat = conversations.open('m1', 'a1', 's1');
      await Future<void>.delayed(Duration.zero);
      expect(chat.working, isTrue);
      conversations.ingest('m1', 'a1', 's1', 'turn_ended', {});

      expect(identical(chat, empty), isTrue);
      expect(chat.items.map((i) => (i.role, i.text)), [
        (ChatRole.user, 'hi'),
        (ChatRole.assistant, 'Hello!'),
      ]);
      expect(chat.working, isFalse);
      expect(chat.lastTurn, isNotNull);
    });

    group('read again', () {
      /// Each read as it was asked, and what the next one answers with.
      late List<String> reads;
      late Future<ChatHistoryPage> Function() page;
      late ChatConversations conversations;
      setUp(() {
        reads = [];
        page = () async => _page([]);
        conversations = ChatConversations(
          isWorking: (_, _, heard) => heard,
          reader: (machineId, sessionId) => (_) {
            reads.add('$machineId $sessionId');
            return page();
          },
        );
      });
      Map<String, dynamic> said(String text) =>
          _event('user_message', {'content': text});

      test(
        "has the newest page of the agent's conversation, and no other's",
        () async {
          final chat = conversations.open('m1', 'a1', 's1');
          conversations
            ..open('m1', 'a1', 's0')
            ..open('m1', 'a2', 's2')
            ..open('m2', 'a1', 's3');
          await Future<void>.delayed(Duration.zero);
          reads.clear();
          page = () async => _page([said('go on')]);

          expect(await conversations.readAgain('m1', 'a1', 's1'), isTrue);
          expect(reads, ['m1 s1']);
          expect(chat.items.single.text, 'go on');
          expect(await conversations.readAgain('m1', 'none', 's1'), isTrue);
          expect(reads, ['m1 s1']);
        },
      );

      test(
        'asked while its first page is read, reads once more after it',
        () async {
          final first = Completer<ChatHistoryPage>();
          page = () => first.future;
          final chat = conversations.open('m1', 'a1', 's1');
          final again = conversations.readAgain('m1', 'a1', 's1');
          page = () async => _page([said('go on')]);
          first.complete(_page([]));
          await again;
          expect(reads, ['m1 s1', 'm1 s1']);
          expect(chat.items.single.text, 'go on');
        },
      );

      test(
        'failed, keeps the chat as it was, with what came meanwhile',
        () async {
          page = () async =>
              _page([said('build')], hasMore: true, cursor: 'c1');
          final chat = conversations.open('m1', 'a1', 's1');
          await Future<void>.delayed(Duration.zero);
          final failing = Completer<ChatHistoryPage>();
          page = () => failing.future;

          final again = conversations.readAgain('m1', 'a1', 's1');
          await Future<void>.delayed(Duration.zero);
          expect(reads, ['m1 s1', 'm1 s1']);
          conversations.ingest('m1', 'a1', 's1', 'text_delta', {
            'content': 'Built.',
          });
          failing.completeError(StateError('TIMEOUT'));
          expect(await again, isFalse);
          expect(chat.load, ChatLoad.loaded);
          expect(chat.items.map((row) => row.text), ['build', 'Built.']);
          expect(chat.hasMore, isTrue);
        },
      );

      test('what comes meanwhile is there at once, and once', () async {
        Map<String, dynamic> says(String text) =>
            _event('text_delta', {'content': text});
        final make = _event('tool_start', {
          'id': 't',
          'tool': 'Bash',
          'input': 'make',
        });
        final all = [
          said('build'),
          said('go on'),
          make,
          says('Built.'),
          said('go on'),
        ];
        // The page as it was when it was read, at any moment of it.
        for (var had = 1; had <= all.length; had++) {
          page = () async => _page([said('build')]);
          final chat = conversations.open('m1', 'a$had', 's1');
          await Future<void>.delayed(Duration.zero);
          final reading = Completer<ChatHistoryPage>();
          page = () => reading.future;
          final again = conversations.readAgain('m1', 'a$had', 's1');
          await Future<void>.delayed(Duration.zero);
          for (final event in [
            ...all.skip(1),
            _event('tool_end', {'id': 't'}),
          ]) {
            chat.ingest(
              event['type'] as String,
              event['payload'] as Map<String, dynamic>,
            );
          }
          List<String> texts() => [for (final row in chat.items) row.text];
          final rows = ['build', 'go on', 'make', 'Built.', 'go on'];
          expect(texts(), rows);
          expect(chat.items[2].toolDone, isTrue);
          reading.complete(_page(all.take(had).toList()));
          await again;
          expect(texts(), rows, reason: 'the page had $had');
          expect(chat.items[2].toolDone, isTrue);
          chat.ingest('user_message', {'content': 'go on'});
          expect(texts(), [...rows, 'go on'], reason: 'the page had $had');
        }
      });

      test(
        'an answer in the words of the last one, said meanwhile, stays',
        () async {
          final chat = conversations.open('m1', 'a1', 's1');
          await Future<void>.delayed(Duration.zero);
          void turn(String asked) => chat
            ..ingest('turn_started', {'userMessage': asked})
            ..ingest('text_delta', {'content': 'Done.'})
            ..ingest('turn_ended', {});
          turn('build');
          final reading = Completer<ChatHistoryPage>();
          page = () => reading.future;
          final again = conversations.readAgain('m1', 'a1', 's1');
          await Future<void>.delayed(Duration.zero);
          turn('and push');
          reading.complete(
            _page([
              said('build'),
              _event('text_delta', {'content': 'Done.'}),
            ]),
          );
          await again;
          expect(chat.items.map((row) => row.text), [
            'build',
            'Done.',
            'and push',
            'Done.',
          ]);
        },
      );

      test('asked many times while it is read, reads once more', () async {
        conversations.open('m1', 'a1', 's1');
        await Future<void>.delayed(Duration.zero);
        reads.clear();
        final reading = Completer<ChatHistoryPage>();
        page = () => reading.future;
        final all = [conversations.readAgain('m1', 'a1', 's1')];
        await Future<void>.delayed(Duration.zero);
        page = () async => _page([said('go on')]);
        for (var turn = 0; turn < 5; turn++) {
          all.add(conversations.readAgain('m1', 'a1', 's1'));
        }
        reading.complete(_page([]));
        await Future.wait(all);
        expect(reads, ['m1 s1', 'm1 s1']);
      });

      // A call with no id of its own goes by its place in the answer (`devin-0`, cli/src/engines/devin/normalizer.ts).
      test('another tool with an id heard before has its own name', () async {
        final chat = conversations.open('m1', 'a1', 's1');
        await Future<void>.delayed(Duration.zero);
        chat
          ..ingest('turn_started', {'userMessage': 'look'})
          ..ingest('tool_start', {
            'id': 't',
            'tool': 'Read',
            'input': {'file_path': 'a.dart'},
          })
          ..ingest('turn_ended', {});
        page = () async => _page([
          said('build'),
          _event('tool_start', {'id': 't', 'tool': 'Bash', 'input': 'make'}),
          _event('tool_end', {'id': 't'}),
        ]);
        await conversations.readAgain('m1', 'a1', 's1');
        expect(chat.items.map((row) => (row.tool, row.text)), [
          (null, 'build'),
          ('Bash', 'make'),
        ]);
      });

      test('a command that came cut is whole', () async {
        final command = 'make ${'x' * 295}';
        Map<String, dynamic> make(String command) => {
          'id': 't',
          'tool': 'Bash',
          'input': {'command': command},
        };
        final chat = conversations.open('m1', 'a1', 's1');
        await Future<void>.delayed(Duration.zero);
        chat.ingest('tool_start', make(command.substring(0, 200)));
        final row = chat.items.single;
        expect(row.input!.given, '${command.substring(0, 200)}…');
        page = () async => _page([_event('tool_start', make(command))]);
        await conversations.readAgain('m1', 'a1', 's1');
        expect(chat.items.single, same(row));
        expect(row.input!.given, command);
      });

      test('asked while an older page is read, both are there', () async {
        final older = Completer<ChatHistoryPage>();
        final chat = ChatConversation(
          read: (before) async => before == null
              ? _page([said('c'), said('d')], hasMore: true, cursor: 'c1')
              : await older.future,
        );
        await chat.open();
        final loading = chat.loadOlder();
        final again = chat.readAgain();
        await Future<void>.delayed(Duration.zero);
        older.complete(_page([said('a'), said('b')]));
        await loading;
        await again;
        expect(chat.items.map((row) => row.text), ['a', 'b', 'c', 'd']);
        expect(chat.hasMore, isFalse);
      });

      group('with an older page loaded', () {
        late List<String?> asked;
        late ChatConversation chat;
        late List<ChatItem> was;
        late ChatHistoryPage newest;
        Future<void>? comes;
        setUp(() async {
          asked = [];
          comes = null;
          newest = _page(
            [said('c'), said('d'), said('e')],
            hasMore: true,
            cursor: 'c1',
          );
          chat = ChatConversation(
            read: (before) async {
              asked.add(before);
              if (before == null) await comes;
              return switch (before) {
                null => newest,
                'c1' => _page(
                  [said('a'), said('b')],
                  hasMore: true,
                  cursor: 'c2',
                ),
                _ => _page([said('first')]),
              };
            },
          );
          await chat.open();
          await chat.loadOlder();
          was = [...chat.items];
          newest = _page(
            [said('d'), said('e'), said('f')],
            hasMore: true,
            cursor: 'c3',
          );
        });
        List<String> texts() => [for (final row in chat.items) row.text];

        test(
          'keeps it, its rows and its cursor, where the page joins on',
          () async {
            await chat.readAgain();
            expect(texts(), ['a', 'b', 'c', 'd', 'e', 'f']);
            for (final (i, row) in was.indexed) {
              expect(chat.items[i], same(row), reason: row.text);
            }
            await chat.loadOlder();
            expect(asked, [null, 'c1', null, 'c2']);
            expect(texts().first, 'first');
            expect(chat.hasMore, isFalse);
          },
        );

        test(
          'the page before it is not asked for meanwhile: none is lost',
          () async {
            final lands = Completer<void>();
            comes = lands.future;
            final again = chat.readAgain();
            await Future<void>.delayed(Duration.zero);
            chat.fill();
            await chat.loadOlder();
            expect(asked, [null, 'c1', null]);
            lands.complete();
            await again;
            await chat.loadOlder();
            expect(asked, [null, 'c1', null, 'c2']);
            expect(texts(), ['first', 'a', 'b', 'c', 'd', 'e', 'f']);
          },
        );

        for (final (why, page) in [
          ('more came than a page', ['x', 'y', 'z']),
          ('one line in the same words is no join', ['d', 'y', 'z']),
          ('a message before the rows held was not heard', ['x', 'd', 'e']),
        ]) {
          test('has the newest page alone: $why', () async {
            newest = _page(
              [for (final text in page) said(text)],
              hasMore: true,
              cursor: 'c3',
            );
            await chat.readAgain();
            expect(texts(), page);
            await chat.loadOlder();
            expect(asked.last, 'c3');
          });
        }

        test('read by hand, has the newest page alone', () async {
          await chat.readNewest();
          expect(texts(), ['d', 'e', 'f']);
        });

        test(
          'a path that came cut is the same row, and the older page stays',
          () async {
            final path = '/work/${'deep/' * 60}view.dart';
            Map<String, dynamic> read(String path) => {
              'id': 't',
              'tool': 'Read',
              'input': {'file_path': path},
            };
            // Live, a path comes as its last 200 characters (`tail`, cli/src/lib/slimForRelay.ts).
            chat.ingest('tool_start', read(path.substring(path.length - 200)));
            final row = chat.items.last;
            // It joins by its first two rows: the second is the tool.
            newest = _page(
              [
                said('e'),
                _event('tool_start', read(path)),
                _event('tool_end', {'id': 't'}),
                said('f'),
              ],
              hasMore: true,
              cursor: 'c3',
            );
            await chat.readAgain();
            expect(texts().take(5), ['a', 'b', 'c', 'd', 'e']);
            expect(chat.items[5], same(row));
            expect(row.toolDone, isTrue);
            expect(row.text, startsWith('/work/deep/'));
          },
        );
      });

      test('a chat whose first read failed is left to its Retry', () async {
        page = () async => throw StateError('TIMEOUT');
        final chat = conversations.open('m1', 'a1', 's1');
        await Future<void>.delayed(Duration.zero);
        await conversations.readAgain('m1', 'a1', 's1');
        expect(reads, ['m1 s1']);
        expect(chat.load, ChatLoad.failed);
      });

      test('a chat begun with no session reads the session it got', () async {
        final chat = conversations.open('m1', 'a1', null);
        await Future<void>.delayed(Duration.zero);
        conversations.ingest('m1', 'a1', 's1', 'turn_started', {
          'userMessage': 'hi',
        });
        await conversations.readAgain('m1', 'a1', null);
        await conversations.readAgain('m1', 'a1', 's1');
        expect(reads, isEmpty);
        expect(chat.items.single.text, 'hi');

        page = () async => _page([
          said('hi'),
          _event('text_delta', {'content': 'Hello!'}),
        ]);
        conversations.open('m1', 'a1', 's1');
        await conversations.readAgain('m1', 'a1', 's1');
        expect(reads, ['m1 s1']);
        expect(chat.items.map((row) => row.text), ['hi', 'Hello!']);
      });
    });
  });

  group("one's own agent's work", () {
    test('is drawn gone when it ends, in a chat opened during it', () async {
      var working = true;
      final conversations = ChatConversations(
        isWorking: (_, _, _) => working,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      final chat = conversations.open('m1', 'a1', 's1');
      await Future<void>.delayed(Duration.zero);
      expect(chat.working, isTrue);
      var redraws = 0;
      chat.addListener(() => redraws++);

      working = false;
      conversations.workingChanged();
      expect(redraws, 1);
    });

    test('a turn whose end came while the chat had not loaded gives its time, and none to the next', () async {
      var fails = true;
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => fails ? throw StateError('away') : _page([]),
      );
      final chat = conversations.open('m1', 'a1', 's1');
      await Future<void>.delayed(Duration.zero);
      expect(chat.load, ChatLoad.failed);

      conversations
        ..ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'hi'})
        ..ingest('m1', 'a1', 's1', 'turn_ended', {});
      fails = false;
      await chat.open();
      expect(chat.lastTurn, isNotNull);
      expect(chat.workingSince, isNull);
    });

    test('a turn heard begin during the read, on a line lost since, has no time once the read lands', () async {
      final page = Completer<ChatHistoryPage>();
      final conversations = ChatConversations(
        isWorking: (_, _, _) => true,
        reader: (machineId, sessionId) =>
            (_) => page.future,
      );
      final chat = conversations.open('m1', 'a1', 's1');
      conversations
        ..ingest('m1', 'a1', 's1', 'turn_started', {'userMessage': 'hi'})
        ..outOfHearing('m1');
      page.complete(_page([]));
      await Future<void>.delayed(Duration.zero);

      expect(chat.items.single.text, 'hi');
      expect(chat.workingSince, isNull);
    });

    test('a turn goes on no more once the agent is in another conversation, where its end is not told', () async {
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      final chat = conversations.open('m1', 'a1', 's1');
      await Future<void>.delayed(Duration.zero);
      conversations.ingest('m1', 'a1', 's1', 'turn_started', {
        'userMessage': 'hi',
      });
      expect(chat.working, isTrue);

      conversations.ingest('m1', 'a1', 's2', 'turn_started', {
        'userMessage': 'anew',
      });
      expect(chat.working, isFalse);
      expect(chat.workingSince, isNull);
      expect(chat.items.single.text, 'hi');
    });
  });

  group("a shared agent's conversation", () {
    test('is read once, and asked again is the same one', () async {
      var reads = 0;
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      Future<ChatHistoryPage> read(String? before) async {
        reads++;
        return _page([
          _event('user_message', {'content': 'since the grant'}),
        ]);
      }

      final shared = conversations.openShared('m1', 'a1', read);
      await Future<void>.delayed(Duration.zero);
      expect(reads, 1);
      expect(shared.load, ChatLoad.loaded);
      expect(shared.items.single.text, 'since the grant');

      expect(
        identical(conversations.openShared('m1', 'a1', read), shared),
        isTrue,
      );
      expect(identical(conversations.sharedOf('m1', 'a1'), shared), isTrue);
      expect(conversations.sharedOf('m1', 'a2'), isNull);
      await Future<void>.delayed(Duration.zero);
      expect(reads, 1);
    });

    test(
      'live events arrive as a list, and a turn shows working then not',
      () async {
        final conversations = ChatConversations(
          isWorking: (_, _, heard) => heard,
          reader: (machineId, sessionId) =>
              (_) async => _page([]),
        );
        final shared = conversations.openShared(
          'm1',
          'a1',
          (_) async => _page([]),
        );
        await Future<void>.delayed(Duration.zero);

        conversations.ingestShared('m1', 'a1', [_event('turn_started', {})]);
        expect(shared.working, isTrue);
        conversations.ingestShared('m1', 'a1', [
          _event('text_delta', {'content': 'hi'}),
        ]);
        expect(shared.items.map((i) => (i.role, i.text)), [
          (ChatRole.assistant, 'hi'),
        ]);
        expect(shared.working, isTrue);
        conversations.ingestShared('m1', 'a1', [_event('turn_ended', {})]);
        expect(shared.working, isFalse);

        // Another agent's events reach no one.
        conversations.ingestShared('m1', 'a2', [
          _event('text_delta', {'content': 'not mine'}),
        ]);
        expect(shared.items.map((i) => i.text), ['hi']);
      },
    );

    test(
      'dropped, it holds nothing, and later events change nothing',
      () async {
        final conversations = ChatConversations(
          isWorking: (_, _, heard) => heard,
          reader: (machineId, sessionId) =>
              (_) async => _page([]),
        );
        final shared = conversations.openShared(
          'm1',
          'a1',
          (_) async => _page(
            [
              _event('user_message', {'content': 'secret'}),
            ],
            hasMore: true,
            cursor: 'c1',
          ),
        );
        await Future<void>.delayed(Duration.zero);
        var told = 0;
        shared.addListener(() => told++);

        conversations.dropShared('m1', 'a1');
        expect(shared.items, isEmpty);
        expect(shared.hasMore, isFalse);
        expect(shared.load, ChatLoad.idle);
        expect(told, greaterThan(0));
        expect(conversations.sharedOf('m1', 'a1'), isNull);

        conversations.ingestShared('m1', 'a1', [
          _event('text_delta', {'content': 'after'}),
        ]);
        expect(shared.items, isEmpty);
        // Not disposed: a page still showing it may still listen.
        expect(() => shared.addListener(() {}), returnsNormally);
      },
    );

    test('a read still out when it is dropped lands nowhere', () async {
      final page = Completer<ChatHistoryPage>();
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      final shared = conversations.openShared('m1', 'a1', (_) => page.future);
      await Future<void>.delayed(Duration.zero);

      conversations.dropShared('m1', 'a1');
      page.complete(
        _page([
          _event('user_message', {'content': 'secret'}),
        ]),
      );
      await Future<void>.delayed(Duration.zero);

      expect(shared.items, isEmpty);
      expect(shared.load, ChatLoad.idle);
    });

    test(
      'a read the owner cannot answer is unavailable; any other is failed',
      () async {
        final conversations = ChatConversations(
          isWorking: (_, _, heard) => heard,
          reader: (machineId, sessionId) =>
              (_) async => _page([]),
        );
        final old = conversations.openShared(
          'm1',
          'a1',
          (_) async => throw const ChatUnavailable(),
        );
        final broken = conversations.openShared(
          'm1',
          'a2',
          (_) async => throw StateError('TIMEOUT'),
        );
        await Future<void>.delayed(Duration.zero);

        expect(old.load, ChatLoad.unavailable);
        expect(broken.load, ChatLoad.failed);
      },
    );

    test("opening more of one's own chats keeps the shared one", () async {
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      final shared = conversations.openShared(
        'm1',
        'a1',
        (_) async => _page([]),
      );
      for (var i = 0; i < ChatConversations.maxOpen; i++) {
        conversations.open('m2', 'own$i', 's$i');
      }
      await Future<void>.delayed(Duration.zero);

      expect(identical(conversations.sharedOf('m1', 'a1'), shared), isTrue);
    });

    test('clear forgets them too', () async {
      final conversations = ChatConversations(
        isWorking: (_, _, heard) => heard,
        reader: (machineId, sessionId) =>
            (_) async => _page([]),
      );
      final shared = conversations.openShared(
        'm1',
        'a1',
        (_) async => _page([
          _event('user_message', {'content': 'secret'}),
        ]),
      );
      await Future<void>.delayed(Duration.zero);

      conversations.clear();
      expect(shared.items, isEmpty);
      expect(conversations.sharedOf('m1', 'a1'), isNull);
    });
  });

  group('how agents open', () {
    test(
      'terminal until Chat UI is on; one agent can be switched either way',
      () async {
        final storage = MemoryKeyValueStore();
        final store = ChatViewStore(storage: storage);
        await store.load();
        expect(store.showsChat('m', 'a'), isFalse);

        await store.setShowsChat('m', 'a', true);
        expect(store.showsChat('m', 'a'), isTrue);
        expect(store.showsChat('m', 'b'), isFalse);

        // The Settings switch says how every agent opens.
        await store.setChatByDefault(true);
        expect(store.showsChat('m', 'b'), isTrue);
        await store.setShowsChat('m', 'b', false);
        expect(store.showsChat('m', 'b'), isFalse);

        final again = ChatViewStore(storage: storage);
        await again.load();
        expect(again.chatByDefault, isTrue);
        expect(again.showsChat('m', 'a'), isTrue);
        expect(again.showsChat('m', 'b'), isFalse);
      },
    );
  });

  // #6168: only one's own agent's chat asks its computer whose a head's message is.
  test('one\'s own agent\'s chat asks its computer of its heads, once each; a shared one asks nobody', () async {
    const row =
        '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\nRead it.';
    final asked = <(String, String, List<String>)>[];
    final conversations = ChatConversations(
      isWorking: (_, _, heard) => heard,
      reader: (machineId, sessionId) =>
          (_) async => _page([
            _event('user_message', {'content': row}),
            _event('user_message', {'content': 'Mine.'}),
          ]),
      delivered: (machineId, agentId, ids) async {
        asked.add((machineId, agentId, ids));
        return const DeliveredAnswer();
      },
    );
    final own = conversations.open('m1', 'a1', 's1');
    final shared = conversations.openShared(
      'm1',
      'a2',
      (_) async => _page([
        _event('user_message', {'content': row}),
      ]),
    );
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    conversations.ingestShared('m1', 'a2', [
      _event('user_message', {'content': row}),
    ]);
    await own.readAgain();
    await Future<void>.delayed(Duration.zero);
    expect(asked.map((ask) => '${ask.$1} ${ask.$2} ${ask.$3}'), [
      'm1 a1 [m4fbfmpz]',
    ]);
    expect(own.items.map((item) => item.teammate), [null, null]);
    expect(shared.items, isNotEmpty);
  });

  // Leader01, Builder03: an ask that got no answer is asked again once the computer is in reach again, or the chat's page
  // is read again, never at each change; an answer, an older computer's no included, is final.
  test('an ask with no answer is asked again when its computer is heard again or its page read again, and only then; an answer is final', () async {
    const row =
        '[m4fbfmpz from Builder03-c484 · Claude Code · MacbookPro.local]\nRead it.';
    final answers = <DeliveredAnswer>[
      const DeliveredAnswer(answered: false),
      const DeliveredAnswer(answered: false),
      const DeliveredAnswer(),
    ];
    var asks = 0;
    final conversations = ChatConversations(
      isWorking: (_, _, heard) => heard,
      reader: (machineId, sessionId) =>
          (_) async => _page([
            _event('user_message', {'content': row}),
          ]),
      delivered: (machineId, agentId, ids) async => answers[asks++],
    );
    final chat = conversations.open('m1', 'a1', 's1');
    Future<void> settle() async {
      for (var i = 0; i < 4; i++) {
        await Future<void>.delayed(Duration.zero);
      }
    }

    await settle();
    expect(asks, 1);
    chat.ingest('text_delta', {'content': 'More.'});
    await settle();
    expect(asks, 1);
    conversations.inHearing('m2');
    await settle();
    expect(asks, 1);
    conversations.inHearing('m1');
    await settle();
    expect(asks, 2);
    await chat.readAgain();
    await settle();
    expect(asks, 3);
    conversations.inHearing('m1');
    await chat.readAgain();
    await settle();
    expect(asks, 3);
  });
}
