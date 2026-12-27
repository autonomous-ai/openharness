/// Turning a WS frame into one log line that shows its shape, not its content.
///
/// The frames worth logging carry what people type and name (a prompt, a
/// message, a search, a tab, a folder) and the secrets they hold (a key, a
/// token, a session). A log line is written to `~/.harness/logs` and outlives
/// both, so it keeps only what happened: keys, ids, codes, numbers, counts and
/// lengths.
///
/// KEYS are kept, so a field nobody anticipated is still seen: the whole value
/// of this log is seeing fields nobody thought to name here. VALUES are
/// allowlisted: a string shows only when its key holds an id, an enum or a
/// version and the string is itself a short token, and is its length
/// otherwise. A secret-named key is blanked before anything else, so a key the
/// allowlist would show (`sessionId`) still reads `<redacted>`. [redactValue]
/// and [logToken] are exported so a test can pin the rule.
library;

/// Key names whose value must never reach the log. Broad on purpose: matching a
/// field that was not secret costs one unreadable line, missing one that was
/// costs a credential on disk.
final RegExp _secretKey = RegExp(
  r'key|token|secret|password|passphrase|credential|auth|bearer|cookie|session|email',
  caseSensitive: false,
);

/// Keys whose values are a sign-in's (#5910): the code Claude's page shows and
/// that page, the redirect it returns with, Codex's one-time code, and an OAuth
/// device sign-in's codes as its reply names them. No log file keeps one, at
/// any depth, whatever its type: a frame shows `<redacted>` for it, and
/// [maskLogText] masks it in any line a log file is written. Only Harness's
/// own error words under `code` are kept ([_harnessCodes]). The phone's
/// `lib/logging/redact.dart` holds the same list.
const Set<String> signInKeys = {
  'code',
  'callback',
  'userCode',
  'codeUrl',
  'user_code',
  'device_code',
};

/// A string a log may show as it is: an id, a code, a version. No space, so a
/// sentence never passes.
final RegExp _token = RegExp(r'^[A-Za-z0-9_.:-]{1,64}$');

/// A key shown as it is. A map keyed by content (a path, a file name) has keys
/// of any other shape, and those are content too.
final RegExp _identifierKey = RegExp(r'^[A-Za-z_][A-Za-z0-9_]{0,39}$');

/// Keys whose string value is an id, an enum or a version, besides any key
/// ending in `Id`.
const Set<String> _tokenKeys = {
  'id',
  'requestId',
  'engine',
  'status',
  'error',
  'kind',
  'type',
  'model',
  'via',
  'decided',
  'version',
  'action',
};

/// One frame payload as a log line: `{engine: codex, prompt: <27 chars>}`.
///
/// The cap is generous because of what these lines are for. An `agent_create`
/// reply carries a whole `Agent`, and a tighter cap would cut off its last
/// field, which is as likely as any to be the one somebody is reading the log
/// to find. A shown value is at most 64 characters, so one field cannot eat
/// the budget.
String summariseForLog(Object? value, {int maxLength = 1200}) {
  final text = redactValue(value);
  return text.length <= maxLength ? text : '${text.substring(0, maxLength)}…';
}

/// [value] rendered for a log by the rule above. Recurses into maps, so a
/// prompt or a secret nested a level or two down is caught too.
String redactValue(Object? value) => _render(value, holdsToken: false);

/// [value] itself when it is a short token, else its length: for a code or an
/// id whose shape is whatever the peer sent.
String logToken(Object? value) =>
    value is String && _token.hasMatch(value) ? value : _length(value);

String _length(Object? value) => '<${'$value'.length} chars>';

String _render(Object? value, {required bool holdsToken}) {
  if (value == null || value is bool || value is num) return '$value';
  if (value is Map) {
    final parts = [
      for (final entry in value.entries) _entry('${entry.key}', entry.value),
    ];
    return '{${parts.join(', ')}}';
  }
  if (value is List) {
    // Length, not contents: a list in a frame is a batch (agents, models,
    // frames) and printing it whole turns one line into a page.
    return '[${value.length} item${value.length == 1 ? '' : 's'}]';
  }
  return holdsToken ? logToken(value) : _length(value);
}

String _entry(String key, Object? value) {
  final shown = _identifierKey.hasMatch(key) ? key : _length(key);
  if (key == 'code' && _harnessCodes.contains(value)) return '$shown: $value';
  if (_secretKey.hasMatch(key) || signInKeys.contains(key)) {
    return '$shown: <redacted>';
  }
  final holdsToken = _tokenKeys.contains(key) || key.endsWith('Id');
  return '$shown: ${_render(value, holdsToken: holdsToken)}';
}

/// Anything in free-form CLI output that could be a secret, blanked.
///
/// [redactValue] above works on a decoded frame, where a secret is identified
/// by its KEY. A CLI's stdout has no keys: `harness auth status --json` prints
/// a session, and it goes into the transcript `cliLog` keeps. This is the same denylist idea applied to text — ported from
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
  // `Bearer <token>` — the shape auth takes if it ever lands in output.
  (
    pattern: RegExp(r'(Bearer\s+)[A-Za-z0-9._\-]{8,}', caseSensitive: false),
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
  // A `?…token=…` or `?…key=…` inside a logged URL. It starts only where a run
  // of name characters does, and looks for a name only in one that ends in `=`
  // and a value: tried from each `?` and each `key`, a long line of them took
  // time by its cube.
  (
    pattern: RegExp(
      r'((?<![^=\s&])(?:(?<=&)|[^=\s&?]*\?)(?=[^=\s&]*=[^\s&])'
      r'[^=\s&]*(?:token|key|secret|sig|signature)[^=\s&]*=)[^\s&]+',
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
/// UI isolate, beside its unsynced append (23-32 µs): about 3 µs for a
/// 339-character frame line, 5 µs for one holding a URL, and under 1 µs for a
/// short line (`flutter test` on a Mac, 2026-12-22).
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
