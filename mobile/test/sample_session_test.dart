import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/demo/sample_runtime.dart';
import 'package:harness_mobile/demo/sample_screen.dart';
import 'package:harness_mobile/demo/sample_scripts.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

Future<Map<String, dynamic>> _sessionGet(
  SampleRuntime runtime,
  String machineId,
  String agentId, {
  int? limit,
  String? before,
}) => runtime
    .connectionFor(machineId)
    .request(
      'session_get',
      payload: {
        'sessionId': 'session-$agentId',
        'limit': ?limit,
        'before': ?before,
      },
    );

List<Map<String, dynamic>> _events(Map<String, dynamic> page) =>
    (page['events'] as List).cast<Map<String, dynamic>>();

/// Every page from the newest back, joined oldest first.
Future<List<Map<String, dynamic>>> _readAll(
  SampleRuntime runtime,
  String machineId,
  String agentId, {
  required int limit,
  void Function(Map<String, dynamic> page)? onPage,
}) async {
  final pages = <List<Map<String, dynamic>>>[];
  String? before;
  for (var i = 0; i < 400; i++) {
    final page = await _sessionGet(
      runtime,
      machineId,
      agentId,
      limit: limit,
      before: before,
    );
    onPage?.call(page);
    pages.insert(0, _events(page));
    if (page['hasMore'] != true) break;
    before = page['oldestCursor'] as String;
  }
  return [for (final page in pages) ...page];
}

/// [runtime]'s clock moved on by [total], a tenth of a second at a time.
Future<void> _settle(WidgetTester tester, Duration total) async {
  const step = Duration(milliseconds: 100);
  for (var spent = Duration.zero; spent < total; spent += step) {
    await tester.pump(step);
  }
}

/// docs-site's chat, opened as the chat page opens it.
ChatConversation _openDocsSite(SampleRuntime runtime) => runtime
    .notifier
    .chatConversations
    .open('sample-laptop', 'sample-docs-site', 'session-sample-docs-site');

void main() {
  test("session_get reads each harness's turns from its script", () async {
    final runtime = SampleRuntime();
    addTearDown(runtime.dispose);
    final page = await _sessionGet(
      runtime,
      'sample-studio',
      'sample-refactor-db',
    );
    expect(
      _events(page),
      equals([
        {
          'type': 'user_message',
          'payload': {
            'content':
                'split the sessions table so tokens live in their own table',
          },
        },
        {
          'type': 'text_delta',
          'payload': {'content': startsWith("I'll split")},
        },
        {
          'type': 'tool_start',
          'payload': {
            'id': 'sample-tool-2',
            'tool': 'Read',
            'input': {'file_path': 'db/schema.sql'},
          },
        },
        {
          'type': 'tool_end',
          'payload': {'id': 'sample-tool-2', 'isError': false},
        },
        {
          'type': 'tool_start',
          'payload': {
            'id': 'sample-tool-3',
            'tool': 'Write',
            'input': {'file_path': 'db/migrations/0042_split_sessions.sql'},
          },
        },
        {
          'type': 'tool_end',
          'payload': {'id': 'sample-tool-3', 'isError': false},
        },
        {
          'type': 'text_delta',
          'payload': {'content': startsWith('The migration is written')},
        },
      ]),
    );
    expect(page['hasMore'], isFalse);

    final firsts = {
      (
        'sample-studio',
        'sample-fix-login',
      ): 'sessions log users out after exactly an hour — fix it and add a test',
      ('sample-studio', 'sample-api-tests'):
          'run the API tests and fix anything flaky',
      ('sample-laptop', 'sample-docs-site'):
          'add a dark-mode toggle to the docs header',
      ('sample-laptop', 'sample-mobile-ui'):
          'make the Find list show the machine name under each harness',
    };
    for (final MapEntry(key: (machineId, agentId), value: first)
        in firsts.entries) {
      final events = _events(await _sessionGet(runtime, machineId, agentId));
      expect(events.first, {
        'type': 'user_message',
        'payload': {'content': first},
      }, reason: agentId);
    }

    final apiTests = _events(
      await _sessionGet(runtime, 'sample-studio', 'sample-api-tests'),
    );
    final edit = apiTests.firstWhere(
      (event) =>
          event['type'] == 'tool_start' && event['payload']['tool'] == 'Edit',
    );
    // The file its script edits, read from the script: the sample's own made-up path, no file of this repository.
    final script = sampleSeeds(DateTime(2026))
        .singleWhere((seed) => seed.agent['id'] == 'sample-api-tests');
    expect(
      (edit['payload']['input'] as Map)['file_path'],
      script.transcript.whereType<DiffEntry>().single.file,
    );
  });

  test('pages are whole entries, read back by their cursor', () async {
    final runtime = SampleRuntime();
    addTearDown(runtime.dispose);
    final newest = await _sessionGet(
      runtime,
      'sample-studio',
      'sample-refactor-db',
      limit: 3,
    );
    expect(newest['hasMore'], isTrue);

    final pages = <Map<String, dynamic>>[];
    final joined = await _readAll(
      runtime,
      'sample-studio',
      'sample-refactor-db',
      limit: 3,
      onPage: pages.add,
    );
    for (final page in pages) {
      final events = _events(page);
      expect(events.length, lessThanOrEqualTo(3));
      final started = {
        for (final event in events)
          if (event['type'] == 'tool_start') event['payload']['id'],
      };
      final ended = {
        for (final event in events)
          if (event['type'] == 'tool_end') event['payload']['id'],
      };
      expect(started, ended);
    }
    final whole = await _sessionGet(
      runtime,
      'sample-studio',
      'sample-refactor-db',
      limit: 80,
    );
    expect(joined, equals(_events(whole)));
  });

  testWidgets('ids and cursors stay as the transcript trims', (tester) async {
    final runtime = SampleRuntime();
    final harness = runtime.harnessOf('sample-laptop', 'sample-docs-site')!;
    for (var i = 0; i < 25; i++) {
      harness.submit('show the diff');
    }

    // A tool from late in the run, read before the front drops off.
    for (var i = 0; i < 2000 && harness.transcript.length < 110; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(harness.firstNumber, 0);
    final before = _events(
      await _sessionGet(runtime, 'sample-laptop', 'sample-docs-site'),
    );
    final tool = before.lastWhere((event) => event['type'] == 'tool_start');

    for (var i = 0; i < 2000 && harness.firstNumber == 0; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(harness.firstNumber, greaterThan(0));

    final pages = <Map<String, dynamic>>[];
    final after = await _readAll(
      runtime,
      'sample-laptop',
      'sample-docs-site',
      limit: 80,
      onPage: pages.add,
    );
    final same = after.where(
      (event) =>
          event['type'] == 'tool_start' &&
          event['payload']['id'] == tool['payload']['id'],
    );
    expect(same, hasLength(1));
    expect(same.single, equals(tool));
    final ids = [
      for (final event in after)
        if (event['type'] == 'tool_start') event['payload']['id'],
    ];
    expect(ids.toSet(), hasLength(ids.length));
    expect(
      int.parse(pages.last['oldestCursor'] as String),
      greaterThanOrEqualTo(harness.firstNumber),
    );

    runtime.dispose();
    await tester.pump();
  });

  test('a session no harness has is refused', () async {
    final runtime = SampleRuntime();
    addTearDown(runtime.dispose);
    await expectLater(
      runtime
          .connectionFor('sample-studio')
          .request('session_get', payload: {'sessionId': 'session-nobody'}),
      throwsA(
        isA<WsRequestFailure>().having(
          (failure) => failure.code,
          'code',
          'SESSION_NOT_FOUND',
        ),
      ),
    );
  });

  testWidgets('what a harness does is told to its open chat as it plays', (
    tester,
  ) async {
    final runtime = SampleRuntime();
    final chat = _openDocsSite(runtime);
    for (var i = 0; i < 20 && chat.load != ChatLoad.loaded; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    expect(chat.load, ChatLoad.loaded);

    runtime
        .harnessOf('sample-laptop', 'sample-docs-site')!
        .submit('show the diff');
    await _settle(tester, const Duration(seconds: 8));

    final asked = chat.items.lastIndexWhere(
      (item) => item.role == ChatRole.user && item.text == 'show the diff',
    );
    expect(asked, greaterThanOrEqualTo(0), reason: 'the ask is told');
    final told = chat.items.skip(asked + 1).toList();
    expect(told, hasLength(4));
    expect(told[0].role, ChatRole.assistant);
    expect(told[0].text, 'Here is what changed.');
    expect(told[1].tool, 'Bash');
    expect(told[1].text, contains('git diff --stat'));
    expect(told[2].tool, 'Edit');
    expect(told[3].role, ChatRole.assistant);
    expect(told[3].text, startsWith('That is the whole diff'));

    runtime.dispose();
    await tester.pump();
  });

  // The page is read on a later microtask, so an entry appended before it is both in the page and
  // told live: it shows once, and what is told after the page shows too.
  testWidgets('an entry appended while the first page is read shows once', (
    tester,
  ) async {
    final runtime = SampleRuntime();
    final chat = _openDocsSite(runtime);
    runtime
        .harnessOf('sample-laptop', 'sample-docs-site')!
        .submit('show the diff');
    await _settle(tester, const Duration(seconds: 8));

    expect(chat.load, ChatLoad.loaded);
    expect(
      chat.items.where(
        (item) => item.role == ChatRole.user && item.text == 'show the diff',
      ),
      hasLength(1),
    );
    expect(
      chat.items.where(
        (item) =>
            item.role == ChatRole.assistant &&
            item.text.startsWith('That is the whole diff'),
      ),
      hasLength(1),
    );

    runtime.dispose();
    await tester.pump();
  });
}
