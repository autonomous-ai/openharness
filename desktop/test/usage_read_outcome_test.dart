// One machine's `usage_read` reply, classified for the models menu's pacing.
// `usage_read` has no reason field, so a late or busy Codex is told by the
// daemon's own sentences (cli/src/services/usage.ts CODEX_UNREACHABLE and
// busyLong), quoted here exactly and found verbatim in that file: if the
// daemon rewords them, the first test fails.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/usage/remote_usage.dart';
import 'package:harness/usage/usage_window.dart';

const _late =
    'Codex has not answered yet on this machine. Its allowance shows when it does.';
const _busy =
    'Codex is still running an earlier read on this machine. Try again in a minute.';
const _busyLong =
    'Codex has been busy for 12 minutes on this machine. If it does not end, restart this computer.';
const _missing =
    "Codex is not installed where this machine's daemon can start it.";

const _claudeAnswered = {
  'provider': 'claude',
  'account': null,
  'outcome': 'answered',
  'httpStatus': 200,
  'source': 'cli',
  'body': {
    'five_hour': {'utilization': 12, 'resets_at': null},
  },
};

const _codexAnswered = {
  'provider': 'codex',
  'account': null,
  'outcome': 'answered',
  'httpStatus': 200,
  'source': 'cli',
  'body': {
    'rate_limit': {
      'primary_window': {
        'used_percent': 30,
        'limit_window_seconds': 18000,
        'reset_at': null,
      },
    },
  },
};

Map<String, dynamic> _codexUnreachable(String message) => {
  'provider': 'codex',
  'account': null,
  'outcome': 'unreachable',
  'source': 'cli',
  'message': message,
};

MachineUsageRead _read(Map<String, dynamic> reply) =>
    machineUsageReadFrom(reply, machineName: 'studio', isLocal: false);

void main() {
  test("the daemon says each sentence this matches, word for word", () {
    final daemon = File('../cli/src/services/usage.ts').readAsStringSync();
    expect(daemon, contains("late: '$_late',"));
    expect(daemon, contains("busy: '$_busy',"));
    // busyLong's template, with the duration this test fills in.
    const template =
        r'`Codex has been busy for ${duration} on this machine. If it does not end, restart this computer.`';
    expect(daemon, contains(template));
    expect(
      template
          .substring(1, template.length - 1)
          .replaceFirst(r'${duration}', '12 minutes'),
      _busyLong,
    );
  });

  test('an error reply is failed, with no usage', () {
    final read = _read({'error': 'USAGE_READ_FAILED'});
    expect(read.outcome, MachineUsageOutcome.failed);
    expect(read.usage, isNull);
  });

  test('no providers is empty', () {
    final read = _read({'providers': []});
    expect(read.outcome, MachineUsageOutcome.empty);
    expect(read.usage, isNull);
  });

  test('only a provider this build does not know is empty', () {
    final read = _read({
      'providers': [
        {'provider': 'gemini', 'outcome': 'answered', 'body': {}},
      ],
    });
    expect(read.outcome, MachineUsageOutcome.empty);
    expect(read.usage, isNull);
  });

  test('Codex not answered yet is late, with every reading', () {
    final read = _read({
      'providers': [_claudeAnswered, _codexUnreachable(_late)],
    });
    expect(read.outcome, MachineUsageOutcome.late);
    final readings = read.usage!.readings;
    final claude = readings.singleWhere(
      (r) => r.provider == UsageProvider.claude,
    );
    expect(claude.status, UsageStatus.ok);
    expect(claude.windows, isNotEmpty);
    final codex = readings.singleWhere(
      (r) => r.provider == UsageProvider.codex,
    );
    expect(codex.status, UsageStatus.failed);
  });

  test('Codex still running an earlier read is late', () {
    final read = _read({
      'providers': [_claudeAnswered, _codexUnreachable(_busy)],
    });
    expect(read.outcome, MachineUsageOutcome.late);
  });

  test('Codex busy for a long time is late', () {
    final read = _read({
      'providers': [_claudeAnswered, _codexUnreachable(_busyLong)],
    });
    expect(read.outcome, MachineUsageOutcome.late);
  });

  test('Codex not installed is answered: asking again changes nothing', () {
    final read = _read({
      'providers': [_claudeAnswered, _codexUnreachable(_missing)],
    });
    expect(read.outcome, MachineUsageOutcome.answered);
  });

  test('both answered is answered, named as given', () {
    final read = machineUsageReadFrom(
      {
        'providers': [_claudeAnswered, _codexAnswered],
      },
      machineName: 'laptop',
      isLocal: true,
    );
    expect(read.outcome, MachineUsageOutcome.answered);
    expect(read.usage!.machineName, 'laptop');
    expect(read.usage!.isLocal, isTrue);
    expect(read.usage!.readings, hasLength(2));
  });
}
