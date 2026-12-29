import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/link_words.dart';

import 'phone_sheet.dart';

/// The one question before a computer leaves the account, wherever its Remove is: Settings ▸
/// Computers and the page of one that can't be opened (in Your devices a key goes alone). What a yes does is
/// [AppNotifier.deleteMachine]: its key off the account's list, then its machine record.
///
/// ⚠️ **Not "Unlink this phone".** Unlinking drops this phone's own pin and leaves the computer as
/// it was. What this does not touch is the computer's disk: the projects stay.
Future<bool> askRemoveMachine(
  BuildContext context,
  AppNotifier notifier,
  String machineId, {
  required String name,
}) {
  final hostname = notifier.stateOf(machineId)?.machine.hostname?.trim() ?? '';
  return confirmPhoneAction(
    context,
    // The Remove row's own icon — see [confirmPhoneAction].
    icon: LucideIcons.trash2300,
    title: removeComputerTitle(name),
    // What the computer calls itself, when the account's name for it differs — two computers
    // renamed alike are still told apart at the one step that removes one.
    detail: hostname.isEmpty || hostname == name ? null : hostname,
    message: removeComputerMessage(name),
    confirmLabel: 'Remove',
  );
}

/// Asks, then removes. Says something only when it fails: the computer leaving the list is the report
/// that it worked.
Future<void> confirmRemoveMachine(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
) async {
  final machine = notifier.stateOf(machineId)?.machine;
  if (machine == null) return;
  final messenger = ScaffoldMessenger.maybeOf(context);
  final confirmed = await askRemoveMachine(
    context,
    notifier,
    machineId,
    name: machine.displayName,
  );
  if (!confirmed) return;
  final error = await notifier.deleteMachine(machineId);
  if (error == null || messenger == null || !messenger.mounted) return;
  messenger.showSnackBar(SnackBar(content: Text(error)));
}

/// "Try again" on a computer that reads offline or is stuck connecting — see
/// [AppNotifier.retryMachine]. The row's own word moves with the answer, so this says something only
/// when the account itself could not be read.
Future<void> retryComputer(
  BuildContext context,
  AppNotifier notifier,
  String machineId,
) async {
  final error = await notifier.retryMachine(machineId);
  if (error == null || !context.mounted) return;
  ScaffoldMessenger.maybeOf(context)
      ?.showSnackBar(SnackBar(content: Text(error)));
}
