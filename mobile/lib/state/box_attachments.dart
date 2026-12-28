import 'dart:async';
import 'dart:collection' show UnmodifiableListView;

import 'package:flutter/foundation.dart' show VoidCallback;

import '../terminal/terminal_session.dart' show UploadEnd;
import 'sent_message_words.dart' show Attached;

/// The engine's own mark for a picture in a line.
final pictureMark = RegExp(r'\[Image #\d+\]');

/// Where what was picked is: waiting its turn or being uploaded; put into the agent's prompt, as far as its computer
/// says; surely nowhere but here; or nobody can say. Or kept here: the prompt it was in is gone, and it goes in again
/// at Send.
enum AttachedState {
  onItsWay,
  there,
  notSent,
  unknown,
  kept;

  bool get failed => this == notSent || this == unknown;

  /// Drawn as one in the message it goes with: kept is to the person as there is, as it goes in again at Send.
  bool get whole => this == there || this == kept;

  /// The person may take it off the box: one that failed, or one kept, which is in no prompt.
  bool get crossed => failed || this == kept;
}

/// One picture or file in an agent's message box.
class BoxAttachment {
  BoxAttachment._(this.what, this.path, this.name, this._paste)
    : _state = _paste == null ? AttachedState.kept : AttachedState.onItsWay;

  final Attached what;

  /// The picker's own copy, which the system keeps in the app's cache.
  final String path;
  final String name;

  /// Until its turn comes, and no longer: it has hold of a page, and so of that page's terminal.
  Future<UploadEnd> Function()? _paste;
  AttachedState _state;

  /// When its computer last said it pasted it.
  DateTime? _pastedAt;
  AttachedState get state => _state;

  bool get _inPrompt =>
      _state == AttachedState.there || _state == AttachedState.unknown;
}

/// The pictures and files of one agent's message box, in the order they were picked. In memory alone, beside the box's
/// words, so that they outlast the page that shows them (#6162).
///
/// Each goes into the agent's prompt at once, one upload at a time.
class BoxAttachments {
  BoxAttachments(this._changed, {DateTime Function()? now})
    : _now = now ?? DateTime.now;

  final VoidCallback _changed;
  final DateTime Function() _now;

  static const max = 10;

  /// The agent reads the clipboard by itself after the paste key: until then nothing else may be put there, nor the
  /// message sent.
  static const _read = Duration(seconds: 1);

  final _items = <BoxAttachment>[];
  late final List<BoxAttachment> items = UnmodifiableListView(_items);

  BoxAttachment? _going;
  Timer? _reading;
  bool _closed = false;

  /// The press on Send that waits, and the box it was pressed in.
  ({Object by, Completer<bool> there})? _press;

  /// The conversation they were pasted in.
  String? _session;

  bool get full => _items.length >= max;

  bool get busy =>
      _reading != null ||
      _items.any((item) => item._state == AttachedState.onItsWay);

  /// The last one nobody can say of that the person took off the box. The agent's prompt may have it still, and what is
  /// said of the next message says so.
  BoxAttachment? _takenOff;

  /// Those the agent's own prompt has, or may have.
  List<BoxAttachment> get inPrompt => [
    ?_takenOff,
    for (final item in _items)
      if (item._inPrompt) item,
  ];

  /// Those its computer pasted there.
  List<BoxAttachment> get pasted => [
    for (final item in _items)
      if (item._state == AttachedState.there) item,
  ];

  /// Shows what was picked, and has [paste] put it into the agent's prompt once its turn comes; with none, it is [kept].
  void add(
    Attached what, {
    required String path,
    required String name,
    required Future<UploadEnd> Function()? paste,
  }) {
    if (full) return;
    _items.add(BoxAttachment._(what, path, name, paste));
    _next();
    _changed();
  }

  /// Those whose prompt is gone, to go in again at Send.
  List<BoxAttachment> get kept => [
    for (final item in _items)
      if (item._state == AttachedState.kept) item,
  ];

  /// The person's second try of one that was not sent, or Send's of one [kept]; with no [paste], it is kept.
  void again(BoxAttachment item, Future<UploadEnd> Function()? paste) {
    if (item._state != AttachedState.notSent &&
            item._state != AttachedState.kept ||
        !_items.contains(item)) {
      return;
    }
    item
      .._paste = paste
      .._state = paste == null ? AttachedState.kept : AttachedState.onItsWay;
    _next();
    _changed();
  }

  /// Takes one that failed, or one [kept], off the box, which is all it does: one nobody can say of may be in the agent's
  /// prompt still, and a Send that waits goes on, as it waits for another.
  void remove(BoxAttachment item) {
    if (!item._state.crossed || !_items.remove(item)) return;
    if (item._state == AttachedState.unknown) _takenOff = item;
    _changed();
  }

  void _next() {
    if (_going != null || _reading != null) return;
    final next = _items
        .where((item) => item._state == AttachedState.onItsWay)
        .firstOrNull;
    if (next == null) {
      _endPress(true);
    } else {
      unawaited(_go(next));
    }
  }

  Future<void> _go(BoxAttachment item) async {
    _going = item;
    final paste = item._paste!;
    item._paste = null;
    var end = UploadEnd.unknown;
    try {
      end = await paste();
    } catch (_) {
      // Nobody can say how far it came.
    }
    if (_closed) return;
    _going = null;
    if (end == UploadEnd.pasted) item._pastedAt = _now();
    item._state = switch (end) {
      UploadEnd.pasted => AttachedState.there,
      UploadEnd.notSent => AttachedState.notSent,
      UploadEnd.unknown => AttachedState.unknown,
    };
    if (end != UploadEnd.pasted) _endPress(false);
    if (end == UploadEnd.notSent) {
      _next();
    } else {
      _reading = Timer(_read, () {
        _reading = null;
        _next();
        _changed();
      });
    }
    _changed();
  }

  /// Send was pressed in the box [by]: true once all that is on its way is there; false when one of them isn't, or the
  /// press was taken back.
  Future<bool> there(Object by) {
    if (!busy) return Future.value(true);
    _endPress(false);
    final there = Completer<bool>();
    _press = (by: by, there: there);
    return there.future;
  }

  void takeBack(Object by) {
    if (_press?.by == by) _endPress(false);
  }

  void _endPress(bool there) {
    final press = _press;
    _press = null;
    press?.there.complete(there);
  }

  /// [gone] are no longer to be shown, nor in the agent's prompt. A press on Send that waits is taken back, as its words
  /// were to go with them: what goes with its own message leaves only after that press is over.
  void leave(Iterable<BoxAttachment> gone) {
    if (gone.contains(_takenOff)) _takenOff = null;
    final before = _items.length;
    gone.toList().forEach(_items.remove);
    if (_items.length == before) return;
    _endPress(false);
    _changed();
  }

  /// [line] is somebody else's message to the agent. With a picture's mark in it, or the name of a file from here, it took
  /// what the prompt had: those of [among] that were pasted, all of them where it isn't told.
  void takenBy(String line, [Iterable<BoxAttachment>? among]) {
    final had = pasted.where((item) => among?.contains(item) ?? true).toList();
    if (pictureMark.hasMatch(line) || had.any((item) => _names(line, item))) {
      leave(had);
    }
    // One kept may have gone with the old prompt as it went: never twice, so the person decides, as of any nobody can say of.
    final kept = this.kept;
    if (pictureMark.hasMatch(line) || kept.any((item) => _names(line, item))) {
      for (final item in kept) {
        item._state = AttachedState.unknown;
      }
      if (kept.isNotEmpty) _changed();
    }
  }

  /// A file is pasted as its path on the computer: `…/0a1b2c3d-notes.md` (`dropPath`, cli/src/lib/pasteDropFiles.ts).
  static bool _names(String line, BoxAttachment item) {
    if (item.what != Attached.file) return false;
    var name = item.name.replaceAll(RegExp(r'[/\\\x00]'), '_').trim();
    name = name.substring(name.length > 120 ? name.length - 120 : 0);
    return RegExp('[0-9a-f]{8}-${RegExp.escape(name)}(?![\\w.])')
        .hasMatch(line);
  }

  /// The agent is in the conversation [session], null while it has none: a new one has nothing of what was pasted before.
  void follow(String? session) {
    if (session == null || session == _session) return;
    final another = _session != null;
    _session = session;
    if (another) promptGone();
  }

  /// The agent's prompt is gone: a new engine, or another conversation. What it had stays here, kept to go in again at
  /// Send (#6162); one nobody can say of may have gone with it, and stays for the person to decide; one the person took
  /// off is gone. [asked]: when the person asked for the new engine. One pasted since may be in the new one's prompt, as
  /// a restart is told twice (its row that says starting, then its answer): never twice, so the person decides.
  /// A Send that waits is taken back: its words were to go with what is now kept.
  void promptGone({DateTime? asked}) {
    _takenOff = null;
    final there = pasted;
    for (final item in there) {
      final since = asked != null && item._pastedAt!.isAfter(asked);
      item._state = since ? AttachedState.unknown : AttachedState.kept;
    }
    if (there.isEmpty) return;
    _endPress(false);
    _changed();
  }

  /// Their agent is gone: what ends from here on is nobody's.
  void close() {
    _closed = true;
    _items.clear();
    _reading?.cancel();
    _endPress(false);
  }
}
