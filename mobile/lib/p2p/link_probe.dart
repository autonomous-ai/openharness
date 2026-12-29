import 'dart:async';

/// Put on the channel as plain text, and sent straight back by a machine whose answer said `probe: true`.
/// Nothing but itself: no terminal sees it, on either end.
const terminalP2pProbe = 'p2p_probe';

/// Asks a silent channel whether it is still there (#6191), as the CLI's `linkProbe.ts` does; its times and
/// reasons are there. In short: a key or an ask with nothing back for [askAfter], or [idleAfter] with no byte
/// in, sends one probe, and a channel that brings nothing within [answerWithin] of it is quiet.
///
/// The phone has one step more: half-way through that wait [onUnanswered] asks the relay as well. Its
/// socket shows this side no sign of life of its own, and a channel is left only for a relay that is there.
class LinkProbe {
  LinkProbe({
    required this.send,
    required this.onUnanswered,
    required this.onQuiet,
    required this.now,
  });

  static const askAfter = Duration(seconds: 2);
  static const idleAfter = Duration(seconds: 10);
  static const answerWithin = Duration(seconds: 6);

  final void Function() send;
  final void Function() onUnanswered;

  /// Nothing came back for the probe that went out at `probedAt`. Still watching, it probes again.
  final void Function(DateTime probedAt) onQuiet;
  final DateTime Function() now;

  bool _watching = false;
  Timer? _timer;
  late DateTime _firesAt;
  late DateTime _heardAt;
  DateTime? _askedAt;
  DateTime? _probedAt;
  bool _relayAsked = false;

  void start() {
    if (_watching) return;
    _watching = true;
    // The silence before anyone watched is not this link's.
    _heardAt = now();
    _askedAt = _probedAt = null;
    _arm(idleAfter);
  }

  void stop() {
    _watching = false;
    _timer?.cancel();
    _timer = null;
    _askedAt = _probedAt = null;
  }

  /// A key or an ask went out on the channel: something should come back.
  void asked() {
    if (!_watching || _probedAt != null || _askedAt != null) return;
    final at = _askedAt = now();
    if (_firesAt.isAfter(at.add(askAfter))) _arm(askAfter);
  }

  /// Anything came in on the channel.
  void heard() {
    if (!_watching) return;
    _heardAt = now();
    _askedAt = null;
    if (_probedAt == null) return;
    _probedAt = null;
    _arm(idleAfter);
  }

  /// Asks now: the app is back in front, and what the channel did meanwhile nobody saw.
  void probeNow() {
    if (_watching && _probedAt == null) _probe();
  }

  void _arm(Duration delay) {
    _timer?.cancel();
    _firesAt = now().add(delay);
    _timer = Timer(delay, _fire);
  }

  void _fire() {
    final at = now();
    // A timer this late did not run: the phone slept, and that silence is not the machine's. Ask afresh.
    if (at.difference(_firesAt) > answerWithin) return _probe();
    final probedAt = _probedAt;
    if (probedAt == null) {
      var due = _heardAt.add(idleAfter);
      final askDue = _askedAt?.add(askAfter);
      if (askDue != null && askDue.isBefore(due)) due = askDue;
      return at.isBefore(due) ? _arm(due.difference(at)) : _probe();
    }
    if (!_relayAsked) {
      _relayAsked = true;
      _arm(answerWithin ~/ 2);
      return onUnanswered();
    }
    _probedAt = null;
    onQuiet(probedAt);
    if (_watching && _probedAt == null) _probe();
  }

  void _probe() {
    _probedAt = now();
    _askedAt = null;
    _relayAsked = false;
    _arm(answerWithin ~/ 2);
    send();
  }
}
