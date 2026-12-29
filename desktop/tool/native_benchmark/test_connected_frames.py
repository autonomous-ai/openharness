"""Frame-time summaries and the panes-per-tab option of the connected run."""
import contextlib
import io
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

from connected_run import frame_summary, parse_args, read_json_when_written, validate_frames

REQUIRED = ['--app', '/a', '--root', '/r', '--node', '/n', '--tmux', '/t',
            '--sampler', '/s', '--label', 'x']


class ReadJsonWhenWrittenTest(unittest.TestCase):
    def test_a_file_seen_before_its_writer_finished_is_read_once_whole(self):
        # The app creates app-ready.json, then writes it: reading at creation saw an empty file (#5138, desk-off-2b).
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'app-ready.json'
            path.write_text('')
            writer = threading.Timer(0.3, lambda: path.write_text('{"pid": 7}'))
            writer.start()
            self.addCleanup(writer.cancel)
            process = subprocess.Popen(['/bin/sleep', '30'])
            self.addCleanup(process.wait)
            self.addCleanup(process.kill)
            self.assertEqual(read_json_when_written(path, process, seconds=5), {'pid': 7})

    def test_a_file_never_completed_times_out_by_name(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'app-ready.json'
            path.write_text('{"pid":')
            process = subprocess.Popen(['/bin/sleep', '30'])
            self.addCleanup(process.wait)
            self.addCleanup(process.kill)
            with self.assertRaisesRegex(RuntimeError, 'Timed out waiting for app-ready.json'):
                read_json_when_written(path, process, seconds=0.5)


class FrameSummaryTest(unittest.TestCase):
    def test_nearest_rank_percentiles_in_milliseconds(self):
        # Build 1..100 ms, raster 2x build, total 3x build, in descending order.
        frames = [[ms * 1000, ms * 2000, ms * 3000] for ms in range(100, 0, -1)]
        self.assertEqual(frame_summary(frames), {
            'count': 100,
            'buildMs': {'p50': 50.0, 'p95': 95.0, 'p99': 99.0},
            'rasterMs': {'p50': 100.0, 'p95': 190.0, 'p99': 198.0},
            'totalMs': {'p50': 150.0, 'p95': 285.0, 'p99': 297.0},
        })

    def test_nearest_rank_rounds_up_on_a_short_list(self):
        frames = [[1500, 0, 0], [2500, 0, 0], [500, 0, 0]]
        self.assertEqual(frame_summary(frames)['buildMs'], {'p50': 1.5, 'p95': 2.5, 'p99': 2.5})

    def test_a_phase_with_no_frames_has_only_a_count(self):
        self.assertEqual(frame_summary([]), {'count': 0})


def snapshot(drawn, timings=()):
    """A fixture status reply: the framework's drawn-frame count and the frame timings reported so far."""
    return {'framework': {'drawnFrames': drawn}, 'frames': list(timings)}


class ValidateFramesTest(unittest.TestCase):
    def test_a_foreground_output_phase_that_drew_nothing_fails(self):
        # Seen on an idle, locked Mac: nine visible panes got output, drawnFrames stayed flat.
        with self.assertRaisesRegex(RuntimeError, 'foreground-active drew no frames'):
            validate_frames('foreground-active', snapshot(40), snapshot(40))

    def test_timings_reported_while_nothing_drew_do_not_count(self):
        # Flutter reports timings in batches up to ~1 s late: these are of frames drawn before the phase.
        with self.assertRaisesRegex(RuntimeError, 'foreground-active drew no frames'):
            validate_frames('foreground-active', snapshot(40),
                            snapshot(40, [[1000, 1000, 2000], [1000, 1000, 2000]]))

    def test_a_foreground_output_phase_that_drew_passes_before_its_timings_arrive(self):
        validate_frames('foreground-active', snapshot(40), snapshot(41))

    def test_idle_and_hidden_phases_may_draw_nothing(self):
        # An idle pane without a focused cursor has nothing to draw; a hidden app must not draw.
        for label in ['foreground-idle-visible', 'foreground-idle-hidden',
                      'background-idle-hidden', 'background-active']:
            with self.subTest(label=label):
                validate_frames(label, snapshot(40), snapshot(40))


class ParseArgsTest(unittest.TestCase):
    def test_panes_per_tab_defaults_to_four(self):
        self.assertEqual(parse_args(REQUIRED).per_tab, 4)
        self.assertEqual(parse_args(REQUIRED + ['--per-tab', '20']).per_tab, 20)

    def test_panes_per_tab_is_held_to_one_through_forty_eight(self):
        self.assertEqual(parse_args(REQUIRED + ['--per-tab', '1']).per_tab, 1)
        self.assertEqual(parse_args(REQUIRED + ['--per-tab', '48']).per_tab, 48)
        for value in ['0', '49']:
            with self.subTest(value=value), contextlib.redirect_stderr(io.StringIO()), \
                    self.assertRaises(SystemExit):
                parse_args(REQUIRED + ['--per-tab', value])


if __name__ == '__main__':
    unittest.main()
