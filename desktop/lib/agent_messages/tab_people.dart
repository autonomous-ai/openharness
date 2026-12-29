import 'dart:async';

import 'package:flutter/material.dart';

import '../core/models.dart' show Agent, ConnectionStatus;
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/skeleton.dart';
import '../state/app_state.dart';
import '../state/harness_activity.dart';
import '../widgets/desktop_chrome.dart';
import 'shared_tab_dialogs.dart';
import 'shared_tab_people.dart' show PeopleRow;
import 'shared_tab_placement.dart' show shortSharedText;
import '../widgets/laid_out_list.dart';

/// People in a tab that is not shared: this account's harnesses in it
/// (engine, computer, whether it works), and Invite People…, which shares the
/// tab. Repo and branch come from the daemon's `who`, which answers for shared
/// tabs only, so they are left out here.
class TabPeople extends StatelessWidget {
  const TabPeople({super.key, required this.app, required this.deskTabId});

  final AppNotifier app;
  final String deskTabId;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: Listenable.merge([app, app.agentUnread]),
      builder: (context, _) => _content(context),
    );
  }

  Widget _content(BuildContext context) {
    final swarm = app.swarms.where((s) => s.id == deskTabId).firstOrNull;
    final seen = <String>{};
    final rows = <Widget>[];
    var waiting = 0;
    for (final pane in swarm?.panes ?? const []) {
      final agentId = pane.agentId;
      if (agentId == null || !seen.add('${pane.machineId}\u0000$agentId')) {
        continue;
      }
      final state = app.machineStates[pane.machineId];
      // Only this account's computers: nothing here is another account's.
      if (state == null || state.belongsToOtherAccount) continue;
      // Its harnesses are not known yet: the shape of a row, not a name.
      if (state.agentLoadStatus != AgentLoadStatus.loaded) {
        waiting++;
        continue;
      }
      rows.add(_row(pane.machineId, agentId, state));
    }
    return LaidOutListView(
      key: const ValueKey('tab-people'),
      shrinkWrap: true,
      padding: EdgeInsets.zero,
      children: [
        if (waiting > 0)
          SkeletonList(
            key: const ValueKey('tab-people-loading'),
            rows: waiting,
            semanticsLabel: 'Loading harnesses',
          ),
        if (rows.isEmpty && waiting == 0)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(
              'No harnesses in this tab yet.',
              key: const ValueKey('tab-people-empty'),
              textAlign: TextAlign.center,
              style: DesktopChrome.text(size: 13, color: DesktopChrome.muted),
            ),
          ),
        ...rows,
        const SizedBox(height: 8),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              DesktopPill(
                key: const ValueKey('people-invite'),
                label: 'Invite People…',
                compact: true,
                onPressed: () =>
                    unawaited(showInvitePeople(context, app, deskTabId)),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _row(String machineId, String agentId, MachineState state) {
    final Agent? agent = state.agents.where((a) => a.id == agentId).firstOrNull;
    final name = shortSharedText(agent?.displayName ?? '', 40);
    final engine = shortSharedText(agent?.engine ?? '', 24);
    final machine = shortSharedText(state.machine.displayName, 24);
    final activity = tabMemberActivity(app, machineId, agentId);
    // Idle only when the machine is known and connected; otherwise no claim.
    final known =
        !state.isOffline &&
        (state.nodeOnline == true ||
            state.connectionStatus == ConnectionStatus.connected);
    final details = [
      if (engine.isNotEmpty) engine,
      if (machine.isNotEmpty) machine,
      if (activity != HarnessActivity.idle || known) activity.name,
    ].join(' · ');
    return PeopleRow(
      key: ValueKey('people-harness:$machineId/$agentId'),
      title: name.isEmpty ? agentId : name,
      detail: details,
    );
  }
}
