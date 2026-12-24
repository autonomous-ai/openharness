import 'dart:convert';

import 'package:harness_mobile/e2ee/primitives.dart' show sha256;

/// A teammate's message in an agent's chat (#6168): Harness typed it into the agent from another harness of its tab. The
/// row stays the agent's user row, its text whole; this says whose it is and which of its words are the message's.
class Teammate {
  const Teammate({
    required this.name,
    required this.about,
    required this.fyi,
    required this.words,
  });

  /// The sender, as its tab names it, without the start of its id (`Builder03-c484` is Builder03).
  final String name;

  /// The rest of its head: its engine, its computer, its tab and account where the head says them.
  final String about;

  /// It only informs.
  final bool fyi;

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
  const DeliveredAnswer({this.named = const {}, this.others = const {}});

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
/// - [sentHere]: this phone sent its words. The person's, first of all.
/// - [firstWithId]: no row before it in this chat has its head's id. A later one is the person's (a message sent back).
/// - [answer]: what the computer said of its id; null while it hasn't yet.
/// - [older]: the computer can't say ([answer] is then null): the person's, as before.
///
/// The computer's hash only confirms. Where it matches, what stands above the head is Harness's own note, left out of
/// the words. Where it doesn't, or the computer doesn't know the id, a head in exactly Harness's form at the very start
/// decides. An id the computer knows as another agent's is the person's.
Teammate? teammateOf(
  String row, {
  required bool sentHere,
  required bool firstWithId,
  DeliveredAnswer? answer,
  bool older = false,
}) {
  if (sentHere || older || !firstWithId) return null;
  final prompt = _prompt(row);
  final id = headIdOf(row);
  if (id == null || (answer?.others.contains(id) ?? false)) return null;
  final named = answer?.named[id];
  if (named?.typed case final typed? when typed == typedHash(prompt)) {
    final lines = prompt.split('\n');
    final at = lines.indexOf(named!.head);
    if (at >= 0) {
      return _teammate(
        named.head,
        lines.skip(at + 1).join('\n'),
        name: named.from,
        fyi: named.fyi,
      );
    }
  }
  return _byForm(prompt);
}

/// A head in exactly Harness's form on the first line, with words under it.
Teammate? _byForm(String prompt) {
  final newline = prompt.indexOf('\n');
  if (newline < 0) return null;
  final head = prompt.substring(0, newline);
  final match = _head.matchAsPrefix(head);
  if (match == null || match.end != head.length) return null;
  final parts = match.group(2)!.split(' · ');
  if (parts.length < 3) return null;
  return _teammate(head, prompt.substring(newline + 1));
}

Teammate? _teammate(String head, String words, {String? name, bool? fyi}) {
  final shown = words.trim();
  if (shown.isEmpty) return null;
  final parts = _head.firstMatch(head)!.group(2)!.split(' · ');
  final rest = [...parts.skip(1)];
  final informs = rest.isNotEmpty && rest.last == 'FYI';
  if (informs) rest.removeLast();
  return Teammate(
    name: (name ?? parts.first).replaceFirst(RegExp(r'-[0-9a-f]{4}$'), ''),
    about: rest.join(' · '),
    fyi: fyi ?? informs,
    words: shown,
  );
}
