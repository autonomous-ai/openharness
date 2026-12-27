import 'dart:async';

import 'package:flutter/foundation.dart';

import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_input_controller.dart';
import 'voice_mic_face.dart';
import 'voice_mic_mode.dart';

typedef VoiceMicAction = ({
  VoiceMicFace face,
  VoidCallback? onPressed,
  VoidCallback? onHoldStart,
  void Function({required bool cancelled})? onHoldFinish,
});

/// What the mic shows and does for the voice input's state right now.
///
/// Which set of callbacks comes back is decided by [voiceMicMode]: the tap mode
/// fills `onPressed` and the hold mode fills the two hold callbacks. The face is
/// worked out the same way for both — it describes the STATE, and only the
/// button knows which gesture reaches it.
///
/// [resend] sends what came back to this agent, on a page with no message box to show it in.
VoiceMicAction voiceMicAction(
  VoiceInputController voice,
  TerminalSession session, {
  VoidCallback? resend,
}) => micHoldsToTalk
    ? _holdAction(voice, session)
    : _tapAction(voice, session, resend);

/// A take begins, or a first task goes the way one does: meant for what runs in [session]'s pane now, or in a search or
/// a form for no agent's. Words still held stay meant for theirs, with what is said on top.
void beginWords(VoiceInputController voice, [TerminalSession? session]) {
  voice.forAgent = session != null;
  if (voice.transcript.isEmpty) voice.meantFor.clear();
  if (session != null) _meantFor(voice, session);
}

String _meantFor(VoiceInputController voice, TerminalSession session) =>
    voice.meantFor.putIfAbsent((
      machineId: session.machineId,
      agentId: session.agentId,
    ), () => session.engineId ?? '');

/// Where a take's words go. They name what they were begun for: it can end before they go, and the mic never shows
/// them, so a terminal must not run them. Begun elsewhere, they are for what runs here at the first press.
Future<bool> Function(String text) _deliver(
  VoiceInputController voice,
  TerminalSession session,
) {
  final deliver = session.voiceDeliver ?? session.sendComposerText;
  final engine = _meantFor(voice, session);
  voice.forAgent = true;
  return (text) => deliver(text, engine: engine);
}

/// Tap to talk, tap Send — [VoiceMicMode.tapToToggle].
///
/// The second tap ends the take and sends what was heard as a composer turn —
/// the daemon pastes it into the prompt and presses Return. A swipe down on the
/// mic is the way out while it listens (see `VoiceMicButton.onSwipeDown`).
///
/// ⚠️ **A composer turn, never keystrokes typed into the pane.** Typing the
/// words and pressing Return from here puts both on the wire in the same
/// instant, and a TUI reads characters arriving that fast as a PASTE: Codex's
/// paste-burst guard and Claude Code's paste detection both turn the Return
/// inside it into a newline. The words sat in the prompt, unsent, with the
/// cursor on the line under them. The daemon's `message` path is the one that
/// knows each engine: it pastes, waits as long as that engine needs, and
/// presses Return again if the words are still in the composer afterwards.
///
/// ⚠️ Tapping while the microphone is still OPENING calls it off rather than
/// sending: there is no take yet, and leaving the recording to start behind
/// the person's back is worse than asking for one more tap.
VoiceMicAction _tapAction(
  VoiceInputController voice,
  TerminalSession session,
  VoidCallback? resend,
) {
  // A message, which a chat that only watches its terminal sends too.
  final canSend = session.acceptsMessages;
  void send() => unawaited(voice.submit(_deliver(voice, session)));
  void start() {
    beginWords(voice, session);
    unawaited(voice.startListening());
  }

  if (voice.isSending) return _face(VoiceMicFace.sending);
  return switch (voice.status) {
    VoiceInputStatus.transcribing => _face(VoiceMicFace.busy),
    VoiceInputStatus.starting => _face(
      VoiceMicFace.starting,
      onPressed: () => unawaited(voice.stopListening()),
    ),
    // Live even with the terminal gone: the take still has to end, and words
    // that could not be sent are held for the retry face below.
    VoiceInputStatus.listening => _face(
      VoiceMicFace.listening,
      onPressed: send,
    ),
    // Words held from a send that did not land: the next tap sends them again.
    _ when voice.transcript.isNotEmpty => _face(
      VoiceMicFace.retry,
      onPressed: canSend ? send : null,
    ),
    // A take kept after its words were lost on the way or it was cut off: the tap sends it, and a
    // swipe down deletes it (`VoiceMicFab`).
    _ when voice.kept != null => _face(
      VoiceMicFace.retry,
      onPressed: canSend
          ? () => unawaited(voice.retryKept(_deliver(voice, session)))
          : null,
    ),
    // A message that did not go: as a kept take, the tap sends it and a swipe down deletes it.
    _ when resend != null => _face(
      VoiceMicFace.retry,
      onPressed: canSend ? resend : null,
    ),
    VoiceInputStatus.unavailable => _face(VoiceMicFace.off, onPressed: start),
    VoiceInputStatus.idle => _face(
      VoiceMicFace.talk,
      onPressed: canSend ? start : null,
    ),
  };
}

/// A swipe down on a mic: drops a take being recorded or heard again, or deletes the kept take
/// the mic's tap would send, or the message that came back ([drop]). Null when there is nothing to
/// throw away.
VoidCallback? voiceSwipeDown(VoiceInputController voice, {VoidCallback? drop}) {
  if (voice.status == VoiceInputStatus.listening || voice.tryingAgain) {
    return voice.clear;
  }
  // Not under words held from a failed send: the tap sends those.
  if (voice.transcript.isNotEmpty) return null;
  if (voice.kept != null) return voice.deleteKept;
  // Not while the mic is busy with a take: it doesn't show the message then.
  return voice.isIdle ? drop : null;
}

/// What came back to [session]'s agent and is still there, for the mic to send again.
String? returnedTo(TerminalSession session) =>
    session.sent?.returned(session.machineId, session.agentId);

/// Hold to talk, release to send — [VoiceMicMode.holdToTalk].
///
/// The whole cycle is one gesture, so there is no state the person can be left
/// stranded in and nothing to press a second time. Two things follow from that,
/// and both differ from the tap mode:
///
///  - **A release always ends the take**, including one that arrives while the
///    microphone is still opening. The pair that makes that safe is
///    [VoiceInputController.startHold] and [VoiceInputController.finishHold] —
///    a start and a release that know about each other, rather than two calls
///    racing over a status neither of them owns.
///  - **Words held from a failed send go with the next press.** A quick tap on
///    the retry face sends them as they are — a take too short to be speech is
///    no failure, see [VoiceInputController.submit] — and a hold that says more
///    sends them with what it adds.
VoiceMicAction _holdAction(
  VoiceInputController voice,
  TerminalSession session,
) {
  if (voice.isSending) return _face(VoiceMicFace.sending);
  if (voice.status == VoiceInputStatus.transcribing) {
    return _face(VoiceMicFace.busy);
  }
  // Recording, or the microphone opening: the thumb is down either way, and
  // what happens next is decided by how it comes up.
  if (voice.status == VoiceInputStatus.starting ||
      voice.status == VoiceInputStatus.listening) {
    return _face(
      voice.status == VoiceInputStatus.starting
          ? VoiceMicFace.starting
          : VoiceMicFace.listening,
      onPressed: _live,
      onHoldFinish: _release(voice, session),
    );
  }
  // A message, which a chat that only watches its terminal sends too.
  final canSend = session.acceptsMessages;
  // Refused microphone included: holding asks for it again, the same recovery
  // the tap mode offers, reached with the gesture this mode uses for everything.
  // Its release goes through [_release] like every other, which is what makes a
  // permission granted on that very prompt turn into a take that gets sent —
  // the person is already talking by then. A refusal that stands sends nothing,
  // because the transcript is empty and `submit` says nothing about that.
  final refused = voice.status == VoiceInputStatus.unavailable;
  final live = refused || canSend;
  return _face(
    // ⚠️ `retry` rather than `talk` when words are held, even though holding
    // does the same thing either way: the arrow is the only thing on this row
    // that says the last send did not land and the words are still here.
    refused
        ? VoiceMicFace.off
        : voice.transcript.isNotEmpty
        ? VoiceMicFace.retry
        : VoiceMicFace.talk,
    onPressed: live ? _live : null,
    onHoldStart: live
        ? () {
            beginWords(voice, session);
            unawaited(voice.startHold(_deliver(voice, session)));
          }
        : null,
    onHoldFinish: live ? _release(voice, session) : null,
  );
}

/// The thumb came up: the one way a hold ever ends.
///
/// Sliding off throws the take away, and anything held from a failed send with
/// it — somebody who slid off to cancel means this message, not just this breath
/// of it. Otherwise the controller sends what was said.
///
/// ⚠️ **[VoiceInputController.finishHold] rather than `submit`, because the
/// release can land before there is anything to submit.** Opening the microphone
/// takes two awaits and real hardware time, and a release inside that window
/// used to abandon the take while the start still in flight went on to open the
/// microphone anyway — a recording with no thumb on it, which nothing stopped
/// and whose audio joined the next take. `finishHold` hands that case back to
/// the start, which finishes and sends the moment it has a take to finish.
void Function({required bool cancelled}) _release(
  VoiceInputController voice,
  TerminalSession session,
) => ({required bool cancelled}) {
  if (cancelled) {
    voice.cancelHold();
    return;
  }
  unawaited(voice.finishHold(_deliver(voice, session)));
};

/// Marks the button live in hold mode without giving it anything to do on tap.
///
/// `onPressed` is what [VoiceMicButton] reads to decide whether it is enabled at
/// all — dimmed and deaf when null — and in hold mode the work is on the hold
/// callbacks instead. A no-op keeps the one meaning the flag has in common
/// across both modes.
void _live() {}

VoiceMicAction _face(
  VoiceMicFace face, {
  VoidCallback? onPressed,
  VoidCallback? onHoldStart,
  void Function({required bool cancelled})? onHoldFinish,
}) => (
  face: face,
  onPressed: onPressed,
  onHoldStart: onHoldStart,
  onHoldFinish: onHoldFinish,
);
