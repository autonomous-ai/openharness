// The app's own words in the line over the message box; every other word there is Harness's own, as it came.
// Kept in step with the phone's (mobile/lib/state/sent_message_words.dart), which also says what was attached.

const kWaitingToSend = 'Waiting to send';

String messagesWaiting(int n) => '$n messages waiting';

const kMayNotHaveBeenSent =
    'This may not have been sent. Check the agent first.';
