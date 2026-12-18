/// What a closing agent started, as its computer answers `agent_messages { action: 'children' }`
/// (CLI messages/childrenWire.ts), and the words the phone's warning says about it.
library;

/// One of the account's other computers with children of the closing agents. [count] is null
/// while it is still being asked; [more] says it had more than the 64 it was asked about.
class ChildrenComputer {
  const ChildrenComputer({
    required this.machineId,
    required this.name,
    this.count,
    this.more = false,
  });

  final String machineId, name;
  final int? count;
  final bool more;

  /// A computer as the wire names it, in a children answer or keep_children's `notKept`; null for
  /// anything else.
  static ChildrenComputer? fromJson(Object? json) {
    if (json is! Map) return null;
    final machineId = json['machineId'], name = json['name'];
    final count = json['count'], more = json['more'];
    if (machineId is! String || name is! String) return null;
    if (count != null && (count is! int || count < 0)) return null;
    if (more != null && more is! bool) return null;
    return ChildrenComputer(
      machineId: machineId,
      name: name,
      count: count as int?,
      more: more == true,
    );
  }
}

class ChildrenAnswer {
  const ChildrenAnswer({
    required this.here,
    this.away = const [],
    this.notAsked = const [],
  }) : unchecked = false;

  /// The ask failed, so nothing is counted; the warning still opens, because children never
  /// close without one.
  const ChildrenAnswer.unchecked()
    : here = 0,
      away = const [],
      notAsked = const [],
      unchecked = true;

  /// Live children on the parents' own computer.
  final int here;
  final List<ChildrenComputer> away, notAsked;
  final bool unchecked;

  /// Whether the close warns first.
  bool get any =>
      unchecked || here > 0 || away.isNotEmpty || notAsked.isNotEmpty;

  /// The answer as the wire carries it; null for anything else.
  static ChildrenAnswer? fromJson(Map<String, dynamic> json) {
    final here = json['here'], away = json['away'];
    final notAsked = json['notAsked'];
    if (here is! int || here < 0 || away is! List || notAsked is! List) {
      return null;
    }
    final awayRead = away.map(ChildrenComputer.fromJson).toList();
    final notAskedRead = notAsked.map(ChildrenComputer.fromJson).toList();
    if (awayRead.contains(null) || notAskedRead.contains(null)) return null;
    return ChildrenAnswer(
      here: here,
      away: awayRead.cast(),
      notAsked: notAskedRead.cast(),
    );
  }
}

/// The warning's count line. The phone is at none of the account's computers, so each is named:
/// [parents] is the name of the one the closing agents run on. Empty when only computers that did
/// not answer are left, as each has its own [notAnsweredLine].
String childrenLine(ChildrenAnswer answer, {required String parents}) {
  if (answer.unchecked) return 'Could not check what it started.';
  final parts = [
    if (answer.here > 0) (answer.here, false, parents),
    for (final computer in answer.away)
      if (computer.count case final count? when count > 0)
        (count, computer.more, computer.name),
  ];
  final counting = [
    for (final computer in answer.away)
      if (computer.count == null) computer.name,
  ];
  String plus(bool more) => more ? '+' : '';
  final total = parts.fold(0, (sum, part) => sum + part.$1);
  final more = parts.any((part) => part.$2);
  final started =
      'It started $total${plus(more)} '
      '${total == 1 && !more ? 'harness' : 'harnesses'}';
  final counted = switch (parts) {
    [] => null,
    [(_, _, final name)] => '$started on $name.',
    _ =>
      '$started: ${parts.map((p) => '${p.$1}${plus(p.$2)} on ${p.$3}').join(', ')}.',
  };
  final still = counting.isEmpty ? null : 'Counting on ${counting.join(', ')}…';
  if (counted == null && still == null) {
    return answer.notAsked.isEmpty ? 'Its harnesses have closed.' : '';
  }
  return [?counted, ?still].join(' ');
}

String notAnsweredLine(String computer) =>
    '$computer did not answer: its harnesses close when it is back, unless '
    'you keep them there.';

/// `keep_children`'s outcome. [error] is the sentence for Only, which then closes nothing; Close
/// all's drop of a keep goes on without it. [notKept] names the computers that did not keep them.
typedef KeepOutcome = ({String? error, List<String> notKept});
