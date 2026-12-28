import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/zip_writer.dart';

typedef _Read = ({
  String name,
  int method,
  int date,
  int time,
  int crc,
  int size,
  List<int> data,
});

/// Reads [zip] as an unzip tool does: the end record, the central directory, then each body.
List<_Read> _readZip(Uint8List zip) {
  final bytes = ByteData.sublistView(zip);
  int u16(int at) => bytes.getUint16(at, Endian.little);
  int u32(int at) => bytes.getUint32(at, Endian.little);

  final end = zip.length - 22;
  expect(u32(end), 0x06054b50);
  final count = u16(end + 10);
  final directory = u32(end + 16);
  expect(directory + u32(end + 12), end);

  final entries = <_Read>[];
  var at = directory;
  for (var i = 0; i < count; i++) {
    expect(u32(at), 0x02014b50);
    final nameLength = u16(at + 28);
    final packedSize = u32(at + 20);
    final local = u32(at + 42);
    expect(u32(local), 0x04034b50);
    // The local header repeats the directory from the version needed to the name's length.
    expect(zip.sublist(local + 4, local + 28), zip.sublist(at + 6, at + 30));
    final name = zip.sublist(at + 46, at + 46 + nameLength);
    expect(zip.sublist(local + 30, local + 30 + nameLength), name);
    final body = local + 30 + nameLength;
    final packed = zip.sublist(body, body + packedSize);
    final method = u16(at + 10);
    entries.add((
      name: utf8.decode(name),
      method: method,
      date: u16(at + 14),
      time: u16(at + 12),
      crc: u32(at + 16),
      size: u32(at + 24),
      data: method == 8 ? ZLibDecoder(raw: true).convert(packed) : packed,
    ));
    at += 46 + nameLength;
  }
  expect(at, end);
  return entries;
}

ZipEntry _entry(String name, String text) =>
    (name: name, data: utf8.encode(text));

void main() {
  final at = DateTime(2026, 12, 27, 10, 5, 42);
  final ascii = 'the relay answered\n' * 50;

  test('an entry comes back as it went in', () {
    final sent = [
      _entry('app-20261227.log', ascii),
      _entry('empty.log', ''),
      _entry('app-20261226.log', '→ ế'),
    ];

    final read = _readZip(writeZip(sent, at));

    expect(read.map((e) => e.name), sent.map((e) => e.name));
    for (var i = 0; i < sent.length; i++) {
      expect(read[i].data, sent[i].data);
      expect(read[i].size, sent[i].data.length);
      expect(read[i].date, (46 << 9) | (12 << 5) | 27);
      expect(read[i].time, (10 << 11) | (5 << 5) | 21);
    }
    expect(read.first.method, 8, reason: 'a log is deflated');
  });

  test('the CRC is the standard one', () {
    final read = _readZip(writeZip([_entry('check', '123456789')], at));

    expect(read.single.crc, 0xcbf43926);
  });

  test('unzip takes it', () {
    final folder = Directory.systemTemp.createTempSync('zip_writer_test');
    addTearDown(() => folder.deleteSync(recursive: true));
    final file = File('${folder.path}/logs.zip')
      ..writeAsBytesSync(
        writeZip([
          _entry('app-20261227.log', ascii),
          _entry('empty.log', ''),
          _entry('app-20261226.log', '→ ế'),
        ], at),
      );

    final result = Process.runSync('unzip', ['-t', file.path]);

    expect(result.exitCode, 0, reason: '${result.stdout}${result.stderr}');
  }, skip: Platform.isMacOS || Platform.isLinux ? false : 'no unzip here');
}
