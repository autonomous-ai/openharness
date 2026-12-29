"""Claude Code on a synthetic session in a raw PTY, isolated in a new /private/tmp root.

Run from desktop/: python3 -m unittest discover -s tool/native_benchmark -p 'test_claude_pty.py' -v
The Claude Code test needs macOS and the installed `claude` on PATH. It never reads or writes ~/.claude: HOME and
CLAUDE_CONFIG_DIR point inside the root, the sandbox refuses every write outside it and every non-loopback connection,
the API key is fake and Enter is never pressed.
"""
import base64
import getpass
import json
import os
from pathlib import Path
import pty
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid

import claude_pty
import claude_session

FIXTURE = Path(__file__).with_name('fixtures') / 'claude_keystroke_redraw.json'
UUID_PATTERN = re.compile(rb'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.IGNORECASE)


def new_root(name):
    return Path('/private/tmp') / f'harness-claude-pty-{name}-{uuid.uuid4().hex}'


def remove_root(root):
    # Only a root this test named, under the fixed prefix.
    assert str(root).startswith('/private/tmp/harness-claude-pty-') and root.parent == Path('/private/tmp')
    shutil.rmtree(root, ignore_errors=True)


class SyntheticSessionTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix='harness-claude-session-'))
        self.addCleanup(shutil.rmtree, self.folder, True)
        self.cwd = Path('/private/tmp/harness-claude-pty-example/work')

    def session_file(self, config_dir, session_id):
        return config_dir / 'projects' / claude_session.session_slug(self.cwd) / f'{session_id}.jsonl'

    def test_a_seeded_session_is_deterministic_and_about_the_asked_length(self):
        first, second, other = (self.folder / name for name in ('a', 'b', 'c'))
        first_id = claude_session.write_session(first, self.cwd, lines=1500, seed=7, version='2.1.341')
        second_id = claude_session.write_session(second, self.cwd, lines=1500, seed=7, version='2.1.341')
        other_id = claude_session.write_session(other, self.cwd, lines=1500, seed=8, version='2.1.341')
        self.assertEqual(first_id, second_id)
        self.assertNotEqual(first_id, other_id)
        body = self.session_file(first, first_id).read_bytes()
        self.assertEqual(body, self.session_file(second, second_id).read_bytes())
        self.assertNotEqual(body, self.session_file(other, other_id).read_bytes())
        texts = [message_text(json.loads(line)) for line in body.decode().splitlines()]
        self.assertEqual(sum(text.count('\n') + 1 for text in texts), 1500)
        self.assertTrue(texts[-1].endswith('SEED END 7'))
        self.assertTrue(all(len(line) <= 48 for text in texts for line in text.split('\n')))

    def test_every_session_line_is_json_with_a_parent_chain(self):
        session_id = claude_session.write_session(self.folder, self.cwd, lines=300, seed=3, version='2.1.341')
        self.assertEqual(claude_session.session_slug(self.cwd), '-private-tmp-harness-claude-pty-example-work')
        rows = [json.loads(line) for line in self.session_file(self.folder, session_id).read_text().splitlines()]
        self.assertGreater(len(rows), 2)
        parent = None
        for number, row in enumerate(rows):
            self.assertEqual(row['parentUuid'], parent)
            self.assertEqual(row['sessionId'], session_id)
            self.assertEqual(row['cwd'], str(self.cwd))
            self.assertEqual(row['type'], 'user' if number % 2 == 0 else 'assistant')
            self.assertEqual(row['message']['role'], row['type'])
            parent = row['uuid']
        self.assertEqual(rows[-1]['type'], 'assistant')

    def test_the_preset_trusts_only_the_run_folder(self):
        claude_session.preset_config(self.folder, self.cwd, claude_session.DUMMY_API_KEY)
        config = json.loads((self.folder / '.claude.json').read_text())
        self.assertTrue(config['hasCompletedOnboarding'])
        self.assertEqual(list(config['projects']), [str(self.cwd)])
        self.assertTrue(config['projects'][str(self.cwd)]['hasTrustDialogAccepted'])
        self.assertEqual(config['customApiKeyResponses']['approved'], [claude_session.DUMMY_API_KEY[-20:]])
        self.assertTrue(claude_session.DUMMY_API_KEY.startswith('sk-ant-'))
        self.assertIn('dummy', claude_session.DUMMY_API_KEY)

    def test_the_environment_stays_inside_the_root(self):
        root = Path('/private/tmp/harness-claude-pty-example')
        env = claude_session.claude_env(root)
        self.assertEqual(env['HOME'], str(root / 'home'))
        self.assertEqual(env['CLAUDE_CONFIG_DIR'], str(root / 'home/.claude'))
        self.assertEqual(env['TMPDIR'], str(root / 't'))
        self.assertEqual(env['ANTHROPIC_API_KEY'], claude_session.DUMMY_API_KEY)
        self.assertEqual(env['DISABLE_AUTOUPDATER'], '1')
        self.assertEqual(env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'], '1')
        self.assertEqual(env['TERM'], 'xterm-256color')

    def test_key_stream_is_letters_and_spaces_starting_with_a_letter(self):
        stream = claude_session.key_stream(320, seed=5)
        self.assertEqual(len(stream), 320)
        self.assertRegex(stream, r'\A[a-z][a-z ]*\Z')
        self.assertNotIn('  ', stream)
        self.assertEqual(stream, claude_session.key_stream(320, seed=5))
        self.assertNotEqual(stream, claude_session.key_stream(320, seed=6))


def sandboxed(policy, *command):
    return subprocess.run(['/usr/bin/sandbox-exec', '-f', str(policy), *command], capture_output=True, timeout=30)


@unittest.skipUnless(sys.platform == 'darwin', 'macOS sandbox')
class IsolationPolicyTests(unittest.TestCase):
    def setUp(self):
        self.root = new_root('policy')
        self.root.mkdir()
        self.addCleanup(remove_root, self.root)
        self.policy = self.root / 'isolation.sb'
        self.policy.write_text(claude_pty.isolation_policy(self.root))

    def sandboxed(self, *command):
        return sandboxed(self.policy, *command)

    def stand_in_home(self):
        """A home of the test's own with a .claude, a .claude.json and a .harness, named by its /tmp path:
        /tmp is a symlink to /private/tmp, and the sandbox matches a rule against the path resolved."""
        home = Path(tempfile.mkdtemp(prefix='harness-policy-home-', dir='/private/tmp'))
        self.addCleanup(shutil.rmtree, home)
        for folder in ('.claude', '.harness'):
            (home / folder).mkdir()
            (home / folder / 'credentials').write_text('stand-in')
        (home / '.claude.json').write_text('{}')
        return Path('/tmp') / home.name

    def listener(self):
        """A stand-in loopback listener on a free port: never the installed daemon's."""
        server = socket.socket()
        self.addCleanup(server.close)
        server.bind(('127.0.0.1', 0))
        server.listen(8)
        port = server.getsockname()[1]
        self.assertNotEqual(port, 18473)
        return port

    def test_the_policy_refuses_writes_outside_the_root_and_non_loopback_network(self):
        outside = Path('/private/tmp') / f'outside-{uuid.uuid4().hex}'
        self.addCleanup(lambda: outside.unlink(missing_ok=True))
        self.assertNotEqual(self.sandboxed('/usr/bin/touch', str(outside)).returncode, 0)
        self.assertFalse(outside.exists())
        self.assertEqual(self.sandboxed('/usr/bin/touch', str(self.root / 'inside')).returncode, 0)
        network = self.sandboxed('/usr/bin/curl', '--silent', '--max-time', '5', 'http://1.1.1.1:80/')
        self.assertNotEqual(network.returncode, 0)
        self.assertEqual(network.stdout, b'')

    def test_the_policy_keeps_the_persons_claude_and_harness_folders_out_of_reach(self):
        # ~/.harness holds the installed daemon's credentials and socket; ~/.claude Claude Code's sign-in.
        home = self.stand_in_home()
        policy = self.root / 'stand-in-home.sb'
        policy.write_text(claude_pty.isolation_policy(self.root, home=home))
        resolved = Path('/private/tmp') / home.name
        for path in (home / '.harness/credentials', resolved / '.harness/credentials',
                     Path('/System/Volumes/Data') / resolved.relative_to('/') / '.harness/credentials',
                     resolved / '.claude/credentials', resolved / '.claude.json'):
            with self.subTest(path=path):
                refused = sandboxed(policy, '/bin/cat', str(path))
                self.assertNotEqual(refused.returncode, 0)
                self.assertIn(b'Operation not permitted', refused.stderr)
        self.assertIn(b'Operation not permitted', sandboxed(policy, '/bin/ls', str(home / '.harness')).stderr)
        # Refused for the rules, not for being missing: a policy for another home reads them.
        self.assertEqual(self.sandboxed('/bin/cat', str(resolved / '.harness/credentials')).stdout, b'stand-in')

    def test_the_policy_refuses_the_installed_daemons_port_and_keeps_the_rest_of_loopback(self):
        daemon, other = self.listener(), self.listener()
        policy = self.root / 'stand-in-port.sb'
        policy.write_text(claude_pty.isolation_policy(self.root, daemon_port=daemon))
        for host in ('127.0.0.1', '::1', 'localhost'):
            with self.subTest(host=host):
                refused = sandboxed(policy, '/usr/bin/nc', '-v', '-z', '-G', '2', host, str(daemon))
                self.assertNotEqual(refused.returncode, 0)
                self.assertIn(b'Operation not permitted', refused.stderr)
        # The run's own daemon and probe listen on other loopback ports.
        self.assertEqual(sandboxed(policy, '/usr/bin/nc', '-z', '-G', '2', '127.0.0.1', str(other)).returncode, 0)

    def test_the_policy_keeps_the_keychain_tool_out_of_reach(self):
        self.assertIn('(deny process-exec (literal "/usr/bin/security"))', self.policy.read_text())
        self.assertNotEqual(self.sandboxed('/usr/bin/security', 'help').returncode, 0)


class CloseTests(unittest.TestCase):
    def test_close_stops_reading_at_its_deadline_while_output_keeps_coming(self):
        # A process that ignores SIGTERM, and output that never pauses: close() kills it after 5 s.
        master, slave = pty.openpty()
        process = subprocess.Popen(['/bin/sh', '-c', 'trap "" TERM; echo ready; exec /bin/sleep 60'],
                                   stdin=slave, stdout=slave, stderr=slave)
        os.close(slave)
        self.addCleanup(process.wait, 10)
        self.addCleanup(lambda: process.poll() is None and os.kill(process.pid, signal.SIGKILL))
        while b'ready' not in os.read(master, 65536):
            pass
        stop = threading.Event()
        self.addCleanup(stop.set)

        class Flooded(claude_pty.ClaudePty):
            def _read(self, deadline_ns):
                return None if stop.is_set() else (time.monotonic_ns(), b'y', 'y')
        closing = threading.Thread(target=Flooded(process.pid, master, None, None, None, None).close, daemon=True)
        closing.start()
        closing.join(15)
        still_reading = closing.is_alive()
        stop.set()
        closing.join(10)
        self.assertFalse(still_reading, 'close() kept reading past its 5 s deadline')


class RootTests(unittest.TestCase):
    def test_start_refuses_a_root_that_is_not_new_or_not_ours(self):
        for root in (Path('/private/tmp/harness-connected-x'), Path('/private/tmp/harness-claude-pty-a/b'),
                     Path('/tmp/harness-claude-pty-x')):
            with self.assertRaisesRegex(ValueError, 'harness-claude-pty'):
                claude_pty.ClaudePty.start(Path('/usr/bin/false'), root, cols=80, rows=24, session_lines=10, seed=1)
        root = new_root('existing')
        root.mkdir()
        self.addCleanup(remove_root, root)
        with self.assertRaisesRegex(ValueError, 'new'):
            claude_pty.ClaudePty.start(Path('/usr/bin/false'), root, cols=80, rows=24, session_lines=10, seed=1)


@unittest.skipUnless(sys.platform == 'darwin' and shutil.which('claude'), 'macOS with Claude Code on PATH')
class ClaudeCodeTests(unittest.TestCase):
    def test_claude_resumes_the_session_without_a_prompt_and_echoes_keys(self):
        root = new_root('resume')
        self.addCleanup(remove_root, root)
        session = claude_pty.ClaudePty.start(Path(shutil.which('claude')), root, cols=80, rows=24,
                                             session_lines=300, seed=11)
        self.addCleanup(session.close)
        session.wait_ready()
        keys = session.type_keys(claude_session.key_stream(5, seed=11))
        self.assertEqual(len(keys), 5)
        for key in keys:
            self.assertIsInstance(key['firstByteUs'], int)
            self.assertGreater(key['firstByteUs'], 0)
            self.assertGreaterEqual(key['redrawEndUs'], key['firstByteUs'])


class RecordedFixtureTests(unittest.TestCase):
    def test_recorded_fixture_has_no_paths_names_or_ids(self):
        raw = FIXTURE.read_bytes()
        self.assertLessEqual(len(raw), 256 * 1024)
        fixture = json.loads(raw)
        self.assertEqual(fixture['schema'], 1)
        self.assertRegex(fixture['claudeVersion'], r'^\d+\.\d+\.\d+$')
        self.assertEqual(len(fixture['keys']), 40)
        decoded = b''.join(base64.b64decode(chunk) for key in fixture['keys'] for chunk in key['chunks'])
        self.assertTrue(all(key['chunks'] for key in fixture['keys']))
        user = getpass.getuser().encode()
        for body in (raw, decoded):
            for needle in (b'/Users/', b'/private/tmp/', b'/home/', b'harness-claude-pty', b'@', user):
                self.assertNotIn(needle, body)
            self.assertIsNone(UUID_PATTERN.search(body))


def message_text(row):
    content = row['message']['content']
    return content if isinstance(content, str) else ''.join(part['text'] for part in content)


if __name__ == '__main__':
    unittest.main()
