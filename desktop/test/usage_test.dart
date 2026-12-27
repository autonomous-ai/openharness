import 'package:flutter_test/flutter_test.dart';
import 'package:harness/usage/claude_usage_report.dart';
import 'package:harness/usage/codex_usage_report.dart';
import 'package:harness/usage/usage_window.dart';

void main() {
  group('reset timestamps', () {
    test('seconds and milliseconds are told apart by magnitude', () {
      final seconds = parseResetTimestamp(1770000000);
      final millis = parseResetTimestamp(1770000000000);
      // 1e10 sits between any plausible seconds epoch and any plausible
      // millisecond one, so both must land on the same instant.
      expect(seconds, millis);
    });

    test(
      'an ISO string is read, and nonsense is null rather than epoch zero',
      () {
        expect(
          parseResetTimestamp('2026-09-08T12:00:00Z'),
          DateTime.utc(2026, 9, 8, 12),
        );
        expect(parseResetTimestamp('not a date'), isNull);
        expect(parseResetTimestamp(null), isNull);
        expect(parseResetTimestamp(''), isNull);
      },
    );
  });

  group('used percent', () {
    test('the first field that is actually a number wins', () {
      expect(parseUsedPercent([null, 'x', 16]), 16);
      expect(parseUsedPercent([null, 'x']), isNull);
    });

    test(
      'a figure outside 0-100 is clamped, not drawn off the end of the bar',
      () {
        expect(parseUsedPercent([140]), 100);
        expect(parseUsedPercent([-3]), 0);
      },
    );
  });

  group('countdown', () {
    final now = DateTime(2026, 9, 8, 12);
    String? at(Duration left) => countdownLabel(now.add(left), now);

    test('reads in the largest two units that still say something', () {
      expect(at(const Duration(minutes: 43)), '43m');
      expect(at(const Duration(hours: 4, minutes: 34)), '4h 34m');
      expect(at(const Duration(days: 5, hours: 11)), '5d 11h');
    });

    test(
      'a window with no reset time, or one already past, counts nothing',
      () {
        // Null is not zero: "resets in 0m" would be a measurement invented out
        // of a silence.
        expect(countdownLabel(null, now), isNull);
        expect(at(const Duration(seconds: -5)), isNull);
      },
    );
  });

  // How old a figure is, said in the tooltip alone (#6267): nothing while fresh, then minutes, hours, days, rounded down.
  test('a reading says how old it is from 2 minutes', () {
    final now = DateTime(2026, 9, 8, 12);
    for (final (ago, said) in const [
      (Duration(minutes: 1, seconds: 59), null),
      (Duration(minutes: 2), 'Read 2 min ago'),
      (Duration(minutes: 59, seconds: 59), 'Read 59 min ago'),
      (Duration(hours: 1), 'Read 1h ago'),
      (Duration(hours: 23, minutes: 59), 'Read 23h ago'),
      (Duration(days: 1), 'Read 1d ago'),
      (Duration(days: 3, hours: 5), 'Read 3d ago'),
    ]) {
      expect(readAgeLine(now.subtract(ago), now), said, reason: '$ago');
    }
    // A clock behind the computer that read it says nothing.
    expect(readAgeLine(now.add(const Duration(hours: 1)), now), isNull);
  });

  // An account's one figure is its week, however full its 5-hour window is (#6267).
  test("an account's figure is its week, else the one window there is", () {
    ProviderUsage reading(List<UsageWindow> windows) => ProviderUsage(
      provider: UsageProvider.claude,
      status: UsageStatus.ok,
      windows: windows,
    );
    const session = UsageWindow(label: 'Session', usedPercent: 90);
    const week = UsageWindow(label: kWeeklyWindowLabel, usedPercent: 8);
    const fable = UsageWindow(label: 'Fable', usedPercent: 95);
    expect(reading(const [session, week, fable]).figure, same(week));
    expect(reading(const [session]).figure, same(session));
    expect(reading(const []).figure, isNull);
  });

  // Every screen calls a figure that is not the week "Session", whatever the lab calls the window (#6267): Codex's
  // is labelled from its length, "5h", while Accounts says Session.
  test(
    'a figure that is not the week says Session, whatever its window is called',
    () {
      expect(
        figureUsed(
          const UsageWindow(label: kWeeklyWindowLabel, usedPercent: 8),
        ),
        '8% used',
      );
      expect(
        figureUsed(const UsageWindow(label: 'Session', usedPercent: 9)),
        'Session 9% used',
      );
      expect(
        figureUsed(const UsageWindow(label: '5h', usedPercent: 9)),
        'Session 9% used',
      );
    },
  );

  group('CLI-reported windows', () {
    test('maps Claude windows and preserves CLI account identity', () {
      final reading = claudeUsageFromAnswer(
        statusCode: 200,
        account: 'opaque-account',
        email: 'dev@example.com',
        body: {
          'five_hour': {'utilization': 2, 'resets_at': 1770000000},
          'seven_day': {'used_percentage': 16},
          'fable_weekly': {'utilization': 0},
        },
      );
      expect(reading.status, UsageStatus.ok);
      expect(reading.account, 'opaque-account');
      expect(reading.email, 'dev@example.com');
      expect(
        reading.windows.map((w) => '${w.label} ${w.usedPercent.round()}'),
        ['Session 2', 'Weekly 16', 'Fable 0'],
      );
    });
    test('maps every reported Fable spelling', () {
      for (final key in [
        'fable_weekly',
        'fable_seven_day',
        'seven_day_fable',
      ]) {
        expect(
          claudeUsageFromAnswer(
            statusCode: 200,
            body: {
              key: {'utilization': 7},
            },
          ).windows.single.label,
          'Fable',
        );
      }
    });
    test('names Codex windows from reported durations', () {
      final reading = codexUsageFromAnswer(
        statusCode: 200,
        body: {
          'rate_limit': {
            'primary_window': {
              'used_percent': 9,
              'limit_window_seconds': 18000,
            },
            'secondary_window': {
              'used_percent': 40,
              'limit_window_seconds': 604800,
            },
          },
        },
      );
      expect(reading.windows.map((w) => w.label), ['5h', 'Weekly']);
      expect(reading.windows.first.usedPercent, 9);
      expect(
        codexUsageFromAnswer(
          statusCode: 200,
          body: {
            'rate_limit': {
              'primary_window': {'used_percent': 9},
            },
          },
        ).windows.single.label,
        'Limit',
      );
    });
    test('reported sign-out and failure stay distinct', () {
      expect(
        claudeUsageFromAnswer(statusCode: 401, body: {}).status,
        UsageStatus.signedOut,
      );
      expect(
        codexUsageFromAnswer(statusCode: 500, body: {}).status,
        UsageStatus.failed,
      );
    });
  });
}
