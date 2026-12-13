// The phone and Desktop size a desk write by copies of the route's bounds: a
// write over either is refused whole, so a copy that drifts from the route
// drops tab changes. This reads the route's own source and Desktop's copy.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/desk_sync.dart';

/// An integer as the sources write one: `2 * 1024 * 1024`, `2_097_152`, `200`.
const _product = r'\d[\d_]*(?:\s*\*\s*\d[\d_]*)*';

String _read(String path) {
  final file = File(path);
  if (!file.existsSync()) {
    fail('$path missing — run from mobile/ in the monorepo');
  }
  return file.readAsStringSync();
}

int _value(String product) => product
    .split('*')
    .map((factor) => int.parse(factor.trim().replaceAll('_', '')))
    .reduce((a, b) => a * b);

/// The integer [pattern]'s first group holds in [source]: written in place, or
/// a constant's name whose definition in the same file holds it.
int _bound(String source, String path, RegExp pattern, String what) {
  final match = pattern.firstMatch(source);
  if (match == null) fail('$what is gone from $path');
  final written = match[1]!;
  if (RegExp('^$_product\$').hasMatch(written)) return _value(written);
  final definition = RegExp(
    'const\\s+${RegExp.escape(written)}\\s*=\\s*($_product)',
  ).firstMatch(source);
  if (definition == null) {
    fail('$written, $what, is no longer an integer constant in $path');
  }
  return _value(definition[1]!);
}

void main() {
  test('a desk write is bounded as its route is, on the phone and Desktop', () {
    const value = '($_product|[A-Za-z_\$][\\w\$]*)';

    const core = '../cli/src/core/api.ts';
    expect(
      _bound(
        _read(core),
        core,
        RegExp(
          r"account\(/\^\\/api\\/desk\\/ops\$/, \['POST'\]\),\s*maxBodyBytes:\s*" +
              value,
        ),
        "the daemon's maxBodyBytes of POST /api/desk/ops",
      ),
      deskWriteMaxBytes,
    );

    const route = '../backend/src/routes/desk.ts';
    expect(
      _bound(
        _read(route),
        route,
        RegExp(r"'/api/desk/ops',\s*\{[^}]*?bodyLimit:\s*" + value),
        "the backend's bodyLimit of POST /api/desk/ops",
      ),
      deskWriteMaxBytes,
    );

    const schema = '../backend/src/lib/desk.ts';
    expect(
      _bound(
        _read(schema),
        schema,
        RegExp(r'ops:\s*z\.array\(deskOpSchema\)\.min\(1\)\.max\(' + value),
        "the backend's most ops in one write",
      ),
      deskWriteMaxOps,
    );

    const desktop = '../desktop/lib/state/desk_sync.dart';
    final copy = _read(desktop);
    for (final (name, phone) in [
      ('deskWriteMaxOps', deskWriteMaxOps),
      ('deskWriteMaxBytes', deskWriteMaxBytes),
    ]) {
      expect(
        _bound(
          copy,
          desktop,
          RegExp('const int $name = ($_product);'),
          "Desktop's $name",
        ),
        phone,
        reason: name,
      );
    }
  });
}
