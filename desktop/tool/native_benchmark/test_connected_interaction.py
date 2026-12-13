"""The typing and scrolling scenario: its options, its checks and what its result may hold."""
import contextlib
import http.server
import io
import json
import os
from pathlib import Path
import pwd
import shlex
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

import claude_session
import connected_interaction
from connected_interaction import (PanePipes, app_cpu_percent, check_drew, check_measure_lines, check_quiet,
                                   check_scrolled, claude_command, content_free, core_probe, display_summary,
                                   measure_lines, parse_interaction_args, tmux_panes, variant_name, worker_modes)
import connected_run
from interaction_results import parse_terminal_lines

HERE = Path(__file__).resolve().parent
GOLDEN = HERE / 'fixtures' / 'terminal_measure_lines.txt'
STAMP = '[2026-12-10 10:00:00.000] '
REQUIRED = ['--app', '/a', '--root', '/r', '--node', '/n', '--tmux', '/t', '--sampler', '/s', '--label', 'x']
CLAUDE = ['--claude', '/opt/claude/bin/claude']


def golden_lines():
    return [f'{STAMP}DEBUG terminal {line}\n' for line in GOLDEN.read_text().splitlines()]


def parse_quietly(argv):
    with contextlib.redirect_stderr(io.StringIO()):
        return parse_interaction_args(argv)


class OptionsTest(unittest.TestCase):
    def test_defaults_are_the_spec_tab(self):
        args = parse_interaction_args(REQUIRED + CLAUDE)
        self.assertEqual((args.tabs, args.terminals, args.layout, args.printing), ([9], 9, None, 4))
        self.assertEqual((args.pane1, args.session_lines, args.drive), ('claude', 15000, 'native'))
        # 27 a second: 30 is exactly 2 frames at 60 Hz, which locks every key to one point of the frame.
        self.assertEqual((args.keys, args.rate, args.warmups), (300, 27, 20))
        self.assertEqual((args.flings, args.wheel_runs), (10, 10))
        self.assertFalse(args.baseline_without_measure)
        self.assertEqual(variant_name(args), 'claude-9panes-4printing-15000lines-native-27ps')

    def test_each_key_rate_is_its_own_variant(self):
        self.assertEqual(variant_name(parse_interaction_args(REQUIRED + CLAUDE + ['--rate', '30'])),
                         'claude-9panes-4printing-15000lines-native-30ps')

    def test_the_measure_off_run_is_its_own_variant(self):
        args = parse_interaction_args(REQUIRED + ['--pane1', 'replay', '--baseline-without-measure'])
        self.assertEqual(variant_name(args), 'replay-9panes-4printing-15000lines-native-27ps-measure-off')

    def test_the_desk_shape_is_seven_tabs_of_twenty_four_panes(self):
        args = parse_interaction_args(REQUIRED + CLAUDE + ['--tabs', '12,3,2,2,1,3,1', '--layout', 'mainAndGrid'])
        self.assertEqual((args.tabs, args.terminals, args.layout), ([12, 3, 2, 2, 1, 3, 1], 24, 'mainAndGrid'))
        self.assertEqual(variant_name(args),
                         'claude-12+3+2+2+1+3+1panes-mainAndGrid-4printing-15000lines-native-27ps')

    def test_tabs_hold_1_to_48_panes_and_48_in_all_with_room_for_the_printing_panes(self):
        one = parse_interaction_args(REQUIRED + CLAUDE + ['--tabs', '1', '--printing', '0'])
        self.assertEqual(variant_name(one), 'claude-1panes-0printing-15000lines-native-27ps')
        self.assertEqual(parse_interaction_args(REQUIRED + CLAUDE + ['--tabs', '48', '--printing', '47']).terminals, 48)
        for wrong in (['--tabs', '0'], ['--tabs', '49'], ['--tabs', '24,25'], ['--tabs', '9,x'], ['--tabs', ''],
                      ['--tabs', '1'],  # 4 printing panes beside pane 1 in a 1-pane tab
                      ['--tabs', '3,9', '--printing', '3'],  # printing panes stay in the visible tab
                      ['--printing', '9'], ['--layout', 'main and grid'],
                      ['--terminals', '9'], ['--per-tab', '9']):  # the tab sizes replace both
            with self.subTest(wrong=wrong), self.assertRaises(SystemExit):
                parse_quietly(REQUIRED + CLAUDE + wrong)

    def test_printing_panes_close_the_visible_tab_and_hidden_tabs_sit_at_a_prompt(self):
        modes = worker_modes([12, 3, 2, 2, 1, 3, 1], 4)
        self.assertEqual(len(modes), 23)  # every pane but pane 1
        self.assertEqual(modes[:7], ['prompt'] * 7)  # panes 2-8
        self.assertEqual(modes[7:11], ['agent'] * 4)  # panes 9-12
        self.assertEqual(modes[11:], ['prompt'] * 12)  # the hidden tabs
        self.assertEqual(worker_modes([9], 4), ['prompt'] * 4 + ['agent'] * 4)
        self.assertEqual(worker_modes([1], 0), [])

    def test_the_app_reads_the_tab_sizes_and_layout_or_the_resource_scenarios_panes_per_tab(self):
        desk = parse_interaction_args(REQUIRED + CLAUDE + ['--tabs', '12,3,2,2,1,3,1', '--layout', 'mainAndGrid'])
        self.assertEqual(connected_run.fixture_env(desk),
                         {'HARNESS_CONNECTED_TABS': '12,3,2,2,1,3,1', 'HARNESS_CONNECTED_LAYOUT': 'mainAndGrid'})
        self.assertEqual(connected_run.fixture_env(parse_interaction_args(REQUIRED + CLAUDE)),
                         {'HARNESS_CONNECTED_TABS': '9'})
        self.assertEqual(connected_run.fixture_env(connected_run.parse_args(REQUIRED)),
                         {'HARNESS_CONNECTED_PER_TAB': '4'})

    def test_an_app_without_the_runs_tabs_or_layout_fails_by_name(self):
        desk = parse_interaction_args(REQUIRED + CLAUDE + ['--tabs', '12,3,2,2,1,3,1', '--layout', 'mainAndGrid'])
        connected_run.check_app_shape({'tabs': [12, 3, 2, 2, 1, 3, 1], 'layout': 'mainAndGrid'}, desk)
        with self.assertRaisesRegex(RuntimeError, 'Rebuild the connected fixture with tab sizes'):
            connected_run.check_app_shape({'perTab': 4}, desk)
        with self.assertRaisesRegex(RuntimeError, 'The visible tab shows auto, not the mainAndGrid layout'):
            connected_run.check_app_shape({'tabs': [12, 3, 2, 2, 1, 3, 1], 'layout': 'auto'}, desk)
        # No --layout: whatever the tab shows by default.
        connected_run.check_app_shape({'tabs': [9], 'layout': 'auto'}, parse_interaction_args(REQUIRED + CLAUDE))
        resources = connected_run.parse_args(REQUIRED)
        connected_run.check_app_shape({'perTab': 4, 'tabs': [4, 4, 2]}, resources)
        with self.assertRaisesRegex(RuntimeError, 'Rebuild the connected fixture with panes per tab'):
            connected_run.check_app_shape({}, resources)

    def test_real_claude_code_needs_its_absolute_path(self):
        for wrong in ([], ['--claude', 'claude']):
            with self.subTest(wrong=wrong), self.assertRaises(SystemExit):
                parse_quietly(REQUIRED + wrong)
        self.assertIsNone(parse_interaction_args(REQUIRED + ['--pane1', 'replay']).claude)

    def test_connected_run_hands_the_interaction_scenario_its_arguments(self):
        with patch.object(connected_interaction, 'run_interaction') as interaction, \
                patch.object(connected_run, 'run') as resources:
            connected_run.main(['--scenario', 'interaction'] + REQUIRED + CLAUDE)
            connected_run.main(REQUIRED)
        self.assertEqual(interaction.call_args.args[0].tabs, [9])
        self.assertEqual(resources.call_args.args[0].per_tab, 4)


class ChecksTest(unittest.TestCase):
    def test_a_pane_that_prints_before_typing_fails_the_run(self):
        check_quiet([])
        with self.assertRaisesRegex(RuntimeError, 'pane 1 printed in the 2 s before typing'):
            check_quiet([[1765360800000000, 812]])

    def test_a_drive_that_drew_no_frames_fails_the_run(self):
        # A locked or sleeping console: the drive ran and the framework drew nothing.
        def status(drawn):
            return {'framework': {'drawnFrames': drawn}}
        check_drew(status(40), status(41), 'typing')
        with self.assertRaisesRegex(RuntimeError, 'typing drew no frames'):
            check_drew(status(40), status(40), 'typing')

    def test_missing_measure_lines_fail_unless_baseline_without_measure(self):
        both = parse_terminal_lines(golden_lines())
        check_measure_lines(both, baseline_without_measure=False)
        check_measure_lines(parse_terminal_lines([]), baseline_without_measure=True)
        with self.assertRaisesRegex(RuntimeError, 'the measure wrote no typing line'):
            check_measure_lines(parse_terminal_lines([]), baseline_without_measure=False)
        with self.assertRaisesRegex(RuntimeError, 'the measure wrote no scroll line'):
            check_measure_lines({'typing': both['typing'], 'scroll': []}, baseline_without_measure=False)
        # A typing line for a window with no echoed key is no line of the drive.
        with self.assertRaisesRegex(RuntimeError, 'the measure wrote no typing line'):
            check_measure_lines({'typing': [{'keys': 0, 'unmatched': 3}], 'scroll': both['scroll']},
                                baseline_without_measure=False)
        with self.assertRaisesRegex(RuntimeError, 'measure lines in a run built without the measure'):
            check_measure_lines(both, baseline_without_measure=True)

    def test_measure_lines_are_read_from_every_app_log_in_order(self):
        folder = Path(tempfile.mkdtemp(prefix='harness-connected-logs-', dir='/private/tmp'))
        self.addCleanup(lambda: [path.unlink() for path in folder.iterdir()] and folder.rmdir())
        lines = golden_lines()
        # The app is still writing its newest line: only lines ending in a newline are read.
        (folder / 'app-20261211.log').write_text(lines[1] + lines[0][:40])
        (folder / 'app-20261210.log').write_text(lines[0])
        (folder / 'cli-20261210.log').write_text(f'{STAMP}DEBUG terminal typing keys=9 unmatched=0\n')
        self.assertEqual(measure_lines(folder), [line.rstrip('\n') for line in lines])
        self.assertEqual(measure_lines(folder / 'not-yet'), [])

    def test_a_scroll_that_reached_neither_scrollback_nor_claude_code_fails(self):
        check_scrolled({'offsetMoved': True}, 0, 'trackpad up 1')
        check_scrolled({'offsetMoved': False}, 5120, 'wheel up 1')  # Claude Code answered with a redraw
        with self.assertRaisesRegex(RuntimeError, 'trackpad down 3 reached neither'):
            check_scrolled({'offsetMoved': False}, 0, 'trackpad down 3')

    def test_app_cpu_comes_from_the_app_process_alone(self):
        def row(pid, user, system):
            return {'pid': pid, 'userTicks': user, 'systemTicks': system,
                    'childUserTicks': 7, 'childSystemTicks': 7}
        usage = {'cpuClock': {'timebaseNumer': 125, 'timebaseDenom': 3},
                 'samples': [{'elapsedSeconds': 1.0, 'processes': [row(10, 0, 0), row(11, 0, 0)]},
                             {'elapsedSeconds': 3.0, 'processes': [row(10, 24_000_000, 24_000_000),
                                                                    row(11, 48_000_000, 0)]}]}
        # 48,000,000 ticks x 125/3 ns = 2 s of CPU in 2 s.
        self.assertEqual(app_cpu_percent(usage, 10), 100.0)

    def test_displays_keep_only_what_places_the_window_and_no_names(self):
        report = {'SPDisplaysDataType': [{'_name': 'Apple M2 Max', 'spdisplays_ndrvs': [
            {'_name': 'Color LCD', '_spdisplays_resolution': '1728 x 1117 @ 120.00Hz',
             'spdisplays_main': 'spdisplays_yes', 'spdisplays_connection_type': 'spdisplays_internal',
             '_spdisplays_display-serial-number': 'abc123'},
            {'_name': 'LG HDR 4K', '_spdisplays_pixels': '3840 x 2160', '_spdisplays_resolution': '1920 x 1080 @ 60.00Hz',
             '_spdisplays_display-serial-number': 'def456', 'spdisplays_display_id': '42'},
        ]}]}
        # A Sidecar or AirPlay display carries its device's name, which can be the person's: run.json is posted.
        self.assertEqual(display_summary(report), [
            {'main': True, 'builtIn': True, 'resolution': '1728 x 1117 @ 120.00Hz'},
            {'main': False, 'builtIn': False, 'resolution': '1920 x 1080 @ 60.00Hz', 'pixels': '3840 x 2160'},
        ])


def stand_in_scenario(root, replies):
    """A scenario over a stand-in control socket: `replies` answers each rpc."""
    fixture = SimpleNamespace(root=root, control=root / 'app-control.sock', native=None,
                              manifest={'agents': [{'id': 'pane-1'}]})
    asked = []

    def rpc(path, command, timeout=5):
        asked.append(command['operation'])
        return replies(command)
    patcher = patch.object(connected_interaction, 'rpc', side_effect=rpc)
    return connected_interaction._Scenario(SimpleNamespace(), fixture, {}), patcher, asked


def frame(number):
    return [1000, 1000, 2000, number, 0]


class ScenarioStepsTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='harness-connected-steps-', dir='/private/tmp'))
        self.addCleanup(shutil.rmtree, self.root)

    def scripted(self, takes, frames):
        """Replies handing out `takes` (pane changes by pane) and `frames` one poll at a time, then nothing."""
        takes, frames = list(takes), list(frames)

        def replies(command):
            if command['operation'] == 'take':
                return {'keysHandledWallUs': [], 'paneChanges': takes.pop(0) if takes else {}, 'dropped': 0}
            return {'frames': frames.pop(0) if frames else [], 'framework': {'drawnFrames': 1}, 'panes': []}
        scenario, patcher, asked = stand_in_scenario(self.root, replies)
        patcher.start()
        self.addCleanup(patcher.stop)
        return scenario, asked

    def test_after_a_drive_the_rig_waits_for_the_frame_that_drew_pane_1s_answer(self):
        # Release builds deliver frame timings in batches up to 1 s late: the rig waits for them, not a fixed time.
        scenario, asked = self.scripted(
            takes=[{'0': [[900, 5]]}, {'0': [[1200, 7]], '3': [[1300, 8]]}],
            frames=[[frame(4)], [frame(6), frame(7)], [], [frame(9)]])
        watched = {'keysHandledWallUs': [], 'paneChanges': {}}
        scenario.wait_drawn(watched, 1000, answered=True, what='typing')
        self.assertEqual(watched['paneChanges'], {'0': [[900, 5], [1200, 7]], '3': [[1300, 8]]})
        self.assertEqual([record[3] for record in scenario.frames], [4, 6, 7, 9])
        self.assertEqual(asked.count('take'), 4)

    def test_a_drive_whose_answer_is_never_drawn_fails_by_name(self):
        with patch.object(connected_interaction, 'LOG_DEADLINE_S', 0.3):
            scenario, _ = self.scripted(takes=[{'0': [[1200, 7]]}], frames=[[frame(7)]])
            with self.assertRaisesRegex(RuntimeError, 'typing: no frame timing came past the last pane change'):
                scenario.wait_drawn({'keysHandledWallUs': [], 'paneChanges': {}}, 1000, answered=True,
                                    what='typing')
            scenario, _ = self.scripted(takes=[{'0': [[900, 7]]}], frames=[[frame(8)]])
            with self.assertRaisesRegex(RuntimeError, 'scrolling: pane 1 did not answer the last input'):
                scenario.wait_drawn({'keysHandledWallUs': [], 'paneChanges': {}}, 1000, answered=True,
                                    what='scrolling')

    def test_a_scroll_that_moved_the_scrollback_waits_only_for_the_changes_drawn(self):
        scenario, asked = self.scripted(takes=[{'2': [[900, 3]]}], frames=[[frame(4)]])
        scenario.wait_drawn({'keysHandledWallUs': [], 'paneChanges': {}}, 1000, answered=False, what='scrolling')
        self.assertEqual(asked.count('take'), 1)

    def test_dropped_frame_timings_fail_the_run_by_name(self):
        def replies(dropped):
            def reply(command):
                answer = {'frames': [frame(4)], 'framework': {'drawnFrames': 1}, 'panes': []}
                return answer if dropped is None else {**answer, 'framesDropped': dropped}
            return reply
        for dropped in (None, 0):  # An older fixture does not count them.
            scenario, patcher, _ = stand_in_scenario(self.root, replies(dropped))
            with patcher:
                scenario.take_frames()
            self.assertEqual(len(scenario.frames), 1)
        scenario, patcher, _ = stand_in_scenario(self.root, replies(3))
        with patcher, self.assertRaisesRegex(RuntimeError, 'the fixture dropped 3 frame timings'):
            scenario.take_frames()

    def test_a_measure_line_that_never_comes_fails_by_name(self):
        logs = self.root / 'home/.harness/logs'
        logs.mkdir(parents=True)
        scenario, _, _ = stand_in_scenario(self.root, None)
        with patch.object(connected_interaction, 'LOG_DEADLINE_S', 0.3):
            with self.assertRaisesRegex(RuntimeError, 'the measure lines did not come in 0.3 s'):
                scenario.measure_lines({'typing': 0, 'scroll': 0}, lambda new: new['typing'])
            # A measure-off baseline waits for no line: it writes none.
            self.assertEqual(scenario.measure_lines({'typing': 0, 'scroll': 0}, None), {'typing': [], 'scroll': []})
        (logs / 'app-20261210.log').write_text(''.join(golden_lines()))
        new = scenario.measure_lines({'typing': 0, 'scroll': 0}, lambda new: new['typing'])
        self.assertEqual((len(new['typing']), len(new['scroll'])), (1, 1))


@contextlib.contextmanager
def stand_in_fixture(args, result, tooling, *, finish, **_):
    """connected_run.owned_fixture's contract without a stack or an app: the run's root, its error
    recorded, run.json written by `finish`, the error raised on."""
    root = args.root
    root.mkdir(mode=0o700)
    try:
        yield SimpleNamespace(root=root, control=root / 'app-control.sock', native=None,
                              manifest={'agents': [{'id': 'pane-1'}]})
        result['success'] = True
    except BaseException as error:
        result['error'] = repr(error)
        raise
    finally:
        with (root / 'run.json').open('x') as output:
            json.dump(finish(result), output)


class FailedRunTest(unittest.TestCase):
    def test_a_failed_drive_leaves_no_terminal_text_and_keeps_its_own_error(self):
        root = Path('/private/tmp') / ('harness-connected-failed-' + uuid.uuid4().hex)
        self.addCleanup(lambda: shutil.rmtree(root) if str(root).startswith('/private/tmp/harness-connected-failed-')
                        and root.exists() else None)
        args = parse_interaction_args(['--app', '/a', '--root', str(root), '--node', '/n', '--tmux', '/t',
                                       '--sampler', str(HERE / 'connected_run.py'), '--label', 'failed',
                                       '--pane1', 'replay'])
        samplers = []

        def failing_drive(scenario):
            (scenario.root / 'pane1-output.bin').write_bytes(b'terminal text')
            (scenario.root / 'pane-pipes').mkdir()
            (scenario.root / 'pane-pipes' / '2.part').write_bytes(b'terminal text')
            # A sampler that ignores SIGTERM, as one stuck in a sample may.
            sampler = subprocess.Popen(['/bin/sh', '-c', 'trap "" TERM; echo ready; exec /bin/sleep 60'],
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            samplers.append(sampler)
            sampler.stdout.readline()
            scenario.samplers.append(sampler)
            raise RuntimeError('the drive failed')
        self.addCleanup(lambda: [(sampler.kill(), sampler.communicate()) for sampler in samplers])
        with patch.object(connected_interaction, 'owned_fixture', stand_in_fixture), \
                patch.object(connected_interaction, '_displays', return_value=[]), \
                patch.object(connected_interaction._Scenario, 'run', failing_drive):
            with self.assertRaises(Exception) as raised:
                connected_interaction.run_interaction(args)
        self.assertIn('the drive failed', str(raised.exception))
        self.assertIn('the drive failed', json.loads((root / 'run.json').read_text())['error'])
        self.assertFalse((root / 'pane1-output.bin').exists())
        self.assertFalse((root / 'pane-pipes').exists())
        self.assertFalse((root / 'pane-pipes.removed').exists())
        self.assertIsNotNone(samplers[0].poll())


class PrivacyTest(unittest.TestCase):
    def test_the_result_holds_no_terminal_text(self):
        root = '/private/tmp/harness-connected-privacy-1'
        home = pwd.getpwuid(os.getuid()).pw_dir
        result = {
            'root': root, 'label': 'base-1', 'success': False,
            'error': "RuntimeError('pane 1 not ready; tail: SEED END 5138')",
            'helperStdout': f'{{"ready": true, "root": "{root}"}}',
            'buildIdentity': {'source': f'{home}/harnesses/openharness/desktop'},
            'final': {'panes': [{'agentId': 'a', 'status': 'controlling', 'rows': 40, 'tail': '$ ls\nsecret'}]},
            'keyToRaster': {'values': [9000, 12000], 'unmatched': 0},
        }
        clean = content_free(result)
        text = json.dumps(clean)
        for private in ('"tail"', root, 'SEED', home, 'secret'):
            self.assertNotIn(private, text)
        self.assertEqual(clean['keyToRaster'], result['keyToRaster'])
        self.assertEqual(clean['final']['panes'], [{'agentId': 'a', 'status': 'controlling', 'rows': 40}])
        self.assertEqual(clean['buildIdentity']['source'], '~/harnesses/openharness/desktop')
        self.assertIn('pane 1 not ready', clean['error'])

    def test_pane1_command_quotes_the_claude_path_and_env(self):
        root = Path('/private/tmp/harness-connected-quote-1')
        claude = Path("/private/tmp/odd folder/it's/claude")
        command = claude_command(root, claude, 'session-id-1')
        self.assertTrue(command.endswith('\r'))
        words = shlex.split(command)
        self.assertEqual(words[:2], ['cd', str(root / 'workspace')])
        launch = words[words.index('env'):]
        self.assertEqual(launch[1], '-i')
        self.assertEqual(launch[-3:], [str(claude), '--resume', 'session-id-1'])
        env = dict(word.split('=', 1) for word in launch[2:-3])
        expected = claude_session.claude_env(root)
        self.assertEqual({key: env[key] for key in expected}, expected)
        # Claude Code runs under tmux in Harness, and knows it: the pane's own tmux, not the person's.
        self.assertEqual((env['TMUX'], env['TMUX_PANE']), ('$TMUX', '$TMUX_PANE'))
        self.assertEqual(set(env) - set(expected), {'TMUX', 'TMUX_PANE'})
        self.assertNotIn(pwd.getpwuid(os.getuid()).pw_dir + '/', command)
        # The pane's output is counted in the run, through its own tmux server.
        pipe = words[words.index('pipe-pane'):words.index('env')]
        self.assertEqual(pipe[1:4], ['-O', '-t', '$TMUX_PANE'])
        self.assertEqual(shlex.split(pipe[4]), ['exec', 'cat', '>>', str(root / 'pane1-output.bin')])


class PreflightTest(unittest.TestCase):
    def args(self, drive):
        root = Path('/private/tmp') / ('harness-connected-locked-' + uuid.uuid4().hex)
        return parse_interaction_args([
            '--app', '/private/tmp/harness-native-benchmark-not-built/Fixture.app', '--root', str(root),
            '--node', '/usr/bin/false', '--tmux', '/usr/bin/false', '--sampler', str(HERE / 'connected_run.py'),
            '--label', 'locked', '--pane1', 'replay', '--drive', drive])

    def test_native_drive_refuses_a_locked_console_and_flutter_drive_records_it(self):
        native = self.args('native')
        with patch.object(connected_run, 'validate_benchmark_bundle'), \
                patch.object(connected_run, 'console_session_state', return_value={'screenLocked': True}), \
                patch.object(connected_run.subprocess, 'Popen') as spawn:
            with self.assertRaisesRegex(RuntimeError, 'Unlock the desktop'):
                connected_interaction.run_interaction(native)
            spawn.assert_not_called()
        self.assertFalse(native.root.exists())
        receipt = json.loads(native.root.with_name(native.root.name + '.preflight.json').read_text())
        self.assertFalse(receipt['success'])
        self.assertTrue(receipt['consoleSession']['screenLocked'])

        flutter = self.args('flutter')
        with patch.object(connected_run, 'validate_benchmark_bundle'), \
                patch.object(connected_run, 'console_session_state', return_value={'screenLocked': True}), \
                patch.object(connected_run.subprocess, 'Popen', side_effect=RuntimeError('stack held by the test')) as spawn:
            with self.assertRaisesRegex(RuntimeError, 'stack held by the test'):
                connected_interaction.run_interaction(flutter)
            # The scenario measures the daemon core: the stack loads its test probe.
            self.assertIn('--core-perf=1', spawn.call_args.args[0])
            self.assertIn('--typing-trace=1', spawn.call_args.args[0])
            result = {}
            with self.assertRaisesRegex(RuntimeError, 'stack held by the test'):
                with connected_run.owned_fixture(flutter, result, HERE, locked_error=None):
                    pass
            self.assertNotIn('--core-perf=1', spawn.call_args.args[0])
        self.assertTrue(result['consoleSession']['screenLocked'])
        self.assertFalse(flutter.root.with_name(flutter.root.name + '.preflight.json').exists())


class RpcTest(unittest.TestCase):
    def test_a_drive_waits_as_long_as_its_rpc_timeout(self):
        # A drive replies only when it is done: a 300-key drive takes 10 s, past the 5 s status timeout.
        path = Path(tempfile.mkdtemp(prefix='harness-rpc-', dir='/private/tmp')) / 'control.sock'
        self.addCleanup(lambda: (path.unlink(missing_ok=True), path.parent.rmdir()))
        done = threading.Event()
        server = socket.socket(socket.AF_UNIX)
        server.bind(str(path))
        server.listen(2)
        self.addCleanup(server.close)

        def serve():
            for _ in range(2):
                connection, _ = server.accept()
                with connection:
                    connection.recv(4096)
                    done.wait(10)
                    try:
                        connection.sendall(b'{"success": true, "postedWallUs": [1]}\n')
                    except OSError:
                        pass  # The first client gave up.
        thread = threading.Thread(target=serve, daemon=True)
        thread.start()
        with self.assertRaises(TimeoutError):
            connected_run.rpc(path, {'operation': 'type'}, timeout=0.2)
        done.set()
        self.assertEqual(connected_run.rpc(path, {'operation': 'type'}, timeout=5)['postedWallUs'], [1])
        thread.join(5)


class CoreProbeTest(unittest.TestCase):
    def serve(self):
        """A stand-in for the core's test probe: its token, its two commands."""
        calls = []

        class Probe(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['content-length'])))
                calls.append((self.path, body, self.headers['x-harness-perf-token']))
                status = 200 if self.headers['x-harness-perf-token'] == 'probe-token' else 403
                answer = json.dumps({'pid': 41, 'label': body['label']}).encode()
                self.send_response(status)
                self.send_header('content-length', str(len(answer)))
                self.end_headers()
                self.wfile.write(answer)

            def log_message(self, *_):
                pass
        server = http.server.HTTPServer(('127.0.0.1', 0), Probe)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server.server_address[1], calls

    def test_the_probe_is_asked_with_its_token_and_label(self):
        port, calls = self.serve()
        perf = {'port': port, 'token': 'probe-token'}
        self.assertEqual(core_probe(perf, 'start', 'typing'), {'pid': 41, 'label': 'typing'})
        core_probe(perf, 'end', 'typing')
        self.assertEqual(calls, [('/start', {'label': 'typing'}, 'probe-token'),
                                 ('/end', {'label': 'typing'}, 'probe-token')])

    def test_a_failed_probe_fails_the_run_by_name(self):
        port, _ = self.serve()
        with self.assertRaisesRegex(RuntimeError, 'the daemon core probe refused start scroll: HTTP 403'):
            core_probe({'port': port, 'token': 'wrong'}, 'start', 'scroll')
        with socket.socket() as closed:
            closed.bind(('127.0.0.1', 0))
            free = closed.getsockname()[1]
        with self.assertRaisesRegex(RuntimeError, 'the daemon core probe failed at end typing'):
            core_probe({'port': free, 'token': 'probe-token'}, 'end', 'typing')
        with self.assertRaisesRegex(RuntimeError, 'the stack runs without the daemon core probe'):
            core_probe(None, 'start', 'typing')


class PanePipesTest(unittest.TestCase):
    def test_every_pane_but_pane_1_is_found_by_its_workers_pid(self):
        listing = '%0 100 0\n%1 201 1\n%2 202 0\n%3 203 0\n'  # %0: the keeper's shell; %1: pane 1, piped
        self.assertEqual(tmux_panes(listing, {202: 1, 203: 2}), {'%2': 1, '%3': 2})
        with self.assertRaisesRegex(RuntimeError, 'pane 1 is not the one piped tmux pane'):
            tmux_panes('%1 201 1\n%2 202 1\n', {202: 1})
        with self.assertRaisesRegex(RuntimeError, 'no tmux pane runs the worker of pane 3'):
            tmux_panes(listing, {202: 1, 999: 2})

    def test_a_one_pane_tab_counts_pane_1_alone_and_runs_no_tmux(self):
        # With pane 1 alone there is nothing to pipe: no tmux client starts (a bare `tmux -S` failed the run).
        folder = Path(tempfile.mkdtemp(prefix='harness-pipes-', dir='/private/tmp'))
        self.addCleanup(shutil.rmtree, folder)
        pane1 = folder / 'pane1-output.bin'
        pane1.write_bytes(b'x' * 100)
        pipes = PanePipes(folder / 'no-such-tmux', folder / 'tmux.sock', folder / 'pane-pipes', {}, pane1, visible=1)
        pipes.start()
        with pane1.open('ab') as output:
            output.write(b'x' * 700)
        counted = pipes.stop()
        self.assertEqual((counted['panes'], counted['bytes'], counted['visibleBytes'], counted['hiddenBytes']),
                         (1, 700, 700, 0))
        self.assertFalse((folder / 'pane-pipes').exists())

    @unittest.skipUnless(os.environ.get('HARNESS_BENCH_TMUX') or shutil.which('tmux'), 'needs tmux')
    def test_each_panes_output_is_counted_for_the_drive_then_deleted(self):
        tmux = str(Path(os.environ.get('HARNESS_BENCH_TMUX') or shutil.which('tmux')).resolve())
        folder = Path(tempfile.mkdtemp(prefix='harness-pipes-', dir='/private/tmp'))
        self.addCleanup(shutil.rmtree, folder)
        server = [tmux, '-S', str(folder / 'tmux.sock')]
        fifos = [folder / 'one.fifo', folder / 'two.fifo']
        for fifo in fifos:
            os.mkfifo(fifo)
        loop = "while :; do cat {}; done"
        subprocess.run([*server, '-f', '/dev/null', 'new-session', '-d', '-x', '80', '-y', '24',
                        '/bin/sh', '-c', loop.format(shlex.quote(str(fifos[0])))], check=True, timeout=10)
        self.addCleanup(subprocess.run, [*server, 'kill-server'], timeout=10)
        subprocess.run([*server, 'new-window', '-d', '/bin/sh', '-c', loop.format(shlex.quote(str(fifos[1])))],
                       check=True, timeout=10)
        ids = subprocess.run([*server, 'list-panes', '-a', '-F', '#{pane_id}'], capture_output=True, text=True,
                             check=True, timeout=10).stdout.split()
        pane1 = folder / 'pane1-output.bin'
        pane1.write_bytes(b'x' * 100)  # Pane 1's own pipe, before the drive
        pipes = PanePipes(tmux, folder / 'tmux.sock', folder / 'pane-pipes', {ids[0]: 1, ids[1]: 2}, pane1, visible=2)
        pipes.start()
        with pane1.open('ab') as output:
            output.write(b'x' * 500)
        for fifo, size in zip(fifos, (1000, 3000)):
            with fifo.open('wb') as writer:
                writer.write(b'y' * size)
        deadline = time.monotonic() + 10
        while sum(part.stat().st_size for part in (folder / 'pane-pipes').glob('*.part')) < 4000:
            self.assertLess(time.monotonic(), deadline, 'the panes printed what they were sent')
            time.sleep(0.05)
        counted = pipes.stop()
        self.assertEqual((counted['panes'], counted['bytes'], counted['visibleBytes'], counted['hiddenBytes']),
                         (3, 4500, 1500, 3000))
        self.assertGreater(counted['seconds'], 0)
        self.assertFalse((folder / 'pane-pipes').exists())
        piped = subprocess.run([*server, 'list-panes', '-a', '-F', '#{pane_pipe}'], capture_output=True, text=True,
                               check=True, timeout=10).stdout.split()
        self.assertEqual(piped, ['0', '0'])


if __name__ == '__main__':
    unittest.main()
