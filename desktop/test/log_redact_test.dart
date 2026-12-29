// The one part of the log stack that can do real harm: a frame can carry a live
// credential, and a log line outlives whatever it was minted for.
import 'dart:isolate';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/redact.dart';

void main() {
  test('a key nested inside a frame payload never reaches the log', () {
    final payload = {
      'engine': 'codex',
      'cwd': '/Users/dev/code/autonomous-battle',
      'endpoint': {
        'baseUrl': 'https://llm.example.test/v1',
        'apiKey': 'sk-live-THIS-MUST-NOT-BE-LOGGED',
        'model': 'DeepSeek-V4-Flash-0731',
      },
    };

    final line = summariseForLog(payload);

    expect(line, isNot(contains('THIS-MUST-NOT-BE-LOGGED')));
    expect(line, contains('<redacted>'));
    // The fields that make the line worth writing survive.
    expect(line, contains('codex'));
    expect(line, contains('DeepSeek-V4-Flash-0731'));
    expect(line, contains('baseUrl: <27 chars>'));
  });

  test('a secret is caught wherever it is nested', () {
    for (final key in const [
      'apiKey',
      'api_key',
      'token',
      'authToken',
      'Authorization',
      'sessionToken',
      'password',
      'secret',
      'email',
      'emailAddress',
    ]) {
      final line = redactValue({
        'a': {
          'b': {key: 'leaked'},
        },
      });
      expect(line, isNot(contains('leaked')), reason: key);
      expect(line, contains('<redacted>'), reason: key);
    }
  });

  test('a long value is its length', () {
    expect(
      redactValue({'blob': 'x' * 500, 'after': 'visible'}),
      '{blob: <500 chars>, after: <7 chars>}',
    );
  });

  test('a list is counted, not printed', () {
    expect(
      redactValue({'agents': List.filled(40, 'a')}),
      '{agents: [40 items]}',
    );
    expect(
      redactValue({
        'agents': ['a'],
      }),
      '{agents: [1 item]}',
    );
  });

  test('the whole line is capped', () {
    final wide = {for (var i = 0; i < 400; i++) 'field$i': 'value$i'};
    expect(summariseForLog(wide).length, lessThanOrEqualTo(1201));
  });

  test('a whole agent_create reply survives the cap', () {
    // The cap exists to bound a runaway line, not to cut off the field somebody
    // is reading it for — and the LAST field in an Agent is the first thing a
    // tighter cap would eat.
    final reply = {
      'agent': {
        'id': 'agt_01HXYZ0123456789',
        'name': 'autonomous-battle',
        'engine': 'codex',
        'engineDisplayName': 'OpenAI Codex',
        'sessionId': 'harness-agt-01hxyz',
        'status': 'running',
        'cwd': '/Users/dev/code/autonomous-battle',
        'terminalAvailable': true,
        'parentAgentId': null,
        'codexHome': '/Users/dev/.codex-work',
      },
    };

    expect(
      summariseForLog(reply),
      '{agent: {id: agt_01HXYZ0123456789, name: <17 chars>, engine: codex, '
      'engineDisplayName: <12 chars>, sessionId: <redacted>, status: running, '
      'cwd: <33 chars>, terminalAvailable: true, parentAgentId: null, '
      'codexHome: <22 chars>}}',
    );
  });

  // What a person typed, a name, a path, a router's trace: none of it is the
  // event, and all of it outlives the session in ~/.harness/logs.
  test('a frame line shows its shape, never its content', () {
    final line = summariseForLog({
      'requestId': 'dsk_0a1b',
      'engine': 'claude',
      'prompt': 'fix the zebra-orchard login',
      'name': 'zebra-orchard',
      'cwd': '/Users/dev/zebra-orchard',
      'maxChars': 4000,
      'bypassPermission': true,
      'parentAgentId': null,
      'lastAsk': {'turn': 7, 'ask': 'why is zebra-orchard slow'},
      'trace': 'picked zebra-orchard',
      'agents': ['a', 'b'],
      'apiKey': 'sk-live-x',
    });

    expect(line, isNot(contains('zebra-orchard')));
    for (final shown in const [
      'requestId: dsk_0a1b',
      'engine: claude',
      'prompt: <27 chars>',
      'name: <13 chars>',
      'cwd: <24 chars>',
      'maxChars: 4000',
      'bypassPermission: true',
      'parentAgentId: null',
      'lastAsk: {turn: 7, ask: <25 chars>}',
      'trace: <20 chars>',
      'agents: [2 items]',
      'apiKey: <redacted>',
    ]) {
      expect(line, contains(shown));
    }
  });

  test('free text under an allowed key is its length', () {
    expect(
      redactValue({
        'error': 'could not read zebra-orchard',
        'status': 'waiting on zebra-orchard',
        'type': 'agent_create_result',
      }),
      '{error: <28 chars>, status: <24 chars>, type: agent_create_result}',
    );
  });

  // A sign-in's codes and its redirect (#5910): none is shown, whatever its
  // type. A state, an address and an account are shown as any field is.
  test('a sign-in\'s values are redacted at any depth', () {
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
      'state: <4 chars>, url: <33 chars>, '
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
      'detail: <7 chars>}, userCode: <redacted>, user_code: <redacted>}',
    );
    expect(redactValue({'code': 'K7QX9M2P'}), '{code: <redacted>}');
    expect(redactValue({'code': 'not_found'}), '{code: <redacted>}');
  });

  test('an action is shown when it is a token', () {
    expect(redactValue({'action': 'share_tab'}), '{action: share_tab}');
    expect(
      redactValue({'action': 'open zebra-orchard'}),
      '{action: <18 chars>}',
    );
  });

  test('a token is at most 64 characters', () {
    expect(redactValue({'id': 'a' * 64}), '{id: ${'a' * 64}}');
    expect(redactValue({'id': 'a' * 65}), '{id: <65 chars>}');
    expect(redactValue({'id': ''}), '{id: <0 chars>}');
  });

  test('a secret-named key wins over the allowlist', () {
    expect(
      redactValue({'sessionId': 'harness-agt-01'}),
      '{sessionId: <redacted>}',
    );
  });

  test('a key that is not identifier-shaped is its length', () {
    expect(
      redactValue({'/Users/dev/zebra-orchard/a.md': 3, 'x' * 41: 1}),
      '{<29 chars>: 3, <41 chars>: 1}',
    );
  });

  test('a value that is not JSON is its length', () {
    expect(
      redactValue({'at': DateTime.utc(2026, 11, 16)}),
      matches(RegExp(r'^\{at: <\d+ chars>\}$')),
    );
  });

  test('logToken', () {
    expect(logToken('MESSAGES_OFF'), 'MESSAGES_OFF');
    expect(logToken('no such thing'), '<13 chars>');
  });

  group('free-form CLI output, which has no keys to go by', () {
    test('a session token printed by the CLI is blanked', () {
      const line =
          '{"session_token": "sess-live-abcdef123456", "email": "dev@x.ai"}';

      final redacted = redactSecretsInText(line);

      expect(redacted, isNot(contains('sess-live-abcdef123456')));
      expect(redacted, contains('<redacted>'));
      // What makes the line worth keeping survives.
      expect(redacted, contains('dev@x.ai'));
    });

    test('a bearer header and a vendor key are both caught', () {
      expect(
        redactSecretsInText('Authorization: Bearer abcdef1234567890'),
        isNot(contains('abcdef1234567890')),
      );
      expect(
        redactSecretsInText('using sk-ant-api03-not-a-real-key'),
        'using sk-<redacted>',
      );
    });

    test('a key in a URL query is caught', () {
      final redacted = redactSecretsInText(
        'GET https://api.example.test/v1/usage?api_key=abc123def456',
      );

      expect(redacted, isNot(contains('abc123def456')));
      expect(redacted, contains('api.example.test/v1/usage'));
    });

    test('a secret name is found wherever it is in its word or query', () {
      for (final (text, masked) in [
        ('?a=b?token=x&c=d', '?a=b?token=<redacted>&c=d'),
        ('?token?x=secret', '?token?x=<redacted>'),
        ('a?b?mytokenid=x y', 'a?b?mytokenid=<redacted> y'),
        ('&sig=a&sig=b=c&k=d', '&sig=<redacted>&sig=<redacted>&k=d'),
        ('?KEY=x', '?KEY=<redacted>'),
        ('?token=&key= sig=x', '?token=&key= sig=x'),
        ('?code=x&pwd=y', '?code=x&pwd=y'),
        ('mytoken=x', 'mytoken=x'),
        (
          '{"api_key": "abcdef", "ok": 1}',
          '{"api_key": "<redacted>", "ok": 1}',
        ),
        ('my_token_id = abcdef', 'my_token_id = <redacted>'),
        ('my_api-key_2: "abcdef"', 'my_api-key_2: "<redacted>"'),
        ('tokentoken: abcdef', 'tokentoken: <redacted>'),
        ('token_api-key: abcdef', 'token_api-key: <redacted>'),
        ('token-id: abcdef', 'token-id: abcdef'),
      ]) {
        expect(redactSecretsInText(text), masked);
      }
    });

    test('a long hostile line ends', () async {
      const size = 100 * 1024;
      final spaces = ' ' * size;
      for (final text in [
        '?key' * (size ~/ 4),
        '?${'key' * (size ~/ 3)}',
        '?${'key' * (size ~/ 3)}=',
        '&key' * (size ~/ 4),
        '?a' * (size ~/ 2),
        'token' * (size ~/ 5),
        '${'token' * (size ~/ 5)}$spaces',
        'api-key' * (size ~/ 7),
        'token=${spaces}x ' * 2,
      ]) {
        // In an isolate, where one that hangs meets the test's own timeout.
        expect(await Isolate.run(() => redactSecretsInText(text)), text);
        final secret = '$text token=hunter22';
        expect(
          await Isolate.run(() => redactSecretsInText(secret)),
          endsWith('token=<redacted>'),
        );
      }
    }, timeout: const Timeout(Duration(seconds: 30)));

    test('ordinary output is left exactly as it was', () {
      const line = 'harness 1.4.2 — 3 machines, 2 agents running';
      expect(redactSecretsInText(line), line);
    });
  });
}
