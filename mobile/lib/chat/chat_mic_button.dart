import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart' show CustomSemanticsAction;
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_action.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart' show MicSwipeDown;
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

/// Chat UI's mic, in the composer: the phone's own voice input, the same take the terminal's mic
/// records, transcribes and sends ([voiceMicAction]) — only drawn at the composer's size. A swipe
/// down throws a take away, or deletes a kept one, as on the terminal's mic ([voiceSwipeDown]).
class ChatMicButton extends StatelessWidget {
  const ChatMicButton({super.key, required this.voice, required this.session});

  final VoiceInputController voice;
  final TerminalSession session;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: voice,
    builder: (context, _) {
      AppTheme.watch(context);
      final action = voiceMicAction(voice, session);
      final face = action.face;
      final live = face == VoiceMicFace.listening;
      final waiting =
          face == VoiceMicFace.starting ||
          face == VoiceMicFace.busy ||
          face == VoiceMicFace.sending ||
          face == VoiceMicFace.cancelling;
      final Widget glyph = waiting
          ? SizedBox.square(
              dimension: 16,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: AppPalette.textSecondary,
              ),
            )
          : Icon(
              switch (face) {
                VoiceMicFace.listening => LucideIcons.audioLines,
                VoiceMicFace.sent => LucideIcons.check,
                VoiceMicFace.retry => LucideIcons.rotateCcw,
                VoiceMicFace.off => LucideIcons.micOff,
                _ => LucideIcons.mic,
              },
              size: 18,
              color: live ? Colors.white : AppPalette.textPrimary,
            );
      final tap = action.onPressed;
      final holdStart = action.onHoldStart;
      final holdFinish = action.onHoldFinish;
      final swipe = voiceSwipeDown(voice);
      return Semantics(
        button: true,
        label: live ? 'Send what was said' : 'Talk',
        // VoiceOver keeps one-finger swipes for itself: the swipe down is an action.
        onDismiss: swipe,
        customSemanticsActions: swipe == null
            ? null
            : {
                CustomSemanticsAction(
                  label: face == VoiceMicFace.retry ? 'Delete' : 'Cancel',
                ): swipe,
              },
        child: MicSwipeDown(
          onSwipeDown: swipe,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: tap,
            onLongPressStart: holdStart == null ? null : (_) => holdStart(),
            onLongPressEnd: holdFinish == null
                ? null
                : (_) => holdFinish(cancelled: false),
            onLongPressCancel: holdFinish == null
                ? null
                : () => holdFinish(cancelled: true),
            child: Container(
              width: 36,
              height: 36,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: live ? AppPalette.dangerFill : Colors.transparent,
              ),
              child: glyph,
            ),
          ),
        ),
      );
    },
  );
}
