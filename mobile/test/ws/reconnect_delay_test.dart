import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

/// The wait before each try in a row: a reconnect's, and a watched terminal's reopen after another app took it.
void main() {
  test('reconnectDelay doubles from 1 s up to 30 s', () {
    expect(
      [for (var attempt = 1; attempt <= 7; attempt++) reconnectDelay(attempt)],
      const [
        Duration(seconds: 1),
        Duration(seconds: 2),
        Duration(seconds: 4),
        Duration(seconds: 8),
        Duration(seconds: 16),
        Duration(seconds: 30),
        Duration(seconds: 30),
      ],
    );
  });
}
