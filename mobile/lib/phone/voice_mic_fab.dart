import 'dart:async';

import 'package:flutter/material.dart';

import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_language_store.dart';
import 'voice_input_controller.dart';
import 'voice_mic_action.dart';
import 'voice_mic_button.dart';
import 'voice_mic_face.dart';
import 'voice_mic_mode.dart';

/// The mic, floating over the terminal, in [TerminalActionColumn].
///
/// ⚠️ **Floating rather than in a row.** A row under the terminal would take
/// its height off the remote shell; floating, the button costs the terminal
/// nothing but the corner it covers.
///
/// ⚠️ **The corner, deliberately — not centred, and not over the middle.** A
/// terminal's newest output is the line being read, and it runs left to right:
/// the right end of the last few lines is the least of it.
///
/// ⚠️ **No `×` and no status body.** The mic says what it is doing with its own
/// face and the halo behind it, and words appear above it only when something
/// went wrong — see `voice_bar_line.dart`.
class VoiceMicFab extends StatefulWidget {
  const VoiceMicFab({
    super.key,
    required this.voice,
    required this.session,
    this.working = false,
  });

  final VoiceInputController voice;
  final TerminalSession session;

  /// The agent is working — see [VoiceMicCore.working].
  final bool working;

  /// How long a landed send wears its tick before the mic is back at rest.
  static const Duration sentHold = Duration(milliseconds: 900);

  @override
  State<VoiceMicFab> createState() => _VoiceMicFabState();
}

class _VoiceMicFabState extends State<VoiceMicFab>
    with SingleTickerProviderStateMixin {
  VoiceInputController get voice => widget.voice;

  VoiceMicAction get _action =>
      voiceMicAction(voice, widget.session, resend: _resend);

  /// No voice of its own to hold it: a send that fails puts the text back where it was
  /// ([SentMessages.notSent]).
  VoidCallback? get _resend {
    final session = widget.session;
    final text = returnedTo(session);
    if (text == null) return null;
    return () =>
        unawaited((session.voiceDeliver ?? session.sendComposerText)(text));
  }

  /// Runs for [VoiceMicFab.sentHold] after a send lands; the tick shows while
  /// it does. A controller rather than a timer so the page settles when it ends
  /// and nothing is left pending if the page goes away first.
  late final AnimationController _sent = AnimationController(
    vsync: this,
    duration: VoiceMicFab.sentHold,
  )..addStatusListener(_onSentStatus);

  Listenable? _watched;

  /// The face at the last change — what tells a send that landed from any
  /// other way back to rest.
  VoiceMicFace? _lastFace;

  @override
  void initState() {
    super.initState();
    _watch();
  }

  @override
  void didUpdateWidget(VoiceMicFab old) {
    super.didUpdateWidget(old);
    if (old.voice != widget.voice || old.session != widget.session) {
      _unwatch();
      _watch();
    }
  }

  @override
  void dispose() {
    _unwatch();
    _sent.dispose();
    super.dispose();
  }

  void _watch() {
    final watched = Listenable.merge([
      widget.voice,
      widget.session,
      widget.session.sent,
    ]);
    watched.addListener(_onChange);
    _watched = watched;
    _lastFace = _action.face;
  }

  void _unwatch() {
    _watched?.removeListener(_onChange);
    _watched = null;
  }

  /// ⚠️ **The one place a landed send is seen.** The controller goes from
  /// sending straight back to rest, and rest is also where a cleared or an
  /// abandoned take ends up. Sending → rest with no notice is the only path
  /// that means the words arrived: a send that failed always leaves
  /// `VoiceNotice.notSent` behind, and keeps its words for the retry face.
  void _onChange() {
    final face = _action.face;
    if (_lastFace == VoiceMicFace.sending &&
        face == VoiceMicFace.talk &&
        voice.notice == null) {
      _sent.forward(from: 0);
    }
    _lastFace = face;
    if (mounted) setState(() {});
  }

  void _onSentStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed && mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final action = _action;
    // Over [VoiceMicFace.talk] only: a take started during the tick is the
    // take to show, and nothing else may be hidden behind it.
    final face = action.face == VoiceMicFace.talk && _sent.isAnimating
        ? VoiceMicFace.sent
        : action.face;
    return VoiceMicButton(
      face: face,
      onPressed: action.onPressed,
      // ⚠️ No language shortcut in hold-to-talk: press-and-hold is what records
      // there, and a picker opening out of a held mic would fire in the middle
      // of every sentence. Settings ▸ Voice language is the way to it.
      onLongPress: micHoldsToTalk
          ? null
          : () => unawaited(showVoiceLanguagePicker(context)),
      onHoldStart: action.onHoldStart,
      onHoldFinish: action.onHoldFinish,
      working: widget.working,
      level: voice.level,
      // Called off: the take is dropped, and nothing is kept. On a kept take, or a message that
      // came back, it is deleted.
      onSwipeDown: voiceSwipeDown(
        voice,
        drop: returnedTo(widget.session) == null
            ? null
            : () => widget.session.sent?.dropReturned(
                widget.session.machineId,
                widget.session.agentId,
              ),
      ),
    );
  }
}
