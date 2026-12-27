# Phone notifications

The Harness phone app (iOS and Android) posts no notifications, as of #6195 (2026-12-25). It shows no banner, plays
no sound and gives no vibration about an agent or a device, and it never asks for the permission to notify. Swarm's
remote delivery, phone token registration and APNs/FCM integration were removed before that.

Why: the app's notices were local, posted from its link to each computer. iOS suspends the app seconds after it leaves
the screen, so in a pocket it told almost nothing; opened again, every open question came back as new and rang. Real
push through the server, for a phone in a pocket, is a design of its own.

## What tells the person instead

In the app, as before:

- **The title.** Another agent asking: "api-fix needs you" at the title's right end, or "2 need you" for several
  (`_askingElsewhere` in `lib/phone/terminal_page.dart`). A tap opens the list.
- **The marks.** An agent with news carries a mark in the list: a question until it is answered anywhere, a finished
  turn until the person goes to the agent (`lib/notify/agent_announcer.dart`, `agent_unread.dart`). A finished turn
  is a mark only (#3607); a `silent` turn, one that said nothing and one of the agent on screen are none. A usage
  limit waits as a question (#5661). A Team account's agents are not marked.
- **Your devices.** Nothing is said over the app about the account's devices (#6276): no band and no dot. Settings
  counts the new ones, and Your devices says the rest: "New" on a device's row until It's mine or Remove, the list
  that froze with its review. Its History flags a removal by a device nobody had looked at (red, Review and Got it)
  and a device that left before anyone looked (Got it), each until its Got it. All of it holds over a restart and when
  it came while the app was closed, kept in the phone's own device log (`lib/viewer/device_log_sync.dart`) for the
  account it is of. This phone's own removal signs it out, and the sign-in says why.

Test evidence: `mobile/test/notify/` (the marks), `mobile/test/phone_edge/focus_behavior_test.dart` "agents asking: no
tap and no notice…", `mobile/test/state/device_pending_sync_test.dart` "on screen".

## What an older build left

- Notices an older build posted stay in the phone's list until the person clears them; a tap opens the app.
- Android keeps the channels an older build made (the app's and the Swarm's) in its settings, unused.
- iOS keeps the answer to the permission an older build asked. The app's icon number is only set by the Swarm
  leftovers' cleanup (`lib/core/swarm_leftovers.dart`), to zero, until 2027-02-14.
