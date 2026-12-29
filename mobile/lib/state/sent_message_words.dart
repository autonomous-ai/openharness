// The app's own words in the line over the message box; every other word there is Harness's own, as it came.
// Kept in step with the Desktop's (desktop/lib/state/sent_message_words.dart), which attaches nothing and looks for none.

const kWaitingToSend = 'Waiting to send';

String messagesWaiting(int n) => '$n messages waiting';

const kMayNotHaveBeenSent =
    'This may not have been sent. Check the agent first.';

/// Codex alone puts a message back in its own prompt (`AgentScreen.draft`). The computer's words (`messageStillWaitsText`,
/// cli/src/lib/messageHolds.ts), but at a Stop they name no message, so the app says them itself.
const kStillInPrompt =
    "Your message still waits in Codex's prompt. Press Enter in its terminal to send it, or clear it there.";

/// What the composer's `+` put in the agent's own prompt before the text was sent.
enum Attached { picture, file }

String attachedLeft(Attached what) => switch (what) {
  Attached.picture => "The picture may still be in the agent's prompt. Check before adding it again.",
  Attached.file => "The file may still be in the agent's prompt. Check before adding it again.",
};
