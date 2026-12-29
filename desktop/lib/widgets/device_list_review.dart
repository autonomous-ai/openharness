import 'package:flutter/material.dart';

import '../state/app_state.dart';

/// Machines, from a computer that can't be opened: the account's devices are listed there.
/// It steps out of Settings and any dialog over the workspace, which opens the picker
/// ([AppNotifier.requestMachines]).
void showDeviceListReview(BuildContext context, AppNotifier notifier) {
  Navigator.of(context, rootNavigator: true).popUntil((route) => route.isFirst);
  notifier.requestMachines();
}
