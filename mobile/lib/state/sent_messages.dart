import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart' show listEquals, mergeSort;
import 'package:flutter/widgets.dart';

import '../chat/teammate_message.dart' show headIdOf;
import '../logging/app_log.dart';
import '../measurement/product_measurement.dart' show newProductReceipt;
import '../terminal/terminal_session.dart' show UploadEnd;
import 'box_attachments.dart';
import 'sent_message_words.dart';
import 'waiting_messages_store.dart';

// Kept in step with the Desktop's (desktop/lib/state/sent_messages.dart), which opens a hidden message box.
// The phone also keeps what was typed once no box shows it, with its caret, and what waits: a message `sent` into a
// running turn is only in the agent's own queue, so here it is done with once its line is in the conversation (#6149).
// The Desktop, which shows the terminal and that queue in it, is done with it at `sent`.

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

/// How many pages of a conversation are read for one look.
const _pagesRead = 8;

/// The [conversationEnd] that goes back to [since], by THIS device's [clock]: [read] gives the last page, or the one before a
/// turn. No further than the rows are dated, nor than [_pagesRead]. Null when a page can't be read.
Future<ConversationEnd?> conversationBackTo(
  DateTime since,
  DateTime Function() clock,
  Future<Map<String, dynamic>> Function(int? beforeTurn) read,
) async {
  final last = await read(null), heardAt = clock();
  final end = last['rows'], now = last['now'];
  if (end is! List || now is! num) return null;
  final from = now - heardAt.difference(since).inMilliseconds;
  List<Object?> rows = end;
  var more = last['hasMore'] == true;
  for (var pages = 1; more && pages < _pagesRead; pages++) {
    final turn = switch (rows.firstOrNull) {
      {'turn': final int turn, 'at': final num at} when at >= from => turn,
      _ => null,
    };
    if (turn == null) break;
    final page = await read(turn), older = page['rows'];
    if (older is! List) return null;
    rows = [...older, ...rows];
    more = page['hasMore'] == true;
  }
  return conversationEnd({...last, 'rows': rows}, heardAt);
}

typedef SentLine = ({String text, bool error});

/// A message not read yet, as the chat shows it. [says] that it waits is false while the line over the box gives its
/// reason, or says that it was left in the agent's own prompt.
typedef WaitingRow = ({String id, String text, bool says});

/// The engine's own marks in a line: around a paste, and for a picture before the words.
final _marks = RegExp('</?pasted_content\\b[^>]*>|${pictureMark.pattern}');

/// [text] as two of the same are compared: its words, whatever the space between them.
String _folded(String text) =>
    text.replaceAll(_marks, ' ').trim().replaceAll(RegExp(r'\s+'), ' ');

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

/// Where a message is: neither read, as far as is known, nor ended; done with, or the person's; or in the message box
/// again.
enum _Place { waiting, gone, back }

/// The computer's last word on a message: none that counts now; that Harness has it still; that it went, into a running
/// turn, so into the agent's own queue; or how it ended, taken as told where an older computer says nothing.
enum _State { untold, held, sent, ended }

/// How an agent is heard to rest: its turn ended; its computer says no turn runs, as it does at a compaction's start too; or
/// only that it sees no work, with a turn left open, for which it says of the screen that it works for good.
enum AgentRest { ended, idle, unknown }

/// What an agent's screen shows: work, a question, or words being typed into it; rest; or rest with what waited put back in
/// its own prompt.
enum AgentScreen { busy, rests, draft }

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
    required this.session,
    required this.failed,
    required this.question,
    required this.state,
  }) : settled = state == _State.ended,
       open = state != _State.ended;

  final String id, text;

  /// When it was sent, and first sent under this [id]: a line of the first copy is its line too.
  final DateTime at, since;

  /// Its text left the message box as it was sent: a send that fails puts it back.
  final bool boxed;

  /// What went into the agent's own prompt before it, and stays there when the text comes back.
  final Attached? attached;

  /// The conversation it was first sent in: after a `/clear` its line is there, and not in the agent's own.
  final String? session;

  /// The error line of the text it came back as and is sent again: back with it if this can't go.
  String? failed;

  /// What its error line, or [failed], asks the person to answer: the line goes once that is no longer asked.
  _Question? question;

  _Place place = _Place.waiting;
  _Look look = _Look.no;

  _State state;

  /// Its own line in the conversation may still come, wherever its text is by now.
  bool open;

  /// When a turn began that may be its own, though the start's words don't tell ([SentMessages.turnStarted]).
  DateTime? begunAt;

  /// When the agent was seen at rest with it in its own prompt: whatever was asked later began a turn, which took what
  /// was there.
  DateTime? leftAt;

  /// It has waited [SentMessages.waitShownAfter].
  bool late = false;

  /// It shows as waiting in the chat, once it does: it was sent while the agent worked, or is [late].
  bool row = false;

  /// From the phone's disk, and not looked for since: it may have been read, so it doesn't show yet.
  bool unseen = false;

  /// Its text came back: the person has it, or changed or deleted it.
  bool given = false;

  /// Its line in the conversation can't be taken for another's.
  bool settled;

  /// Harness's words: why it waits, why it didn't go, or why that isn't known. Empty: only what was [attached] is said.
  String? words;

  bool get held => state == _State.held;
  bool get sent => state == _State.sent;
  bool get heard => state == _State.ended;

  /// Harness has not said yet that it went.
  bool get waiting => place == _Place.waiting && !heard && !sent && !unseen;
  bool get gone => place == _Place.gone;

  /// It may be in the agent's own queue: an agent at rest that has not read it never took it.
  bool get queued => place == _Place.waiting && open && row && !held;

  /// It may have been read, and nothing said so: one just `sent` too, before it has a row.
  bool get mayBeRead => queued || place == _Place.waiting && open && sent;

  /// For the agent's program or its shell. Some leave no line that could end them, so none has a row.
  bool get command => text.startsWith('/') || text.startsWith('!');

  late final folded = _folded(text);

  /// Whether [ask], from the conversation, is this message. One with a teammate's head in it is a message Harness typed
  /// (#6168): it is this one only word for word, never by its end or start.
  bool isLine(String ask) {
    var said = _folded(ask);
    if (said.isEmpty) return false;
    if (headIdOf(ask) != null) return said == folded;
    if (attached != null) {
      // What was attached stands before the text: `/tmp/notes.md this row`.
      final start = RegExp.escape(
        folded.substring(0, math.min(99, folded.length)),
      );
      final at = said.lastIndexOf(
        RegExp('(?<![\\p{L}\\p{N}_])$start', unicode: true),
      );
      if (at > 0) said = said.substring(at);
    }
    return said == folded ||
        (ask.length >= SentMessages._askKept && folded.startsWith(said)) ||
        // Behind a draft in the agent's own box, by the computer's rule for it (`sentBehind`,
        // cli/src/engines/kit/submission.ts): fewer letters may end another's.
        (folded.length >= 12 && said.endsWith(' $folded'));
  }
}

class _Agent {
  _Agent(this.key, VoidCallback changed, DateTime Function() now)
    : attachments = BoxAttachments(changed, now: now);

  final _Key key;

  /// The pictures and files in the message box, over [box].
  final BoxAttachments attachments;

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

  /// The last ones sent, those done with too: a line of theirs said once more is not somebody else's.
  final went = <_Message>[];

  /// The error lines that stand, the newest last.
  final errors = <_Message>[];

  /// Those left in the agent's own prompt, in the order they were sent: with no text back, their error lines stand, and
  /// with each its row, if it had one.
  List<_Message> get left {
    final left = [
      for (final message in errors)
        if (message.gone && !message.given) message,
    ];
    mergeSort(left, compare: (a, b) => a.at.compareTo(b.at));
    return left;
  }

  /// The last one known to have gone: an ask with no time of its own that reads the same is its. And the one before it,
  /// when it was only left in the agent's prompt.
  _Message? last, beforeLeft;

  /// The look under way: complete once what the conversation has was compared. What it found may then still wait for the
  /// chat to read its line.
  Completer<void>? looking;

  /// What waits is to be looked for though nothing says that it was not taken: only what is found counts.
  bool due = false;
  Timer? timer;

  /// The last turn's start: some engines say its words once more, as a line of its own.
  ({String text, DateTime at})? start;

  /// Counts to the look for what waits, since the agent was last heard to rest, by [rest].
  Timer? count;
  AgentRest rest = AgentRest.unknown;

  /// When it had rested to the end of [count], or its engine was gone, with no work heard since: what was sent before and
  /// is not in the conversation was not taken. With a [draft], it is in the agent's own prompt ([AgentScreen.draft]).
  ({DateTime since, bool draft})? rests;

  /// Those whose own line may still come.
  Iterable<_Message> get open => messages.where((message) => message.open);

  bool get mayBeRead => messages.any((message) => message.mayBeRead);

  /// The messages of [among] that [line] is: the earliest one whose words it is, or several sent one after another that
  /// it has one under the other, as Codex sends what an Esc gave back, or one right behind the other's words, as the
  /// computer types a message behind this app's own words it finds in the agent's box, and both go as one turn (#6217).
  List<_Message> linesOf(String line, Iterable<_Message> among) {
    final open = among.toList(), said = _folded(line);
    if (open.isEmpty || said.isEmpty) return const [];
    // One message's words whole are that message, never shorter ones joined: "fix" and "it" are not "fix it".
    final whole = open.where((message) => message.folded == said).firstOrNull;
    if (whole != null) return [whole];
    for (var first = 0; first < open.length; first++) {
      // How much of [said] the messages from [first] on are, so far.
      var at = 0;
      for (var last = first; last < open.length; last++) {
        final words = open[last].folded;
        if (words.isEmpty) break;
        if (last > first) {
          if (said.startsWith(' ', at)) {
            at++;
          } else if (!open[last - 1].sent) {
            // Right behind another's words only where the computer may have left those in the box: told sent, and with
            // no line yet.
            break;
          }
        }
        if (!said.startsWith(words, at)) break;
        at += words.length;
        if (at == said.length) return open.sublist(first, last + 1);
      }
    }
    return open.where((message) => message.isLine(line)).take(1).toList();
  }

  /// [line] may be somebody else's, which took what was pasted from here: those of [among], or all of them.
  void takenBy(String line, [List<BoxAttachment>? among]) {
    if (linesOf(line, {...messages, ...went}).isEmpty) {
      attachments.takenBy(line, among);
    }
  }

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
    required this.atWork,
    required this.session,
    required this.readEnd,
    required this.lineRead,
    required this.screen,
    this.store,
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  /// Whether the computer says what became of a message.
  final bool Function(String machineId) answers;

  /// Whether the agent has a question open.
  final bool Function(String machineId, String agentId) asking;

  /// Whether the chat shows the agent at work.
  final bool Function(String machineId, String agentId) atWork;

  /// The conversation the agent is in; null while it has none.
  final String? Function(String machineId, String agentId) session;

  /// Reads the end of the agent's conversation and of the others in [sessions], back to [since]; null when it can't.
  final Future<ConversationEnd?> Function(
    String machineId,
    String agentId,
    DateTime since,
    Set<String> sessions,
  )
  readEnd;

  /// Reads the agent's chat again: true once it has what the conversation has, or none is open.
  final Future<bool> Function(String machineId, String agentId) lineRead;

  /// Asks the computer what the agent's screen shows; null when it can't tell.
  final Future<AgentScreen?> Function(String machineId, String agentId) screen;

  /// Where what waits is kept while the app is closed.
  final WaitingMessagesStore? store;

  final DateTime Function() _now;

  static const maxPerAgent = 20;

  /// How much typed text is kept that no box shows: for how many agents, and how many characters in all.
  static const maxDrafts = 20, maxDraftCharacters = 200000;
  static const waitShownAfter = Duration(seconds: 2);

  /// How long an agent rests before what waits is looked for: once its screen rests too; and with no word of it but that no
  /// work is seen, or a screen that can't be told.
  static const restsAfter = Duration(seconds: 30),
      unseenAfter = Duration(seconds: 60);

  /// A turn's start and the same words said again as its line come together.
  static const _sameLine = Duration(milliseconds: 500);

  /// Longer than the two halves of a double tap or a double press are apart, shorter than it takes to read why.
  static const _samePress = Duration(milliseconds: 500);

  /// How much of what was asked the computer keeps (`ASK_MAX`, cli/src/lib/sessionSearch/turns.ts).
  static const _askKept = 8000;

  final _agents = <_Key, _Agent>{};
  final _boxes = <SentBox>{};

  /// What [store] was last given.
  List<WaitingMessage> _kept = const [];

  /// How often everything was let go: a [restore] begun before keeps nothing.
  int _cleared = 0;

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
        // The person has it still: refused after all, it is not back a second time.
        message.given = true;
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
    final first = same?.heard == false && same?.sent == false ? same : null;
    final now = _now();
    final message = _Message(
      id: first?.id ?? newProductReceipt(),
      text: content,
      since: first?.since ?? now,
      at: now,
      boxed: agent.box != held,
      attached:
          attached ??
          agent.attachments.inPrompt.lastOrNull?.what ??
          again.map((one) => one.attached).nonNulls.lastOrNull,
      session: first?.session ?? session(machineId, agentId),
      failed: failed == null ? null : failed.words ?? kMayNotHaveBeenSent,
      question: failed?.question,
      state: answers(machineId) ? _State.untold : _State.ended,
    );
    message.row = atWork(machineId, agentId) && _mayWait(agent, message);
    agent.errors.removeWhere((message) => message.place != _Place.back);
    agent.messages
      // A first copy that may still be read stays, for its own line to end: not under the same id, which goes once.
      ..removeWhere(
        (one) => again.contains(one) && (!one.open || identical(one, first)),
      )
      ..add(message);
    if (agent.messages.length > maxPerAgent) {
      // One that went before one with a text to lose.
      final went = agent.messages.indexWhere(
        (message) => message.gone || message.sent,
      );
      agent.messages.removeAt(math.max(0, went));
    }
    agent.went.add(message);
    if (agent.went.length > maxPerAgent) agent.went.removeAt(0);
    // The agent has not rested since this one.
    if (agent.count != null) _count(agent, agent.rest);
    _changed(agent);
    return message.id;
  }

  /// The frame did not leave.
  void notSent(String id) {
    final (agent, message) = _find(id) ?? (null, null);
    if (agent == null || message?.place != _Place.waiting || message!.sent) {
      return;
    }
    // Under this id nothing ever went: the same words in the conversation are another's.
    if (message.since == message.at) message.open = false;
    if (message.boxed) _putBack(agent, message);
    final failed = message.failed;
    if (failed != null) _fail(agent, message, failed, message.question);
    // Who sent it keeps it: the mic, a first task, a box changed meanwhile. On an older computer it is the person's text, as
    // typed.
    if (!message.boxed || failed == null && message.heard) {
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
    // That it went counts whatever was heard before, and no word after it.
    if (message.sent || message.heard && state != 'sent') return;
    final words = said is String && said.trim().isNotEmpty ? said : null;
    switch (state) {
      case 'waiting':
        // Harness has it: nothing to look for, and from here it would go twice.
        _waitOn(agent, message);
        message
          ..open = true
          ..state = _State.held
          ..words = words;
      case 'sent' when _onlyQueued(message):
        _waitOn(agent, message);
        message
          ..state = _State.sent
          ..row = message.row || message.late
          ..words = null;
      case 'sent' || 'cancelled':
        message.state = _State.ended;
        _read(agent, message);
        agent.last = message;
        if (state != 'sent') agent.messages.remove(message);
      case 'in_prompt':
        _inPrompt(agent, message, words);
      case 'refused':
        message
          ..state = _State.ended
          ..open = false;
        final _Question? question = switch (payload['question']) {
          {'id': final String id} when id.isNotEmpty => (id: id),
          final Map said when !said.containsKey('id') => (id: null),
          _ => null,
        };
        _giveBack(agent, message, words, question);
      case 'unknown':
        message
          ..state = _State.ended
          ..words = words;
        if (!message.gone) message.look = _Look.next;
        unawaited(_look(agent));
      default:
        return;
    }
    _changed(agent);
  }

  /// The computer came back at [backAt], and has listed its agents, those [resting] with how: what was sent before and
  /// not read, as far as is known, is looked for once. One sent since may still wait for a turn to end, with no line yet.
  void reconnected(
    String machineId,
    DateTime backAt, {
    Map<String, AgentRest> resting = const {},
  }) {
    for (final agent in _agents.values.toList()) {
      final (machineId: machine, :agentId) = agent.key;
      if (machine != machineId) continue;
      // What was heard before may be over.
      if (resting[agentId] case final rest?) {
        agent.rests = null;
        rested(machineId, agentId, rest);
      } else {
        _works(agent);
      }
      for (final message in agent.messages) {
        // The phone may have slept through its wait.
        if (message.place == _Place.waiting &&
            !message.heard &&
            !message.late &&
            _now().difference(message.at) >= waitShownAfter) {
          _late(agent, message);
        }
        if (message.at.isAfter(backAt)) continue;
        if (message.held) {
          // Harness may have let go of it since, and said so to nobody. It is not one that a question refuses: it has a row.
          message
            ..state = _State.untold
            ..row = !message.command;
        }
        if (message.open &&
            !message.gone &&
            (message.row || !message.heard && !message.sent)) {
          message.look = _Look.next;
        }
      }
      _lookForLeft(agent);
    }
  }

  /// A turn begins with [text], live: never one said again.
  void turnStarted(String machineId, String agentId, String text) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    _works(agent);
    agent
      ..start = (text: text, at: _now())
      ..takenBy(text);
    final read = agent.linesOf(text, agent.open);
    // At rest the computer says `sent` right behind the start of a message's own turn, by words it may have joined to a
    // draft in the agent's box. So this may be the turn of one it has no such word on, unless another that waited is read
    // by it, or was found by a look before this was told. Not of one typed into a running turn: that one's `sent` is no
    // more than its place in the agent's queue.
    final known = read.isEmpty
        ? agent.last?.isLine(text) ?? false
        : read.any((message) => message.place == _Place.waiting);
    if (!known) {
      for (final message in agent.messages) {
        if (message.place == _Place.waiting &&
            (message.held || !message.row) &&
            (read.isEmpty || message.isLine(text))) {
          message.begunAt = _now();
        }
      }
    }
    _said(agent, read);
    agent.errors.removeWhere((message) => message.place != _Place.back);
    _changed(agent);
  }

  /// [text], a line of the person's, came into the conversation, live. Said again ([replay]) it may be an older one in the
  /// same words, so the message it may be is looked for.
  void lineHeard(
    String machineId,
    String agentId,
    String text, {
    bool replay = false,
  }) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    if (replay) {
      final queued = agent.messages.where((message) => message.queued);
      for (final message in agent.linesOf(text, queued)) {
        message.look = _Look.next;
      }
      unawaited(_look(agent));
      return;
    }
    final start = agent.start;
    agent.start = null;
    if (start != null &&
        start.text == text &&
        _now().difference(start.at) < _sameLine) {
      return;
    }
    agent.takenBy(text);
    var read = agent.linesOf(text, agent.open);
    if (read.isEmpty) read = agent.linesOf(text, agent.left);
    if (read.isEmpty) return;
    _said(agent, read);
    _changed(agent);
  }

  /// The agent works on: a heartbeat of its turn.
  void worked(String machineId, String agentId) {
    if (_agents[(machineId: machineId, agentId: agentId)] case final agent?) {
      _works(agent);
    }
  }

  /// The agent is heard to [rest]. A turn's end, live, counts from now, any other word when nothing counts yet; `idle`,
  /// after which its screen is asked, in the place of `unknown` too.
  void rested(String machineId, String agentId, AgentRest rest) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    final counts = switch (rest) {
      AgentRest.ended => true,
      AgentRest.idle => agent.count == null || agent.rest == AgentRest.unknown,
      AgentRest.unknown => agent.count == null,
    };
    if (counts &&
        agent.open.any((message) => message.place == _Place.waiting)) {
      _count(agent, rest);
    }
  }

  /// The agent's engine ended, or is a new one, which has nothing of what the old one had not read. [asked]: when the person
  /// asked for the new one here. It may have what was sent since, which is looked for once it rests.
  void engineGone(String machineId, String agentId, {DateTime? asked}) {
    if (_agents[(machineId: machineId, agentId: agentId)] case final agent?) {
      agent.attachments.promptGone(asked: asked);
      _promptGone(agent, until: asked);
      _lookAtRest(agent, until: asked);
    }
  }

  /// The person pressed Enter in the agent's terminal: it takes what was left in the prompt, unless it answers a question.
  /// What joins a running turn starts none, and the computer says no more of it.
  void entered(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null || asking(machineId, agentId)) return;
    agent.attachments.leave(agent.attachments.inPrompt);
    final left = agent.left;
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
    // The agent goes on by the answer, and its first heartbeat may be seconds away.
    if (agent.count != null) _count(agent, agent.rest);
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
  /// may have pressed that Enter at another computer: what was left is looked for once. So is what waits: Claude Code
  /// takes it into its turn, and its computer has that in the conversation alone (`queuedHumanPrompt`,
  /// cli/src/engines/claude/normalize.ts).
  void turnEnded(String machineId, String agentId, {bool replay = false}) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return;
    if (!replay) {
      _answered(agent, (_) => true);
      agent.due = agent.mayBeRead;
    }
    _lookForLeft(agent);
  }

  /// The chat is to read its newest page, which may have the line of what waits: that is looked for first, so that its
  /// row goes as the page comes ([lineRead]). Done once the page may be read; null when nothing waits. A look that is
  /// done and has the chat read counts, but not where the chat read something else since: then it is looked for [anew].
  Future<void>? lookFirst(
    String machineId,
    String agentId, {
    bool anew = false,
  }) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null || !agent.mayBeRead) return null;
    if (agent.looking == null || anew && agent.looking!.isCompleted) {
      agent
        ..looking = null
        ..due = true;
      unawaited(_look(agent));
    }
    return agent.looking!.future;
  }

  void agentGone(String machineId, String agentId) {
    _forget((machineId: machineId, agentId: agentId));
    _keep();
    notifyListeners();
  }

  /// The computer left the account.
  void machineGone(String machineId) {
    _agents.keys
        .where((key) => key.machineId == machineId)
        .toList()
        .forEach(_forget);
    _keep();
    notifyListeners();
  }

  /// Signed out.
  void clear() {
    _cleared++;
    _agents.keys.toList().forEach(_forget);
    _kept = const [];
    unawaited(store?.clear());
    notifyListeners();
  }

  /// Once this account is signed in, and before its agents are first listed: what waited as the app closed. It shows once
  /// it was looked for ([reconnected]).
  Future<void> restore() async {
    final cleared = _cleared, kept = await store?.read();
    if (kept == null || kept.isEmpty || cleared != _cleared) return;
    _kept = kept;
    for (final one in kept.reversed) {
      // A sign-in cut short is tried again, with what the first brought still here.
      if (_find(one.id) != null) continue;
      _agent((machineId: one.machineId, agentId: one.agentId)).messages.insert(
        0,
        _Message(
            id: one.id,
            text: one.text,
            since: one.at,
            at: one.at,
            boxed: false,
            attached: one.attached,
            session: one.session,
            failed: null,
            question: null,
            state: one.sent ? _State.sent : _State.untold,
          )
          ..late = true
          ..row = true
          ..unseen = true,
      );
    }
    appLog.info('sent', '${kept.length} waiting from before');
    _keep();
  }

  /// The agents of what waited as the app closed ([restore]) and was not looked for since: one may be gone by now.
  Set<({String machineId, String agentId})> get unseen => {
    for (final agent in _agents.values)
      if (agent.messages.any((message) => message.unseen)) agent.key,
  };

  /// The messages that wait, and those left in the agent's own prompt while their line stands, in the order they were
  /// sent.
  List<WaitingRow> rows(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    if (agent == null) return const [];
    final said = line(machineId, agentId, inChat: true);
    final reason = said == null || said.error ? null : said.text;
    final shown = [
      for (final message in agent.left)
        if (message.row) message,
      for (final message in agent.messages)
        if (message.row && message.place == _Place.waiting && !message.unseen)
          message,
    ];
    mergeSort(shown, compare: (a, b) => a.at.compareTo(b.at));
    return [
      for (final message in shown)
        (
          id: message.id,
          text: message.text,
          says:
              !message.gone &&
              (message.words == null || message.words != reason),
        ),
    ];
  }

  /// The line over the message box, or over the mic. [inChat] it leaves the plain wait of a message with a row to that.
  SentLine? line(String machineId, String agentId, {bool inChat = false}) {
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
    // A command starts no turn, so Harness is sure of it late: only its own words say that one waits.
    final waiting = [
      for (final message in agent.messages)
        if (message.waiting &&
            (message.late || inChat && message.row) &&
            (message.words != null ||
                !message.command && !(inChat && message.row)))
          message,
    ];
    final reason = waiting.map((message) => message.words).nonNulls.firstOrNull;
    if (inChat && reason != null) return (text: reason, error: false);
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

  /// The pictures and files in the agent's message box.
  BoxAttachments attachments(String machineId, String agentId) =>
      _agent((machineId: machineId, agentId: agentId)).attachments;

  /// The person picked [name], which stands at [path], for the agent: [paste] puts it into its prompt once its turn comes.
  void attach(
    String machineId,
    String agentId,
    Attached what, {
    required String path,
    required String name,
    required Future<UploadEnd> Function()? paste,
  }) => attachments(machineId, agentId)
    ..follow(session(machineId, agentId))
    ..add(what, path: path, name: name, paste: paste);

  /// The agent is in the conversation [session], as its computer says; null for none.
  void inSession(String machineId, String agentId, String? session) =>
      _agents[(machineId: machineId, agentId: agentId)]?.attachments.follow(
        session,
      );

  /// The agent is out of hearing from here on: to be told the person's lines that were missed, once they are read. Null
  /// with nothing they could have taken: what is pasted later is none of theirs.
  void Function(List<String> lines)? missed(String machineId, String agentId) {
    final agent = _agents[(machineId: machineId, agentId: agentId)];
    final pasted = agent?.attachments.pasted ?? const [];
    if (pasted.isEmpty) return null;
    return (lines) {
      for (final line in lines) {
        agent!.takenBy(line, pasted);
      }
    };
  }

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
    _cleared++;
    for (final agent in _agents.values) {
      agent.timer?.cancel();
      agent.attachments.close();
      _works(agent);
    }
    _agents.clear();
    super.dispose();
  }

  _Agent _agent(_Key key) =>
      _agents.putIfAbsent(key, () => _Agent(key, notifyListeners, _now));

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
    if (_agents.remove(key) case final agent?) {
      agent.timer?.cancel();
      agent.attachments.close();
      _works(agent);
    }
    for (final box in _boxes) {
      if (box._key == key) box._show('', (_) => 0);
    }
  }

  void _changed(_Agent agent) {
    // One that went is kept while its line could be taken for another's, or a refusal could still come.
    final open = agent.open.followedBy(agent.left);
    for (final message in agent.messages) {
      if (message.gone && !open.any((other) => other.isLine(message.text))) {
        message.settled = true;
      }
    }
    agent.messages.removeWhere(
      (message) =>
          message.gone &&
          !message.open &&
          (message.heard || message.sent) &&
          message.settled &&
          message.look == _Look.no,
    );
    final next = agent.messages
        .where(
          (message) =>
              message.place == _Place.waiting &&
              !message.heard &&
              !message.late,
        )
        .firstOrNull;
    agent.timer?.cancel();
    agent.timer = next == null
        ? null
        : Timer(waitShownAfter - _now().difference(next.at), () {
            _late(agent, next);
            _changed(agent);
          });
    _keep();
    notifyListeners();
  }

  /// [store] holds every message that waits, from its send on: the app may close before it has a row.
  void _keep() {
    final waiting = [
      for (final agent in _agents.values)
        for (final message in agent.open)
          if (message.place == _Place.waiting && !message.command)
            (
              id: message.id,
              machineId: agent.key.machineId,
              agentId: agent.key.agentId,
              text: message.text,
              at: message.since,
              attached: message.attached,
              session: message.session,
              sent: message.sent,
            ),
    ];
    // Two of one moment stay in the order they were sent.
    mergeSort(waiting, compare: (a, b) => a.at.compareTo(b.at));
    if (listEquals(waiting, _kept)) return;
    _kept = waiting;
    unawaited(store?.write(waiting));
  }

  /// Whether [message] may have a row now.
  bool _mayWait(_Agent agent, _Message message) =>
      message.open &&
      !message.command &&
      !asking(agent.key.machineId, agent.key.agentId);

  /// [message] has waited [waitShownAfter], and its turn did not start. One that was `sent` was so before any question
  /// that is open now: the computer refuses what meets one.
  void _late(_Agent agent, _Message message) {
    message.late = true;
    if (message.sent || _mayWait(agent, message)) message.row = true;
  }

  /// Whether `sent` says of [message] only that it is in the agent's own queue: at rest it comes right behind its turn's
  /// start.
  bool _onlyQueued(_Message message) {
    final begunAt = message.begunAt;
    return message.open &&
        !message.heard &&
        !message.command &&
        (begunAt == null || _now().difference(begunAt) >= waitShownAfter);
  }

  void _works(_Agent agent) {
    agent.count?.cancel();
    agent
      ..count = null
      ..rests = null;
  }

  void _count(_Agent agent, AgentRest rest, {Duration? left}) {
    agent.count?.cancel();
    agent
      ..rest = rest
      ..count = Timer(
        left ?? (rest == AgentRest.unknown ? unseenAfter : restsAfter),
        () => unawaited(_counted(agent)),
      );
  }

  /// The agent was heard at no work since the count began.
  Future<void> _counted(_Agent agent) async {
    final (:machineId, :agentId) = agent.key;
    final count = agent.count, at = _now();
    // Nothing of it is in the agent's hands.
    if (!agent.mayBeRead) {
      agent.count = null;
      return;
    }
    AgentScreen? shows = asking(machineId, agentId)
        ? AgentScreen.busy
        : AgentScreen.rests;
    if (shows == AgentScreen.rests && agent.rest != AgentRest.unknown) {
      try {
        shows = await screen(machineId, agentId);
      } catch (_) {
        shows = null;
      }
      // Work was heard, another word, or one more was sent.
      if (!identical(agent.count, count)) return;
    }
    switch (shows) {
      case AgentScreen.rests || AgentScreen.draft:
        _lookAtRest(agent, draft: shows == AgentScreen.draft);
      case AgentScreen.busy:
        _count(agent, agent.rest);
      case null:
        _count(
          agent,
          AgentRest.unknown,
          left: unseenAfter - restsAfter - _now().difference(at),
        );
    }
  }

  void _lookAtRest(_Agent agent, {DateTime? until, bool draft = false}) {
    _works(agent);
    agent.rests = (since: until ?? _now(), draft: draft);
    for (final message in agent.messages.where((one) => one.queued)) {
      if (until == null || !message.at.isAfter(until)) {
        message.look = _Look.next;
      } else if (agent.count == null) {
        _count(agent, AgentRest.unknown);
      }
    }
    unawaited(_look(agent));
  }

  /// The agent's own prompt went with its engine, and what was left in it: that is looked for as what waits is, or the
  /// person's words would be nowhere.
  void _promptGone(_Agent agent, {DateTime? until}) {
    final left = agent.left;
    if (left.isEmpty) return;
    for (final message in left) {
      if (until != null && message.at.isAfter(until)) continue;
      _waitOn(agent, message);
      message
        ..state = _State.sent
        ..open = true
        ..look = _Look.next;
      if (identical(agent.last, message)) agent.last = agent.beforeLeft;
      agent.messages.add(message);
    }
    mergeSort(agent.messages, compare: (a, b) => a.at.compareTo(b.at));
  }

  /// What was left in the agent's own prompt may have been sent on from another computer.
  void _lookForLeft(_Agent agent) {
    for (final message in agent.left) {
      message.look = _Look.next;
    }
    unawaited(_look(agent));
  }

  /// One read at a time. What asks while one is under way may be younger than its answer, so it gets the next.
  Future<void> _look(_Agent agent) async {
    if (agent.looking != null) return;
    final (:machineId, :agentId) = agent.key;
    List<_Message> next() => [
      for (final message in agent.messages.followedBy(agent.left))
        if (message.look == _Look.next || agent.due && message.mayBeRead)
          message,
    ];
    for (var looked = next(); looked.isNotEmpty; looked = next()) {
      final looking = agent.looking = Completer();
      for (final message in looked) {
        if (message.look == _Look.next) message.look = _Look.now;
      }
      final rows = [
        for (final message in looked)
          if (message.row && !message.gone) message,
      ];
      ConversationEnd? end;
      do {
        agent.due = false;
        try {
          end = await readEnd(
            machineId,
            agentId,
            looked
                .map((message) => message.since)
                .reduce((a, b) => a.isBefore(b) ? a : b),
            {for (final message in looked) ?message.session},
          );
        } catch (_) {
          // As no answer.
          end = null;
        }
        // A turn ended meanwhile, and this answer may be from before what it took. For no answer the chat waits once.
      } while (agent.due && end != null);
      // Also of an agent forgotten meanwhile, or its chat would never be read. The chat goes on only once this has
      // compared, and asked for the line of what it found.
      looking.complete();
      if (!identical(_agents[agent.key], agent)) return;
      final read = _compare(agent, end);
      if (rows.isNotEmpty) {
        final back = rows.where((message) => message.place == _Place.back);
        final left = rows.where(agent.left.contains);
        final said = end == null
            ? 'no answer'
            : '${read.length} read · ${back.length} back · ${left.length} in its prompt';
        appLog.info('sent', 'looked for ${rows.length} waiting · $said');
      }
      _changed(agent);
      if (read.isEmpty) continue;
      var shown = false;
      try {
        shown = await lineRead(machineId, agentId);
      } catch (_) {
        // As not read.
      }
      if (!identical(_agents[agent.key], agent)) return;
      for (final message in read) {
        // One left in the agent's prompt goes all the same: its line would go on saying that it is still to be sent.
        final left = agent.left.contains(message);
        if (!shown && !left) {
          // Its row stays, or nothing would show it, and the next look tries again.
          message.unseen = false;
        } else if (message.open || left) {
          // Not one refused meanwhile.
          _read(agent, message);
        }
      }
      // At rest no other look is to come.
      if (!shown && agent.rests != null && agent.count == null) {
        _count(agent, AgentRest.unknown);
      }
      _changed(agent);
      // One began beside it ([lookFirst]), and goes on.
      if (!identical(agent.looking, looking)) return;
    }
    agent
      ..looking = null
      ..due = false;
  }

  /// What the conversation's [end] says of each message; null when it can't be read. Each line answers one message, or
  /// several it has one under the other: first those that went, which have one for sure, then in the order they were sent.
  /// Gives those read that have a row, or were to get one: they are done with once the chat has their line, so none is
  /// there twice, nor missing.
  List<_Message> _compare(_Agent agent, ConversationEnd? end) {
    // As a turn ends, an ask with no date may be the one that began it, in the words of one still to be taken: it tells
    // nothing of one that waits and is not asked about ([_Look.now]), and is not another's either.
    final lines = [...?end], joined = <_Message>{}, read = <_Message>[];
    for (final line in [...lines]) {
      final several = agent.linesOf(
        line.ask,
        agent.left
            .followedBy(
              agent.open.where((message) => message.place == _Place.waiting),
            )
            .where(
              (message) =>
                  !joined.contains(message) && !line.at.isBefore(message.since),
            ),
      );
      if (several.length < 2 ||
          !line.dated && !several.any((one) => one.look == _Look.now)) {
        continue;
      }
      lines.remove(line);
      joined.addAll(several);
    }
    final went = agent.messages.where(
      (message) => message.gone || message.sent,
    );
    final others = agent.messages.where(
      (message) => !message.gone && !message.sent,
    );
    for (final message in [...went, ...agent.left, ...others]) {
      final asked = message.look == _Look.now;
      if (!asked && !message.mayBeRead && (message.given || message.settled)) {
        continue;
      }
      final left = agent.left.contains(message);
      final last = !identical(agent.last, message)
          ? agent.last
          : left
          ? agent.beforeLeft
          : null;
      final line = joined.contains(message)
          ? -1
          : lines.indexWhere(
              (row) =>
                  !row.at.isBefore(message.since) &&
                  message.isLine(row.ask) &&
                  (row.dated || last?.isLine(row.ask) != true),
            );
      final its = line < 0 ? null : lines.removeAt(line);
      final found =
          joined.contains(message) ||
          its != null && (its.dated || asked || !message.mayBeRead);
      if (!asked && !(found && (message.open || left))) continue;
      message.look = _Look.no;
      if (found) {
        agent.last = message;
        if (message.row || message.mayBeRead) {
          read.add(message);
        } else {
          _read(agent, message);
        }
        continue;
      }
      message.unseen = false;
      if (left) {
        // The person may have changed them there, or cleared them: gone, as at a turn's start heard live.
        final since = message.leftAt;
        if (since != null &&
            [...?end].any((row) => row.dated && row.at.isAfter(since))) {
          _read(agent, message);
        }
        continue;
      }
      if (!_notTaken(agent, message, answered: end != null)) continue;
      if (message.sent && agent.rests?.draft == true) {
        // Back in the box too, it would go twice.
        message.leftAt = agent.rests?.since;
        _inPrompt(agent, message, kStillInPrompt);
      } else {
        // Why it waited is not why it may not have gone.
        _giveBack(agent, message, message.heard ? message.words : null);
      }
    }
    return read;
  }

  /// Whether [message], looked for and not found, waits no more. Not one that Harness holds. One with a row
  /// waits on until the agent has rested since it was sent, or the computer can't say what became of it and the agent
  /// doesn't work. No answer is no proof, nor is one at work.
  bool _notTaken(_Agent agent, _Message message, {required bool answered}) {
    if (message.held) return false;
    if (message.place == _Place.back && !message.heard) return false;
    if (!message.row) return true;
    final (:machineId, :agentId) = agent.key;
    final since = agent.rests?.since;
    return answered &&
        (since != null && !message.at.isAfter(since) ||
            message.heard && !atWork(machineId, agentId));
  }

  /// A line heard live is that of [messages].
  void _said(_Agent agent, List<_Message> messages) {
    for (final message in messages) {
      // Its text came back and went again, so either copy may be the one read: a look gives this line to the other.
      if (message.gone && message.given) message.settled = true;
      agent.last = message;
      _read(agent, message);
    }
  }

  /// The agent has [message], or no line of it is to come.
  void _read(_Agent agent, _Message message) {
    _gone(agent, message);
    message.open = false;
  }

  /// [message] is in the agent's own prompt, typed and not sent: there it stays, and its line says so.
  void _inPrompt(_Agent agent, _Message message, String? words) {
    message.state = _State.ended;
    _read(agent, message);
    agent
      ..beforeLeft = agent.last
      ..last = message;
    agent.messages.remove(message);
    _fail(agent, message, words);
  }

  /// [message] is still to be read: out of the box, but what the person changed is theirs.
  void _waitOn(_Agent agent, _Message message) {
    final theirs = message.given && message.place != _Place.back;
    _gone(agent, message);
    message
      ..place = _Place.waiting
      ..given = theirs;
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
    // Such text is theirs, and waits no more.
    if (message.place == _Place.waiting) message.place = _Place.gone;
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
