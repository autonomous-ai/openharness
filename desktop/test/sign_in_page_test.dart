/// Which sign-in pages of another computer this one opens (#5661): the engine's own, for the engine's own login, as the
/// computer itself holds them (cli/src/lib/engineSignIn.ts `signInPage`), which is not trusted to have done so.
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/accounts/sign_in_page.dart';

const _claudeClient = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const _codexClient = 'app_EMoamEEZ73f0CkXaXp7hrann';
const _codeReturn = 'https://platform.claude.com/oauth/code/callback';
const _opaque =
    'https://claude.ai/oauth/authorize?z-made-up_page_that_ends_on_a_code-0123456789';

String _page(
  String redirect, {
  String at = 'https://claude.com/cai/oauth/authorize',
  String client = _claudeClient,
  String more = '&state=the-state',
}) =>
    '$at?client_id=$client&redirect_uri=${Uri.encodeQueryComponent(redirect)}$more';

final _claudeUrl = _page('http://localhost:4567/callback');
final _claudeCode = _page(_codeReturn);
String _codexUrl([String redirect = 'http://localhost:1455/auth/callback']) =>
    _page(
      redirect,
      at: 'https://auth.openai.com/oauth/authorize',
      client: _codexClient,
    );

void main() {
  SignInRefusal? refused(
    Object? url, {
    Object? codeUrl = _opaque,
    String engine = 'claude',
  }) => signInPagesOf(engine, url: url, codeUrl: codeUrl).refused;

  test('the engine\'s own pages are taken as they came', () {
    for (final (url, codeUrl) in [
      (_claudeUrl, _opaque),
      (_claudeUrl, _claudeCode),
      (_page('http://127.0.0.1:65535/callback'), _claudeCode),
      (
        _claudeUrl,
        _page(
          'https://console.anthropic.com/oauth/code/callback',
          at: 'https://console.anthropic.com/oauth/authorize',
        ),
      ),
      // An older Claude Code has the page with a code alone.
      (_claudeCode, _claudeCode),
    ]) {
      final pages = signInPagesOf('claude', url: url, codeUrl: codeUrl);
      expect(pages.refused, isNull, reason: url);
      expect('${pages.page}', url);
      expect('${pages.codePage}', codeUrl);
    }
    for (final port in [1455, 1457]) {
      final url = _codexUrl('http://localhost:$port/auth/callback');
      final pages = signInPagesOf('codex', url: url, codeUrl: null);
      expect(
        ('${pages.page}', pages.codePage, pages.refused),
        (url, null, null),
      );
    }
  });

  final bad = <(Object?, SignInRefusal)>[
    (null, SignInRefusal.form),
    (7, SignInRefusal.form),
    ('', SignInRefusal.form),
    ('$_claudeUrl more', SignInRefusal.form),
    ('$_claudeUrl\n', SignInRefusal.form),
    ('$_claudeUrl&x=é', SignInRefusal.form),
    ('$_claudeUrl&x=%ff', SignInRefusal.form),
    (
      _claudeUrl.replaceFirst('claude.com', r'claude.com\@example.invalid'),
      SignInRefusal.form,
    ),
    (_claudeUrl.replaceFirst('https', 'http'), SignInRefusal.scheme),
    ('file:///tmp/page', SignInRefusal.scheme),
    for (final host in [
      'example.invalid',
      'claude.com.example.invalid',
      'claude.com@example.invalid',
      'me@claude.com',
      'me:pw@claude.com',
      'claude.com:8443',
      'claude.com:443',
      'claude%2Ecom',
      'auth.openai.com',
    ])
      (_claudeUrl.replaceFirst('claude.com', host), SignInRefusal.host),
    ('https://claude.ai/logout', SignInRefusal.path),
    ('https://claude.ai/new?q=made-up', SignInRefusal.path),
    ('https://claude.com?$_claudeClient', SignInRefusal.path),
    (
      _claudeUrl.replaceFirst('/authorize', '/authorize/more'),
      SignInRefusal.path,
    ),
    ('$_claudeUrl#more', SignInRefusal.fragment),
    (
      _claudeUrl.replaceFirst(_claudeClient, 'another-client'),
      SignInRefusal.client,
    ),
    ('$_claudeUrl&client_id=$_claudeClient', SignInRefusal.client),
    ('$_claudeUrl&client%5Fid=another-client', SignInRefusal.client),
    ('$_claudeUrl&Client_ID=another-client', SignInRefusal.client),
    (_claudeUrl.replaceFirst('client_id', 'CLIENT_ID'), SignInRefusal.client),
    ('https://claude.ai/oauth/authorize?state=s', SignInRefusal.client),
    (
      'https://claude.ai/oauth/authorize?client_id=$_claudeClient',
      SignInRefusal.redirect,
    ),
    (
      '$_claudeUrl&redirect_uri=http%3A%2F%2Flocalhost%3A4567%2Fcallback',
      SignInRefusal.redirect,
    ),
    (
      '$_claudeUrl&Redirect_Uri=https%3A%2F%2Fexample.invalid',
      SignInRefusal.redirect,
    ),
    for (final redirect in [
      'https://example.invalid/callback',
      'https://localhost:4567/callback',
      'http://example.invalid:4567/callback',
      'http://localhost/callback',
      'http://localhost:0/callback',
      'http://localhost:65536/callback',
      'http://localhost:4567/other',
      'http://localhost:4567/callback/',
      'http://localhost:4567/callback?to=more',
      'http://localhost:4567/callback#more',
      'http://me@localhost:4567/callback',
      'http://[::1]:4567/callback',
    ])
      (_page(redirect), SignInRefusal.redirect),
    // Beside the page with a code alone, never the page itself.
    (_opaque, SignInRefusal.unconfirmed),
    // Another than the page with a code, which is opaque here.
    (_claudeCode, SignInRefusal.redirect),
  ];
  for (final (url, reason) in bad) {
    test('refused, ${reason.name}: ${jsonEncode(url)}', () {
      expect(refused(url), reason);
      final pages = signInPagesOf('claude', url: url, codeUrl: _opaque);
      expect((pages.page, pages.codePage), (null, null));
    });
  }

  test('the page with a code is checked as the other is', () {
    for (final (codeUrl, reason) in [
      (null, SignInRefusal.form),
      ('$_opaque-more', SignInRefusal.client),
      (_opaque.substring(0, _opaque.length - 1), SignInRefusal.client),
      ('$_opaque&state=s', SignInRefusal.client),
      (_opaque.replaceFirst('claude.ai', 'claude.com'), SignInRefusal.client),
      ('https://claude.ai/logout', SignInRefusal.path),
      // It is the one that ends on Claude's own page alone.
      (_claudeUrl, SignInRefusal.redirect),
      (_page('$_codeReturn/'), SignInRefusal.redirect),
    ]) {
      expect(refused(_claudeUrl, codeUrl: codeUrl), reason, reason: codeUrl);
    }
  });

  test(
    'Codex returns to its own two ports alone, and Claude\'s page is not its',
    () {
      for (final (url, reason) in [
        (
          _codexUrl('http://localhost:1456/auth/callback'),
          SignInRefusal.redirect,
        ),
        (_codexUrl('http://localhost:1455/callback'), SignInRefusal.redirect),
        (_codexUrl(_codeReturn), SignInRefusal.redirect),
        (_claudeUrl, SignInRefusal.host),
        (_opaque, SignInRefusal.host),
        (
          _codexUrl().replaceFirst(_codexClient, _claudeClient),
          SignInRefusal.client,
        ),
      ]) {
        expect(
          refused(url, codeUrl: null, engine: 'codex'),
          reason,
          reason: url,
        );
      }
    },
  );

  test('Codex\'s page for a one-time code is the one, to the letter', () {
    const page = 'https://auth.openai.com/codex/device';
    expect('${devicePageOf(page).page}', page);
    for (final (other, reason) in [
      (null, SignInRefusal.form),
      ('http://auth.openai.com/codex/device', SignInRefusal.scheme),
      ('https://example.invalid/codex/device', SignInRefusal.host),
      (
        'https://auth.openai.com@example.invalid/codex/device',
        SignInRefusal.host,
      ),
      ('$page#more', SignInRefusal.fragment),
      ('$page/', SignInRefusal.path),
      ('$page?user_code=ABCD-12345', SignInRefusal.path),
    ]) {
      expect(devicePageOf(other), (page: null, refused: reason));
    }
  });

  group('the computer\'s own check has the same', () {
    // By lines as written in the repository: a Windows checkout ends them with `\r\n` (#6047).
    final source = File('../cli/src/lib/engineSignIn.ts')
        .readAsStringSync()
        .replaceAll('\r\n', '\n');

    /// The TypeScript object that follows [start], as JSON.
    Object? object(String start) {
      final from = source.indexOf(start);
      expect(from, isNot(-1), reason: '$start is in engineSignIn.ts');
      final open = source.indexOf('{', from + start.length - 1);
      var depth = 0, end = open;
      do {
        if (source[end] == '{') depth++;
        if (source[end] == '}') depth--;
        end++;
      } while (depth > 0);
      return jsonDecode(
        source
            .substring(open, end)
            .replaceAllMapped(
              RegExp(r'new Set\((\[[^\]]*\])\)'),
              (set) => set[1]!,
            )
            .replaceAllMapped(
              RegExp(r"'([^']*)'|(\w+)(?=:\s)"),
              (text) => jsonEncode(text[1] ?? text[2]),
            )
            .replaceAllMapped(RegExp(r',(\s*[}\]])'), (end) => end[1]!),
      );
    }

    test('hosts', () {
      expect(
        {
          for (final MapEntry(:key, :value) in signInHosts.entries)
            key: [...value],
        },
        object('SIGN_IN_HOSTS: Record<SignInEngine, ReadonlySet<string>> = {'),
      );
    });

    test('clients and returns', () {
      expect({
        for (final MapEntry(:key, :value) in signInPins.entries)
          key: {
            'client': value.client,
            'returns': {
              for (final MapEntry(key: from, value: to)
                  in value.returns.entries)
                from: {'urls': ?to.urls, 'path': ?to.path, 'ports': ?to.ports},
            },
          },
      }, object('export const SIGN_IN_PINS = {'));
    });

    test('opaque page', () {
      final pattern = RegExp(r'OPAQUE_CLAUDE_PAGE = /(.*)/\n')
          .firstMatch(source)?[1];
      expect(opaqueClaudePage.pattern, pattern?.replaceAll(r'\/', '/'));
    });

    test('reasons', () {
      final reasons = RegExp(r'type SignInRefusal = (.*)\n')
          .firstMatch(source)?[1];
      expect(
        {for (final each in SignInRefusal.values) "'${each.name}'"},
        {...?reasons?.split(' | ')},
      );
    });
  });
}
