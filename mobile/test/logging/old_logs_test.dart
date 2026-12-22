// The phone's log files written before the mask can hold a sign-in's code
// (#5910): once, the next start passes them through the same mask, in place.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/old_logs.dart';

// Made up. Each is split so no line of source holds a whole token.
const _code =
    'Zq8vR2xK9mP4tL7wB3nY'
    'e7Uk2Wq9F1hJ5gD0sAc6';
const _state =
    'pQ3sT8vW1xZ5bN7mK2cR'
    '9dF4gH6jL0aEu8Yt';
const _userCode = 'WXYZ-K7QP';

void main() {
  late Directory dir, logs;
  late File errors, marker;

  setUp(() {
    dir = Directory.systemTemp.createTempSync('harness-old-logs-');
    logs = Directory('${dir.path}/logs')..createSync();
    errors = File('${dir.path}/errors.log');
    marker = File('${dir.path}/old-logs-masked');
  });
  tearDown(() => dir.deleteSync(recursive: true));

  File log(String name, String text) =>
      File('${logs.path}/$name')..writeAsStringSync(text);

  Future<void> pass({
    int mostFiles = 64,
    int largestFile = 16 << 20,
    int mostBytes = 256 << 20,
  }) => maskOldLogs(
    logs: logs,
    bases: const ['app'],
    errors: errors,
    marker: marker,
    mostFiles: mostFiles,
    largestFile: largestFile,
    mostBytes: mostBytes,
  );

  test('the app\'s old logs are masked in place, once', () async {
    final app = log(
      'app-20261220.log',
      '[10:00:00] INFO  sign-in claude · pasted code=$_code\nnext line\n',
    );
    final older = log(
      'app-20261221.log',
      'ws ← x {"url": "https://sign-in.example/a?state=$_state"}\n',
    );
    final clean = log('app-20261219.log', 'nothing to mask\n');
    // Not one of this app's day files: not its to rewrite.
    final other = log('harness.log', 'code=$_code\n');
    errors.writeAsStringSync('Bad state: no answer at /cb?code=$_code\n');
    if (!Platform.isWindows) {
      expect(Process.runSync('chmod', ['600', app.path]).exitCode, 0);
    }
    final cleanWritten = clean.lastModifiedSync();

    await pass();

    expect(
      app.readAsStringSync(),
      '[10:00:00] INFO  sign-in claude · pasted code=<redacted>\nnext line\n',
    );
    expect(
      older.readAsStringSync(),
      'ws ← x {"url": "https://sign-in.example/a?state=<redacted>"}\n',
    );
    expect(
      errors.readAsStringSync(),
      'Bad state: no answer at /cb?code=<redacted>\n',
    );
    expect(clean.lastModifiedSync(), cleanWritten);
    expect(other.readAsStringSync(), 'code=$_code\n');
    if (!Platform.isWindows) expect(app.statSync().mode & 0x1ff, 0x180);
    expect(
      logs.listSync().map((each) => each.uri.pathSegments.last),
      unorderedEquals([
        'app-20261220.log',
        'app-20261221.log',
        'app-20261219.log',
        'harness.log',
      ]),
    );
    expect(marker.existsSync(), isTrue);

    // Once: what the writer wrote since is its own to mask.
    app.writeAsStringSync('code=$_code\n');
    await pass();
    expect(app.readAsStringSync(), 'code=$_code\n');
  });

  // The lines a sign-in's frames left before the phone stopped writing them,
  // as its frame summary wrote them then: the code Claude's page showed, the
  // page, Codex's one-time code, the redirect, a late answer and a refusal.
  test('an old sign-in frame line keeps none of its codes', () async {
    const ws = 'DEBUG ws      ';
    final lines = {
      '[10:00:00] $ws→ engine_sign_in {engine: claude, operationId: o-1, '
              'code: $_code#$_state, requestId: r-1}':
          '[10:00:00] $ws→ engine_sign_in {engine: claude, operationId: o-1, '
          'code: <redacted>, requestId: r-1}',
      '[10:00:01] $ws← engine_sign_in {ok: true, state: page, '
              'url: https://claude.ai/oauth/authorize?code=<redacted>'
              '&client_id=app-1&state=$_state, '
              'codeUrl: https://platform.claude.com/oauth/code/callback, '
              'requestId: r-1}':
          '[10:00:01] $ws← engine_sign_in {ok: true, state: page, '
          'url: https://claude.ai/oauth/authorize?code=<redacted>'
          '&client_id=<redacted>&state=<redacted>, '
          'codeUrl: <redacted>, requestId: r-1}',
      '[10:00:02] $ws← engine_sign_in {ok: true, state: page, '
              'url: https://auth.openai.com/codex/device, codeUrl: null, '
              'userCode: $_userCode, requestId: r-2}':
          '[10:00:02] $ws← engine_sign_in {ok: true, state: page, '
          'url: https://auth.openai.com/codex/device, codeUrl: <redacted>, '
          'userCode: <redacted>, requestId: r-2}',
      '[10:00:03] $ws→ engine_sign_in {engine: codex, operationId: o-2, '
              'callback: http://localhost:1455/auth/callback?code=<redacted>'
              '&state=$_state, requestId: r-3}':
          '[10:00:03] $ws→ engine_sign_in {engine: codex, operationId: o-2, '
          'callback: <redacted>, requestId: r-3}',
      '[10:00:04] $ws↓ engine_sign_in_result {ok: true, state: page, '
              'userCode: $_userCode, requestId: r-9}':
          '[10:00:04] $ws↓ engine_sign_in_result {ok: true, state: page, '
          'userCode: <redacted>, requestId: r-9}',
      '[10:00:05] WARN  ws      ← engine_sign_in failed  '
              'err=engine_sign_in_result: SIGN_IN_EXPIRED — The sign-in '
              'stopped on this computer.':
          '[10:00:05] WARN  ws      ← engine_sign_in failed  '
          'err=engine_sign_in_result: SIGN_IN_EXPIRED — The sign-in '
          'stopped on this computer.',
    };
    final app = log('app-20261221.log', '${lines.keys.join('\n')}\n');

    await pass();

    final text = app.readAsStringSync();
    for (final secret in [_code, _state, _userCode]) {
      expect(text, isNot(contains(secret)), reason: secret);
    }
    expect(text, '${lines.values.join('\n')}\n');
  });

  test('a file past a cap is removed rather than left unmasked', () async {
    final newest = log('app-20261222.log', 'code=$_code\n');
    final big = log('app-20261221.log', 'x' * 200);
    final kept = log('app-20261220.log', 'kept\n');
    final past = log('app-20261219.log', 'code=$_code\n');

    await pass(mostFiles: 2, largestFile: 100);

    expect(newest.readAsStringSync(), 'code=<redacted>\n');
    expect(big.existsSync(), isFalse);
    expect(kept.readAsStringSync(), 'kept\n');
    expect(past.existsSync(), isFalse);
    expect(marker.existsSync(), isTrue);
  });

  test('past the bytes in all, the older files go', () async {
    final newest = log('app-20261222.log', 'a' * 60);
    final next = log('app-20261221.log', 'b' * 60);
    final older = log('app-20261220.log', 'c' * 60);

    await pass(mostBytes: 150);

    expect(newest.existsSync(), isTrue);
    expect(next.existsSync(), isTrue);
    expect(older.existsSync(), isFalse);
  });

  test('a file longer than a read is masked across the cut', () async {
    // The pass reads 1 MiB at a time: a code on the line the first read
    // cuts, and a line longer than a read.
    final head = '${'x' * 99}\n' * 10485;
    final long = 'y' * (1 << 20);
    final app = log(
      'app-20261222.log',
      '$head${'z' * 60} code=$_code\n$long user_code=$_state\nend\n',
    );

    await pass();

    expect(
      app.readAsStringSync(),
      '$head${'z' * 60} code=<redacted>\n$long user_code=<redacted>\nend\n',
    );
  });

  test('a temp a killed pass left is removed', () async {
    // The pass copies a file whole before it masks the copy: killed then, the
    // copy keeps every code, and its own file may be pruned by the next start.
    final temp = log('app-20261220.log.masking', 'code=$_code\n');
    final errorsTemp = File('${errors.path}.masking')
      ..writeAsStringSync('code=$_code\n');

    await pass();

    expect(temp.existsSync(), isFalse);
    expect(errorsTemp.existsSync(), isFalse);
    expect(marker.existsSync(), isTrue);
  });

  test('a link in a log\'s place is not followed', () async {
    final outside = File('${dir.path}/outside.txt')
      ..writeAsStringSync('code=$_code\n');
    final day = Link('${logs.path}/app-20261220.log')..createSync(outside.path);
    Link(errors.path).createSync(outside.path);

    await pass();

    expect(FileSystemEntity.isLinkSync(day.path), isTrue);
    expect(FileSystemEntity.isLinkSync(errors.path), isTrue);
    expect(outside.readAsStringSync(), 'code=$_code\n');
  }, skip: Platform.isWindows ? 'a link needs rights on Windows' : false);

  test('a link in a temp\'s place is removed, not written through', () async {
    // A link to nothing: the pass's copy of errors.log would land where it
    // points, outside the logs, unmasked.
    final outside = File('${dir.path}/outside.txt');
    final temp = Link('${errors.path}.masking')..createSync(outside.path);
    errors.writeAsStringSync('code=$_code\n');

    await pass();

    expect(outside.existsSync(), isFalse);
    expect(FileSystemEntity.isLinkSync(temp.path), isFalse);
    expect(errors.readAsStringSync(), isNot(contains(_code)));
    expect(marker.existsSync(), isTrue);
  }, skip: Platform.isWindows ? 'a link needs rights on Windows' : false);

  test('no logs at all: nothing to do, and done', () async {
    logs.deleteSync();
    await pass();
    expect(marker.existsSync(), isTrue);
  });
}
