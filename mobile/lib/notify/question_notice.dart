/// The dial's rule for a question waiting on the person, on a phone.
///
/// Ported from `ui_question_show` / `ui_question_close` in
/// `devices/harness-device/firmware/main/ui/ui_screens.c`, and the `question`
/// frames in `firmware/main/cable_client.c`. Keep the two in step.
///
/// What the dial does: a NEW question wakes the panel, takes the screen and
/// beeps; the same request heard again — the daemon re-announces every open
/// question after a reconnect — does nothing; a question answered anywhere
/// else is taken down. The phone marks a new question and takes the mark down
/// with it, and nothing louder (#6195): it never takes the screen from the
/// agent somebody is looking at, and the mark and the count say where to go.
library;

import 'package:harness_mobile/core/last_opened_agent.dart';

/// Which question each agent was last announced for.
///
/// Its own memory, and NOT the notifier's `blockedAgents`: that map lets go of
/// a question at its turn's end too, and the daemon re-announces every open
/// question on each new line. Read from there, a return to the app could mark
/// again one already known. Only the question's own end forgets it here.
class AskedQuestions {
  final _asked = <String, String>{};

  static String _key(AgentRef ref) => '${ref.machineId}/${ref.agentId}';

  /// Whether this is the first time [requestId] is heard for [ref], recording
  /// it either way. A different request on the same agent — the dialog moved
  /// on to its next page — is new.
  bool hear(AgentRef ref, String requestId) {
    final key = _key(ref);
    if (_asked[key] == requestId) return false;
    _asked[key] = requestId;
    return true;
  }

  /// Whether a question is open on [ref] right now.
  bool asking(AgentRef ref) => _asked.containsKey(_key(ref));

  /// The request open on [ref] right now, or null.
  String? openOn(AgentRef ref) => _asked[_key(ref)];

  /// The question stopped being on screen — answered, or its turn ended. An
  /// empty or null [requestId] means whichever one was open; a different one
  /// is a stale close for a question already replaced, and is ignored.
  ///
  /// Returns whether anything was forgotten.
  bool forget(AgentRef ref, {String? requestId}) {
    final key = _key(ref);
    final open = _asked[key];
    if (open == null) return false;
    if (requestId != null && requestId.isNotEmpty && requestId != open) {
      return false;
    }
    _asked.remove(key);
    return true;
  }

  /// The question each of [machineId]'s agents was last announced for.
  Map<AgentRef, String> askedOn(String machineId) {
    final prefix = '$machineId/';
    return {
      for (final MapEntry(:key, :value) in _asked.entries)
        if (key.startsWith(prefix))
          (machineId: machineId, agentId: key.substring(prefix.length)): value,
    };
  }

  void clear() => _asked.clear();
}
