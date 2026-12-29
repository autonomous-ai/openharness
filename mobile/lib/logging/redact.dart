/// Turning a WS frame into one log line, with credentials removed.
///
/// This exists because the frames worth logging are the ones most likely to
/// carry secrets — a key, a token, a session — and a blind `payload.toString()`
/// would write one to `~/.harness/logs`, where it outlives whatever it was
/// minted for.
///
/// The rule is a DENYLIST on key names rather than an allowlist on purpose. An
/// allowlist would silently drop the next field somebody adds — and the whole
/// value of this log is seeing fields nobody thought to anticipate. The cost is
/// that a new secret must be named here; [_secretKey] is deliberately broad for
/// that reason, and [redactValue] is exported so a test can pin it.
library;

/// Key names whose value must never reach the log. Broad on purpose: matching a
/// field that was not secret costs one unreadable line, missing one that was
/// costs a credential on disk. An agent's `accountState` holds the ids of its
/// person's accounts, and `claudeHome`/`codexHome` is the folder of one, which
/// the person may have named.
final RegExp _secretKey = RegExp(
  r'key|token|secret|password|passphrase|credential|auth|bearer|cookie|session|accountState|claudeHome|codexHome',
  caseSensitive: false,
);

/// Keys whose values are a sign-in's (#5910): the code Claude's page shows and
/// that page, the redirect it returns with, Codex's one-time code, and an OAuth
/// device sign-in's codes as its reply names them. No log file keeps one, at
/// any depth, whatever its type: a frame shows `<redacted>` for it, and
/// [maskLogText] masks it in any line a log file is written. Only Harness's
/// own error words under `code` are kept ([_harnessCodes]). The Desktop's
/// `lib/logging/redact.dart` holds the same list.
const Set<String> signInKeys = {
  'code',
  'callback',
  'userCode',
  'codeUrl',
  'user_code',
  'device_code',
};

/// Key names whose value is what the person wrote: a harness's first task
/// (`agent_create`'s `prompt`), a search typed or spoken into Find
/// (`session_search`'s `query`). Not a credential, but not a diagnostic either —
/// the log keeps its length, which is all a reader needs, and never the words.
final RegExp _wordsKey = RegExp(r'^(prompt|query)$', caseSensitive: false);

/// Values longer than this are clipped — a log line is read by a person, and a
/// base64 blob buries the fields either side of it.
const int _maxValue = 120;

/// A string a log may show as it is: an id, a code, a version. No space, so a
/// sentence never passes.
final RegExp _token = RegExp(r'^[A-Za-z0-9_.:-]{1,64}$');

/// [value] itself when it is a short token, else its length: for a code or an
/// id whose shape is whatever the peer sent (the Desktop's).
String logToken(Object? value) => value is String && _token.hasMatch(value)
    ? value
    : '<${'$value'.length} chars>';

/// One frame payload as a log line: `{engine: codex, apiKey: <redacted>}`.
///
/// The cap is generous because of what these lines are for. An `agent_create`
/// reply carries a whole `Agent` — id, name, engine, session, status, cwd — and
/// a tighter cap reads better but would cut off the last field in it, which is
/// as likely as any to be the one somebody is reading the log to find. Individual values are
/// still clipped at [_maxValue], so one blob cannot eat the budget.
String summariseForLog(Object? value, {int maxLength = 1200}) {
  final text = redactValue(value);
  return text.length <= maxLength ? text : '${text.substring(0, maxLength)}…';
}

/// [value] rendered for a log, with any entry whose KEY looks secret replaced,
/// and any secret a value's TEXT carries blanked ([redactSecretsInText]): a
/// field named for what it is, not for the secret in it — an invite link with
/// its `?token=` — is caught by its text.
///
/// Recurses into maps and lists so a secret nested a level or two down is
/// caught too.
String redactValue(Object? value) {
  if (value == null) return 'null';
  if (value is Map) {
    final parts = <String>[];
    for (final entry in value.entries) {
      final key = '${entry.key}';
      final words = entry.value;
      parts.add(
        key == 'code' && _harnessCodes.contains(words)
            ? '$key: $words'
            : _secretKey.hasMatch(key) || signInKeys.contains(key)
            ? '$key: <redacted>'
            : _wordsKey.hasMatch(key) && words is String
            ? '$key: <${words.length} chars>'
            : '$key: ${redactValue(entry.value)}',
      );
    }
    return '{${parts.join(', ')}}';
  }
  if (value is List) {
    // Length, not contents: a list in a frame is a batch (agents, models,
    // frames) and printing it whole turns one line into a page.
    return '[${value.length} item${value.length == 1 ? '' : 's'}]';
  }
  // Blanked before it is clipped: a clip that cuts a `Bearer` token to fewer
  // characters than its rule needs would keep that start on disk.
  final text = redactSecretsInText('$value');
  return text.length <= _maxValue ? text : '${text.substring(0, _maxValue)}…';
}

/// Anything in free-form CLI output that could be a secret, blanked.
///
/// [redactValue] above works on a decoded frame, where a secret is identified
/// by its KEY. A CLI's stdout has no keys: `harness auth status --json` prints
/// a session, and it can appear in an error log. This is the same denylist idea applied to text — ported from
/// Grid's `redactLogSecrets` (`features/feedback/logic/log_bundle.dart`), so a
/// log line means the same thing in both products. Keep the two in step.
///
/// Conservative on purpose: it would rather blank a harmless high-entropy
/// string than write a live token to a file with a fortnight's retention.
String redactSecretsInText(String input) {
  var out = input;
  for (final rule in _textRedactions) {
    out = out.replaceAllMapped(rule.pattern, rule.replace);
  }
  return out;
}

typedef _Redaction = ({RegExp pattern, String Function(Match) replace});

final List<_Redaction> _textRedactions = [
  // `Bearer <token>` — the shape auth takes if it ever lands in output. The
  // alphabet is RFC 6750's `b64token`, `+`, `/`, `~` and padding included: a
  // narrower one cut an opaque plain-base64 token short at its first `+`, and
  // left all of it on disk when that came before the eighth character.
  (
    pattern: RegExp(
      r'(Bearer\s+)[A-Za-z0-9._~+/\-]{8,}=*',
      caseSensitive: false,
    ),
    replace: (m) => '${m[1]}<redacted>',
  ),
  // `Basic <base64 of user:password>` — the other scheme an `Authorization`
  // header carries, and a password outright. Case-sensitive, unlike the rule
  // above, so "basic authentication" in prose stays readable.
  (
    pattern: RegExp(r'(Basic\s+)[A-Za-z0-9+/]{8,}=*'),
    replace: (m) => '${m[1]}<redacted>',
  ),
  // Vendor keys with a well-known prefix (OpenAI `sk-…`, Anthropic `sk-ant-…`).
  (
    pattern: RegExp(r'\bsk-[A-Za-z0-9_\-]{8,}'),
    replace: (_) => 'sk-<redacted>',
  ),
  // `"session_token": "…"`, `key = …`, `password=…` — the value after any
  // secret-named field, however it is punctuated. The name is taken whole, once
  // (`(?=(…))\2`): tried again from each `token` in it, a long line of them
  // took time by its square.
  (
    pattern: RegExp(
      '''(["']?\\b(?=(\\w*(?:token|secret|password|passphrase|credential|api[_-]?key)\\w*))\\2["']?\\s*[:=]\\s*["']?)([^\\s"',}]{6,})''',
      caseSensitive: false,
    ),
    replace: (m) => '${m[1]}<redacted>',
  ),
  // A `?…token=…` or `?…key=…` inside a logged URL — and the two a sign-in
  // puts there: an OAuth redirect's one-time `code`, which is a credential
  // until it is spent, and a password (`pass…`, `pwd`). It starts only where a
  // run of name characters does, and looks for a name only in one that ends in
  // `=` and a value: tried from each `?` and each `key`, a line of `?key` took
  // time by its cube.
  (
    pattern: RegExp(
      r'((?<![^=\s&])(?:(?<=&)|[^=\s&?]*\?)(?=[^=\s&]*=[^\s&])'
      r'[^=\s&]*(?:token|key|secret|sig|signature|code|pass|pwd)[^=\s&]*=)[^\s&]+',
      caseSensitive: false,
    ),
    replace: (m) => '${m[1]}<redacted>',
  ),
];

/// [text] as a log file keeps it (#5910). Every log file this app writes goes
/// through here, so a line a caller formats is covered as a frame is.
///
/// The value after any [signInKeys] key is `<redacted>`, in each form a line
/// holds one: `key: value` (a nested `{…}` whole), `key=value` (a query's, to
/// its `&`), `key => value` and `"key": value` (JSON's), the key in any case.
/// So are each query value and the fragment of any URL ([_maskUrls]). A value
/// ends at its line: a log entry is one, and a stack below it is not its value.
///
/// Each is a scan by hand, one pass, because every line pays for them on the
/// UI isolate: about 3 µs for a 339-character frame line, 5 µs for one holding
/// a URL, and under 1 µs for a short line (the Desktop's copy, `flutter test`
/// on a Mac, 2026-12-22).
String maskLogText(String text) => _maskUrls(_maskKeyed(text));

/// [signInKeys] in lower case, longest first, so `codeUrl` is not read as
/// `code`.
final List<String> _keysLongestFirst = [
  for (final key in signInKeys) key.toLowerCase(),
]..sort((a, b) => b.length - a.length);

/// The letters a listed key starts with: most places in a line start none.
final Set<int> _keyStarts = {
  for (final key in _keysLongestFirst) key.codeUnitAt(0),
};

/// Harness's own error words, kept under `code` where every other value is
/// masked: a log is read to see why something failed (a pane's Reconnect, a
/// refused page), and these say why. Only a whole value spelled exactly so: a
/// device's code can look like an identifier, so no shape is trusted. The
/// terminal's codes, from the machine and from this app, the shares', the
/// replies' common refusals, and the sign-in's refused page.
const Set<String> _harnessCodes = {
  'ACCESS_REMOVED',
  'BAD_QUERY',
  'CONTROL_LEASE_HELD',
  'NOT_FOUND',
  'OWNER_OFFLINE',
  'OWNER_REQUIRED',
  'PAGE_REFUSED',
  'SHARING_ENDED',
  'TERMINAL_AGENT_NOT_FOUND',
  'TERMINAL_BACKPRESSURE_FAILED',
  'TERMINAL_BINARY_DECODE_FAILED',
  'TERMINAL_BINARY_REJECTED',
  'TERMINAL_BINARY_REQUIRED',
  'TERMINAL_CHUNKED_UPLOAD_INVALID',
  'TERMINAL_DISCONNECTED',
  'TERMINAL_ENGINE_UNSUPPORTED',
  'TERMINAL_ERROR',
  'TERMINAL_INPUT_FAILED',
  'TERMINAL_INPUT_INVALID',
  'TERMINAL_KEYFRAME_INVALID',
  'TERMINAL_KEYFRAME_TIMEOUT',
  'TERMINAL_OPEN_FAILED',
  'TERMINAL_OPEN_INVALID',
  'TERMINAL_OUTPUT_DECODE_FAILED',
  'TERMINAL_OUTPUT_OVERFLOW',
  'TERMINAL_PASTE_FAILED',
  'TERMINAL_PASTE_FILE_FAILED',
  'TERMINAL_PASTE_IMAGE_FAILED',
  'TERMINAL_PASTE_INVALID',
  'TERMINAL_PROTOCOL_UNSUPPORTED',
  'TERMINAL_READY_INVALID',
  'TERMINAL_RENDER_STALLED',
  'TERMINAL_RENDERER_FAILED',
  'TERMINAL_RESIZE_FAILED',
  'TERMINAL_RESYNC_TIMEOUT',
  'TERMINAL_RUNTIME_UNAVAILABLE',
  'TERMINAL_SCROLL_FAILED',
  'TERMINAL_SCROLL_INVALID',
  'TERMINAL_SEQUENCE_GAP',
  'TERMINAL_SNAPSHOT_FAILED',
  'TERMINAL_SNAPSHOT_TOO_LARGE',
  'TERMINAL_STREAM_NOT_FOUND',
  'TERMINAL_STREAM_TIMEOUT',
  'TERMINAL_TAKEN_OVER',
  'TIMEOUT',
  'UNREACHABLE',
  'UNSUPPORTED',
  'VIEW_ONLY',
  'WRITE_REMOVED',
};

String _maskKeyed(String text) {
  StringBuffer? out;
  var at = 0, i = 0;
  while (i < text.length) {
    final key = _keyAt(text, i);
    if (key == null) {
      i++;
      continue;
    }
    final (start, end) = _valueAt(text, key.value, query: key.query);
    if (end <= start) {
      i = key.value;
      continue;
    }
    if (key.code && _harnessCodes.contains(text.substring(start, end))) {
      i = end;
      continue;
    }
    (out ??= StringBuffer())
      ..write(text.substring(at, start))
      ..write('<redacted>');
    // Past the value: a key inside one masked already is gone with it.
    at = i = end;
  }
  if (out == null) return text;
  return (out..write(text.substring(at))).toString();
}

/// A listed key starting at [at], in any case, bare or quoted (a JSON string
/// inside a string escapes its quotes), then `:`, `=`, `=>` or `->`: where
/// its value starts, whether a query's `&` ends it, and whether the key is
/// `code`. Not a key that only ends in one (`errorCode`).
({int value, bool query, bool code})? _keyAt(String text, int at) {
  if (!_keyStarts.contains(text.codeUnitAt(at) | 0x20)) return null;
  if (at > 0 && _isWordUnit(text.codeUnitAt(at - 1))) return null;
  for (final key in _keysLongestFirst) {
    final after = at + key.length;
    if (after > text.length || !_isKeyAt(text, at, key)) continue;
    for (final quote in _quotesBefore(text, at)) {
      final open = at - quote.length;
      if (open > 0 && _isWordUnit(text.codeUnitAt(open - 1))) continue;
      if (!text.startsWith(quote, after)) continue;
      var i = _skipBlanks(text, after + quote.length);
      if (i >= text.length) continue;
      final separator = text[i];
      final arrow = text.startsWith('=>', i) || text.startsWith('->', i);
      if (!arrow && separator != ':' && separator != '=') continue;
      i = _skipBlanks(text, i + (arrow ? 2 : 1));
      return (value: i, query: separator == '=' && !arrow, code: key == 'code');
    }
  }
  return null;
}

/// Whether [key], in lower case, is at [at] in any case: no copy of the text
/// for each word that starts as a key does. A `_` is itself in any case.
bool _isKeyAt(String text, int at, String key) {
  for (var k = 0; k < key.length; k++) {
    final unit = text.codeUnitAt(at + k), want = key.codeUnitAt(k);
    if (unit != want && unit | 0x20 != want) return false;
  }
  return true;
}

/// The quotes a key at [at] may have opened, the fullest first, and none.
List<String> _quotesBefore(String text, int at) {
  if (at == 0) return const [''];
  final quote = text[at - 1];
  if (quote != '"' && quote != "'") return const [''];
  return [if (at >= 2 && text[at - 2] == '\\') '\\$quote', quote, ''];
}

int _skipBlanks(String text, int from) {
  var i = from;
  while (i < text.length && (text[i] == ' ' || text[i] == '\t')) {
    i++;
  }
  return i;
}

bool _isWordUnit(int unit) =>
    (unit >= 0x30 && unit <= 0x39) ||
    (unit >= 0x41 && unit <= 0x5a) ||
    (unit >= 0x61 && unit <= 0x7a) ||
    unit == 0x5f;

/// Where the value that starts at [from] is, as the span to mask: inside its
/// quotes when quoted (a JSON line stays JSON), a bracketed one whole, else a
/// run to its first separator. A query's value also ends at `&`, the next pair.
/// Each scan stops at its line's end itself: looking for that end first cost
/// each key the rest of its line, and a line of many keys their product.
(int, int) _valueAt(String text, int from, {required bool query}) {
  if (_atLineEnd(text, from)) return (from, from);
  final first = text[from];
  if (first == '\\' &&
      from + 1 < text.length &&
      (text[from + 1] == '"' || text[from + 1] == "'")) {
    final quote = text[from + 1];
    var i = from + 2;
    while (!_atLineEnd(text, i) &&
        !(text[i] == '\\' && i + 1 < text.length && text[i + 1] == quote)) {
      i++;
    }
    return (from + 2, i);
  }
  if (first == '"' || first == "'") {
    var i = from + 1;
    while (!_atLineEnd(text, i) && text[i] != first) {
      i += text[i] == '\\' && !_atLineEnd(text, i + 1) ? 2 : 1;
    }
    return (from + 1, i);
  }
  if (_closers[first] case final closer?) {
    var depth = 0;
    var i = from;
    for (; !_atLineEnd(text, i); i++) {
      if (text[i] == first) depth++;
      if (text[i] == closer && --depth == 0) return (from, i + 1);
    }
    return (from, i);
  }
  var i = from;
  while (!_atLineEnd(text, i) &&
      !_valueEnds.contains(text[i]) &&
      !(query && text[i] == '&')) {
    i++;
  }
  return (from, i);
}

bool _atLineEnd(String text, int at) =>
    at >= text.length || text.codeUnitAt(at) == 0x0a;

/// Each URL's query values and fragment in [text], masked: a sign-in's page and
/// redirect carry its code and state in the query, and a link its key in the
/// fragment. A URL is `scheme://` up to where a value ends ([_valueEnds]) or a
/// `\` (escaped JSON's quote). Its scheme, host and path stay, and each query
/// value's name, so a line still says where it went. A query part with no `=`
/// is masked whole: nothing says it is a name.
String _maskUrls(String text) {
  StringBuffer? out;
  var at = 0;
  void mask(int start, int end) {
    if (end <= start) return;
    (out ??= StringBuffer())
      ..write(text.substring(at, start))
      ..write('<redacted>');
    at = end;
  }

  for (var i = text.indexOf('://'); i >= 0; i = text.indexOf('://', i)) {
    if (i == 0 || !_isWordUnit(text.codeUnitAt(i - 1))) {
      i += 3;
      continue;
    }
    i += 3;
    while (!_atUrlEnd(text, i) && text[i] != '?' && text[i] != '#') {
      i++;
    }
    while (!_atUrlEnd(text, i) && text[i] != '#') {
      // At the `?` or `&` before a part.
      var value = ++i;
      var named = false;
      while (!_atUrlEnd(text, i) && text[i] != '&' && text[i] != '#') {
        if (!named && text[i] == '=') {
          named = true;
          value = i + 1;
        }
        i++;
      }
      mask(value, i);
    }
    if (!_atUrlEnd(text, i)) {
      final fragment = ++i;
      while (!_atUrlEnd(text, i)) {
        i++;
      }
      mask(fragment, i);
    }
  }
  final masked = out;
  if (masked == null) return text;
  return (masked..write(text.substring(at))).toString();
}

bool _atUrlEnd(String text, int at) =>
    _atLineEnd(text, at) || _valueEnds.contains(text[at]) || text[at] == '\\';

const Map<String, String> _closers = {'{': '}', '[': ']', '(': ')', '<': '>'};

const Set<String> _valueEnds = {
  ' ',
  '\t',
  '\r',
  ',',
  ';',
  '}',
  ']',
  ')',
  '"',
  "'",
};
