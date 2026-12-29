// The clone tile's model and words (#5664): a watch answer read into
// numbers, each phase's line, each failure's line, and the buttons each
// phase offers.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/state/clone_pane.dart';
import 'package:harness/widgets/clone_pane_view.dart';

Map<String, dynamic> _watch(Map<String, dynamic> clone, {int revision = 3}) => {
  'revision': revision,
  'clone': clone,
};

void main() {
  group('reads a watch answer', () {
    test('each phase, by its wire name', () {
      const wire = {
        'waiting': ClonePhase.waiting,
        'connecting': ClonePhase.connecting,
        'receiving': ClonePhase.receiving,
        'resolving': ClonePhase.resolving,
        'checking_out': ClonePhase.checkingOut,
        'done': ClonePhase.done,
        'failed': ClonePhase.failed,
        'cancelled': ClonePhase.cancelled,
      };
      for (final MapEntry(key: name, value: phase) in wire.entries) {
        final read = CloneProgress.fromWatch(
          _watch({'repository': 'owner/big-repo', 'phase': name}),
        );
        expect(read?.phase, phase, reason: name);
        expect(read?.revision, 3);
      }
    });

    test('the numbers, as integers only', () {
      final read = CloneProgress.fromWatch(
        _watch({
          'repository': 'owner/big-repo',
          'phase': 'receiving',
          'percent': 48,
          'bytes': 1300000000,
          'secondsLeft': 120,
        }),
      )!;
      expect(read.percent, 48);
      expect(read.bytes, 1300000000);
      expect(read.secondsLeft, 120);

      final waiting = CloneProgress.fromWatch(
        _watch({
          'repository': 'owner/big-repo',
          'phase': 'waiting',
          'ahead': 2,
        }),
      )!;
      expect(waiting.ahead, 2);

      final loose = CloneProgress.fromWatch(
        _watch({
          'repository': 'owner/big-repo',
          'phase': 'receiving',
          'percent': '48',
          'bytes': -1,
          'secondsLeft': 1.5,
        }),
      )!;
      expect(loose.percent, isNull);
      expect(loose.bytes, isNull);
      expect(loose.secondsLeft, isNull);
      expect(
        CloneProgress.fromWatch(_watch({'phase': 'receiving', 'percent': 101}))!
            .percent,
        isNull,
      );
    });

    test('an unknown phase reads as connecting', () {
      expect(
        CloneProgress.fromWatch(_watch({'phase': 'unpacking'}))?.phase,
        ClonePhase.connecting,
      );
    });

    test('a malformed answer, or no clone, is null', () {
      expect(CloneProgress.fromWatch(const {}), isNull);
      expect(
        CloneProgress.fromWatch({
          'revision': '3',
          'clone': {'phase': 'receiving'},
        }),
        isNull,
      );
      expect(CloneProgress.fromWatch({'revision': 0, 'clone': null}), isNull);
      expect(CloneProgress.fromWatch({'revision': 4, 'clone': 'x'}), isNull);
    });
  });

  group('every phase\'s words', () {
    CloneProgress at(
      ClonePhase phase, {
      int? ahead,
      int? percent,
      int? bytes,
      int? secondsLeft,
    }) => CloneProgress(
      phase: phase,
      revision: 1,
      ahead: ahead,
      percent: percent,
      bytes: bytes,
      secondsLeft: secondsLeft,
    );
    const repo = 'owner/big-repo';

    test('the line', () {
      expect(cloneHeadline(null, repo, 'Claude Code'), 'Cloning $repo');
      expect(
        cloneHeadline(at(ClonePhase.waiting), repo, 'Claude Code'),
        'Waiting to clone $repo',
      );
      for (final phase in [
        ClonePhase.connecting,
        ClonePhase.receiving,
        ClonePhase.resolving,
        ClonePhase.checkingOut,
      ]) {
        expect(cloneHeadline(at(phase), repo, 'Codex'), 'Cloning $repo');
      }
      expect(
        cloneHeadline(at(ClonePhase.done), repo, 'Claude Code'),
        'Starting Claude Code',
      );
    });

    test('under it', () {
      expect(cloneDetail(at(ClonePhase.waiting, ahead: 2)), '2 ahead');
      expect(cloneDetail(at(ClonePhase.waiting, ahead: 0)), 'Next');
      expect(cloneDetail(at(ClonePhase.waiting)), isNull);
      expect(cloneDetail(at(ClonePhase.connecting)), isNull);
      expect(
        cloneDetail(
          at(
            ClonePhase.receiving,
            percent: 48,
            bytes: 1300000000,
            secondsLeft: 120,
          ),
        ),
        '48% · 1.3 GB · 2m left',
      );
      expect(
        cloneDetail(at(ClonePhase.receiving, percent: 3, bytes: 480000000)),
        '3% · 480 MB',
      );
      expect(cloneDetail(at(ClonePhase.receiving, percent: 48)), '48%');
      expect(cloneDetail(at(ClonePhase.receiving)), isNull);
      expect(
        cloneDetail(at(ClonePhase.receiving, percent: 50, secondsLeft: 20)),
        '50% · 1m left',
      );
      expect(
        cloneDetail(at(ClonePhase.receiving, percent: 50, secondsLeft: 3900)),
        '50% · 1h 5m left',
      );
      expect(
        cloneDetail(at(ClonePhase.receiving, percent: 50, secondsLeft: 7200)),
        '50% · 2h left',
      );
      expect(
        cloneDetail(at(ClonePhase.resolving, percent: 92)),
        'Resolving · 92%',
      );
      expect(cloneDetail(at(ClonePhase.resolving)), 'Resolving');
      expect(
        cloneDetail(at(ClonePhase.checkingOut, bytes: 1400000000)),
        'Checking out · 1.4 GB',
      );
      expect(cloneDetail(at(ClonePhase.checkingOut)), 'Checking out');
      expect(cloneDetail(at(ClonePhase.done)), isNull);
    });
  });

  test('every failure\'s line', () {
    String line(String code, {String? detail, bool denied = false}) =>
        cloneFailureLine(
          code: code,
          detail: detail,
          accessDenied: denied,
          machine: 'Mac Studio',
          repository: 'owner/big-repo',
        );
    expect(
      line('CLONE_FAILED', denied: true),
      'No access to owner/big-repo on Mac Studio.',
    );
    expect(
      line(
        'CLONE_FAILED',
        detail:
            "The selected machine doesn't trust GitHub's SSH host key. Check it "
            'by connecting once with ssh -T git@github.com, then retry.',
      ),
      "Mac Studio doesn't trust GitHub's SSH key. Run ssh -T git@github.com "
      'there, then retry.',
    );
    expect(
      line('CLONE_UNREACHABLE'),
      'Could not reach GitHub from Mac Studio. Check the connection, then retry.',
    );
    expect(
      line('CLONE_TIMEOUT'),
      'Cloning stopped making progress. Check the connection, then retry.',
    );
    expect(
      line('GIT_UNAVAILABLE'),
      "Git isn't installed on Mac Studio. Install it, then retry.",
    );
    expect(
      line('PROJECT_EXISTS'),
      'big-repo already exists in your projects. Choose it as a folder.',
    );
    expect(
      line('CLONE_DISK_FULL'),
      "Mac Studio's disk is full. Free some space, then retry.",
    );
    expect(
      line('CLONE_BUSY'),
      'Mac Studio is cloning 19 repositories. Retry when one ends.',
    );
    expect(
      line('SERVICE_UNAVAILABLE'),
      'Harness restarted while cloning. Retry.',
    );
    expect(line('missing'), 'This start is no longer on Mac Studio.');
    expect(
      line('CLONE_FAILED', detail: 'git said: fatal: bad pack'),
      'git said: fatal: bad pack',
    );
    expect(
      line('CLONE_FAILED'),
      'Could not clone owner/big-repo on Mac Studio.',
    );
  });

  group('the view offers what its phase allows', () {
    Future<void> show(
      WidgetTester tester, {
      CloneProgress? progress,
      String? failure,
      bool supportsCancel = true,
    }) => tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.light),
        home: Scaffold(
          body: ClonePaneView(
            repository: 'owner/big-repo',
            engineLabel: 'Claude Code',
            progress: progress,
            failure: failure,
            supportsCancel: supportsCancel,
            onCancel: () {},
            onRetry: () {},
            onChooseFolder: () {},
          ),
        ),
      ),
    );
    const cancel = Key('clone-pane-cancel');
    const retry = Key('clone-pane-retry');
    const choose = Key('clone-pane-choose-folder');

    testWidgets('while cloning: the line, the numbers and Cancel', (
      tester,
    ) async {
      await show(
        tester,
        progress: const CloneProgress(
          phase: ClonePhase.receiving,
          revision: 1,
          percent: 48,
          bytes: 1300000000,
          secondsLeft: 120,
        ),
      );
      expect(find.text('Cloning owner/big-repo'), findsOneWidget);
      expect(find.text('48% · 1.3 GB · 2m left'), findsOneWidget);
      final bar = tester.widget<LinearProgressIndicator>(
        find.byType(LinearProgressIndicator),
      );
      expect(bar.value, closeTo(.48, .001));
      expect(find.byKey(cancel), findsOneWidget);
      expect(find.byKey(retry), findsNothing);
      expect(find.byKey(choose), findsNothing);
    });

    testWidgets('connecting: an indeterminate bar', (tester) async {
      await show(tester);
      final bar = tester.widget<LinearProgressIndicator>(
        find.byType(LinearProgressIndicator),
      );
      expect(bar.value, isNull);
      expect(find.byKey(cancel), findsOneWidget);
    });

    testWidgets('waiting: nothing that moves', (tester) async {
      await show(
        tester,
        progress: const CloneProgress(
          phase: ClonePhase.waiting,
          revision: 1,
          ahead: 2,
        ),
      );
      expect(find.text('Waiting to clone owner/big-repo'), findsOneWidget);
      expect(find.text('2 ahead'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(find.byKey(cancel), findsOneWidget);
    });

    testWidgets('an older CLI: no numbers and no Cancel', (tester) async {
      await show(
        tester,
        supportsCancel: false,
        progress: const CloneProgress(
          phase: ClonePhase.receiving,
          revision: 1,
          percent: 48,
        ),
      );
      expect(find.text('Cloning owner/big-repo'), findsOneWidget);
      expect(find.textContaining('48%'), findsNothing);
      expect(find.byKey(cancel), findsNothing);
    });

    testWidgets('done: the engine starting, a still spinner, no buttons', (
      tester,
    ) async {
      await show(
        tester,
        progress: const CloneProgress(phase: ClonePhase.done, revision: 1),
      );
      expect(find.text('Starting Claude Code'), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      // #5664 review M11: a tile that is done draws nothing that animates.
      expect(tester.hasRunningAnimations, isFalse);
      expect(find.byKey(cancel), findsNothing);
      expect(find.byKey(retry), findsNothing);
    });

    testWidgets('failed: the line, Retry and Choose folder', (tester) async {
      await show(
        tester,
        failure: 'No access to owner/big-repo on Mac Studio.',
        progress: const CloneProgress(phase: ClonePhase.failed, revision: 1),
      );
      expect(
        find.text('No access to owner/big-repo on Mac Studio.'),
        findsOneWidget,
      );
      expect(find.byKey(retry), findsOneWidget);
      expect(find.byKey(choose), findsOneWidget);
      expect(find.byKey(cancel), findsNothing);
      expect(find.byType(LinearProgressIndicator), findsNothing);
      expect(
        find.descendant(of: find.byKey(retry), matching: find.text('Retry')),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byKey(choose),
          matching: find.text('Choose folder'),
        ),
        findsOneWidget,
      );
    });
  });
}
