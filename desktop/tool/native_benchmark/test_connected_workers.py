"""The rig's deterministic panes, each run in a real PTY under a fresh run root.

Set HARNESS_BENCH_NODE to a pinned node, or let this test resolve node on PATH.
"""
import base64
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
import termios
import time
import unittest
import uuid

from connected_run import rpc

HERE = Path(__file__).resolve().parent
NODE = os.environ.get('HARNESS_BENCH_NODE') or shutil.which('node')
ROWS, COLS = 24, 80


def tty(data):
    """Bytes as compared: node's raw mode keeps ONLCR, and the macOS PTY can repeat its CR when the
    queue fills mid-line, so CRs before an LF are dropped on both sides."""
    return re.sub(rb'\r*\n', b'\n', data)


class Worker:
    """One worker process on the slave side of a PTY; the test reads the master side."""

    def __init__(self, script, *args):
        self.root = Path('/private/tmp') / ('harness-connected-workers-' + uuid.uuid4().hex)
        (self.root / 'home').mkdir(parents=True)
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, 0, 0))
        env = {'PATH': '/usr/bin:/bin', 'HOME': str(self.root / 'home'),
               'HARNESS_CONNECTED_ROOT': str(self.root)}
        self.process = subprocess.Popen([NODE, str(HERE / script), *map(str, args)], env=env, cwd=self.root,
                                        stdin=slave, stdout=slave, stderr=slave, close_fds=True)
        os.close(slave)
        self.output = bytearray()

    def read_until(self, done, timeout=10):
        """Read until done(output) holds; fail by name at the deadline."""
        deadline = time.monotonic() + timeout
        while not done(tty(self.output)):
            left = deadline - time.monotonic()
            if left <= 0:
                raise AssertionError(f'Worker output did not arrive in {timeout} s: {bytes(self.output[-400:])!r}')
            self.read_for(min(left, 0.1))
        return tty(self.output)

    def read_for(self, seconds):
        """Collect output for a measured window (the window is what the test counts in)."""
        deadline = time.monotonic() + seconds
        while (left := deadline - time.monotonic()) > 0:
            if select.select([self.master], [], [], left)[0]:
                try:
                    self.output += os.read(self.master, 65536)
                except OSError:
                    break
        return tty(self.output)

    def take(self):
        """Return and forget the output read so far."""
        value = tty(self.output)
        self.output.clear()
        return value

    def rpc(self, command):
        return rpc(self.root / f'worker-{self.index}.sock', command)

    def type(self, text):
        os.write(self.master, text.encode())

    def close(self):
        self.process.kill()
        self.process.wait(5)
        os.close(self.master)
        root = self.root
        assert str(root).startswith('/private/tmp/harness-connected-workers-')
        shutil.rmtree(root)


def connected_worker(test, index=3):
    worker = Worker('connected_worker.mjs', index)
    worker.index = index
    test.addCleanup(worker.close)
    worker.read_until(lambda out: tty(f'RESOURCE {index} READY\r\n'.encode()) in out)
    for _ in range(50):
        if (worker.root / f'worker-{index}.sock').exists():
            break
        worker.read_for(0.1)
    return worker


@unittest.skipUnless(NODE, 'node is not on PATH and HARNESS_BENCH_NODE is unset')
class ConnectedWorkerModesTest(unittest.TestCase):
    def test_existing_modes_write_the_same_bytes(self):
        worker = connected_worker(self)
        self.assertEqual(worker.take(), tty(''.join(
            f'{row}  resource fixture 3 retained terminal output\r\n' for row in range(1000)).encode()
            + b'RESOURCE 3 READY\r\n'))
        self.assertEqual(worker.rpc({'mode': 'idle-hidden'})['mode'], 'idle-hidden')
        self.assertEqual(worker.read_until(lambda out: len(out) >= 6), b'\x1b[?25l')
        worker.take()
        worker.rpc({'mode': 'idle-visible'})
        self.assertEqual(worker.read_until(lambda out: len(out) >= 6), b'\x1b[?25h')
        worker.take()
        worker.rpc({'mode': 'active'})
        frame = tty(b'\x1b[H' + ''.join(
            f'\x1b[{36 if row % 2 else 32}mRESOURCE 3 FRAME 1 ROW {row}  deterministic output\x1b[0m\x1b[K\r\n'
            for row in range(8)).encode())
        self.assertEqual(worker.read_until(lambda out: len(out) >= 6 + len(frame))[:6 + len(frame)],
                         b'\x1b[?25l' + frame)
        worker.take()
        worker.type('ab')
        self.assertIn(b'ab', worker.read_until(lambda out: b'ab' in out))

    def test_prompt_mode_shows_a_prompt_and_echoes(self):
        worker = connected_worker(self)
        worker.take()
        self.assertEqual(worker.rpc({'mode': 'prompt'})['mode'], 'prompt')
        self.assertEqual(worker.read_until(lambda out: out.endswith(b'$ ')), tty(b'\x1b[?25h\r\n$ '))
        worker.take()
        worker.type('hello')
        self.assertEqual(worker.read_until(lambda out: len(out) >= 5), b'hello')

    def test_agent_mode_redraws_at_ten_hertz_and_bursts_two_hundred_lines(self):
        worker = connected_worker(self)
        worker.take()
        self.assertEqual(worker.rpc({'mode': 'agent'})['mode'], 'agent')
        out = worker.read_for(5.5)
        # Each redraw saves the cursor, draws the bottom two rows and restores it.
        spinner = f'\x1b7\x1b[{ROWS - 1};1H'.encode()
        self.assertGreaterEqual(out.count(spinner), 45)
        self.assertEqual(out.count(spinner), out.count(b'\x1b8'))
        self.assertIn(f'\x1b[{ROWS};1H'.encode(), out)
        lines = re.findall(rb'AGENT 3 BURST \d+ LINE \d+  numbered agent output', out)
        self.assertEqual(lines, [f'AGENT 3 BURST 1 LINE {n}  numbered agent output'.encode()
                                 for n in range(1, 201)])
        state = worker.rpc({})
        self.assertEqual(state['bursts'], 1)
        self.assertGreaterEqual(state['ticks'], 45)

    def test_an_unknown_mode_is_refused(self):
        worker = connected_worker(self)
        with self.assertRaisesRegex(RuntimeError, 'AssertionError'):
            worker.rpc({'mode': 'busy'})


@unittest.skipUnless(NODE, 'node is not on PATH and HARNESS_BENCH_NODE is unset')
class ClaudeReplayWorkerTest(unittest.TestCase):
    def test_replay_writes_the_recorded_redraw_for_each_key(self):
        key0 = [b'\x1b[20;1H\x1b[2K> ', b'\x1b[22;1H\x1b[2K  ? for shortcuts']
        key1 = [b'\x1b[20;3Ha', b'\x1b[22;1H\x1b[2K  esc to clear']
        fixture_dir = Path('/private/tmp') / ('harness-connected-workers-fixture-' + uuid.uuid4().hex)
        fixture_dir.mkdir()
        self.addCleanup(lambda: shutil.rmtree(fixture_dir) if str(fixture_dir).startswith(
            '/private/tmp/harness-connected-workers-fixture-') else None)
        fixture = fixture_dir / 'redraw.json'
        fixture.write_text(json.dumps({'schema': 1, 'claudeVersion': '0.0.0', 'cols': COLS, 'rows': ROWS, 'keys': [
            {'chunks': [base64.b64encode(chunk).decode() for chunk in chunks]} for chunks in [key0, key1]]}))

        worker = Worker('claude_replay_worker.mjs', 5, fixture, 300)
        worker.index = 5
        self.addCleanup(worker.close)
        ready = tty(b'RESOURCE 5 READY\r\n')
        out = worker.read_until(lambda out: ready in out)
        transcript, rest = out.split(tty(b''.join(key0)), 1)
        self.assertEqual(rest, ready)
        lines = transcript.split(tty(b'\r\n'))
        self.assertEqual((len(lines), lines[-1]), (301, b''))
        self.assertTrue(all(line for line in lines[:-1]))
        worker.take()

        for expected in [key1, key0, key1]:
            worker.type('x')
            want = tty(b''.join(expected))
            self.assertEqual(worker.read_until(lambda out: len(out) >= len(want)), want)
            worker.take()
        # Two keys in one read are two keys: one redraw each.
        worker.type('y z')
        want = tty(b''.join(key0 + key1 + key0))
        self.assertEqual(worker.read_until(lambda out: len(out) >= len(want)), want)
        worker.take()
        state = worker.rpc({})
        self.assertEqual({k: state[k] for k in ['index', 'keys']}, {'index': 5, 'keys': 6})
        self.assertEqual(state['pid'], worker.process.pid)
        self.assertGreater(state['bytes'], len(transcript))

        # The same transcript for the same arguments: runs compare.
        again = Worker('claude_replay_worker.mjs', 5, fixture, 300)
        self.addCleanup(again.close)
        self.assertEqual(again.read_until(lambda out: ready in out), out)


if __name__ == '__main__':
    unittest.main()
