import '../accounts/account_lines.dart';
import '../notify/alert_sounds.dart';
import 'app_state.dart';
import 'harness_activity.dart';
import 'harness_sessions.dart';
import 'swarm_navigation.dart';

/// A current question or an unread result, using the existing alert ledger.
class InboxNotification {
  const InboxNotification({
    required this.machineId,
    required this.agentId,
    required this.title,
    required this.detail,
    this.need,
    required this.kind,
    required this.unavailable,
  });

  final String machineId, agentId, title, detail;

  /// What it needs of the person, in one line.
  final String? need;

  /// What is read out of it: its need, then [detail], which says where it is.
  String get line => [?need, detail].join(' · ');
  final AlertKind kind;
  final String? unavailable;
  String get id => '$machineId/$agentId';
  String get label => switch (kind) {
    AlertKind.needsYou => 'Needs input',
    AlertKind.failed => 'Failed',
    AlertKind.done => 'Finished',
  };
  HarnessActivity get activity => switch (kind) {
    AlertKind.needsYou => HarnessActivity.needsInput,
    AlertKind.failed => HarnessActivity.failed,
    AlertKind.done => HarnessActivity.done,
  };
}

List<InboxNotification> notificationInbox(AppNotifier app) {
  final kinds = <(String, String), AlertKind>{
    for (final item in app.agentUnread.newestFirst)
      (item.machineId, item.agentId): item.kind,
  };
  // Questions survive a reconnect and remain actionable even if an old unread
  // mark was evicted. Merely opening this list never acknowledges a question.
  for (final row in harnessSessions(app)) {
    if (row.needsInput &&
        !app.questionNotificationRead(row.machineId, row.agent.id)) {
      kinds[(row.machineId, row.agent.id)] = AlertKind.needsYou;
    }
  }
  // A stop at a limit is asked about again, with no new mark, when its switch was not made.
  for (final agent in app.unreadAccountStops) {
    kinds[agent] = AlertKind.needsYou;
  }
  return [
    for (final entry in kinds.entries)
      ?_notification(app, entry.key.$1, entry.key.$2, entry.value),
  ];
}

InboxNotification? _notification(
  AppNotifier app,
  String machineId,
  String agentId,
  AlertKind kind,
) {
  final machine = app.stateOf(machineId);
  final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
  final atLimit = app.unreadAccountStop(machineId, agentId) != null;
  final asks = app.questionFor(machineId, agentId) != null || atLimit;
  // A question that closed is no longer a notification to answer.
  if (kind == AlertKind.needsYou && !asks) return null;
  final current = asks ? AlertKind.needsYou : kind;
  final question = app.questionToSay(machineId, agentId);
  final project = agent == null ? null : machine?.projectOf(agent);
  final branch = agent?.gitContext?.branchLabel ?? project?.shownBranch;
  return InboxNotification(
    machineId: machineId,
    agentId: agentId,
    title: agent?.displayName ?? 'Unavailable harness',
    detail: [
      machine?.machine.displayName ?? 'Unavailable machine',
      if (project?.label case final name? when name.isNotEmpty) name,
      if (branch != null && branch.isNotEmpty) branch,
    ].join('  '),
    need:
        question?.oneLine ??
        (atLimit ? limitNeed(app.accounts.choice(machineId, agentId)) : null),
    kind: current,
    unavailable: harnessSessionUnavailable(machine, agent),
  );
}

/// Opens [row]'s harness where it is and acknowledges the notification it
/// opened. True when something opened.
Future<bool> openInboxNotification(
  AppNotifier app,
  InboxNotification row,
) async {
  final readToken = app.agentUnread.readTokenFor(row.machineId, row.agentId);
  (String?, String?) asked() => (
    app.questionFor(row.machineId, row.agentId)?.requestId,
    app.unreadAccountStop(row.machineId, row.agentId),
  );
  final shown = asked();
  final destination = swarmDestinations(app)
      .where(
        (item) =>
            item.machineId == row.machineId && item.agentId == row.agentId,
      )
      .firstOrNull;
  final opened =
      destination != null &&
      await activateSwarmDestination(
        app,
        destination,
        destinationSwarmId: app.activeSwarmId,
      );
  // Opening acknowledges this notification. Its question stays pending
  // until the daemon confirms an answer, independently of unread state.
  if (opened &&
      app.agentUnread.readTokenFor(row.machineId, row.agentId) == readToken &&
      asked() == shown) {
    app.readAgentNotification(row.machineId, row.agentId, readToken: readToken);
  }
  return opened;
}
