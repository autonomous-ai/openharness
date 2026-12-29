import 'dart:convert';
import 'dart:typed_data';

const terminalLocalVersion = 1;
const terminalLocalHeaderBytes = 12;
const terminalLocalMaxPayloadBytes = 512 * 1024;
// A paste is delivered whole, in one frame — unlike every other kind, which is either a small
// bounded control message (keyframe/sync) or already chunked upstream to stay well under the
// keystroke ceiling (input, ≤8 KiB per frame). Mirrors TERMINAL_LOCAL_PASTE_MAX_PAYLOAD_BYTES in
// the harness CLI's terminalBinary.ts — keep the two in step.
const terminalLocalPasteMaxPayloadBytes = 6 * 1024 * 1024;
// An image paste (a clipboard screenshot, "Copy Image", ...) is delivered whole, same as a text
// paste — but the bytes are already-compressed PNG data, not text, so the ceiling is sized for a
// reasonable screenshot rather than a large source-code paste. Mirrors
// TERMINAL_LOCAL_IMAGE_PASTE_MAX_PAYLOAD_BYTES in the harness CLI's terminalBinary.ts — keep the
// two in step.
const terminalLocalImagePasteMaxPayloadBytes = 8 * 1024 * 1024;
// A dropped (non-image) file, delivered whole so its path can be pasted on the far side — see
// TerminalSession.pasteFile. Ordinary files run larger than a screenshot, hence its own, more
// generous ceiling; this is a modest atomic-frame limit, not a general file-transfer feature — a
// bigger file is rejected client-side rather than chunked. Mirrors
// TERMINAL_LOCAL_PASTE_FILE_MAX_PAYLOAD_BYTES in the harness CLI's terminalBinary.ts — keep the
// two in step.
const terminalLocalPasteFileMaxPayloadBytes = 20 * 1024 * 1024;

enum TerminalBinaryKind {
  input(1),
  output(2),
  keyframe(3),
  sync(4),

  /// A clipboard paste made directly into the terminal, delivered as one atomic unit instead of
  /// going through the chunked keystroke pipeline — see [TerminalSession.pasteText]. Upload
  /// (client→CLI) only; nothing ever sends this back down.
  paste(5),

  /// A clipboard IMAGE paste (raw PNG bytes) — same "atomic, out-of-band" shape as [paste], but
  /// carrying binary image data instead of UTF-8 text, so it cannot share that kind (the CLI's
  /// paste handler requires valid UTF-8). See [TerminalSession.pasteImage]. Upload (client→CLI)
  /// only; nothing ever sends this back down.
  imagePaste(6),

  /// A dropped (non-image) FILE — carries the original filename plus its bytes, so the daemon can
  /// write it to disk on its own machine and paste that path as text (never the OS clipboard, and
  /// never a Ctrl+V replay — unlike [imagePaste], the goal here is only "the pane gets a valid
  /// path"). See [TerminalSession.pasteFile]. Upload (client→CLI) only; nothing ever sends this
  /// back down.
  pasteFile(7),

  /// What the app pastes into an agent's box itself (the space after a file it attached), not a person: [paste]'s
  /// bytes, ways and ceiling, under a kind of its own so the computer can tell the app's puts from a person's draft
  /// (#6217). Sent only to a computer that says it reads them (`MachineState.marksPutsAvailable`). Upload only.
  appPaste(9),

  /// What the app types into an agent's box itself (a first task's clear keys): [input]'s bytes, ways and seq, kept
  /// apart for the same reason as [appPaste], and sent on the same terms. Upload only.
  appInput(10);

  final int code;
  const TerminalBinaryKind(this.code);

  static TerminalBinaryKind? fromCode(int code) {
    for (final kind in values) {
      if (kind.code == code) return kind;
    }
    return null;
  }
}

/// The ceiling on one frame of [kind]: the loopback payload here, and equally
/// the relay's HTRM ciphertext — the CLI's `TERMINAL_BINARY_*_MAX_CIPHERTEXT_BYTES`
/// are the same numbers, which is why `e2ee/terminal_cipher.dart` reads them from
/// here rather than restating them.
int maxTerminalPayloadBytesFor(TerminalBinaryKind kind) {
  switch (kind) {
    case TerminalBinaryKind.paste:
    case TerminalBinaryKind.appPaste:
      return terminalLocalPasteMaxPayloadBytes;
    case TerminalBinaryKind.imagePaste:
      return terminalLocalImagePasteMaxPayloadBytes;
    case TerminalBinaryKind.pasteFile:
      return terminalLocalPasteFileMaxPayloadBytes;
    default:
      return terminalLocalMaxPayloadBytes;
  }
}

class TerminalBinaryFrame {
  final TerminalBinaryKind kind;
  final String streamId;
  final int seq;
  final Uint8List bytes;
  final bool compressed;
  final int? cols;
  final int? rows;
  final String? tabId;

  const TerminalBinaryFrame({
    required this.kind,
    required this.streamId,
    required this.seq,
    required this.bytes,
    required this.compressed,
    this.cols,
    this.rows,
    this.tabId,
  });
}

final _localMagic = Uint8List.fromList(const [0x48, 0x54, 0x52, 0x4c]);
const _flagZlib = 1;
const _flagSwarm = 2;
bool _canCarrySwarm(TerminalBinaryKind kind) =>
    kind == TerminalBinaryKind.input ||
    kind == TerminalBinaryKind.paste ||
    kind == TerminalBinaryKind.appInput ||
    kind == TerminalBinaryKind.appPaste;

/// The kinds a client sends up: nothing on the computer inflates one, so a compressed one would reach the pane as a
/// blob.
bool _uncompressed(TerminalBinaryKind kind) =>
    kind == TerminalBinaryKind.input ||
    kind == TerminalBinaryKind.sync ||
    kind == TerminalBinaryKind.paste ||
    kind == TerminalBinaryKind.imagePaste ||
    kind == TerminalBinaryKind.pasteFile ||
    kind == TerminalBinaryKind.appPaste ||
    kind == TerminalBinaryKind.appInput;
int terminalFrameFlags(TerminalBinaryFrame frame) =>
    (frame.compressed ? _flagZlib : 0) | (frame.tabId == null ? 0 : _flagSwarm);

Uint8List? _uuidBytes(String id) {
  final hex = id.replaceAll('-', '');
  if (!RegExp(r'^[0-9a-fA-F]{32}$').hasMatch(hex)) return null;
  return Uint8List.fromList([
    for (var index = 0; index < 16; index++)
      int.parse(hex.substring(index * 2, index * 2 + 2), radix: 16),
  ]);
}

String _uuidString(Uint8List bytes) {
  final hex = bytes
      .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
      .join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

Uint8List? encodeTerminalPlain(TerminalBinaryFrame frame) {
  final id = _uuidBytes(frame.streamId);
  if (id == null || frame.seq < 0) return null;
  if (_uncompressed(frame.kind) && frame.compressed) return null;
  if (frame.kind == TerminalBinaryKind.sync && frame.bytes.isNotEmpty) {
    return null;
  }
  final scope = frame.tabId == null ? null : utf8.encode(frame.tabId!);
  if (scope != null &&
      (!_canCarrySwarm(frame.kind) ||
          !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(frame.tabId!))) {
    return null;
  }
  final metaBytes = frame.kind == TerminalBinaryKind.keyframe
      ? 28
      : 24 + (scope == null ? 0 : 1 + scope.length);
  final output = Uint8List(metaBytes + frame.bytes.length)..setRange(0, 16, id);
  final view = ByteData.sublistView(output)
    ..setUint64(16, frame.seq, Endian.big);
  if (frame.kind == TerminalBinaryKind.keyframe) {
    final cols = frame.cols;
    final rows = frame.rows;
    if (cols == null ||
        rows == null ||
        cols < 1 ||
        cols > 0xffff ||
        rows < 1 ||
        rows > 0xffff) {
      return null;
    }
    view.setUint16(24, cols, Endian.big);
    view.setUint16(26, rows, Endian.big);
  }
  if (scope != null) {
    output[24] = scope.length;
    output.setRange(25, 25 + scope.length, scope);
  }
  output.setRange(metaBytes, output.length, frame.bytes);
  return output;
}

TerminalBinaryFrame? decodeTerminalPlain(
  TerminalBinaryKind kind,
  int flags,
  Uint8List plaintext,
) {
  if ((flags & ~(_flagZlib | _flagSwarm)) != 0 ||
      ((flags & _flagSwarm) != 0 && !_canCarrySwarm(kind)) ||
      (_uncompressed(kind) && (flags & _flagZlib) != 0)) {
    return null;
  }
  var metaBytes = kind == TerminalBinaryKind.keyframe ? 28 : 24;
  String? tabId;
  if ((flags & _flagSwarm) != 0) {
    if (plaintext.length < 25) return null;
    final length = plaintext[24];
    if (length == 0 || length > 128 || plaintext.length < 25 + length) {
      return null;
    }
    tabId = String.fromCharCodes(plaintext.sublist(25, 25 + length));
    if (!RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(tabId)) return null;
    metaBytes = 25 + length;
  }
  if (plaintext.length < metaBytes ||
      (kind == TerminalBinaryKind.sync && plaintext.length != metaBytes)) {
    return null;
  }
  final view = ByteData.sublistView(plaintext);
  return TerminalBinaryFrame(
    kind: kind,
    streamId: _uuidString(Uint8List.sublistView(plaintext, 0, 16)),
    seq: view.getUint64(16, Endian.big),
    bytes: Uint8List.fromList(plaintext.sublist(metaBytes)),
    compressed: (flags & _flagZlib) != 0,
    tabId: tabId,
    cols: kind == TerminalBinaryKind.keyframe
        ? view.getUint16(24, Endian.big)
        : null,
    rows: kind == TerminalBinaryKind.keyframe
        ? view.getUint16(26, Endian.big)
        : null,
  );
}

/// Plain terminal framing for the loopback CLI transport. The CLI now terminates E2EE itself for
/// every machine (own or relayed) — see the harness CLI's lib/remoteRelay.ts — so this is the only
/// wire format the app ever needs; there is no separate encrypted variant anymore.
Uint8List? encodeTerminalLocal(TerminalBinaryFrame frame) {
  final payload = encodeTerminalPlain(frame);
  if (payload == null ||
      payload.length > maxTerminalPayloadBytesFor(frame.kind)) {
    return null;
  }
  final header = Uint8List(terminalLocalHeaderBytes)
    ..setRange(0, 4, _localMagic);
  header[4] = terminalLocalVersion;
  header[5] = frame.kind.code;
  header[6] = terminalFrameFlags(frame);
  ByteData.sublistView(header).setUint32(8, payload.length, Endian.big);
  return Uint8List.fromList([...header, ...payload]);
}

/// Kind and stream of a loopback (HTRL) frame from its headers alone — enough to
/// route it without inflating or copying the payload. Null when the frame does
/// not carry a plain body [decodeTerminalLocal] would accept either.
({TerminalBinaryKind kind, String streamId})? peekTerminalLocal(
  Uint8List bytes,
) {
  if (bytes.length < terminalLocalHeaderBytes + 16) return null;
  for (var index = 0; index < _localMagic.length; index++) {
    if (bytes[index] != _localMagic[index]) return null;
  }
  final kind = TerminalBinaryKind.fromCode(bytes[5]);
  if (bytes[4] != terminalLocalVersion || kind == null) return null;
  return (
    kind: kind,
    streamId: _uuidString(
      Uint8List.sublistView(
        bytes,
        terminalLocalHeaderBytes,
        terminalLocalHeaderBytes + 16,
      ),
    ),
  );
}

/// The sequence number of a loopback (HTRL) frame from its headers alone, as
/// [peekTerminalLocal] reads its kind and stream — or null when the frame is too
/// short to carry one. It follows the stream id, as [decodeTerminalPlain] reads it.
int? peekTerminalLocalSeq(Uint8List bytes) {
  if (bytes.length < terminalLocalHeaderBytes + 24) return null;
  return ByteData.sublistView(bytes)
      .getUint64(terminalLocalHeaderBytes + 16, Endian.big);
}

TerminalBinaryFrame? decodeTerminalLocal(List<int> raw) {
  final bytes = Uint8List.fromList(raw);
  if (bytes.length < terminalLocalHeaderBytes) return null;
  for (var index = 0; index < _localMagic.length; index++) {
    if (bytes[index] != _localMagic[index]) return null;
  }
  final kind = TerminalBinaryKind.fromCode(bytes[5]);
  if (bytes[4] != terminalLocalVersion || kind == null || bytes[7] != 0) {
    return null;
  }
  final length = ByteData.sublistView(bytes).getUint32(8, Endian.big);
  if (length > maxTerminalPayloadBytesFor(kind) ||
      bytes.length != terminalLocalHeaderBytes + length) {
    return null;
  }
  return decodeTerminalPlain(
    kind,
    bytes[6],
    Uint8List.fromList(bytes.sublist(terminalLocalHeaderBytes)),
  );
}

/// Per-chunk size for a chunked image/file upload — comfortably under the 512 KiB per-binary-message
/// ceiling shared by the backend relay and the P2P data channel (with AEAD/framing overhead room to
/// spare). Every chunk but the last is exactly this size; `seq` is the chunk index. Mirrors the
/// harness CLI's `UPLOAD_CHUNK_BYTES` in terminalStreamManager.ts — keep the two in step.
const terminalUploadChunkBytes = 256 * 1024;

/// Upload bytes allowed out ahead of the daemon's per-chunk acknowledgement
/// (`terminal_chunked_upload_progress`). Sent back to back, a large image filled the P2P data
/// channel's 2 MiB send buffer (`terminalP2pMaxBufferedBytes`) faster than a slow link drained it;
/// the plugin then read the busy channel as a dead one and dropped the link with those chunks still
/// in its buffer, and the upload stopped part way, its overlay frozen (2026-10-30). Four chunks keep
/// that buffer, and the relay's own queue toward the machine, well below their limits. Every daemon
/// that accepts a chunked upload acknowledges each chunk (both shipped together).
const terminalUploadWindowBytes = 4 * terminalUploadChunkBytes;

/// The same on a shared agent, another account's, carried by one of this account's own computers
/// (#5592). That computer passes the owner's acknowledgements on at most 9 a minute
/// (`cli/src/sharing/remoteWindows.ts`), each one every byte written so far, and its Share relay
/// sends the chunks on at 60 pieces of 32 KiB a second (`cli/src/sharing/relay.ts`): 24 chunks keep
/// that relay busy for 3.3 s between them, so a 20 MiB upload takes its 11 s, not the 133 s 4 took.
/// Each chunk waits there as 8 pieces: 24 are 192 of the 256 it holds before it refuses input,
/// leaving room for what the person types meanwhile. The window's connection has no P2P link, so the
/// data channel's buffer above is not on its way; and 24 more each of 9 acknowledgements a minute
/// keep it under the backend's 64 MiB of uploads a minute on that connection.
const terminalGuestUploadWindowBytes = 24 * terminalUploadChunkBytes;
