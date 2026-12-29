import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart' show ApiException;
import '../core/last_opened_agent.dart' show AgentRef;
import '../logging/app_log.dart';
import 'desk_sync.dart';

/// The account's desk — its tabs, the same on every computer — as a PHONE holds
/// it.
///
/// `desk_sync.dart` (vendored from the desktop, unchanged) has the document's
/// shape and the backend's own rules replayed for optimistic writes. This is
/// the phone's half of it, and it is deliberately not the desktop's half:
///
/// ⚠️ **The phone FOLLOWS the desk; it does not project itself onto it.** A
/// window's tabs are its `swarms`, so the desktop diffs that projection after
/// every layout change and sends the difference. The phone's `swarms` are not
/// tabs at all — they are the one-pane container a pager attaches into, and it
/// attaches the agents either side of the one on screen ahead of a swipe. A
/// projection of THAT would add every agent a thumb passes to whatever tab the
/// phone happened to be in, on every computer the person owns. So nothing here
/// is derived from `swarms`: the tabs are read, and every write is one a person
/// made by hand on the phone — [adopt] for an agent created here, [drop] for one
/// deleted here, [createTabFor]/[addToTab] for the two `+`s on the tabs
/// panel, and [renameTab]/[closeTab] for holding a tab's chip in Find.
///
/// What is NOT on the desk stays per device, as it does on a window: the tab
/// picked ([activeTabId]) is this phone's own, and so is the agent within it.
class PhoneDesk {
  PhoneDesk({
    required this.read,
    required this.write,
    required this.onChanged,
    this.onPicked,
    this.shows,
    this.onRefused,
    this.pollInterval = safetyNetInterval,
    this.writeMaxBytes = deskWriteMaxBytes,
    this.now = DateTime.now,
  });

  /// How often a phone in the FOREGROUND re-reads the desk on its own: a
  /// safety net for a `desk_changed` push missed.
  ///
  /// The desk follows the pushes. One reaches this app only over a machine's
  /// relay socket — the backend has no per-phone socket to send it on — so the
  /// app also reads the desk when a machine connects and when it comes back
  /// from a pocket ([resume]), the two moments a push may have gone to nobody.
  ///
  /// Stopped while the app is in a pocket ([pause]) and armed again by
  /// [resume].
  final Duration pollInterval;

  /// [pollInterval]'s default.
  static const safetyNetInterval = Duration(minutes: 15);

  /// `GET /api/desk` — the document, or null where the backend has no desk to
  /// give (see `ApiClient.desk`).
  final Future<Map<String, dynamic>?> Function() read;

  /// `POST /api/desk/ops` — the ops, answered with the document they produced.
  final Future<Map<String, dynamic>?> Function(List<Map<String, dynamic>> ops)
  write;

  /// The app has tabs it did not have a moment ago: rebuild.
  final VoidCallback onChanged;

  /// The pick ([activeTabId]) changed, to this tab or null for All: keep it,
  /// so the next launch opens in it. Handed every change but [restore]'s,
  /// which is already what is kept, and All at every [reset].
  final void Function(String? tabId)? onPicked;

  /// Whether this phone shows the tab: a machine profile hides the tabs of
  /// other computers (`AppNotifier.profileDeskTabs`). A pick it hides reads as
  /// All and is kept as it is, so [adopt] must not fall back on it. Null shows
  /// every tab.
  final bool Function(String tabId)? shows;

  /// A write the desk refused for good was dropped, and the tabs show the
  /// desk's again: the person is told a tab change did not sync. Called at
  /// most once a minute by [now], so a burst of refusals says so once.
  final VoidCallback? onRefused;

  /// The body bound a write is sized by: the route's, [deskWriteMaxBytes]. A
  /// test passes a small one rather than build a 2 MiB queue.
  final int writeMaxBytes;

  /// The clock that keeps [onRefused] to once a minute.
  final DateTime Function() now;

  /// The longest tab name the desk takes — backend `DESK_NAME_MAX`, in UTF-16
  /// units like [String.length].
  static const int nameMaxLength = 80;

  /// What a person is told when a tab already holds [deskMaxPanes] harnesses —
  /// the desktop's words. The desk ignores a `pane.add` past the cap, so a
  /// harness the phone added anyway would show and then vanish unexplained.
  static const String tabFullText =
      'This tab holds $deskMaxPanes harnesses. Close one, then try again.';

  /// What New Harness is told before it makes anything for a full tab — the
  /// desktop's pre-creation words: nothing exists yet to close, so it points
  /// to a new tab instead.
  static const String tabFullForNewText =
      'This tab is full. Open a new tab to start a harness.';

  final DeskSyncState _state = DeskSyncState();
  Timer? _retry;
  Timer? _poll;

  /// In a pocket ([pause]): reads still land, but nothing arms [_poll].
  bool _paused = false;
  Future<void>? _joining;
  bool _disposed = false;

  /// When [onRefused] was last called; kept in memory only.
  DateTime? _refusalToldAt;

  /// Bumped by [reset] — a sign-out, or a switch of account. Everything in
  /// flight reads it on the way back and drops what it was carrying if it
  /// moved, so the next account never inherits the last one's answer.
  int _generation = 0;

  /// The tabs, in the desk's order, with this phone's unacknowledged writes
  /// already laid over them — what the tab strip draws.
  List<DeskTab> get tabs => _state.synced;

  /// Whether the desk answered at all. False leaves the phone as it was before
  /// the desk existed: no strip, and a swipe over every agent on the account.
  bool get enabled => _state.enabled;

  /// Whether no first read is in the air — the tabs are as known as they are
  /// going to be for now, whatever it said. What a launch waits on before it
  /// picks an agent from a tab (`AgentHome._target`).
  ///
  /// True before [ensure] too: nothing has been asked for, so nothing is coming.
  bool get settled => _joining == null;

  /// The tab picked — Find's chip and Home's tab alike — or null for All (and
  /// for a phone whose desk is empty). Device-local by decision — see the class
  /// note.
  String? get activeTabId => _activeTabId;
  String? _activeTabId;

  /// The one way the pick moves, so every move is handed on to be kept.
  void _pick(String? tabId) {
    if (_activeTabId == tabId) return;
    _activeTabId = tabId;
    onPicked?.call(tabId);
  }

  /// A tab picked by hand — Find's chip, or All. Find redraws on the notice;
  /// the agent on screen stays where it is.
  void select(String? tabId) {
    if (_activeTabId == tabId) return;
    _pick(tabId);
    onChanged();
  }

  /// The pick moved without a notice: Home following an agent opened outside
  /// it, from a build, or a profile change whose caller notifies.
  void note(String? tabId) => _pick(tabId);

  /// The pick the previous run kept, read back at launch. Taken only while
  /// nothing is picked — a pick made since is newer — and not handed on: it is
  /// already what is kept.
  void restore(String tabId) => _activeTabId ??= tabId;

  // ── reading ──────────────────────────────────────────────────────────────

  /// Join the desk unless this phone already has, or is joining now. Called from
  /// every path that finishes a sign-in, because the first read of a session
  /// that had no network yet answers with an error rather than with a desk.
  void ensure() {
    if (_state.enabled || _joining != null || _disposed) return;
    unawaited(_join());
  }

  Future<void> _join() async {
    final run = _read(first: true);
    _joining = run;
    try {
      await run;
    } finally {
      if (identical(_joining, run)) {
        _joining = null;
        // ⚠️ **Always told, desk or no desk.** A launch waits on [settled], and [_apply]'s own
        // notice lands while [_joining] is still set — reads as unsettled — so without this one a
        // desk that answered last held the home screen on "Opening your tabs…" until the next poll.
        if (!_disposed) onChanged();
      }
    }
  }

  /// Read the desk again — a `desk_changed` push, or a machine's connect.
  ///
  /// In front of somebody this also arms the safety net; in a pocket it reads
  /// and arms nothing, and [resume] arms it.
  Future<void> refresh() {
    if (!_state.enabled) {
      ensure();
      return Future<void>.value();
    }
    _startPolling();
    return _read(first: false);
  }

  /// The app is no longer in front of anybody: no safety net until [resume].
  /// iOS suspends the process anyway; Android does not always, and a phone in a
  /// pocket has no tabs to show. A push that still arrives reads the desk.
  void pause() {
    _paused = true;
    _stopPolling();
  }

  /// Back from a pocket: every `desk_changed` sent meanwhile reached a socket
  /// nobody was listening on, so the desk is read now and the net armed again.
  Future<void> resume() {
    _paused = false;
    return refresh();
  }

  void _stopPolling() {
    _poll?.cancel();
    _poll = null;
  }

  void _startPolling() {
    if (_poll != null || _disposed || _paused || !_state.enabled) return;
    _poll = Timer.periodic(pollInterval, (_) {
      // Nothing while a write of this phone's own is in the air: its answer is
      // the document, and a read underneath it would only race that.
      if (_state.pending.isNotEmpty || _state.inFlight) return;
      unawaited(_read(first: false));
    });
  }

  /// A `desk_changed` frame: the payload carries only the revision, so a phone
  /// already at it has nothing to fetch.
  ///
  /// ⚠️ It arrives once PER MACHINE the phone is connected to — the frame rides
  /// each machine's socket (backend `lib/webWs.ts`) because a phone holds no
  /// adapter socket of its own. The revision test is what keeps four machines
  /// from meaning four GETs.
  void noticeRevision(Object? revision) {
    if (!_state.enabled) return;
    if (revision is int && revision <= _state.revision) return;
    unawaited(refresh());
  }

  Future<void> _read({required bool first}) async {
    if (_disposed) return;
    final generation = _generation;
    Map<String, dynamic>? raw;
    try {
      raw = await read();
    } catch (error) {
      appLog.warn('desk', '${first ? 'first read' : 'read'} failed: $error');
      return;
    }
    if (_disposed || generation != _generation) return;
    final doc = DeskDoc.fromJson(raw);
    if (doc == null) {
      if (first) appLog.info('desk', 'not available here — no tabs to show');
      return;
    }
    if (first) {
      _state.enabled = true;
      appLog.info(
        'desk',
        'joined at rev ${doc.revision} · ${doc.tabs.length} tabs',
      );
      _startPolling();
    }
    _apply(doc);
  }

  /// Take [doc] as the desk, with this phone's unacknowledged ops laid back over
  /// it. A document older than one already applied is ignored — two machines'
  /// sockets can deliver the same change out of order.
  void _apply(DeskDoc doc) {
    if (doc.revision < _state.revision) return;
    _state.revision = doc.revision;
    _state.synced = applyDeskOps(doc.tabs, _state.pending);
    onChanged();
  }

  // ── the writes a phone makes ─────────────────────────────────────────────

  /// An agent created ON THIS PHONE joins the tab the phone is in, the way one
  /// created in a window joins that window's tab.
  ///
  /// Without this a phone-made agent would belong to no tab at all: invisible in
  /// every window's tab bar, and — now that a swipe stays inside the tab — only
  /// reachable here through search. Nothing to do on All with no tab handed in,
  /// or where the desk is empty: the agent is then exactly where it would have
  /// been anyway.
  ///
  /// [name] is the agent's own, and it is used only for a tab of its own
  /// ([newTab], [openNextAgentInNewTab]) — a tab made for one agent is named
  /// after it, which is what a window does with a tab it opens.
  ///
  /// [tabId] is the tab the agent joins — Find's chip, or on All the tab of the
  /// agent on screen; a fork's source tab — else the pick, when this phone shows
  /// it ([shows]). Making an agent moves no pick: a tab handed in on All would
  /// otherwise take the phone off All. A tab closed on another computer while
  /// the form was open falls back to the pick.
  ///
  /// [newTab] is the `+` at the end of Find's tab chips: the agent opens a tab
  /// of its own ([createTabFor]), the way the desktop's `+` opens a New Tab that
  /// becomes everyone's tab once its first harness is in it. It travels with
  /// the request rather than being armed here, so only the agent asked for
  /// from that `+` gets the tab — never a fork or a form opened later.
  ///
  /// Returns [tabFullText] when the tab already holds [deskMaxPanes]: the
  /// agent exists but joins no tab, and the caller says so.
  String? adopt(
    AgentRef agent, {
    String? name,
    String? tabId,
    bool newTab = false,
  }) {
    if (!_state.enabled) return null;
    final wanted = newTab || _newTabForNextAgent;
    final wantedName = _newTabName;
    _newTabForNextAgent = false;
    _newTabName = null;
    final pane = DeskPaneRef(
      machineId: agent.machineId,
      agentId: agent.agentId,
    );
    if (wanted) {
      createTabFor(agent, name: wantedName ?? name);
      return null;
    }
    final tab = _adoptingTab(tabId);
    if (tab == null) return null;
    return _add(tab, pane);
  }

  /// [tabFullForNewText] when a harness asked for now would join a full tab
  /// ([adopt] with the same [tabId] and [newTab]), for New Harness to refuse
  /// before anything is made — the desktop's rule. Changes nothing.
  String? refusalForNewAgent({String? tabId, bool newTab = false}) {
    if (!_state.enabled || newTab || _newTabForNextAgent) return null;
    final tab = _adoptingTab(tabId);
    return tab != null && tab.panes.length + tab.clones.length >= deskMaxPanes
        ? tabFullForNewText
        : null;
  }

  /// The tab [adopt] puts an agent in: the one handed in, when it is still on
  /// the desk, else the pick, when this phone still shows it ([shows]).
  DeskTab? _adoptingTab(String? tabId) {
    final handed = tabId == null
        ? null
        : _state.synced.where((t) => t.id == tabId).firstOrNull;
    if (handed != null) return handed;
    final active = _activeTabId;
    if (active == null || !(shows?.call(active) ?? true)) return null;
    return _state.synced.where((t) => t.id == active).firstOrNull;
  }

  /// A new tab holding [agent] alone, and the phone is in it from here.
  ///
  /// ⚠️ **Two ops, one write.** `tab.create` and the `pane.add` into it go in a
  /// single queue: they are applied optimistically in that order, sent in that
  /// order, and a desk that took the first but refused the second would leave a
  /// tab nobody asked for on every computer the person owns.
  ///
  /// ⚠️ **`nameIsCustom: false`.** The name is the agent's, not one a person
  /// typed, so a window is free to re-derive it when the tab holds something
  /// else later — the same as a tab opened on a desktop.
  ///
  /// Returns the tab's id, or null where there is no desk to write to.
  String? createTabFor(AgentRef agent, {String? name}) {
    if (!_state.enabled) return null;
    final id = _newTabId();
    final pane = DeskPaneRef(
      machineId: agent.machineId,
      agentId: agent.agentId,
    );
    _queue([
      {
        'op': 'tab.create',
        'id': id,
        'name': (name == null || name.trim().isEmpty) ? 'New Tab' : name.trim(),
        'nameIsCustom': false,
        'index': _state.synced.length,
      },
      {'op': 'pane.add', 'tabId': id, ...pane.toJson()},
    ]);
    // In it, because the person made it to be in it. Through [_pick] rather
    // than [select] so this does not notify twice — [_queue] already has.
    _pick(id);
    return id;
  }

  /// A tab renamed by hand on this phone.
  ///
  /// ⚠️ **`nameIsCustom: true`, and that is not the same field twice.** A tab
  /// carries the name of whatever is in it until somebody says otherwise: a
  /// window re-derives it as panes come and go, and [createTabFor] leaves that
  /// free. A name typed by a person is the exception every computer has to
  /// honour, and this flag is how they know — without it the next pane added on
  /// a desktop would quietly take the name back.
  ///
  /// A blank name is not a rename; it is a tap on Save with nothing typed, and
  /// the tab keeps what it had.
  void renameTab(String tabId, String name) {
    if (!_state.enabled) return;
    final trimmed = name.trim();
    // A name the backend refuses would be refused with every op in its write.
    if (trimmed.isEmpty || trimmed.length > nameMaxLength) return;
    final tab = _state.synced.where((t) => t.id == tabId).firstOrNull;
    if (tab == null || (tab.name == trimmed && tab.nameIsCustom)) return;
    _queue([
      {'op': 'tab.rename', 'id': tabId, 'name': trimmed, 'nameIsCustom': true},
    ]);
  }

  /// A tab closed by hand on this phone: it leaves the desk, and so every
  /// computer's tab row.
  ///
  /// ⚠️ **The tab, not its harnesses.** A window that hears the desk closed a
  /// tab releases its views and stops nothing (desktop `_deskReconcile`); the
  /// agents keep running and stay under All and in search. Stopping one is the
  /// harness's own Stop, which says what it ends.
  ///
  /// Closing the picked tab puts the pick on All, and an agent opened next
  /// does not move it.
  void closeTab(String tabId) {
    if (!_state.enabled) return;
    if (!_state.synced.any((t) => t.id == tabId)) return;
    // Before the write, so the notice it makes already has the phone out of it.
    if (_activeTabId == tabId) _pick(null);
    _queue([
      {'op': 'tab.close', 'id': tabId},
    ]);
  }

  /// An agent that already exists joins a tab the person picked — which need
  /// not be the tab the phone is in. Silent where the tab has it already: the
  /// panel offers agents a tab lacks, but the desk can have moved underneath.
  /// Returns [tabFullText] for a tab that holds [deskMaxPanes] already.
  String? addToTab(String tabId, AgentRef agent) {
    if (!_state.enabled) return null;
    final tab = _state.synced.where((t) => t.id == tabId).firstOrNull;
    if (tab == null) return null;
    return _add(
      tab,
      DeskPaneRef(machineId: agent.machineId, agentId: agent.agentId),
    );
  }

  /// [pane] into [tab], unless it is there already, or the tab is full: then
  /// nothing is sent and the refusal is returned.
  String? _add(DeskTab tab, DeskPaneRef pane) {
    if (tab.panes.contains(pane)) return null;
    // A clone tile is one of the tab's tiles too (#5664).
    if (tab.panes.length + tab.clones.length >= deskMaxPanes) {
      return tabFullText;
    }
    _queue([
      {'op': 'pane.add', 'tabId': tab.id, ...pane.toJson()},
    ]);
    return null;
  }

  /// The next agent made on this phone opens a TAB of its own instead of
  /// joining the one the phone is in — the `+` on the tab row, which asks for
  /// a new agent and then has nowhere to put it until the machine answers with
  /// one.
  ///
  /// ⚠️ **Disarmed by the very next [adopt], whether or not it was this one.**
  /// An intent that outlived a cancelled form would put somebody's next agent —
  /// made minutes later from the terminal's own `+` — in a tab of its own.
  /// [forgetNewTabIntent] is the cancel path; between the two, the flag cannot
  /// survive the screen that set it.
  ///
  /// [name]: the tab's, over the agent's own — Start on a computer just set up names it "code", the
  /// tab its screen then opens on.
  void openNextAgentInNewTab({String? name}) {
    _newTabForNextAgent = true;
    _newTabName = name;
  }

  /// The form closed without making anything — see [openNextAgentInNewTab].
  void forgetNewTabIntent() {
    _newTabForNextAgent = false;
    _newTabName = null;
  }

  bool _newTabForNextAgent = false;
  String? _newTabName;

  /// The desk's ids are 32 hex characters (backend `lib/desk.ts`), and a tab
  /// made here has to look like one made anywhere else.
  String _newTabId() {
    const hex = '0123456789abcdef';
    final random = Random();
    return String.fromCharCodes([
      for (var i = 0; i < 32; i++) hex.codeUnitAt(random.nextInt(16)),
    ]);
  }

  /// An agent deleted on this phone leaves every tab that held it.
  ///
  /// A window that had it open removes it too, as soon as it hears the agent is
  /// gone — but only a window that is RUNNING, and the person deleting an agent
  /// from a phone is by definition away from it. Left undone, the tab keeps a
  /// pane that can never attach.
  void drop(AgentRef agent) {
    if (!_state.enabled) return;
    final pane = DeskPaneRef(
      machineId: agent.machineId,
      agentId: agent.agentId,
    );
    final ops = [
      for (final tab in _state.synced)
        if (tab.panes.contains(pane))
          {'op': 'pane.remove', 'tabId': tab.id, ...pane.toJson()},
    ];
    if (ops.isEmpty) return;
    _queue(ops);
  }

  /// How long [fillClone] waits for the desk.
  static const _fillReadWait = Duration(seconds: 5);

  /// A clone tile's agent is made (#5664): in every tab that holds the tile,
  /// the agent takes its place, the clone leaving first, in one write. The
  /// window or phone that learns it first writes it; the same write from
  /// another is the same ops again. The desk is read first: filled already,
  /// and the agent moved or closed since, it would be put back by a phone
  /// that was in a pocket. One that does not answer holds up no agent.
  Future<void> fillClone(DeskCloneRef clone, String agentId) async {
    if (!_state.enabled) return;
    await _read(first: false).timeout(_fillReadWait, onTimeout: () {});
    if (_disposed || !_state.enabled) return;
    final pane = DeskPaneRef(machineId: clone.machineId, agentId: agentId);
    final ops = <Map<String, dynamic>>[];
    for (final tab in _state.synced) {
      final tiles = tab.tiles;
      final at = tiles.indexWhere((tile) => tile.key == clone.key);
      if (at < 0) continue;
      ops.add({'op': 'clone.remove', 'tabId': tab.id, ...clone.idJson});
      if (tab.panes.contains(pane)) continue;
      ops.add({
        'op': 'pane.add',
        'tabId': tab.id,
        ...pane.toJson(),
        'index': tiles.take(at).whereType<DeskPaneRef>().length,
      });
    }
    if (ops.isNotEmpty) _queue(ops);
  }

  /// A clone tile leaves every tab that holds it: its start was cancelled,
  /// or it failed and the person closed it (#5664).
  void dropClone(DeskCloneRef clone) {
    if (!_state.enabled) return;
    final ops = [
      for (final tab in _state.synced)
        if (tab.clones.any((c) => c.key == clone.key))
          {'op': 'clone.remove', 'tabId': tab.id, ...clone.idJson},
    ];
    if (ops.isNotEmpty) _queue(ops);
  }

  /// Believe the write, show it, and send it. The desk's answer (or a document
  /// from another computer) is applied over it afterwards, with anything still
  /// unacknowledged laid back on top.
  void _queue(List<Map<String, dynamic>> ops) {
    _state.synced = applyDeskOps(_state.synced, ops);
    _state.pending.addAll(ops);
    appLog.debug('desk', 'queued ${ops.map((op) => op['op']).join(' ')}');
    onChanged();
    unawaited(_flush());
  }

  Future<void> _flush() async {
    if (_disposed ||
        !_state.enabled ||
        _state.inFlight ||
        _state.pending.isEmpty) {
      return;
    }
    _state.inFlight = true;
    final generation = _generation;
    // Within the route's bounds: a queue that grew while the backend was out
    // of reach would otherwise be refused whole, good edits included.
    final batch = _state.pending.sublist(
      0,
      deskWriteLength(_state.pending, maxBytes: writeMaxBytes),
    );
    Map<String, dynamic>? raw;
    try {
      raw = await write(batch);
    } catch (error) {
      _state.inFlight = false;
      if (_disposed || generation != _generation) return;
      // Not kept: the same body can never pass (a 400 is the schema or the
      // daemon's body bound, a 413 the backend's), and kept it would hold
      // every later write behind it.
      if (error case ApiException(status: final int status)
          when status == 400 || status == 413) {
        await _dropRefused(batch, status);
        return;
      }
      // Kept, not dropped: an agent created in a tunnel still joins that tab
      // once there is a network again. Backoff, capped at a minute.
      _state.failures++;
      final wait = Duration(
        seconds: (5 * (1 << (_state.failures - 1).clamp(0, 4))).clamp(5, 60),
      );
      appLog.warn(
        'desk',
        'write failed (${batch.length} ops, retry in ${wait.inSeconds}s): $error',
      );
      _retry?.cancel();
      _retry = Timer(wait, () => unawaited(_flush()));
      return;
    }
    _state.inFlight = false;
    if (_disposed || generation != _generation) return;
    _state.failures = 0;
    _retry?.cancel();
    _retry = null;
    // Acknowledged, or not accepted (the desk is off here) — either way these
    // are no longer this phone's to replay.
    _state.pending.removeRange(0, batch.length.clamp(0, _state.pending.length));
    final doc = DeskDoc.fromJson(raw);
    if (doc == null) {
      appLog.info('desk', 'write not accepted — the desk is left alone');
      _state.enabled = false;
      _state.pending.clear();
      onChanged();
      return;
    }
    _apply(doc);
    if (_state.pending.isNotEmpty) unawaited(_flush());
  }

  /// [batch] was refused for good with [status]. It leaves the queue, the desk
  /// is read again so the tabs show what it holds (the phone rebuilds them from
  /// the desk and what is still pending, so the refused change is undone on
  /// screen), and what queued behind it is sent.
  Future<void> _dropRefused(
    List<Map<String, dynamic>> batch,
    int status,
  ) async {
    _state.pending.removeRange(0, batch.length.clamp(0, _state.pending.length));
    _state.failures = 0;
    _retry?.cancel();
    _retry = null;
    // A count, never the ops or the server's message: they can carry tab names.
    appLog.warn(
      'desk',
      'write refused ($status, ${batch.length} ops), dropped',
    );
    // A clock set back since counts as the minute gone, or the person would
    // hear nothing for as long as it went back.
    final at = now();
    final told = _refusalToldAt;
    if (told == null ||
        at.isBefore(told) ||
        at.difference(told) >= const Duration(minutes: 1)) {
      _refusalToldAt = at;
      onRefused?.call();
    }
    await _read(first: false);
    await _flush();
  }

  /// Sign-out, or a different account signing in: everything about the last
  /// desk goes, including writes it never managed to send. They were that
  /// account's, and this phone is no longer holding it.
  void reset() {
    _generation++;
    _retry?.cancel();
    _retry = null;
    // Not [pause]: a sign-out is not a pocket, and the next sign-in arms the net.
    _stopPolling();
    _joining = null;
    // All, handed on so the kept pick goes too: the next account is not in it. Handed on even
    // with nothing picked here, rather than through [_pick]: the pick the last run kept may not
    // have been read back ([restore]) yet.
    _activeTabId = null;
    onPicked?.call(null);
    _newTabForNextAgent = false;
    _state.reset();
  }

  void dispose() {
    _disposed = true;
    _retry?.cancel();
    _retry = null;
    _stopPolling();
  }
}
