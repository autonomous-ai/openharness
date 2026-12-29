import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import 'teammate_message.dart';
import 'tool_input.dart';

/// One row of an agent's conversation as chat (`chat/chat_view.dart`).
enum ChatRole { user, assistant, tool }

sealed class ChatRow {
  /// Somebody opened what it folds, and has not folded it since ([ChatConversation.fold]).
  bool open = false;
}

/// The tools run between two messages, drawn as one row; one alone is drawn as its own line.
class ChatRun extends ChatRow {
  /// Oldest first, one at least.
  List<ChatItem> tools = const [];

  /// Its tools stand after it, a line each.
  bool get unfolded => open && tools.length > 1;
}

class ChatItem extends ChatRow {
  ChatItem.user(this.text) : role = ChatRole.user, toolId = null, tool = null;

  ChatItem.assistant(this.text, {this.commentary = false})
    : role = ChatRole.assistant,
      toolId = null,
      tool = null;

  ChatItem.tool({
    required this.toolId,
    required this.tool,
    required ToolInput this.input,
  }) : role = ChatRole.tool,
       text = input.line;

  final ChatRole role;

  /// The words: what was asked, what was answered, or what a tool was given (its command, its file), in a line.
  String text;

  /// What a tool was given; null for a message.
  ToolInput? input;

  /// What the agent says on the way rather than as its answer (Codex's commentary): drawn quieter.
  bool commentary = false;

  /// The code blocks whose long lines somebody wrapped, by their number in the words (`chat/chat_code.dart`).
  late final Set<int> wrapped = {};

  /// The words of an answer that Markdown could not read last: shown plain until others come (`chat/chat_guard.dart`).
  String? unread;

  /// Drawing the answer in Markdown failed: shown plain from then on, as trying again at each word would blink.
  bool plain = false;

  final String? toolId;
  final String? tool;

  /// A teammate's message, as the computer says (#6168): drawn on the left under its name, without its head. Null for
  /// the person's own, and until the computer has said.
  Teammate? teammate;

  /// How [teammate] is named over its bubble: whole where another sender in the chat is named so too.
  String teammateName = '';

  /// The id of a head in a person's row, to ask the computer of.
  late final String? headId = role == ChatRole.user ? headIdOf(text) : null;

  /// Whether it was the first row with its head's id when [teammate] was settled; null until then.
  bool? _settledFirst;

  /// A row with a head's form whose computer is still to say whose it is: drawn where a teammate's stands, its name
  /// left out, so that no row changes side or moves as the answer comes.
  bool awaitsWhose = false;

  /// How [awaitsWhose] draws it, from its own head ([presumedTeammateOf]).
  late final Teammate? presumed = headId == null
      ? null
      : presumedTeammateOf(text);

  /// A tool's end has arrived.
  bool toolDone = false;
  bool toolError = false;

  /// The conversation went on past it. Without its end too, how it went is not known.
  bool toolOver = false;

  /// What rows of the same message have in common: its words, and of a tool its id and name: heard live, its words come
  /// cut.
  (ChatRole, String?, String?) get _mark =>
      (toolId ?? '').isEmpty ? (role, null, text) : (role, toolId, tool);

  /// A tool whose end may be in the conversation and was not told here ([ChatConversation.owesRead]).
  bool _owed = false;

  /// The newest page went on past it, though long enough to begin here: no page begins at this message. Claude Code's
  /// doesn't at one given in the middle of a turn (`claudePageLine`, cli/src/engines/claude/normalize.ts).
  bool _passed = false;

  /// The run a tool was last drawn in ([ChatConversation.rows]).
  ChatRun? _run;

  /// This row, kept as [read] is read of it again: what the page says of it. Heard live, a tool's words come cut.
  void _takeOver(ChatItem read) {
    text = read.text;
    input = read.input;
    commentary = read.commentary;
    toolDone = read.toolDone;
    toolError = read.toolError;
    toolOver = read.toolOver;
    _passed = read._passed;
  }
}

/// The marks Claude Code puts around a paste, with its id (`PASTE_MARKS`, cli/src/engines/kit/submission.ts): one on a
/// line of its own goes with its line, one inside a line leaves a space.
const _pasteTag = r'<\/?pasted_content id="[a-f0-9]+">';
final _pasteLine = RegExp(
  '^[^\\S\\n]*$_pasteTag[^\\S\\n]*\\n?',
  multiLine: true,
);
final _pasteInline = RegExp('[^\\S\\n]*$_pasteTag[^\\S\\n]*');

/// What Claude Code writes as the person's line when a turn is stopped (`INTERRUPT_MARKER`,
/// cli/src/engines/claude/normalize.ts).
final _interrupted = RegExp(r'^\[Request interrupted by user[^\]]*\]$');

/// The person's words in [content], or null when it holds none of theirs.
String? _said(Object? content) {
  if (content is! String) return null;
  final text = content
      .replaceAll(_pasteLine, '')
      .replaceAll(_pasteInline, ' ')
      .trim();
  return text.isEmpty || _interrupted.hasMatch(text) ? null : text;
}

/// Where a conversation's first read stands. [unavailable]: the machine cannot give this chat at all (a shared
/// agent's owner, or the person's own computer carrying it, runs a Harness from before shared chat), so asking again
/// does not help.
enum ChatLoad { idle, loading, loaded, failed, unavailable }

/// What a [ChatHistoryReader] throws when the machine cannot give the chat at all, rather than failed this once.
class ChatUnavailable implements Exception {
  const ChatUnavailable({this.computer});

  /// The person's own computer whose Harness is too old for it, by its name; null for a shared agent's owner's.
  final String? computer;
}

/// What `session_get` answers with: a page of the conversation's events, oldest first.
typedef ChatHistoryPage = ({
  List<Map<String, dynamic>> events,
  bool hasMore,
  String? oldestCursor,
});

/// Reads a page of history: the newest one when [before] is null, else the page before that cursor.
/// Throws when the machine could not answer.
typedef ChatHistoryReader = Future<ChatHistoryPage> Function(String? before);

/// The reader of an agent with no session yet.
Future<ChatHistoryPage> _nowhere(String? before) async => (
  events: const <Map<String, dynamic>>[],
  hasMore: false,
  oldestCursor: null,
);

/// One agent's conversation, as chat: its history read a page at a time, and its live events on top.
///
/// ⚠️ **Live events that land while a page is being read are said again once it has landed, and are dropped when
/// the page already holds them.** The read and the stream overlap: an answer written to the
/// transcript during the read is both in the page and on its way live. See [_untold]. A chat that has its lines
/// shows them meanwhile too.
class ChatConversation extends ChangeNotifier {
  ChatConversation({
    required this.read,
    this.streamsText = false,
    this.saysStartTwice = false,
    this.isWorking,
    this.isBackground,
    this.isKnown,
    this.delivered,
    this.whoseSaid,
    this.lookFirst,
    this.missed,
    this.now = DateTime.now,
  }) {
    _told = _work;
  }

  /// Asks the agent's computer which of the heads in its rows name messages Harness typed into it (#6168); none for a
  /// chat nobody can ask that of, a guest's. It gives null while the computer can't be asked.
  final Future<DeliveredAnswer>? Function(List<String> ids)? delivered;

  /// Whether the computer says whose the rows are on this line: not once it couldn't, or didn't in time. Then its rows
  /// stand as the person's from their first frame, and are asked of by [askWhoseAgain] alone.
  final bool Function()? whoseSaid;

  /// The heads' ids asked of [delivered], and what it said of them.
  final Set<String> _whoseAsked = {};
  final Map<String, Delivered> _named = {};
  final Set<String> _others = {};
  bool _whoseAsking = false;

  /// Ids whose ask is over, or whose rows came while the computer couldn't say: these wait for it no more. A new line
  /// alone moves none of them, only the computer's word does.
  final Set<String> _whoseDone = {};

  bool get _whoseSaid => whoseSaid?.call() ?? true;

  /// Ids an ask got no answer for (a timeout): asked again by [askWhoseAgain] alone.
  final Set<String> _whoseUnanswered = {};

  /// Asks again what got no answer, and of the rows that came while the computer couldn't say: once it is in reach
  /// again, the chat is opened anew or its page read again, never at each change.
  void askWhoseAgain() {
    _whoseAsked.removeAll(_whoseUnanswered);
    _whoseUnanswered.clear();
    _askWhose(again: true);
  }

  /// Asks [delivered] of the heads' ids not asked yet, [deliveredIds] at most an ask and one ask at a time; its answer
  /// settles whose those rows are, and asks for the rest.
  void _askWhose({bool again = false}) {
    final ask = delivered;
    if (ask == null || _whoseAsking || !(again || _whoseSaid)) return;
    final ids = <String>{};
    for (final item in items) {
      final id = item.headId;
      if (id != null && !_whoseAsked.contains(id)) ids.add(id);
      if (ids.length == deliveredIds) break;
    }
    if (ids.isEmpty) return;
    final asked = ask(ids.toList());
    if (asked == null) return;
    _whoseAsked.addAll(ids);
    _whoseAsking = true;
    unawaited(
      asked
          .then((answer) {
            if (answer.lost) return _whoseAsked.removeAll(ids);
            _named.addAll(answer.named);
            _others.addAll(answer.others);
            if (!answer.answered) _whoseUnanswered.addAll(ids);
          })
          // It says why itself (AppNotifier.deliveredIn): the rows stay the person's until it is asked again.
          .catchError((Object _) => _whoseUnanswered.addAll(ids))
          .whenComplete(() {
            _whoseAsking = false;
            // Not those whose ask was lost: they wait on.
            _whoseDone.addAll(ids.intersection(_whoseAsked));
            _changed();
          }),
    );
  }

  /// Whose each row with a head the computer answered for is: settled again only where being the first with its id
  /// changed, as a page read before it can bring one. One still to be answered waits where a teammate's stands
  /// ([ChatItem.awaitsWhose]), while the computer can say.
  void _settleWhose() {
    if (delivered == null) return;
    final waits = _whoseSaid;
    final answer = DeliveredAnswer(named: _named, others: _others);
    final seen = <String>{};
    var settled = false;
    for (final item in items) {
      final id = item.headId;
      if (id == null) continue;
      final first = seen.add(id);
      final known = _named.containsKey(id) || _others.contains(id);
      if (!waits) _whoseDone.add(id);
      final awaits =
          first && !known && !_whoseDone.contains(id) && item.presumed != null;
      if (item.awaitsWhose != awaits) {
        item.awaitsWhose = awaits;
        settled = true;
      }
      if (!known) continue;
      if (item._settledFirst == first) continue;
      item._settledFirst = first;
      item.teammate = teammateOf(item.text, firstWithId: first, answer: answer);
      settled = true;
    }
    // The lines change only with a row settled now: not at each word of an answer.
    if (!settled) return;
    // Two senders named alike but for their id's end are named whole (Builder03-c484, Builder03-1a2b).
    final senders = <String, Set<String>>{};
    for (final teammate in items.map((item) => item.teammate).nonNulls) {
      (senders[teammate.name] ??= {}).add(teammate.sender);
    }
    for (final item in items) {
      final teammate = item.teammate;
      if (teammate == null) continue;
      final name = senders[teammate.name]!.length > 1
          ? teammate.sender
          : teammate.name;
      item.teammateName = name;
    }
  }

  /// Tells how many history events a page asks for — transcript records, not chat rows.
  static const pageSize = 80;

  /// The most rows kept: older ones go when more arrive, as a terminal's scrollback does.
  static const maxItems = 1500;

  /// The most tools in the newest page for it to be read again on a turn's end: the page brings each one's output too,
  /// about 1 KB a tool.
  static const maxToolsRead = 100;

  /// Reads a page of this conversation's history. A chat begun with no session is given its session's reader once there
  /// is one ([ChatConversations.open]).
  ChatHistoryReader read;

  /// The engine sends its answer in pieces (OpenCode, Kilo) rather than a block at a time.
  final bool streamsText;

  /// The engine says a turn's prompt with its start, then once more as the person's line (agy, Copilot).
  final bool saysStartTwice;

  /// Whether the agent works, given whether a turn heard here goes on ([ChatConversations.isWorking]). Null for a shared
  /// agent, whose window says it by the turn events alone.
  final bool Function(bool heard)? isWorking;

  /// Whether the turn is held open for its commands alone ([ChatConversations.isBackground]).
  final bool Function()? isBackground;

  /// Whether what [isWorking] goes by is known now ([ChatConversations.isKnown]). Null: it always is.
  final bool Function()? isKnown;

  /// Looks for the messages that wait, before the newest page is read ([ChatConversations.lookFirst]).
  final Future<void>? Function({required bool anew})? lookFirst;

  /// Asked as the line is lost, for who is to be told the person's lines that it missed, once a page has them
  /// ([ChatConversations.missed]).
  final void Function(List<String> lines)? Function()? missed;

  /// The time it is; a test tells its own.
  final DateTime Function() now;

  final List<ChatItem> items = [];

  /// [items] as they are drawn, oldest first: the tools between two messages are a run, and those of an open one stand
  /// after it. They end where some may be missing ([outOfHearing]), and of what came after it the person's own messages
  /// alone stand there: the rest comes with the read. Made once a change.
  List<ChatRow> get rows => _rows ??= _drawn();
  List<ChatRow>? _rows;

  ChatLoad load = ChatLoad.idle;

  /// While [load] is [ChatLoad.unavailable]: the person's own computer to update ([ChatUnavailable.computer]), null
  /// for a shared agent's owner's.
  String? updateOn;
  bool hasMore = false;
  String? _oldestCursor;
  bool loadingOlder = false;

  /// The agent's turn is open: Stop goes by it.
  bool get inTurn => isWorking?.call(_heardWorking) ?? _heardWorking;

  /// The agent is at work in its turn: "Working…", the typing dots and the composer's spinner go by it.
  bool get working => inTurn && !(isBackground?.call() ?? false);

  /// [inTurn] is what the agent's computer says now.
  bool get workKnown => isKnown?.call() ?? true;

  /// A turn heard begin has not been heard to end, with the conversation in hearing since.
  bool _heardWorking = false;

  (bool, bool, bool) get _work => (inTurn, working, workKnown);

  /// [_work] as it was last told, or as the chat opened.
  late (bool, bool, bool) _told;

  /// When the turn under way began; null when its beginning was not heard.
  DateTime? workingSince;

  /// How long the last finished turn took, and whether it was stopped.
  Duration? lastTurn;
  bool lastTurnStopped = false;

  /// Live events held while the newest page is read — see the class note.
  List<(String, Map<String, dynamic>)>? _held;

  bool _disposed = false;

  /// With [saysStartTwice], what a turn's start said, until it is said again.
  String? _started;

  /// With [streamsText], the answer that the page read last ended on, its words there, and what was told of it, until
  /// that goes past the page: the computer looks for new words once a second, so a page can have more than was told.
  ({ChatItem row, String page, String told})? _streamed;

  /// How many of the last [items] may not have been told yet: a number for each order that all told so far fits, none
  /// once what is told is new.
  ///
  /// The computer tells the rows in the order they were written, and the page read last ends at one of them. So what is
  /// told from the read's beginning on is first the page's last rows, those not told by then, up to its end, and new
  /// after that, whatever its words ([_isInPage]).
  Set<int> _untold = const {};
  static Set<int> _upTo(int most) => {for (var i = 0; i <= most; i++) i};

  /// What was taken for rows of the page and leads to its end in no order yet, each with [_untold] as it was before it:
  /// new too, if none does ([_endUntold]).
  final List<(String, Map<String, dynamic>, Set<int>)> _taken = [];

  /// Ends the wait of [_taken] once [lateFor] is past, as nothing more may be told: the agent thinks, or is done.
  Timer? _takenEnds;

  void _clearTaken() {
    _taken.clear();
    _takenEnds?.cancel();
  }

  /// When the newest page last landed.
  DateTime? _landed;

  /// How long after a page landed its rows may still be told. The computer gives a page as it is asked, and tells what is
  /// written a moment later: `DEBOUNCE_MS` (cli/src/watcher/watcher.ts), and up to a second where it looks for it that
  /// often (Windows, an engine that keeps a store). After this time the same words are another message.
  static const lateFor = Duration(seconds: 2);

  bool get _mayBeLate =>
      _untold.isNotEmpty && now().difference(_landed!) < lateFor;

  /// The reads of [open], [loadOlder] and [readAgain], one after another, and the one of the newest page asked for and
  /// not begun yet.
  Future<void> _reads = Future.value();
  Future<bool>? _again;

  /// Moves on at each [forget] and each read of the newest page: a read that went out before it lands nowhere.
  int _generation = 0;

  /// The newest page was asked for since the agent was last in its turn, whatever came of it.
  bool _asked = false;

  /// How often the chat fell behind ([fallBehind]): by now, and as the read of the newest page that landed last went out.
  int _fell = 0;
  int _caught = 0;

  /// The most reads that fail for each time the chat fell behind or was opened again, and the time from one to the next.
  static const maxTries = 3;
  static const tryAgainAfter = Duration(seconds: 2);
  int _tries = 0;
  Timer? _nextTry;

  void _endWait() {
    _nextTry?.cancel();
    _nextTry = null;
  }

  /// The end of a turn was heard, and none has begun since: it is told more than once.
  bool _ended = false;

  /// Rows may be missing: no newest page that went out since the chat last fell behind has landed. An agent with no
  /// session has none to miss: its chat is behind once it has its session's reader.
  bool get behind => _caught != _fell && !identical(read, _nowhere);

  /// All that was said is here, and whether the agent is at work is known.
  bool get upToDate => !behind && workKnown;

  /// The rows shown may be old: the chat fell behind and isn't [upToDate] again. One still on its first read shows none,
  /// and one that never fell behind was read on the line there is.
  bool get fellBehind => load == ChatLoad.loaded && _fell > 0 && !upToDate;

  /// How often a page took the place of all the chat had: whoever was reading there is nowhere now.
  int startsAnew = 0;

  /// The newest row as the line was lost, null where there was none: rows may be missing after it, until a page is read
  /// that went out since. Null while there is no such hole.
  ({ChatItem? after})? _hole;

  /// What [missed] gave as [_hole] opened.
  void Function(List<String> lines)? _tellMissed;

  /// How many of [items] stand before [_hole]: all of them where there is none.
  int get _beforeHole => switch (_hole) {
    null => items.length,
    (:final after) => after == null ? 0 : items.indexOf(after) + 1,
  };

  /// The person's newest message heard since the chat fell behind. What was told is in the page, but for a turn's start
  /// that an engine tells before its transcript has it (Amp, Command Code): it stays, last, through a read that lacks
  /// it. With how often the chat had fallen behind by then.
  ({ChatItem row, int fell})? _own;

  /// The chat has to be read now ([catchUp]): how a tool ended is missing ([_owesTools]), or rows may be ([behind]).
  /// Not while a read that brings them is asked for or under way, while one that failed waits for its next try, and
  /// once [maxTries] have: then the end of each turn allows one more.
  bool get owesRead =>
      _owesTools ||
      behind &&
          _tries < maxTries &&
          _nextTry == null &&
          _again == null &&
          _held == null;

  /// The line went under the first read, or a new one is there since it failed: nothing was read, and nothing is being.
  bool get _firstLost =>
      behind && load != ChatLoad.loaded && _again == null && _held == null;

  /// The turn is over, and tools ran in it whose end was not told: the machine keeps each to itself while no terminal
  /// app is open (`TUI_ONLY_EVENTS`, cli/src/gateway/gateway.ts). The newest page has them ([readAgain]). Once a turn,
  /// and not where the page would hold more than [maxToolsRead].
  bool get _owesTools =>
      load == ChatLoad.loaded &&
      !_asked &&
      !inTurn &&
      items.any((row) => row._owed) &&
      _toolsInPage <= maxToolsRead;

  /// The newest page read was the whole conversation, though longer than a page: its computer has no pages of it, and
  /// the next one is whole too (`wholeHistoryPage`, cli/src/engines/others/transcripts.ts).
  bool _whole = false;

  /// The most tools the newest page can hold.
  int get _toolsInPage => items
      .skip(_whole ? 0 : _pageStart)
      .where((row) => row.role == ChatRole.tool)
      .length;

  /// The row the newest page of [items] would begin at: it runs back over [pageSize] records, two of them a tool, and on
  /// to the message that began that turn (`pageBefore`, cli/src/lib/transcriptPages.ts).
  int get _pageStart {
    var records = 0;
    for (var i = items.length - 1; i > 0; i--) {
      records += items[i].role == ChatRole.tool ? 2 : 1;
      if (records < pageSize) continue;
      if (items[i].role == ChatRole.user && !items[i]._passed) return i;
    }
    return 0;
  }

  /// Reads the newest page, once; a failed read can be asked again. Gives false when it can't be read.
  Future<bool> open() async {
    if (load == ChatLoad.loaded) return true;
    if (load == ChatLoad.loading && !_firstLost) {
      await _reads;
      return load == ChatLoad.loaded;
    }
    load = ChatLoad.loading;
    final read = _readLooked(again: false, anew: true);
    _reads = read;
    // Not before it is asked for: whoever hears this would ask for it too ([owesRead]).
    _changed();
    return read;
  }

  /// Reads what the chat owes ([owesRead]), after any read under way: [readAgain], or [open] where the line went under
  /// its first read. Gives false when it can't be read.
  Future<bool> catchUp() async {
    final read = await readAgain();
    return behind && load != ChatLoad.loaded ? open() : read;
  }

  /// Reads the newest page of a loaded chat once more, after any read under way. It runs by itself, so somebody may be
  /// reading further up: the older pages stay where the page joins onto them, and all of the chat does when it fails,
  /// which is all that gives false.
  Future<bool> readAgain() {
    askWhoseAgain();
    // What was looked for by now is old once that read is over: the agent may have taken more.
    final anew = loadingOlder || _held != null;
    return _again ??= _reads = _reads.then<bool>((_) {
      if (load == ChatLoad.loaded) return _readLooked(again: true, anew: anew);
      _again = null;
      return true;
    });
  }

  /// [readNewest], once what waits was looked for ([lookFirst]). Whoever asks for the page until then gets this read,
  /// that look among them: the row of what it found goes as the page brings the line.
  Future<bool> _readLooked({required bool again, required bool anew}) {
    final looked = lookFirst?.call(anew: anew);
    if (looked == null) {
      _again = null;
      return readNewest(again: again);
    }
    return _again = looked.then((_) {
      _again = null;
      return readNewest(again: again);
    });
  }

  /// Reads the newest page, whatever was read before: the rows held stay until it lands, and it replaces them. A
  /// shared agent's chat asks it at each open of its window, whose observer follows it only from a read of its own
  /// and knows only the cursors it handed out. A row that is the same message stays the row it was ([_placesOf]).
  /// Where rows may be missing, the pages before it are read too, back to the rows from before those and [maxFilled] in
  /// all at most, and all of them land at once. Gives false when one can't be read.
  Future<bool> readNewest({bool again = false}) async {
    final generation = ++_generation, fell = _fell;
    _endWait();
    // A page before an older cursor lands nowhere: this one brings its own.
    loadingOlder = false;
    if (load != ChatLoad.loaded) load = ChatLoad.loading;
    _asked = !inTurn;
    if (!_mayBeLate) _endUntold();
    // What comes from now on is held, and said again of the page; so is what may be a row of the last one or be new.
    _held = [for (final (type, payload, _) in _taken) (type, payload)];
    // As the read begins.
    final before = [...items];
    // How many of them were told before that, as far as is known.
    final int told =
        before.length - (_taken.firstOrNull?.$3 ?? _untold).fold(0, max);
    final newest = before.lastOrNull;
    final over = newest?.toolOver ?? false;
    // What was told of the newest answer by now, on a line that stood since.
    final toldOf =
        newest?.role != ChatRole.assistant || identical(newest, _hole?.after)
        ? ''
        : identical(newest, _streamed?.row)
        ? _streamed!.told
        : newest!.text;
    final sent = before.indexWhere((row) => identical(row, _own?.row));
    final own = sent < 0 ? before.length : sent, lately = _own?.fell == fell;
    final hole = _beforeHole, since = min(hole, own);
    // The answer that these rows end on, as far as it was told: the page may have more of it.
    final answer = before.take(since).lastOrNull;
    final words = streamsText && answer?.role == ChatRole.assistant
        ? answer!.text
        : null;
    final back = again && _hole != null && since > 0;
    final tellMissed = again ? _tellMissed : null;
    // Over a hole the page has to meet what is before it; over none, any of the rows.
    final end = _hole == null ? before.length : since;
    var failed = false;
    _changed();
    try {
      var page = await read(null);
      if (_disposed || generation != _generation) return true;
      final parsed = _parsed(page), rows = parsed.items;
      final passed = parsed._pageStart;
      final whole = !page.hasMore && passed > 0;
      for (var i = 1; i <= passed; i++) {
        rows[i]._passed = true;
      }
      List<int?> placed({bool reached = true}) =>
          _placesOf(rows, before, hole, own, reached: reached);
      // The row right before the hole has to be there too: two in the words of older ones, said since, would hide what is
      // between them. An answer told in pieces may have grown, and isn't looked for. The page before this one, if there is
      // one, shows whether two that it begins in are the older ones.
      int? joined(List<int?> places) =>
          !again || back && words == null && !places.contains(end - 1)
          ? null
          : _joinsAt(rows, places, end, sure: back && page.hasMore);
      var places = placed();
      var joins = joined(places);
      for (
        var pages = 1;
        back &&
            joins == null &&
            page.hasMore &&
            page.oldestCursor != null &&
            pages < maxFilled;
        pages++
      ) {
        page = await read(page.oldestCursor);
        if (_disposed || generation != _generation) return true;
        rows.insertAll(0, _parsedOlder(page));
        places = placed();
        joins = joined(places);
      }
      // The rows from before the hole are further back still: the same words here are others.
      final further = back && joins == null && page.hasMore;
      if (further) {
        places = placed(reached: false);
      } else if (words != null && !places.contains(since - 1)) {
        // It grew: the row right after those that were before it is still its row, as somebody may be reading in it.
        final next =
            places.lastIndexWhere((at) => at != null && at < since - 1) + 1;
        if (next < rows.length &&
            places[next] == null &&
            rows[next].role == ChatRole.assistant &&
            rows[next].text.startsWith(words)) {
          places[next] = since - 1;
        }
      }
      items.clear();
      for (final (i, row) in rows.indexed) {
        final place = places[i];
        items.add(place == null ? row : (before[place].._takeOver(row)));
      }
      if (again &&
          joins == null &&
          since > 0 &&
          !places.any((at) => at != null && at < since)) {
        startsAnew++;
      }
      if (tellMissed != null) {
        final old = places.lastIndexWhere((at) => at != null && at < hole) + 1;
        // Where the page has no row from before the hole, though it should, nothing says which of its rows are new.
        if (old > 0 || hole == 0 || further) {
          tellMissed([
            for (final (i, row) in rows.indexed)
              if (i >= old && places[i] == null && row.role == ChatRole.user)
                row.text,
          ]);
        }
      }
      _whole = whole;
      final was = behind;
      _caught = fell;
      _hole = null;
      _tellMissed = null;
      if (!behind) _own = null;
      // Those the page ends on may still be running. Of any other it has the end, or there is none.
      final owed = _running.where((tool) => !tool.toolDone).toSet();
      // Its turn's end was heard live only: the page does not say it.
      if (over && identical(items.lastOrNull, newest)) _endTools();
      if (joins != null && joins > 0) {
        items.insertAll(0, before.take(joins));
      } else {
        hasMore = page.hasMore;
        _oldestCursor = page.oldestCursor;
      }
      for (final row in items) {
        row._owed = owed.contains(row);
      }
      // Any number of the page's last rows, back to the last that was told before the read began. Where that one isn't
      // found, one from before it says nothing: it may be a new row in the same words.
      _untold = _upTo(rows.length - 1 - places.indexOf(told - 1));
      _clearTaken();
      // One heard before the chat fell behind again may be further back too.
      if (own < before.length &&
          !places.any((at) => at != null && at >= own) &&
          (lately || !further)) {
        _endTools();
        items.add(before[own]);
        // All that is told from now on comes after it.
        _untold = const {};
      }
      load = ChatLoad.loaded;
      _landed = now();
      final held = _held ?? const [];
      _held = null;
      // The chat went on unheard: its last turn is another, and how long that took was not told.
      if (was &&
          !behind &&
          !identical(items.lastOrNull, newest) &&
          !held.any((event) => event.$1 == 'turn_ended')) {
        lastTurn = null;
        lastTurnStopped = false;
      }
      final last = items.lastOrNull;
      _streamed = streamsText && last?.role == ChatRole.assistant
          ? (row: last!, page: last.text, told: '')
          : null;
      // The pieces told before a tool or a message that the page has are in it too.
      var from = -1, left = _untold;
      for (final (i, (type, payload)) in held.indexed) {
        if (!streamsText || type == _lineLost || left.isEmpty) break;
        final row = _rowOf(type, payload, live: true);
        if (row == null || _isPiece(row)) continue;
        left = _leftAfter(left, row);
        if (_reachEnd(left)) from = i;
      }
      // With none of those, the answer is the one the chat had.
      if (_streamed case (:final page, row: _, told: _)
          when from < 0 && (page.contains(toldOf) || toldOf.startsWith(page))) {
        _tell(toldOf);
      }
      for (final (i, (type, payload)) in held.indexed) {
        if (type == _lineLost) {
          // The page may have been made after that, on the next line: it can have what is told there.
          final most = _untold.fold(0, max);
          _openHole();
          _untold = _upTo(most);
        } else if (i > from || type != 'text_delta') {
          _apply(type, payload, live: true);
        }
      }
    } catch (error) {
      if (_disposed || generation != _generation) return true;
      failed = true;
      _held = null;
      if (behind && fell == _fell && ++_tries < maxTries) {
        _nextTry = Timer(tryAgainAfter, () {
          _nextTry = null;
          _changed();
        });
      }
      if (!again) {
        load = error is ChatUnavailable
            ? ChatLoad.unavailable
            // Its line went, or the new one has tries left: it goes on.
            : behind && _tries < maxTries
            ? ChatLoad.loading
            : ChatLoad.failed;
        updateOn = error is ChatUnavailable ? error.computer : null;
      }
    }
    _trim();
    _changed();
    return !failed;
  }

  /// The chat [page] is by itself.
  ChatConversation _parsed(ChatHistoryPage page) {
    final chat = ChatConversation(read: read, streamsText: streamsText);
    for (final event in page.events) {
      chat._apply(event['type'], event['payload'], live: false);
    }
    return chat..dispose();
  }

  /// The rows of [page], which others go on after.
  List<ChatItem> _parsedOlder(ChatHistoryPage page) =>
      (_parsed(page).._endTools()).items;

  /// Where each of [rows], as just read, stands in [before], null for one that is new: it stays the row it was, so that
  /// the chat knows the row somebody is reading. Those of [before] from [hole] on came live after one, and are looked
  /// for after the rows from before it alone: in the same words they are others. So is the person's message at [own]
  /// ([_own]), after all from before it. Unless [reached], none from before the hole is among [rows].
  List<int?> _placesOf(
    List<ChatItem> rows,
    List<ChatItem> before,
    int hole,
    int own, {
    required bool reached,
  }) {
    final places = List<int?>.filled(rows.length, null);
    var from = 0;
    void place(int start, int stop) {
      final same = _sameRows(before.sublist(start, stop), rows.sublist(from));
      final first = from;
      for (final (i, at) in same.indexed) {
        if (at == null) continue;
        places[first + i] = start + at;
        from = first + i + 1;
      }
    }

    // With no hole between them, that message and the rows around it are one after another there too.
    final (start, stop) = own < hole ? (0, hole) : (hole, before.length);
    if (_beginsAt(before.sublist(start, stop), rows) != null) {
      place(start, stop);
      place(stop, before.length);
      return places;
    }
    final since = min(hole, own);
    if (reached) place(0, since);
    place(since, own);
    final first = from;
    place(own, before.length);
    if (own < before.length && !places.any((at) => at != null && at > own)) {
      // Nothing heard after it is there: of the rows in its words it is the last.
      final at = places.indexOf(own);
      if (at >= 0) places[at] = null;
      final last = rows.lastIndexWhere((row) => row._mark == before[own]._mark);
      if (last >= first) places[last] = own;
    }
    return places;
  }

  /// Which of [before] each of [rows] is.
  ///
  /// Rows that go on from the last of [before] say it all at once ([_beginsAt]). Else words said once in both say which
  /// row they are, and of a tool its id and name: heard live, its words come cut. Those said more than once ("go on") go
  /// by the row beside them. The rows kept stay in their order: words said again after them are a new message.
  static List<int?> _sameRows(List<ChatItem> before, List<ChatItem> rows) {
    Map<(ChatRole, String?, String?), int> once(List<ChatItem> rows) {
      final places = <(ChatRole, String?, String?), int>{};
      for (final (i, row) in rows.indexed) {
        places.update(row._mark, (_) => -1, ifAbsent: () => i);
      }
      return places;
    }

    if (_beginsAt(before, rows) case final at?) {
      return [
        for (var i = at; i < at + rows.length; i++)
          i < before.length ? i : null,
      ];
    }
    final onceBefore = once(before), onceNow = once(rows);
    final places = List<int?>.filled(rows.length, null);
    final taken = <int>{};
    void keep(int i, int place) {
      if (places[i] != null || place < 0 || place >= before.length) return;
      if (before[place]._mark == rows[i]._mark && taken.add(place)) {
        places[i] = place;
      }
    }

    var last = -1;
    for (final (i, row) in rows.indexed) {
      if (i > 0 && places[i - 1] != null) keep(i, places[i - 1]! + 1);
      final place = onceBefore[row._mark] ?? -1;
      if (place > last && onceNow[row._mark] == i) keep(i, place);
      last = places[i] ?? last;
    }
    for (var i = rows.length - 2; i >= 0; i--) {
      if (places[i + 1] != null) keep(i, places[i + 1]! - 1);
    }
    return places;
  }

  /// The one of [before] that [rows] begin with, where all after it are there next, two at least: one alone may be the
  /// same words said anew. Null where there is none.
  static int? _beginsAt(List<ChatItem> before, List<ChatItem> rows) {
    for (
      var at = max(0, before.length - rows.length);
      at < before.length - 1;
      at++
    ) {
      final rest = before.skip(at).indexed;
      if (rest.every((row) => row.$2._mark == rows[row.$1]._mark)) return at;
    }
    return null;
  }

  /// How many rows the chat had stand over [rows], as read, by the [places] these have there; null when they do not join
  /// onto them. The first two read have to follow each other there, before [end], or the chat's first two where the read
  /// went back past them: one alone may be the same words said anew, after messages this chat did not hear, and joined
  /// after a hole they would hide it. So may two: where it has to be [sure], a third does it, or a tool, by its id.
  static int? _joinsAt(
    List<ChatItem> rows,
    List<int?> places,
    int end, {
    required bool sure,
  }) {
    final first = places.firstOrNull == null ? places.indexOf(0) : 0;
    if (first < 0) return null;
    final at = places[first]!;
    var same = 1;
    while (first + same < rows.length &&
        at + same < end &&
        places[first + same] == at + same) {
      same++;
    }
    final byId = rows.skip(first).take(same).any((row) => row._mark.$2 != null);
    return same > (sure && !byId ? 2 : 1) ? at : null;
  }

  /// Not while the newest page is read again ([_held]), or is about to be ([_again]): it brings a cursor of its own.
  bool get _readsOlder =>
      hasMore &&
      _oldestCursor != null &&
      !loadingOlder &&
      load == ChatLoad.loaded &&
      _held == null &&
      _again == null;

  /// Reads the page before the oldest one held, for a reader scrolled to the top.
  Future<void> loadOlder() {
    _filled = 0;
    return _readsOlder ? _reads = _readBefore(_oldestCursor!) : Future.value();
  }

  /// The most pages read since somebody scrolled for one ([fill]), and at once over a hole ([readNewest]): each costs
  /// the computer and the line something.
  static const maxFilled = 5;
  int _filled = 0;

  /// The page before this cursor could not be read.
  String? _failed;

  /// The room over the oldest row is in sight with nobody scrolling there: tools fold, so a page can be shorter than the
  /// screen. The page before is read. One that failed is asked for again by a finger alone. None comes once half of what a
  /// chat keeps is there: the next can be as long, and past [maxItems] the pages before it can be asked for no more.
  void fill() {
    if (_readsOlder &&
        _filled < maxFilled &&
        _oldestCursor != _failed &&
        items.length < maxItems / 2) {
      _filled++;
      unawaited(_reads = _readBefore(_oldestCursor!));
    }
  }

  Future<void> _readBefore(String cursor) async {
    loadingOlder = true;
    _changed();
    final generation = _generation;
    try {
      final page = await read(cursor);
      if (_disposed || generation != _generation) return;
      items.insertAll(0, _parsedOlder(page));
      hasMore = page.hasMore;
      _oldestCursor = page.oldestCursor;
    } catch (_) {
      // The top stays where it is; scrolling there again asks again.
      if (generation == _generation) _failed = cursor;
    } finally {
      if (generation == _generation) {
        loadingOlder = false;
        _changed();
      }
    }
  }

  /// Opens [row], or folds it again.
  void fold(ChatRow row) {
    row.open = !row.open;
    _changed();
  }

  /// The messages that wait and are open, by their ids. Read by the agent, one is a row of its own, folded.
  final Set<String> openWaiting = {};

  /// Opens the message [id] that waits, or folds it again.
  void foldWaiting(String id) {
    if (!openWaiting.remove(id)) openWaiting.add(id);
    _changed();
  }

  /// Lets go of everything heard, at once: a shared agent's chat whose access ended is held nowhere. Not disposed, as a
  /// page may still listen; a read still out lands nowhere.
  void forget() {
    _generation++;
    items.clear();
    openWaiting.clear();
    hasMore = false;
    _oldestCursor = null;
    loadingOlder = false;
    _held = null;
    _heardWorking = false;
    workingSince = null;
    lastTurn = null;
    lastTurnStopped = false;
    load = ChatLoad.idle;
    updateOn = null;
    _asked = false;
    _whole = false;
    _caught = _fell;
    _hole = null;
    _tellMissed = null;
    _own = null;
    _streamed = null;
    _untold = const {};
    _clearTaken();
    _endWait();
    _changed();
  }

  /// One live event from the machine (`turn_started`, `user_message`, `text_delta`, `tool_start`,
  /// `tool_end`, `turn_ended`), or that it is idle (`agent_activity`).
  void ingest(String type, Map<String, dynamic> payload) {
    if (_disposed) return;
    if (type == 'agent_activity') {
      // Cancelled through Harness, a turn ends with this word alone (cli/src/core/turns/cancel.ts). Its time is kept for
      // a `turn_ended` that comes right after it.
      _heardWorking = false;
      // What was taken for rows of the page may get its own now ([_isInPage]).
      final ends = _running.isNotEmpty || _taken.isNotEmpty;
      final tries = _endTried();
      _hear(type, payload);
      if (ends || tries) _changed();
      workingChanged();
      return;
    }
    // Now, whatever the page being read brings: the turn's state is not in the transcript.
    _turnState(type, payload);
    _hear(type, payload);
    _changed();
  }

  void _hear(String type, Map<String, dynamic> payload) {
    final text = saysStartTwice ? _saidIn(type, payload) : null;
    if (text != null) {
      final again = type == 'user_message' && text == _started;
      _started = type == 'turn_started' ? text : null;
      if (again) return;
    }
    _held?.add((type, payload));
    if (load != ChatLoad.loaded) return;
    _apply(type, payload, live: true);
    _trim();
  }

  void _turnState(String type, Map<String, dynamic> payload) {
    if (type == 'turn_started') {
      _ended = false;
      _heardWorking = true;
      // One the computer picked back up began before, and it does not say when.
      workingSince = payload['replay'] == true ? null : now();
      lastTurn = null;
    } else if (type == 'turn_ended') {
      _heardWorking = false;
      final since = workingSince;
      lastTurn = since == null ? null : now().difference(since);
      lastTurnStopped = payload['aborted'] == true;
      workingSince = null;
      _endTried();
    }
  }

  /// A turn's end is heard: with the tries used up it allows one more, however often it is told. Gives whether it does.
  bool _endTried() {
    final more = !_ended && _tries >= maxTries;
    if (more) _tries = maxTries - 1;
    _ended = true;
    return more;
  }

  /// [isWorking], [isBackground] or [isKnown] may answer otherwise now.
  void workingChanged() {
    final now = _work;
    if (now == _told) return;
    _told = now;
    // At work on what this chat did not hear begin: how long the turn before took is not said of it.
    if (inTurn && workingSince == null) lastTurn = null;
    _changed();
  }

  /// The turn under way may have ended, and another begun, unheard.
  void _turnUnheard() {
    _heardWorking = false;
    workingSince = null;
  }

  /// The conversation was out of hearing, its line lost or a new one there: what was said meanwhile is never sent. Told
  /// more than once of one line, it is one hole.
  void outOfHearing() {
    _turnUnheard();
    _openHole();
    // The page being read may still land, from before this.
    _held?.add((_lineLost, const {}));
    _ended = false;
    fallBehind();
  }

  void _openHole() {
    if (_hole == null) {
      _hole = (after: items.lastOrNull);
      _tellMissed = missed?.call();
    }
    // On another line only what is said from then on is told.
    _untold = const {};
    _clearTaken();
  }

  /// Rows may be missing from now on, whatever is being read: a page has to go out after this ([owesRead]), and its
  /// tries begin anew.
  void fallBehind() {
    _fell++;
    _tries = 0;
    _endWait();
    _changed();
  }

  /// Somebody opened the chat again: its tries begin anew. It tells nobody, as whoever opens it asks [owesRead] next.
  void tryAnew() => _tries = 0;

  /// Among the events of [_held], where the line was lost.
  static const _lineLost = 'line_lost';

  /// The events that say the tools before them are over. Their `tool_end` may never come: the machine sends none while
  /// no terminal app is open (`TUI_ONLY_EVENTS`, cli/src/gateway/gateway.ts).
  static const _endsTools = {
    'turn_started',
    'user_message',
    'text_delta',
    'turn_ended',
    'agent_activity',
  };

  /// The tools at the end of the conversation that it has not gone on past, newest first.
  Iterable<ChatItem> get _running => items.reversed.takeWhile(
    (row) => row.role == ChatRole.tool && !row.toolOver,
  );

  void _endTools() {
    for (final tool in _running) {
      tool.toolOver = true;
    }
  }

  void _apply(Object? type, Object? rawPayload, {required bool live}) {
    if (type is! String) return;
    final payload = rawPayload is Map
        ? rawPayload.cast<String, dynamic>()
        : const <String, dynamic>{};
    final row = _rowOf(type, payload, live: live);
    // What has its row already ends nothing that stands after it.
    if (live && _hasRow(type, payload, row)) return;
    // A page holds each end that came, so one tool after another there says nothing of the first: side by side, it may
    // still wait for its permission. Live, whether its end was kept back is not known.
    if (_endsTools.contains(type) || (live && type == 'tool_start')) {
      _endTools();
      if (type != 'text_delta') _endStreamed();
    }
    if (type == 'tool_end') {
      final id = payload['id'];
      for (var i = items.length - 1; i >= 0; i--) {
        final item = items[i];
        if (item.role == ChatRole.tool && item.toolId == id) {
          item.toolDone = true;
          item.toolError = payload['isError'] == true;
          item._owed = false;
          break;
        }
      }
    }
    if (row == null) return;
    final last = items.lastOrNull;
    if (streamsText &&
        row.role == ChatRole.assistant &&
        last?.role == ChatRole.assistant &&
        last!.commentary == row.commentary &&
        !identical(last, _hole?.after)) {
      if (identical(last, _streamed?.row)) {
        _tell(row.text);
      } else {
        last.text += row.text;
      }
      return;
    }
    items.add(row);
    _untold = {for (final left in _untold) left + 1};
    // The page has the line of a turn that began before (`replay`).
    if (live &&
        row.role == ChatRole.user &&
        _caught != _fell &&
        payload['replay'] != true) {
      _own = (row: row, fell: _fell);
    }
  }

  /// The person's words that an event says, null where it says none.
  static String? _saidIn(String type, Map<String, dynamic> payload) =>
      switch (type) {
        'turn_started' => _said(payload['userMessage']),
        'user_message' => _said(payload['content']),
        _ => null,
      };

  /// The row that an event says, null where it says none: one more, or, of an answer in pieces, more of the last.
  static ChatItem? _rowOf(
    String type,
    Map<String, dynamic> payload, {
    required bool live,
  }) {
    switch (type) {
      case 'turn_started':
      case 'user_message':
        final text = _saidIn(type, payload);
        return text == null ? null : ChatItem.user(text);
      case 'text_delta':
        final content = payload['content'];
        if (content is! String || content.isEmpty) return null;
        return ChatItem.assistant(
          content,
          commentary: payload['commentary'] == true,
        );
      case 'tool_start':
        final id = payload['id'];
        final tool = payload['tool'] is String
            ? payload['tool'] as String
            : 'Tool';
        return ChatItem.tool(
          toolId: id is String ? id : null,
          tool: tool,
          input: readToolInput(tool, payload['input'], live: live),
        ).._owed = live;
      default:
        return null;
    }
  }

  /// Whether what a live event says, [row], is here already:
  /// - the start of a turn the computer picked back up (`replay`): what the turn did since is under it;
  /// - the start of a tool, told again while it runs;
  /// - one of the page's last rows ([_isInPage]).
  ///
  /// Anything else in the same words is another message.
  bool _hasRow(String type, Map<String, dynamic> payload, ChatItem? row) {
    bool same(ChatItem item) => item._mark == row?._mark;
    if (type == 'turn_started' && payload['replay'] == true) {
      return items.any(same);
    }
    return _isInPage(type, payload, row) ||
        _running.any(
          (tool) => !tool.toolDone && same(tool) && tool.text == row!.text,
        );
  }

  /// Whether a live event may be of the page's last rows, those not told yet ([_untold]): [row], the one it says, is
  /// the next of them. Where it isn't, it is new, and so is all that is told after it.
  bool _isInPage(String type, Map<String, dynamic> payload, ChatItem? row) {
    if (_untold.isEmpty) return false;
    if (!_mayBeLate) {
      _endUntold();
      return false;
    }
    // A piece of an answer is no whole row ([_tell]). One told after a row that was taken for the page's goes with it.
    final whole = row != null && !_isPiece(row), before = _untold;
    // Idle is told at a turn's end too, or in its place: the page may have the next turn.
    if (whole || type == 'turn_ended' || type == 'agent_activity') {
      _untold = _leftAfter(_untold, row);
      if (_untold.isEmpty) {
        _endUntold();
        return false;
      }
    }
    if (whole) {
      // A turn's end told by now was of one before the page's last: the tools the page ends on may still run.
      for (final tool in items.reversed.takeWhile((i) => i.tool != null)) {
        tool.toolOver = false;
      }
      // A head's id is of one message alone (#6168): it is the page's, and so is what was told before it.
      if (_reachEnd(_untold) || row.headId != null) {
        _clearTaken();
        return true;
      }
    } else if (_taken.isEmpty) {
      return false;
    }
    if (_taken.isEmpty) {
      _takenEnds = Timer(lateFor - now().difference(_landed!), () {
        // The line may be gone, with the rest of the page's rows: the read that the chat owes brings what is new.
        if (behind) return;
        _endUntold();
        _trim();
        _changed();
      });
    }
    _taken.add((type, payload, before));
    return row != null;
  }

  bool _isPiece(ChatItem row) => streamsText && row.role == ChatRole.assistant;

  /// A page may have a line of the person's that is never told live. An engine that tells its answers in pieces tells
  /// each such line, and a piece is no row.
  bool _mayGoUntold(ChatItem row) =>
      row.role == (streamsText ? ChatRole.assistant : ChatRole.user);

  /// Whether nothing of the page has to be told any more, in one of the orders of [untold] ([_untold]).
  bool _reachEnd(Set<int> untold) =>
      untold.any((left) => items.skip(items.length - left).every(_mayGoUntold));

  /// [untold] ([_untold]) once [row] was told, or, where that is null, the end of a turn: it comes right before a line of
  /// the person's, or after all of the page.
  Set<int> _leftAfter(Set<int> untold, ChatItem? row) {
    final after = <int>{};
    for (final left in untold) {
      final rest = items
          .skip(max(0, items.length - left))
          .skipWhile(
            (next) => row == null
                ? _isPiece(next)
                : next._mark != row._mark && _mayGoUntold(next),
          );
      final next = rest.firstOrNull;
      if (row == null) {
        if (next == null || next.role == ChatRole.user) after.add(rest.length);
      } else if (next?._mark == row._mark) {
        after.add(rest.length - 1);
      }
    }
    return after;
  }

  /// What is told from now on is new. So was what was taken for rows of the page and led to its end in no order: it gets
  /// its rows.
  void _endUntold() {
    final taken = [..._taken];
    _clearTaken();
    _untold = const {};
    for (final (type, payload, _) in taken) {
      _apply(type, payload, live: true);
    }
  }

  /// [words] are told of the answer in [_streamed]. While all told of it is in the page, the rest of the page is still
  /// to be told: those that go past the page are the first to add to it.
  void _tell(String words) {
    final (:row, :page, told: before) = _streamed!;
    final told = before + words, within = page.contains(told);
    _streamed = within ? (row: row, page: page, told: told) : null;
    row.text = within ? page : _joined(page, told);
  }

  /// No more is told of the answer in [_streamed]: words of it that the page has further up alone are new ones.
  void _endStreamed() {
    if (_streamed case (:final row, :final page, :final told)
        when identical(row, items.lastOrNull) && !page.startsWith(told)) {
      row.text = _joined(page, told);
    }
  }

  /// [page] and then [told], less the longest beginning of it that the page ends with.
  static String _joined(String page, String told) {
    var at = max(0, page.length - told.length);
    while (!told.startsWith(page.substring(at))) {
      at++;
    }
    return page + told.substring(page.length - at);
  }

  void _trim() {
    if (items.length > maxItems) {
      items.removeRange(0, items.length - maxItems);
      hasMore = false;
    }
  }

  void _changed() {
    if (inTurn) _asked = false;
    _rows = null;
    if (_disposed) return;
    _settleWhose();
    _askWhose();
    notifyListeners();
  }

  static final _word = RegExp(r'\S');

  List<ChatRow> _drawn() {
    // An answer may begin with line breaks alone: until it has a word there is nothing to see, and it ends no run.
    final end = behind ? _beforeHole : this.items.length;
    final items = [
      for (final (i, item) in this.items.indexed)
        if ((i < end || item.role == ChatRole.user) &&
            (item.role == ChatRole.tool || item.text.contains(_word)))
          item,
    ];
    final rows = <ChatRow>[], taken = <ChatRun>{};
    for (var at = 0; at < items.length;) {
      if (items[at].role != ChatRole.tool) {
        rows.add(items[at++]);
        continue;
      }
      final from = at;
      while (at < items.length && items[at].role == ChatRole.tool) {
        at++;
      }
      final tools = items.sublist(from, at);
      final was = {for (final tool in tools) ?tool._run};
      // The run its tools were in. Parted by a message, the later part is a new one.
      final run =
          was.where((run) => !taken.contains(run)).firstOrNull ?? ChatRun();
      // Open if any they were in was, so that none folds under its reader. One alone was folded and opened as its line;
      // one taken holds its new tools by now, and is open as it was.
      run.open = was.any(
        (run) => run.tools.length == 1 && !taken.contains(run)
            ? run.tools.single.open
            : run.open,
      );
      taken.add(run);
      run.tools = tools;
      for (final tool in tools) {
        tool._run = run;
      }
      rows.add(run);
      if (run.unfolded) rows.addAll(tools);
    }
    return rows;
  }

  @override
  void dispose() {
    _disposed = true;
    _endWait();
    _takenEnds?.cancel();
    super.dispose();
  }
}

/// The conversations open as chat, one per agent and session, at most [maxOpen]: the one least
/// recently opened goes first.
class ChatConversations {
  ChatConversations({
    required this.reader,
    required this.isWorking,
    this.isBackground,
    this.isKnown,
    this.delivered,
    this.whoseSaid,
    this.lookFirst,
    this.missed,
  });

  static const maxOpen = 6;

  /// How a conversation reads its history: [machineId]'s `session_get` for [sessionId].
  final ChatHistoryReader Function(String machineId, String sessionId) reader;

  /// Whether one's own agent is at work, given whether its chat [heard] a turn begin that goes on: the one place that is
  /// said for its chat.
  final bool Function(String machineId, String agentId, bool heard) isWorking;

  /// Whether one's own agent holds its turn open for its commands alone: its chat then has the look of idle, and Stop.
  final bool Function(String machineId, String agentId)? isBackground;

  /// Whether what [isWorking] says of the agents of [machineId] is known now: not from its line's loss until it has
  /// said anew. Null: it always is.
  final bool Function(String machineId)? isKnown;

  /// Which heads in one's own agent's rows name messages Harness typed into it from a teammate (#6168); null while its
  /// computer can't be asked.
  final Future<DeliveredAnswer>? Function(
    String machineId,
    String agentId,
    List<String> ids,
  )?
  delivered;

  /// Whether [machineId]'s computer says whose the rows are on this line ([ChatConversation.whoseSaid]).
  final bool Function(String machineId)? whoseSaid;

  /// Looks for the messages one's own agent has not read, as far as is known: the newest page of its chat may have their
  /// lines. Done once that page may be read; null when none waits. `anew`: a look that is done by now is too old.
  final Future<void>? Function(
    String machineId,
    String agentId, {
    required bool anew,
  })?
  lookFirst;

  /// Asked as the line to one's own agent is lost, for who is to be told the person's lines that its chat missed, once a
  /// page has them; null when nobody is.
  final void Function(List<String> lines)? Function(
    String machineId,
    String agentId,
  )?
  missed;

  final Map<String, ChatConversation> _open = {};

  /// Shared agents' conversations, one per agent, in memory only. Held apart from [_open] and not counted in [maxOpen]:
  /// one's own chats never push one out, and the app's shared windows bound them.
  final Map<String, ChatConversation> _shared = {};

  static String _key(String machineId, String agentId, String sessionId) =>
      '$machineId\u0000$agentId\u0000$sessionId';

  /// [agentId]'s conversation [sessionId], opened (and its history read) if it is not already.
  ///
  /// A null [sessionId] is an agent nobody has talked to yet — OpenCode makes its session at the first message: an
  /// empty chat, read from nowhere. Its first message gives the agent a session, and that empty chat becomes the
  /// session's, unread: it heard the turn live ([ingest]), and the page names the session only a frame after the daemon
  /// does, once the turn has begun. A chat of its own read then held the question alone (Pixel, 2026-11-26).
  ChatConversation open(
    String machineId,
    String agentId,
    String? sessionId, {
    bool streamsText = false,
    bool saysStartTwice = false,
  }) {
    final key = _key(machineId, agentId, sessionId ?? '');
    // Asked on every build of the page showing it: only a conversation not yet held reads anything.
    // A failed read is asked again from its Retry, never by a rebuild.
    var held = _open.remove(key);
    if (held == null && sessionId != null) {
      held = _open.remove(_key(machineId, agentId, ''));
      held
        ?..read = reader(machineId, sessionId)
        // It may be behind now.
        .._rows = null;
    }
    final conversation =
        held ??
        ChatConversation(
          read: sessionId == null ? _nowhere : reader(machineId, sessionId),
          streamsText: streamsText,
          saysStartTwice: saysStartTwice,
          isWorking: (heard) => isWorking(machineId, agentId, heard),
          isBackground: () => isBackground?.call(machineId, agentId) ?? false,
          isKnown: () => isKnown?.call(machineId) ?? true,
          delivered: switch (delivered) {
            final delivered? => (ids) => delivered(machineId, agentId, ids),
            null => null,
          },
          whoseSaid: switch (whoseSaid) {
            final whoseSaid? => () => whoseSaid(machineId),
            null => null,
          },
          lookFirst: ({required anew}) =>
              lookFirst?.call(machineId, agentId, anew: anew),
          missed: () => missed?.call(machineId, agentId),
        );
    _open[key] = conversation;
    if (held != null) return conversation;
    // Let go of, not disposed: a page still showing one keeps it, and it simply hears no more.
    while (_open.length > maxOpen) {
      _open.remove(_open.keys.first);
    }
    unawaited(conversation.open());
    return conversation;
  }

  /// Reads the newest page of [agentId]'s chat once more, if it is open: that of [sessionId], its conversation now, as
  /// its computer may not have one from before a `/clear` any more. Gives false when it can't be read.
  Future<bool> readAgain(
    String machineId,
    String agentId,
    String? sessionId,
  ) async {
    // An agent with no session yet has nothing to read.
    if (sessionId == null) return true;
    final chat = _open[_key(machineId, agentId, sessionId)];
    return chat == null || await chat.catchUp();
  }

  /// Whether [agentId]'s chat shows it at work ([ChatConversation.working]), or would once it is opened.
  bool showsWork(String machineId, String agentId) {
    if (isBackground?.call(machineId, agentId) ?? false) return false;
    final agent = _key(machineId, agentId, '');
    return isWorking(machineId, agentId, false) ||
        _open.entries.any(
          (open) => open.key.startsWith(agent) && open.value.inTurn,
        );
  }

  /// [isWorking], [isBackground] or [isKnown] may answer otherwise now: only a chat one does for is drawn again.
  void workingChanged() {
    for (final conversation in _open.values) {
      conversation.workingChanged();
    }
  }

  /// Rows may be missing from now on in every one of one's own chats ([ChatConversation.fallBehind]).
  void fallBehind() {
    for (final conversation in _open.values) {
      conversation.fallBehind();
    }
  }

  /// [machineId]'s line is a new one, or it is on again: its chats ask it again whose their rows are (#6168,
  /// [ChatConversation.askWhoseAgain]).
  void inHearing(String machineId) {
    for (final MapEntry(:key, value: conversation) in _open.entries) {
      if (key.startsWith('$machineId\u0000')) conversation.askWhoseAgain();
    }
  }

  /// [machineId] was out of hearing.
  void outOfHearing(String machineId) {
    for (final MapEntry(:key, value: conversation) in _open.entries) {
      if (key.startsWith('$machineId\u0000')) conversation.outOfHearing();
    }
  }

  /// A live event for [agentId]'s session — nothing when it is not open as chat. The empty chat of an agent with no
  /// session yet hears whichever session it begins ([open]).
  void ingest(
    String machineId,
    String agentId,
    String? sessionId,
    String type,
    Map<String, dynamic> payload,
  ) {
    for (final entry in _open.entries) {
      final parts = entry.key.split('\u0000');
      if (parts[0] != machineId || parts[1] != agentId) continue;
      if (sessionId != null && parts[2] != sessionId && parts[2] != '') {
        // The agent is in another conversation now: how a turn ends in this one is not told.
        entry.value._turnUnheard();
        continue;
      }
      entry.value.ingest(type, payload);
    }
  }

  /// [agentId]'s shared conversation on [machineId], opened (and its history read through [read]) if it is not already.
  ChatConversation openShared(
    String machineId,
    String agentId,
    ChatHistoryReader read,
  ) {
    final key = _key(machineId, agentId, '');
    final held = _shared[key];
    if (held != null) return held;
    final conversation = ChatConversation(read: read);
    _shared[key] = conversation;
    unawaited(conversation.open());
    return conversation;
  }

  ChatConversation? sharedOf(String machineId, String agentId) =>
      _shared[_key(machineId, agentId, '')];

  /// Live events for a shared agent, oldest first — nothing when its chat is not open.
  void ingestShared(
    String machineId,
    String agentId,
    List<Map<String, dynamic>> events,
  ) {
    final conversation = _shared[_key(machineId, agentId, '')];
    if (conversation == null) return;
    for (final event in events) {
      final type = event['type'];
      final payload = event['payload'];
      if (type is! String) continue;
      conversation.ingest(
        type,
        payload is Map
            ? payload.cast<String, dynamic>()
            : const <String, dynamic>{},
      );
    }
  }

  /// The shared agent's access is gone: its conversation is forgotten, then let go of.
  void dropShared(String machineId, String agentId) {
    final key = _key(machineId, agentId, '');
    _shared[key]?.forget();
    _shared.remove(key);
  }

  void clear() {
    _open.clear();
    for (final conversation in _shared.values) {
      conversation.forget();
    }
    _shared.clear();
  }
}
