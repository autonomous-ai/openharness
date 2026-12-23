import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../measurement/product_measurement.dart' show newProductReceipt;
import 'sent_message_words.dart';

// Kept in step with the Desktop's (desktop/lib/state/sent_messages.dart), which attaches nothing.

export 'sent_message_words.dart' show Attached;

/// The conversation's end: what was asked, and when by THIS device's clock.
typedef ConversationEnd = List<({String ask, DateTime at})>;

/// A `session_tail` answer heard at [heardAt]; null for a refusal or no answer. Rows without a time are left out.
ConversationEnd? conversationEnd(
  Map<String, dynamic>? reply,
  DateTime heardAt,
) {
  final rows = reply?['rows'], now = reply?['now'], last = reply?['lastAsk'];
  if (rows is! List || now is! num) return null;
  return [
    // The whole conversation was read. [SentMessages] asks how far back the end goes, and this one goes all the way.
    if (reply?['hasMore'] != true)
      (ask: '', at: DateTime.fromMillisecondsSinceEpoch(0)),
    for (final row in [
      // After a long turn its ask is above the rows.
      if (last is Map &&
          !rows.any((row) => row is Map && row['turn'] == last['turn']))
        last,
      ...rows,
    ])
      if (row case {'ask': final String ask, 'at': final num at})
        (ask: ask, at: heardAt.add(Duration(milliseconds: (at - now).toInt()))),
  ];
}

typedef SentLine = ({String text, bool error});

typedef _Key = ({String machineId, String agentId});

/// Where a message is: no ending heard and not found, in the agent's hands, or in the message box again.
enum _Place { waiting, gone, back }

/// Whether the conversation is to be read for it: no, by the next read, or by the one under way.
enum _Look { no, next, now }

class _Message {
  _Message({
    required this.id,
    required this.text,
    required this.since,
    required this.at,
    required this.boxed,
    this.attached,
  });

  final String id, text;

  /// When it was sent, and first sent under this [id]: a line of the first copy is its line too.
  final DateTime at, since;

  /// Sent from the message box: a send that fails leaves it there.
  final bool boxed;

  /// What went into the agent's own prompt before it, and stays there when the text comes back.
  final Attached? attached;

  _Place place = _Place.waiting;
  _Look look = _Look.no;

  /// Its ending was heard, and it has waited [SentMessages.waitShownAfter].
  bool heard = false, late = false;

  /// Harness's words: why it waits, and why it isn't known.
  String? waits, unknown;

  /// What the line says of it, while it is one of [_Agent.errors].
  String error = kMayNotHaveBeenSent;

  bool get waiting => place == _Place.waiting && !heard;
}

class _Agent {
  _Agent(this.key);

  final _Key key;

  /// The message box's whole text.
  String box = '';

  /// Something came back into [box], so it outlives the field that shows it.
  bool kept = false;

  /// In the order they were sent. The ones back are those that stand in [box] unedited; of those gone, the last few stay
  /// for [SentMessages._compare].
  final messages = <_Message>[];

  /// The error lines that stand, the newest last.
  final errors = <_Message>[];

  /// Sent from the box, its text still there until its send returns.
  _Message? leaving;

  bool reading = false;
  Timer? timer;

  /// The one [timer] is for.
  _Message? timed;

  List<_Message> get back => [
    for (final message in messages)
      if (message.place == _Place.back) message,
  ];

  String? get returned =>
      back.isEmpty ? null : back.map((message) => message.text).join('\n\n');

  /// Where each one that came back stands in [box], in whole lines, from the top down.
  List<({_Message message, int start, int end})> get blocks {
    final found = <({_Message message, int start, int end})>[];
    for (final message in back) {
      for (final match in message.text.allMatches(box)) {
        final (start, end) = (match.start, match.end);
        if ((start == 0 || box[start - 1] == '\n') &&
            (end == box.length || box[end] == '\n') &&
            found.every((block) => end <= block.start || start >= block.end)) {
          found.add((message: message, start: start, end: end));
          break;
        }
      }
    }
    return found..sort((a, b) => a.start.compareTo(b.start));
  }

  /// Where the ones that came back end, with nothing of the person's between them, as far as [counts].
  int top(bool Function(_Message message) counts) {
    var end = 0;
    for (final block in blocks) {
      if (!counts(block.message) ||
          box.substring(end, block.start).trim().isNotEmpty) {
        break;
      }
      end = block.end;
    }
    return end;
  }
}

/// The messages this app sent and what became of them (`message_outcome`), per agent: the line over the message box, and
/// the box's own text, so that what did not go is back in it.
class SentMessages extends ChangeNotifier {
  SentMessages({
    required this.answers,
    required this.readEnd,
    this.onNeedsBox,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  /// Whether the computer says what became of a message.
  final bool Function(String machineId) answers;

  /// Reads the end of the agent's conversation; null when it can't.
  final Future<ConversationEnd?> Function(String machineId, String agentId)
  readEnd;

  /// Text is back, or an error stands: a hidden message box opens.
  final void Function(String machineId, String agentId)? onNeedsBox;

  final DateTime Function() _now;

  static const maxPerAgent = 20;
  static const waitShownAfter = Duration(seconds: 2);

  /// How much of what was asked the computer keeps (`ASK_MAX`, cli/src/lib/sessionSearch/turns.ts).
  static const _askKept = 8000;

  final _agents = <_Key, _Agent>{};
  final _boxes = <SentBox>{};

  /// The id [text] goes under; null when the computer says no outcomes.
  String? begin(
    String machineId,
    String agentId,
    String text, {
    Attached? attached,
  }) {
    final agent = _agent((machineId: machineId, agentId: agentId));
    final content = text.trimRight();
    final back = agent.back;
    final shown = _boxes.any((box) => box._key == agent.key);
    // All a box on screen holds; without one, all that came back (the phone's mic sends it again).
    final boxed = content == (shown ? agent.box.trimRight() : agent.returned);
    final again =
        boxed &&
            back.length == 1 &&
            back.single.text == content &&
            !back.single.heard
        ? back.single
        : null;
    agent.errors.clear();
    // From here what came back is this message's. A box on screen gives its text up when the send returns
    // ([SentBox.took]).
    if (boxed && shown) agent.messages.removeWhere(back.contains);
    if (!answers(machineId)) {
      _changed(agent);
      return null;
    }
    if (boxed && !shown) {
      for (final message in back) {
        _gone(agent, message);
      }
      agent.messages.removeWhere(back.contains);
    }
    final now = _now();
    final message = _Message(
      id: again?.id ?? newProductReceipt(),
      text: content,
      since: again?.since ?? now,
      at: now,
      boxed: boxed,
      attached: attached,
    );
    agent.messages.add(message);
    if (agent.messages.length > maxPerAgent) {
      agent.messages.remove(
        agent.messages.firstWhere(
          (message) => message.place == _Place.gone,
          orElse: () => agent.messages.first,
        ),
      );
    }
    if (boxed && shown) agent.leaving = message;
    _changed(agent);
    return message.id;
  }

  /// The frame did not leave.
  void notSent(String id) {
    final (agent, message) = _find(id) ?? (null, null);
    if (agent == null || message == null) return;
    if (!message.boxed) {
      // Who sent it keeps it: the mic, a first task.
      agent.messages.remove(message);
    } else if (identical(agent.leaving, message)) {
      agent.leaving = null;
      message.place = _Place.back;
      agent.kept = true;
      _setBox(agent, agent.box);
    } else {
      _putBack(agent, message);
    }
    _changed(agent);
  }

  /// A `message_outcome` from the computer.
  void outcome(String machineId, Map<String, dynamic> payload) {
    final (agent, message) =
        _find(payload['messageId'], machineId) ?? (null, null);
    if (agent == null || message == null || message.heard) return;
    final said = payload['message'], state = payload['state'];
    final words = said is String && said.trim().isNotEmpty ? said : null;
    switch (state) {
      case 'waiting':
        if (words == null || !message.waiting) return;
        // Harness has it, so there is nothing to look for.
        message
          ..waits = words
          ..look = _Look.no;
      case 'sent' || 'cancelled' || 'in_prompt':
        message.heard = true;
        _gone(agent, message);
        if (state != 'sent') agent.messages.remove(message);
        if (state == 'in_prompt') _fail(agent, message, words);
      case 'refused':
        message.heard = true;
        _giveBack(agent, message, words);
      case 'unknown':
        message
          ..heard = true
          ..unknown = words
          ..look = _Look.next;
        unawaited(_read(agent));
      default:
        return;
    }
    _changed(agent);
  }

  /// The computer is back: what nobody answered for is looked for once.
  void reconnected(String machineId) {
    for (final agent in _agents.values.toList()) {
      if (agent.key.machineId != machineId) continue;
      for (final message in agent.messages) {
        if (!message.heard && message.place != _Place.gone) {
          message.look = _Look.next;
        }
      }
      unawaited(_read(agent));
    }
  }

  void turnStarted(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null || agent.errors.isEmpty) return;
    agent.errors.removeWhere((message) => message.place != _Place.back);
    _changed(agent);
  }

  void agentGone(String machineId, String agentId) {
    _forget((machineId: machineId, agentId: agentId));
    notifyListeners();
  }

  /// Signed out.
  void clear() {
    _agents.keys.toList().forEach(_forget);
    notifyListeners();
  }

  SentLine? line(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return null;
    if (agent.errors.isNotEmpty) {
      return (text: agent.errors.last.error, error: true);
    }
    // A slash command starts no turn, so Harness is sure of it late: only its own words say that one waits.
    final waiting = [
      for (final message in agent.messages)
        if (message.waiting &&
            message.late &&
            (message.waits != null || !message.text.startsWith('/')))
          message,
    ];
    return switch (waiting) {
      [] => null,
      [final one] => (text: one.waits ?? kWaitingToSend, error: false),
      _ => (text: messagesWaiting(waiting.length), error: false),
    };
  }

  /// What came back and is still there.
  String? returned(String machineId, String agentId) =>
      _agents[(machineId: machineId, agentId: agentId)]?.returned;

  /// The person deletes what came back. What they typed beside it stays.
  void dropReturned(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    final back = agent.back;
    for (final message in back) {
      _gone(agent, message);
    }
    // Never sent, so no line in the conversation is theirs.
    agent.messages.removeWhere(back.contains);
    _changed(agent);
  }

  bool needsBox(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    return agent != null && (agent.errors.isNotEmpty || agent.back.isNotEmpty);
  }

  String box(String machineId, String agentId) =>
      _agents[(machineId: machineId, agentId: agentId)]?.box ?? '';

  /// The person changed the box's text.
  void edited(String machineId, String agentId, String text) {
    if (text == box(machineId, agentId)) return;
    final agent = _agent((machineId: machineId, agentId: agentId));
    (SentLine?, String?) seen() =>
        (line(machineId, agentId), returned(machineId, agentId));
    final before = seen();
    _setBox(agent, text);
    // Not at every key typed, and never while a box is being built.
    if (seen() != before) _changed(agent);
  }

  /// No message box shows this agent any more.
  void closed(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    // Its send is still under way: the text went with it, and is back if that fails.
    if (agent.leaving case final leaving?) _takeCopy(agent, leaving.text);
    if (!agent.kept) _setBox(agent, '');
  }

  @override
  void dispose() {
    for (final agent in _agents.values) {
      agent.timer?.cancel();
    }
    _agents.clear();
    super.dispose();
  }

  _Agent _agent(_Key key) => _agents.putIfAbsent(key, () => _Agent(key));

  (_Agent, _Message)? _find(Object? id, [String? machineId]) {
    for (final agent in _agents.values) {
      if (machineId != null && agent.key.machineId != machineId) continue;
      // One whose text the person changed is in no list but its error line's.
      for (final message in agent.messages.followedBy(agent.errors)) {
        if (message.id == id) return (agent, message);
      }
    }
    return null;
  }

  void _forget(_Key key) {
    _agents.remove(key)?.timer?.cancel();
    for (final box in _boxes) {
      if (box._key == key) box._show('', (_) => 0);
    }
  }

  void _changed(_Agent agent) {
    final next = agent.messages
        .where((message) => message.waiting && !message.late)
        .firstOrNull;
    if (!identical(next, agent.timed)) {
      agent.timer?.cancel();
      agent.timed = next;
      agent.timer = next == null
          ? null
          : Timer(waitShownAfter - _now().difference(next.at), () {
              next.late = true;
              _changed(agent);
            });
    }
    notifyListeners();
  }

  /// One read at a time. What asks while one is under way may be younger than its answer, so it gets the next.
  Future<void> _read(_Agent agent) async {
    if (agent.reading) return;
    agent.reading = true;
    while (agent.messages.any((message) => message.look == _Look.next)) {
      for (final message in agent.messages) {
        if (message.look == _Look.next) message.look = _Look.now;
      }
      ConversationEnd? end;
      try {
        end = await readEnd(agent.key.machineId, agent.key.agentId);
      } catch (_) {
        // As no answer: it isn't there.
      }
      if (!identical(_agents[agent.key], agent)) return;
      _compare(agent, [...?end]);
      _changed(agent);
    }
    agent.reading = false;
  }

  /// Each line answers one message, in the order they were sent.
  void _compare(_Agent agent, ConversationEnd end) {
    final from = end.firstOrNull?.at;
    for (final message in agent.messages.toList()) {
      final asked = message.look == _Look.now;
      // One already sent, or still waited for, has a line of its own that must not answer for the same words sent
      // again. One that came back has none, nor has one whose line is above what was read.
      if (!asked &&
          (message.place == _Place.back ||
              from == null ||
              from.isAfter(message.since))) {
        continue;
      }
      final line = end.indexWhere(
        (row) =>
            !row.at.isBefore(message.since) && _same(row.ask, message.text),
      );
      if (line >= 0) end.removeAt(line);
      if (!asked) continue;
      message.look = _Look.no;
      if (line >= 0) {
        _gone(agent, message);
      } else if (message.waiting || message.heard) {
        _giveBack(agent, message, message.unknown);
      }
    }
  }

  static bool _same(String ask, String text) {
    String folded(String text) => text.trim().replaceAll(RegExp(r'\s+'), ' ');
    return ask.length < _askKept
        ? folded(ask) == folded(text)
        : folded(text).startsWith(folded(ask));
  }

  /// It is in the agent's hands: neither its text nor an error line has a place here.
  void _gone(_Agent agent, _Message message) {
    final block = agent.blocks
        .where((block) => identical(block.message, message))
        .firstOrNull;
    message
      ..place = _Place.gone
      ..look = _Look.no;
    agent.errors.remove(message);
    if (block != null) _splice(agent, block.start, block.end, '');
  }

  void _giveBack(_Agent agent, _Message message, String? words) {
    message.look = _Look.no;
    if (message.place != _Place.back) _putBack(agent, message);
    _fail(agent, message, words);
  }

  void _fail(_Agent agent, _Message message, String? words) {
    final left = message.place == _Place.back ? message.attached : null;
    message.error = [
      words ?? kMayNotHaveBeenSent,
      if (left != null) attachedLeft(left),
    ].join(' ');
    agent.errors
      ..remove(message)
      ..add(message);
    onNeedsBox?.call(agent.key.machineId, agent.key.agentId);
  }

  /// Above what is in the box; among the ones already back there, where it was sent.
  void _putBack(_Agent agent, _Message message) {
    final order = agent.messages.indexOf(message);
    final at = agent.top((other) => agent.messages.indexOf(other) < order);
    message.place = _Place.back;
    agent.kept = true;
    _splice(agent, at, at, message.text);
  }

  /// [text], as it was sent, leaves the box: the person's copy, never one that came back meanwhile.
  void _takeCopy(_Agent agent, String text) {
    agent.leaving = null;
    final start = agent.box.indexOf(text, agent.top((_) => true));
    if (start >= 0) _splice(agent, start, start + text.length, '');
  }

  /// Puts [text] where [from] to [to] was, a blank line on either side; each field's caret stays by the text it is in.
  void _splice(_Agent agent, int from, int to, String text) {
    final old = agent.box;
    final head = old.substring(0, from).replaceFirst(RegExp(r'\n{1,2}$'), '');
    final tail = old.substring(to).replaceFirst(RegExp(r'^\n{1,2}'), '');
    final box = [
      head,
      text,
      tail,
    ].where((part) => part.isNotEmpty).join('\n\n');
    _setBox(
      agent,
      box,
      (at) => at < to
          ? math.min(at, head.length)
          : box.length - math.min(old.length - at, tail.length),
    );
  }

  void _setBox(_Agent agent, String text, [int Function(int at)? caret]) {
    agent.box = text;
    if (text.trim().isEmpty) {
      agent.kept = false;
      agent.errors.removeWhere((message) => message.place == _Place.back);
    }
    // One the person changed is theirs now.
    final standing = {for (final block in agent.blocks) block.message};
    agent.messages.removeWhere(
      (message) => message.place == _Place.back && !standing.contains(message),
    );
    for (final box in _boxes) {
      if (box._key == agent.key) {
        box._show(text, caret ?? (at) => math.min(at, text.length));
      }
    }
  }
}

/// Keeps one text field and its agent's box the same, both ways. Disposed before its controller.
class SentBox {
  SentBox(this._sent, this._field) {
    _sent._boxes.add(this);
    _field.addListener(_onField);
  }

  final SentMessages _sent;
  final TextEditingController _field;
  _Key? _key;

  /// On mount, and when the field turns to another agent.
  void follow(String machineId, String agentId) {
    final key = (machineId: machineId, agentId: agentId);
    if (key == _key) return;
    final mounted = _key == null;
    _leave();
    _key = key;
    final text = _sent.box(machineId, agentId);
    if (mounted && text.isEmpty) {
      // The text the field was made with.
      _onField();
    } else {
      _field.value = TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(offset: text.length),
      );
    }
  }

  /// [text] was sent: one copy of it leaves the field. Only while the field is still the agent's it was sent to.
  void took(String text) {
    final agent = _sent._agents[_key];
    if (agent == null) return;
    _sent
      .._takeCopy(agent, text)
      .._changed(agent);
  }

  void dispose() {
    _field.removeListener(_onField);
    _leave();
    _sent._boxes.remove(this);
  }

  void _leave() {
    final key = _key;
    _key = null;
    if (key == null || _sent._boxes.any((box) => box._key == key)) return;
    _sent.closed(key.machineId, key.agentId);
  }

  void _onField() {
    final key = _key;
    if (key != null) _sent.edited(key.machineId, key.agentId, _field.text);
  }

  void _show(String text, int Function(int at) caret) {
    final TextEditingValue(text: old, :selection, :composing) = _field.value;
    if (text == old) return;
    _field.value = TextEditingValue(
      text: text,
      selection: selection.isValid
          ? selection.copyWith(
              baseOffset: caret(selection.baseOffset),
              extentOffset: caret(selection.extentOffset),
            )
          : selection,
      composing: composing.isValid
          ? TextRange(start: caret(composing.start), end: caret(composing.end))
          : composing,
    );
  }
}
