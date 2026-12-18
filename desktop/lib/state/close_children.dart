/// Before a close stops an agent that started harnesses, the person sees how
/// many and where, and picks Close all, Only it, or Cancel (#5704,
/// docs/plans/2026-12-18-close-warns-children-design.md).
///
/// The parents' computer counts: `agent_messages { action: 'children' }`
/// answers its own count at once and names each other computer; with
/// `away: true` it asks each of them (CLI `messages/closeChildren.ts`). Only is
/// `keep_children`, which keeps them there and on each other computer. This is
/// the reading of those answers and the warning's count line; `AppNotifier`
/// sends them.
library;

import '../logging/app_log.dart';
import '../ws/ws_conn.dart';

/// How long a client waits for either answer: the daemon's own bounds (4 s a
/// computer, 12 s in all) plus the trip.
const closeChildrenWait = Duration(seconds: 15);

/// The most ids `children`'s `closing` carries, the daemon's own bound.
const closingMax = 128;

/// A computer of the account, and, in `away`, how many of the parents'
/// harnesses run there: null while it is still being counted.
class ChildrenComputer {
  const ChildrenComputer({
    required this.machineId,
    required this.name,
    this.count,
    this.more = false,
  });
  final String machineId, name;
  final int? count;

  /// It had more than the 64 it was asked about: [count] reads as 64+.
  final bool more;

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

/// `children`'s answer: the live harnesses the parents started on their own
/// computer ([here]), on each other computer ([away]), and the computers that
/// could not be asked ([notAsked]).
class ChildrenAnswer {
  const ChildrenAnswer({
    required this.here,
    this.away = const [],
    this.notAsked = const [],
  }) : unchecked = false;

  /// D7: the ask failed, so nothing is counted; the warning still opens.
  const ChildrenAnswer.unchecked()
    : here = 0,
      away = const [],
      notAsked = const [],
      unchecked = true;

  final int here;
  final List<ChildrenComputer> away, notAsked;
  final bool unchecked;

  /// Whether the close warns. A computer named but not yet counted, or not
  /// asked, may still hold some.
  bool get any =>
      unchecked || here > 0 || away.isNotEmpty || notAsked.isNotEmpty;

  /// The answer as the wire carries it; null for anything else.
  static ChildrenAnswer? fromJson(Map<String, dynamic> json) {
    final here = json['here'];
    if (here is! int || here < 0) return null;
    List<ChildrenComputer>? computers(Object? list) {
      if (list is! List) return null;
      final read = list.map(ChildrenComputer.fromJson).toList();
      return read.contains(null) ? null : read.cast<ChildrenComputer>();
    }

    final away = computers(json['away']);
    final notAsked = computers(json['notAsked']);
    if (away == null || notAsked == null) return null;
    return ChildrenAnswer(here: here, away: away, notAsked: notAsked);
  }
}

/// The warning's count line, in Global Constraints' words. Every count is a
/// computer's in [ChildrenAnswer.away], each parents' computer's own count
/// folded in there by the dialog. "here" is said only for the computer the
/// person is at ([isHere]). Empty when nothing is counted and every computer
/// left did not answer: their own [notAnsweredLine]s say it.
String childrenLine(
  ChildrenAnswer answer, {
  required bool Function(String machineId) isHere,
}) {
  if (answer.unchecked) return 'Could not check what it started.';
  String where(ChildrenComputer computer) =>
      isHere(computer.machineId) ? 'here' : 'on ${computer.name}';
  // Each computer's count and where it is.
  final parts = <(String, String)>[];
  var total = 0;
  var more = false;
  // The computers still counting, this one as "here".
  var countingHere = false;
  final countingOn = <String>[];
  for (final computer in answer.away) {
    final count = computer.count;
    if (count == null) {
      if (isHere(computer.machineId)) {
        countingHere = true;
      } else {
        countingOn.add(computer.name);
      }
    } else if (count > 0) {
      parts.add(('$count${computer.more ? '+' : ''}', where(computer)));
      total += count;
      more |= computer.more;
    }
  }
  final on = countingOn.isEmpty ? null : 'on ${countingOn.join(', ')}';
  final countingLine = !countingHere && on == null
      ? null
      : 'Counting ${[if (countingHere) 'here', ?on].join(' and ')}…';
  if (parts.isEmpty) {
    if (countingLine != null) return countingLine;
    return answer.notAsked.isEmpty ? 'Its harnesses have closed.' : '';
  }
  final started =
      'It started $total${more ? '+' : ''} '
      '${total == 1 && !more ? 'harness' : 'harnesses'}';
  final counted = parts.length == 1
      ? '$started ${parts.single.$2}.'
      : '$started: ${[for (final (n, at) in parts) '$n $at'].join(', ')}.';
  return countingLine == null ? counted : '$counted $countingLine';
}

/// A computer that was not asked, or did not answer in time.
String notAnsweredLine(String computer) =>
    '$computer did not answer: its harnesses close when it is back, unless '
    'you keep them there.';

/// `keep_children`'s outcome: [error] is the failure's kind (as
/// [childrenFailureKind]) when the parents' computer did not keep them;
/// [notKept] names each other computer that did not.
class KeepOutcome {
  const KeepOutcome({this.error, this.notKept = const []});
  final String? error;
  final List<String> notKept;
}

/// A failed ask, by kind, for the log and for [KeepOutcome.error]: `old` (the
/// parents' CLI predates the action), `guest` (the person is a guest on the
/// parents' computer), `unavailable` (its messages service is down),
/// `timeout`, or `error`.
String childrenFailureKind(Object error) => switch (error) {
  WsRequestFailure(code: 'UNKNOWN_ACTION') => 'old',
  WsRequestFailure(code: 'GUEST_NOT_ALLOWED') => 'guest',
  WsRequestFailure(code: 'MESSAGES_UNAVAILABLE') => 'unavailable',
  WsRequestTimeout() => 'timeout',
  _ => 'error',
};

/// Sends one `agent_messages` request to the parents' computer.
typedef ChildrenRequest = Future<Map<String, dynamic>> Function(
  Map<String, dynamic> payload,
);

/// R7: null for an older computer, and for a guest, whose ask the core's guest
/// policy refuses with exactly `GUEST_NOT_ALLOWED`: both close as today. A
/// guest may close only a harness it started, and that one runs as the guest's
/// own user with no Harness token, so it starts no harnesses: nothing to count.
/// Any other failure, an unreadable answer included, is unchecked. Each
/// failure logs its kind.
/// [closing]: every harness the close stops, so a child closing with its
/// parent is counted nowhere; past [closingMax], the rest are counted.
Future<ChildrenAnswer?> askChildren(
  ChildrenRequest request,
  List<String> agentIds, {
  required List<String> closing,
  required bool away,
}) async {
  Object failure;
  try {
    final answer = ChildrenAnswer.fromJson(
      await request({
        'action': 'children',
        'agentIds': agentIds,
        'closing': closing.take(closingMax).toList(),
        if (away) 'away': true,
      }),
    );
    if (answer != null) return answer;
    failure = const FormatException('children');
  } catch (error) {
    failure = error;
  }
  final kind = childrenFailureKind(failure);
  appLog.warn('close', 'children ask: $kind');
  return kind == 'old' || kind == 'guest'
      ? null
      : const ChildrenAnswer.unchecked();
}

/// `keep_children` on the parents' computer; [keep] false drops any keep (D2).
/// Each failure logs its kind, Only's keep and Close all's drop alike.
Future<KeepOutcome> askKeepChildren(
  ChildrenRequest request,
  List<String> agentIds, {
  required bool keep,
}) async {
  String kind;
  try {
    final answer = await request({
      'action': 'keep_children',
      'agentIds': agentIds,
      if (!keep) 'keep': false,
    });
    final notKept = answer['notKept'];
    if (notKept is List) {
      final names = [
        for (final computer in notKept) ChildrenComputer.fromJson(computer),
      ];
      if (!names.contains(null)) {
        return KeepOutcome(notKept: [for (final c in names) c!.name]);
      }
    }
    kind = 'error';
  } catch (error) {
    kind = childrenFailureKind(error);
  }
  appLog.warn('close', 'children ask: $kind');
  return KeepOutcome(error: kind);
}
