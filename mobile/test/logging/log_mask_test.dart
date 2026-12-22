// A sign-in's code and redirect reach no log file on the phone either (#5910), whichever way a
// line carries them: a frame, a line a caller formats, a URL's query or fragment. The same cases
// as the Desktop's test/log_mask_test.dart.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/crash_log.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/install.dart' show kAppLogBatch;
import 'package:harness_mobile/logging/log_file.dart';
import 'package:harness_mobile/logging/redact.dart';

// Made up. Each is split so no line of source holds a whole token.
const _code =
    'Zq8vR2xK9mP4tL7wB3nY'
    'e7Uk2Wq9F1hJ5gD0sAc6'; // 40, random
const _state =
    'pQ3sT8vW1xZ5bN7mK2cR'
    '9dF4gH6jL0aEu8Yt';
const _userCode = 'WXYZ-K7QP';
const _accountId = 'acct-7f3k9q';

void main() {
  late Directory dir;
  late DailyLogFile file;

  setUp(() {
    dir = Directory.systemTemp.createTempSync('harness-log-mask-');
    file = DailyLogFile(dir, 'app', clock: () => DateTime(2026, 12, 22, 10));
  });
  tearDown(() => dir.deleteSync(recursive: true));

  test('a line held for a batch leaves no secret in the file', () {
    // The app log as installFileLogs makes it, its lines held for a batch.
    final daily = DailyLogFile(
      dir,
      'app',
      batch: kAppLogBatch,
      clock: () => DateTime(2026, 12, 22, 10),
    );
    final previousLog = appLog;
    appLog = FileAppLog(daily);
    addTearDown(() => appLog = previousLog);

    // A caller that formats what it holds into its own line.
    appLog.info('sign-in', 'claude · pasted code=$_code#$_state');
    appLog.debug(
      'sign-in',
      'redirect http://localhost:54545/callback?code=$_code&state=$_state',
    );
    daily.flush();

    final text = daily.currentFile.readAsStringSync();
    for (final secret in [_code, _state]) {
      expect(text, isNot(contains(secret)), reason: secret);
    }
    // What happened is still there.
    expect(text, contains('pasted code=<redacted>'));
    expect(text, contains('callback?code=<redacted>&state=<redacted>'));
  });

  // Only a sign-in's own values: a state, an address and an account are not.
  test('a sign-in\'s values are redacted in a frame at any depth', () {
    expect(
      redactValue({
        'code': 'K7QX9M2P',
        'reply': {
          'callback': 'http://localhost:54545/callback',
          'userCode': 'WXYZ-K7QP',
          'codeUrl': 'https://sign-in.example/code',
          'user_code': 'WXYZ-K7QP',
          'device_code': 'K7QX9M2P',
          'state': 'page',
          'url': 'https://sign-in.example/authorize',
          'account': {'engine': 'claude', 'id': 'acct-7f3k9q'},
        },
      }),
      '{code: <redacted>, reply: {callback: <redacted>, userCode: <redacted>, '
      'codeUrl: <redacted>, user_code: <redacted>, device_code: <redacted>, '
      'state: page, url: https://sign-in.example/authorize, '
      'account: {engine: claude, id: acct-7f3k9q}}}',
    );
  });

  test('a Harness error code under code is shown in a frame', () {
    expect(
      redactValue({
        'code': 'NOT_FOUND',
        'failure': {'code': 'TERMINAL_OPEN_FAILED', 'detail': 'no pane'},
        'userCode': 'NOT_FOUND',
        'user_code': 'TERMINAL_OPEN_FAILED',
      }),
      '{code: NOT_FOUND, failure: {code: TERMINAL_OPEN_FAILED, '
      'detail: no pane}, userCode: <redacted>, user_code: <redacted>}',
    );
    expect(redactValue({'code': 'K7QX9M2P'}), '{code: <redacted>}');
    expect(redactValue({'code': 'not_found'}), '{code: <redacted>}');
  });

  test('a sign-in key\'s value is masked in each form a line holds it', () {
    const keys = [
      'code',
      'userCode',
      'user_code',
      'device_code',
      'codeUrl',
      'callback',
    ];
    for (final key in keys) {
      final upper = key.toUpperCase();
      final forms = {
        '$key=$_userCode&next=1': '$key=<redacted>&next=1',
        '$key: $_userCode, next: 1': '$key: <redacted>, next: 1',
        '{"$key": "$_userCode", "next": 1}':
            '{"$key": "<redacted>", "next": 1}',
        '{\\"$key\\":\\"$_userCode\\"}': '{\\"$key\\":\\"<redacted>\\"}',
        '{reply: {$key: {to: $_userCode}}, next: 1}':
            '{reply: {$key: <redacted>}, next: 1}',
        '$key => $_userCode, $key->$_userCode':
            '$key => <redacted>, $key-><redacted>',
        '$upper=$_userCode': '$upper=<redacted>',
      };
      for (final MapEntry(key: line, value: masked) in forms.entries) {
        expect(maskLogText(line), masked, reason: line);
      }
    }
  });

  // Only a sign-in's own values: a state and an account are what a log is
  // read for, and so is where an address goes.
  test('a state, an account and a URL\'s host and path are kept', () {
    const line =
        'state: working, state=idle, {"state":"page"}, '
        'account: {engine: claude, id: a1}, url: https://h.example/p';
    file.append(line);
    expect(file.currentFile.readAsStringSync(), '$line\n');
  });

  // A sign-in's page and redirect carry its code and state in the query, and a
  // link its key in the fragment (`/signin#k=`).
  test('a URL under url loses its query values and fragment', () {
    file.append('url: https://h.example/p?code=$_code&state=$_state#$_state');
    file.append('{"url":"https://h.example/p?a=1&b=","to":"x"}');
    expect(
      file.currentFile.readAsStringSync(),
      'url: https://h.example/p?code=<redacted>&state=<redacted>#<redacted>\n'
      '{"url":"https://h.example/p?a=<redacted>&b=","to":"x"}\n',
    );
  });

  test('a URL in a line with no key loses its query values and fragment', () {
    for (final line in [
      'Could not launch https://auth.example/device?user_code=ABCD-12345',
      'Could not launch https://auth.example/device?client_id=app&lang=en',
      'opened https://h.example/signin#k=$_code',
      'GET http://localhost:54545/callback?$_code → 200',
      r'{\"to\":\"https://h.example/p?a=1\"}',
    ]) {
      file.append(line);
    }
    expect(
      file.currentFile.readAsStringSync(),
      'Could not launch https://auth.example/device?user_code=<redacted>\n'
      'Could not launch https://auth.example/device'
      '?client_id=<redacted>&lang=<redacted>\n'
      'opened https://h.example/signin#<redacted>\n'
      'GET http://localhost:54545/callback?<redacted> → 200\n'
      '{\\"to\\":\\"https://h.example/p?a=<redacted>\\"}\n',
    );
  });

  // Harness's own error words under `code` say why something failed (a pane's
  // Reconnect, a refused page), so a log keeps them; only the exact word, and
  // only under `code`: a device's code can look like one.
  test('a Harness error code under code is kept, and only an exact one', () {
    const kept = [
      'failed machine=m1 agent=a1 stream=s1 code=TERMINAL_STREAM_NOT_FOUND',
      '↓ terminal_error {code: NOT_FOUND, requestId: r1}',
      '{"code":"PAGE_REFUSED"}',
      '{"failure":{"code":"TERMINAL_OPEN_FAILED","detail":"x"}}',
      'CODE=NOT_FOUND',
    ];
    for (final line in [
      ...kept,
      'code=K7QX9M2P',
      'userCode: K7QX9M2P',
      'code=NOT_FOUND_X',
      'code=not_found',
      'device_code=TERMINAL_STREAM_NOT_FOUND',
      'userCode: NOT_FOUND',
      'code=$_code',
      'code=NOT_FOUND#$_state',
      'code=NOT_FOUND%20x',
      'code=NOT_FOUND.',
      // In a URL every query value is masked, a word too.
      'GET http://localhost:54545/callback?code=NOT_FOUND&state=$_state',
    ]) {
      file.append(line);
    }

    expect(
      file.currentFile.readAsStringSync(),
      '${kept.join('\n')}\n'
      'code=<redacted>\n'
      'userCode: <redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'device_code=<redacted>\n'
      'userCode: <redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'GET http://localhost:54545/callback?code=<redacted>&state=<redacted>\n',
    );
  });

  test('a name holding a listed key is not one, nor a StateError', () {
    const line =
        'errorCode: E1, accountId=a1, baseUrl: <27 chars>, accounts: [2 items] '
        'err=Bad state: no element';
    file.append(line);
    expect(file.currentFile.readAsStringSync(), '$line\n');
  });

  // Only the words Dart puts before a StateError's message: a key after any
  // other `bad ` is one.
  test('a listed key after "bad" is still one', () {
    file.append('sign-in · bad code: $_userCode');
    file.append('Bad callback=$_accountId');
    expect(
      file.currentFile.readAsStringSync(),
      'sign-in · bad code: <redacted>\n'
      'Bad callback=<redacted>\n',
    );
  });

  // Every line pays for the mask on the UI isolate, and an error can quote a
  // whole reply on one line: its cost is the line's length, not that length
  // for each key in it (a 400 KB line took 5 s, 2026-12-22).
  test('a long line of many keys is masked in one pass', () {
    final plain = List.filled(16000, '{"code":"ok","userCode":"u"}').join(',');
    final escaped = List.filled(16000, r'{\"code\":\"ok\"}').join(',');
    final watch = Stopwatch()..start();
    file.append('err=[$plain]');
    file.append('err="[$escaped]"');
    watch.stop();

    expect(file.currentFile.readAsStringSync(), isNot(contains('ok')));
    expect(watch.elapsed, lessThan(const Duration(seconds: 1)));
  });

  test('errors.log keeps no code either', () {
    final errors = File('${dir.path}/errors.log');
    CrashLog.testFile = errors;
    addTearDown(() => CrashLog.testFile = null);

    CrashLog.record(
      StateError(
        'no answer at http://localhost:54545/callback?code=$_code&state=$_state',
      ),
      StackTrace.empty,
    );

    final text = errors.readAsStringSync();
    expect(text, isNot(contains(_code)));
    expect(text, isNot(contains(_state)));
    expect(text, contains('/callback?code=<redacted>&state=<redacted>'));
  });
}
