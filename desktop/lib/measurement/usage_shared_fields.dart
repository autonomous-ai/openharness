import 'package:flutter/material.dart';

/// “See what’s shared”: opens, in place, what product usage sharing sends and how long it is kept. The one copy of
/// that text for Tim's row in Settings ▸ Experimental, signed in or not, and the web's Privacy page.
class UsageSharedFields extends StatefulWidget {
  const UsageSharedFields({super.key});

  @override
  State<UsageSharedFields> createState() => _UsageSharedFieldsState();
}

class _UsageSharedFieldsState extends State<UsageSharedFields> {
  bool _open = false;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    mainAxisSize: MainAxisSize.min,
    children: [
      TextButton(
        onPressed: () => setState(() => _open = !_open),
        // Inside the button, so a screen reader hears it as the button's own state.
        child: Semantics(
          expanded: _open,
          child: Text(_open ? 'Hide shared fields' : 'See what’s shared'),
        ),
      ),
      if (_open) ...[
        const SizedBox(height: 8),
        const SelectableText(_sharedFields),
      ],
    ],
  );
}

const _sharedFields =
    'Shared fields\n'
    '• UTC day and a random report receipt to prevent duplicate counts\n'
    '• Active and working computer counts; first and repeat work\n'
    '• Desktop and terminal app opens\n'
    '• The days you used Harness, which apps you used, whether an agent worked and your sign-up day, under a coded ID instead of your account; kept 10 days, then only as combined totals\n'
    '• Daily counts, by account. For each computer that has had a dial: its system and Harness version; how many of each agent ran in each app, such as Claude Code in Terminal, or how it was started, such as over SSH; and how many turns your agents took, as a range. For each dial, under an ID made up for your account: its model and firmware; whether it was connected and used, and how often it disconnected and why, such as lost power, a crash or the computer sleeping; how many messages you spoke to it, how many arrived or why they didn’t, how many were short, middle or long, and the language set on the dial; how often it rang, whether you answered on it or elsewhere, and how soon; how often you pressed Reply, Clarify, Dismiss, allow or deny; and how often a tap opened an agent or failed to. Kept 10 weeks. For 13 months after a dial’s last day: its ID and model, its first and last day, and whether you had it before these counts began. A few people at Autonomous can read them. Deleted within a day after you turn sharing off.\n'
    '• Agent turns started, ended, or interrupted (including automated work)\n'
    '• Turn durations: under 10 seconds, 10–60 seconds, 1–5 minutes, or over 5 minutes\n'
    '• Launch, resume, restart, model change and history request outcomes, fixed failure categories and wait buckets\n'
    '• Dial use: days connected, used and returned to; time to first agent; agents shown by engine, host and app (from a fixed list); voice and tap results; how long agents wait for you; agents\' notices to the dial and whether the dial skill is installed; seconds of voice turned into text\n'
    '• First response waits, missing responses and error-event counts; first-launch 24-hour response counts and D1/D7/D28 working-day returns\n'
    '• A fixed feedback answer only when you choose to send one\n'
    '• Protocol version and the revision of your sharing preference\n\n'
    'Desktop and CLI also share separate release and operating-system totals; '
    'fixed startup, viewer-load, update-apply, reconnect and resume-to-work outcomes; '
    'coarse memory, CPU and frame-time buckets; and counts of errors and interrupted app runs. '
    'The Mac app also shares counts of long stalls, by a fixed list of places. '
    'These totals carry no error text, stack trace, device specification or browsing address. '
    'Local day flags measure explicit composer work and weekly use; they are never uploaded. '
    'The last app run keeps only local restart/update control flags, removed when sharing is off. '
    'Feedback views, answers and dismissals are counted without linking them to a task.\n\n'
    'Older apps contribute connection, remote-session, and turn-start totals. '
    'These event counts are separate from active computer counts.\n\n'
    'Sign-in checks your preference. Account, computer, and agent identifiers are not stored '
    'with the combined totals. The 10-day daily records use a coded ID instead of your account '
    'and are deleted when you turn sharing off. Queued local counters older than 35 days are discarded when Tim next runs. '
    'Server retry receipts are scheduled to expire 4 to 5 days after the report day; combined totals after 13 months. Background cleanup may lag. '
    'Combined totals cannot be removed for one person. Reports keep a history for one person only in those 10-day records and in the daily counts by account. '
    'Previously collected activity records expire after 35 days. '
    'Fixed setup, sign-in, connection, viewer and update-stage outcomes; first and repeat feature use; weekly and monthly returns. '
    'Optional task feedback sends only your selected outcome or reason. '
    'A turn ending does not tell us whether your task succeeded.';
