import 'dart:convert';

import 'package:harness_mobile/e2ee/primitives.dart' show sha256;

/// A teammate's message in an agent's chat (#6168): Harness typed it into the agent from another harness of its tab. The
/// row stays the agent's user row, its text whole; this says whose it is and which of its words are the message's.
class Teammate {
  const Teammate({
    required this.sender,
    required this.about,
    required this.words,
    this.account,
  });

  /// The sender, as its tab names it: `Builder03-c484`.
  final String sender;

  /// [sender] without the end of its id (`Builder03`): how the chat names it, unless another sender in it is named so too.
  String get name => sender.replaceFirst(RegExp(r'-[0-9a-f]{4}$'), '');

  /// The sender's account where it is another's, as its head says it right after the sender: `Bob's account`.
  final String? account;

  /// Whose it is in its head's own words, for its selection menu's line: the sender whole, its account where it is
  /// another's, its engine and its computer as the account names it (cli messages/service.ts `machineName`, which is
  /// what the phone's lists show); an FYI is left out.
  final String about;

  /// The message's words, under its head: what the bubble shows and Copy gives.
  final String words;
}

/// What the computer says it typed under one id into the agent (cli messages/service.ts `delivered`).
class Delivered {
  const Delivered({
    required this.head,
    required this.from,
    required this.fyi,
    this.typed,
  });

  /// The head line exactly as it was drawn for this agent.
  final String head;
  final String from;
  final bool fyi;

  /// The hash of the text typed ([typedHash]); none for one typed before the computer kept it.
  final String? typed;

  static Delivered? fromJson(Object? json) => switch (json) {
    {
      'head': final String head,
      'from': final String from,
      'fyi': final bool fyi,
    } =>
      Delivered(
        head: head,
        from: from,
        fyi: fyi,
        typed: switch (json['typed']) {
          final String typed => typed,
          _ => null,
        },
      ),
    _ => null,
  };
}

/// The computer's answer for the ids of a chat's rows: those it typed into this agent, and those it knows that never went
/// to it. An id in neither it doesn't know.
class DeliveredAnswer {
  const DeliveredAnswer({
    this.named = const {},
    this.others = const {},
    this.answered = true,
    this.lost = false,
  });

  /// The computer answered, an older one's no included; false where it said nothing (a timeout), its ids to be asked
  /// again.
  final bool answered;

  /// The ask went with its line, the app put away or the computer off: no word on the computer, and the rows wait on
  /// for the next ask.
  final bool lost;

  final Map<String, Delivered> named;
  final Set<String> others;

  static DeliveredAnswer fromJson(Map<String, dynamic> json) => DeliveredAnswer(
    named: {
      for (final message in (json['messages'] as List<dynamic>? ?? const []))
        if (message is Map && message['id'] is String)
          message['id'] as String: ?Delivered.fromJson(message),
    },
    others: {
      ...(json['others'] as List<dynamic>? ?? const []).whereType<String>(),
    },
  );
}

/// The most ids the computer reads in one ask (cli messages/service.ts `DELIVERED_IDS`).
const deliveredIds = 50;

/// How long the computer has to say whose the rows are: past it, they stand as the person's for as long as its line
/// stays up.
const deliveredWait = Duration(seconds: 5);

/// A line that has a head's form: `[<id> from <sender> · …]` (cli messages/model.ts `header`).
final _head = RegExp(r'^\[(m[0-9a-z]{7}) from ([^\n]+?)\]$', multiLine: true);

/// Claude Code's record of a pasted prompt, the whole row (cli engines/claude/submission.ts): its payload is the prompt.
final _pasted = RegExp(
  r'^\s*<pasted_content id="([a-f0-9]+)">\n([\s\S]*)\n</pasted_content id="\1">\s*$',
);

/// [row]'s prompt: the payload of a paste envelope that is the whole row, else the row.
String _prompt(String row) => _pasted.firstMatch(row)?.group(2) ?? row;

/// The id of the first line of [row] in a head's form, to ask the computer of; none when no line has it.
String? headIdOf(String row) => _head.firstMatch(_prompt(row))?.group(1);

/// The hash the computer keeps of a message it typed (cli messages/model.ts `typedHash`): line ends and control
/// characters as the daemon pastes them, a tab as four spaces, no whitespace at either end.
String typedHash(String text) {
  final pasted = StringBuffer();
  for (final code in text.replaceAll(RegExp('\r\n?'), '\n').runes) {
    if (code == 0x7f) {
      pasted.write('^?');
    } else if (code >= 0x80 && code <= 0x9f) {
      pasted.write('^[${String.fromCharCode(code - 0x40)}');
    } else if (code <= 0x1f && code != 0x09 && code != 0x0a) {
      pasted.write('^${String.fromCharCode(code + 0x40)}');
    } else {
      pasted.writeCharCode(code);
    }
  }
  final hash = sha256(
    utf8.encode(pasted.toString().replaceAll('\t', '    ').trim()),
  );
  return hash.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
}

/// Whose [row] is, a user row of an agent's chat: a teammate's, or null for the person's own.
///
/// Only the row's own hash proves it a teammate's: anybody can type a head with a real id. It has to equal what the
/// computer says it typed under its head's id into this agent ([answer]); Harness's note above the head is then left out
/// of the words. A head alone, a message the computer typed no hash for (the hook took it), an id it knows as another
/// agent's, or no answer: the person's, as before. So is one whose head's id a row
/// before it in this chat had (not [firstWithId]: a message sent back, the person's own words hashing to no message).
Teammate? teammateOf(
  String row, {
  required bool firstWithId,
  DeliveredAnswer? answer,
}) {
  if (!firstWithId) return null;
  final id = headIdOf(row);
  if (id == null || answer == null || answer.others.contains(id)) return null;
  final named = answer.named[id];
  final prompt = _prompt(row);
  if (named?.typed == null || named!.typed != typedHash(prompt)) return null;
  final lines = prompt.split('\n');
  final at = lines.indexOf(named.head);
  if (at < 0) return null;
  return _teammate(named, lines.skip(at + 1).join('\n'));
}

/// Whose [row] would be if its computer proves it, from its own first line in a head's form: what is drawn while the
/// answer is still out, its name left out, so that the row stands where it will stay. Null where no words follow.
Teammate? presumedTeammateOf(String row) {
  final head = _head.firstMatch(_prompt(row));
  if (head == null) return null;
  final from = head.group(2)!.split(' · ').first;
  final words = _prompt(row).substring(head.end);
  return _teammate(
    Delivered(head: head.group(0)!, from: from, fyi: false),
    words.startsWith('\n') ? words.substring(1) : words,
  );
}

Teammate? _teammate(Delivered named, String words) {
  final shown = words.trim();
  if (shown.isEmpty) return null;
  // Right after the sender, another account's head says whose it is (cli messages/model.ts `header`). A name may hold
  // the separator itself, so all of it up to the last `'s account` stands: never less than the account.
  final after = named.head.indexOf(' from ${named.from} · ');
  final rest = after < 0
      ? ''
      : named.head.substring(after + ' from ${named.from} · '.length);
  final end = rest.lastIndexOf("'s account");
  return Teammate(
    sender: named.from,
    account: end < 0 ? null : rest.substring(0, end + "'s account".length),
    about: _head
        .firstMatch(named.head)!
        .group(2)!
        .replaceFirst(RegExp(r' · FYI$'), ''),
    words: shown,
  );
}
