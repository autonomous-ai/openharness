// A sign-in's code, its page and redirect, and the account it signs in reach no log file on the
// phone either (#5910), whichever way a line carries them: a frame, a line a caller formats, the
// shape of a token. The same cases as the Desktop's test/log_mask_test.dart.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/crash_log.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/install.dart' show kAppLogBatch;
import 'package:harness_mobile/logging/log_file.dart';
import 'package:harness_mobile/logging/redact.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

// Made up. Each is split so no line of source holds a whole token.
const _code =
    'Zq8vR2xK9mP4tL7wB3nY'
    'e7Uk2Wq9F1hJ5gD0sAc6'; // 40, random
const _state =
    'pQ3sT8vW1xZ5bN7mK2cR'
    '9dF4gH6jL0aEu8Yt';
const _userCode = 'WXYZ-K7QP';
const _accountId = 'acct-7f3k9q';
const _page = 'https://sign-in.example/authorize';

void main() {
  late Directory dir;
  late DailyLogFile file;

  setUp(() {
    dir = Directory.systemTemp.createTempSync('harness-log-mask-');
    file = DailyLogFile(dir, 'app', clock: () => DateTime(2026, 12, 22, 10));
  });
  tearDown(() => dir.deleteSync(recursive: true));

  test('a sign-in through the app log leaves no secret in the file', () {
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

    // The lines WsConn writes for an engine_sign_in and an accounts_add.
    final sent = [
      {'operationId': 'op-1', 'account': _accountId, 'code': _code},
      {
        'operationId': 'op-1',
        'callback': 'http://localhost:54545/callback?code=$_code&state=$_state',
      },
    ];
    for (final payload in sent) {
      appLog.debug(
        'ws',
        '→ engine_sign_in ${WsConn.summaryOf('engine_sign_in', payload)}',
      );
    }
    final reply = {
      'state': 'page',
      'url': '$_page?state=$_state&redirect_uri=http://localhost:54545/cb',
      'codeUrl': '$_page?code=true&state=$_state',
      'userCode': _userCode,
    };
    appLog.debug('ws', '← engine_sign_in ${summariseForLog(reply)}');
    appLog.debug(
      'ws',
      '← accounts_add ${summariseForLog({
        'account': {'engine': 'claude', 'id': _accountId},
      })}',
    );
    // A caller that formats what it holds into its own line.
    appLog.info('sign-in', 'claude · pasted code=$_code#$_state');
    daily.flush();

    final text = daily.currentFile.readAsStringSync();
    for (final secret in [_code, _state, _userCode, _accountId, _page]) {
      expect(text, isNot(contains(secret)), reason: secret);
    }
    // What happened is still there.
    expect(text, contains('← accounts_add {account: <redacted>}'));
    expect(text, contains('pasted code=<redacted>'));
  });

  test('a sign-in\'s values are redacted in a frame at any depth', () {
    expect(
      redactValue({
        'code': 'K7QX9M2P',
        'reply': {
          'callback': 'http://localhost:54545/callback',
          'url': 'https://sign-in.example/authorize',
          'state': 'page',
          'account': {'engine': 'claude', 'id': 'acct-7f3k9q'},
          'userCode': 'WXYZ-K7QP',
          'codeUrl': 'https://sign-in.example/code',
        },
      }),
      '{code: <redacted>, reply: {callback: <redacted>, url: <redacted>, '
      'state: <redacted>, account: <redacted>, userCode: <redacted>, '
      'codeUrl: <redacted>}}',
    );
  });

  test('a Harness error code under code is shown in a frame', () {
    expect(
      redactValue({
        'code': 'NOT_FOUND',
        'failure': {'code': 'TERMINAL_OPEN_FAILED', 'detail': 'no pane'},
        'userCode': 'NOT_FOUND',
        'state': 'TERMINAL_OPEN_FAILED',
      }),
      '{code: NOT_FOUND, failure: {code: TERMINAL_OPEN_FAILED, '
      'detail: no pane}, userCode: <redacted>, state: <redacted>}',
    );
    expect(redactValue({'code': 'K7QX9M2P'}), '{code: <redacted>}');
    expect(redactValue({'code': 'not_found'}), '{code: <redacted>}');
  });

  test('a listed key\'s value is masked in each form a line holds it', () {
    file.append(
      '↓ accounts {account: {engine: claude, id: $_accountId}, '
      'state: page, kind: added}',
    );
    file.append(
      'GET http://localhost:54545/callback?code=$_code&state=$_state → 200',
    );
    file.append(
      '{"userCode":"$_userCode", "codeUrl": "$_page", "url":null, '
      '"Callback" : {"to": "x"}}',
    );
    file.append("callback = '$_page'");

    expect(
      file.currentFile.readAsStringSync(),
      '↓ accounts {account: <redacted>, state: <redacted>, kind: added}\n'
      'GET http://localhost:54545/callback?code=<redacted>&state=<redacted> '
      '→ 200\n'
      '{"userCode":"<redacted>", "codeUrl": "<redacted>", "url":<redacted>, '
      '"Callback" : <redacted>}\n'
      "callback = '<redacted>'\n",
    );
  });

  // An OAuth device sign-in names its code in snake case, and its page
  // (`verification_uri_complete`) carries it in the query, in a line with no
  // listed key before the address.
  test('an OAuth device code is masked in snake case', () {
    for (final line in [
      'Could not launch https://auth.example/device?user_code=$_userCode',
      'user_code=$_userCode',
      '{"user_code": "$_userCode", "device_code": "$_code"}',
    ]) {
      file.append(line);
    }
    expect(
      file.currentFile.readAsStringSync(),
      'Could not launch https://auth.example/device?user_code=<redacted>\n'
      'user_code=<redacted>\n'
      '{"user_code": "<redacted>", "device_code": "<redacted>"}\n',
    );
  });

  test('a listed key\'s value after an arrow is masked', () {
    file.append('code => $_userCode, state -> $_accountId');
    file.append('code=>$_userCode');
    expect(
      file.currentFile.readAsStringSync(),
      'code => <redacted>, state -> <redacted>\n'
      'code=><redacted>\n',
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
      'state=TERMINAL_STREAM_NOT_FOUND',
      'userCode: NOT_FOUND',
      'code=$_code',
      'code=NOT_FOUND#$_state',
      'code=NOT_FOUND%20x',
      'code=NOT_FOUND.',
      // A word, not a secret: a redirect's real code is random, and its state
      // is masked beside it.
      'GET /callback?code=NOT_FOUND&state=$_state',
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
      'state=<redacted>\n'
      'userCode: <redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'code=<redacted>\n'
      'GET /callback?code=NOT_FOUND&state=<redacted>\n',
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
    file.append('Bad account=$_accountId');
    expect(
      file.currentFile.readAsStringSync(),
      'sign-in · bad code: <redacted>\n'
      'Bad account=<redacted>\n',
    );
  });

  // Every line pays for the mask on the UI isolate, and an error can quote a
  // whole reply on one line: its cost is the line's length, not that length
  // for each key in it (a 400 KB line took 5 s, 2026-12-22).
  test('a long line of many keys is masked in one pass', () {
    final plain = List.filled(16000, '{"state":"ok","url":"u"}').join(',');
    final escaped = List.filled(16000, r'{\"state\":\"ok\"}').join(',');
    final watch = Stopwatch()..start();
    file.append('err=[$plain]');
    file.append('err="[$escaped]"');
    watch.stop();

    expect(file.currentFile.readAsStringSync(), isNot(contains('ok')));
    expect(watch.elapsed, lessThan(const Duration(seconds: 1)));
  });

  // The CLI's own rule (cli/src/lib/secretMask.ts, TOKENS and looksRandom), on
  // a few of its vectors (secretMask.spec.ts).
  test('a value shaped like a token is masked, as the CLI masks it', () {
    for (final line in [
      'token $_code',
      'token c7vcklr8tni2zmgho8y72dmankk2uzrqc3691014',
      'key=Zq8vR2xK9mP4tL7wB3nY6cF1hJ5gD0sA== then',
    ]) {
      file.append(line);
    }
    const kept = [
      'at 2f763076369915d929b540ab8ca302a45561769b',
      'sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      'session 3f9a1c2e-7b4d-4e11-9c0a-5d6e7f8a9b0c',
      'user 64b7f9c2e1a3d4f5b6c7d8e9',
      'createAgentSessionFromHandoffRequest',
      'handleDialNotifySecretMaskForWindows2026',
      'HARNESS_DEVICE_NOTIFY_SECRET_MASK_V2_2026',
      '2026-11-23-dial-wezterm-kitty-jump-back-design.md',
      '"integrity": "sha512-v2kDEa1m2Pq0vLMZ7xZ9cGJmXzS3hW0Hk5sJ3yQ+Kp4gN8yR7tB6a'
          'E2fU1oI9wQ0eLrTzXcVbNmA/sDfGhJkLq=="',
    ];
    for (final line in kept) {
      file.append(line);
    }

    expect(
      file.currentFile.readAsStringSync(),
      'token <redacted>\n'
      'token <redacted>\n'
      'key=<redacted> then\n'
      '${kept.join('\n')}\n',
    );
  });

  // A frame's line and each value in it are cut to a length before the file
  // masks them, and a cut through a token keeps fewer characters than the
  // token rule needs.
  test('a token a clip cuts leaves none of itself', () {
    file.append('← x ${summariseForLog({'error': '${'word ' * 20}$_code'})}');
    file.append('← x ${summariseForLog({'requestId': _code}, maxLength: 30)}');

    expect(
      file.currentFile.readAsStringSync(),
      isNot(contains(_code.substring(0, 12))),
    );
  });

  test('errors.log keeps no code either', () {
    final errors = File('${dir.path}/errors.log');
    CrashLog.testFile = errors;
    addTearDown(() => CrashLog.testFile = null);

    CrashLog.record(
      StateError('no answer at /callback?code=$_code&state=$_state'),
      StackTrace.empty,
    );

    final text = errors.readAsStringSync();
    expect(text, isNot(contains(_code)));
    expect(text, isNot(contains(_state)));
    expect(text, contains('/callback?code=<redacted>&state=<redacted>'));
  });
}
