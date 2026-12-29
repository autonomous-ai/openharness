import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

/// One file of the archive; its name is the path inside, `/`-separated.
typedef ZipEntry = ({String name, Uint8List data});

final Uint32List _crcTable = () {
  final table = Uint32List(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) {
      c = c.isOdd ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
}();

int _crc32(Uint8List data) {
  var c = 0xffffffff;
  for (final byte in data) {
    c = _crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return c ^ 0xffffffff;
}

/// A ZIP file of [entries], each stamped [at], written by hand as the daemon's `zipWriter.ts` does.
///
/// `dart:io` deflates and has nothing that writes the container. No zip64, no encryption, no streaming:
/// a log export is a few files of at most ten megabytes together, built in memory.
Uint8List writeZip(List<ZipEntry> entries, DateTime at) {
  // MS-DOS date and time, the only stamp the classic header carries: local time, two-second steps.
  final date = ((max(1980, at.year) - 1980) << 9) | (at.month << 5) | at.day;
  final time = (at.hour << 11) | (at.minute << 5) | (at.second >> 1);
  final deflate = ZLibEncoder(raw: true);

  final files = BytesBuilder(copy: false);
  final directory = BytesBuilder(copy: false);
  for (final entry in entries) {
    final name = utf8.encode(entry.name);
    final deflated = deflate.convert(entry.data);
    // Store rather than deflate when compression buys nothing.
    final stored = deflated.length >= entry.data.length;
    final body = stored ? entry.data : deflated;
    final offset = files.length;

    // What the local header and the directory both say, from the version needed to the extra's length.
    final shared =
        (_Fields()
              ..u16(20) // version needed
              ..u16(0x0800) // names are UTF-8
              ..u16(stored ? 0 : 8)
              ..u16(time)
              ..u16(date)
              ..u32(_crc32(entry.data))
              ..u32(body.length)
              ..u32(entry.data.length)
              ..u16(name.length)
              ..u16(0)) // extra length
            .take();

    files
      ..add((_Fields()..u32(0x04034b50)).take())
      ..add(shared)
      ..add(name)
      ..add(body);
    directory
      ..add(
        (_Fields()
              ..u32(0x02014b50)
              ..u16(20)) // version made by
            .take(),
      )
      ..add(shared)
      ..add(
        (_Fields()
              ..u16(0) // comment length
              ..u16(0) // disk
              ..u16(0) // internal attributes
              ..u32(0) // external attributes
              ..u32(offset))
            .take(),
      )
      ..add(name);
  }

  final end =
      (_Fields()
            ..u32(0x06054b50)
            ..u16(0) // this disk
            ..u16(0) // the directory's disk
            ..u16(entries.length)
            ..u16(entries.length)
            ..u32(directory.length)
            ..u32(files.length)
            ..u16(0)) // comment length
          .take();
  files
    ..add(directory.takeBytes())
    ..add(end);
  return files.takeBytes();
}

/// Little-endian numbers, one after another.
class _Fields {
  final _bytes = BytesBuilder();

  void u16(int value) => _bytes
    ..addByte(value)
    ..addByte(value >> 8);

  void u32(int value) {
    u16(value);
    u16(value >> 16);
  }

  Uint8List take() => _bytes.takeBytes();
}
