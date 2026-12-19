/// The sign-in pages this computer opens for an account on any of the person's computers (#5661).
///
/// The computer that runs the login has checked its page already (cli/src/lib/engineSignIn.ts `signInPage`), but it may be
/// another one, and this browser is signed in to much: a page is opened here only when it is the engine's own, for the
/// engine's own login, as that file has it. test/sign_in_page_test.dart holds the two to the same values.
library;

/// Which check refused a page, by the CLI's names for them. A log names it, never the page.
enum SignInRefusal {
  form,
  scheme,
  host,
  path,
  fragment,
  client,
  redirect,
  unconfirmed;

  /// Whether a newer Harness may take such a page: the engine's login has moved, and the computer that sent it knows.
  /// The rest is taken by none.
  bool get mayBeNewer => switch (this) {
    host || path || client || redirect => true,
    form || scheme || fragment || unconfirmed => false,
  };
}

/// Where a page returns: exactly one of [urls], or [path] on this computer, at one of [ports] or at any.
typedef SignInReturn = ({List<String>? urls, String? path, List<int>? ports});

const signInHosts = {
  'claude': {
    'claude.com',
    'platform.claude.com',
    'claude.ai',
    'console.anthropic.com',
  },
  'codex': {'auth.openai.com'},
};

/// Each engine's own login. `printed`: the page it prints. `browser`: the one Claude Code hands a browser.
const signInPins =
    <String, ({String client, Map<String, SignInReturn> returns})>{
      'claude': (
        client: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
        returns: {
          'printed': (
            urls: [
              'https://platform.claude.com/oauth/code/callback',
              'https://console.anthropic.com/oauth/code/callback',
            ],
            path: null,
            ports: null,
          ),
          'browser': (urls: null, path: '/callback', ports: null),
        },
      ),
      'codex': (
        client: 'app_EMoamEEZ73f0CkXaXp7hrann',
        returns: {
          'printed': (urls: null, path: '/auth/callback', ports: [1455, 1457]),
        },
      ),
    };

/// Claude's page with a code as Claude Code 2.1.347 prints it, which names no login: taken only beside one that does.
final opaqueClaudePage = RegExp(
  r'^https://claude\.ai/oauth/authorize\?z-[A-Za-z0-9_-]{43}$',
);

const _devicePage = 'https://auth.openai.com/codex/device';
final _plain = RegExp(r'^[\x21-\x7e]+$');
final _host = RegExp(r'^https://([^/?#]*)');
final _loopback = RegExp(r'^http://(?:localhost|127\.0\.0\.1):(\d{1,5})(/.*)$');

/// One page, or why it is not taken.
typedef CheckedPage = ({Uri? page, SignInRefusal? refused});

/// The pages of a computer's answer: [url], which returns here, and for Claude Code [codeUrl], which ends on a code and
/// for an older one is [url] too. Both, or why neither is taken.
({Uri? page, Uri? codePage, SignInRefusal? refused}) signInPagesOf(
  String engine, {
  required Object? url,
  required Object? codeUrl,
}) {
  if (engine != 'claude') {
    final (:page, :refused) = _signInPage(engine, url, 'printed');
    return (page: page, codePage: null, refused: refused);
  }
  final code = _isOpaque(codeUrl)
      ? (page: Uri.parse(codeUrl! as String), refused: null)
      : _signInPage(engine, codeUrl, 'printed');
  final local = _isOpaque(url)
      ? (page: null, refused: SignInRefusal.unconfirmed)
      : url == codeUrl
      ? code
      : _signInPage(engine, url, 'browser');
  final refused = local.refused ?? code.refused;
  return refused == null
      ? (page: local.page, codePage: code.page, refused: null)
      : (page: null, codePage: null, refused: refused);
}

/// Codex's page that takes a one-time code: that one, to the letter.
CheckedPage devicePageOf(Object? page) {
  if (page == _devicePage) return (page: Uri.parse(_devicePage), refused: null);
  final refused = _notOwn('codex', page);
  return (page: null, refused: refused ?? SignInRefusal.path);
}

bool _isOpaque(Object? page) =>
    page is String && opaqueClaudePage.hasMatch(page);

/// What is wrong with [page] before its path: its host as written is [engine]'s, so it has no port, no user and nothing
/// encoded there, whoever reads it.
SignInRefusal? _notOwn(String engine, Object? page) {
  if (page is! String || !_plain.hasMatch(page) || page.contains(r'\')) {
    return SignInRefusal.form;
  }
  final uri = Uri.tryParse(page);
  if (uri == null) return SignInRefusal.form;
  if (!uri.isScheme('https')) return SignInRefusal.scheme;
  final host = _host.firstMatch(page)?[1];
  if (uri.host != host || !signInHosts[engine]!.contains(host)) {
    return SignInRefusal.host;
  }
  return page.contains('#') ? SignInRefusal.fragment : null;
}

/// [page] when it is [engine]'s own sign-in page, for its own login, and returns where its page [from] there does.
CheckedPage _signInPage(String engine, Object? page, String from) {
  CheckedPage no(SignInRefusal reason) => (page: null, refused: reason);
  if (_notOwn(engine, page) case final refused?) return no(refused);
  final uri = Uri.parse(page! as String);
  if (!uri.path.endsWith('/oauth/authorize')) return no(SignInRefusal.path);
  final Map<String, List<String>> query;
  try {
    query = uri.queryParametersAll;
  } on FormatException {
    return no(SignInRefusal.form);
  }
  // Once, and by its exact name: no reader of the page takes a second one, nor one whose name differs in case alone.
  String? once(String name) {
    final given = [
      for (final MapEntry(:key, :value) in query.entries)
        if (key.toLowerCase() == name)
          for (final each in value) (key, each),
    ];
    return given.length == 1 && given.single.$1 == name
        ? given.single.$2
        : null;
  }

  final pin = signInPins[engine]!, returns = pin.returns[from]!;
  if (once('client_id') != pin.client) return no(SignInRefusal.client);
  final redirect = once('redirect_uri');
  return redirect != null && _returnsTo(returns, redirect)
      ? (page: uri, refused: null)
      : no(SignInRefusal.redirect);
}

/// Whether [redirect] is [returns] as written, with nothing more: the port it names is the one that is listened on here.
bool _returnsTo(SignInReturn returns, String redirect) {
  if (returns.urls case final urls?) return urls.contains(redirect);
  final here = _loopback.firstMatch(redirect);
  if (here == null || here[2] != returns.path) return false;
  final port = int.parse(here[1]!);
  return returns.ports?.contains(port) ?? (port > 0 && port < 65536);
}
