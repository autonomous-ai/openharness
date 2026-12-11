"""Results of the interaction scenario: the measure's lines, the daemon's typing trace and the rig's joins."""
from pathlib import Path
import unittest

from interaction_results import (check_typing, core_phase, distribution, forwarded_bytes, key_to_raster, markdown,
                                 native_stage, parse_terminal_lines, parse_typing_trace, pool, scroll_frames)

GOLDEN = Path(__file__).parent / 'fixtures' / 'terminal_measure_lines.txt'
STAMP = '[2026-12-10 10:00:00.000] '


def frame(build, raster, total, number, raster_wall):
    return [build, raster, total, number, raster_wall]


class TerminalLinesTest(unittest.TestCase):
    def test_golden_lines_parse_to_their_numbers(self):
        lines = [f'{STAMP}DEBUG terminal {line}\n' for line in GOLDEN.read_text().splitlines()]
        self.assertEqual(parse_terminal_lines(lines), {
            'typing': [{
                'keys': 2, 'unmatched': 1,
                'send_p50_us': 200, 'send_p95_us': 1000, 'send_max_us': 1000,
                'echo_p50_us': 4000, 'echo_p95_us': 10000, 'echo_max_us': 10000,
                'write_p50_us': 200, 'write_p95_us': 500, 'write_max_us': 500,
                'raster_p50_us': 6500, 'raster_p95_us': 9600, 'raster_max_us': 9600,
                'total_p50_us': 12000, 'total_p95_us': 20000, 'total_max_us': 20000,
            }],
            'scroll': [{
                'gestures': 1, 'frames': 3, 'over_8ms': 2, 'over_16ms': 1,
                'frame_p50_us': 12000, 'frame_p95_us': 22000, 'frame_p99_us': 22000,
                'frame_max_us': 22000, 'build_p95_us': 9000, 'raster_p95_us': 18000,
            }],
        })

    def test_windows_with_no_samples_parse_without_stage_fields(self):
        lines = [f'{STAMP}DEBUG terminal typing keys=0 unmatched=3',
                 f'{STAMP}DEBUG terminal scroll gestures=1 frames=0 over_8ms=0 over_16ms=0']
        self.assertEqual(parse_terminal_lines(lines), {
            'typing': [{'keys': 0, 'unmatched': 3}],
            'scroll': [{'gestures': 1, 'frames': 0, 'over_8ms': 0, 'over_16ms': 0}],
        })

    def test_other_terminal_lines_are_ignored(self):
        lines = [f'{STAMP}WARN  terminal input answered late machine=m agent=a stream=s seq=4',
                 f'{STAMP}DEBUG speed   typing keys=9 unmatched=0',
                 f'{STAMP}INFO  terminal scroll gestures=1 frames=0 over_8ms=0 over_16ms=0']
        self.assertEqual(parse_terminal_lines(lines), {'typing': [], 'scroll': []})


class TypingTraceTest(unittest.TestCase):
    def test_typing_trace_lines_give_lane_and_first_output(self):
        lines = [
            '[typing] in conn=desk-1 stream=0a1b2c3d seq=1 1B via=relay',
            '[typing] lane conn=desk-1 stream=0a1b2c3d seq=1 waited 3ms',
            '[typing] stream=0a1b2c3d seq=1 first output out +41ms after it was written',
            '[typing] lane conn=desk-1 stream=0a1b2c3d seq=2 waited 0ms',
            '[typing] stream=0a1b2c3d seq=2 keyframe (resize) out +90ms after it was written',
            '[typing] stream=0a1b2c3d seq=3 first output out +12ms after it was written',
            'an unrelated daemon line waited 7ms',
        ]
        self.assertEqual(parse_typing_trace(lines), {'laneWaitMs': [3, 0], 'firstOutputMs': [41, 12]})


class JoinsTest(unittest.TestCase):
    def test_distribution_is_nearest_rank(self):
        self.assertEqual(distribution(list(range(100, 0, -1))),
                         {'count': 100, 'p50': 50, 'p95': 95, 'p99': 99, 'max': 100})
        self.assertEqual(distribution([]), {'count': 0})

    def test_native_stage_joins_by_order(self):
        self.assertEqual(native_stage([100, 200, 300], [150, 260, 390]), [50, 60, 90])
        with self.assertRaisesRegex(RuntimeError, 'key counts differ'):
            native_stage([100, 200], [150])

    def test_key_to_raster_uses_the_first_change_then_the_next_frame(self):
        keys = [1000, 2000, 9000]
        # The change at 900 came before the first key; the key at 9000 changed nothing.
        changes = [(900, 1), (1500, 3), (1600, 4), (2400, 5)]
        frames = [frame(1, 1, 1, 6, 3100), frame(1, 1, 1, 4, 2000), frame(1, 1, 1, 5, 2600)]
        self.assertEqual(key_to_raster(keys, changes, frames), {'values': [1000, 1100], 'unmatched': 1})

    def test_a_change_with_no_later_frame_is_unmatched(self):
        self.assertEqual(key_to_raster([1000], [(1500, 7)], [frame(1, 1, 1, 7, 1200)]),
                         {'values': [], 'unmatched': 1})

    def test_a_change_whose_frame_is_missing_is_unmatched_not_given_a_later_frame(self):
        # The change after frame 3 began is drawn by frame 4; with no timing for 4, frame 5 is not its raster.
        self.assertEqual(key_to_raster([1000], [(1500, 3)], [frame(1, 1, 1, 5, 2600)]),
                         {'values': [], 'unmatched': 1})

    def test_typing_with_too_few_rasters_is_rejected(self):
        check_typing({'values': [1] * 95, 'unmatched': 5}, 100)
        with self.assertRaisesRegex(RuntimeError, 'too few keys reached a raster'):
            check_typing({'values': [1] * 94, 'unmatched': 6}, 100)

    def test_slow_frames_name_the_panes_that_changed_before_them(self):
        frames = [
            frame(2000, 3000, 6000, 10, 1000),     # fast, in the window
            frame(9000, 3000, 14000, 11, 1100),    # over 8.3 ms by its build
            frame(2000, 17000, 21000, 12, 1200),   # over both budgets by its raster
            frame(30000, 30000, 70000, 13, 5000),  # outside every window
        ]
        changes = {
            '0': [(950, 9), (1050, 10)],  # drawn by frames 10 and 11
            '4': [(1150, 11)],            # drawn by frame 12
            '7': [(1000, 12)],            # drawn by frame 13, outside
        }
        self.assertEqual(scroll_frames(frames, [(900, 1300)], changes), {
            'count': 3, 'p50': 14000, 'p95': 21000, 'p99': 21000, 'max': 21000,
            'over8': 2, 'over16': 1, 'slowFramePanes': {'0': 1, '4': 1},
            'values': [6000, 14000, 21000],
        })


def probe_end(cpu, p99, maximum, utilization):
    """The daemon core probe's /end reply (cli/e2e/harness/corePerf.cjs)."""
    return {
        'pid': 41, 'label': 'typing', 'startUs': 1, 'endUs': 10_000_001, 'durationSeconds': 10.0,
        'cpu': {'userUs': 1, 'systemUs': 1, 'percent': cpu},
        'memory': {'start': {'rss': 1}, 'end': {'rss': 2}, 'rssMin': 90_000_000, 'rssMax': 120_000_000,
                   'rssMean': 100_000_000, 'samples': 11},
        'eventLoop': {'utilization': utilization, 'delaySamples': 900, 'meanMs': 10.4, 'p50Ms': 10.1,
                      'p95Ms': 11.0, 'p99Ms': p99, 'maxMs': maximum},
    }


class DaemonTest(unittest.TestCase):
    def test_core_phase_keeps_cpu_loop_delay_and_utilization(self):
        self.assertEqual(core_phase(probe_end(23.5, 14.2, 31.0, 0.21)), {
            'seconds': 10.0, 'cpuPercent': 23.5, 'loopUtilization': 0.21, 'loopDelaySamples': 900,
            'loopMeanMs': 10.4, 'loopP50Ms': 10.1, 'loopP95Ms': 11.0, 'loopP99Ms': 14.2, 'loopMaxMs': 31.0,
            'rssMaxBytes': 120_000_000,
        })

    def test_a_probe_reply_without_its_numbers_fails_by_name(self):
        reply = probe_end(1, 1, 1, 0.1)
        del reply['eventLoop']
        with self.assertRaisesRegex(RuntimeError, 'the daemon core probe answered without eventLoop'):
            core_phase(reply)

    def test_forwarded_bytes_split_the_visible_tab_from_the_hidden_ones(self):
        # Panes 1-3 (indices 0-2) are the visible tab; 3 and 4 are hidden.
        self.assertEqual(forwarded_bytes({0: 6000, 1: 2000, 2: 0, 3: 1500, 4: 500}, visible=3, seconds=2.0), {
            'seconds': 2.0, 'panes': 5, 'bytes': 10000, 'bytesPerSecond': 5000.0,
            'visibleBytes': 8000, 'hiddenBytes': 2000,
            'visibleBytesPerSecond': 4000.0, 'hiddenBytesPerSecond': 1000.0,
        })


def run(label, variant, success=True, scale=1):
    result = {'label': label, 'variant': variant, 'success': success, 'typed': 2}
    if not success:
        return {**result, 'error': 'too few keys reached a raster'}
    return {
        **result,
        'terminalLines': parse_terminal_lines(
            [f'{STAMP}DEBUG terminal {line}' for line in GOLDEN.read_text().splitlines()]),
        'typingTrace': {'laneWaitMs': [1 * scale], 'firstOutputMs': [40 * scale]},
        'nativeUs': [500 * scale, 700 * scale],
        'keyToRaster': {'values': [20000 * scale, 30000 * scale], 'unmatched': 0},
        'scrollFrames': {'over8': 1, 'over16': 0, 'slowFramePanes': {'2': 1},
                         'values': [6000 * scale, 9000 * scale]},
        'corePerf': {'typing': core_phase(probe_end(20 * scale, 12.5 * scale, 30 * scale, 0.2 * scale)),
                     'scroll': core_phase(probe_end(40 * scale, 15 * scale, 50 * scale, 0.4 * scale))},
        'forwardedBytes': {
            'typing': forwarded_bytes({0: 30_000 * scale, 1: 10_000 * scale, 2: 2000}, visible=2, seconds=10.0),
            'scroll': forwarded_bytes({0: 90_000 * scale, 1: 10_000 * scale, 2: 2000}, visible=2, seconds=20.0)},
    }


class PoolTest(unittest.TestCase):
    def test_pool_keeps_every_run_and_orders_by_label(self):
        runs = [run('replay-1', 'replay'), run('claude-2', 'claude', success=False),
                run('claude-1', 'claude', scale=2), run('claude-3', 'claude')]
        pooled = pool(runs)
        self.assertEqual([r['label'] for r in pooled['runs']], ['claude-1', 'claude-2', 'claude-3', 'replay-1'])
        self.assertEqual(list(pooled['variants']), ['claude', 'replay'])
        claude = pooled['variants']['claude']
        self.assertEqual((claude['runs'], claude['failed']), (3, 1))
        self.assertEqual(claude['nativeUs'], {'count': 4, 'p50': 700, 'p95': 1400, 'p99': 1400, 'max': 1400})
        self.assertEqual(claude['keyToRasterUs']['count'], 4)
        self.assertEqual(claude['unmatched'], 0)
        self.assertEqual(claude['firstOutputMs'], {'count': 2, 'p50': 40, 'p95': 80, 'p99': 80, 'max': 80})
        self.assertEqual(claude['scrollFrameUs']['max'], 18000)
        self.assertEqual((claude['over8'], claude['over16'], claude['slowFramePanes']), (2, 0, {'2': 2}))
        # The daemon's numbers are one per run and drive, pooled across the successful runs only.
        typing, scroll = claude['daemon']['typing'], claude['daemon']['scroll']
        self.assertEqual(typing['cpuPercent'], {'count': 2, 'p50': 20, 'p95': 40, 'p99': 40, 'max': 40})
        self.assertEqual(typing['loopP99Ms'], {'count': 2, 'p50': 12.5, 'p95': 25.0, 'p99': 25.0, 'max': 25.0})
        self.assertEqual(scroll['loopMaxMs']['max'], 100)
        self.assertEqual(scroll['loopUtilization']['p50'], 0.4)
        self.assertEqual(typing['bytesPerSecond'], {'count': 2, 'p50': 4200.0, 'p95': 8200.0, 'p99': 8200.0,
                                                    'max': 8200.0})
        self.assertEqual(scroll['visibleBytesPerSecond']['max'], 10000.0)
        self.assertEqual(scroll['hiddenBytesPerSecond']['max'], 100.0)

    def test_markdown_has_a_row_per_run_and_variant(self):
        text = markdown(pool([run('replay-1', 'replay'), run('claude-2', 'claude', success=False)]))
        self.assertIn('| replay-1 | replay | 2 | 1 | 0.2 / 1.0 / 1.0 | 4.0 / 10.0 / 10.0 |', text)
        self.assertIn('| claude-2 | claude | failed: too few keys reached a raster |', text)
        self.assertIn('| replay | 1 | 0 | 0.5 / 0.7 / 0.7 | 20.0 / 30.0 / 30.0 | 0 |', text)
        self.assertIn('| replay | 2 | 6.0 / 9.0 / 9.0 / 9.0 | 1 | 0 | 2: 1 |', text)
        # The daemon core beside the Desktop's UI thread, per run and drive: stage e for typing, frames
        # for scrolling. kB/s is the PTY output the daemon read: all (visible tab / hidden tabs).
        self.assertIn('| replay-1 | replay | typing | 20.0 | 10.1 / 11.0 / 12.5 / 30.0 | 0.20 | 4.2 (4.0 / 0.2) | '
                      'raster (e) 6.5 / 9.6 / 9.6 |', text)
        self.assertIn('| replay-1 | replay | scroll | 40.0 | 10.1 / 11.0 / 15.0 / 50.0 | 0.40 | 5.1 (5.0 / 0.1) | '
                      'frame 12.0 / 22.0 / 22.0 |', text)

    def test_runs_on_main_displays_of_different_rates_are_not_pooled(self):
        def on(hz, label, success=True):
            return {**run(label, 'claude', success=success), 'displays': [
                {'main': False, 'builtIn': True, 'resolution': '1728 x 1117 @ 120.00Hz'},
                {'main': True, 'builtIn': False, 'resolution': f'3840 x 2160 @ {hz}Hz'}]}
        pooled = pool([on('60.00', 'claude-1'), on('60.00', 'claude-2'), on('120.00', 'claude-3', success=False)])
        self.assertEqual(pooled['variants']['claude']['runs'], 3)
        with self.assertRaisesRegex(ValueError, 'claude pools runs on main displays at 60, 120 Hz'):
            pool([on('60.00', 'claude-1'), on('120.00', 'claude-2')])

    def test_a_run_before_the_daemon_numbers_shows_none(self):
        old = run('replay-1', 'replay')
        del old['corePerf'], old['forwardedBytes']
        pooled = pool([old])
        self.assertEqual(pooled['variants']['replay']['daemon']['typing']['cpuPercent'], {'count': 0})
        self.assertIn('| replay-1 | replay | typing | - | - | - | - | raster (e) 6.5 / 9.6 / 9.6 |', markdown(pooled))


if __name__ == '__main__':
    unittest.main()
