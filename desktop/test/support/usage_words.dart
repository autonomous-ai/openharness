/// The words about usage sharing that Tim and the web show, held to in every test that reads them.
library;

/// Under the switch before sign-in: no count is kept with an account yet.
const usageSignedOutSwitchLine =
    'Help improve Harness by sharing usage counts and duration statistics. '
    'Your prompts, code, files, and conversations are never included.';

/// Under the switch once signed in, and on the web.
const usageSwitchLine =
    'Help improve Harness by sharing usage counts, kept with your account. '
    'A few people at Autonomous can read them. '
    'Your prompts, code, files and conversations are never included.';

/// In “See what’s shared”.
const usageDailyCounts =
    '• Daily counts, by account. '
    'For each computer that has had a dial: its system and Harness version; '
    'how many of each agent ran in each app, such as Claude Code in Terminal, '
    'or how it was started, such as over SSH; '
    'and how many turns your agents took, as a range. '
    'For each dial, under an ID made up for your account: its model and firmware; '
    'whether it was connected and used, and how often it disconnected and why, '
    'such as lost power, a crash or the computer sleeping; '
    'how many messages you spoke to it, how many arrived or why they didn’t, '
    'how many were short, middle or long, and the language set on the dial; '
    'how often it rang, whether you answered on it or elsewhere, and how soon; '
    'how often you pressed Reply, Clarify, Dismiss, allow or deny; '
    'and how often a tap opened an agent or failed to. Kept 10 weeks. '
    'For 13 months after a dial’s last day: its ID and model, its first and last day, '
    'and whether you had it before these counts began. '
    'A few people at Autonomous can read them. '
    'Deleted within a day after you turn sharing off.';
