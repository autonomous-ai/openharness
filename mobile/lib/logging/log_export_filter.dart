/// What a line of the app log may say outside the phone (Settings ▸ About ▸ Export logs, #6301).
///
/// The log on disk holds names, folders, file names and errors' own words. Here a frame keeps a few fields whose value
/// is an id, a known word or a code; a line known to carry a person's text has it blanked; an error keeps its type, its
/// numbers and the fixed words of dio, `dart:io` and this app. Any other line of a tag this app writes passes as it is,
/// so **a new line with a person's text in it needs a rule in [_rules]**.
///
/// The log can hold text anybody wrote, so each expression here has one way to match: none goes back over a long line.
library;

import 'package:dio/dio.dart' show DioExceptionType;
import 'package:flutter/foundation.dart';

import '../accounts/account_sign_in.dart' show SignInStep;
import '../accounts/sign_in_page.dart' show SignInRefusal;
import '../widgets/engine_identity.dart';
import 'redact.dart';

/// What stands where a value was taken out.
const String blanked = '<…>';

/// Every tag the phone logs under, but the typing trace's: no build that ships has it. A line of any other is left out
/// and counted.
@visibleForTesting
const Set<String> exportedLogTags = {
  ...{'agents', 'answer', 'api', 'app', 'async', 'attach', 'auth', 'cache'},
  ...{'chat', 'clear', 'close', 'crash', 'desk', 'flutter', 'image'},
  ...{'interrupt', 'link', 'logs', 'messages', 'notify', 'p2p', 'pair'},
  ...{'permission', 'renderer', 'search', 'sent', 'share', 'shares'},
  ...{'sign-in', 'startup', 'store', 'swarm', 'voice', 'ws'},
};

/// One per file: it remembers the line before, for what may follow it.
class LogExportFilter {
  /// Timed lines of an unknown tag, or that the filter failed on.
  int unknownLines = 0;

  /// Lines with no time that were left out: a frame of code we do not know, or, on a day from before a record was one
  /// line, the rest of an error's words or of a value.
  int errorTextLines = 0;

  /// Only an error is written with its stack, so frames under any other line are somebody's text.
  bool _underError = false;
  bool _underDio = false;

  /// [line] as it may leave the phone, or null.
  String? line(String line) {
    final underDio = _underDio;
    _underDio = false;
    try {
      final head = _timed.matchAsPrefix(line);
      if (head == null) {
        if (_underError && _stackFrame.hasMatch(line)) return _masked(line);
        // A day from before a record was one line: what dio wraps, the `SocketException` with its errno, is there.
        if (underDio && line.startsWith('Error: ')) {
          return _masked('Error: ${errorForExport(line.substring(7))}');
        }
        errorTextLines++;
        return null;
      }
      _underError = false;
      final space = line.indexOf(' ', head.end);
      final tag = line.substring(head.end, space < 0 ? line.length : space);
      if (!exportedLogTags.contains(tag)) {
        unknownLines++;
        return null;
      }
      _underError = head[1] == 'ERROR';
      // The tag is padded to 7 and a space (`FileAppLog`).
      final start = head.end + (tag.length < 7 ? 7 : tag.length) + 1;
      if (start >= line.length) return line;
      final end = _copies.firstMatch(line)?.start ?? line.length;
      final split = line.indexOf('  err=', start);
      final message = line.substring(start, split < 0 ? end : split);
      final error = split < 0 ? '' : line.substring(split + 6, end);
      _underDio = '$message $error'.contains(' DioException [');
      return _masked(
        '${line.substring(0, start)}${_message(tag, message)}'
        '${split < 0 ? '' : '  err=${errorForExport(error)}'}${line.substring(end)}',
      );
    } catch (_) {
      unknownLines++;
      return null;
    }
  }
}

final _timed = RegExp(
  r'\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] (DEBUG|INFO |WARN |ERROR) ',
);
final _copies = RegExp(r'  \[\+\d{1,9} identical since the last copy\]$');

/// Whose frames say where a fault of ours is. Any other package's name can be somebody's text.
const _ownCode =
    'harness_mobile|flutter|dio|web_socket_channel|xterm|flutter_riverpod|flutter_webrtc|record';
final _stackFrame = RegExp(
  r'^    (?:<asynchronous suspension>|#\d{1,5} +(?:(?:new|get|set) )?'
  r'(?:<anonymous closure>|[\w$.=+*/%&|^~\[\]<>-]){1,200} '
  '\\((?:dart:[a-z][\\w-]*|package:(?:$_ownCode)(?=/))'
  r'(?:/[\w./+-]{1,200})?(?::\d{1,7}){0,2}\))$',
);

String _masked(String text) => maskLogText(redactSecretsInText(text));

String _message(String tag, String message) {
  if (tag == 'api') return _request(message);
  if (tag == 'ws' && _arrows.contains(message[0])) return _frame(message);
  if (tag == 'attach' && _attachOwn.hasMatch(message)) return message;
  for (final rule in _rules) {
    if (rule.tag != tag) continue;
    final from = rule.before.matchAsPrefix(message)?.end;
    if (from == null) continue;
    // The line's own words after the text, where they end the line. None: an older day's, cut at a line break.
    final to = rule.after?.allMatches(message, from).firstOrNull?.start;
    return message.substring(0, from) +
        rule.keep(message.substring(from, to ?? message.length)) +
        message.substring(to ?? message.length);
  }
  // The app's longest line of its own is about 700: a longer one holds what somebody sent.
  return message.length > 1000 ? blanked : message;
}

/// The lines that carry a person's text, or what a computer or a server answered: between [before], which starts the
/// line, and [after], which ends it, only what `keep` gives stays.
typedef _Rule = ({
  String tag,
  Pattern before,
  RegExp? after,
  String Function(String text) keep,
});

final List<_Rule> _rules = [
  _rule('attach', '', _blank, after: r' did not reach [0-9a-f-]{8,36}$'),
  _rule('store', '', _blank, after: r'\.json not written · \w{1,60}$'),
  _rule('agents', r'change agent \S{1,8}: stopped: ', _blank),
  _rule(
    'agents',
    r'change agent \S{1,8}: close reply lost \(',
    errorForExport,
    after: r'\); asking the machine whether it stopped$',
  ),
  _rule(
    'agents',
    r'change agent \S{1,8}: close refused \(',
    _code,
    after: r'\)$',
  ),
  _rule('chat', 'an answer is shown plain: ', _only(_plainAnswer)),
  _rule('swarm', 'leftovers not all removed: ', _only(_types)),
  _rule('ws', r'replacing connection [\w-]{1,64} \(was ', _blank),
  _rule('ws', r'machine_select refused for [\w-]{1,64}: ', _code),
  // The relay or the computer says a frame's type.
  _rule(
    'ws',
    r'large frame · \d{1,9}KB ',
    _only(RegExp('^$_frameType\$')),
    after: r' · decoded off-thread in \d{1,9}ms, handled in \d{1,9}ms · [\w-]{1,8}$',
  ),
  _rule(
    'p2p',
    'late relay frame · stream=.{0,8}? (?=")',
    _only(RegExp('^"$_frameType"\$')),
    after: r' n=(?:\d{1,15}|null)(?: < \d{1,15})? · kept on p2p · machine=\w{1,8}$',
  ),
  _rule('desk', r'(?:first )?read failed: ', errorForExport),
  _rule(
    'desk',
    r'write failed \(\d{1,9} ops, retry in \d{1,9}s\): ',
    errorForExport,
  ),
  _rule('pair', r'pairing by code with [\w-]{1,64} threw: ', errorForExport),
  _rule('pair', 'pairing by code failed: ', _code),
  _rule(
    'sign-in',
    r'[a-z]{1,20} · ',
    (text) => _steps.contains(text) ? text : _code(text),
  ),
  _rule(
    'p2p',
    r'(?:gave up ·|demoted ·|[a-z]{1,20} [a-z]{1,20} · attempt=\d{1,9} \+\d{1,9}ms) reason=',
    _only(_linkEnd),
    after: r' · machine=\w{1,8}$',
  ),
];

_Rule _rule(
  String tag,
  String before,
  String Function(String text) keep, {
  String? after,
}) => (
  tag: tag,
  before: RegExp(before),
  after: after == null ? null : RegExp(after),
  keep: keep,
);

String _blank(String _) => blanked;
String _code(String text) => _known(text) ? text : blanked;
String Function(String) _only(RegExp form) =>
    (text) => form.hasMatch(text) ? text : blanked;

const _type = r'_?(?:[A-Z][A-Za-z]{0,60})?(?:Exception|Error)';
final _types = RegExp('^$_type(?:, $_type){0,9}\$');
final _plainAnswer = RegExp(
  '^(?:a part of it was not drawn|$_type at '
  r'(?:an unknown place|package:[a-z0-9_]{1,60}/[\w/.-]{1,200}\.dart))$',
);

/// The computer's own word may be the reason (`p2p_abort`): a code, or one of the three single words.
final _linkEnd = RegExp(
  r'^(?:closed|superseded|unknown|[a-z0-9]{1,30}(?:_[a-z0-9]{1,30}){1,6})(?: streams=\d{1,9}| after=\d{1,9}ms — terminals stay on the ws relay)?$',
);
final _steps = {
  for (final step in SignInStep.values) step.name,
  for (final reason in SignInRefusal.values) 'page refused · ${reason.name}',
};

/// The other lines under `attach`: a file's name can start as one of them does, so they pass whole or not at all.
final _attachOwn = RegExp(
  r'^(?:waiting on [0-9a-f-]{8,36} for \d{1,9} file\(s\)|[0-9a-f-]{8,36} never took input|'
  r'\d{1,9} file\(s\) in [0-9a-f-]{8,36}; sending task|'
  r'taking control of [0-9a-f-]{8,36} to hand it its files|row done — terminal let go|'
  r'terminal not (?:watched at send — watching it again|ours at send — taking it back|'
  r'back in 6s — (?:nothing taken|take kept)))$',
);

/// `GET /api/machines/<id> → 200 (118ms)`: no scheme, host or query, and of the path only ids and route words.
String _request(String message) {
  final line = _requestLine.firstMatch(message);
  if (line == null) return blanked;
  final path = line[2]!
      .replaceFirst(RegExp('^[a-z]{1,10}://[^/?#]*'), '')
      .split(RegExp('[?#]'))
      .first
      .split('/')
      .map(
        (part) => part.isEmpty || _route.hasMatch(part) || _id.hasMatch(part)
            ? part
            : blanked,
      );
  return '${line[1]} ${path.join('/')} → ${line[3]}';
}

final _requestLine = RegExp(
  r'^([A-Z]{3,7}) (\S+) → ((?:\d{3}|null|failed)(?: \(\d{1,9}ms\))?)$',
);
final _route = RegExp(r'^[a-z][a-z0-9-]{0,30}$');

const _arrows = {'→', '←', '↓'};
const _frameType = '[a-z][a-z0-9_]{0,63}';
final _frameLine = RegExp('^. ($_frameType)(?:\$| (?=(.*)\$))', dotAll: true);
final _field = RegExp(
  r'(?:\{|, )(id|agentId|requestId|machineId|status|state|engine|error|code|reason|launch|terminal): ([^,{}]{0,80})',
);

/// A frame's direction, type and few fields. A value can forge a field, but only one that passes the same check.
String _frame(String message) {
  final line = _frameLine.firstMatch(message);
  final rest = line?[2] ?? '';
  if (line == null ||
      !(rest.isEmpty ||
          rest == 'failed' ||
          rest[0] == '{' ||
          _id.hasMatch(rest))) {
    return '${message[0]} $blanked';
  }
  if (!rest.startsWith('{')) return message;
  final fields = <String>[];
  for (final field in _field.allMatches(rest)) {
    final value = field[2]!;
    final next = field.end < rest.length ? rest[field.end] : '';
    // A map: its own fields come next.
    if (value.isEmpty && next == '{') continue;
    final kept = field[1]!.toLowerCase().endsWith('id')
        ? _madeId.hasMatch(value) ||
              _id.hasMatch(value) && value.contains(RegExp('[^0-9]'))
        : _known(value);
    final whole = next == ',' || next == '}';
    fields.add(
      '${field[1]}: ${whole && (kept || value == '<redacted>') ? value : blanked}',
    );
  }
  return '${message[0]} ${line[1]} {${fields.join(', ')}}';
}

bool _known(String value) =>
    _words.contains(value) ||
    value == kTerminalEngine ||
    allEngines.any((engine) => engine.id == value) ||
    _id.hasMatch(value) ||
    _codeOrNumber.hasMatch(value);

final _id = RegExp(
  r'^(?:(?:dsk_)?[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8})$',
);

/// None, or an id the computer makes of a word and hex digits: a question's, a dialog's, a cloud agent's.
final _madeId = RegExp(
  r'^(?:null|(?:q|qu|d)_[0-9a-f]{8}|cloud_(?:[0-9a-f]{16}|q_[0-9a-f]{12}))$',
);
final _codeOrNumber = RegExp(
  r'^(?:[A-Z][A-Z0-9]{0,40}_[A-Z0-9_]{1,60}(?::\d{1,5})?|-?\d{1,15}(?:\.\d{1,9})?)$',
);
final Set<String> _words = {
  ...'true false null active asleep awake busy cancelled closed completed connected connecting created'
      .split(' '),
  ...'delivered disconnected done error failed gone held idle live missing offline ok online pending'
      .split(' '),
  ...'queued ready rejected running sent starting stopped succeeded success unavailable unknown waiting'
      .split(' '),
  ...'working ALREADY BUSY CANCELLED ENDED FAILED FORBIDDEN HELD INTERNAL OFFLINE REFUSED STOPPED'
      .split(' '),
  ...'TIMEOUT UNAUTHORIZED UNAVAILABLE UNREACHABLE UNSUPPORTED'.split(' '),
};

/// What stays of an error's first line: its type, then each thing in [_facts], and [blanked] for all between them.
@visibleForTesting
String errorForExport(String text) {
  // The `api` line has only the kind of an error dio has no words for.
  final kind = DioExceptionType.values.any((type) => type.name == text);
  if (kind || _known(text)) return text;
  final reply = _reply.matchAsPrefix(text);
  if (reply != null && _known(reply[2]!)) return reply[1]!;
  // The words after it are the text it failed on.
  final format = text.indexOf('FormatException');
  final known = format < 0 ? text : text.substring(0, format + 15);
  var at = _errorType.matchAsPrefix(known)?.end ?? 0;
  final out = StringBuffer(known.substring(0, at));
  for (final fact in _facts.allMatches(known, at)) {
    out.write(_between(known.substring(at, fact.start), last: false));
    out.write(fact[0]);
    at = fact.end;
  }
  out.write(_between(known.substring(at), last: true));
  return '$out';
}

String _between(String text, {required bool last}) {
  final marks = _marks.matchAsPrefix(text)!.end;
  if (marks == text.length) return text;
  return '${text.substring(0, marks)}$blanked${last ? '' : ' '}';
}

final _marks = RegExp(r'[ :;,.()—]*');

/// `WsRequestFailure`: its frame's type and its code. Its detail is what a computer said.
final _reply = RegExp(
  r'([a-z][a-z0-9]{0,30}_[a-z0-9_]{1,60}: ([A-Z0-9_]{1,60}))(?=$| — )',
);
final _errorType = RegExp(
  r'DioException \[(?:(?:connection|send|receive|transform) timeout|bad certificate|bad response|'
  r'request cancelled|connection error|unknown)\]|TimeoutException after(?= \d)|'
  r'PlatformException\((?:-?\d{1,9}|[A-Z]{1,30}_[A-Z_]{1,60}|[a-z]{1,30}[_-][a-z_-]{1,60})(?=,)|'
  // Dart prints these of its own errors with words for a type.
  '(?:$_type|Bad state|Unsupported operation|Invalid argument(?:\\(s\\))?|Assertion failed|Stack Overflow|'
  'Out of Memory)(?=\$|:| ?\\()',
);
final _facts = RegExp(
  [
    r'\b\d{1,4}:\d\d:\d\d(?:\.\d{1,6})?\b',
    r'\berrno = -?\d{1,9}\b',
    r'\bstatus code of \d{3}\b',
    r'\bHTTP status code: (?:\d{3}\b|<redacted>)',
    r'\bRequest failed \(\d{3}\)',
    r'\bWS request (?:timed out|already waiting|could not be sent): [a-z][a-z0-9_]{0,63}\b',
    r"'package:(?:flutter|harness_mobile)/[\w/.]{1,200}\.dart': Failed assertion: line \d{1,6} pos \d{1,6}",
    "type '$_dartType' is not a subtype of type '$_dartType'",
    r'\b(?:Not in inclusive range \d{1,9}\.\.\d{1,9}|(?:Only valid value is|index should be less than) \d{1,9}|'
        r'Valid value range is empty|index must not be negative|no indices are valid): -?\d{1,9}\b',
    r'\b(?:Socket|WebSocket|Handshake|Tls|Http|Timeout|Format)Exception\b|\bOS Error\b',
    r'\bThe request (?:connection )?took longer than\b|\bto (?:send|receive|transform) data\b',
    r'\bThe (?:connection errored|certificate of the response is not approved|request was manually cancelled)\b',
    r'\bConnection (?:refused|reset by peer|timed out|closed before full header was received|closed|failed)\b',
    r'\bFailed host lookup\b|\bNo address associated with hostname\b|\bNo route to host\b|\bBroken pipe\b',
    r'\bNetwork is (?:unreachable|down)\b|\bOperation timed out\b|\bSoftware caused connection abort\b',
    r'\bHandshake error in client\b|\bCERTIFICATE_VERIFY_FAILED\b|\bwas not upgraded to websocket\b',
    r'\bFuture (?:not completed|already completed)\b|\bNo element\b|\bCannot add event after closing\b',
    r'\bNull check operator used on a null value\b|\bConcurrent modification during iteration\b',
    r'\bE2EE session is not ready for [a-z][a-z0-9_]{0,63}\b',
    r'\bWS (?:closed|(?:transport )?is not connected)\b|\bWebSocket credential is missing\b|\brelay session is gone\b',
    r'\bCould not (?:reach Harness|renew your sign-in)\b|\bYour sign-in expired\b|\bNot signed in\b',
    r'\bthe upload ran out of time\b',
  ].join('|'),
);
const _dartType =
    r'(?:Null|String|int|double|bool|num|List<(?:dynamic|Object\?)>|_?Map<String, (?:dynamic|Object\?)>)\??';
