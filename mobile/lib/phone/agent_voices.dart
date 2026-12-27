import 'dart:async';

import 'package:harness_mobile/core/last_opened_agent.dart' show AgentRef;
import 'package:harness_mobile/logging/app_log.dart';

import 'voice_input_controller.dart';

/// The voice input of each agent, above the page that shows it: opening another agent takes the page away, and a take
/// with the backend, the words of a send that failed or a kept take stay their agent's (#6297). One with none of these
/// goes with its page.
class AgentVoices {
  /// The most takes held with their audio for agents not on screen: five minutes is about 10 MB. Over it the oldest kept
  /// one goes, and its agent's mic says so.
  static const most = 8;

  /// The agent left last is the last.
  final _voices = <AgentRef, VoiceInputController>{};

  /// How many pages show each: a page built again for its agent comes before the old one goes.
  final _pages = <AgentRef, int>{};

  /// Whose kept take went over [most], still to be told.
  final _lost = <AgentRef>{};
  bool _disposed = false;

  /// A page of [agent] is here, until [leave].
  VoiceInputController open(
    AgentRef agent,
    VoiceInputController Function() create,
  ) {
    _pages.update(agent, (pages) => pages + 1, ifAbsent: () => 1);
    final voice = _voices[agent] ??= _made(agent, create());
    if (_lost.remove(agent)) voice.sayLost();
    return voice;
  }

  VoiceInputController _made(AgentRef agent, VoiceInputController voice) =>
      voice..addListener(() => scheduleMicrotask(() => _settle(agent, voice)));

  /// The page went. [send] is how words that come from here on reach [agent].
  void leave(AgentRef agent, Future<bool> Function(String text) send) {
    final pages = _pages[agent]! - 1;
    if (pages > 0) {
      _pages[agent] = pages;
      return;
    }
    _pages.remove(agent);
    final voice = _voices.remove(agent)!..leavePage(send);
    _voices[agent] = voice;
    _settle(agent, voice);
  }

  /// Lets go of [voice] once no page shows it and nothing is in its hand.
  void _settle(AgentRef agent, VoiceInputController voice) {
    if (_pages.containsKey(agent) || _voices[agent] != voice) return;
    if (_disposed || voice.isIdle && voice.kept == null) {
      _voices.remove(agent);
      voice.dispose();
      return;
    }
    final audio = [
      for (final MapEntry(:key, :value) in _voices.entries)
        if (!_pages.containsKey(key) && value.holdsAudio) key,
    ];
    if (audio.length <= most) return;
    final oldest = audio.where((key) => _voices[key]!.kept != null).firstOrNull;
    if (oldest == null) return;
    appLog.warn('voice', 'over $most takes held: the oldest kept one goes');
    _lost.add(oldest);
    _voices[oldest]!.deleteKept();
  }

  /// The agent was deleted.
  void agentGone(String machineId, String agentId) =>
      _forget((agent) => agent == (machineId: machineId, agentId: agentId));

  /// The computer left the account.
  void machineGone(String machineId) =>
      _forget((agent) => agent.machineId == machineId);

  /// Signed out.
  void clear() => _forget((_) => true);

  void _forget(bool Function(AgentRef agent) gone) {
    _lost.removeWhere(gone);
    for (final MapEntry(:key, :value) in _voices.entries.toList()) {
      if (gone(key)) value.forget();
    }
  }

  void dispose() {
    _disposed = true;
    for (final MapEntry(:key, :value) in _voices.entries.toList()) {
      _settle(key, value);
    }
  }
}
