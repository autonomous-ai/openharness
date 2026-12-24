import 'dart:convert';

import '../core/snapshot_store.dart';
import '../logging/app_log.dart';
import 'sent_message_words.dart';

/// A message no agent has read yet, as it is kept while the app is closed.
typedef WaitingMessage = ({
  String id,
  String machineId,
  String agentId,
  String text,
  DateTime at,
  Attached? attached,

  /// The conversation it was sent in.
  String? session,

  /// It is in the agent's own queue, by the computer's last word on it.
  bool sent,
});

/// The person's messages that wait, on this phone alone. Their words go nowhere else: not to a log either.
class WaitingMessagesStore {
  WaitingMessagesStore(this._file);

  final SnapshotStore _file;

  static const maxMessages = 50, maxCharacters = 200000;
  static const _version = 1;

  Future<void> _last = Future.value();

  /// In the order asked for: what is asked last is what the file holds.
  Future<T> _next<T>(Future<T> Function() work) {
    final done = _last.then((_) => work());
    _last = done.then((_) {});
    return done;
  }

  /// The oldest first. An unreadable file, or another version's, is none.
  Future<List<WaitingMessage>> read() => _next(() async {
    try {
      final contents = await _file.read();
      if (contents == null) return const [];
      if (jsonDecode(contents) case {
        'version': _version,
        'messages': final List messages,
      }) {
        return [
          for (final message in messages)
            if (message case {
              'id': final String id,
              'machineId': final String machineId,
              'agentId': final String agentId,
              'text': final String text,
              'at': final int at,
            })
              (
                id: id,
                machineId: machineId,
                agentId: agentId,
                text: text,
                at: DateTime.fromMillisecondsSinceEpoch(at),
                attached: Attached.values.asNameMap()[message['attached']],
                session: switch (message['session']) {
                  final String session => session,
                  _ => null,
                },
                sent: message['sent'] == true,
              ),
        ];
      }
    } on Object {
      // None, as said.
    }
    return const [];
  });

  /// [messages], the oldest first, are all there are. Past a bound the oldest is left out.
  Future<void> write(List<WaitingMessage> messages) => _next(() async {
    final kept = <WaitingMessage>[];
    var characters = 0;
    for (final message in messages.reversed) {
      final length = message.text.length;
      // One alone too long takes no other with it.
      if (length > maxCharacters) continue;
      characters += length;
      if (kept.length == maxMessages || characters > maxCharacters) break;
      kept.add(message);
    }
    try {
      if (kept.isEmpty) {
        await _file.clear();
        return;
      }
      await _file.write(
        jsonEncode({
          'version': _version,
          'messages': [
            for (final message in kept.reversed)
              {
                'id': message.id,
                'machineId': message.machineId,
                'agentId': message.agentId,
                'text': message.text,
                'at': message.at.millisecondsSinceEpoch,
                'attached': ?message.attached?.name,
                'session': ?message.session,
                'sent': message.sent,
              },
          ],
        }),
      );
    } catch (error) {
      // They wait on in this run. Not the error's own text, which may quote them.
      appLog.warn(
        'sent',
        '${kept.length} waiting not kept on the phone · ${error.runtimeType}',
      );
    }
  });

  Future<void> clear() => write(const []);
}
