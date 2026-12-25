import 'dart:async';

import 'package:flutter/widgets.dart';

import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/core/last_opened_agent.dart';
import 'package:harness_mobile/logging/app_log.dart';

import 'agent_notice.dart';
import 'agent_unread.dart';
import 'done_notice.dart';
import 'limit_notice.dart';
import 'question_notice.dart';

/// Who the news is about.
typedef NoticeAgent = ({AgentRef ref, String name, String machine});

/// A turn that ended as news, waiting for the daemon to say whether it is.
typedef _AwaitingTier = ({
  NoticeAgent agent,
  TurnEnd end,
  bool Function() watching,
  Timer timer,
});

/// Marks the agents with news the person has not gone to: a finished turn by [turnEndMarks], a question
/// unless its agent is on screen. The phone tells nothing louder (#6195): what needs the person is in
/// the title and the list. The notifier says what happened; this decides what it is worth.
class AgentAnnouncer {
  AgentAnnouncer({
    bool Function()? inFront,
    this.tierWait = const Duration(seconds: 4),
    this.inTeamAccount,
  }) : _inFront = inFront ?? _appInFront;

  /// Whether an agent runs in a Harness Team account: a teammate's work on
  /// this person's Mac. Its turns and questions are not this person's news, so
  /// none is marked (2026-11-05: Dee's phone told of a teammate's tester in a
  /// task she was not part of). Null counts every agent as the person's own.
  /// Set after construction by the app, which knows the machines; read at each
  /// turn and question, never remembered.
  bool Function(AgentRef agent)? inTeamAccount;

  bool _teams(AgentRef ref) => inTeamAccount?.call(ref) ?? false;

  final unread = AgentUnread();
  final _asked = AskedQuestions();

  /// Each agent's last stop at its account's usage limit, open or over.
  final _limits = <AgentRef, LimitStop>{};

  bool _atLimit(AgentRef ref) => _limits[ref]?.isOpen ?? false;

  /// The last time Claude Code's own menu at its limit was asked on an agent, by its request id.
  final _limitMenus = <AgentRef, String>{};

  /// How long a turn's end waits for the daemon's tier. It follows
  /// `turn_ended` by the daemon's decision — at most a second of Jev — and the
  /// relay; an older daemon's `turn_summary`, with none, comes at once. A
  /// recap held for a sub-agent comes later than this, and its turn is marked
  /// by the old rule rather than not at all.
  final Duration tierWait;

  /// Turns that ended as news and wait for their tier: the newest per agent.
  final _awaitingTier = <AgentRef, _AwaitingTier>{};

  final bool Function() _inFront;

  /// Whether the app is on screen. ⚠️ Tolerant of there being NO binding, as
  /// the desktop's `lifecycle` is: plain `test()`s drive the notifier without
  /// one, and `WidgetsBinding.instance` throws rather than answering null.
  /// Unknown counts as in front, which errs toward the agent on screen being
  /// seen there rather than marked.
  static bool _appInFront() {
    try {
      final state = WidgetsBinding.instance.lifecycleState;
      return state == null || state == AppLifecycleState.resumed;
    } catch (_) {
      return true;
    }
  }

  bool get inFront => _inFront();

  /// One turn ended. [watching] is whether [agent] is the one on screen —
  /// only asked when the app is in front.
  void turnEnded(
    NoticeAgent agent,
    TurnEnd end, {
    required bool Function() watching,
  }) {
    // Whatever it was asking, the turn it asked in is over — and a turn that
    // ends with nothing to say must not leave the question's mark standing.
    questionClosed(agent.ref);
    if (_teams(agent.ref)) return;
    _markEnd(agent, end, watching: watching);
  }

  /// One turn ended, and the daemon says whether it is news on the
  /// `turn_summary` after it ([tierDecided]). The mark waits for that, at most
  /// [tierWait]; an end that is not news waits for nothing. Where the person
  /// is, is read when it is marked. [dialogOpen]: the agent is still on an
  /// engine's dialog, which outlives its turn until the daemon closes it, so
  /// its mark stays and no "done" is marked over it. [failed]: it ended in an
  /// error.
  void turnEndedAwaitingTier(
    NoticeAgent agent,
    TurnEnd end, {
    required bool Function() watching,
    bool dialogOpen = false,
    bool failed = false,
  }) {
    if (!dialogOpen) questionClosed(agent.ref);
    if (!end.replay && !end.subagent) {
      _limits[agent.ref]?.turnEnded(well: !failed && !end.aborted);
    }
    _awaitingTier.remove(agent.ref)?.timer.cancel();
    if (_teams(agent.ref)) return;
    if (!isNewsEnd(end)) {
      appLog.debug('notify', 'turn end · ${_short(agent.ref)} · not news');
      return;
    }
    _awaitingTier[agent.ref] = (
      agent: agent,
      end: end,
      watching: watching,
      timer: Timer(tierWait, () => tierDecided(agent.ref, null)),
    );
  }

  /// The daemon said how [ref]'s turn tells — or nothing ([tier] null: an
  /// older daemon, or not in time).
  void tierDecided(AgentRef ref, NoticeTier? tier) {
    final waiting = _awaitingTier.remove(ref);
    if (waiting == null) return;
    waiting.timer.cancel();
    appLog.debug('notify', 'tier · ${_short(ref)} · ${tier?.name ?? 'none'}');
    // A question asked since — Command Code asks AFTER its turn — is what the
    // person has to act on, and the daemon says no "done" over one either
    // (cli `lib/agentNotifications.ts`).
    if (_asked.asking(ref)) return;
    final end = waiting.end;
    _markEnd(waiting.agent, (
      aborted: end.aborted,
      replay: end.replay,
      subagent: end.subagent,
      reply: end.reply,
      tier: tier,
    ), watching: waiting.watching);
  }

  void _markEnd(
    NoticeAgent agent,
    TurnEnd end, {
    required bool Function() watching,
  }) {
    // The turn that the limit refused ends as a finished one does, and what
    // the person has to act on stands over a "done" in any case.
    if (_atLimit(agent.ref)) return;
    final front = inFront;
    final seen = front && watching();
    final marks = turnEndMarks(end, inFront: front, watching: seen);
    // Ids and decisions only: what the turn said stays out of the log.
    appLog.debug(
      'notify',
      'done · ${_short(agent.ref)} · ${front ? 'front' : 'away'}${seen ? ' · watching' : ''} · ${marks ? 'marked' : 'none'}',
    );
    if (marks) unread.mark(agent.ref, NoticeKind.done);
  }

  static String _short(AgentRef ref) =>
      ref.agentId.length > 8 ? ref.agentId.substring(0, 8) : ref.agentId;

  /// The agent stopped to ask the person something. [requestId] is the
  /// daemon's id for it, which a re-announce repeats: only a new one marks.
  /// [atLimit]: it is Claude Code's own menu at its usage limit, which is one
  /// piece of news with that limit ([limitRead]).
  void questionAsked(
    NoticeAgent agent, {
    required String requestId,
    required String prompt,
    required bool Function() watching,
    bool atLimit = false,
  }) {
    final ref = agent.ref;
    if (_teams(ref)) return;
    if (!_asked.hear(ref, requestId)) {
      appLog.debug('notify', 'question · ${_short(ref)} · open already · none');
      return;
    }
    if (atLimit) {
      _limitMenus[ref] = requestId;
      final limit = _limits[ref];
      if (limit != null && limit.takesMenu(requestId)) {
        limit.menuId = requestId;
        unread.mark(ref, NoticeKind.question);
        appLog.debug('notify', 'question · ${_short(ref)} · the limit · marked');
        return;
      }
    }
    _markQuestion(ref, watching);
  }

  /// A question is marked unless its agent is on screen, whose pane shows it.
  void _markQuestion(AgentRef ref, bool Function() watching) {
    final front = inFront;
    final seen = front && watching();
    appLog.debug(
      'notify',
      'question · ${_short(ref)} · ${front ? 'front' : 'away'}${seen ? ' · watching · none' : ' · marked'}',
    );
    if (!seen) unread.mark(ref, NoticeKind.question);
  }

  /// [agent]'s frame came, with [state] of its account: a limit the person is
  /// asked about ([AgentAccountState.asks]) is marked once, by the rules of a
  /// question. Null, or any other state: it has its answer, or is over.
  void limitRead(
    NoticeAgent agent,
    AgentAccountState? state, {
    required String Function() line,
    required bool Function() watching,
  }) {
    final ref = agent.ref, known = _limits[ref];
    if (_teams(ref)) return;
    if (state == null || !state.asks) {
      return _limitClosed(ref);
    }
    final isSame = known?.id == state.stop;
    if (isSame) {
      // A switch that was not made may say another account's reset.
      if (state.isOffer) known!.limit = state.limit;
      if (known!.isOpen) return;
    }
    final menu = switch (_asked.openOn(ref)) {
      final open? when open == _limitMenus[ref] => open,
      _ => null,
    };
    final isAgain =
        known != null && !known.isPast && known.limit == state.limit;
    if (isSame) {
      known!.isOpen = true;
    } else {
      _limits[ref] = LimitStop(
        state.stop!,
        state.limit,
        menuId: menu ?? (isAgain ? known.menuId : null),
      );
    }
    // The turn it refused ended as a finished one does. That one is marked no more.
    _awaitingTier.remove(ref)?.timer.cancel();
    _markQuestion(ref, watching);
  }

  /// [ref]'s limit, as the last launch of the app kept it.
  void limitKept(AgentRef ref, AgentAccountState state) {
    if (_teams(ref) || _limits.containsKey(ref) || !state.asks) return;
    _limits[ref] = LimitStop(state.stop!, state.limit);
  }

  /// A turn of [ref] began, live.
  void turnStarted(AgentRef ref) => _limits[ref]?.turnStarted();

  /// [ref] is in its computer's list no more.
  void limitGone(AgentRef ref) => _limitClosed(ref);

  /// [ref]'s limit is over: its mark goes, but for a question of the agent's own.
  void _limitClosed(AgentRef ref) {
    final limit = _limits[ref];
    if (limit == null || !limit.isOpen) return;
    limit.isOpen = false;
    final open = _asked.openOn(ref);
    if (open == null || open == limit.menuId) {
      unread.clear(ref, kind: NoticeKind.question);
    }
  }

  /// The question is off the pane — answered here, by hand, on another client
  /// or on the dial. Its mark goes with it: news nobody can act on any more is
  /// not news. A finished turn's mark is left alone.
  void questionClosed(AgentRef ref, {String? requestId}) {
    if (!_asked.forget(ref, requestId: requestId)) return;
    // Its limit has still no answer.
    if (_atLimit(ref)) return;
    if (unread.kindFor(ref) != NoticeKind.question) return;
    unread.clear(ref, kind: NoticeKind.question);
  }

  /// [machineId] said which of its questions are open at all — as an app
  /// connects, after each one still open (cli `core/questions.ts`
  /// `reannounceRemote`). One announced here and not among them was answered
  /// while the phone was away: its mark goes, as on a close.
  void questionsOpen(String machineId, Set<String> requestIds) {
    for (final MapEntry(key: ref, value: requestId)
        in _asked.askedOn(machineId).entries) {
      if (!requestIds.contains(requestId)) {
        questionClosed(ref, requestId: requestId);
      }
    }
  }

  /// The person went to the agent — tapped its row, or came back to the app
  /// on it. Whatever it was carrying has been read, and a finished turn still
  /// waiting for its tier is not marked after.
  void seen(AgentRef ref) {
    _awaitingTier.remove(ref)?.timer.cancel();
    unread.clear(ref);
  }

  /// The agent is gone. An agent that no longer exists cannot be gone to.
  void forgetAgent(AgentRef ref) {
    _asked.forget(ref);
    _limits.remove(ref);
    _limitMenus.remove(ref);
    seen(ref);
  }

  /// Signed out: nothing any of it was about is this person's any more.
  void reset() {
    _cancelAwaiting();
    unread.clearAll();
    _asked.clear();
    _limits.clear();
    _limitMenus.clear();
  }

  void _cancelAwaiting() {
    for (final waiting in _awaitingTier.values) {
      waiting.timer.cancel();
    }
    _awaitingTier.clear();
  }

  void dispose() {
    _cancelAwaiting();
    unread.dispose();
  }
}
