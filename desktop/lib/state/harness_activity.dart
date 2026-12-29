import '../core/models.dart';
import '../notify/alert_sounds.dart';
import '../widgets/engine_identity.dart' show isTerminalEngine;
import 'app_state.dart';
import 'swarm.dart';

/// The TUI's states, ordered by a tab's most urgent member. Activity is
/// separate from unread results: a new turn always looks busy, not finished.
enum HarnessActivity {
  needsInput('?', 'Needs you'),
  failed('✗', 'Failed'),
  done('✓', 'Done · unread'),
  working('⠋', 'Working'),
  starting('◌', 'Starting'),
  unknown('◌', 'Status unavailable'),

  /// The turn is over and only its commands still run. The look of Idle.
  background('', 'Background'),
  idle('', 'Idle'),
  paused('■', 'Stopped'),
  offline('⊘', 'Offline');

  const HarnessActivity(this.mark, this.label);
  final String mark;
  final String label;
}

/// The same status vocabulary for native tabs and the menu bar overview.
/// Callers supply the pane's theme color, including the monochrome preference.
Map<String, Object> nativeActivityPayload(
  HarnessActivity activity, {
  int? color,
}) => {
  'mark': activity.mark,
  'label': activity.label,
  'working': activity == HarnessActivity.working,
  'color': ?color,
};

const activitySpinnerFrames = [
  '⠋',
  '⠙',
  '⠹',
  '⠸',
  '⠼',
  '⠴',
  '⠦',
  '⠧',
  '⠇',
  '⠏',
];
const activityFrameInterval = Duration(milliseconds: 100);

int activityFrameAt(DateTime time) =>
    (time.millisecondsSinceEpoch ~/ activityFrameInterval.inMilliseconds) %
    activitySpinnerFrames.length;

HarnessActivity? harnessActivity(
  AppNotifier app,
  String machineId,
  String agentId,
) {
  final machine = app.stateOf(machineId);
  final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
  // A shell or an unknown roster entry has no agent activity to report.
  if (machine == null || agent == null || isTerminalEngine(agent.engine)) {
    return null;
  }
  // A drop still held ([AppNotifier.holdsReach]) keeps its mark: one back
  // within the first retry changes no tile.
  if (machine.isOffline ||
      machine.needsLink ||
      (!machine.machine.isShared &&
          machine.connectionStatus != ConnectionStatus.connected &&
          !app.holdsReach(machineId))) {
    return HarnessActivity.offline;
  }
  if (agent.isStopped) return HarnessActivity.paused;
  if (agent.waitingFor == 'engine' ||
      agent.launchState == 'starting' ||
      agent.launchState == 'held') {
    return HarnessActivity.starting;
  }
  if (agent.launchState == 'failed') {
    return agent.launchError == 'RESUME_UNCONFIRMED'
        ? HarnessActivity.needsInput
        : HarnessActivity.failed;
  }
  if (machine.blockedAgents.containsKey(agentId)) {
    return HarnessActivity.needsInput;
  }
  // Another account's agents are told working or idle only.
  final background = machine.belongsToOtherAccount ? null : agent.background;
  // `waits`: the engine holds the turn open for its commands alone. A count
  // without it beside a turn at work is a command that runs along.
  if (machine.processingAgentIds.contains(agentId) &&
      background?.waits != true) {
    return HarnessActivity.working;
  }
  // Stopped at its account's limit, it waits for its person's answer: a turn
  // the limit refused is not a failed one.
  if (app.asksAtLimit(machineId, agentId)) return HarnessActivity.needsInput;
  if (machine.failedTurnAgents.contains(agentId)) return HarnessActivity.failed;
  if (app.agentUnread.kindFor(machineId, agentId) == AlertKind.done) {
    return HarnessActivity.done;
  }
  if (machine.unknownActivityAgentIds.contains(agentId)) {
    return HarnessActivity.unknown;
  }
  return background == null ? HarnessActivity.idle : HarnessActivity.background;
}

/// [harnessActivity] for a tab's people, Tab Activity and a viewer's header,
/// which know `working`, `failed`, `background` and `idle` only: a turn that
/// waits on the person is still working there.
HarnessActivity tabMemberActivity(
  AppNotifier app,
  String machineId,
  String agentId,
) {
  final processing =
      app.stateOf(machineId)?.processingAgentIds.contains(agentId) ?? false;
  return switch (harnessActivity(app, machineId, agentId)) {
    // Its turn is over, though its engine may still hold it open.
    HarnessActivity.failed => HarnessActivity.failed,
    HarnessActivity.background => HarnessActivity.background,
    HarnessActivity.done || HarnessActivity.unknown => HarnessActivity.idle,
    _ when processing => HarnessActivity.working,
    _ => HarnessActivity.idle,
  };
}

/// A viewer refers to its owner; showing the same harness twice adds no vote.
HarnessActivity? tabActivity(AppNotifier app, Swarm tab) {
  if (tab.isStore || tab.isOrchestrator) return null;
  HarnessActivity? result;
  final seen = <(String, String)>{};
  for (final pane in tab.panes) {
    final id = pane.isViewer ? pane.ownerAgentId : pane.agentId;
    if (id == null || !seen.add((pane.machineId, id))) continue;
    final state = harnessActivity(app, pane.machineId, id);
    if (state != null && (result == null || state.index < result.index)) {
      result = state;
    }
  }
  return result;
}
