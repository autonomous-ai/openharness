import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../state/account_devices.dart' show registerRefusalSentence;
import '../state/app_state.dart';

/// Machines, from a machine that asks for its password while this app's device list is frozen
/// ([AppNotifier.deviceListNeedsReview]): the list pins no machine again until it is reviewed.
/// It steps out of Settings and any dialog over the workspace, which opens the picker
/// ([AppNotifier.requestMachines]).
void showDeviceListReview(BuildContext context, AppNotifier notifier) {
  Navigator.of(context, rootNavigator: true).popUntil((route) => route.isFirst);
  notifier.requestMachines();
}

/// The line under a machine's password prompt while this app's device list is frozen — or the backend
/// refused this app a place on the account for having too many devices: the password is one way in,
/// the devices list the other. And why [machine] asks for its password, where that is known
/// ([MachineState.linkAsk]). Nothing while none holds.
class DeviceListReviewLine extends StatelessWidget {
  const DeviceListReviewLine({
    super.key,
    required this.notifier,
    this.machine,
    this.center = false,
  });

  final AppNotifier notifier;
  final MachineState? machine;
  final bool center;

  // Listens itself: it sits under prompts that do not rebuild when the device list changes.
  @override
  Widget build(BuildContext context) =>
      ListenableBuilder(listenable: notifier, builder: _build);

  Widget _build(BuildContext context, Widget? _) {
    grid.AppTheme.watch(context);
    final review = notifier.deviceListNeedsReview,
        tooMany = notifier.deviceListTooMany;
    final ask = machine?.linkAskLine;
    if (!review && !tooMany && ask == null) return const SizedBox.shrink();
    return Wrap(
      alignment: center ? WrapAlignment.center : WrapAlignment.start,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 4,
      children: [
        for (final line in [
          ?ask,
          if (review) 'Your device list needs a review.',
          if (tooMany) registerRefusalSentence('TOO_MANY'),
        ])
          Text(
            line,
            textAlign: center ? TextAlign.center : TextAlign.start,
            style: grid.AppType.body(color: grid.AppPalette.textSecondary),
          ),
        if (review || tooMany || machine?.noRoom == true)
          TextButton(
            key: const Key('device-list-review'),
            onPressed: () => showDeviceListReview(context, notifier),
            child: const Text('Machines'),
          ),
      ],
    );
  }
}
