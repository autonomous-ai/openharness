// The app's own words in the line over the message box; every other word there is Harness's own, as it came.
// Kept in step with the Desktop's (desktop/lib/state/sent_message_words.dart), which attaches nothing.

const kWaitingToSend = 'Waiting to send';

String messagesWaiting(int n) => '$n messages waiting';

const kMayNotHaveBeenSent =
    'This may not have been sent. Check the agent first.';

/// What the composer's `+` put in the agent's own prompt before the text was sent.
enum Attached { picture, file }

String attachedLeft(Attached what) => switch (what) {
  Attached.picture => "The picture may still be in the agent's prompt. Check before adding it again.",
  Attached.file => "The file may still be in the agent's prompt. Check before adding it again.",
};
