import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/state/app_state.dart';

import 'close_children_sheet.dart';
import 'phone_sheet.dart';

/// The one "Delete agent" confirmation on the phone, opened from every place an
/// agent can be deleted: the list row's hold and the terminal page's `⋯`.
///
/// Its own file for the reason the desktop's `widgets/delete_agent_dialog.dart`
/// is: two copies would be two wordings of one irreversible act, and two ways of
/// reporting that it failed. Same argument order as that one, so the pair reads
/// as the same function on two platforms.
///
/// ⚠️ The wording has to say the work goes with it. Unlinking a machine — the
/// other red row in the same sheet — only ends this phone's link and leaves every
/// agent running; this destroys the agent on the machine. Both arrive looking
/// identical, so only the sentence tells them apart.
///
/// Nothing here removes anything from the screen. [AppNotifier.deleteAgent]
/// drops the agent from its machine's list and detaches every pane still showing
/// it; the list rebuilds off the notifier, and an open terminal page leaves on
/// its own once its pane is gone (`terminal_page.dart`, the `_hadPane` branch).
Future<void> confirmDeleteAgent(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId,
  String agentName,
) async {
  // Where it runs, under the title — "machine · folder", the line the rename dialog carries — read
  // off the notifier as it stands now. An agent already gone from the list names the machine alone.
  final machine = notifier.stateOf(machineId);
  final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
  final warned = await warnChildren(context, notifier, machineId, agentId);
  if (warned.choice == CloseChildren.cancel || !context.mounted) return;
  // Close all or Only already said yes to stopping it: a second question would ask it again.
  final confirmed =
      warned.choice != CloseChildren.none ||
      await confirmPhoneAction(
        context,
        // The Stop row's own icon — see [confirmPhoneAction].
        icon: LucideIcons.trash2300,
        title: 'Stop $agentName?',
        detail: [
          ?machine?.machine.displayName,
          ?agent?.project?.label,
        ].where((part) => part.isNotEmpty).join(' · '),
        // ⚠️ **The desktop's own sentence, word for word**, because it is the same
        // `agent_delete` on the wire (`AppNotifier.deleteAgent`, and desktop's
        // `widgets/delete_agent_dialog.dart`) — and the two used to describe it
        // differently. This phone said the unfinished work went with it; the
        // desktop says the files and the conversation stay. One call cannot be both,
        // and the desktop's is the one that matches what the daemon does: the
        // harness and its terminal session end, the folder on the machine does not.
        message:
            'Stop this harness? Project files and saved conversation history are '
            'kept.',
        confirmLabel: 'Stop',
      );
  if (!confirmed || !context.mounted) return;
  // Held before the stop: the terminal page it was opened from leaves once its pane goes.
  final messenger = ScaffoldMessenger.maybeOf(context);
  final error = await notifier.deleteAgent(machineId, agentId);
  final said = error ?? warned.notKept.join('\n');
  if (said.isEmpty) return;
  messenger?.showSnackBar(SnackBar(content: Text(said)));
}

/// Delete Harness: a harness and its saved conversation, gone for good ([AppNotifier.purgeAgent]) —
/// the desktop's `confirmDeleteHarness`, in its words. Stop keeps the conversation to reopen; this
/// is how a harness leaves for good. Opened from the same places as Stop, beside it.
///
/// A conversation its machine cannot prove safe to erase is kept there, and the notice says so.
///
/// Like Stop, nothing here takes anything off the screen: [AppNotifier.purgeAgent] drops the agent
/// and detaches its pane, and the page showing it leaves on its own.
Future<void> confirmPurgeAgent(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
  String agentId,
  String agentName,
) async {
  final machine = notifier.stateOf(machineId);
  final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
  // Refused before the confirm, as the desktop does: a confirm it would not honour asks for nothing.
  final refusal = agent == null ? null : AppNotifier.purgeRefusal(agent);
  if (refusal != null) {
    ScaffoldMessenger.maybeOf(context)
        ?.showSnackBar(SnackBar(content: Text(refusal)));
    return;
  }
  // A running one's delete stops it, so it warns first. Delete's own prompt still follows, as it
  // erases the conversation.
  final warned = await warnChildren(context, notifier, machineId, agentId);
  if (warned.choice == CloseChildren.cancel || !context.mounted) return;
  final confirmed = await confirmPhoneAction(
    context,
    icon: LucideIcons.trash300,
    title: 'Delete $agentName?',
    detail: [
      ?machine?.machine.displayName,
      ?agent?.project?.label,
    ].where((part) => part.isNotEmpty).join(' · '),
    // A terminal keeps no conversation, and only a stopped one gets here.
    message: agent?.engine == 'terminal'
        ? 'Delete this terminal? It cannot be opened again. Project files are '
              'kept.'
        : 'Delete this harness and its saved conversation? It stops if running, '
              'and it cannot be opened again. Project files are kept. To keep the '
              'conversation to reopen later, use Stop Harness instead.',
    confirmLabel: 'Delete',
  );
  if (!confirmed || !context.mounted) return;
  final messenger = ScaffoldMessenger.maybeOf(context);
  final (:error, :kept) = await notifier.purgeAgent(machineId, agentId);
  // What the machine could not prove safe to erase stays on it: said, so "deleted" never claims
  // more than went.
  final said = error != null
      ? [error]
      : [if (kept.isNotEmpty) 'Deleted. ${kept.join(' ')}', ...warned.notKept];
  if (said.isEmpty) return;
  messenger?.showSnackBar(SnackBar(content: Text(said.join('\n'))));
}
