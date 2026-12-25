import 'app_state.dart';

// Why a machine's tiles can't reach it, and every word said about it (#6188).
// The tile, its large card, the retained screen's notice, the band over the
// workspace, New Harness and the accounts lines all read their words here, so
// no screen names a cause another one does not.

/// Why the tiles of a machine can't reach it. Each from its own fact, and the
/// first that holds wins: while this computer is the cause, nothing is said
/// about the others.
enum MachineReach {
  /// This computer's own Harness isn't running: its daemon is down.
  harnessNotRunningHere,

  /// This computer's own link is down ([AppNotifier.ownLinkDown]): the other
  /// computers may be fine.
  thisComputerOffline,

  /// Another computer doesn't answer: asleep, without internet, or not
  /// running Harness. This computer can't tell which.
  computerOffline,
}

/// Why [machine]'s tiles can't reach it, or null while they can. This
/// computer's own agents go on without a link, so its link never makes them
/// unreachable.
MachineReach? machineReach(AppNotifier app, MachineState machine) {
  if (machine.isLocalMachine) {
    return _harnessDown(machine) ? MachineReach.harnessNotRunningHere : null;
  }
  if (machine.nodeOnline != false) return null;
  final here = app.localMachineState;
  if (here != null && _harnessDown(here)) {
    return MachineReach.harnessNotRunningHere;
  }
  if (app.ownLinkDown) return MachineReach.thisComputerOffline;
  return MachineReach.computerOffline;
}

bool _harnessDown(MachineState machine) =>
    machine.nodeOnline == false || !machine.usesLocalTransport;

/// The tile's one line, and the retained screen's first sentence.
String reachLine(MachineReach reach, String computer) => switch (reach) {
  MachineReach.harnessNotRunningHere =>
    'Harness is not running on this computer.',
  MachineReach.thisComputerOffline => 'This computer is offline. Reconnecting…',
  MachineReach.computerOffline => computerOfflineLine(computer),
};

/// [computer] doesn't answer, said where only its name is known (the
/// accounts screens).
String computerOfflineLine(String computer) => '$computer is offline.';

/// The large card's words. [command]: it shows the `harness start` row;
/// [retry]: its Retry now. [status] goes beside the spinner.
typedef ReachCard = ({
  String heading,
  String? detail,
  bool command,
  bool retry,
  String status,
});

ReachCard reachCard(MachineReach reach, String computer) => switch (reach) {
  MachineReach.harnessNotRunningHere => (
    heading: 'Harness is offline',
    detail:
        'The Harness daemon on this machine isn\'t running. Start it — it '
        'reuses the SSO session already saved here. The selected harness '
        'will attach automatically when it comes online.',
    command: true,
    retry: true,
    status: 'Checking…',
  ),
  // Nothing to run and nothing to retry: no other computer is asked while
  // this one has no link, and it comes back by itself.
  MachineReach.thisComputerOffline => (
    heading: 'This computer is offline',
    detail: null,
    command: false,
    retry: false,
    status: 'Reconnecting…',
  ),
  MachineReach.computerOffline => (
    heading: '$computer is offline',
    detail:
        'It may be asleep, have no internet, or not be running Harness. '
        'This tile comes back by itself.',
    command: true,
    retry: true,
    status: 'Checking…',
  ),
};

/// The band over the workspace while its panes wait: [names] are the
/// account's computers that are all offline. While this computer's own link
/// is down it is the one band, and names none of them.
({String heading, String detail}) offlineBand(
  AppNotifier app,
  List<String> names,
) {
  if (app.ownLinkDown) {
    return (
      heading: 'This computer is offline',
      detail: "Other computers' panes reconnect when it is back.",
    );
  }
  final one = names.length == 1;
  final who = one
      ? names.single
      : '${names.sublist(0, names.length - 1).join(', ')} and ${names.last}';
  return (
    heading: one ? '$who is offline' : '$who are offline',
    detail: one
        ? 'Its panes reconnect when it is back.'
        : 'Their panes reconnect when they are back.',
  );
}
