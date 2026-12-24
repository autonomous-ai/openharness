import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../measurement/product_measurement.dart' show newProductReceipt;
import 'sent_message_words.dart';

// Kept in step with the Desktop's (desktop/lib/state/sent_messages.dart), which opens a hidden message box.
// The phone also keeps what was typed once no box shows it, with its caret: the Desktop does not.

export 'sent_message_words.dart' show Attached;

/// The conversation's end: what was asked, and when by THIS device's clock; one not [dated], then at the latest.
typedef ConversationEnd = List<({String ask, DateTime at, bool dated})>;

/// A `session_tail` answer heard at [heardAt]; null for a refusal or no answer. A row that can't be dated is left out.
ConversationEnd? conversationEnd(
  Map<String, dynamic>? reply,
  DateTime heardAt,
) {
  final rows = reply?['rows'], now = reply?['now'];
  if (rows is! List || now is! num) return null;
  final last = reply!['lastAsk'], lastAt = reply['lastAt'];
  bool isLast(Object? row) =>
      row is Map && last is Map && row['turn'] == last['turn'];
  // Most engines date no row: the last ask is then as old as the conversation's last word. Grok dates one in whole
  // seconds: it is from any time in that second.
  Object? at(Map row) => row['at'] ?? (isLast(row) ? lastAt : null);
  DateTime here(num at) => heardAt.add(
    Duration(milliseconds: (at - now).toInt() + (at % 1000 == 0 ? 999 : 0)),
  );
  return [
    // After a long turn its ask is above the rows.
    for (final row in [if (last is Map && !rows.any(isLast)) last, ...rows])
      if (row case {'ask': final String ask})
        if (at(row) case final num at)
          (ask: ask, at: here(at), dated: row['at'] != null),
  ];
}

typedef SentLine = ({String text, bool error});

/// Where the words [sent] stand in a box that may have been typed on since: they begin it, from [from] on, and the space
/// after them goes too. Null for a box that begins with anything else, "ship items" for "ship it" too: it is not what
/// was sent.
({int start, int end})? _sentIn(String box, String sent, [int from = 0]) {
  final words = RegExp.escape(sent.trim());
  final found = RegExp('(\\s*)$words(?:\\s+|\$)').matchAsPrefix(box, from);
  return found == null
      ? null
      : (start: from + found[1]!.length, end: found.end);
}

typedef _Key = ({String machineId, String agentId});

/// What a message was refused for: the question the app heard under this id. With no id, only the turn's end closes it.
typedef _Question = ({String? id});

/// Where a message is: no ending heard and not found, in the agent's hands or the person's, or in the message box again.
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
    required this.attached,
    required this.failed,
    required this.question,
    required this.heard,
  }) : settled = heard;

  final String id, text;

  /// When it was sent, and first sent under this [id]: a line of the first copy is its line too.
  final DateTime at, since;

  /// Its text left the message box as it was sent: a send that fails puts it back.
  final bool boxed;

  /// What went into the agent's own prompt before it, and stays there when the text comes back.
  final Attached? attached;

  /// The error line of the text it came back as and is sent again: back with it if this can't go.
  String? failed;

  /// What its error line, or [failed], asks the person to answer: the line goes once that is no longer asked.
  _Question? question;

  _Place place = _Place.waiting;
  _Look look = _Look.no;

  /// Its ending was heard, or an older computer says none.
  bool heard;

  /// It has waited [SentMessages.waitShownAfter].
  bool late = false;

  /// Its text came back: the person has it, or changed or deleted it.
  bool given = false;

  /// Its line in the conversation can't be taken for another's.
  bool settled;

  /// Harness's words: why it waits, why it didn't go, or why that isn't known. Empty: only what was [attached] is said.
  String? words;

  bool get waiting => place == _Place.waiting && !heard;
  bool get gone => place == _Place.gone;
  bool get unanswered => !gone && (!heard || look != _Look.no);

  /// Whether [ask], from the conversation, is this message.
  bool isLine(String ask) {
    String folded(String text) => text.trim().replaceAll(RegExp(r'\s+'), ' ');
    final sent = folded(text);
    var said = folded(ask);
    if (attached != null) {
      // What was attached stands before the text: `[Image #1] this row`.
      final start = RegExp.escape(sent.substring(0, math.min(99, sent.length)));
      final at = said.lastIndexOf(
        RegExp('(?<![\\p{L}\\p{N}_])$start', unicode: true),
      );
      if (at > 0) said = said.substring(at);
    }
    return ask.length < SentMessages._askKept
        ? said == sent
        : sent.startsWith(said);
  }
}

class _Agent {
  _Agent(this.key);

  final _Key key;

  /// The message box's whole text. It outlives the field that shows it.
  String box = '';

  /// Where the person last left the caret in a field on [box], moved with the text since. Negative for none: the end.
  int caret = -1;

  /// When something last came back into [box], which is then never dropped for [SentMessages.maxDrafts]. Null once the
  /// box is empty.
  DateTime? backAt;

  /// What is being sent from the box and still in it, and which of that had come back: the terminal may have to be taken
  /// back first ([SentBox.send]).
  ({String text, List<_Message> back})? sending;

  /// [message] had come back, and goes again with what is being sent.
  bool sends(_Message message) => sending?.back.contains(message) ?? false;

  /// In the order they were sent. The ones back are those that stand in [box] unedited.
  final messages = <_Message>[];

  /// The error lines that stand, the newest last.
  final errors = <_Message>[];

  /// Those left in the agent's own prompt: with no text back, their error lines stand.
  Iterable<_Message> get left =>
      errors.where((message) => message.gone && !message.given);

  /// The last one known to have gone: an ask with no time of its own that reads the same is its. And the one before
  /// it, when it was only left in the agent's prompt.
  _Message? last, beforeLeft;

  bool reading = false;
  Timer? timer;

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
      for (final Match(:start, :end) in message.text.allMatches(box)) {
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
}

/// The messages this app sent and what became of them (`message_outcome`), per agent: the line over the message box, and
/// the box's own text, so that what did not go is back in it.
class SentMessages extends ChangeNotifier {
  SentMessages({
    required this.answers,
    required this.asking,
    required this.readEnd,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  /// Whether the computer says what became of a message.
  final bool Function(String machineId) answers;

  /// Whether the agent has a question open.
  final bool Function(String machineId, String agentId) asking;

  /// Reads the end of the agent's conversation; null when it can't.
  final Future<ConversationEnd?> Function(String machineId, String agentId)
  readEnd;

  final DateTime Function() _now;

  static const maxPerAgent = 20;

  /// How much typed text is kept that no box shows: for how many agents, and how many characters in all.
  static const maxDrafts = 20, maxDraftCharacters = 200000;
  static const waitShownAfter = Duration(seconds: 2);

  /// Longer than the two halves of a double tap or a double press are apart, shorter than it takes to read why.
  static const _samePress = Duration(milliseconds: 500);

  /// How much of what was asked the computer keeps (`ASK_MAX`, cli/src/lib/sessionSearch/turns.ts).
  static const _askKept = 8000;

  final _agents = <_Key, _Agent>{};
  final _boxes = <SentBox>{};

  /// [text] is being sent: the id it goes under. What the message box has of it leaves the box, until [notSent].
  String begin(
    String machineId,
    String agentId,
    String text, {
    Attached? attached,
  }) {
    final agent = _agent((machineId: machineId, agentId: agentId));
    final content = text.trimRight(), held = agent.box;
    final errors = [...agent.errors];
    final sending = content == agent.sending?.text;
    final back = sending ? agent.back.where(agent.sends).toList() : agent.back;
    if (sending) agent.sending = null;
    final same = back.where((message) => message.text == content).firstOrNull;
    if (!sending && (same != null || content == agent.returned)) {
      for (final message in same == null ? back : [same]) {
        _gone(agent, message);
      }
    } else if (content == held.trimRight()) {
      _setBox(agent, '');
    } else if (sending) {
      // More was typed under it since, or came back above it: that stays.
      for (final message in back) {
        message.place = _Place.gone;
      }
      final from = agent.blocks.lastOrNull?.end ?? 0;
      if (_sentIn(held, content, from) case final at?) {
        _splice(agent, at.start, at.end, '');
      }
    }
    // What came back and goes again, alone or with more, is this message from here on.
    final again = back.where((message) => message.place != _Place.back);
    final failed = again.where(errors.contains).lastOrNull;
    final first = same?.heard == false ? same : null;
    final now = _now();
    final message = _Message(
      id: first?.id ?? newProductReceipt(),
      text: content,
      since: first?.since ?? now,
      at: now,
      boxed: agent.box != held,
      attached:
          attached ?? again.map((one) => one.attached).nonNulls.lastOrNull,
      failed: failed == null ? null : failed.words ?? kMayNotHaveBeenSent,
      question: failed?.question,
      heard: !answers(machineId),
    );
    agent.errors.removeWhere((message) => message.place != _Place.back);
    agent.messages
      ..removeWhere(again.contains)
      ..add(message);
    if (agent.messages.length > maxPerAgent) {
      // One that went before one with a text to lose.
      final went = agent.messages.indexWhere((message) => message.gone);
      agent.messages.removeAt(math.max(0, went));
    }
    _changed(agent);
    return message.id;
  }

  /// The frame did not leave.
  void notSent(String id) {
    final (agent, message) = _find(id) ?? (null, null);
    if (agent == null || message?.place != _Place.waiting) return;
    if (message!.boxed) _putBack(agent, message);
    if (message.failed case final words?) {
      _fail(agent, message, words, message.question);
    } else if (!message.boxed || message.heard) {
      // Who sent it keeps it: the mic, a first task. On an older computer it is the person's text, as typed.
      agent.messages.remove(message);
    }
    _changed(agent);
  }

  /// A `message_outcome` from the computer.
  void outcome(String machineId, Map<String, dynamic> payload) {
    final (agent, message) =
        _find(payload['messageId'], machineId) ?? (null, null);
    final said = payload['message'], state = payload['state'];
    if (agent == null || message == null) return;
    // That it went counts whatever was heard before.
    if (message.heard && state != 'sent') return;
    final words = said is String && said.trim().isNotEmpty ? said : null;
    switch (state) {
      case 'waiting':
        // Harness has it: nothing to look for, and from here it would go twice. What the person changed is theirs.
        final theirs = message.given && message.place != _Place.back;
        _gone(agent, message);
        message
          ..place = _Place.waiting
          ..given = theirs
          ..words = words;
      case 'sent' || 'cancelled' || 'in_prompt':
        message.heard = true;
        _gone(agent, message);
        if (state == 'in_prompt') agent.beforeLeft = agent.last;
        agent.last = message;
        if (state != 'sent') agent.messages.remove(message);
        if (state == 'in_prompt') _fail(agent, message, words);
      case 'refused':
        message.heard = true;
        final _Question? question = switch (payload['question']) {
          {'id': final String id} when id.isNotEmpty => (id: id),
          final Map said when !said.containsKey('id') => (id: null),
          _ => null,
        };
        _giveBack(agent, message, words, question);
      case 'unknown':
        message
          ..heard = true
          ..words = words;
        if (!message.gone) message.look = _Look.next;
        unawaited(_read(agent));
      default:
        return;
    }
    _changed(agent);
  }

  /// The computer came back at [backAt]: what was sent before and nobody answered for is looked for once. One sent since
  /// may still wait for a turn to end, with no line yet.
  void reconnected(String machineId, DateTime backAt) {
    for (final agent in _agents.values.toList()) {
      if (agent.key.machineId != machineId) continue;
      for (final message in agent.messages) {
        if (!message.heard && !message.gone && !message.at.isAfter(backAt)) {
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

  /// The person pressed Enter in the agent's terminal: it takes what was left in the prompt, unless it answers a question.
  /// What joins a running turn starts none, and the computer says no more of it.
  void entered(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null || asking(machineId, agentId)) return;
    final left = agent.left.toList();
    if (left.isEmpty) return;
    agent.errors.removeWhere(left.contains);
    _changed(agent);
  }

  /// The agent asks question [id], or it is said again. One in another's place comes with no close of that one.
  void questionAsked(String machineId, String agentId, String id) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    _answered(agent, (question) => question.id != null && question.id != id);
  }

  /// The agent's question [id] is no longer asked, wherever it was answered. A refusal for it is always heard before.
  void questionClosed(String machineId, String agentId, Object? id) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null || id is! String) return;
    _answered(agent, (question) => question.id == id);
  }

  /// [ids] are all the questions open on the computer: any other was answered while the app was away.
  void questionsOpen(String machineId, Set<String> ids) {
    for (final agent in _agents.values.toList()) {
      if (agent.key.machineId != machineId) continue;
      _answered(
        agent,
        (question) => question.id != null && !ids.contains(question.id),
      );
    }
  }

  /// It takes the lines that asked for an answer, unless it is an earlier turn's read again ([replay]). And the person
  /// may have pressed that Enter at another computer: what was left is looked for once.
  void turnEnded(String machineId, String agentId, {bool replay = false}) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    if (!replay) _answered(agent, (_) => true);
    for (final message in agent.left) {
      message.look = _Look.next;
    }
    unawaited(_read(agent));
  }

  void agentGone(String machineId, String agentId) {
    _forget((machineId: machineId, agentId: agentId));
    notifyListeners();
  }

  /// The computer left the account.
  void machineGone(String machineId) {
    _agents.keys
        .where((key) => key.machineId == machineId)
        .toList()
        .forEach(_forget);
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
    if (agent.errors.lastOrNull case final failed?) {
      final said = failed.words ?? kMayNotHaveBeenSent;
      final left = failed.given ? failed.attached : null;
      return (
        text: left == null ? said : '$said ${attachedLeft(left)}'.trimLeft(),
        error: true,
      );
    }
    // A slash command starts no turn, so Harness is sure of it late: only its own words say that one waits.
    final waiting = [
      for (final message in agent.messages)
        if (message.waiting &&
            message.late &&
            (message.words != null || !message.text.startsWith('/')))
          message,
    ];
    return switch (waiting) {
      [] => null,
      [final one] => (text: one.words ?? kWaitingToSend, error: false),
      _ => (text: messagesWaiting(waiting.length), error: false),
    };
  }

  /// What came back and is still there.
  String? returned(String machineId, String agentId) =>
      _agents[(machineId: machineId, agentId: agentId)]?.returned;

  /// Something came back only now, whatever was typed onto it since. Send then is the second half of the press that sent
  /// it, or was meant for the next message, not a choice to send it again: an agent that has ended left a terminal, which
  /// would run it.
  bool justBack(String machineId, String agentId) {
    final backAt = _agents[(machineId: machineId, agentId: agentId)]?.backAt;
    return backAt != null &&
        // Either way: a clock set back must not hold Send.
        _now().difference(backAt).abs() < _samePress;
  }

  /// The person deletes what came back. What they typed beside it stays.
  void dropReturned(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    for (final message in agent.back) {
      _gone(agent, message);
      message.given = true;
    }
    _changed(agent);
  }

  /// What the person sent from the box is still to go; not once Harness turns out to have some of it.
  bool sending(String machineId, String agentId) =>
      _agents[(machineId: machineId, agentId: agentId)]?.sending != null;

  String box(String machineId, String agentId) =>
      _agents[(machineId: machineId, agentId: agentId)]?.box ?? '';

  /// The person changed the box's text, or moved its [caret].
  void edited(String machineId, String agentId, String text, int caret) {
    final key = (machineId: machineId, agentId: agentId);
    if (text != box(machineId, agentId)) {
      final agent = _agent(key), back = agent.back.length;
      _setBox(agent, text);
      // Not at every key typed, and never while a box is being built.
      if (text.trim().isEmpty || agent.back.length != back) _changed(agent);
    }
    _agents[key]?.caret = caret;
  }

  /// [text] went from the box to another account's agent, whose chat answers for it: no message is kept.
  void took(String machineId, String agentId, String text) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    // What was typed after it since stays.
    if (_sentIn(agent.box, text) case final at?) _splice(agent, 0, at.end, '');
  }

  /// No message box shows this agent any more.
  void closed(String machineId, String agentId) {
    final key = (machineId: machineId, agentId: agentId);
    final agent = _agents.remove(key);
    if (agent == null) return;
    // Now the one left last.
    _agents[key] = agent;
    _dropOldDrafts();
  }

  /// Keeps [maxDrafts] and [maxDraftCharacters]: the one left longest ago goes first. Not what a box shows, came back or
  /// is being sent.
  void _dropOldDrafts() {
    var drafts = 0, characters = 0;
    for (final agent in _agents.values.toList().reversed) {
      final length = agent.box.length;
      if (length == 0 ||
          agent.backAt != null ||
          agent.sending != null ||
          _shown(agent.key)) {
        continue;
      }
      // One alone too long takes no other with it.
      final fits = length <= maxDraftCharacters;
      if (fits) {
        drafts++;
        characters += length;
      }
      if (!fits || drafts > maxDrafts || characters > maxDraftCharacters) {
        _setBox(agent, '');
      }
    }
  }

  bool _shown(_Key key) => _boxes.any((box) => box._key == key);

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
      // One that is done with may still have its error line.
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
    // One that went is kept while its line could be taken for another's, or a refusal could still come.
    final open = agent.messages
        .where((message) => message.unanswered)
        .followedBy(agent.left);
    for (final message in agent.messages.where((message) => message.gone)) {
      if (!open.any((other) => other.isLine(message.text))) {
        message.settled = true;
      }
    }
    agent.messages.removeWhere(
      (message) =>
          message.gone &&
          message.heard &&
          message.settled &&
          message.look == _Look.no,
    );
    final next = agent.messages
        .where((message) => message.waiting && !message.late)
        .firstOrNull;
    agent.timer?.cancel();
    agent.timer = next == null
        ? null
        : Timer(waitShownAfter - _now().difference(next.at), () {
            next.late = true;
            _changed(agent);
          });
    notifyListeners();
  }

  /// One read at a time. What asks while one is under way may be younger than its answer, so it gets the next.
  Future<void> _read(_Agent agent) async {
    if (agent.reading) return;
    agent.reading = true;
    Iterable<_Message> asked() => agent.messages.followedBy(agent.left);
    while (asked().any((message) => message.look == _Look.next)) {
      for (final message in asked()) {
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

  /// Each line answers one message: first those that went, which have one for sure, then in the order they were sent.
  void _compare(_Agent agent, ConversationEnd end) {
    final went = agent.messages.where((message) => message.gone);
    final others = agent.messages.where((message) => !message.gone);
    for (final message in [...went, ...agent.left, ...others]) {
      final asked = message.look == _Look.now;
      if (!asked && (message.given || message.settled)) continue;
      final left = agent.left.contains(message);
      final last = !identical(agent.last, message)
          ? agent.last
          : left
          ? agent.beforeLeft
          : null;
      final line = end.indexWhere(
        (row) =>
            !row.at.isBefore(message.since) &&
            message.isLine(row.ask) &&
            (row.dated || last?.isLine(row.ask) != true),
      );
      if (line >= 0) end.removeAt(line);
      if (!asked) continue;
      message.look = _Look.no;
      if (line >= 0) {
        _gone(agent, message);
        agent.last = message;
      } else if (!left && (message.place != _Place.back || message.heard)) {
        // Why it waited is not why it may not have gone.
        _giveBack(agent, message, message.heard ? message.words : null);
      }
    }
  }

  /// It is in the agent's hands: neither its text nor an error line has a place here.
  void _gone(_Agent agent, _Message message) {
    final block = agent.blocks
        .where((block) => identical(block.message, message))
        .firstOrNull;
    // Not again with what is still to go: the person sees what is left of it.
    if (agent.sends(message)) agent.sending = null;
    message
      ..place = _Place.gone
      ..look = _Look.no
      ..given = false;
    agent.errors.remove(message);
    if (block != null) _splice(agent, block.start, block.end, '');
  }

  /// The lines whose question is [over] go, and don't come back with a send that fails. Only the lines: the text that
  /// came back stays, and is still that message.
  void _answered(_Agent agent, bool Function(_Question question) over) {
    final answered = {
      for (final message in agent.messages.followedBy(agent.errors))
        if (message.question case final question? when over(question)) message,
    };
    if (answered.isEmpty) return;
    for (final message in answered) {
      message
        ..failed = null
        ..question = null;
      // What was attached didn't come back with the text: that is still said, alone.
      if (message.attached == null) {
        agent.errors.remove(message);
      } else if (agent.errors.contains(message)) {
        message.words = '';
      } else {
        message.failed = '';
      }
    }
    _changed(agent);
  }

  void _giveBack(
    _Agent agent,
    _Message message,
    String? words, [
    _Question? question,
  ]) {
    message.look = _Look.no;
    final stood = agent.errors.contains(message);
    if (!message.given) _putBack(agent, message);
    // Not of text the person changed or deleted, once its line went.
    if (stood || !message.gone) _fail(agent, message, words, question);
  }

  void _fail(
    _Agent agent,
    _Message message,
    String? words, [
    _Question? question,
  ]) {
    message
      ..words = words
      ..question = question;
    agent.errors
      ..remove(message)
      ..add(message);
  }

  /// Above what is in the box; under the ones already back there that were sent before it, up to what the person typed or
  /// is sending.
  void _putBack(_Agent agent, _Message message) {
    final order = agent.messages.indexOf(message);
    var at = 0;
    for (final block in agent.blocks) {
      if (agent.sends(block.message) ||
          agent.messages.indexOf(block.message) > order ||
          agent.box.substring(at, block.start).trim().isNotEmpty) {
        break;
      }
      at = block.end;
    }
    message
      ..place = _Place.back
      ..given = true;
    agent.backAt = _now();
    _splice(agent, at, at, message.text);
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

  void _setBox(_Agent agent, String text, [int Function(int at)? moved]) {
    final caret = moved ?? (int at) => math.min(at, text.length);
    final stood = agent.caret < 0 ? -1 : caret(agent.caret);
    agent.box = text;
    // One the person changed is theirs now.
    final standing = {for (final block in agent.blocks) block.message};
    for (final message in agent.back) {
      if (!standing.contains(message)) message.place = _Place.gone;
    }
    if (text.trim().isEmpty) {
      agent.backAt = null;
      agent.errors.removeWhere((message) => message.given);
    }
    for (final box in _boxes) {
      if (box._key == agent.key) {
        box._show(text, caret);
      }
    }
    // Once each field has told its own ([edited]).
    agent.caret = stood;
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
    _turn(key);
    final text = _sent.box(machineId, agentId);
    final caret = _sent._agents[key]?.caret ?? -1;
    if (mounted && text.isEmpty) {
      // The text the field was made with.
      _onField();
    } else {
      _field.value = TextEditingValue(
        text: text,
        selection: TextSelection.collapsed(
          offset: caret < 0 ? text.length : caret,
        ),
      );
    }
  }

  /// Sends the field's text through [send]. It stays in the box until it goes ([SentMessages.begin]), whatever becomes of
  /// the field. False when it did not go, another is still to go, or it holds what came back only now.
  Future<bool> send(Future<bool> Function(String text) send) async {
    final agent = _sent._agent(_key!), text = _field.text;
    if (agent.sending != null ||
        _sent.justBack(agent.key.machineId, agent.key.agentId)) {
      return false;
    }
    final sending = (text: text.trimRight(), back: agent.back);
    agent.sending = sending;
    try {
      return await send(text);
    } finally {
      // Not the next one: this one may have gone from the box long ago.
      if (agent.sending == sending) agent.sending = null;
      // It did not go, and its field may have.
      _sent._dropOldDrafts();
    }
  }

  void dispose() {
    _field.removeListener(_onField);
    _turn(null);
    _sent._boxes.remove(this);
  }

  void _turn(_Key? key) {
    final left = _key;
    // First: what the field turns to is not dropped for what it leaves.
    _key = key;
    if (left == null || _sent._shown(left)) return;
    _sent.closed(left.machineId, left.agentId);
  }

  void _onField() {
    if (_key case (:final machineId, :final agentId)?) {
      final TextEditingValue(:text, :selection) = _field.value;
      _sent.edited(machineId, agentId, text, selection.extentOffset);
    }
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
