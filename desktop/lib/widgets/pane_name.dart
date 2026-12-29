import 'package:path/path.dart' as p;

import '../core/dsh_catalog.dart' show DshEntry;
import '../core/models.dart' show Agent, kUntitledPane;
import '../state/app_state.dart';
import '../state/machine_reach.dart';
import '../state/terminal_pane.dart';

// A pane's one name (#5144): its header and its row in the List layout both
// read it here, so the two never disagree.

/// What [pane]'s header calls it, and so its List row. It follows the tile
/// `PaneGrid` draws: a terminal with a session is named as its session is
/// (its `TerminalPanel` header); one without, as its status header says.
String paneName(AppNotifier app, TerminalPane pane) {
  final machine = app.stateOf(pane.machineId);
  Agent? agent(String? id) =>
      machine?.agents.where((agent) => agent.id == id).firstOrNull;
  if (pane.sharedHarness case final grant?) return grant.name;
  // A clone tile is named after its repository until its agent starts.
  if (pane.clone case final clone?) return clone.repository.split('/').last;
  switch (pane.kind) {
    case PaneKind.web:
      return viewerPaneName(
        agent(pane.ownerAgentId),
        machine?.dsh.entries ?? const [],
      );
    case PaneKind.finder:
      return p.basename(pane.finderRoot!);
    case PaneKind.browser:
      return 'Browser';
    case PaneKind.companion:
      return 'Companion';
    case PaneKind.devices:
      return 'Devices';
    case PaneKind.terminal:
  }
  final agentId = pane.agentId;
  final known = agent(agentId);
  if (known != null && known.isCloud) return known.displayName;
  if (pane.session case final session?) return session.agentName;
  // An empty tile whose computer has not listed its agent in this run: the
  // name this computer last knew (#6188), the computer's only without one.
  final saved = pane.lastAgentName;
  if (machine == null) {
    return agentId == null ? 'Machine' : saved ?? kUntitledPane;
  }
  if (known != null) return known.displayName;
  if (agentId == null) return machine.machine.displayName;
  if (paneMachineNeedsLink(machine) || machineReach(app, machine) != null) {
    return saved ?? machine.machine.displayName;
  }
  // The daemon's first scan may simply not have reached it yet.
  if (machine.localEndpoint?.scanning ?? false) return saved ?? kUntitledPane;
  // Gone from its machine: its id is all that is left to name it by.
  return agentId;
}

/// Whether [machine] waits for a link to this computer.
bool paneMachineNeedsLink(MachineState machine) =>
    machine.isRemote && !machine.isLocalMachine && machine.needsLink;

/// What a harness's viewer pane is called, so the harness's name is not printed twice beside its
/// terminal. The daemon's answer first; from a daemon that predates it, the shared viewer's name
/// from this machine's catalog ("3D Viewer"); else the harness's name and "Viewer"; else "Viewer".
String viewerPaneName(Agent? owner, Iterable<DshEntry> catalog) {
  if (owner == null) return 'Viewer';
  if (owner.viewerName case final name?) return name;
  final entry = catalog.where((e) => e.id == owner.dsh).firstOrNull;
  final used = entry?.viewerUse;
  if (used != null) {
    final viewer = catalog.where((e) => e.id == used).firstOrNull;
    if (viewer != null && viewer.name.trim().isNotEmpty) {
      return viewer.name.trim();
    }
  }
  final harness = owner.dshName ?? entry?.name;
  return harness == null || harness.trim().isEmpty
      ? 'Viewer'
      : '${harness.trim()} Viewer';
}
