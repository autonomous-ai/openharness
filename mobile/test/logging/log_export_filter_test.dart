// What may leave a person's phone in Export logs (#6301). Each line is written by the app's own log, from the error
// classes and frames it logs, and `zorblat` is planted wherever a person's text can be: no output may hold it.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/error_burst_filter.dart';
import 'package:harness_mobile/logging/http_log.dart';
import 'package:harness_mobile/logging/log_export_filter.dart';
import 'package:harness_mobile/logging/log_file.dart';
import 'package:harness_mobile/logging/startup_trace.dart';
import 'package:harness_mobile/ws/ws_conn.dart';
import 'package:web_socket_channel/io.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

const _id = '0f8fad5b-d9cb-469f-a165-70867728950e';
const _machine = '9b2d6c1e4f7a4b0c8d3e5f6a7b8c9d0e';
const _at = '[2026-12-27 10:00:00]';

/// Every place a person's text was planted as.
const _planted = [
  'zorblat',
  '/Users/zorblat/work',
  'Q4 zorblat.xlsx',
  'zorblat@example.com',
  'zorblat did not reach zorblat',
];

/// The day file's lines, as [write] made the app log write them.
Future<List<String>> _written(
  FutureOr<void> Function(AppLog log) write, {
  DateTime Function()? clock,
}) async {
  final dir = Directory.systemTemp.createTempSync('log_export_filter_test');
  final now = clock ?? () => DateTime(2026, 12, 27, 10);
  final file = DailyLogFile(dir, 'app', clock: now);
  final before = appLog;
  appLog = FileAppLog(
    file,
    clock: now,
    burst: ErrorBurstFilter(clock: now),
  );
  try {
    await write(appLog);
    return file.currentFile.readAsStringSync().trimRight().split('\n');
  } finally {
    appLog = before;
    dir.deleteSync(recursive: true);
  }
}

List<String> _filtered(List<String> lines, [LogExportFilter? filter]) {
  final by = filter ?? LogExportFilter();
  final out = [for (final line in lines) ?by.line(line)];
  expect(out.join('\n').toLowerCase(), isNot(contains('zorblat')));
  return out;
}

Future<List<String>> _exported(
  FutureOr<void> Function(AppLog log) write, [
  LogExportFilter? filter,
]) async => _filtered(await _written(write), filter);

/// The message of the one line [write] leaves in the export, after its time, level and tag.
Future<String> _message(FutureOr<void> Function(AppLog log) write) async {
  final line = (await _exported(write)).single;
  expect(line, startsWith('$_at '));
  return line.substring(_at.length + 1 + 6 + 8);
}

DioException _connectionError(RequestOptions request) {
  const refused = SocketException(
    'Connection refused',
    osError: OSError('Connection refused', 61),
    port: 443,
  );
  return DioException.connectionError(
    requestOptions: request,
    reason: refused.message,
    error: refused,
  );
}

/// Answers every request with [status], or [refuses] the connection.
class _Answers implements HttpClientAdapter {
  _Answers({this.status = 200, this.refuses = false});

  final int status;
  final bool refuses;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async => refuses
      ? throw _connectionError(options)
      : ResponseBody.fromString('{}', status);

  @override
  void close({bool force = false}) {}
}

Dio _api(HttpClientAdapter adapter) => attachHttpLog(
  Dio(
    BaseOptions(
      baseUrl: 'https://api.zorblat.example',
      validateStatus: (_) => true,
    ),
  ),
)..httpClientAdapter = adapter;

void main() {
  final request = RequestOptions(path: 'https://zorblat.example/zorblat');

  group('a failed take, a dropped connection and a 503 can still be explained', () {
    test('the take', () async {
      const measures =
          'stream open=212 first=640 final=- partials=3 end=stop take=4210ms lost=1';
      final out = await _exported((log) {
        log.info('voice', measures);
        log.warn(
          'voice',
          'stt[vi] failed',
          error: DioException.receiveTimeout(
            timeout: const Duration(seconds: 20),
            requestOptions: request,
          ),
        );
        log.warn('voice', 'retry failed', error: _connectionError(request));
      });

      expect(out[0], '$_at INFO  voice   $measures');
      expect(out[1], startsWith('$_at WARN  voice   stt[vi] failed  err='));
      expect(out[1], contains('DioException [receive timeout]: '));
      expect(
        out[1],
        contains('took longer than 0:00:20.000000 to receive data'),
      );
      expect(out[2], startsWith('$_at WARN  voice   retry failed  err='));
      expect(out[2], contains('DioException [connection error]: '));
      expect(
        out[2],
        contains(' SocketException: Connection refused (OS Error: '),
      );
      expect(out[2], contains('errno = 61'));
      expect(out, hasLength(3));
    });

    test('the take of a day written before a record was one line', () {
      final out = _filtered([
        '$_at WARN  voice   retry failed  err=DioException [connection error]: zorblat',
        'Error: SocketException: Connection refused (OS Error: Connection refused, errno = 61), address = zorblat',
      ]);
      expect(out[1], startsWith('Error: SocketException: Connection refused'));
      expect(out[1], contains('errno = 61'));
    });

    test('the 503, and a request that never landed', () async {
      final out = await _exported((_) async {
        await _api(_Answers(status: 503))
            .post<Object?>('/api/voice/stt?lang=zorblat');
        await _api(_Answers(refuses: true))
            .get<Object?>('/api/machines/$_id')
            .then((_) {}, onError: (_) {});
      });

      expect(
        out[0],
        matches(
          RegExp(
            r'^\[[^\]]+\] WARN  api     POST /api/voice/stt → 503 \(\d+ms\)$',
          ),
        ),
      );
      expect(out[1], contains(' api     GET /api/machines/$_id → failed ('));
      expect(
        out[1],
        contains('  err=The connection errored: Connection refused'),
      );
    });

    test('the connection, refused by the relay and by the network', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) {
        request.response.statusCode = 503;
        unawaited(request.response.close());
      });
      Object? refused;
      try {
        await IOWebSocketChannel.connect(
          'ws://127.0.0.1:${server.port}/zorblat',
        ).ready;
      } catch (error) {
        refused = error;
      }
      await server.close(force: true);
      expect(refused, isA<WebSocketChannelException>());

      final out = await _exported((log) {
        log.warn('ws', 'dial failed $_id', error: refused);
        log.warn(
          'ws',
          'dial failed $_id',
          error: WebSocketChannelException.from(
            const SocketException(
              'Failed host lookup: \'relay.zorblat.example\'',
              osError: OSError(
                'nodename nor servname provided, or not known',
                8,
              ),
            ),
          ),
        );
      });

      expect(
        out[0],
        startsWith(
          '$_at WARN  ws      dial failed $_id  '
          'err=WebSocketChannelException: WebSocketException: ',
        ),
      );
      // The status itself is masked before it reaches the disk: `maskLogText` reads `code: 503` as a sign-in's code.
      expect(
        out[0],
        endsWith('was not upgraded to websocket, HTTP status code: <redacted>'),
      );
      expect(
        out[1],
        contains(
          'WebSocketChannelException: SocketException: Failed host lookup',
        ),
      );
      expect(out[1], contains('errno = 8'));
      expect(out[1], isNot(contains('example')));
    });
  });

  test('every error keeps its type and numbers', () async {
    final kinds = {
      DioExceptionType.connectionTimeout: 'connection timeout',
      DioExceptionType.sendTimeout: 'send timeout',
      DioExceptionType.receiveTimeout: 'receive timeout',
      DioExceptionType.transformTimeout: 'transform timeout',
      DioExceptionType.badCertificate: 'bad certificate',
      DioExceptionType.badResponse: 'bad response',
      DioExceptionType.cancel: 'request cancelled',
      DioExceptionType.connectionError: 'connection error',
      DioExceptionType.unknown: 'unknown',
    };
    expect(kinds.keys, unorderedEquals(DioExceptionType.values));

    Object thrown(void Function(dynamic value) run, Object value) {
      try {
        run(value);
      } catch (error) {
        return error;
      }
      return fail('nothing thrown');
    }

    final errors = <(Object, List<String>)>[
      for (final MapEntry(key: type, value: kind) in kinds.entries)
        (
          DioException(
            requestOptions: request,
            type: type,
            message: 'zorblat of ACME at /Users/zorblat/work',
          ),
          ['DioException [$kind]'],
        ),
      (
        DioException.badResponse(
          statusCode: 503,
          requestOptions: request,
          response: Response(requestOptions: request),
        ),
        ['DioException [bad response]', 'status code of 503'],
      ),
      (
        const SocketException(
          'zorblat refused',
          osError: OSError('zorblat', 61),
          port: 443,
        ),
        ['SocketException: ', 'errno = 61'],
      ),
      (
        WebSocketChannelException('zorblat at wss://zorblat.example/a?b=c'),
        ['WebSocketChannelException'],
      ),
      (
        TimeoutException('zorblat', const Duration(seconds: 15)),
        ['TimeoutException after 0:00:15.000000'],
      ),
      (
        TimeoutException('Future not completed', const Duration(seconds: 5)),
        ['TimeoutException after 0:00:05.000000: Future not completed'],
      ),
      (
        const WsRequestFailure(
          responseType: 'agent_create_result',
          code: 'SPAWN_FAILED',
          detail: 'no such folder /Users/zorblat/work, zorblat@example.com',
        ),
        ['agent_create_result: SPAWN_FAILED'],
      ),
      (
        const WsRequestFailure(
          responseType: 'agent_create_result',
          code: 'zorblat is not here',
        ),
        ['<…>'],
      ),
      (
        const WsRequestTimeout('agents_list'),
        ['WS request timed out: agents_list'],
      ),
      (
        const FormatException('zorblat status code of 200', 'zorblat', 3),
        ['FormatException'],
      ),
      (
        PlatformException(
          code: '-34018',
          message: 'zorblat',
          details: '/Users/zorblat/work',
        ),
        ['PlatformException(-34018'],
      ),
      (
        PlatformException(code: 'sign_in_failed', message: 'zorblat'),
        ['PlatformException(sign_in_failed'],
      ),
      (
        thrown((value) => value as String, 1),
        ["type 'int' is not a subtype of type 'String'"],
      ),
      (
        thrown((value) => value as Map<String, dynamic>?, 'zorblat'),
        ["type 'String' is not a subtype of type 'Map<String, dynamic>?'"],
      ),
      (
        thrown((value) => value as List<Object?>?, jsonDecode('{"zorblat":1}')),
        [
          "type '_Map<String, dynamic>' is not a subtype of type 'List<Object?>?'",
        ],
      ),
      (
        thrown((value) => value[5], const ['zorblat', 'zorblat']),
        ['RangeError (', 'Not in inclusive range 0..1: 5'],
      ),
      (
        RangeError.index(3, const ['zorblat'], 'zorblat'),
        ['RangeError (', 'index should be less than 1: 3'],
      ),
      (
        thrown((value) => value.add('zorblat'), const <String>[]),
        ['Unsupported operation: <…>'],
      ),
      (ArgumentError('zorblat'), ['Invalid argument(s): <…>']),
      (ArgumentError.value('zorblat', 'zorblat'), ['Invalid argument (<…>']),
      (AssertionError('zorblat'), ['Assertion failed: <…>']),
      (const StackOverflowError(), ['Stack Overflow']),
      (const OutOfMemoryError(), ['Out of Memory']),
      (FlutterError('zorblat was not laid out\nzorblat'), ['<…>']),
      (
        "'package:flutter/src/widgets/framework.dart': Failed assertion: "
            "line 4321 pos 12: 'zorblat != null': is not true.",
        [
          "'package:flutter/src/widgets/framework.dart': "
              'Failed assertion: line 4321 pos 12',
        ],
      ),
      (StateError('zorblat'), ['Bad state: <…>']),
      (StateError('No element'), ['Bad state: No element']),
      for (final text in [
        'E2EE session is not ready for agents_list',
        'WS transport is not connected',
      ])
        (StateError(text), ['Bad state: $text']),
      ('Request failed (502)', ['Request failed (502)']),
      // `VoiceUploadSlowException` (#6297).
      ('the upload ran out of time', ['err=the upload ran out of time']),
      ('The wizard of zorblat said no', ['<…>']),
      ('unknown', ['unknown']),
    ];
    for (final (error, kept) in errors) {
      final out = await _exported(
        (log) => log.failure('flutter', 'uncaught', error: error),
      );
      expect(out, isNotEmpty, reason: '$error');
      expect(
        out.first,
        startsWith('$_at ERROR flutter uncaught  err='),
        reason: '$error',
      );
      for (final text in kept) {
        expect(out.first, contains(text), reason: '$error');
      }
      expect(out.first, isNot(contains('ACME')), reason: '$error');
    }
  });

  test('an error keeps no text a person wrote around what is known', () {
    expect(errorForExport('zorblat'), '<…>');
    expect(errorForExport('Việt Nam'), '<…>');
    expect(
      errorForExport('Zorblat: Connection refused'),
      '<…> Connection refused',
    );
    expect(
      errorForExport('FormatException: a (at character 3)'),
      'FormatException',
    );
    expect(
      errorForExport(
        "SocketException: Failed host lookup: 'a.b' (OS Error: x y, errno = 8)",
      ),
      'SocketException: Failed host lookup: <…> OS Error: <…> errno = 8)',
    );
    // A folder and a project can be named as a code is: only where an error prints one.
    expect(errorForExport('could not open MY_PROJECT'), '<…>');
    expect(errorForExport('DioException [zorblat]: x'), '<…>');
  });

  test('the count of identical copies stays', () async {
    var now = DateTime(2026, 12, 27, 10);
    final lines = await _written(clock: () => now, (log) {
      for (var i = 0; i < 4; i++) {
        if (i == 3) now = now.add(const Duration(seconds: 31));
        log.failure('async', 'uncaught', error: StateError('zorblat'));
      }
    });

    final out = _filtered(lines);
    expect(out, hasLength(2));
    expect(
      out.last,
      endsWith('Bad state: <…>  [+2 identical since the last copy]'),
    );
  });

  group('a frame keeps ids, known words and codes', () {
    Future<String> frame(String type, Map<String, dynamic> payload) => _message(
      (log) => log.debug('ws', '↓ $type ${WsConn.summaryOf(type, payload)}'),
    );
    Future<String> answer(String type, Map<String, dynamic> payload) =>
        _message(
          (log) => log.debug('ws', '← $type ${WsConn.answerOf(type, payload)}'),
        );

    test('an agent of the person', () async {
      expect(
        await frame('agent_synced', {
          'agent': {
            'id': _id,
            'name': 'zorblat',
            'status': 'running',
            'launch': {'state': 'ready'},
            'terminal': {'available': true},
          },
        }),
        '↓ agent_synced {id: $_id, status: running, launch: ready, terminal: true}',
      );
      expect(
        await answer('agent_create', {
          'requestId': _id,
          'machineId': 'dsk_$_machine',
          'agent': {
            'id': _id,
            'name': 'zorblat',
            'cwd': '/Users/zorblat/work',
            'model': 'zorblat',
            'engine': 'claude',
            'status': 'zorblat',
          },
        }),
        '← agent_create {requestId: $_id, machineId: dsk_$_machine, '
        'id: $_id, engine: claude, status: <…>}',
      );
    });

    test('an error is its code, never its words', () async {
      expect(
        await answer('agent_create', {
          'error': 'SPAWN_FAILED',
          'detail': 'zorblat',
          'reason': 'zorblat',
        }),
        '← agent_create {error: SPAWN_FAILED, reason: <…>}',
      );
      expect(
        await frame('agent_error', {'error': 'zorblat'}),
        '↓ agent_error {error: <…>}',
      );
      expect(
        await frame('agent_error', {'error': 'UNSUPPORTED'}),
        '↓ agent_error {error: UNSUPPORTED}',
      );
    });

    test('a value that reads as a field is checked as one', () async {
      expect(
        await frame('agent_updated', {
          'name': 'x, status: zorblat',
          'title': 'y, zorblat: z}',
          'id': _id,
        }),
        '↓ agent_updated {status: <…>, id: $_id}',
      );
    });

    test('an id a phone or a computer makes stays', () async {
      for (final id in [
        _id,
        _machine,
        // This phone's requests (`WsConn._newRequestId`).
        'dsk_$_machine',
        // The computer's questions and dialogs (cli/src/lib/questionController.ts), and a cloud agent and its question
        // (cli/src/cloud/service.ts).
        'q_0f8fad5b',
        'd_0f8fad5b',
        'qu_0f8fad5b',
        'cloud_0f8fad5bd9cb469f',
        'cloud_q_0f8fad5bd9cb',
        null,
      ]) {
        expect(
          await frame('commander_question', {'agentId': id, 'requestId': id}),
          '↓ commander_question {agentId: $id, requestId: $id}',
        );
        expect(
          await frame('agent_updated', {'id': id, 'machineId': id}),
          '↓ agent_updated {id: $id, machineId: $id}',
        );
      }
    });

    test('an id is never a number or a word', () async {
      for (final id in [
        4155550123,
        41555501,
        '41555501',
        -7,
        1.5,
        '4' * 32,
        'SOME_NAME',
        'running',
        'claude',
        'q_zorblat',
      ]) {
        expect(
          await frame('agent_updated', {'id': id, 'machineId': id}),
          '↓ agent_updated {id: <…>, machineId: <…>}',
        );
      }
      expect(
        await frame('agent_updated', {'name': 'x, id: 4155550123', 'id': _id}),
        '↓ agent_updated {id: <…>, id: $_id}',
      );
      expect(
        await frame('accounts_remove', {'id': 'zorblat'}),
        '↓ accounts_remove {id: <redacted>}',
      );
      // A number stays one where a state or a code is said.
      expect(
        await frame('agent_updated', {'status': 503}),
        '↓ agent_updated {status: 503}',
      );
    });

    test('a value with a line break takes nothing below it along', () async {
      final filter = LogExportFilter();
      final out = await _exported((log) {
        log.debug(
          'ws',
          '↓ agent_updated ${WsConn.summaryOf('agent_updated', {'id': _id, 'name': 'x\nzorblat\n    #0      zorblat (package:zorblat/a.dart:1:2)'})}',
        );
      }, filter);
      expect(out, ['$_at DEBUG ws      ↓ agent_updated {id: $_id}']);
      expect(filter.errorTextLines, 0);
    });

    test('what is no frame of ours is blanked', () async {
      expect(
        await _message((log) => log.debug('ws', '↓ zorblat it {id: 1}')),
        '↓ <…>',
      );
      expect(await _message((log) => log.debug('ws', '↓ Zorblat')), '↓ <…>');
      expect(
        await _message((log) => log.debug('ws', '→ machine_select $_machine')),
        '→ machine_select $_machine',
      );
    });

    test('a failed answer keeps its code', () async {
      expect(
        await _message(
          (log) => log.warn(
            'ws',
            '← agent_create failed',
            error: const WsRequestFailure(
              responseType: 'agent_create_result',
              code: 'AGENT_BUSY',
            ),
          ),
        ),
        '← agent_create failed  err=agent_create_result: AGENT_BUSY',
      );
    });
  });

  group("a person's text goes from each line that carries it", () {
    for (final text in _planted) {
      test(text, () async {
        Future<String> info(String tag, String message) =>
            _message((log) => log.info(tag, message));

        expect(
          await info('attach', '$text did not reach $_id'),
          '<…> did not reach $_id',
        );
        expect(
          await info('store', '$text.json not written · PathAccessException'),
          '<…>.json not written · PathAccessException',
        );
        expect(
          await info('agents', 'change agent 0f8fad5b: stopped: $text'),
          'change agent 0f8fad5b: stopped: <…>',
        );
        expect(
          await info(
            'agents',
            'change agent 0f8fad5b: close reply lost (Bad state: $text: stopped: x); '
                'asking the machine whether it stopped',
          ),
          'change agent 0f8fad5b: close reply lost (Bad state: <…>); '
          'asking the machine whether it stopped',
        );
        expect(
          await info('agents', 'change agent 0f8fad5b: close refused ($text)'),
          'change agent 0f8fad5b: close refused (<…>)',
        );
        expect(
          await info('chat', 'an answer is shown plain: RangeError at $text'),
          'an answer is shown plain: <…>',
        );
        expect(
          await info('swarm', 'leftovers not all removed: $text'),
          'leftovers not all removed: <…>',
        );
        expect(
          await info(
            'ws',
            'replacing connection $_id (was cloud:wss://$text:prod, now cloud:wss://$text:prod)',
          ),
          'replacing connection $_id (was <…>',
        );
        expect(
          await info('ws', 'machine_select refused for $_id: $text'),
          'machine_select refused for $_id: <…>',
        );
        expect(
          await info('desk', 'first read failed: Bad state: $text'),
          'first read failed: Bad state: <…>',
        );
        expect(
          await info('desk', 'write failed (3 ops, retry in 4s): $text'),
          'write failed (3 ops, retry in 4s): <…>',
        );
        expect(
          await info('pair', 'pairing by code with $_id threw: $text'),
          'pairing by code with $_id threw: <…>',
        );
        expect(
          await info('pair', 'pairing by code failed: $text'),
          'pairing by code failed: <…>',
        );
        expect(await info('sign-in', 'claude · $text'), 'claude · <…>');
        expect(
          await info(
            'p2p',
            'gave up · reason=$text after=9ms — terminals stay on the ws relay · machine=0f8fad5b',
          ),
          'gave up · reason=<…> · machine=0f8fad5b',
        );
        expect(
          await info(
            'p2p',
            'upgrade failed · attempt=2 +9ms reason=$text · machine=0f8fad5b',
          ),
          'upgrade failed · attempt=2 +9ms reason=<…> · machine=0f8fad5b',
        );
      });
    }

    test('as the type of a large frame or a late one', () async {
      Future<String> large(String type) => _message(
        (log) => log.info(
          'ws',
          'large frame · 70KB $type · decoded off-thread in 12ms, handled in 15ms · 0f8fad5b',
        ),
      );
      Future<String> late(String type, String numbers) => _message(
        (log) => log.info(
          'p2p',
          'late relay frame · stream=0f8fad5b ${jsonEncode(type)} $numbers · kept on p2p · machine=0f8fad5b',
        ),
      );

      expect(
        await large('agents_list_result'),
        'large frame · 70KB agents_list_result · decoded off-thread in 12ms, handled in 15ms · 0f8fad5b',
      );
      expect(
        await late('terminal_ready', 'n=4 < 9'),
        'late relay frame · stream=0f8fad5b "terminal_ready" n=4 < 9 · kept on p2p · machine=0f8fad5b',
      );
      for (final type in [
        // The first is one word, as a type is.
        ..._planted.skip(1),
        'Zorblat',
        'zorblat-q4',
        '?',
        '',
        'zorblat · decoded off-thread in 1ms, handled in 1ms · 0f8fad5b',
        'zorblat" n=1 · kept on p2p · machine=0f8fad5b',
        'zorblat${'a' * 64}',
      ]) {
        expect(
          await large(type),
          'large frame · 70KB <…> · decoded off-thread in 12ms, handled in 15ms · 0f8fad5b',
          reason: type,
        );
        expect(
          await late(type, 'n=null'),
          'late relay frame · stream=0f8fad5b <…> n=null · kept on p2p · machine=0f8fad5b',
          reason: type,
        );
      }
    });

    test('in a path', () async {
      Future<String> api(String line) =>
          _message((log) => log.warn('api', line));

      expect(
        await api(
          'GET https://a.example/api/machines/$_machine/Zorblat?q=zorblat → 404 (9ms)',
        ),
        'GET /api/machines/$_machine/<…> → 404 (9ms)',
      );
      expect(
        await api(
          'GET https://a.example/api/zorblat%40example.com#zorblat → null',
        ),
        'GET /api/<…> → null',
      );
      expect(await api('zorblat → 200'), '<…>');
    });

    test('over a line break in its own name', () async {
      for (final name in [
        'zorblat',
        'waiting on zorblat',
        'a did not reach zorblat',
        'a did not reach zorblat-report',
        'zorblat  err=zorblat',
      ]) {
        final out = await _exported(
          (log) => log.warn('attach', '$name\nx did not reach $_id'),
        );
        expect(out.single, contains('attach  <…>'));
      }
      final failed = await _exported(
        (log) => log.warn('desk', 'read failed: zorblat\nzorblat'),
      );
      expect(failed.single, endsWith('read failed: <…>'));
    });
  });

  test("the app's own lines pass as they are", () async {
    final lines = await _written((log) {
      log.info('voice', 'take: 4210ms 134764B peak=0.41');
      log.info('p2p', 'connected · via=direct setup=412ms · machine=0f8fad5b');
      log.info(
        'p2p',
        'demoted · reason=quiet_link streams=2 · machine=0f8fad5b',
      );
      log.info(
        'p2p',
        'gave up · reason=ice_failed after=9000ms — terminals stay on the ws relay · machine=0f8fad5b',
      );
      log.info(
        'p2p',
        'renew failed · attempt=1 +9ms reason=peer_aborted · machine=0f8fad5b',
      );
      log.info('p2p', 'demoted · reason=closed streams=1 · machine=0f8fad5b');
      StartupTrace.mark('launch: dialling 0f8fad5b from the launch hint');
      log.info(
        'share',
        'window: owner away (OWNER_OFFLINE); asking again in 4s',
      );
      log.debug('notify', 'done · 0f8fad5b · away · marked');
      log.info('attach', 'waiting on $_id for 2 file(s)');
      log.info('attach', '2 file(s) in $_id; sending task');
      log.warn('attach', 'terminal not back in 6s — take kept');
      log.info(
        'agents',
        'change agent 0f8fad5b: switching from claude to codex',
      );
      log.info(
        'agents',
        'change agent 0f8fad5b: close refused (AGENT_CHANGED)',
      );
      log.warn('chat', 'an answer is shown plain: a part of it was not drawn');
      log.warn(
        'chat',
        'an answer is shown plain: _TypeError at package:flutter_markdown_plus/src/builder.dart',
      );
      log.warn(
        'swarm',
        'leftovers not all removed: PathAccessException, PlatformException',
      );
      log.info('sign-in', 'claude · finishing');
      log.info('sign-in', 'claude · page refused · host');
      log.info('sign-in', 'codex · SIGN_IN_EXPIRED');
      log.debug('sign-in', 'waiting on port 1455');
      log.warn('pair', 'pairing by code failed: CONNECTION_CLOSED:1006');
      log.info('ws', 'machine_select refused for $_id: NOT_YOUR_MACHINE');
      log.info('ws', 'refused 0f8fad5b: NO_PEER_LINK');
      log.info(
        'p2p',
        'late relay frame · stream=0f8fad5b seq=4 < 9 · kept on p2p · machine=0f8fad5b',
      );
    });
    expect(_filtered(lines), lines);
  });

  test('the tags are the ones the phone writes', () {
    final literal = RegExp(
      r"(?:\bappLog\s*\.\w+\(|\brecord\([^;]*?context:)\s*'([^']+)'",
    );
    final written = {
      for (final file in Directory('lib').listSync(recursive: true))
        if (file is File && file.path.endsWith('.dart'))
          for (final match in literal.allMatches(file.readAsStringSync()))
            match[1]!,
      // `CrashLog.record` without a context.
      'crash',
      // The page's reason for taking the terminal (`phone/terminal_page.dart`, `_sessionForInput`).
      ...{
        'voice',
        'answer',
        'chat',
        'attach',
        'permission',
        'clear',
        'image',
        'interrupt',
      },
    }..remove('type');
    expect(exportedLogTags, written);
  });

  test('an unknown tag is dropped and counted', () async {
    final filter = LogExportFilter();
    final out = await _exported((log) {
      log.info('zorblat', 'zorblat');
      log.debug('type', 't=1 ime ← zorblat');
      log.failure(
        'zorblat',
        'uncaught',
        error: 'zorblat',
        stackTrace: StackTrace.fromString(
          '#0      zorblat (package:a/b.dart:1:2)',
        ),
      );
      log.info('app', 'launched');
    }, filter);
    expect(out, ['$_at INFO  app     launched']);
    expect(filter.unknownLines, 3);
    expect(filter.errorTextLines, 1);
  });

  test('lines with no time stay only as stack frames', () async {
    const stack =
        '#0      _HomeState.build.<anonymous closure> (package:harness_mobile/phone/agent_home.dart:12:3)\n'
        '#1      new Future.delayed (dart:async/future.dart:419:7)\n'
        '#2      List.[] (dart:core-patch/growable_array.dart:264)\n'
        '<asynchronous suspension>\n'
        '#3      zorblat was here (package:a/b.dart:1:2)\n'
        '#4      a (package:/Users/zorblat/work/b.dart:1:2)\n'
        'zorblat';
    final filter = LogExportFilter();
    final out = await _exported((log) {
      log.failure(
        'async',
        'uncaught',
        error: const FormatException('Unexpected character', 'zorblat', 2),
        stackTrace: StackTrace.fromString(stack),
      );
    }, filter);
    expect(out, [
      '$_at ERROR async   uncaught  err=FormatException',
      for (final frame in stack.split('\n').take(4)) '    $frame',
    ]);
    // The three that are no frames.
    expect(filter.errorTextLines, 3);
  });

  test('a line break in a text plants no line and no frame', () async {
    for (final end in [
      '\n',
      '\r\n',
      '\r',
      '\v',
      '\f',
      '\x85',
      '\u2028',
      '\u2029',
    ]) {
      final planted =
          'x$end    #0      Zorblat.owes.me/500 (package:harness_mobile/a.dart:1)'
          '$end$_at INFO  app     zorblat';
      const real =
          '    #0      _HomeState.build (package:harness_mobile/phone/agent_home.dart:12:3)';
      final lines = await _written((log) {
        log.failure(
          'async',
          'uncaught',
          error: planted,
          stackTrace: StackTrace.fromString(real.trimLeft()),
        );
        log.failure('async', planted);
        log.warn('desk', 'read failed: $planted');
      });
      expect(lines, hasLength(4), reason: jsonEncode(end));
      // A reader sees where the break was.
      expect(lines.first, contains('  err=x ⏎     #0      Zorblat'));
      expect(_filtered([lines[0], lines[1], lines[3]]), [
        // A time is a number an error keeps.
        '$_at ERROR async   uncaught  err=<…> 10:00:00<…>',
        real,
        '$_at WARN  desk    read failed: <…> 10:00:00<…>',
      ]);
    }
  });

  test(
    'an error under dio keeps its type and errno, its text only its type',
    () async {
      final out = await _message(
        (log) => log.failure(
          'async',
          'uncaught',
          error: DioException(
            requestOptions: request,
            error: const FormatException(
              'zorblat',
              '{"zorblat": 1}\nzorblat',
              3,
            ),
          ),
        ),
      );
      expect(out, startsWith('uncaught  err=DioException [unknown]: '));
      expect(out, endsWith(' FormatException'));
    },
  );

  test(
    "a frame is kept only from Dart's, Flutter's or this app's own code",
    () {
      final kept = [
        '    #0      f (dart:async/future.dart:419:7)',
        for (final package in [
          'harness_mobile',
          'flutter',
          'dio',
          'web_socket_channel',
          'xterm',
          'flutter_riverpod',
        ])
          '    #1      f (package:$package/src/a.dart:1:2)',
      ];
      final filter = LogExportFilter();
      final head = '$_at ERROR async   uncaught';
      expect(
        _filtered([
          head,
          ...kept,
          '    #2      Zorblat.owes.me/500 (package:a/Users/zorblat/Q4.dart:1)',
          '    #3      Bob.owes.me/500 (package:flutters/a.dart:1)',
          '    #4      Bob.owes.me/500 (package:flutter)',
        ], filter),
        [head, ...kept],
      );
      expect(filter.errorTextLines, 3);
    },
  );

  test('a code masked on disk stays masked', () async {
    final lines = await _written(
      (log) => log.debug(
        'ws',
        '← engine_sign_in {id: $_id, code: 482913, state: done}',
      ),
    );
    expect(lines.single, contains('code: <redacted>'));
    expect(_filtered(lines), lines);
  });

  test('a long line of secret names ends', () async {
    const size = 100 * 1024;
    for (final text in [
      '?key' * (size ~/ 4),
      '?${'key' * (size ~/ 3)}',
      'token' * (size ~/ 5),
    ]) {
      final lines = [
        '$_at INFO  ws      woken $text',
        '$_at ERROR flutter uncaught  err=$text',
        '$_at INFO  zorblat $text',
        '$_at INFO  attach  $text did not reach $_id',
      ];
      // In an isolate, where one that hangs meets the test's own timeout.
      expect(
        await Isolate.run(() {
          final filter = LogExportFilter();
          return [for (final line in lines) filter.line(line)];
        }),
        [
          '$_at INFO  ws      <…>',
          '$_at ERROR flutter uncaught  err=<…>',
          null,
          '$_at INFO  attach  <…> did not reach $_id',
        ],
      );
    }
  });

  test('a long hostile line does not hang the filter', () {
    const size = 1 << 20;
    final hostile = [
      for (final (start, unit) in [
        ('INFO  attach  ', ' did not reach '),
        ('INFO  store   ', '.json not written · '),
        ('DEBUG ws      ↓ a ', '{id: '),
        ('DEBUG ws      ↓ a {', ', id: '),
        ('DEBUG ws      ↓ ', 'a'),
        ('WARN  api     GET ', ' → '),
        ('WARN  api     GET https://a', '/a'),
        ('ERROR flutter uncaught  err=', 'a_'),
        ('ERROR flutter uncaught  err=', 'TimeoutException after '),
        ('ERROR flutter uncaught  err=', 'package:flutter/'),
        ('ERROR flutter uncaught', '  [+'),
        ('ERROR flutter uncaught  err=', ' '),
        ('WARN  chat    an answer is shown plain: ', 'A'),
        ('INFO  p2p     gave up · reason=', 'a'),
        ('INFO  ws      woken ', '?key'),
        ('INFO  ws      large frame · 70KB ', ' · decoded off-thread in 1'),
        ('INFO  p2p     late relay frame · stream=0f8fad5b "', '" n=1'),
      ])
        '$_at $start${unit * (size ~/ unit.length)}',
      '    #0      ${'<anonymous closure>' * (size ~/ 19)}',
    ];
    final clock = Stopwatch()..start();
    final filter = LogExportFilter();
    for (final line in hostile) {
      filter.line(line);
    }
    // Seconds at most for all of them; one that goes back over itself takes hours.
    expect(clock.elapsed, lessThan(const Duration(seconds: 20)));
  });
}
