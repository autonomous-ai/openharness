"""Exercise fixture ownership and cleanup without touching installed sessions.

Build cli/dist/cli.js first. Set HARNESS_BENCH_NODE and HARNESS_BENCH_TMUX to
absolute pinned executables, or let this test resolve node/tmux on PATH.
Failed and successful run receipts are retained in /private/tmp.
"""
import http.client
import json
import os
import pwd
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import uuid

import connected_run


class UnixHTTPConnection(http.client.HTTPConnection):
    """HTTP over the daemon's Unix socket, as the stack and the Desktop app reach it."""
    def __init__(self, path):
        super().__init__('localhost', timeout=5)
        self.unix_path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.unix_path)


class ConnectedRunnerPreflightTests(unittest.TestCase):
    def test_locked_desktop_never_starts_the_stack_and_retains_rejection(self):
        root = Path('/private/tmp') / ('harness-connected-locked-' + uuid.uuid4().hex)
        args = SimpleNamespace(
            root=root, app=Path('/private/tmp/harness-native-benchmark-not-built/Fixture.app'),
            node=Path('/usr/bin/false'), tmux=Path('/usr/bin/false'),
            sampler=Path(connected_run.__file__), terminals=1, per_tab=1, bundle=None, label='locked-preflight',
        )
        with patch.object(connected_run, 'validate_benchmark_bundle'), \
                patch.object(connected_run, 'console_session_state', return_value={'screenLocked': True}), \
                patch.object(connected_run.subprocess, 'Popen') as spawn:
            with self.assertRaisesRegex(RuntimeError, 'Unlock the desktop'):
                connected_run.run(args)
            spawn.assert_not_called()
        self.assertFalse(root.exists())
        receipt = json.loads(root.with_name(root.name + '.preflight.json').read_text())
        self.assertFalse(receipt['success'])
        self.assertTrue(receipt['consoleSession']['screenLocked'])
        self.assertEqual(receipt['phases'], [])

    def test_missing_sampler_never_starts_the_stack(self):
        root = Path('/private/tmp') / ('harness-connected-preflight-' + uuid.uuid4().hex)
        args = SimpleNamespace(
            root=root, app=Path('/private/tmp/harness-native-benchmark-not-built/Fixture.app'),
            node=Path('/usr/bin/false'), tmux=Path('/usr/bin/false'),
            sampler=root / 'missing-sampler', terminals=1, per_tab=1, bundle=None, label='preflight',
        )
        with patch.object(connected_run, 'validate_benchmark_bundle'), \
                patch.object(connected_run.subprocess, 'Popen') as spawn:
            with self.assertRaises(FileNotFoundError):
                connected_run.run(args)
            spawn.assert_not_called()
        self.assertFalse(root.exists())


@unittest.skipUnless(sys.platform == 'darwin', 'macOS fixture isolation')
class ConnectedStackTests(unittest.TestCase):
    def setUp(self):
        self.root = Path('/private/tmp') / ('harness-connected-lifecycle-' + uuid.uuid4().hex)
        self.command = [
            os.environ.get('HARNESS_BENCH_NODE') or shutil.which('node'),
            str(Path(__file__).with_name('connected_stack.mjs')),
            '--root=' + str(self.root),
            '--tmux=' + str(Path(os.environ.get('HARNESS_BENCH_TMUX') or shutil.which('tmux')).resolve()),
            '--terminals=1',
        ]

    def start(self):
        env = dict(os.environ, HARNESS_FIXTURE_SECRET_SENTINEL='not-a-real-secret',
                   CODEX_HOME='/private/tmp/not-the-fixture-profile')
        child = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True, env=env)
        self.addCleanup(self.stop, child)
        return child

    @staticmethod
    def stop(child):
        if child.poll() is None:
            if not child.stdin.closed:
                child.stdin.close()
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                child.terminate()
                child.wait(timeout=15)
        for pipe in [child.stdin, child.stdout, child.stderr]:
            if not pipe.closed:
                pipe.close()

    def wait_for(self, name, child):
        path = self.root / name
        deadline = time.monotonic() + 45
        while not path.exists():
            if child.poll() is not None:
                self.fail(f'Fixture exited before {name}: {child.stderr.read()}')
            self.assertLess(time.monotonic(), deadline, f'Waiting for {name}')
            time.sleep(0.05)
        return path

    def assert_stopped(self, child, had_daemon=False):
        child.wait(timeout=15)
        errors = child.stderr.read()
        self.assertEqual(child.returncode, 0, errors)
        cleanup = json.loads((self.root / 'cleanup.json').read_text())
        self.assertTrue(cleanup['success'], cleanup)
        self.assertEqual(cleanup['errors'], [])
        if had_daemon:
            self.assertEqual(cleanup['daemonExit'], 0)
        with socket.socket(socket.AF_UNIX) as probe:
            with self.assertRaises((FileNotFoundError, ConnectionRefusedError)):
                probe.connect(str(self.root / 'tmux.sock'))

    def test_eof_during_startup_cleans_up_pending_tmux_creation(self):
        child = self.start()
        child.stdin.close()
        self.assert_stopped(child)

    def test_eof_after_ready_stops_only_the_private_stack(self):
        child = self.start()
        stack = json.loads(self.wait_for('stack.json', child).read_text())
        self.assertEqual(len(stack['agents']), 1)
        env = json.loads((self.root / 'environment.json').read_text())
        # The stack reached its daemon over the private socket, which needs no credential, and that
        # socket is served by the computer it named and the process it started.
        self.assertEqual(stack['socket'], str(self.root / 'data' / f'daemon-{stack["port"]}.sock'))
        status_request = UnixHTTPConnection(stack['socket'])
        self.addCleanup(status_request.close)
        status_request.request('GET', '/api/status')
        status = json.loads(status_request.getresponse().read())
        self.assertEqual(status['machineId'], env['ADAPTER_COMPUTER_ID'])
        self.assertEqual(status['corePid'], stack['daemonPid'])
        self.assertNotIn('HARNESS_FIXTURE_SECRET_SENTINEL', env)
        self.assertEqual(env['HOME'], str(self.root / 'home'))
        self.assertEqual(env['CODEX_HOME'], str(self.root / 'home' / '.codex'))
        # The engines' homes are the helper's: Claude's sessions are where its home keeps them.
        projects = str(self.root / 'home' / '.claude' / 'projects')
        self.assertEqual(env.get('CLAUDE_PROJECTS_DIR', projects), projects)
        self.assertEqual(env['TMUX'].split(',')[0], str(self.root / 'tmux.sock'))
        # The tmux wrapper, then the stubs that keep the daemon off the developer's own gh, Keychain,
        # sudo, lsof and Orca, then the root's links to its tools: never the developer's PATH.
        self.assertTrue(env['PATH'].startswith(f'{self.root}/bin:{self.root}/stubs:{self.root}/tools:'),
                        env['PATH'])
        self.assertTrue(env['HARNESS_ORCA_APP_BIN'].startswith(f'{self.root}/'), env['HARNESS_ORCA_APP_BIN'])
        child.stdin.close()
        self.assert_stopped(child, had_daemon=True)

    def test_pane_login_shell_keeps_the_stack_path(self):
        # A terminal pane is a login zsh, and macOS's /etc/zprofile runs path_helper, which puts
        # /etc/paths (/usr/local/bin first) and /etc/paths.d ahead of the PATH the pane was handed: a
        # tile found the developer's real engines by name. The home's .zshenv and .zprofile give it
        # back (cli/src/testing/daemonStubs.ts).
        child = self.start()
        stack = json.loads(self.wait_for('stack.json', child).read_text())
        self.assertEqual(len(stack['agents']), 1)
        tmux = [self.command[3].removeprefix('--tmux='), '-S', str(self.root / 'tmux.sock')]
        panes = [line.split() for line in subprocess.run(
            [*tmux, 'list-panes', '-a', '-F', '#{session_name} #{pane_id} #{pane_pid}'],
            capture_output=True, text=True, timeout=10, check=True).stdout.splitlines()]
        agent = [pane for pane in panes if pane[0] != 'fixture-keeper']
        self.assertEqual(len(agent), 1, panes)
        _, pane, pid = agent[0]
        deadline = time.monotonic() + 15
        # The pane's launch script hands it to the shell by exec: the same pid, a login zsh once it has.
        while subprocess.run(['/bin/ps', '-o', 'args=', '-p', pid], capture_output=True, text=True,
                             timeout=10).stdout.strip() != '/bin/zsh -l':
            self.assertLess(time.monotonic(), deadline, 'The terminal pane never became a login zsh')
            time.sleep(0.1)
        written = self.root / 'pane-path'
        subprocess.run([*tmux, 'send-keys', '-t', pane, f"printf '%s' \"$PATH\" > {written}", 'Enter'],
                       timeout=10, check=True)
        deadline = time.monotonic() + 15
        while not written.exists() or not written.read_text():
            self.assertLess(time.monotonic(), deadline, "Waiting for the pane's PATH")
            time.sleep(0.1)
        path = written.read_text().split(':')
        self.assertTrue(path[0].startswith(f'{self.root}/'), path)
        for entry in path:
            self.assertTrue(entry.startswith(f'{self.root}/')
                            or entry in ('/usr/bin', '/bin', '/usr/sbin', '/sbin'), path)
        self.assertNotIn('/usr/local/bin', path)
        self.assertNotIn('/opt/homebrew/bin', path)
        child.stdin.close()
        self.assert_stopped(child, had_daemon=True)

    def test_typing_trace_reaches_the_daemon_env_only_when_asked(self):
        plain = self.start()
        stack = json.loads(self.wait_for('stack.json', plain).read_text())
        self.assertNotIn('TYPING_TRACE', json.loads((self.root / 'environment.json').read_text()))
        self.assertFalse(stack['typingTrace'])
        plain.stdin.close()
        self.assert_stopped(plain, had_daemon=True)
        self.root = self.root.with_name(self.root.name[:-8] + 'traced00')
        self.command[2] = '--root=' + str(self.root)
        self.command.append('--typing-trace=1')
        traced = self.start()
        stack = json.loads(self.wait_for('stack.json', traced).read_text())
        self.assertEqual(json.loads((self.root / 'environment.json').read_text())['TYPING_TRACE'], 'true')
        self.assertTrue(stack['typingTrace'])
        traced.stdin.close()
        self.assert_stopped(traced, had_daemon=True)

    def test_the_core_probe_answers_inside_the_sandbox_only_when_asked(self):
        plain = self.start()
        stack = json.loads(self.wait_for('stack.json', plain).read_text())
        self.assertIsNone(stack['corePerf'])
        plain.stdin.close()
        self.assert_stopped(plain, had_daemon=True)
        self.root = self.root.with_name(self.root.name[:-8] + 'probed00')
        self.command[2] = '--root=' + str(self.root)
        self.command.append('--core-perf=1')
        probed = self.start()
        stack = json.loads(self.wait_for('stack.json', probed).read_text())
        perf = stack['corePerf']
        # The probe's settings reach the core alone: never the app's or a pane's environment.
        env = json.loads((self.root / 'environment.json').read_text())
        for name in ('NODE_OPTIONS', 'HARNESS_E2E_PERF_DIR', 'HARNESS_E2E_PERF_TOKEN'):
            self.assertNotIn(name, env)
        self.assertNotIn(perf['token'], probed.stdout.readline())
        from connected_interaction import core_probe
        started = core_probe(perf, 'start', 'typing')
        self.assertEqual((started['pid'], started['label']), (stack['corePid'], 'typing'))
        ended = core_probe(perf, 'end', 'typing')
        self.assertEqual(ended['pid'], stack['corePid'])
        self.assertGreaterEqual(ended['cpu']['percent'], 0)
        self.assertGreater(ended['eventLoop']['delaySamples'], -1)
        self.assertIn('p99Ms', ended['eventLoop'])
        with self.assertRaisesRegex(RuntimeError, 'refused start scroll: HTTP 403'):
            core_probe({**perf, 'token': 'not-the-token'}, 'start', 'scroll')
        probed.stdin.close()
        self.assert_stopped(probed, had_daemon=True)

    def test_the_policy_keeps_claude_code_off_the_persons_own_claude_and_keychain(self):
        # A pane runs Claude Code under this policy, and a sandbox cannot be nested inside it, so the
        # stack's own carries claude_pty.py's rules. Checked without reading the person's ~/.claude.
        child = self.start()
        self.wait_for('stack.json', child)
        policy = (self.root / 'isolation.sb').read_text()
        home = pwd.getpwuid(os.getuid()).pw_dir
        self.assertIn(f'(deny file-read* file-write* (subpath {json.dumps(home + "/.claude")}) '
                      f'(literal {json.dumps(home + "/.claude.json")}))', policy)
        refused = subprocess.run(['/usr/bin/sandbox-exec', '-f', str(self.root / 'isolation.sb'),
                                  '/usr/bin/security', 'help'], capture_output=True, text=True, timeout=10)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('Operation not permitted', refused.stderr)
        child.stdin.close()
        self.assert_stopped(child, had_daemon=True)

    def test_sigterm_during_daemon_startup_cleans_up(self):
        child = self.start()
        self.wait_for('daemon.log', child)
        child.terminate()
        self.assert_stopped(child)

    def test_a_root_too_long_for_the_daemon_socket_is_refused(self):
        # The daemon opens no socket path over 96 bytes (macOS's 104, less its staging suffix).
        self.root = self.root.with_name(self.root.name + uuid.uuid4().hex)
        self.command[2] = '--root=' + str(self.root)
        child = self.start()
        child.stdin.close()
        child.wait(timeout=5)
        self.assertNotEqual(child.returncode, 0)
        self.assertIn('socket path', child.stderr.read())
        self.assertFalse(self.root.exists())

    def test_existing_root_is_refused_and_preserved(self):
        self.root.mkdir(mode=0o700)
        sentinel = self.root / 'preserve-me'
        sentinel.write_text('existing evidence')
        child = self.start()
        child.stdin.close()
        child.wait(timeout=5)
        self.assertNotEqual(child.returncode, 0)
        self.assertEqual(sentinel.read_text(), 'existing evidence')
        self.assertFalse((self.root / 'tmux.sock').exists())
        self.assertFalse((self.root / 'daemon.log').exists())

    def test_cut_down_status_fails_at_once(self):
        # A daemon that gives only its public status (`credentialRequired`) is never waited out: the
        # fixture fails well inside its 30-second wait, naming the reason. The stand-in bundle serves
        # that answer on the daemon's socket.
        folder = Path(tempfile.mkdtemp(prefix='harness-cut-down-', dir='/private/tmp'))
        self.addCleanup(shutil.rmtree, folder)
        bundle = folder / 'daemon.mjs'
        bundle.write_text(
            "import { createServer } from 'node:http'\n"
            "createServer((_, response) => response.end('{\"credentialRequired\":true}'))\n"
            "  .listen(`${process.env.ADAPTER_DATA_DIR}/daemon-${process.env.PORT}.sock`)\n")
        self.command.append('--bundle=' + str(bundle))
        child = self.start()
        child.wait(timeout=15)
        self.assertNotEqual(child.returncode, 0)
        self.assertIn('gave only its public status', child.stderr.read())


if __name__ == '__main__':
    unittest.main()
